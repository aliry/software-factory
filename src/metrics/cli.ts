import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ROLES } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { ROLE_NAME } from "../run/args.ts";
import { readRun, runFolders } from "../run/status.ts";
import type { RunRecord } from "../run/status.ts";

export const USAGE = "usage: factory-metrics --milestone <id> [--workspace <dir>]";

export interface MetricsArgs {
  milestone: string;
  /** As given; when absent, `$CLAUDE_PROJECT_DIR`, else the current folder. */
  workspace?: string;
}

/** A milestone id: letters, digits, dashes and dots, 1 to 40 characters. */
const MILESTONE = /^[A-Za-z0-9.-]{1,40}$/;

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** Throws `usage` (exit 64) on a missing or malformed milestone id, or anything else. */
export function parseMetricsArgs(argv: string[]): MetricsArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { milestone: { type: "string" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0] ?? ""}`);
  if (v.milestone === undefined) throw usage("--milestone is required");
  if (!MILESTONE.test(v.milestone)) throw usage(`not a milestone id: ${v.milestone}`);
  if (v.workspace === "") throw usage("--workspace is empty");
  return { milestone: v.milestone, workspace: v.workspace };
}

/** `--workspace`, else `$CLAUDE_PROJECT_DIR`, else the current folder (as `factory-briefing` finds it), absolute. */
export function workspaceOf(args: MetricsArgs, env: NodeJS.ProcessEnv, cwd: string): string {
  return resolve(cwd, args.workspace ?? (env.CLAUDE_PROJECT_DIR || "."));
}

/** A milestone's numbers, from its runs' records. */
export interface Metrics {
  /** Runs by role, in the role table's order, then other roles by name. */
  byRole: [string, number][];
  limitStops: number;
  failed: number;
  stopped: number;
  durationMs: number;
  costUsd: number;
  /** Run folders whose record can't be read (any milestone's). */
  unreadable: number;
}

/** A count, a duration or a cost as recorded: a finite number not below 0. */
function amount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Reads every run folder of `workspace/runs/` (names of the run-id form only) and sums the
 * records of `milestone`. A folder whose `run.json` can't be read, isn't a run record or names a
 * role that isn't a role name counts as unreadable. A `running` run counts by role but adds no
 * duration; its reported cost, if any, counts.
 */
export function collectMetrics(workspace: string, milestone: string): Metrics {
  const runsDir = join(workspace, "runs");
  let folders: string[];
  try {
    folders = runFolders(runsDir);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw new FactoryError("unreadable-runs", `can't list ${runsDir} (${code ?? "error"})`);
    folders = [];
  }
  const counts = new Map<string, number>();
  const m: Metrics = { byRole: [], limitStops: 0, failed: 0, stopped: 0, durationMs: 0, costUsd: 0, unreadable: 0 };
  for (const name of folders) {
    let r: RunRecord;
    try {
      r = readRun(join(runsDir, name));
    } catch (e) {
      if (!(e instanceof FactoryError)) throw e;
      m.unreadable++;
      continue;
    }
    if (!ROLE_NAME.test(r.role)) {
      m.unreadable++;
      continue;
    }
    if (r.milestone !== milestone) continue;
    counts.set(r.role, (counts.get(r.role) ?? 0) + 1);
    if (r.state === "stopped-limit") m.limitStops++;
    if (r.state === "failed") m.failed++;
    if (r.state === "stopped") m.stopped++;
    if (r.state !== "running") m.durationMs += amount(r.durationMs);
    m.costUsd += amount(r.costUsd);
  }
  const others = [...counts.keys()].filter((role) => !ROLES.includes(role)).sort(byName);
  for (const role of [...ROLES, ...others]) {
    const n = counts.get(role);
    if (n !== undefined) m.byRole.push([role, n]);
  }
  return m;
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

/** The lines `factory-metrics` prints: ids, counts, durations and cost only. */
export function metricsLines(milestone: string, m: Metrics): string[] {
  const lines =
    m.byRole.length === 0
      ? [`no runs for ${milestone}`]
      : [
          `runs by role: ${m.byRole.map(([role, n]) => `${role} ${n}`).join(", ")}`,
          `limit stops: ${m.limitStops}`,
          `failed: ${m.failed}`,
          `stopped: ${m.stopped}`,
          `total duration: ${formatDuration(m.durationMs)}`,
          `reported cost: ${formatCost(m.costUsd)}`,
        ];
  if (m.unreadable > 0) lines.push(`unreadable records: ${m.unreadable}`);
  return lines;
}

/**
 * Prints a milestone's numbers and returns the exit code: 0; 64 for a usage error or a folder with
 * no `factory.md`; 1 when `runs/` can't be listed.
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
  let m: Metrics;
  try {
    m = collectMetrics(workspace, args.milestone);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-metrics: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
  process.stdout.write(metricsLines(args.milestone, m).map((line) => `${line}\n`).join(""));
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
