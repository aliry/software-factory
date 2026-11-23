import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { parseRunArgs, USAGE } from "./args.ts";
import type { RunArgs } from "./args.ts";
import { noWorkerStarted, removeClone } from "./clone.ts";
import type { WorkerGone } from "./clone.ts";
import { collect, outcomeOf, reportStatus } from "./collect.ts";
import { RunRecorder } from "./record.ts";
import { claimRunId, makeClone, place, prepare, printPlan, sandboxFor, workerArgv } from "./setup.ts";
import type { Plan, RunIo } from "./setup.ts";
import { reap, runWorker } from "./worker.ts";
import type { Worker } from "./worker.ts";

export type { RunIo } from "./setup.ts";

/** Steps 6-11, from the claimed id on. Every way out writes a final status: no run stays `running`. */
async function start(plan: Plan, args: RunArgs, io: RunIo): Promise<number> {
  const p = place(plan, args, claimRunId(plan.runsDir, args.run));
  const { l } = plan;
  writeFileSync(join(p.runDir, "brief.md"), plan.brief);
  writeFileSync(join(p.runDir, "prompt.md"), plan.prompt);
  const r = new RunRecorder(
    p.runDir,
    {
      id: p.id,
      role: plan.role.name,
      model: plan.model,
      effort: plan.effort,
      ...(args.milestone !== undefined ? { milestone: args.milestone } : {}),
      base: plan.base,
      branch: p.branch,
      clone: p.clone,
      startedAt: new Date().toISOString(),
      pid: process.pid,
      state: "running",
      fetched: false,
      integrity: [],
    },
    io,
  );
  r.write();
  io.stdout.write(`run ${p.id} ${r.rec.role}\n`);

  const cleanUp = (gone: WorkerGone): void => {
    try {
      removeClone(gone, p.clone, p.runTmp, l.worktreesRoot);
    } catch (e) {
      r.warn(toFactoryError(e));
    }
  };

  try {
    // 7. The clone, at the base, with the inputs staged.
    try {
      makeClone(plan, p, io);
    } catch (e) {
      const err = toFactoryError(e);
      r.warn(err);
      const code = r.finish({ state: "failed", reason: err.code }, err.exitCode === 65 ? 65 : 1);
      cleanUp(noWorkerStarted());
      return r.summary(code);
    }

    // 8. The worker, in the sandbox.
    let worker: Worker;
    try {
      const { profile, env } = sandboxFor(plan, io, p, p.clone, p.runTmp);
      worker = await runWorker(workerArgv(plan, p), { profile, env, cwd: p.clone, runDir: p.runDir });
    } catch (e) {
      r.warn(toFactoryError(e));
      const code = r.finish({ state: "failed", reason: "spawn-failed" });
      cleanUp(noWorkerStarted());
      return r.summary(code);
    }
    if (worker.pid === undefined) {
      await worker.drain();
      const code = r.finish({ state: "failed", reason: "spawn-failed" });
      cleanUp(noWorkerStarted());
      return r.summary(code);
    }
    let gone: WorkerGone;
    try {
      gone = await reap(worker.pid, p.marker);
    } catch (e) {
      const err = toFactoryError(e);
      r.warn(err);
      await worker.drain();
      io.stdout.write(`kept ${p.clone} and ${p.runTmp}: a process of the run may still be there\n`);
      return r.summary(r.finish({ state: "failed", reason: err.code }));
    }
    await worker.drain();

    // 9-10. The outcome, the outputs, and the branch.
    const outcome = outcomeOf(p.runDir, worker.code);
    const { taken, head, failure } = collect(plan, p, io, gone);
    if (failure) r.warn(failure);
    const workerStatus = reportStatus(p.runDir);

    // 11. The final status, then the clone.
    const { state, reason, ...details } = outcome;
    const code = r.finish({
      ...details,
      state: failure ? "failed" : state,
      reason: failure ? failure.code : reason,
      workerStatus,
      ...(head !== undefined ? { head } : {}),
      fetched: head !== undefined,
    });
    if (args.keep || failure) {
      io.stdout.write(`kept ${taken?.path ?? p.clone} and ${p.runTmp}\n`);
    } else {
      cleanUp(gone);
    }
    return r.summary(code);
  } catch (e) {
    // Anything unforeseen still ends the run's status, and leaves the clone where it is.
    const err = toFactoryError(e);
    r.warn(err);
    return r.summary(r.rec.state === "running" ? r.finish({ state: "failed", reason: err.code }) : (r.rec.exitCode ?? 1));
  }
}

/**
 * `factory-run`: starts one worker in a private clone, inside the sandbox, and waits for it. Its
 * first stdout line is `run <id> <role>`, and its last `run <id>: <state>, worker <status>,
 * report runs/<id>/report.md`. Returns the exit code: 0 done, 1 failed, 3 stopped-limit, 64 a
 * usage error, 65 refused before start.
 */
export async function factoryRun(argv: string[], io: RunIo): Promise<number> {
  let args: RunArgs;
  try {
    args = parseRunArgs(argv, io.cwd);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    io.stderr.write(`factory-run: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  let plan: Plan;
  try {
    plan = prepare(args, io);
    if (args.dryRun) return printPlan(plan, args, io);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    io.stderr.write(`factory-run: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
  try {
    return await start(plan, args, io);
  } catch (e) {
    // Only a refusal can come before the run's status exists (`run-exists`).
    if (!(e instanceof FactoryError)) throw e;
    io.stderr.write(`factory-run: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}
