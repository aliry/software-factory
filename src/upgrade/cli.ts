import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { checkRegistered } from "../config/repo-record.ts";
import { loadConfig } from "../config/resolve.ts";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { run, runOk } from "../lib/proc.ts";
import { pluginVersion } from "../lib/version.ts";
import { ownerGitEnv } from "../run/clone.ts";
import { whyRunMayLive } from "../run/control.ts";
import { withLock } from "../run/lock.ts";
import { readRun, runFolders } from "../run/status.ts";
import type { RunRecord } from "../run/status.ts";
import { loadMigrations } from "./migration.ts";
import type { Change, Migration, UpgradeContext } from "./migration.ts";
import { checkUpgradeState, readFactoryVersion, upgradeState, writeFactoryVersion } from "./state.ts";

/*
 * `factory-upgrade`: brings a workspace up to date with the installed plugin (spec 3.6), by
 * running its pending migrations, by their ids, in order. It never writes into the product repo:
 * a migration only reports what it found there (repo notes, spec 3.7).
 */

export const USAGE = "usage: factory-upgrade [--dry-run] [--workspace <dir>]";

export interface UpgradeArgs {
  dryRun: boolean;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/** `[--dry-run] [--workspace <dir>]`, and nothing else. Throws `usage` (exit 64) otherwise. */
export function parseUpgradeArgs(argv: string[]): UpgradeArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { "dry-run": { type: "boolean" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const [extra] = parsed.positionals;
  if (extra !== undefined) throw usage(`unexpected argument: ${extra}`);
  if (parsed.values.workspace === "") throw usage("--workspace is empty");
  return { dryRun: parsed.values["dry-run"] === true, workspace: resolve(parsed.values.workspace ?? ".") };
}

/** The pending migrations, in id order, and the version that last upgraded the workspace. Refuses `workspace-newer`. */
function pendingOf(u: UpgradeContext, all: Migration[]): { pending: Migration[]; from: string } {
  const s = upgradeState(u.workspace, u.pluginRoot);
  // Its refusal, in its own words: the only one it can throw here.
  if (s.kind === "newer") checkUpgradeState(u.workspace, u.pluginRoot);
  if (s.kind !== "pending") return { pending: [], from: "" };
  return { pending: all.filter((m) => s.pending.includes(m.id)), from: s.lastBy };
}

/**
 * What migration `m` would do in `u`: its changes and notes. Throws its refusal: `work-in-flight`
 * when it is blocked by work in flight, else what its own code throws, with that code.
 */
function planOf(m: Migration, u: UpgradeContext): { changes: Change[]; notes: string[]; repoNotes: string[] } {
  let blocked: boolean;
  try {
    blocked = m.blockedByWork?.(u) === true;
  } catch (e) {
    throw toFactoryError(e);
  }
  if (blocked) {
    const why = "can't run while a piece of work is in flight: upgrade once the ledger shows it merged or stopped";
    throw new FactoryError("work-in-flight", why, 65);
  }
  try {
    return { changes: m.check(u), notes: [...m.notes, ...m.ownerNotes(u)], repoNotes: m.repoNotes(u) };
  } catch (e) {
    throw toFactoryError(e);
  }
}

/** `f`, migration `m`'s refusal, as the upgrade says it: naming the migration. */
function naming(m: Migration, f: FactoryError): FactoryError {
  return new FactoryError(f.code, `migration ${m.id}: ${f.message}`, f.exitCode);
}

/** The refusal the upgrade gives of the migrations' `refusals`: `work-in-flight` first, else the first in id order. */
function firstRefusal(refusals: FactoryError[]): FactoryError | undefined {
  return refusals.find((f) => f.code === "work-in-flight") ?? refusals[0];
}

/**
 * The dry run: for each pending migration, `migration <id>: <summary>`, then `  <how> <path>` per
 * change, `note: <note>` per note and owner note, and `repo note: <text>` per repo note; or, when
 * it would be refused, `refused: <code>: <message>` under its line. `nothing to do` when none is
 * pending. It reads only, and takes no lock, so it works while runs are live (R59). It exits as
 * the upgrade would refuse (`firstRefusal`), said on stderr too, else 0.
 */
function dryRun(u: UpgradeContext, all: Migration[], out: Writable, err: Writable): number {
  const { pending } = pendingOf(u, all);
  if (pending.length === 0) {
    out.write("nothing to do\n");
    return 0;
  }
  const lines: string[] = [];
  const refusals: FactoryError[] = [];
  for (const m of pending) {
    lines.push(`migration ${m.id}: ${m.summary}`);
    let plan;
    try {
      plan = planOf(m, u);
    } catch (e) {
      const f = toFactoryError(e);
      refusals.push(naming(m, f));
      lines.push(`refused: ${f.code}: ${f.message}`);
      continue;
    }
    lines.push(...plan.changes.map((c) => `  ${c.how} ${c.path}`));
    lines.push(...plan.notes.map((n) => `note: ${n}`), ...plan.repoNotes.map((n) => `repo note: ${n}`));
  }
  out.write(`${lines.join("\n")}\n`);
  const first = firstRefusal(refusals);
  if (first === undefined) return 0;
  err.write(`factory-upgrade: ${first.code}: ${first.message}\n`);
  return first.exitCode;
}

/**
 * Refuses `run-live` while any run may still live (R59): a `running` record whose runner isn't
 * shown gone, or a process carrying a run's marker (`runMayLive`, `--close`'s rule). A folder
 * whose record can't be read is passed over, as the briefing's count passes it: under the lock,
 * every run that starts has its record.
 */
function refuseLiveRuns(u: UpgradeContext): void {
  const project = u.c.values.get("project")?.value ?? "";
  if (project === "") throw refuse("bad-config", "project is not set");
  const runsDir = join(u.workspace, "runs");
  for (const name of runFolders(runsDir)) {
    let r: RunRecord;
    try {
      r = readRun(join(runsDir, name));
    } catch {
      continue;
    }
    const why = whyRunMayLive(r, project);
    if (why !== undefined) throw refuse("run-live", `${why}: upgrade once no run is live (factory-run --stop stops one)`);
  }
}

const LEDGER = "ledger/progress.md";

/** The ledger's last `- next:` line, which the upgrade's entry carries forward (R60). Refuses `bad-ledger` when there is none. */
function lastNext(workspace: string): string {
  let text = "";
  try {
    text = readFileSync(join(workspace, LEDGER), "utf8");
  } catch {
    // No ledger to read: refused below, as one with no next line.
  }
  const next = text
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
    .findLast((line) => line.startsWith("- next: "));
  if (next === undefined) throw refuse("bad-ledger", `${LEDGER} has no - next: line to carry forward: fix it by hand`);
  return next;
}

/** A local time as the ledger writes it: `YYYY-MM-DD HH:MM`. */
function ledgerTime(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * The workspace's git, as the owner. Its commits leave out `runs/.lock`, which the upgrade holds
 * throughout, and the temp files beside it of a runner waiting for it (`runs/.lock.<pid>.tmp`), which
 * a workspace's `.gitignore` before 0001 doesn't ignore. `add` stages everything, and those are
 * then taken out of the index: `add` with a pathspec that excludes them fails once `.gitignore`
 * ignores them (git refuses an exclude that names an ignored path), as it does from 0001 on.
 */
function workspaceGit(u: UpgradeContext): { dirty: () => boolean; commit: (message: string) => void } {
  const env = ownerGitEnv(u.env);
  const top = run("git", ["-C", u.workspace, "rev-parse", "--show-toplevel"], { env });
  let own = false;
  try {
    own = top.status === 0 && realpathSync.native(top.stdout.trim()) === u.workspace;
  } catch {
    // A top folder that can't be resolved is no repo of the workspace's own.
  }
  if (!own) throw refuse("workspace-not-repo", "the workspace isn't a git repository of its own: factory-init makes it one");
  const lock = "runs/.lock*";
  const git = (...args: string[]): string => runOk("git", ["-C", u.workspace, ...args], { env }).stdout;
  return {
    dirty: () => git("status", "--porcelain", "--", ".", `:(exclude,glob)${lock}`) !== "",
    commit: (message) => {
      git("add", "-A", "--", ".");
      git("rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", `:(glob)${lock}`);
      git("commit", "-q", "-m", message);
    },
  };
}

/** True when the workspace is a git repo of its own with changes not yet committed; false when it can't tell. */
function uncommitted(u: UpgradeContext): boolean {
  try {
    return workspaceGit(u).dirty();
  } catch {
    return false;
  }
}

/** Adds `id` to `factory-version`, upgraded by `to`; a workspace with none is made by `unknown` (PF20). */
function recordApplied(workspace: string, id: string, to: string): void {
  const v = readFactoryVersion(workspace) ?? { madeBy: "unknown", migrations: [] };
  const migrations = v.migrations.includes(id) ? v.migrations : [...v.migrations, id];
  writeFactoryVersion(workspace, { madeBy: v.madeBy, upgradedBy: to, migrations });
}

/**
 * The upgrade, holding the runs' lock throughout (spec 3.6). With nothing pending, `nothing to do`,
 * and a note when the workspace has uncommitted changes. First its refusals, before anything
 * changes: `workspace-newer`, `run-live`, `work-in-flight`, then a pending migration's `check`
 * that throws (with its own code), then a ledger with no `next:` line or a workspace that isn't a
 * repo of its own. Then it commits pending work, applies each migration in id order, recording
 * its id, appends the ledger entry (R60) and commits. A failure from there on is exit 1, naming
 * the migrations this run applied (R61): `factory-version` lists them, and a rerun applies the rest.
 */
function upgrade(u: UpgradeContext, all: Migration[], out: Writable, err: Writable): number {
  const { pending, from } = pendingOf(u, all);
  if (pending.length === 0) {
    out.write("nothing to do\n");
    // A previous upgrade that failed at its last commit, say, left its changes behind.
    if (uncommitted(u)) out.write("note: the workspace has uncommitted changes; commit them before the next step\n");
    return 0;
  }
  refuseLiveRuns(u);
  const refusals: FactoryError[] = [];
  for (const m of pending) {
    try {
      planOf(m, u);
    } catch (e) {
      refusals.push(naming(m, toFactoryError(e)));
    }
  }
  const refusal = firstRefusal(refusals);
  if (refusal !== undefined) throw refusal;
  const next = lastNext(u.workspace);
  const to = pluginVersion(u.pluginRoot);
  const git = workspaceGit(u);

  const applied: string[] = [];
  try {
    if (git.dirty()) git.commit(`upgrade: pending work before ${from} → ${to}`);
    for (const m of pending) {
      const said = m.apply(u) ?? [];
      recordApplied(u.workspace, m.id, to);
      applied.push(m.id);
      out.write(`migration ${m.id}: applied\n${said.map((line) => `${line}\n`).join("")}`);
    }
    const ledger = join(u.workspace, LEDGER);
    const before = readFileSync(ledger, "utf8");
    const entry = [`## ${ledgerTime(new Date())} — upgrade: ${from} → ${to}`, "- run: none"];
    entry.push(`- result: migrations ${applied.join(", ")}`, next);
    appendFileSync(ledger, `${before.endsWith("\n") ? "" : "\n"}\n${entry.join("\n")}\n`);
    git.commit(`upgrade: ${from} → ${to}`);
  } catch (e) {
    const f = toFactoryError(e);
    err.write(`factory-upgrade: ${f.code}: ${f.message}; applied: ${applied.length > 0 ? applied.join(", ") : "none"}\n`);
    return 1;
  }
  return 0;
}

export interface UpgradeOptions {
  /** The plugin whose migrations and version the upgrade brings: this one's when not given (tests pass their own). */
  pluginRoot?: string;
  /** How long to wait for a held `runs/.lock` (`withLock`'s default when not given). */
  lockWaitMs?: number;
  stdout?: Writable;
  stderr?: Writable;
}

/**
 * Runs `factory-upgrade` and returns its exit code: 0; 1 when a migration (or the commit after
 * it) fails, with `applied: <ids>|none` (R61); 64 on a usage error; 65 on a refusal (a workspace
 * `factory-init` didn't make, `workspace-unregistered`, among them, in the dry run too); 70 for a
 * plugin migration that isn't one (`bad-migration`); 75 when `runs/.lock` stays held (`lock-busy`).
 * The migrations are imported before the lock is taken, since `withLock` runs only synchronous
 * work (PF19).
 */
export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, o: UpgradeOptions = {}): Promise<number> {
  const out = o.stdout ?? process.stdout;
  const err = o.stderr ?? process.stderr;
  let args: UpgradeArgs;
  try {
    args = parseUpgradeArgs(argv);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    err.write(`factory-upgrade: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    const l = layout(env);
    const c = loadConfig(args.workspace, l);
    // Only a workspace factory-init made, as loadConfig resolved it, and that path from here on,
    // before any migration's check reads it, in the dry run too (rulings S13, S15).
    checkRegistered(c.workspace, l);
    const pluginRoot = o.pluginRoot ?? l.pluginRoot;
    const u: UpgradeContext = { workspace: c.workspace, pluginRoot, c, l, env };
    const all = await loadMigrations(pluginRoot);
    if (args.dryRun) return dryRun(u, all, out, err);
    return withLock(join(c.workspace, "runs"), () => upgrade(u, all, out, err), o.lockWaitMs);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    err.write(`factory-upgrade: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
