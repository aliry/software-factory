import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { pluginVersion } from "../lib/version.ts";
import { parseFactoryRunArgs, USAGE } from "./args.ts";
import type { CloseArgs, DropArgs, LeftoversArgs, PeekArgs, RunArgs, SteerArgs, StopArgs, TasksArgs } from "./args.ts";
import { closeRun, dropRun } from "./close.ts";
import { leftovers, peekRun, stopRun } from "./control.ts";
import { noWorkerStarted, reapMarked, reapRun, reapRunAsync, removeClone } from "./clone.ts";
import type { WorkerGone } from "./clone.ts";
import { parseLine } from "../engines/claude.ts";
import type { BudgetUnit, Engine, LoginStep, Meter } from "../engines/engine.ts";
import { collect, outcomeOf, reportStatus } from "./collect.ts";
import type { Collected } from "./collect.ts";
import { compare, mainCheckoutChanged, snapshot } from "./integrity.ts";
import { withLock } from "./lock.ts";
import { RunRecorder } from "./record.ts";
import { committing } from "./roles.ts";
import { checkCap, checkContinue, checkPlaces, claimPlaces, claimRunId, keptPaths, makeClone, place, prepare } from "./setup.ts";
import { LOGIN_PROFILE_FILE, printPlan, PROFILE_FILE, writeProfile } from "./setup.ts";
import { engineRun, sandboxFor, withoutSecrets, workerArgv } from "./setup.ts";
import { runLoginStep } from "./login.ts";
import { atRunEnd, moveNote, WorkerReadings, writeReserveLocked } from "./reserve.ts";
import { readRunTemp } from "./runtemp.ts";
import { listTasks } from "./tasks.ts";
import type { Placed, Plan, RunIo as SetupRunIo } from "./setup.ts";
import { nextRunId } from "./status.ts";
import type { RunRecord, Steer } from "./status.ts";
import { relay, steerableRun, steerRun } from "./steer.ts";
import type { Relay } from "./steer.ts";
import type { Writable } from "node:stream";
import { HURRY_STEP_MS, STOP_SIGNALS, Stopper, turns } from "./stop.ts";
import { REAP_MS, runWorker } from "./worker.ts";
import type { Worker } from "./worker.ts";

export interface RunIo extends SetupRunIo {
  /** How long the bring-back waits for the runs' lock, in ms (R140's default unless a test sets it). */
  lockWaitMs?: number;
}

function firstRecord(plan: Plan, p: Placed, plugin: string): RunRecord {
  return {
    id: p.id,
    role: plan.role.name,
    clearance: plan.role.clearance,
    kind: plan.role.kind,
    commits: committing(plan.role),
    model: plan.model,
    effort: plan.effort,
    engine: plan.engine.name,
    ...(plan.engineModel !== plan.model ? { engineModel: plan.engineModel } : {}),
    ...(plan.fableFallback ? { fableFallback: true as const } : {}),
    ...(steerableRun(plan.role, plan.engine) ? { steerable: true as const } : {}),
    timeoutMinutes: plan.timeoutMinutes,
    ...(plan.engine.stallMeaningful ? { stallMinutes: plan.stall.minutes } : {}),
    ...(plan.budget !== undefined ? { budget: plan.budget } : {}),
    ...(plan.milestone !== undefined ? { milestone: plan.milestone } : {}),
    ...(plan.work !== undefined ? { work: plan.work } : {}),
    ...(plan.task !== undefined ? { task: plan.task } : {}),
    ...(plan.continues !== undefined ? { continues: plan.continues.from } : {}),
    ...(plan.reserve?.move !== undefined ? { reserve: plan.reserve.move.record } : {}),
    plugin,
    base: plan.base,
    branch: p.branch,
    clone: p.clone,
    startedAt: new Date().toISOString(),
    pid: process.pid,
    state: "running",
    fetched: false,
    integrity: [],
  };
}

/**
 * The run's meter, fed each line of the worker's log as it comes (`onLine`), and its budget's check
 * after each line (spec 5.6.3, call 39): once the total reaches the budget, the run asks the
 * `Stopper` for `budget` (the time cap's path), and says so on stderr when that stop is the one
 * that stands. A meter that throws counts no more, and a budgeted run is then stopped the same
 * way. Never throws: a line reader's callback can't fail the run.
 */
function metered(
  plan: Plan,
  stopper: Stopper,
  r: RunRecorder,
  readings: WorkerReadings | undefined,
): { meter: Meter; onLine: (line: string, atMs: number) => void } {
  const meter = plan.engine.meter();
  const { budget } = plan;
  let checked = false;
  let broken = false;
  const onLine = (line: string, atMs: number): void => {
    // Parsed once for the readings and the meter both, when there are readings.
    const event = readings !== undefined ? parseLine(line.trim()) : line;
    readings?.line(event, atMs);
    if (broken) return;
    try {
      meter.line(event);
      if (budget === undefined || checked) return;
      const total = meter.total()[budget.unit] ?? 0;
      if (total < budget.cap) return;
      checked = true;
      stopper.budgetSpent();
      if (stopper.stop?.state === "stopped" && stopper.stop.reason === "budget") {
        r.note(`budget spent: ${total} of ${budget.cap} ${budget.unit}`);
      }
    } catch {
      broken = true;
      if (budget === undefined || checked) {
        r.note("the meter failed on a line of the log: it counts no more");
        return;
      }
      // A budget is never silently not held (spec 5.6.3): one the meter can't check stops the run.
      checked = true;
      stopper.budgetSpent();
      r.note("the meter failed on a line of the log: the run is stopped at its budget, which it can no longer check");
    }
  };
  return { meter, onLine };
}

/**
 * What the run spent (spec 5.6.3): for every unit `engine` meters, the larger of the meter's total
 * and the engine's final account (from the log and its usage file), so a line the meter missed
 * still counts. Undefined when the engine meters nothing.
 */
function spentOf(
  engine: Engine,
  meter: Meter,
  runDir: string,
  usage: string | undefined,
  note: (text: string) => void,
): Partial<Record<BudgetUnit, number>> | undefined {
  if (engine.metered.length === 0) return undefined;
  const total = meter.total();
  let log: string[] = [];
  try {
    log = readFileSync(join(runDir, "log.jsonl"), "utf8").split("\n");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") note(`the log couldn't be read for the final account: ${(e as NodeJS.ErrnoException).code ?? "error"}`);
  }
  let account: Partial<Record<BudgetUnit, number>> = {};
  try {
    account = engine.finalAccount({ log, ...(usage !== undefined ? { usage } : {}) });
  } catch {
    note("the engine's final account failed: what was spent is the meter's total");
  }
  const spent: Partial<Record<BudgetUnit, number>> = {};
  for (const unit of engine.metered) spent[unit] = Math.max(total[unit] ?? 0, account[unit] ?? 0);
  return spent;
}

/** What a second signal cut short, said as it was. */
function hurryNote(worker: boolean, reap: boolean, steps: boolean): string {
  const cut = [
    ...(worker ? ["no grace for the worker"] : []),
    ...(reap ? ["a short reap"] : []),
    ...(steps ? ["short steps after it"] : []),
  ];
  const what = cut.length === 0 ? "nothing was left to cut short" : cut.join(", ");
  return `a second signal came: ${what}`;
}

/**
 * What changed outside the run: what fails it (`compare`), or `integrity-unchecked` when the check
 * can't be made, and whether the owner's main checkout moved meanwhile (`mainCheckoutChanged`),
 * which only marks the record.
 */
function integrityAfter(plan: Plan, io: RunIo, r: RunRecorder): { integrity: string[]; mainCheckout?: "changed" } {
  try {
    const after = snapshot(plan.repo, plan.workspace, io.env, plan.workers);
    const integrity = compare(plan.before, after);
    return mainCheckoutChanged(plan.before, after) ? { integrity, mainCheckout: "changed" } : { integrity };
  } catch (e) {
    r.warn(toFactoryError(e));
    return { integrity: ["integrity-unchecked"] };
  }
}

/**
 * Steps 6-11, from the claimed id on. Every way out ends the run's record (`end`), with what it
 * left in the worktrees (`kept`): no run stays `running`, and nothing is left unrecorded.
 */
async function steps(plan: Plan, args: RunArgs, io: RunIo, stopper: Stopper, plugin: string): Promise<number> {
  // 6. Under the runs' lock: a continue's run not continued already, the cap, the id, then at once
  // its status, so no run folder is without one.
  const { p, r } = withLock(plan.runsDir, () => {
    checkContinue(plan);
    checkCap(plan);
    // What the start learnt of the reserve, written with the claim. A refused start writes only its
    // reading run's reading (as that run ended); a dry start writes none.
    if (plan.reserve !== undefined) writeReserveLocked(plan.runsDir, plan.reserve.write);
    const p = place(plan, args, claimRunId(plan.runsDir, args.run));
    const r = new RunRecorder(p.runDir, firstRecord(plan, p, plugin), io);
    r.write();
    return { p, r };
  });
  const note = plan.reserve !== undefined ? moveNote(p.id, plan.role.name, plan.reserve, plan.model, plan.effort) : undefined;
  if (note !== undefined) io.stderr.write(note);
  // A Claude worker's readings, where the reserve reads them (spec 5.6.7); at the end, its exclusion.
  const reading = plan.engine.sharesCoordinator !== undefined && plan.reserve?.at !== "off" && plan.reserve?.sharing === "shared";
  const readings = reading ? new WorkerReadings(plan.runsDir, p.id, plan.reserve?.at ?? 80) : undefined;
  try {
    return await claimed(plan, args, io, stopper, p, r, readings);
  } finally {
    // A signal (before the worker's end or after it, `late`) never waits here for the runs' lock.
    const signalled = (): boolean => stopper.late !== undefined || stopper.hurried || STOP_SIGNALS.some((s) => s === stopper.stop?.reason);
    await atRunEnd(plan.runsDir, r.rec, readings, signalled);
  }
}

/** Steps 6-11 once the id is claimed and its first record written. */
async function claimed(
  plan: Plan,
  args: RunArgs,
  io: RunIo,
  stopper: Stopper,
  p: Placed,
  r: RunRecorder,
  readings: WorkerReadings | undefined,
): Promise<number> {
  io.stdout.write(`run ${p.id} ${r.rec.role}\n`);
  const { meter, onLine } = metered(plan, stopper, r, readings);
  /** The final record's `spent`, once the worker ran. */
  const spent = (usage: string | undefined): { spent?: Partial<Record<BudgetUnit, number>> } => {
    const s = spentOf(plan.engine, meter, p.runDir, usage, (text) => r.note(text));
    return s === undefined ? {} : { spent: s };
  };

  /** True once the run holds its places in the worktrees: what is there is the run's. */
  let owned = false;
  /** A steerable run's relay, once its worker started, and what forgets its stop listener. */
  let steered: Relay | undefined;
  let forgetSteer = (): void => undefined;
  /** The final record's `steers`, when the run had a relay and its folder holds any. */
  const steers = (): { steers?: Steer[] } => {
    if (steered === undefined) return {};
    const all = steered.steers();
    return all.length > 0 ? { steers: all } : {};
  };
  let worker: Worker | undefined;
  let gone: WorkerGone | undefined;
  const kept = (): { kept?: string[] } => {
    const paths = owned ? keptPaths(p) : [];
    if (paths.length === 0) return {};
    io.stdout.write(`kept ${paths.join(" and ")}\n`);
    return { kept: paths };
  };
  /** Removes the run's places; one that stays is said, and recorded by `kept`. */
  const cleanUp = (proof: WorkerGone): void => {
    try {
      removeClone(proof, p.clone, p.runTmp, plan.l.worktreesRoot);
    } catch (e) {
      r.warn(toFactoryError(e));
    }
  };
  /**
   * A failure before the worker started: what the run made is removed, given `proof` that nothing
   * which ran in it is left: `noWorkerStarted()` before the login step, its reap's after it.
   */
  const refused = (e: unknown, proof: WorkerGone): number => {
    const err = toFactoryError(e);
    r.warn(err);
    if (owned) cleanUp(proof);
    return r.end({ state: "failed", reason: err.code, ...kept() }, err.exitCode === 65 ? 65 : 1);
  };
  /** A stop before the worker started: the places are removed only with `proof`. */
  const endStopped = (stop: NonNullable<Stopper["stop"]>, proof: WorkerGone | undefined): number => {
    if (proof) cleanUp(proof);
    return r.end({ state: stop.state, reason: stop.reason, ...kept() });
  };
  /** The login step's reap: the proof that nothing it left is running. */
  let loginGone: WorkerGone | undefined;
  /**
   * The run temp once nothing runs in it (`proof`): the engine's usage file read, and the run temp
   * emptied when the engine scrubs (`readRunTemp`); what went wrong is said. Returns the usage text.
   * `tempRead` says it ran.
   */
  let tempRead = false;
  const readTemp = (proof: WorkerGone): string | undefined => {
    const { engine } = plan;
    tempRead = true;
    try {
      const got = readRunTemp(proof, {
        runTmp: p.runTmp,
        clone: p.clone,
        worktreesRoot: plan.l.worktreesRoot,
        scrub: engine.scrub({ runTmp: p.runTmp }),
        ...(engine.usageFile !== undefined ? { usageFile: engine.usageFile } : {}),
      });
      for (const problem of got.problems) r.note(problem);
      return got.usage;
    } catch (e) {
      r.warn(toFactoryError(e));
      return undefined;
    }
  };

  try {
    writeFileSync(join(p.runDir, "brief.md"), plan.brief);
    writeFileSync(join(p.runDir, "prompt.md"), plan.prompt);

    // 7. The run's places, then the clone, at the base, with the inputs staged, and the worker's
    // sandbox profile in the run folder.
    let sandbox: { profileFile: string; env: Record<string, string> };
    let loginProfileFile: string | undefined;
    try {
      claimPlaces(plan, p, io);
      owned = true;
      // From here, a git error can name what a worker made (an entry of a base an earlier one committed).
      r.detailsToLog();
      makeClone(plan, p, io);
      const { profile, env } = sandboxFor(plan, io, p, p.clone, p.runTmp);
      sandbox = { profileFile: writeProfile(p.runDir, PROFILE_FILE, profile), env };
      if (plan.engine.beforeWorker) {
        const login = sandboxFor(plan, io, p, p.clone, p.runTmp, "login").profile;
        loginProfileFile = writeProfile(p.runDir, LOGIN_PROFILE_FILE, login);
      }
    } catch (e) {
      return refused(e, noWorkerStarted());
    }

    // The engine's step before the worker (Copilot's per-run login), under the worker's profile
    // less the clone, then whatever it left is reaped. A failed login starts no worker.
    if (plan.engine.beforeWorker && loginProfileFile !== undefined) {
      // A stop that came during the setup builds no login step.
      await turns();
      const before = stopper.stop;
      if (before) return endStopped(before, noWorkerStarted());
      const loginFailed = async (err: FactoryError, proof: WorkerGone | undefined, loginExit?: string): Promise<number> => {
        // A login cut short by a stop is the stop's.
        await turns();
        const stop = stopper.stop;
        if (stop) return endStopped(stop, proof);
        r.warn(err);
        if (proof) cleanUp(proof);
        const exit = loginExit === undefined ? {} : { loginExit };
        return r.end({ state: "failed", reason: "engine-login-failed", failure: "engine-login-failed", ...exit, ...kept() }, 1);
      };
      let step: LoginStep;
      try {
        step = plan.engine.beforeWorker(engineRun(plan, p), plan.l, withoutSecrets(plan.engine, sandbox.env));
      } catch (e) {
        const err = toFactoryError(e);
        if (err.code === "engine-login-failed") return loginFailed(err, noWorkerStarted());
        return refused(err, noWorkerStarted());
      }
      const abort = new AbortController();
      const forget = stopper.onStop(() => abort.abort());
      let login: Awaited<ReturnType<typeof runLoginStep>>;
      try {
        login = await runLoginStep(step, {
          profileFile: loginProfileFile,
          marker: p.marker,
          timeoutMs: io.loginTimeoutMs,
          signal: abort.signal,
          spawn: io.loginSpawn,
        });
      } finally {
        forget();
      }
      try {
        loginGone =
          login.pgid === undefined
            ? reapMarked(p.marker, REAP_MS)
            : await reapRunAsync(login.pgid, p.marker, REAP_MS, () => stopper.hurried);
      } catch (e) {
        r.warn(toFactoryError(e));
      }
      if (!login.ok) {
        return loginFailed(new FactoryError("engine-login-failed", `the login step before the worker ended ${login.exit}`), loginGone, login.exit);
      }
      if (!loginGone) {
        return loginFailed(new FactoryError("engine-login-failed", "the login step left a process that would not end"), undefined);
      }
      io.faultAt?.("login-reaped");
    }

    // The proof so far: the login's reap's, or, with no login step, that nothing ran yet.
    const setupGone = loginGone ?? noWorkerStarted();
    // A stop asked during the setup (its signal is handled at this turn) starts no worker.
    await turns();
    const early = stopper.stop;
    if (early) return endStopped(early, setupGone);

    // 8. The worker, in the sandbox, then the proof that nothing of it is left. Its log's lines feed
    // the meter as they come, and its budget stops it through the Stopper.
    let argv: string[];
    try {
      argv = workerArgv(plan, p, sandbox.env);
    } catch (e) {
      return refused(e, setupGone);
    }
    // A steerable run's input (spec 5.6.4): the relay, a timer that the worker's exit or a stop clears.
    const steering = steerableRun(plan.role, plan.engine)
      ? {
          input: (stdin: Writable): void => {
            steered = relay({
              runDir: p.runDir,
              id: p.id,
              stdin,
              open: plan.role.clearance === "open",
              set: plan.set,
              note: (text) => r.note(text),
              ...(io.steerLookMs !== undefined ? { everyMs: io.steerLookMs } : {}),
            });
            forgetSteer = stopper.onStop(() => steered?.close());
          },
          onHead: (head: string, line: string | undefined): void => steered?.line(line, head),
        }
      : {};
    try {
      worker = await runWorker(argv, {
        ...sandbox,
        cwd: p.clone,
        runDir: p.runDir,
        onStart: (pgid) => stopper.started(pgid),
        onExit: () => {
          steered?.close();
          stopper.exited();
        },
        onLine,
        ...steering,
      });
    } catch (e) {
      steered?.close();
      return refused(new FactoryError("spawn-failed", `the worker could not be started: ${toFactoryError(e).message}`), setupGone);
    } finally {
      forgetSteer();
    }
    if (worker.pid === undefined) {
      await worker.drain();
      return refused(new FactoryError("spawn-failed", "the worker could not be started"), setupGone);
    }
    io.faultAt?.("worker-exited");
    let alive: FactoryError | undefined;
    /** True once the reap saw the second signal and cut its wait short. */
    let reapHurried = false;
    try {
      gone = await reapRunAsync(worker.pid, p.marker, REAP_MS, () => stopper.hurried && (reapHurried = true));
    } catch (e) {
      alive = toFactoryError(e);
    }
    const pipesCut = await worker.drain();
    if (pipesCut > 0) r.note(`${pipesCut} output pipe(s) still held after the worker ended and the reap, and cut off`);
    const { outputErrors } = worker;
    if (outputErrors.length > 0) r.note(`output not written, and dropped: ${outputErrors.join(", ")}`);
    // The run temp's last use, before anything else: its usage file, then the scrub, kept run or not.
    const usage = gone ? readTemp(gone) : undefined;

    // 9-10. The outputs and the branch (only with the proof), then the outcome.
    const stepTimeout = stopper.hurried ? HURRY_STEP_MS : undefined;
    // A late signal or a second one ends the bring-back's wait for the runs' lock (R114).
    const stoppedAtLock = (): boolean => stopper.late !== undefined || stopper.hurried;
    const got: Collected = gone
      ? await collect(plan, p, io, gone, { stopped: stoppedAtLock, stepTimeoutMs: stepTimeout, lockWaitMs: io.lockWaitMs })
      : { skipped: 0, failures: [] };
    if (got.skipped > 0) {
      r.note(`${got.skipped} output entries left behind (links, special files or names never collected)`);
    }
    const failures = alive ? [alive, ...got.failures] : got.failures;
    for (const failure of failures) r.warn(failure);
    const failure = failures[0];
    const { state: outcome, reason, ...details } = outcomeOf(p.runDir, worker.code, plan.engine, plan.engineModel, usage);
    if (details.otherModels !== undefined) r.note(`other models: ${details.otherModels.join(", ")}`);

    // 11. The clone, unless it is to be kept, then the final record. A limit stop stays one, and a
    // stop (a signal, the time cap, the budget, or the trial's simulated limit) is one whatever the worker's log says.
    // A stop that ended the wait for the runs' lock keeps the clone: its branch never came back.
    if (gone && !failure && !args.keep && !got.stopped) cleanUp(gone);
    const { integrity, mainCheckout } = integrityAfter(plan, io, r);
    if (integrity.length > 0) r.note(`changed outside the run: ${integrity.join(", ")}`);
    await turns(); // A signal that came during the collection or the snapshot reaches its handler.
    const { stop, late, hurried } = stopper;
    if (late && !got.stopped) r.note(`${late} came after the worker had ended: the run finishes as it was`);
    // Steps were cut short only when they ran, with the short timeout: never after a reap with no proof.
    const stepsCut = stepTimeout !== undefined && got.sandboxedSteps === true;
    if (hurried) r.note(hurryNote(stopper.killedEarly, reapHurried, stepsCut));
    const ended = outcome === "stopped-limit" ? outcome : failure ? "failed" : outcome;
    // A stop at the lock is the first stop's: the one during the worker, else the late signal's. A
    // worker that ended at a usage limit stays stopped-limit, with its reset time and reason (S37),
    // and the stop that ended the wait is said.
    const limitAtLock = got.stopped === true && stop === undefined && ended === "stopped-limit";
    const state = stop?.state ?? (got.stopped && !limitAtLock ? "stopped" : ended);
    const stopReason = stop?.reason ?? (got.stopped && !limitAtLock ? late : undefined);
    if (limitAtLock) r.note(`${late ?? "a stop"} came while the bring-back waited for the runs' lock: nothing was brought back`);
    return r.end(
      {
        ...details,
        state,
        reason: stopReason ?? (state === "failed" && failure ? failure.code : reason),
        ...(stop?.state === "stopped-limit" ? { resetsAt: stop.resetsAt } : {}),
        ...(failure ? { failure: failure.code } : {}),
        workerStatus: reportStatus(p.runDir),
        ...(got.head !== undefined ? { head: got.head } : {}),
        fetched: got.head !== undefined,
        ...(pipesCut > 0 ? { pipesCut } : {}),
        ...(outputErrors.length > 0 ? { outputErrors } : {}),
        longestSilenceS: worker.longestSilenceS,
        ...spent(usage),
        ...steers(),
        integrity,
        ...(mainCheckout !== undefined ? { mainCheckout } : {}),
        ...kept(),
      },
      integrity.length > 0 ? 2 : undefined,
    );
  } catch (e) {
    // Anything unforeseen: the worker's processes are still ended, the run temp emptied with the
    // proof (the worker's reap's, or, before a worker, the login's), and the clone is kept.
    const err = toFactoryError(e);
    let usage: string | undefined;
    if (!tempRead) {
      try {
        if (worker?.pid !== undefined && !gone) gone = reapRun(worker.pid, p.marker, REAP_MS);
        const proof = worker?.pid !== undefined ? gone : loginGone;
        if (proof) usage = readTemp(proof);
      } catch (reaping) {
        r.warn(toFactoryError(reaping));
      }
    }
    r.warn(err);
    if (r.ended) return r.end({ state: "failed" });
    return r.end(
      {
        state: "failed",
        reason: err.code,
        failure: err.code,
        ...(worker?.pid !== undefined ? { longestSilenceS: worker.longestSilenceS, ...spent(usage) } : {}),
        ...steers(),
        ...kept(),
      },
      1,
    );
  }
}

/** A stop that came before the run's id was claimed: nothing was made (exit 4). */
function stoppedBeforeStart(io: RunIo, stopper: Stopper): number {
  const why = stopper.stop?.reason ?? "a signal";
  io.stderr.write(`factory-run: stopped (${why}) before the run started; nothing was made\n`);
  return 4;
}

/**
 * The places of the run's first id, checked (`checkPlaces`) before anything is made. Without
 * `--run`, the id is the next free one, which another runner starting at the same moment may
 * claim meanwhile, with its places: a refusal then is checked again at the new next id. A refusal
 * whose id is still the next one is the run's own (a stale folder, a kept clone).
 */
function checkFirstPlaces(plan: Plan, args: RunArgs, io: RunIo): Placed {
  for (;;) {
    const id = args.run ?? nextRunId(plan.runsDir);
    const first = place(plan, args, id);
    try {
      checkPlaces(plan, first, io);
      return first;
    } catch (e) {
      if (args.run !== undefined || nextRunId(plan.runsDir) === id) throw e;
    }
  }
}

/**
 * `factory-run`: starts one worker in a private clone, inside the sandbox, and waits for it. Its
 * first stdout line is `run <id> <role>`, and its last `run <id>: <state>, worker <status>,
 * report runs/<id>/report.md`. Returns the exit code: 0 done, 1 failed, 2 finished but something
 * outside the run changed (the state is kept in the record), 3 stopped-limit, 4 stopped (a signal,
 * the time cap, or the budget), 64 a usage error, 65 refused before start, 75 the role's parallel cap reached
 * (or the runs' lock held too long). With `--close`, it closes a run instead (`closeRun`): 0
 * closed, 64 a usage error, 65 refused, 75 the runs' lock held too long. With `--stop`, it stops
 * a live run (`stopRun`): 0 the stop sent, 64 a usage error, 65 refused. With `--peek`, it prints
 * a live run's last events without their text (`peekRun`): 0, 64 a usage error, 65 refused. With
 * `--steer`, it leaves a message for a live, steerable run (`steerRun`): 0 sent or waiting, 64 a
 * usage error, 65 refused, 75 the runs' lock held too long. With `--leftovers`, it
 * lists what runs left behind (`leftovers`): 0, 64 a usage error, 65 refused. With `--tasks`, it
 * lists a work's runs and tasks (`listTasks`): 0, 64 a usage error, 65 refused (nothing printed
 * on stdout), 70 a git failure. With `--drop`, it records a task given up on its latest run
 * (`dropRun`): 0 dropped, 64 a usage error, 65 refused, 75 the runs' lock held too long. It never throws: an
 * unforeseen error is said on stderr.
 */
export async function factoryRun(argv: string[], io: RunIo): Promise<number> {
  let parsed: RunArgs | CloseArgs | StopArgs | PeekArgs | SteerArgs | LeftoversArgs | TasksArgs | DropArgs;
  try {
    parsed = parseFactoryRunArgs(argv, io.cwd);
  } catch (e) {
    const err = toFactoryError(e);
    io.stderr.write(`factory-run: ${err.message}\n${USAGE}\n`);
    return err.exitCode;
  }
  if (!("role" in parsed)) {
    try {
      if ("close" in parsed) return closeRun(parsed, io);
      if ("drop" in parsed) return dropRun(parsed, io);
      if ("peek" in parsed) return peekRun(parsed, io);
      if ("steer" in parsed) return await steerRun(parsed, io);
      if ("tasks" in parsed) {
        io.stdout.write(listTasks(parsed, io.env));
        return 0;
      }
      return "stop" in parsed ? stopRun(parsed, io) : leftovers(parsed, io);
    } catch (e) {
      const err = toFactoryError(e);
      io.stderr.write(`factory-run: ${err.code}: ${err.message}\n`);
      return err.exitCode;
    }
  }
  const args = parsed;
  // The stop signals are heard from here until the record is written, so none leaves a run `running`.
  const stopper = new Stopper({ simulateLimitAfterS: args.simulateLimitAfter });
  stopper.listen();
  try {
    // Steps 1-5, and the places the run would take: every refusal before anything is made.
    const plan = prepare(args, io);
    stopper.capAfter(plan.timeoutMinutes * (io.minuteMs ?? 60_000));
    const plugin = pluginVersion(plan.l.pluginRoot);
    const first = checkFirstPlaces(plan, args, io);
    if (args.dryRun) return printPlan(plan, first, io);
    // A stop asked so far (its signal is handled at this turn) claims nothing.
    await turns();
    if (stopper.stop) return stoppedBeforeStart(io, stopper);
    return await steps(plan, args, io, stopper, plugin);
  } catch (e) {
    // A stop asked meanwhile (Ctrl-C reaches git's processes too, and fails them) is said as one.
    await turns();
    if (stopper.stop) return stoppedBeforeStart(io, stopper);
    // Only what comes before the run's status exists (`run-exists`, say), whose text is the owner's.
    const err = toFactoryError(e);
    // A usage error found once the role file is read (a committing run's missing `--task`) is said
    // as the parser's are, with the usage line.
    if (err.code === "usage") io.stderr.write(`factory-run: ${err.message}\n${USAGE}\n`);
    else io.stderr.write(`factory-run: ${err.code}: ${err.message}\n`);
    return err.exitCode;
  } finally {
    stopper.close();
  }
}
