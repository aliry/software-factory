/*
 * Stopping a run partway: on SIGINT, SIGTERM or SIGHUP to the runner, or after the trial's
 * `--simulate-limit-after` (R23). The worker's process group gets SIGTERM, then SIGKILL once
 * `GRACE_MS` has passed. The runner then goes on as after any exit: the reap and its proof, the
 * outputs, the branch, and the record, as `stopped` or `stopped-limit`.
 */

export const STOP_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/** How long a worker sent SIGTERM has before its group gets SIGKILL. */
const GRACE_MS = 10_000;
/** How far ahead a simulated limit says it resets. */
const SIMULATED_RESET_MS = 60_000;

export type Stop =
  | { state: "stopped"; reason: NodeJS.Signals }
  | { state: "stopped-limit"; reason: "simulated-limit"; resetsAt: string };

function killQuietly(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Gone already.
  }
}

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
  #timers: NodeJS.Timeout[] = [];
  readonly #onSignal = (signal: NodeJS.Signals): void => this.#request({ state: "stopped", reason: signal });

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
      if (stop.state === "stopped") this.late ??= stop.reason;
      return;
    }
    if (this.#stop) return;
    this.#stop = stop;
    if (this.#pgid !== undefined) this.#term();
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
