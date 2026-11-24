import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { RUN_ID_FORM } from "./args.ts";
import type { Clearance, RoleKind } from "./roles.ts";

/** R9: the design's four states, plus `stopped` for a runner a signal interrupted. */
export type RunState = "running" | "done" | "failed" | "stopped-limit" | "stopped";
export type WorkerStatus = "DONE" | "DONE_WITH_CONCERNS" | "NEEDS_CONTEXT" | "BLOCKED" | "missing";

export const RUN_STATES: readonly RunState[] = ["running", "done", "failed", "stopped-limit", "stopped"];

/** `runs/<id>/run.json`: ids, codes, counts and durations, never the content of a brief or report. */
export interface RunRecord {
  id: string;
  role: string;
  /** The role's clearance when the run started (older records lack it). */
  clearance?: Clearance;
  /** The role's kind when the run started, which sets its parallel cap (older records lack it). */
  kind?: RoleKind;
  model: string;
  effort: string;
  milestone?: string;
  /** The base commit's sha. */
  base: string;
  branch: string;
  /** The branch's sha once it is back in the repo. */
  head?: string;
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
  fetched: boolean;
  /**
   * What changed outside the run while it ran (`compare`): `main-checkout-changed` (HEAD, its
   * ref or the status), `main-checkout-changed:.git/<path>` (`config`, `hooks/…`),
   * `workspace-changed:<path>` (control files only), or `integrity-unchecked`. Any entry makes it
   * exit 2, above 3 and 4: the state stays in the record.
   */
  integrity: string[];
  /** The code of a step after the worker (or of its reap) that failed, when one did. */
  failure?: string;
  /**
   * The run's folders left in the worktrees (`--keep`, or a failure that leaves the worker's work
   * in them): the clone, where it is, and its temp folder.
   */
  kept?: string[];
  /** How many of the worker's output pipes were still held after it ended and the reap, and cut off. */
  pipesCut?: number;
  /** The run folder's files that failed while the worker wrote them, by name and error code (`log.jsonl: ENOSPC`). */
  outputErrors?: string[];
}

/** R9's `status` line: `<state> <role> <pid> <resets-at|->`. */
export function statusLine(r: RunRecord): string {
  return `${r.state} ${r.role} ${r.pid} ${r.resetsAt ?? "-"}\n`;
}

/** Writes `path` through a temp file beside it and a rename, so a reader sees the old file or the new one. */
function writeAtomic(path: string, text: string): void {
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
    !("state" in v && RUN_STATES.some((s) => s === v.state))
  ) {
    throw new FactoryError("bad-run-record", `${path} is not a run record`);
  }
  return v as RunRecord;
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

/**
 * The runs whose record says `running` and whose runner is alive, oldest first. A folder with no
 * readable record yet (one just allocated) is skipped, and so is a `running` run whose runner
 * died (R9: the briefing reports those).
 */
export function liveRuns(runsDir: string, isAlive: (pid: number) => boolean = pidAlive): RunRecord[] {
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
    if (r.state === "running" && isAlive(r.pid)) live.push(r);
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
