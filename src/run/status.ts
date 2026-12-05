import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { run } from "../lib/proc.ts";
import { RUN_ID_FORM } from "./args.ts";
import type { Clearance, RoleKind } from "./roles.ts";
import type { BudgetUnit, UsageKey } from "../engines/engine.ts";

/** R9: the design's four states, plus `stopped` for a runner a signal, the time cap or its budget interrupted. */
export type RunState = "running" | "done" | "failed" | "stopped-limit" | "stopped";
export type WorkerStatus = "DONE" | "DONE_WITH_CONCERNS" | "NEEDS_CONTEXT" | "BLOCKED" | "missing";

export const RUN_STATES: readonly RunState[] = ["running", "done", "failed", "stopped-limit", "stopped"];

/**
 * A steer of the run (spec 5.6.4), by its number: when the runner took it (its file's time for one
 * never reached), its size and SHA-256, and what became of it, a `refused` one with its code.
 */
export interface Steer {
  n: number;
  at: string;
  bytes: number;
  sha256: string;
  outcome: "sent" | "late" | "refused" | "unsent";
  code?: string;
}

/** `runs/<id>/run.json`: ids, codes, counts and durations, never the content of a brief or report. */
export interface RunRecord {
  id: string;
  role: string;
  /** The role's clearance when the run started (older records lack it). */
  clearance?: Clearance;
  /** The role's kind when the run started, which sets its parallel cap (older records lack it). */
  kind?: RoleKind;
  /** Whether the run commits (`committing`), written on every record since 0.4.0 (R124). */
  commits?: boolean;
  /** The model sent, by the factory's name, after the Fable rule. */
  model: string;
  /** The effort sent, after the Fable rule. */
  effort: string;
  /** The worker's engine (older records lack it: Claude). */
  engine?: string;
  /** The engine's own id for `model`, when it differs from `model`. */
  engineModel?: string;
  /** Set when the Fable rule moved the run to Opus at `xhigh` (spec 7). */
  fableFallback?: true;
  /** Set when the run takes its prompt on its input and can be steered (spec 5.6.4). */
  steerable?: true;
  /** The run's steers, set at its end when its folder holds any (spec 5.6.4). */
  steers?: Steer[];
  /** The run's time cap in minutes, set when it started (older records lack it: no cap shown). */
  timeoutMinutes?: number;
  /**
   * The run's stall limit in minutes (`roleStall`), set when it started, only on an engine whose
   * silence means something (`stallMeaningful`): a record without it is never flagged as silent.
   */
  stallMinutes?: number;
  /**
   * The longest time, in whole seconds, the worker went without a line in its log: from its start
   * to its first line, between two lines, or from its last line to its exit. Set at the end.
   */
  longestSilenceS?: number;
  /**
   * The run's budget (`roleBudget`, spec 5.6.3), set when it started, only when one is set: its cap,
   * its unit, and the key and source it came from (`roles.builder.run-budget@profile`).
   */
  budget?: { cap: number; unit: BudgetUnit; from: string };
  /**
   * What the run spent, set at the end, budget or not, for every unit its engine meters: each the
   * larger of the meter's total and the engine's final account (spec 5.6.3).
   */
  spent?: Partial<Record<BudgetUnit, number>>;
  milestone?: string;
  /** The piece of work's slug (`--work`), when given. */
  work?: string;
  /** The run's task (`--task`, `TASK_FORM`), when given. */
  task?: string;
  /** The stopped run this one continues (`--continues`, spec 5.6.5), whose record gave its base, work, milestone and task. */
  continues?: string;
  /** The version of the plugin whose runner wrote the record (older records lack it: "unrecorded"). */
  plugin?: string;
  /** The base commit's sha. */
  base: string;
  branch: string;
  /** The branch's sha once it is back in the repo. */
  head?: string;
  /** The sha of the merge that took `head` onto its work branch: written only by `factory-merge` (R115). */
  merged?: string;
  clone: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  /** The runner's pid. */
  pid: number;
  exitCode?: number;
  state: RunState;
  reason?: string;
  workerStatus?: WorkerStatus;
  resetsAt?: string;
  sessionId?: string;
  numTurns?: number;
  costUsd?: number;
  /** The usage counts the engine reported besides a cost (Copilot's usage file): numbers only. */
  usage?: Partial<Record<UsageKey, number>>;
  /** Other models the engine says the run used, by their ids, sorted. */
  otherModels?: string[];
  fetched: boolean;
  /**
   * What changed outside the run while it ran (`compare`): `main-checkout-changed:.git/<path>`
   * (`config`, `hooks/…`), `workspace-changed:<path>` (control files only),
   * `workers-config-changed:<path>`, `workers-config-unchecked`, or `integrity-unchecked`. Any
   * entry makes it exit 2, above 3 and 4: the state stays in the record.
   */
  integrity: string[];
  /**
   * `changed` when the main checkout's HEAD, branch or status changed while the run ran
   * (`mainCheckoutChanged`): the owner's own work, which fails nothing. Absent otherwise.
   */
  mainCheckout?: "changed";
  /** The code of a step after the worker (or of its reap) that failed, when one did. */
  failure?: string;
  /**
   * How the engine's login step before the worker ended, when it failed (`engine-login-failed`):
   * `timeout`, `spawn-failed`, `signal-<SIG>` or `exit-<n>`. Never anything the step printed.
   */
  loginExit?: string;
  /**
   * The run's folders left in the worktrees (`--keep`, or a failure that leaves the worker's work
   * in them): the clone, where it is, and its temp folder.
   */
  kept?: string[];
  /** How many of the worker's output pipes were still held after it ended and the reap, and cut off. */
  pipesCut?: number;
  /** The run folder's files that failed while the worker wrote them, by name and error code (`log.jsonl: ENOSPC`). */
  outputErrors?: string[];
  /**
   * How the coordinator closed a run that didn't end `done` (`factory-run --close`):
   * `replaced-by <run-id>` or `abandoned`. The briefing no longer lists a closed run.
   */
  handled?: string;
  /**
   * A run moved off the coordinator's Claude subscription past its reserve (spec 5.6.7): the engine
   * it moved from, why (the window past `reserve.at`, `rejected`, or `unknown`), the windows' use in
   * whole percents, and when the reading was taken.
   */
  reserve?: {
    from: string;
    reason: "five-hour" | "weekly" | "rejected" | "unknown";
    windows: { fiveHour?: number; sevenDay?: number };
    readAt?: string;
  };
}

/** R9's `status` line: `<state> <role> <pid> <resets-at|->`. */
export function statusLine(r: RunRecord): string {
  return `${r.state} ${r.role} ${r.pid} ${r.resetsAt ?? "-"}\n`;
}

/** Writes `path` through a temp file beside it and a rename, so a reader sees the old file or the new one. */
export function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** Writes `runDir/status` (the R9 line) and `runDir/run.json`, each atomically. */
export function writeStatus(runDir: string, r: RunRecord): void {
  writeAtomic(join(runDir, "run.json"), `${JSON.stringify(r, null, 2)}\n`);
  writeAtomic(join(runDir, "status"), statusLine(r));
}

/** Reads `runDir/run.json`. Throws `bad-run-record` when it is missing, unparseable or not a run record. */
export function readRun(runDir: string): RunRecord {
  const path = join(runDir, "run.json");
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new FactoryError("bad-run-record", `can't read ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (
    typeof v !== "object" ||
    v === null ||
    !("id" in v && typeof v.id === "string") ||
    !("role" in v && typeof v.role === "string") ||
    !("pid" in v && isPid(v.pid)) ||
    !("state" in v && RUN_STATES.some((s) => s === v.state)) ||
    ("reserve" in v && !isReserve(v.reserve))
  ) {
    throw new FactoryError("bad-run-record", `${path} is not a run record`);
  }
  return v as RunRecord;
}

const RESERVE_REASONS: readonly unknown[] = ["five-hour", "weekly", "rejected", "unknown"];
const RESERVE_KEYS: readonly string[] = ["from", "reason", "windows", "readAt"];
const isPercent = (x: unknown): boolean => x === undefined || (typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 100);

/** A record's `reserve`, strictly: its keys alone, each of its form. */
function isReserve(v: unknown): boolean {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  if (!Object.keys(v).every((k) => RESERVE_KEYS.includes(k))) return false;
  const r = v as { from?: unknown; reason?: unknown; windows?: unknown; readAt?: unknown };
  if (typeof r.from !== "string" || !RESERVE_REASONS.includes(r.reason)) return false;
  if (r.readAt !== undefined && (typeof r.readAt !== "string" || Number.isNaN(Date.parse(r.readAt)))) return false;
  const w = r.windows;
  if (typeof w !== "object" || w === null || Array.isArray(w)) return false;
  if (!Object.keys(w).every((k) => k === "fiveHour" || k === "sevenDay")) return false;
  const ws = w as { fiveHour?: unknown; sevenDay?: unknown };
  return isPercent(ws.fiveHour) && isPercent(ws.sevenDay);
}

/** The run folders in `runsDir`, by number. */
export function runFolders(runsDir: string): string[] {
  return readdirSync(runsDir)
    .filter((name) => RUN_ID_FORM.test(name))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

const runIdOf = (n: number): string => `r${String(n).padStart(4, "0")}`;

/** The number after the highest run folder's, 1 when there is none (or no `runsDir`). */
function nextNumber(runsDir: string): number {
  if (!existsSync(runsDir)) return 1;
  return Math.max(0, ...runFolders(runsDir).map((name) => Number(name.slice(1)))) + 1;
}

/** The id `allocateRunId` would try first, without making anything (for a dry run). */
export function nextRunId(runsDir: string): string {
  return runIdOf(nextNumber(runsDir));
}

/**
 * Makes `runsDir/<id>` for the next run id (R8: `r0001`, `r0002`, …) and returns the id. The
 * `mkdir` is the claim: a runner that loses the race to an id gets `EEXIST` and takes the next.
 */
export function allocateRunId(runsDir: string): string {
  mkdirSync(runsDir, { recursive: true });
  let n = nextNumber(runsDir);
  for (;;) {
    const id = runIdOf(n);
    try {
      mkdirSync(join(runsDir, id));
      return id;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      n++;
    }
  }
}

/** A pid that names one process: a positive integer (`kill` reads 0 and negatives as process groups). */
function isPid(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

/** True while a process with this pid exists (one owned by another user included). Only a positive integer counts. */
export function pidAlive(pid: number): boolean {
  if (!isPid(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether a run's runner lives: `unverified` when its pid lives but can't be shown to be the runner's. */
export type Liveness = "alive" | "gone" | "unverified";

/** How long process `pid` has run, in whole seconds, from `ps -o etime=` (`[[dd-]hh:]mm:ss`); undefined when ps can't tell. */
function elapsedSeconds(pid: number): number | undefined {
  const r = run("/bin/ps", ["-o", "etime=", "-p", String(pid)], { env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } });
  if (r.status !== 0) return undefined;
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(r.stdout);
  if (!m) return undefined;
  const [days, hours, minutes, seconds] = [m[1], m[2], m[3], m[4]].map((v) => Number(v ?? "0"));
  return (((days ?? 0) * 24 + (hours ?? 0)) * 60 + (minutes ?? 0)) * 60 + (seconds ?? 0);
}

/**
 * The one liveness rule for a run's runner, the briefing's: its pid exists (`pidAlive`) and that
 * process started no later than the run did (`startedAt`), with a margin of 2 s, since `ps`
 * counts whole seconds. A process that started later holds the pid of a runner that is gone. When
 * `startedAt` can't be read, or `ps` can't tell, it is `unverified`: never shown as gone.
 */
export function runnerLiveness(pid: number, startedAt: string, now = Date.now()): Liveness {
  if (!pidAlive(pid)) return "gone";
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return "unverified";
  const secs = elapsedSeconds(pid);
  if (secs === undefined) return pidAlive(pid) ? "unverified" : "gone";
  return now - secs * 1000 <= started + 2000 ? "alive" : "gone";
}

/** True unless the record's runner is shown gone (`runnerLiveness`): an unverified one counts. */
const notGone = (r: RunRecord): boolean => runnerLiveness(r.pid, r.startedAt) !== "gone";

/**
 * The runs whose record says `running` and whose runner isn't shown gone (`runnerLiveness`, so an
 * unverified one counts and a cap fails closed), oldest first. A folder with no readable record
 * yet (one just allocated) is skipped, and so is a `running` run whose runner died, or whose pid
 * a later process reuses (R9: the briefing reports those).
 */
export function liveRuns(runsDir: string, isLive: (r: RunRecord) => boolean = notGone): RunRecord[] {
  let folders: string[];
  try {
    folders = runFolders(runsDir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const live: RunRecord[] = [];
  for (const name of folders) {
    let r: RunRecord;
    try {
      r = readRun(join(runsDir, name));
    } catch {
      continue;
    }
    if (r.state === "running" && isLive(r)) live.push(r);
  }
  return live;
}

const STATUS_LINE = /^STATUS: (DONE_WITH_CONCERNS|DONE|NEEDS_CONTEXT|BLOCKED)\b/;

/** The worker's status: the first report line that matches `STATUS: <status>`, else `missing`. */
export function workerStatusOf(report: string | undefined): WorkerStatus {
  for (const line of (report ?? "").split(/\r?\n/)) {
    const m = STATUS_LINE.exec(line);
    if (m?.[1] === "DONE_WITH_CONCERNS" || m?.[1] === "DONE" || m?.[1] === "NEEDS_CONTEXT" || m?.[1] === "BLOCKED") {
      return m[1];
    }
  }
  return "missing";
}
