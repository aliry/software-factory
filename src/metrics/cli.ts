import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ROLES } from "../config/resolve.ts";
import { BUDGET_UNITS, ENGINE_NAME, USAGE_KEYS } from "../engines/engine.ts";
import type { BudgetUnit, UsageKey } from "../engines/engine.ts";
import { FactoryError } from "../lib/errors.ts";
import { readRegular } from "../lib/no-link.ts";
import { MILESTONE_FORM, MILESTONE_ID, ROLE_NAME, RUN_ID_FORM, WORK_SLUG } from "../run/args.ts";
import { readRun, runFolders } from "../run/status.ts";
import type { RunRecord } from "../run/status.ts";

export const USAGE =
  "usage: factory-metrics --work <slug> | --milestone <id> | --all | --supervision [--work <slug>] [--workspace <dir>]";

/**
 * What to count: a piece of work's runs, a milestone's, every run by its piece of work, or the
 * supervision table of every run or of a piece of work's.
 */
export type MetricsArgs = {
  /** As given; when absent, `$CLAUDE_PROJECT_DIR`, else the current folder. */
  workspace?: string;
} & ({ milestone: string } | { work: string } | { all: true } | { supervision: true; work: string | undefined });

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/**
 * Throws `usage` (exit 64) unless exactly one of `--work`, `--milestone` and `--all` is given, well
 * formed, or `--supervision` with at most `--work`.
 */
export function parseMetricsArgs(argv: string[]): MetricsArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        work: { type: "string" },
        milestone: { type: "string" },
        all: { type: "boolean" },
        supervision: { type: "boolean" },
        workspace: { type: "string" },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0] ?? ""}`);
  if (v.supervision === true) {
    if (v.milestone !== undefined || v.all === true) throw usage("--supervision takes only --work");
    if (v.workspace === "") throw usage("--workspace is empty");
    if (v.work !== undefined && !WORK_SLUG.test(v.work)) throw usage(`not a piece of work's slug: ${v.work}`);
    return { supervision: true, work: v.work, workspace: v.workspace };
  }
  const given = [v.work !== undefined, v.milestone !== undefined, v.all === true].filter(Boolean).length;
  if (given !== 1) throw usage("give exactly one of --work, --milestone and --all");
  if (v.workspace === "") throw usage("--workspace is empty");
  if (v.work !== undefined) {
    if (!WORK_SLUG.test(v.work)) throw usage(`not a piece of work's slug: ${v.work}`);
    return { work: v.work, workspace: v.workspace };
  }
  if (v.milestone !== undefined) {
    if (!MILESTONE_ID.test(v.milestone)) throw usage(`not a milestone id: ${v.milestone}`);
    return { milestone: v.milestone, workspace: v.workspace };
  }
  return { all: true, workspace: v.workspace };
}

/** `--workspace`, else `$CLAUDE_PROJECT_DIR`, else the current folder (as `factory-briefing` finds it), absolute. */
export function workspaceOf(args: MetricsArgs, env: NodeJS.ProcessEnv, cwd: string): string {
  return resolve(cwd, args.workspace ?? (env.CLAUDE_PROJECT_DIR || "."));
}

/** The workspace's run records that can be read, in run order, and a count of those that can't. */
export interface Records {
  runs: RunRecord[];
  /** The `runs/` folder each record was read from. */
  folders: Map<RunRecord, string>;
  /** Run folders whose record can't be read. */
  unreadable: number;
}

/** A set of runs' numbers, from their records. */
export interface Metrics {
  /** Runs by role, in the role table's order, then other roles by name. */
  byRole: [string, number][];
  /** Runs by engine (a record with none is Claude's), Claude first, then by name. */
  byEngine: [string, number][];
  limitStops: number;
  failed: number;
  stopped: number;
  /** Worker time: the ended runs' durations. */
  durationMs: number;
  costUsd: number;
  /** The usage counts the engines reported besides a cost. */
  usage: Record<UsageKey, number>;
}

/** A group of runs: how many, their worker time and their reported cost. */
export interface Tally {
  runs: number;
  durationMs: number;
  costUsd: number;
  usage: Record<UsageKey, number>;
}

/** A count, a duration or a cost as recorded: a finite number not below 0. */
function amount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

/** The engine a record names; one from before engines were recorded is Claude's. */
function engineOf(r: RunRecord): string {
  return r.engine ?? "claude";
}

function noUsage(): Record<UsageKey, number> {
  return { "premium-requests": 0, "ai-credits": 0 };
}

/** Adds `r`'s usage counts to `u`, a bad amount as 0. */
function addUsage(u: Record<UsageKey, number>, r: RunRecord): void {
  for (const key of USAGE_KEYS) u[key] += amount(r.usage?.[key]);
}

/** True when `v` is absent, or a plain object whose keys are all usage keys (their amounts aren't judged). */
function usageShaped(v: unknown): boolean {
  if (v === undefined) return true;
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const keys: readonly string[] = USAGE_KEYS;
  return Object.keys(v).every((k) => keys.includes(k));
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const NUMERIC = new Intl.Collator("en", { numeric: true });

/** Milestone ids and slugs in id order: `M2` before `M10`, then by name. */
function byId(a: string, b: string): number {
  return NUMERIC.compare(a, b) || byName(a, b);
}

/** True when `v` is absent, or a string `pattern` takes: anything else is a record not to trust. */
function absentOr(v: unknown, pattern: RegExp): boolean {
  return v === undefined || (typeof v === "string" && pattern.test(v));
}

/**
 * Reads every run folder of `workspace/runs/` (names of the run-id form only). A folder whose
 * `run.json` can't be read, isn't a run record, or names a role, a milestone or a piece of work
 * that isn't a role name, of a milestone id's form (`MILESTONE_FORM`: an older record's reserved
 * name still counts) or a slug counts as unreadable, and so does one whose `engine` isn't of a name's
 * form (`ENGINE_NAME`) or whose `usage` isn't an object of usage keys only (`USAGE_KEYS`). Reads only.
 */
export function readRecords(workspace: string): Records {
  const runsDir = join(workspace, "runs");
  let folders: string[];
  try {
    folders = runFolders(runsDir);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw new FactoryError("unreadable-runs", `can't list ${runsDir} (${code ?? "error"})`);
    folders = [];
  }
  const records: Records = { runs: [], folders: new Map(), unreadable: 0 };
  for (const name of folders) {
    let r: RunRecord;
    try {
      r = readRun(join(runsDir, name));
    } catch (e) {
      if (!(e instanceof FactoryError)) throw e;
      records.unreadable++;
      continue;
    }
    if (
      !ROLE_NAME.test(r.role) ||
      !absentOr(r.milestone, MILESTONE_FORM) ||
      !absentOr(r.work, WORK_SLUG) ||
      !absentOr(r.engine, ENGINE_NAME) ||
      !usageShaped(r.usage)
    ) {
      records.unreadable++;
      continue;
    }
    records.runs.push(r);
    records.folders.set(r, name);
  }
  return records;
}

/** A running run's worker time is not yet known: it adds none. */
function workerTime(r: RunRecord): number {
  return r.state === "running" ? 0 : amount(r.durationMs);
}

/** Sums `runs`. A `running` run counts by role but adds no worker time; its reported cost, if any, counts. */
export function collectMetrics(runs: RunRecord[]): Metrics {
  const counts = new Map<string, number>();
  const engines = new Map<string, number>();
  const m: Metrics = {
    byRole: [],
    byEngine: [],
    limitStops: 0,
    failed: 0,
    stopped: 0,
    durationMs: 0,
    costUsd: 0,
    usage: noUsage(),
  };
  for (const r of runs) {
    counts.set(r.role, (counts.get(r.role) ?? 0) + 1);
    engines.set(engineOf(r), (engines.get(engineOf(r)) ?? 0) + 1);
    if (r.state === "stopped-limit") m.limitStops++;
    if (r.state === "failed") m.failed++;
    if (r.state === "stopped") m.stopped++;
    m.durationMs += workerTime(r);
    m.costUsd += amount(r.costUsd);
    addUsage(m.usage, r);
  }
  const others = [...counts.keys()].filter((role) => !ROLES.includes(role)).sort(byName);
  for (const role of [...ROLES, ...others]) {
    const n = counts.get(role);
    if (n !== undefined) m.byRole.push([role, n]);
  }
  m.byEngine = [...engines.entries()].sort(([a], [b]) => (a === "claude" ? -1 : b === "claude" ? 1 : byName(a, b)));
  return m;
}

/** `runs` grouped by `key` (`""` for a run it gives none), in id order, the group `""` last. */
export function tallyBy(runs: RunRecord[], key: (r: RunRecord) => string | undefined): [string, Tally][] {
  const groups = new Map<string, Tally>();
  for (const r of runs) {
    const k = key(r) ?? "";
    const g = groups.get(k) ?? { runs: 0, durationMs: 0, costUsd: 0, usage: noUsage() };
    g.runs++;
    g.durationMs += workerTime(r);
    g.costUsd += amount(r.costUsd);
    addUsage(g.usage, r);
    groups.set(k, g);
  }
  return [...groups.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : byId(a, b)));
}

/** A run's supervision, from its record alone (spec 5.6.6): never a log, a steer's text or a report. */
export interface Supervision {
  runs: number;
  /** Stopped at the time cap (`reason: timeout`). */
  cap: number;
  /** Stopped at the budget (`reason: budget`). */
  budget: number;
  /** Stopped by a signal (`reason: SIGTERM` and the like). */
  signal: number;
  /** `longestSilenceS` at least `stallMinutes` × 60; a record without `stallMinutes` never is. */
  stalled: number;
  /** A run with at least one steer `sent` (spec 5.6.4). */
  steered: number;
  /** The steers its records hold, by outcome: `sent`, `late` and `refused` (an `unsent` one is none). */
  steersSent: number;
  steersLate: number;
  steersRefused: number;
  /** A run some record `continues`. */
  continued: number;
  /** A run moved off the coordinator's subscription past its reserve (a `reserve` in its record; spec 5.6.7). */
  moved: number;
  /** Over the runs that ended `done`: what each spent, per unit, and its longest silence. */
  spent: Record<BudgetUnit, number[]>;
  silenceS: number[];
}

/** The runs some record (of any work) continues. */
export function continuedIds(runs: RunRecord[]): Set<string> {
  return new Set(runs.flatMap((r) => (typeof r.continues === "string" ? [r.continues] : [])));
}

/** True when `r`'s longest silence reached its stall limit, both recorded. */
function stalled(r: RunRecord): boolean {
  const limit = r.stallMinutes;
  const silence = r.longestSilenceS;
  return (
    typeof limit === "number" && Number.isFinite(limit) && limit > 0 &&
    typeof silence === "number" && Number.isFinite(silence) && silence >= limit * 60
  );
}

/** How many of `r`'s recorded steers ended `outcome`; a record whose `steers` isn't a list holds none. */
function steersOf(r: RunRecord, outcome: string): number {
  const steers: unknown = r.steers;
  if (!Array.isArray(steers)) return 0;
  return steers.filter((x: unknown) => typeof x === "object" && x !== null && (x as Record<string, unknown>).outcome === outcome).length;
}

/** What `r` spent in `unit`, when its record holds a figure. */
function spentIn(r: RunRecord, unit: BudgetUnit): number | undefined {
  const spent: unknown = r.spent;
  if (typeof spent !== "object" || spent === null || Array.isArray(spent)) return undefined;
  const v: unknown = (spent as Record<string, unknown>)[unit];
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function noSupervision(): Supervision {
  const spent = {} as Record<BudgetUnit, number[]>;
  for (const unit of BUDGET_UNITS) spent[unit] = [];
  return {
    runs: 0, cap: 0, budget: 0, signal: 0, stalled: 0, steered: 0, steersSent: 0, steersLate: 0, steersRefused: 0,
    continued: 0, moved: 0, spent, silenceS: [],
  };
}

/** Adds `r` to `s`; `continued` holds the ids some record continues (`continuedIds`). */
function addSupervision(s: Supervision, r: RunRecord, continued: Set<string>): void {
  s.runs++;
  if (r.state === "stopped") {
    if (r.reason === "timeout") s.cap++;
    else if (r.reason === "budget") s.budget++;
    else if (typeof r.reason === "string" && /^SIG[A-Z0-9]+$/.test(r.reason)) s.signal++;
  }
  if (stalled(r)) s.stalled++;
  const sent = steersOf(r, "sent");
  if (sent > 0) s.steered++;
  s.steersSent += sent;
  s.steersLate += steersOf(r, "late");
  s.steersRefused += steersOf(r, "refused");
  if (continued.has(r.id)) s.continued++;
  if (r.reserve !== undefined) s.moved++;
  if (r.state !== "done") return;
  for (const unit of BUDGET_UNITS) {
    const n = spentIn(r, unit);
    if (n !== undefined) s.spent[unit].push(n);
  }
  const silence = r.longestSilenceS;
  if (typeof silence === "number" && Number.isFinite(silence) && silence >= 0) s.silenceS.push(silence);
}

/** `runs`' supervision; `continued` as `continuedIds` gives it over every record. */
export function collectSupervision(runs: RunRecord[], continued: Set<string>): Supervision {
  const s = noSupervision();
  for (const r of runs) addSupervision(s, r, continued);
  return s;
}

/** `runs`' supervision per role and engine: roles in the role table's order, then by name; Claude first, then engines by name. */
export function supervisionBy(runs: RunRecord[], continued: Set<string>): [string, string, Supervision][] {
  const groups = new Map<string, Map<string, Supervision>>();
  for (const r of runs) {
    const byEngine = groups.get(r.role) ?? new Map<string, Supervision>();
    const s = byEngine.get(engineOf(r)) ?? noSupervision();
    addSupervision(s, r, continued);
    byEngine.set(engineOf(r), s);
    groups.set(r.role, byEngine);
  }
  const others = [...groups.keys()].filter((role) => !ROLES.includes(role)).sort(byName);
  const rows: [string, string, Supervision][] = [];
  for (const role of [...ROLES, ...others]) {
    const byEngine = groups.get(role);
    if (byEngine === undefined) continue;
    const engines = [...byEngine.keys()].sort((a, b) => (a === "claude" ? -1 : b === "claude" ? 1 : byName(a, b)));
    for (const engine of engines) rows.push([role, engine, byEngine.get(engine) ?? noSupervision()]);
  }
  return rows;
}

/** A figure with at most two decimals, trailing zeros dropped; `—` for none (R181). */
function figure(n: number | undefined): string {
  return n === undefined ? "—" : String(Math.round(n * 100) / 100);
}

function median(ns: number[]): number | undefined {
  if (ns.length === 0) return undefined;
  const sorted = [...ns].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] ?? 0) + hi) / 2;
}

function largest(ns: number[]): number | undefined {
  return ns.length === 0 ? undefined : Math.max(...ns);
}

/**
 * The supervision table (spec 5.6.6, 5.6.7): a header, then a row per role and engine (a moved run's
 * is the engine it moved to), the cells left-aligned in columns two spaces apart. A median or a
 * maximum over no `done` run, or of a unit no `done` run spent, is `—`.
 */
export function supervisionTable(rows: [string, string, Supervision][]): string[] {
  const header = ["role", "engine", "runs", "cap", "budget", "signal", "stalled", "steered", "steers sent", "steers late", "steers refused", "continued", "moved"];
  for (const unit of BUDGET_UNITS) header.push(`done ${unit} median`, `done ${unit} max`);
  header.push("done silence s median", "done silence s max");
  const cells = [header];
  for (const [role, engine, s] of rows) {
    const row = [role, engine, ...[s.runs, s.cap, s.budget, s.signal, s.stalled, s.steered, s.steersSent, s.steersLate, s.steersRefused, s.continued, s.moved].map(String)];
    for (const unit of BUDGET_UNITS) row.push(figure(median(s.spent[unit])), figure(largest(s.spent[unit])));
    row.push(figure(median(s.silenceS)), figure(largest(s.silenceS)));
    cells.push(row);
  }
  const widths = header.map((_, i) => Math.max(...cells.map((row) => (row[i] ?? "").length)));
  return cells.map((row) => row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join("  ").trimEnd());
}

/** `supervision: <n> stalled, <n> budget-stopped, <n> steered, <n> continued`. */
export function formatSupervision(s: Supervision): string {
  return `supervision: ${s.stalled} stalled, ${s.budget} budget-stopped, ${s.steered} steered, ${s.continued} continued`;
}

/** `<h>h<mm>m`, to the nearest minute. */
export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

/** `$<x.xx>`: the sum rounded to cents. */
export function formatCost(usd: number): string {
  return `$${(Math.round(usd * 100) / 100).toFixed(2)}`;
}

const USAGE_UNITS: Readonly<Record<UsageKey, string>> = {
  "premium-requests": "premium requests",
  "ai-credits": "AI credits",
};

/**
 * R104: each amount with at most two decimals, trailing zeros dropped (`4`, `1.5`, `0.33`), as
 * `<n> premium requests` and `<m> AI credits`, joined by `, `, a zero amount left out; with none,
 * `none recorded`.
 */
export function formatUsage(u: Record<UsageKey, number>): string {
  const parts: string[] = [];
  for (const key of USAGE_KEYS) {
    const n = Math.round(u[key] * 100) / 100;
    if (n > 0) parts.push(`${n} ${USAGE_UNITS[key]}`);
  }
  return parts.length === 0 ? "none recorded" : parts.join(", ");
}

/** True when the rounded usage would print nothing. */
function usageZero(u: Record<UsageKey, number>): boolean {
  return formatUsage(u) === "none recorded";
}

/**
 * The lines for a set of runs, `name` naming it: ids, counts, durations and cost only. The engine
 * and usage lines come only when some run's engine isn't Claude.
 */
function summaryLines(name: string, m: Metrics): string[] {
  if (m.byRole.length === 0) return [`no runs for ${name}`];
  const engines = m.byEngine.some(([engine]) => engine !== "claude");
  return [
    `runs by role: ${m.byRole.map(([role, n]) => `${role} ${n}`).join(", ")}`,
    ...(engines ? [`runs by engine: ${m.byEngine.map(([engine, n]) => `${engine} ${n}`).join(", ")}`] : []),
    `limit stops: ${m.limitStops}`,
    `failed: ${m.failed}`,
    `stopped: ${m.stopped}`,
    `worker time: ${formatDuration(m.durationMs)}`,
    `reported cost: ${formatCost(m.costUsd)}`,
    ...(engines ? [`usage: ${formatUsage(m.usage)}`] : []),
  ];
}

/*
 * R164: the memory section's heading and the note-line form are copied from `src/memory/` on
 * purpose, never imported (S47: the metrics read only what the briefs held); Task 18's test holds
 * them equal to `SECTION_HEADING` and `NOTE_LINE`.
 */
const MEMORY_HEADING = "## From the factory's memory";
const NOTE_ID = /^- \[((?:mem|shared)-[1-9][0-9]{0,5}) · /;

/** The memory ids a brief's memory section holds, in the order its note lines give them. */
export function noteIds(brief: string): string[] {
  const ids: string[] = [];
  let inSection = false;
  for (const line of brief.split(/\r?\n/)) {
    if (line === MEMORY_HEADING) inSection = true;
    else if (/^#{1,2} /.test(line)) inSection = false;
    else if (inSection) {
      const id = NOTE_ID.exec(line)?.[1];
      if (id !== undefined) ids.push(id);
    }
  }
  return ids;
}

/** `mem-` ids before `shared-` ids, each in number order. */
function byMemoryId(a: string, b: string): number {
  const [sa = "", na = ""] = a.split("-");
  const [sb = "", nb = ""] = b.split("-");
  return sa === sb ? Number(na) - Number(nb) : sa === "mem" ? -1 : 1;
}

/** Lessons applied: each role's memory ids from its runs' `brief.md` copies, and the briefs that can't be read. */
export interface Lessons {
  byRole: [string, string[]][];
  /** Briefs that are a link, a folder or anything but a regular file with one name, or of a run whose id isn't its folder's. */
  unreadable: number;
}

/**
 * Reads `runs/<id>/brief.md` of each of `runs` (as `readRegular` does, so a link, a folder or a run
 * folder that is a link is unreadable; a run with no brief holds no ids; a run whose `id` is not of
 * `RUN_ID_FORM` or not the name of the folder `folders` gives it is unreadable, its brief not read)
 * and gathers the memory ids their memory sections hold, by role: roles by name, ids as `byMemoryId`, each once. Never reads a
 * memory store: the counts are of what the briefs carried (spec 5.3.7 point 4).
 */
export function lessonsApplied(workspace: string, runs: RunRecord[], folders: Map<RunRecord, string>): Lessons {
  const byRole = new Map<string, Set<string>>();
  let unreadable = 0;
  for (const r of runs) {
    if (!RUN_ID_FORM.test(r.id) || folders.get(r) !== r.id) {
      unreadable++;
      continue;
    }
    let brief: string | undefined;
    try {
      brief = readRegular(join(workspace, "runs", r.id, "brief.md"), workspace, "unreadable-brief");
    } catch (e) {
      if (!(e instanceof FactoryError)) throw e;
      unreadable++;
      continue;
    }
    const ids = noteIds(brief ?? "");
    if (ids.length === 0) continue;
    const set = byRole.get(r.role) ?? new Set<string>();
    for (const id of ids) set.add(id);
    byRole.set(r.role, set);
  }
  return {
    byRole: [...byRole.entries()].sort(([a], [b]) => byName(a, b)).map(([role, ids]) => [role, [...ids].sort(byMemoryId)]),
    unreadable,
  };
}

/** `lessons applied: <role> <id>, <id>; <role> <id>`, or `lessons applied: —` with none (R181). */
export function formatLessons(l: Lessons): string {
  const text = l.byRole.map(([role, ids]) => `${role} ${ids.join(", ")}`).join("; ");
  return `lessons applied: ${text === "" ? "—" : text}`;
}

/**
 * The lines `factory-metrics` prints: ids, counts, durations and cost only. `--milestone` gives the
 * milestone's runs by role and state. `--work` gives the same for the piece of work, then its runs
 * and worker time per milestone and for the runs with none, then the lessons applied
 * (`lessonsApplied`, from `workspace`'s run folders; a brief it can't read is an unreadable record). With a run of an engine other than Claude
 * among those counted, each adds the runs by engine and the usage (`formatUsage`). `--all` gives each
 * piece of work's runs, worker time, cost and its usage when any, then the runs that name none (records from before 0.2.0) as `unrecorded`.
 * `--work` ends with its `supervision:` line (`formatSupervision`). `--supervision` gives the
 * supervision table (`supervisionTable`) of every run, or of the piece of work's: from the records
 * alone, never a log or a brief.
 */
export function metricsLines(args: MetricsArgs, records: Records, workspace: string): string[] {
  let lines: string[];
  let unreadable = records.unreadable;
  if ("supervision" in args) {
    const runs = args.work === undefined ? records.runs : records.runs.filter((r) => r.work === args.work);
    lines = runs.length === 0
      ? [args.work === undefined ? "no runs" : `no runs for ${args.work}`]
      : supervisionTable(supervisionBy(runs, continuedIds(records.runs)));
  } else if ("milestone" in args) {
    lines = summaryLines(args.milestone, collectMetrics(records.runs.filter((r) => r.milestone === args.milestone)));
  } else if ("work" in args) {
    const runs = records.runs.filter((r) => r.work === args.work);
    lines = summaryLines(args.work, collectMetrics(runs));
    if (runs.length > 0) {
      const byMilestone = tallyBy(runs, (r) => r.milestone);
      for (const [milestone, g] of byMilestone) {
        if (milestone !== "") lines.push(`milestone ${milestone}: ${g.runs} runs, ${formatDuration(g.durationMs)}`);
      }
      const none = byMilestone.find(([milestone]) => milestone === "")?.[1];
      lines.push(`no milestone: ${none?.runs ?? 0} runs, ${formatDuration(none?.durationMs ?? 0)}`);
      const lessons = lessonsApplied(workspace, runs, records.folders);
      lines.push(formatLessons(lessons));
      unreadable += lessons.unreadable;
      lines.push(formatSupervision(collectSupervision(runs, continuedIds(records.runs))));
    }
  } else {
    lines = tallyBy(records.runs, (r) => r.work).map(
      ([work, g]) =>
        `${work === "" ? "unrecorded" : work}: ${g.runs} runs, ${formatDuration(g.durationMs)}, ${formatCost(g.costUsd)}` +
        (usageZero(g.usage) ? "" : `, ${formatUsage(g.usage)}`),
    );
    if (lines.length === 0) lines = ["no runs"];
  }
  if (unreadable > 0) lines.push(`unreadable records (all milestones): ${unreadable}`);
  return lines;
}

/**
 * Prints the numbers of a piece of work, a milestone or every piece of work, and returns the exit
 * code: 0; 64 for a usage error or a folder with no `factory.md`; 1 when `runs/` can't be listed.
 */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): number {
  let args: MetricsArgs;
  try {
    args = parseMetricsArgs(argv);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-metrics: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  const workspace = workspaceOf(args, env, cwd);
  if (!existsSync(join(workspace, "factory.md"))) {
    process.stderr.write(`factory-metrics: no-factory-md: no factory.md in ${workspace}\n`);
    return 64;
  }
  let records: Records;
  try {
    records = readRecords(workspace);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-metrics: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
  process.stdout.write(metricsLines(args, records, workspace).map((line) => `${line}\n`).join(""));
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
