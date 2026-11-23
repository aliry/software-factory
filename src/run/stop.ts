/*
 * Stopping a run partway: on SIGINT, SIGTERM or SIGHUP to the runner, or after the trial's
 * `--simulate-limit-after` (R23). The worker's process group gets SIGTERM, then SIGKILL once
 * `GRACE_MS` has passed. The runner then goes on as after any exit: the reap and its proof, the
 * outputs, the branch, and the record, as `stopped` or `stopped-limit`. A second signal hurries
 * it: the group gets SIGKILL at once, the reap checks once instead of waiting, and the steps
 * after it get a short timeout.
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
  | { state: "stopped"; reason: NodeJS.Signals }
  | { state: "stopped-limit"; reason: "simulated-limit"; resetsAt: string };

/**
 * One run's stop. `listen` from before the run's id is claimed (so a signal can't end the runner
 * with a `running` record, and one that comes during the synchronous steps waits for them); tell
 * it when the worker `started` and `exited`; `close` once the record is written. The group is
 * signalled only between `started` and `exited`: after the exit its id may be another group's,
 * and the reap (`reapRun`) owns what is left.
 */
export class Stopper {
  readonly #simulateLimitAfterMs: number | undefined;
  readonly #graceMs: number;
  #pgid: number | undefined;
  #exited = false;
  #stop: Stop | undefined;
  /** A signal that came after the worker had exited: its outcome stands, and this is said. */
  late: NodeJS.Signals | undefined;
  #hurried = false;
  /** True once a signal has come: the next one hurries the run (the simulated limit is no signal). */
  #signalled = false;
  /** True when a second signal killed the worker's group before its grace was over. */
  #killedEarly = false;
  #timers: NodeJS.Timeout[] = [];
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
      if (stop.state === "stopped") this.late = stop.reason;
      return;
    }
    if (this.#stop) return;
    this.#stop = stop;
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
