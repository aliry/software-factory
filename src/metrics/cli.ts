import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ROLES } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { MILESTONE_FORM, MILESTONE_ID, ROLE_NAME, WORK_SLUG } from "../run/args.ts";
import { readRun, runFolders } from "../run/status.ts";
import type { RunRecord } from "../run/status.ts";

export const USAGE = "usage: factory-metrics --work <slug> | --milestone <id> | --all [--workspace <dir>]";

/** What to count: a piece of work's runs, a milestone's, or every run by its piece of work. */
export type MetricsArgs = {
  /** As given; when absent, `$CLAUDE_PROJECT_DIR`, else the current folder. */
  workspace?: string;
} & ({ milestone: string } | { work: string } | { all: true });

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** Throws `usage` (exit 64) unless exactly one of `--work`, `--milestone` and `--all` is given, well formed. */
export function parseMetricsArgs(argv: string[]): MetricsArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        work: { type: "string" },
        milestone: { type: "string" },
        all: { type: "boolean" },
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
  /** Run folders whose record can't be read. */
  unreadable: number;
}

/** A set of runs' numbers, from their records. */
export interface Metrics {
  /** Runs by role, in the role table's order, then other roles by name. */
  byRole: [string, number][];
  limitStops: number;
  failed: number;
  stopped: number;
  /** Worker time: the ended runs' durations. */
  durationMs: number;
  costUsd: number;
}

/** A group of runs: how many, their worker time and their reported cost. */
export interface Tally {
  runs: number;
  durationMs: number;
  costUsd: number;
}

/** A count, a duration or a cost as recorded: a finite number not below 0. */
function amount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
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
 * name still counts) or a slug counts as unreadable. Reads only.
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
  const records: Records = { runs: [], unreadable: 0 };
  for (const name of folders) {
    let r: RunRecord;
    try {
      r = readRun(join(runsDir, name));
    } catch (e) {
      if (!(e instanceof FactoryError)) throw e;
      records.unreadable++;
      continue;
    }
    if (!ROLE_NAME.test(r.role) || !absentOr(r.milestone, MILESTONE_FORM) || !absentOr(r.work, WORK_SLUG)) {
      records.unreadable++;
      continue;
    }
    records.runs.push(r);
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
  const m: Metrics = { byRole: [], limitStops: 0, failed: 0, stopped: 0, durationMs: 0, costUsd: 0 };
  for (const r of runs) {
    counts.set(r.role, (counts.get(r.role) ?? 0) + 1);
    if (r.state === "stopped-limit") m.limitStops++;
    if (r.state === "failed") m.failed++;
    if (r.state === "stopped") m.stopped++;
    m.durationMs += workerTime(r);
    m.costUsd += amount(r.costUsd);
  }
  const others = [...counts.keys()].filter((role) => !ROLES.includes(role)).sort(byName);
  for (const role of [...ROLES, ...others]) {
    const n = counts.get(role);
    if (n !== undefined) m.byRole.push([role, n]);
  }
  return m;
}

/** `runs` grouped by `key` (`""` for a run it gives none), in id order, the group `""` last. */
export function tallyBy(runs: RunRecord[], key: (r: RunRecord) => string | undefined): [string, Tally][] {
  const groups = new Map<string, Tally>();
  for (const r of runs) {
    const k = key(r) ?? "";
    const g = groups.get(k) ?? { runs: 0, durationMs: 0, costUsd: 0 };
    g.runs++;
    g.durationMs += workerTime(r);
    g.costUsd += amount(r.costUsd);
    groups.set(k, g);
  }
  return [...groups.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : byId(a, b)));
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

/** The lines for a set of runs, `name` naming it: ids, counts, durations and cost only. */
function summaryLines(name: string, m: Metrics): string[] {
  if (m.byRole.length === 0) return [`no runs for ${name}`];
  return [
    `runs by role: ${m.byRole.map(([role, n]) => `${role} ${n}`).join(", ")}`,
    `limit stops: ${m.limitStops}`,
    `failed: ${m.failed}`,
    `stopped: ${m.stopped}`,
    `worker time: ${formatDuration(m.durationMs)}`,
    `reported cost: ${formatCost(m.costUsd)}`,
  ];
}

/**
 * The lines `factory-metrics` prints: ids, counts, durations and cost only. `--milestone` gives the
 * milestone's runs by role and state. `--work` gives the same for the piece of work, then its runs
 * and worker time per milestone and for the runs with none. `--all` gives each piece of work's runs,
 * worker time and cost, then the runs that name none (records from before 0.2.0) as `unrecorded`.
 */
export function metricsLines(args: MetricsArgs, records: Records): string[] {
  let lines: string[];
  if ("milestone" in args) {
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
    }
  } else {
    lines = tallyBy(records.runs, (r) => r.work).map(
      ([work, g]) =>
        `${work === "" ? "unrecorded" : work}: ${g.runs} runs, ${formatDuration(g.durationMs)}, ${formatCost(g.costUsd)}`,
    );
    if (lines.length === 0) lines = ["no runs"];
  }
  if (records.unreadable > 0) lines.push(`unreadable records (all milestones): ${records.unreadable}`);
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
  process.stdout.write(metricsLines(args, records).map((line) => `${line}\n`).join(""));
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
