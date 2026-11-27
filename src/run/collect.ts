import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { toFactoryError } from "../lib/errors.ts";
import type { FactoryError } from "../lib/errors.ts";
import { classify } from "./claude.ts";
import type { Outcome } from "./claude.ts";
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

/** `sandbox-exec`'s exit code when it can't exec `claude`, and what it says then. */
const EXEC_FAILED = 71;
const EXEC_FAILED_TEXT = /^sandbox-exec: execvp\(\) of 'claude' failed/m;

/**
 * Step 9's outcome: from the worker's exit code, and its log and stderr in the run folder. A
 * worker that `sandbox-exec` couldn't start (no `claude` on the PATH) is `spawn-failed`.
 */
export function outcomeOf(runDir: string, exit: number | null): Outcome {
  const stderr = readOrEmpty(join(runDir, "stderr.log"));
  try {
    const outcome = classify(exit, readOrEmpty(join(runDir, "log.jsonl")).split("\n"), stderr, new Date());
    if (outcome.reason === "no-result" && exit === EXEC_FAILED && EXEC_FAILED_TEXT.test(stderr)) {
      return { ...outcome, reason: "spawn-failed" };
    }
    return outcome;
  } catch {
    return { state: "failed", reason: "internal-error" };
  }
}

/**
 * Writes the steps' profile to the run folder (`STEPS_PROFILE_FILE`) and returns its path. A run
 * folder that can't take it (made read-only, say) must not keep the branch from coming back, so the
 * file then goes into the runner-only folder beside the taken clone: under the worktrees root, which
 * the steps' profile denies but for the taken clone and its temp folder, and removed with them.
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
}

/**
 * Steps 9-10: takes the clone, collects its outputs, and brings the branch back for a role that
 * commits, even when collecting failed; each sandboxed step within `stepTimeoutMs` when given
 * (after a second signal). Never throws.
 */
export function collect(plan: Plan, p: Placed, io: RunIo, gone: WorkerGone, stepTimeoutMs?: number): Collected {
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
    step(() => {
      got.sandboxedSteps = true;
      const sandbox = sandboxFor(plan, io, p, taken.path, taken.tmp);
      const profileFile = stepsProfileFile(p.runDir, taken, sandbox.profile);
      const back = bringBranchBack(taken, {
        repo: plan.repo,
        branch: p.branch,
        base: plan.base,
        sandboxPrefix: [SANDBOX_EXEC, "-f", profileFile],
        env: sandbox.env,
        repoEnv: io.env,
        runId: p.marker,
        ...(stepTimeoutMs !== undefined ? { stepTimeoutMs } : {}),
      });
      if (back) got.head = back.head;
    });
  }
  return got;
}

/** The worker's status, from the report the run collected; `missing` when there is none to read. */
export function reportStatus(runDir: string): WorkerStatus {
  const reportFile = join(runDir, "report.md");
  return workerStatusOf(existsSync(reportFile) ? readOrEmpty(reportFile) : undefined);
}
