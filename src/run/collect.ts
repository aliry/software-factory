import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { toFactoryError } from "../lib/errors.ts";
import type { FactoryError } from "../lib/errors.ts";
import type { Engine, Outcome } from "../engines/engine.ts";
import { bringBranchBack, collectOutputs, takeClone } from "./clone.ts";
import type { TakenClone, WorkerGone } from "./clone.ts";
import { SANDBOX_EXEC, sandboxFor, STEPS_PROFILE_FILE, writeProfile } from "./setup.ts";
import type { Placed, Plan, RunIo } from "./setup.ts";
import { workerStatusOf } from "./status.ts";
import type { WorkerStatus } from "./status.ts";

/*
 * Steps 9-10 of a run: the outputs, the branch, and the outcome. None of them throws: the outcome
 * comes from what the run folder still holds, and a failed step is returned, so the branch never
 * depends on the log, nor on the outputs.
 */

/** A file in the run folder, or "" when it can't be read (the folder was moved away, say). */
function readOrEmpty(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** `sandbox-exec`'s exit code when it can't exec the engine's program. */
const EXEC_FAILED = 71;

/** Whether `stderr` has a line of `sandbox-exec` saying it couldn't exec `command`. */
function execFailed(stderr: string, command: string): boolean {
  const said = `sandbox-exec: execvp() of '${command}' failed`;
  return stderr.split("\n").some((line) => line.startsWith(said));
}

/**
 * Step 9's outcome: from the worker's exit code, and its log and stderr in the run folder, as
 * `engine` classifies them (with its usage file's text, when it has one). A worker that
 * `sandbox-exec` couldn't start (no `engine.command` on the PATH) is `spawn-failed`.
 */
export function outcomeOf(runDir: string, exit: number | null, engine: Engine, modelId: string, usage?: string): Outcome {
  const stderr = readOrEmpty(join(runDir, "stderr.log"));
  try {
    const log = readOrEmpty(join(runDir, "log.jsonl")).split("\n");
    const outcome = engine.classify({ exit, log, stderr, now: new Date(), modelId, ...(usage !== undefined ? { usage } : {}) });
    if (outcome.reason === "no-result" && exit === EXEC_FAILED && execFailed(stderr, engine.command)) {
      return { ...outcome, reason: "spawn-failed" };
    }
    return outcome;
  } catch {
    return { state: "failed", reason: "internal-error" };
  }
}

/**
 * Writes the steps' profile to the run folder (`STEPS_PROFILE_FILE`) and returns its path. A run
 * folder that can't take it (made read-only, say) must not stop the sandboxed steps, so the file
 * then goes into the runner-only folder beside the taken clone: under the worktrees root, which the
 * steps' profile denies but for the taken clone and its temp folder, and removed with them. The
 * bring-back then fails at the run's own-commits file (`collect-failed`), before any fetch.
 */
function stepsProfileFile(runDir: string, taken: TakenClone, profile: string): string {
  try {
    return writeProfile(runDir, STEPS_PROFILE_FILE, profile);
  } catch {
    return writeProfile(dirname(taken.path), STEPS_PROFILE_FILE, profile);
  }
}

export interface Collected {
  /** The clone, moved into the runner-only folder; undefined when taking it failed. */
  taken?: TakenClone;
  /** The branch's head, once it is back in the repo. */
  head?: string;
  /** How many output entries were left behind. */
  skipped: number;
  /** The steps that failed, in order. */
  failures: FactoryError[];
  /** True once the sandboxed steps that bring the branch back were started. */
  sandboxedSteps?: boolean;
  /** True when a stop ended the bring-back's wait for the runs' lock: nothing was fetched. */
  stopped?: true;
}

/**
 * Steps 9-10: takes the clone, collects its outputs, and brings the branch back for a role that
 * commits, even when collecting failed; each sandboxed step within `stepTimeoutMs` when given
 * (after a second signal). The bring-back waits for the runs' lock at most `lockWaitMs`, unless
 * `stopped()` ends the wait (`bringBranchBack`); a `lock-busy` is a failure as any other step's.
 * Never throws.
 */
export async function collect(
  plan: Plan,
  p: Placed,
  io: RunIo,
  gone: WorkerGone,
  o: { stopped: () => boolean; stepTimeoutMs?: number | undefined; lockWaitMs?: number | undefined },
): Promise<Collected> {
  const got: Collected = { skipped: 0, failures: [] };
  const step = (f: () => void): void => {
    try {
      f();
    } catch (e) {
      got.failures.push(toFactoryError(e));
    }
  };
  step(() => (got.taken = takeClone(gone, p.clone, plan.l.worktreesRoot)));
  const taken = got.taken;
  if (!taken) return got;
  step(() => (got.skipped = collectOutputs(taken, p.runDir).skipped));
  if (plan.role.commits) {
    try {
      got.sandboxedSteps = true;
      const sandbox = sandboxFor(plan, io, p, taken.path, taken.tmp, "steps");
      const profileFile = stepsProfileFile(p.runDir, taken, sandbox.profile);
      const back = await bringBranchBack(taken, {
        repo: plan.repo,
        branch: p.branch,
        base: plan.base,
        sandboxPrefix: [SANDBOX_EXEC, "-f", profileFile],
        env: sandbox.env,
        repoEnv: io.env,
        runId: p.marker,
        runsDir: plan.runsDir,
        runDir: p.runDir,
        stopped: o.stopped,
        ...(o.stepTimeoutMs !== undefined ? { stepTimeoutMs: o.stepTimeoutMs } : {}),
        ...(o.lockWaitMs !== undefined ? { lockWaitMs: o.lockWaitMs } : {}),
      });
      if (back && "stopped" in back) got.stopped = true;
      else if (back) got.head = back.head;
    } catch (e) {
      got.failures.push(toFactoryError(e));
    }
  }
  return got;
}

/** The worker's status, from the report the run collected; `missing` when there is none to read. */
export function reportStatus(runDir: string): WorkerStatus {
  const reportFile = join(runDir, "report.md");
  return workerStatusOf(existsSync(reportFile) ? readOrEmpty(reportFile) : undefined);
}
