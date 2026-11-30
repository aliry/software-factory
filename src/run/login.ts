import { spawn } from "node:child_process";
import type { LoginStep } from "../engines/engine.ts";
import { killQuietly } from "./clone.ts";
import { RUN_MARKER } from "./profile.ts";
import { SANDBOX_EXEC } from "./setup.ts";

/** How long a login step may take, in ms, unless the caller says. */
export const LOGIN_TIMEOUT_MS = 60_000;

/**
 * How a login step ended: `ok`, or why not (`timeout`, `stopped`, `spawn-failed`, `signal-<SIG>`,
 * `exit-<n>`). `pgid` is its process group's, when it started: the caller reaps that group.
 */
export type LoginResult = { ok: true; pgid: number } | { ok: false; exit: string; pgid?: number };

/**
 * Runs an engine's login step (`Engine.beforeWorker`) under the worker's own sandbox profile, in
 * `step.cwd`, as the leader of its own process group, with the run's marker in its environment so
 * whatever it leaves behind can be found and reaped. The secret goes on stdin only: stdout and
 * stderr are dropped, never read or kept. Its group is killed (SIGKILL) at `timeoutMs`, when
 * `signal` aborts (`stopped`; at once, unspawned, if it already has), and once the step has exited.
 * The event loop runs meanwhile, so a stop signal to the runner is heard.
 */
export async function runLoginStep(
  step: LoginStep,
  o: { profileFile: string; marker: string; timeoutMs?: number; signal?: AbortSignal },
): Promise<LoginResult> {
  if (o.signal?.aborted) return { ok: false, exit: "stopped" };
  const child = spawn(SANDBOX_EXEC, ["-f", o.profileFile, ...step.argv], {
    env: { ...step.env, [RUN_MARKER]: o.marker },
    stdio: ["pipe", "ignore", "ignore"],
    cwd: step.cwd,
    detached: true,
  });
  const pgid = child.pid;
  let why: "timeout" | "stopped" | undefined;
  const end = (reason: "timeout" | "stopped"): void => {
    why ??= reason;
    if (pgid !== undefined) killQuietly(-pgid, "SIGKILL");
  };
  const timer = setTimeout(() => end("timeout"), o.timeoutMs ?? LOGIN_TIMEOUT_MS);
  const onAbort = (): void => end("stopped");
  o.signal?.addEventListener("abort", onAbort, { once: true });
  child.stdin.on("error", () => {});
  child.stdin.end(step.stdin);
  const done = await new Promise<{ code: number | null; signal: NodeJS.Signals | null } | "spawn-failed">((resolve) => {
    child.once("error", () => {
      if (pgid === undefined) resolve("spawn-failed");
    });
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  o.signal?.removeEventListener("abort", onAbort);
  if (pgid === undefined || done === "spawn-failed") return { ok: false, exit: "spawn-failed" };
  killQuietly(-pgid, "SIGKILL");
  if (why !== undefined) return { ok: false, exit: why, pgid };
  if (done.signal !== null) return { ok: false, exit: `signal-${done.signal}`, pgid };
  if (done.code !== 0) return { ok: false, exit: `exit-${done.code}`, pgid };
  return { ok: true, pgid };
}
