import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { toFactoryError } from "../lib/errors.ts";
import type { FactoryError } from "../lib/errors.ts";
import { classify } from "./claude.ts";
import type { Outcome } from "./claude.ts";
import { bringBranchBack, collectOutputs, takeClone } from "./clone.ts";
import type { TakenClone, WorkerGone } from "./clone.ts";
import { SANDBOX_EXEC, sandboxFor } from "./setup.ts";
import type { Placed, Plan, RunIo } from "./setup.ts";
import { workerStatusOf } from "./status.ts";
import type { WorkerStatus } from "./status.ts";

/* Steps 9-10 of a run: the outcome, the outputs, and the branch. */

/** Step 9's outcome: from the worker's exit code, and its log and stderr in the run folder. */
export function outcomeOf(runDir: string, exit: number | null): Outcome {
  const log = readFileSync(join(runDir, "log.jsonl"), "utf8").split("\n");
  return classify(exit, log, readFileSync(join(runDir, "stderr.log"), "utf8"), new Date());
}

export interface Collected {
  /** The clone, moved into the runner-only folder; undefined when taking it failed. */
  taken?: TakenClone;
  /** The branch's head, once it is back in the repo. */
  head?: string;
  /** The step that failed, if one did. */
  failure?: FactoryError;
}

/** Steps 9-10: takes the clone, collects its outputs, and brings the branch back for a role that commits. */
export function collect(plan: Plan, p: Placed, io: RunIo, gone: WorkerGone): Collected {
  const got: Collected = {};
  try {
    got.taken = takeClone(gone, p.clone, plan.l.worktreesRoot);
    const { skipped } = collectOutputs(got.taken, p.runDir);
    if (skipped > 0) {
      const what = "links, special files or names never collected";
      io.stderr.write(`factory-run: ${p.id}: ${skipped} output entries left behind (${what})\n`);
    }
    if (plan.role.commits) {
      const step = sandboxFor(plan, io, p, got.taken.path, got.taken.tmp);
      const back = bringBranchBack(got.taken, {
        repo: plan.repo,
        branch: p.branch,
        base: plan.base,
        sandboxPrefix: [SANDBOX_EXEC, "-p", step.profile],
        env: step.env,
        repoEnv: io.env,
        runId: p.marker,
      });
      if (back) got.head = back.head;
    }
  } catch (e) {
    got.failure = toFactoryError(e);
  }
  return got;
}

/** The worker's status, from the report the run collected. */
export function reportStatus(runDir: string): WorkerStatus {
  const reportFile = join(runDir, "report.md");
  return workerStatusOf(existsSync(reportFile) ? readFileSync(reportFile, "utf8") : undefined);
}
