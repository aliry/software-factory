/*
 * Stopping a run partway: on SIGINT, SIGTERM or SIGHUP to the runner, at the run's time cap
 * (`capAfter`, spec 5.1), at its budget (`budgetSpent`, spec 5.6.3), or after the trial's
 * `--simulate-limit-after` (R23). The worker's
 * process group gets SIGTERM, then SIGKILL once `GRACE_MS` has passed. The runner then goes on as
 * after any exit: the reap and its proof, the outputs, the branch, and the record, as `stopped`
 * (reason the signal, `timeout` or `budget`) or `stopped-limit`. The first stop wins. A second
 * signal hurries it: the group gets SIGKILL at once, the reap checks once instead of waiting, and
 * the steps after it get a short timeout. The cap, the budget and the simulated limit are no
 * signal: a signal after one is a first.
 */

import { setImmediate as nextTurn } from "node:timers/promises";
import { killQuietly } from "./clone.ts";

export const STOP_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/** How long a worker sent SIGTERM has before its group gets SIGKILL. */
const GRACE_MS = 10_000;
/** How far ahead a simulated limit says it resets. */
const SIMULATED_RESET_MS = 60_000;

/** How long each sandboxed step after the worker may take once a second signal has come. */
export const HURRY_STEP_MS = 5_000;

/**
 * Lets the event loop turn twice, so a signal that came during synchronous work (the setup, the
 * collection) has reached its handler: libuv reads it in the poll phase, before the check phase.
 */
export async function turns(): Promise<void> {
  await nextTurn();
  await nextTurn();
}

export type Stop =
  | { state: "stopped"; reason: NodeJS.Signals | "timeout" | "budget" }
  | { state: "stopped-limit"; reason: "simulated-limit"; resetsAt: string };

/**
 * One run's stop. `listen` from before the run's id is claimed (so a signal can't end the runner
 * with a `running` record, and one that comes during the synchronous steps waits for them), and
 * set the run's time cap (`capAfter`); tell it when the worker `started` and `exited`; `close`
 * once the record is written. The group is signalled only between `started` and `exited`: after
 * the exit its id may be another group's, and the reap (`reapRun`) owns what is left.
 */
export class Stopper {
  readonly #simulateLimitAfterMs: number | undefined;
  readonly #graceMs: number;
  /** The run's time cap, timed from the worker's start (`capAfter`). */
  #capMs: number | undefined;
  #pgid: number | undefined;
  #exited = false;
  #stop: Stop | undefined;
  /** A signal that came after the worker had exited: its outcome stands, and this is said. */
  late: NodeJS.Signals | undefined;
  #hurried = false;
  /** True once a signal has come: the next one hurries the run (the cap, the budget and the simulated limit aren't signals). */
  #signalled = false;
  /** True when a second signal killed the worker's group before its grace was over. */
  #killedEarly = false;
  #timers: NodeJS.Timeout[] = [];
  #listeners: (() => void)[] = [];
  readonly #onSignal = (signal: NodeJS.Signals): void => {
    if (this.#signalled) return this.#hurry();
    this.#signalled = true;
    this.#request({ state: "stopped", reason: signal });
  };

  constructor(o: { simulateLimitAfterS?: number | undefined; graceMs?: number } = {}) {
    this.#simulateLimitAfterMs = o.simulateLimitAfterS === undefined ? undefined : o.simulateLimitAfterS * 1000;
    this.#graceMs = o.graceMs ?? GRACE_MS;
  }

  listen(): void {
    for (const signal of STOP_SIGNALS) process.on(signal, this.#onSignal);
  }

  /**
   * Stops the run `ms` after the worker starts, as a signal would, with reason `timeout`. The timer
   * runs from `started` until `exited`.
   */
  capAfter(ms: number): void {
    this.#capMs = ms;
  }

  /**
   * Stops the run at its budget, as the time cap does, with reason `budget` (spec 5.6.3): SIGTERM
   * to the worker's group, SIGKILL after the grace. It only asks: a stop already asked wins, and
   * after the worker's exit it does nothing. Called by the runner's meter, between two lines.
   */
  budgetSpent(): void {
    this.#request({ state: "stopped", reason: "budget" });
  }

  /**
   * Calls `fn` once the run is stopped (at once if it is already), so a step before the worker (the
   * login) can end. Returns a function that forgets `fn`.
   */
  onStop(fn: () => void): () => void {
    if (this.#stop) {
      fn();
      return () => {};
    }
    this.#listeners.push(fn);
    return () => {
      this.#listeners = this.#listeners.filter((listener) => listener !== fn);
    };
  }

  /** Why the run was stopped, if it was. */
  get stop(): Stop | undefined {
    return this.#stop;
  }

  /** True once a second signal has come: the run ends as soon as it can. */
  get hurried(): boolean {
    return this.#hurried;
  }

  /** True when a second signal cut the worker's grace short. */
  get killedEarly(): boolean {
    return this.#killedEarly;
  }

  started(pgid: number): void {
    this.#pgid = pgid;
    if (this.#stop) return this.#term();
    const cap = this.#capMs;
    if (cap !== undefined) {
      this.#timers.push(setTimeout(() => this.#request({ state: "stopped", reason: "timeout" }), cap));
    }
    const after = this.#simulateLimitAfterMs;
    if (after !== undefined) {
      this.#timers.push(
        setTimeout(() => {
          const resetsAt = new Date(Date.now() + SIMULATED_RESET_MS).toISOString();
          this.#request({ state: "stopped-limit", reason: "simulated-limit", resetsAt });
        }, after),
      );
    }
  }

  exited(): void {
    this.#exited = true;
    this.#clear();
  }

  close(): void {
    for (const signal of STOP_SIGNALS) process.off(signal, this.#onSignal);
    this.#clear();
  }

  #request(stop: Stop): void {
    if (this.#exited) {
      // Only a signal can come late: the cap's timer ends at the exit, and the budget is no signal.
      if (stop.state === "stopped" && stop.reason !== "timeout" && stop.reason !== "budget") this.late = stop.reason;
      return;
    }
    if (this.#stop) return;
    this.#stop = stop;
    const listeners = this.#listeners;
    this.#listeners = [];
    for (const listener of listeners) listener();
    if (this.#pgid !== undefined) this.#term();
  }

  /** A second signal: no more grace for the worker's group. */
  #hurry(): void {
    this.#hurried = true;
    const pgid = this.#pgid;
    if (pgid !== undefined && pgid > 1 && !this.#exited) {
      killQuietly(-pgid, "SIGKILL");
      this.#killedEarly = true;
    }
  }

  #term(): void {
    const pgid = this.#pgid;
    if (pgid === undefined || pgid <= 1 || this.#exited) return;
    killQuietly(-pgid, "SIGTERM");
    this.#timers.push(
      setTimeout(() => {
        if (!this.#exited) killQuietly(-pgid, "SIGKILL");
      }, this.#graceMs),
    );
  }

  #clear(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
  }
}
