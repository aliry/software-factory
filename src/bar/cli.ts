import { appendFileSync, closeSync, openSync, readFileSync, readSync, statSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { recordedProject } from "../config/repo-record.ts";
import {
  CHECK_ROLES,
  EFFORTS,
  FABLE_FALLBACK_EFFORT,
  FABLE_FALLBACK_MODEL,
  ROLES,
  fableUnavailable,
  floorOf,
  knownRoles,
  modelRank,
  roleConfig,
  roleFileProblems,
  standingCompromises,
  validate,
} from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { ENGINES } from "../engines/index.ts";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import { gatedWrite, requireGatedFirst } from "../lib/owner-gate.ts";
import type { GateIo, TtyIo } from "../lib/owner-gate.ts";
import { layout } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { runOk } from "../lib/proc.ts";
import { WORK_SLUG } from "../run/args.ts";
import { builderRoles } from "../run/roles.ts";
import { workContext } from "../work/context.ts";
import type { WorkContext } from "../work/context.ts";
import { SURVEY_SLUG, describeLane } from "./lane.ts";
import { barState } from "./required.ts";
import type { BarState, Check } from "./required.ts";
import { CHECK_ITEMS, appendWaiver, checkSaid, formatWaiverBlock, parseWaiverItems, readWaivers, waivedSet } from "./waivers.ts";
import type { WaiverEvent } from "./waivers.ts";

/*
 * factory-bar (spec 5.1.3, 5.2, 5.4, 6.4): what the bar asks of the workspace (`show`), of a piece of
 * work (`show --work`), and the owner's waivers: `waive` through the owner's gate, `restore` with none.
 */

export const USAGE =
  'usage: factory-bar show [--work <slug>] | waive <slug> <item>[,<item>] --said "<words>" | restore <slug> <item>[,<item>] [--workspace <dir>]';

export type BarArgs =
  | { command: "show"; workspace: string; work?: string }
  | { command: "waive"; workspace: string; slug: string; items: string[]; said: string }
  | { command: "restore"; workspace: string; slug: string; items: string[] };

/** In-process callers (the tests) may stand in for the gate's reads and catch the output. */
export type BarIo = Partial<GateIo> & { stdout?: (s: string) => void; stderr?: (s: string) => void; lockWaitMs?: number };

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

function slugOf(s: string): string {
  if (!WORK_SLUG.test(s)) throw usage(`not a piece of work's slug: ${escapeControls(s)}`);
  return s;
}

/**
 * The command line, read with no file touched: `waive` must come first (`requireGatedFirst`), each
 * subcommand takes exactly its own words, and `waive`'s items and `--said` are checked here, the
 * builder roles not yet known (`main` checks the items again with them). A usage error is 64.
 */
export function parseBarArgs(argv: string[], cwd: string): BarArgs {
  requireGatedFirst(argv, ["waive"]);
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { work: { type: "string" }, said: { type: "string" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  const [command, slug, items, ...extra] = parsed.positionals;
  if (v.workspace === "") throw usage("--workspace is empty");
  const workspace = resolve(cwd, v.workspace ?? ".");
  const unexpected = (args: readonly (string | undefined)[]): void => {
    const first = args.find((a) => a !== undefined);
    if (first !== undefined) throw usage(`unexpected argument: ${escapeControls(first)}`);
  };
  if (command === "show") {
    unexpected([slug, items, ...extra]);
    if (v.said !== undefined) throw usage("--said is for waive only");
    if (v.work === undefined) return { command, workspace };
    return { command, work: slugOf(v.work), workspace };
  }
  if (command === "waive" || command === "restore") {
    unexpected(extra);
    if (v.work !== undefined) throw usage(`--work is for show only`);
    if (slug === undefined || items === undefined) throw usage(`${command} takes a slug and its items`);
    const s = slugOf(slug);
    if (command === "restore") {
      if (v.said !== undefined) throw usage("--said is for waive only: a restore needs no words");
      return { command, slug: s, items: parseWaiverItems(items, { builders: [] }), workspace };
    }
    if (v.said === undefined) throw usage('waive needs --said "<the owner\'s words>"');
    const list = parseWaiverItems(items, { builders: [] });
    checkSaid(v.said);
    return { command, slug: s, items: list, said: v.said, workspace };
  }
  throw usage(command === undefined ? "give show, waive or restore" : `unknown subcommand: ${escapeControls(command)}`);
}

// ---------------------------------------------------------------------------------------------
// The settings

/** `validate`'s problems, standing compromises aside: those are what `show` reports, not refusals. */
function checkSettings(ctx: WorkContext, l: Layout): void {
  const problems = validate(ctx.c, knownRoles(ctx.workspace, l), builderRoles(ctx.workspace, l.pluginRoot), ENGINES).filter(
    (p) => !p.startsWith("standing-compromise: "),
  );
  if (problems.length > 0) {
    throw new FactoryError("bad-config", `${problems.map(escapeControls).join("; ")}; factory-config check lists them`, 65);
  }
}

/** The roles whose check a waiver item lifts (5.2): `show` marks them `(waivable)`. */
const WAIVABLE = new Set(["design-checker", "design-reviewer", "security-reviewer", "architecture-reviewer", "scenario-writer", "verifier", "final-reviewer"]);

/**
 * What a standing compromise is about: a role (`roles.<role>…`, or the workspace's `roles/<role>.md`
 * or `roles/<role>.add.md` for a library role), or a key; a role file for no library role is its own.
 */
function compromiseKey(line: string): string {
  const rest = line.replace(/^standing-compromise: /, "");
  const role = /^roles\.([a-z0-9-]+)[.\s]/.exec(rest)?.[1];
  if (role !== undefined) return `role:${role}`;
  const file = /^roles\/(\S+?)(?:\.add)?\.md\s/i.exec(rest)?.[1]?.toLowerCase();
  if (file !== undefined) return ROLES.includes(file) ? `role:${file}` : "";
  return /^\S+/.exec(rest)?.[0] ?? "";
}

/** `show`'s settings: the floor, each library role's line, each check role's, the two keys, then any standing compromise none of them names. */
function showConfig(c: Effective, out: (s: string) => void): void {
  const defaults = c.layers.defaults;
  const compromises = new Map<string, string[]>();
  for (const line of [...standingCompromises(c), ...roleFileProblems(c.workspace, c.pluginRoot)]) {
    const key = compromiseKey(line);
    compromises.set(key, [...(compromises.get(key) ?? []), line.replace(/^standing-compromise: /, "")]);
  }
  const tail = (key: string): string => (compromises.get(key) ?? []).map((r) => `; standing compromise: ${escapeControls(r)}`).join("");
  const floors = ROLES.map((role) => {
    const floor = floorOf(defaults, role);
    if (floor === undefined) throw new FactoryError("bad-config", `the plugin's defaults give ${role} no floor`, 65);
    return { role, floor };
  });
  const lowModel = [...floors].sort((a, b) => (modelRank(a.floor.model) ?? 0) - (modelRank(b.floor.model) ?? 0))[0]?.floor.model ?? "";
  const lowEffort = [...floors].sort((a, b) => EFFORTS.indexOf(a.floor.effort) - EFFORTS.indexOf(b.floor.effort))[0]?.floor.effort ?? "";
  out(`floor: ${lowModel} ${lowEffort}\n`);
  for (const { role, floor } of floors) {
    const rc = roleConfig(c, role);
    const fallback = fableUnavailable(c.values, rc.engine, rc.model);
    const model = fallback ? FABLE_FALLBACK_MODEL : rc.model;
    const effort = fallback ? FABLE_FALLBACK_EFFORT : rc.effort;
    const own = CHECK_ROLES.includes(role) ? "" : tail(`role:${role}`);
    out(`${role}: floor ${floor.model} ${floor.effort}; runs ${model} ${effort}${WAIVABLE.has(role) ? " (waivable)" : ""}${own}\n`);
  }
  for (const role of CHECK_ROLES) {
    out(`checks: ${role} ${roleConfig(c, role).enabled ? "on" : "off"}${tail(`role:${role}`)}\n`);
  }
  const shownKeys = ["scenarios.depth", "security.review-designs"];
  for (const key of shownKeys) {
    out(`${key}: ${escapeControls(c.values.get(key)?.value ?? "")}${tail(key)}\n`);
  }
  const placed = new Set([...ROLES.map((r) => `role:${r}`), ...shownKeys]);
  for (const [key, lines] of compromises) {
    if (!placed.has(key)) for (const r of lines) out(`standing compromise: ${escapeControls(r)}\n`);
  }
}

// ---------------------------------------------------------------------------------------------
// A piece of work

/** Each check's place in `show --work`'s list: its phase first, then this order. */
const CHECK_ORDER = [
  "plan",
  "design check",
  "design review",
  "design security review",
  "survey review",
  "task review",
  "architecture review",
  "security review",
  "scenario writer",
  "verifier",
  "suite run",
  "final review",
];

/** The checks a waiver item lifts, by the lane's names (5.2): `scenarios` lifts the scenario writer and the verifier. */
function waivedChecks(lane: string, survey: boolean, item: string): string[] {
  const out: string[] = [];
  if (lane === "light" && item === "security-review") out.push("security review");
  if (lane === "full") {
    const full: Record<string, string[]> = {
      "design-check": ["design check"],
      "design-review": ["design review"],
      "design-security-review": ["design security review"],
      "architecture-review": ["architecture review"],
      "security-review": ["security review"],
      scenarios: ["scenario writer", "verifier"],
      "final-review": ["final review"],
    };
    out.push(...(full[item] ?? []));
  }
  if ((lane === "survey" || survey) && item === "design-review") out.push("survey review");
  return out;
}

const said = (s: string): string => JSON.stringify(s).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

function phaseOf(s: BarState, c: Check): number {
  if (c.name === "final review") return 3;
  if (c.milestone !== undefined) return 1;
  if (s.lane === "full" && c.name === "task review") return 2;
  if (s.lane === "full" && ["architecture review", "security review", "scenario writer", "verifier"].includes(c.name)) return 1;
  return 0;
}

function showWork(s: BarState, survey: boolean, out: (s: string) => void): void {
  out(`work: ${s.slug}  lane: ${escapeControls(describeLane({ lane: s.lane, survey, evidence: s.evidence }))}\n`);
  const name = (c: Check): string => (c.milestone === undefined ? c.name : `${c.name} ${c.milestone}`);
  const lines: { check: Check; text: string }[] = [
    ...s.met.map((m) => ({ check: m.check, text: `${name(m.check)}: ${m.note}` })),
    ...s.missing.map((m) => {
      const builder = m.check.name === "task review" && m.check.forRun !== undefined ? ` (builder ${m.check.forRun})` : "";
      return { check: m.check, text: `${name(m.check)}: missing: ${escapeControls(m.why)}${builder}` };
    }),
    ...s.notRequired.map((m) => ({ check: m.check, text: `${name(m.check)}: not required: ${m.why}` })),
    ...s.waived.flatMap((w) => waivedChecks(s.lane, survey, w.item).map((n) => ({ check: { name: n }, text: `${n}: waived (${said(w.said)})` }))),
  ];
  const milestone = (c: Check): number => Number(/^M(\d+)$/.exec(c.milestone ?? "")?.[1] ?? 0);
  const sorted = lines
    .map((l, i) => ({ ...l, i }))
    .sort(
      (a, b) =>
        phaseOf(s, a.check) - phaseOf(s, b.check) ||
        milestone(a.check) - milestone(b.check) ||
        CHECK_ORDER.indexOf(a.check.name) - CHECK_ORDER.indexOf(b.check.name) ||
        a.i - b.i,
    );
  for (const l of sorted) out(`${l.text}\n`);
  for (const a of s.setAside) out(`set aside: ${a.run} ${escapeControls(a.role)}: ${escapeControls(a.why)}\n`);
  for (const r of s.earlyRuns) out(`early: ${r}: a merged builder run with no milestone before the final review\n`);
  for (const u of s.uncovered) out(`uncovered: ${u}\n`);
  out(`${waivedLine(s.waived)}\n`);
}

function waivedLine(w: readonly { item: string; said: string }[]): string {
  return w.length === 0 ? "waived: none" : `waived: ${w.map((x) => `${x.item} (${said(x.said)})`).join(", ")}`;
}

/** The waived items, in `waivedSet`'s order, each with the words of the latest block that waived it. */
function waivedNow(events: readonly WaiverEvent[]): { item: string; said: string }[] {
  return [...waivedSet(events)].map((item) => {
    let words = "";
    for (const ev of events) if (ev.kind === "waive" && waivedSet([ev]).has(item)) words = ev.said ?? "";
    return { item, said: words };
  });
}

// ---------------------------------------------------------------------------------------------
// waive and restore

const two = (n: number): string => String(n).padStart(2, "0");
function stamp(d: Date): string {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

function projectOf(ctx: WorkContext, env: NodeJS.ProcessEnv): string {
  const project = recordedProject(ctx.workspace, env);
  if (project === undefined) {
    throw new FactoryError("project-unrecorded", "the workspace records no project (factory.project in its git config): factory-init or factory-upgrade records it", 65);
  }
  return project;
}

function ledgerOf(workspace: string): string {
  const dir = join(workspace, "ledger");
  let ok = false;
  try {
    ok = statSync(dir).isDirectory();
  } catch {
    ok = false;
  }
  if (!ok) throw new FactoryError("bad-ledger", `${escapeControls(dir)} is not a folder: factory-init makes it`, 65);
  return join(dir, "progress.md");
}

/** The owner's real gate reads: `ps`, the process, HOME, the clock, the settings files and `/dev/tty`. */
function realGateIo(env: NodeJS.ProcessEnv, cwd: string): GateIo {
  return {
    cwd,
    ps: () =>
      runOk("/bin/ps", ["-ww", "-ax", "-o", "pid=,ppid=,tty=,etime=,command="], { env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }).stdout,
    selfPid: process.pid,
    home: layout(env).home,
    nowMs: () => Date.now(),
    readText: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    openTty: (): TtyIo | undefined => {
      let fd: number;
      try {
        fd = openSync("/dev/tty", "r+");
      } catch {
        return undefined;
      }
      return {
        write: (s) => {
          writeSync(fd, s);
        },
        readLine: () => {
          const bytes: number[] = [];
          const one = Buffer.alloc(1);
          for (;;) {
            let n: number;
            try {
              n = readSync(fd, one, 0, 1, null);
            } catch {
              return undefined;
            }
            if (n === 0) return bytes.length === 0 ? undefined : Buffer.from(bytes).toString("utf8");
            if (one[0] === 0x0a) return Buffer.from(bytes).toString("utf8");
            bytes.push(one[0] ?? 0);
          }
        },
        close: () => closeSync(fd),
      };
    },
  };
}

function waive(a: Extract<BarArgs, { command: "waive" }>, argv: string[], env: NodeJS.ProcessEnv, io: BarIo, cwd: string, out: (s: string) => void): void {
  const l = layout(env);
  const ctx = workContext(a.workspace, env);
  const items = parseWaiverItems(a.items.join(","), { builders: builderRoles(ctx.workspace, l.pluginRoot) });
  const project = projectOf(ctx, env);
  const ledger = ledgerOf(ctx.workspace);
  const before = waivedSet(readWaivers(l, project, a.slug));
  const { stdout: _o, stderr: _e, lockWaitMs, ...gate } = io;
  const block = formatWaiverBlock({ at: stamp(new Date()), kind: "waive", items, said: a.said });
  gatedWrite(
    {
      workspace: ctx.workspace,
      argv: ["factory-bar", ...argv],
      block,
      write: () => {
        // The ledger line goes in under the waivers' lock, once the block is written (spec 6.4).
        const after = (): void => {
          const line = `waiver: ${a.slug} ${items.join(",")} ${said(a.said)}`;
          try {
            appendFileSync(ledger, `\n## ${stamp(new Date())} — ${line}\n`);
          } catch (e) {
            const file = join(l.configRoot, "waivers", project, `${a.slug}.md`);
            const why = e instanceof Error ? e.message : String(e);
            throw new FactoryError(
              "ledger-unwritten",
              `the waiver block was written to ${escapeControls(file)}, but its ledger line could not be appended to ${escapeControls(ledger)} (${escapeControls(why)}): add it yourself: ${escapeControls(line)}`,
              65,
            );
          }
        };
        appendWaiver(l, project, a.slug, { at: "", kind: "waive", items, said: a.said }, lockWaitMs === undefined ? { after } : { lockWaitMs, after });
      },
    },
    { ...realGateIo(env, cwd), ...gate },
  );
  const all = items.flatMap((i) => (i === "prototype" ? [...CHECK_ITEMS] : [i]));
  for (const item of [...new Set(all)]) if (before.has(item)) out(`note: ${item} is already waived for ${a.slug}\n`);
  out(`${waivedLine(waivedNow(readWaivers(l, project, a.slug)))}\n`);
}

function restore(a: Extract<BarArgs, { command: "restore" }>, env: NodeJS.ProcessEnv, io: BarIo, out: (s: string) => void): void {
  const l = layout(env);
  const ctx = workContext(a.workspace, env);
  const items = parseWaiverItems(a.items.join(","), { builders: builderRoles(ctx.workspace, l.pluginRoot) });
  const project = projectOf(ctx, env);
  const before = waivedSet(readWaivers(l, project, a.slug));
  const all = items.flatMap((i) => (i === "prototype" ? [...CHECK_ITEMS] : [i]));
  for (const item of [...new Set(all)]) if (!before.has(item)) out(`note: ${item} is not waived for ${a.slug}\n`);
  appendWaiver(l, project, a.slug, { at: "", kind: "restore", items }, io.lockWaitMs === undefined ? {} : { lockWaitMs: io.lockWaitMs });
  out(`${waivedLine(waivedNow(readWaivers(l, project, a.slug)))}\n`);
}

// ---------------------------------------------------------------------------------------------

/** Runs `factory-bar` on `argv`; returns its exit code. */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env, io: BarIo = {}): number {
  const out = io.stdout ?? ((s: string) => void process.stdout.write(s));
  const err = io.stderr ?? ((s: string) => void process.stderr.write(s));
  const cwd = io.cwd ?? process.cwd();
  try {
    const a = parseBarArgs(argv, cwd);
    if (a.command === "waive") {
      waive(a, argv, env, io, cwd, out);
      return 0;
    }
    if (a.command === "restore") {
      restore(a, env, io, out);
      return 0;
    }
    const l = layout(env);
    const ctx = workContext(a.workspace, env);
    checkSettings(ctx, l);
    if (a.work === undefined) {
      let text = "";
      showConfig(ctx.c, (s) => {
        text += s;
      });
      out(text);
      return 0;
    }
    const s = barState({ workspace: ctx.workspace, slug: a.work, c: ctx.c, g: ctx.g, main: ctx.mainBranch, l });
    let text = "";
    showWork(s, SURVEY_SLUG.test(a.work), (x) => {
      text += x;
    });
    out(text);
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    err(`factory-bar: ${e.code}: ${e.message}\n`);
    if (e.code === "usage") err(`${USAGE}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
