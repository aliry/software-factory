import { spawnSync } from "node:child_process";
import type { LoginStep } from "../engines/engine.ts";
import { RUN_MARKER } from "./profile.ts";
import { SANDBOX_EXEC } from "./setup.ts";

/** How long a login step may take, in ms, unless the caller says. */
export const LOGIN_TIMEOUT_MS = 60_000;

/** How a login step ended: `ok`, or why not (`timeout`, `spawn-failed`, `signal-<SIG>`, `exit-<n>`). */
export type LoginResult = { ok: true } | { ok: false; exit: string };

/**
 * Runs an engine's login step (`Engine.beforeWorker`) under the worker's own sandbox profile, in
 * the clone, with the run's marker in its environment so whatever it leaves behind can be found
 * and reaped. The secret goes on stdin only: stdout and stderr are dropped, never read or kept. It
 * is killed (SIGKILL) at `timeoutMs`.
 */
export function runLoginStep(
  step: LoginStep,
  o: { profileFile: string; cwd: string; marker: string; timeoutMs?: number },
): LoginResult {
  const ran = spawnSync(SANDBOX_EXEC, ["-f", o.profileFile, ...step.argv], {
    env: { ...step.env, [RUN_MARKER]: o.marker },
    input: step.stdin,
    stdio: ["pipe", "ignore", "ignore"],
    cwd: o.cwd,
    timeout: o.timeoutMs ?? LOGIN_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  if (ran.error !== undefined) {
    const code = (ran.error as NodeJS.ErrnoException).code;
    return { ok: false, exit: code === "ETIMEDOUT" ? "timeout" : "spawn-failed" };
  }
  if (ran.signal !== null) return { ok: false, exit: `signal-${ran.signal}` };
  if (ran.status !== 0) return { ok: false, exit: `exit-${ran.status}` };
  return { ok: true };
}
