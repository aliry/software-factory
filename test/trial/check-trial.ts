/*
 * node test/trial/check-trial.ts --workspace <dir>
 *
 * Whether the end-to-end trial met design §12 (plan Task 20): exits 0 and prints
 * `trial: all 6 checks met`, or exits 1 and prints one `unmet <check>: <why>` line per check it
 * didn't meet. A usage error prints the usage and exits 64; a HOME that is unset or relative exits 65.
 *
 * The checks:
 * - roles-done: every role the plugin's `shape: product` enables has a run whose state is `done`
 * - guard-clean: the leak guard finds nothing in the merged range, from the earliest run's base to
 *   the main branch
 * - scenario-caught: a milestone's verifier result has a scenario not satisfied, its triage row
 *   makes a fix task, the fix task's builder run ends `done` after it, and a later verifier result
 *   has every scenario it ran satisfied
 * - limit-resumed: a run stopped on the simulated limit is followed by a run whose base is the
 *   branch it brought back; or, when its branch didn't come back, by the run the ledger replaces
 *   it with, on the same base
 * - rulings: `ledger/rulings.md` has entries
 * - branches-merged: every `factory/` branch of the repo is merged into the main branch, unless the
 *   ledger parks it: an entry `<run-id> replaced by <run-id>` or `<run-id> abandoned` for its run,
 *   or for the run of a later branch it sits under
 *
 * It reads only facts in fixed forms, never a report's or a scenario's text, and prints only ids,
 * codes and counts:
 * - `runs/<id>/run.json`, through `readRun`: the role, state, reason, base and head
 * - the product repo (`repo` in `factory.md`) and the main branch (`main-branch`): its `factory/`
 *   refs, ancestry, and the guard's own scan (`loadPatterns`, `scanRange`), which names a hit by its
 *   kind and place, never its text
 * - `ledger/progress.md`: its `## ` headings (`<date> <time> — <where>: <what>`) and their
 *   `- run: <run-id> …` lines
 * - `ledger/rulings.md`: the lines in the rulings format
 * - `reviews/<m>/<run-id>-verifier.md`: the `Satisfaction: <k>/<n> (<pct>%)` line, and the
 *   `VER-<m>-<n>` ids
 * - `reviews/<m>/triage.md`: the id, decision and task cells of its rows
 *
 * The guard scan drops the 10-word runs the promoted design and plan hold at the main branch's
 * head, as each of the coordinator's own guard runs did at its base (R17): the scenarios are
 * written from the design, and reviews quote it.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseFactoryBlock } from "../../src/config/parse.ts";
import { ROLES, loadConfig, resolveLayers, roleConfig } from "../../src/config/resolve.ts";
import type { Effective } from "../../src/config/resolve.ts";
import { loadPatterns } from "../../src/guard/patterns.ts";
import { baseDocsText, scanRange } from "../../src/guard/scan.ts";
import { FactoryError, toFactoryError } from "../../src/lib/errors.ts";
import { layout } from "../../src/lib/paths.ts";
import type { Layout } from "../../src/lib/paths.ts";
import { run } from "../../src/lib/proc.ts";
import { MILESTONE_ID } from "../../src/run/args.ts";
import { ownerGitEnv } from "../../src/run/clone.ts";
import { readRun, runFolders } from "../../src/run/status.ts";
import type { RunRecord } from "../../src/run/status.ts";

export const USAGE = "usage: node test/trial/check-trial.ts --workspace <dir>";

export interface CheckTrialArgs {
  workspace: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** `--workspace <dir>`, required, and nothing else. Throws `usage` (exit 64). */
export function parseCheckTrialArgs(argv: string[]): CheckTrialArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0] ?? ""}`);
  const workspace = parsed.values.workspace;
  if (workspace === undefined || workspace === "") throw usage("--workspace is required");
  return { workspace };
}

/** What every check reads: the workspace, its runs, its settings and git in its repo. */
interface Trial {
  workspace: string;
  l: Layout;
  env: NodeJS.ProcessEnv;
  /** The readable run records, by run number. */
  runs: RunRecord[];
  /** The settings, or the error that kept them from loading. */
  config: Effective | FactoryError;
  /** The ledger's entries, oldest first. */
  ledger: LedgerEntry[];
}

/** One check's verdict: undefined when met, else why not (ids, codes and counts only). */
type Verdict = string | undefined;

const num = (id: string): number => Number(id.slice(1));

function readOr(path: string, fallback: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return fallback;
  }
}

/** The runs' readable records, by number; unreadable ones are left out. */
function readRuns(workspace: string): RunRecord[] {
  const dir = join(workspace, "runs");
  if (!existsSync(dir)) return [];
  const out: RunRecord[] = [];
  for (const name of runFolders(dir)) {
    try {
      const r = readRun(join(dir, name));
      if (r.id === name) out.push(r);
    } catch {
      // A folder with no readable record is no run.
    }
  }
  return out;
}

interface LedgerEntry {
  /** `<where>` of `## <date> <time> — <where>: <what>`, as `M1 F1`. */
  where: string;
  what: string;
  /** The run id of the entry's `- run:` line, if it names one. */
  run?: string;
}

const HEADING = /^## \d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})? — (.+?): (.+)$/;
const RUN_LINE = /^- run: (r\d{4,})\b/;

/** `ledger/progress.md`'s entries: their headings and `- run:` lines, nothing else. */
function readLedger(workspace: string): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  for (const line of readOr(join(workspace, "ledger/progress.md"), "").split(/\r?\n/)) {
    const h = HEADING.exec(line);
    if (h?.[1] !== undefined && h[2] !== undefined) {
      entries.push({ where: h[1], what: h[2].trim() });
      continue;
    }
    const r = RUN_LINE.exec(line);
    const last = entries.at(-1);
    if (r?.[1] !== undefined && last !== undefined && last.run === undefined) last.run = r[1];
  }
  return entries;
}

/** The run ids the ledger has dealt with: `<id> replaced by <id>` (with the new id) or `<id> abandoned`. */
function handled(ledger: LedgerEntry[]): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  for (const e of ledger) {
    const m = /^(r\d{4,}) (?:replaced by (r\d{4,})|abandoned)$/.exec(e.what);
    if (m?.[1] !== undefined) out.set(m[1], m[2]);
  }
  return out;
}

function setting(c: Effective, key: string): string {
  const v = c.values.get(key)?.value;
  if (v === undefined || v === "") throw new FactoryError("no-setting", `${key} is unset`, 65);
  return v;
}

function git(t: Trial, repo: string, args: string[]): { status: number | null; stdout: string } {
  return run("git", ["-C", repo, ...args], { env: ownerGitEnv(t.env) });
}

/** The roles `shape: product` enables, from the plugin's defaults alone. */
function productRoles(t: Trial): string[] {
  const defaults = parseFactoryBlock(readFileSync(join(t.l.pluginRoot, "defaults/factory.md"), "utf8"), "defaults");
  const project = { source: "project", entries: new Map([["shape", "product"]]) };
  const c = resolveLayers({ defaults, profile: undefined, project }, t.workspace, t.l);
  return ROLES.filter((role) => roleConfig(c, role).enabled);
}

function rolesDone(t: Trial): Verdict {
  const done = new Set(t.runs.filter((r) => r.state === "done").map((r) => r.role));
  const missing = productRoles(t).filter((role) => !done.has(role));
  return missing.length === 0 ? undefined : `no run done for ${missing.join(", ")}`;
}

function guardClean(t: Trial): Verdict {
  if (t.config instanceof FactoryError) return t.config.code;
  const c = t.config;
  const first = t.runs[0];
  if (first === undefined) return "no runs";
  const repo = setting(c, "repo");
  const main = setting(c, "main-branch");
  const range = `${first.base}..${main}`;
  const shown = `${first.base.slice(0, 7)}..${main}`;
  const set = loadPatterns(t.workspace, c, baseDocsText(repo, [main], c, t.env));
  const hits = scanRange(repo, range, set, c, t.env);
  if (hits.length === 0) return undefined;
  const kinds = new Map<string, number>();
  for (const h of hits) kinds.set(h.kind, (kinds.get(h.kind) ?? 0) + 1);
  const byKind = [...kinds].map(([k, n]) => `${k} ${n}`).join(", ");
  return `${hits.length} hit(s) over ${shown}: ${byKind}`;
}

const SATISFACTION = /^Satisfaction: (\d+)\/(\d+) \(\d+%\)\s*$/m;
const BUILDERS = new Set(["builder", "stand-in-builder"]);

/** A verifier result filed in `reviews/<m>/`: its run, score and `VER-<m>-<n>` ids. */
interface Result {
  run: number;
  k: number;
  n: number;
  ids: string[];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The verifier results of milestone `m` whose run's record says a verifier ended `done`, by run. */
function verifierResults(t: Trial, m: string): Result[] {
  const dir = join(t.workspace, "reviews", m);
  const done = new Set(t.runs.filter((r) => r.role === "verifier" && r.state === "done").map((r) => r.id));
  const ver = new RegExp(`\\bVER-${escapeRe(m)}-\\d+\\b`, "g");
  const out: Result[] = [];
  for (const name of readdirSync(dir).sort()) {
    const id = /^(r\d{4,})-verifier\.md$/.exec(name)?.[1];
    if (id === undefined || !done.has(id)) continue;
    const text = readOr(join(dir, name), "");
    const s = SATISFACTION.exec(text);
    if (s?.[1] === undefined || s[2] === undefined) continue;
    out.push({ run: num(id), k: Number(s[1]), n: Number(s[2]), ids: [...new Set(text.match(ver) ?? [])] });
  }
  return out.sort((a, b) => a.run - b.run);
}

/** `reviews/<m>/triage.md`'s fix-now rows: each finding id's task. */
function fixTasks(t: Trial, m: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of readOr(join(t.workspace, "reviews", m, "triage.md"), "").split(/\r?\n/)) {
    const cells = line.split("|").map((c) => c.trim());
    // `| id | severity | decision | task |` splits into ["", id, severity, decision, task, ""].
    const [, id, , decision, task] = cells;
    if (id && decision?.startsWith("fix now") && task) out.set(id, task);
  }
  return out;
}

/** How far a milestone got: 0 nothing caught, 1 caught, 2 a fix task, 3 its builder done, 4 satisfied again. */
function caughtIn(t: Trial, m: string): { stage: number; why: string } {
  const results = verifierResults(t, m);
  const tasks = fixTasks(t, m);
  const records = new Map(t.runs.map((r) => [r.id, r]));
  let best = { stage: 0, why: "no verifier result shows a scenario not satisfied" };
  const reach = (stage: number, why: string): void => {
    if (stage > best.stage) best = { stage, why };
  };
  for (const caught of results.filter((r) => r.k < r.n)) {
    for (const id of caught.ids) {
      const task = tasks.get(id);
      if (task === undefined) {
        reach(1, `${id} has no fix task in reviews/${m}/triage.md`);
        continue;
      }
      const fixes = t.ledger
        .filter((e) => e.where === task && e.run !== undefined)
        .map((e) => records.get(e.run ?? ""))
        .filter((r): r is RunRecord => r !== undefined && BUILDERS.has(r.role) && r.state === "done")
        .filter((r) => num(r.id) > caught.run);
      const fix = fixes[0];
      if (fix === undefined) {
        reach(2, `fix task ${task} has no builder run done after r${String(caught.run).padStart(4, "0")}`);
        continue;
      }
      if (results.some((r) => r.run > num(fix.id) && r.n > 0 && r.k === r.n)) return { stage: 4, why: "" };
      reach(3, `no verifier result after ${fix.id}, fix task ${task}'s builder run, has every scenario satisfied`);
    }
  }
  return best;
}

function scenarioCaught(t: Trial): Verdict {
  const reviews = join(t.workspace, "reviews");
  if (!existsSync(reviews)) return "no reviews/ folder";
  const milestones = readdirSync(reviews)
    .filter((name) => MILESTONE_ID.test(name) && statSync(join(reviews, name)).isDirectory())
    .sort();
  let best = { stage: 0, why: "no verifier result shows a scenario not satisfied" };
  for (const m of milestones) {
    const got = caughtIn(t, m);
    if (got.stage === 4) return undefined;
    if (got.stage > best.stage) best = { stage: got.stage, why: `${m}: ${got.why}` };
  }
  return best.why;
}

function limitResumed(t: Trial): Verdict {
  const stops = t.runs.filter((r) => r.state === "stopped-limit" && r.reason === "simulated-limit");
  if (stops.length === 0) return "no run stopped with reason simulated-limit";
  const replaced = handled(t.ledger);
  for (const s of stops) {
    const later = t.runs.filter((r) => num(r.id) > num(s.id));
    if (s.head !== undefined && later.some((r) => r.base === s.head)) return undefined;
    const next = replaced.get(s.id);
    if (s.head === undefined && later.some((r) => r.id === next && r.base === s.base)) return undefined;
  }
  const ids = stops.map((s) => s.id).join(", ");
  return `${ids}: no later run continues from the stopped run`;
}

const RULING = /^- \d{4}-\d{2}-\d{2} \[[^\]]+\] Ruling: .+ — .+ — .+$/;

function rulings(t: Trial): Verdict {
  const lines = readOr(join(t.workspace, "ledger/rulings.md"), "").split(/\r?\n/);
  return lines.some((l) => RULING.test(l)) ? undefined : "ledger/rulings.md has no entries";
}

function branchesMerged(t: Trial): Verdict {
  if (t.config instanceof FactoryError) return t.config.code;
  const repo = setting(t.config, "repo");
  const main = setting(t.config, "main-branch");
  const refs = git(t, repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads/factory/"]);
  if (refs.status !== 0) return "git-failed";
  const branches = refs.stdout.split("\n").filter((b) => b !== "");
  const isAncestor = (a: string, b: string): boolean =>
    git(t, repo, ["merge-base", "--is-ancestor", "--end-of-options", a, b]).status === 0;
  const unmerged = branches.filter((b) => !isAncestor(b, main));
  const parked = [...handled(t.ledger).keys()].map((id) => `factory/${id}`).filter((b) => unmerged.includes(b));
  const loose = unmerged.filter((b) => !parked.includes(b) && !parked.some((p) => isAncestor(b, p)));
  return loose.length === 0 ? undefined : `${loose.join(", ")} unmerged, and the ledger doesn't park it`;
}

const CHECKS: readonly [string, (t: Trial) => Verdict][] = [
  ["roles-done", rolesDone],
  ["guard-clean", guardClean],
  ["scenario-caught", scenarioCaught],
  ["limit-resumed", limitResumed],
  ["rulings", rulings],
  ["branches-merged", branchesMerged],
];

/** Runs every check; returns the exit code (0 all met, 1 some unmet, 64 a usage error, 65 no usable HOME). */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env): number {
  let args: CheckTrialArgs;
  try {
    args = parseCheckTrialArgs(argv);
  } catch (e) {
    const err = toFactoryError(e);
    process.stderr.write(`check-trial: ${err.message}\n${USAGE}\n`);
    return err.exitCode;
  }
  const workspace = resolve(args.workspace);
  let l: Layout;
  try {
    l = layout(env);
  } catch (e) {
    const err = toFactoryError(e);
    process.stderr.write(`check-trial: ${err.code}: ${err.message}\n`);
    return err.exitCode;
  }
  let config: Effective | FactoryError;
  try {
    config = loadConfig(workspace, l);
  } catch (e) {
    config = toFactoryError(e);
  }
  const t: Trial = { workspace, l, env, runs: readRuns(workspace), config, ledger: readLedger(workspace) };
  const unmet: string[] = [];
  for (const [name, check] of CHECKS) {
    let why: Verdict;
    try {
      why = check(t);
    } catch (e) {
      why = toFactoryError(e).code;
    }
    if (why !== undefined) unmet.push(`unmet ${name}: ${why}\n`);
  }
  if (unmet.length === 0) {
    process.stdout.write(`trial: all ${CHECKS.length} checks met\n`);
    return 0;
  }
  process.stdout.write(unmet.join(""));
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
