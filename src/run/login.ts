import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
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
 * Runs an engine's login step (`Engine.beforeWorker`) under the profile at `profileFile` (the
 * worker's, less the clone), in `step.cwd`, as the leader of its own process group, with the run's
 * marker in its environment. The secret goes on stdin only: stdout and stderr are dropped, never
 * read or kept. Its group is killed (SIGKILL) at `timeoutMs`, when `signal` aborts (`stopped`; at
 * once, unspawned, if it already has), and once the step has exited; the caller then reaps its
 * group and the marked processes. A process that leaves the group and hides its environment (an
 * Apple binary shows none in `ps -E`) is seen by neither: the reap is a net, not a proof, as for
 * the worker. A spawn that fails, whether it throws (`spawn`'s errno) or gives a child with no pid
 * and no stdin (EMFILE, ENFILE), is `spawn-failed`. The event loop runs meanwhile, so a stop
 * signal to the runner is heard. `o.spawn` is `child_process.spawn` unless a test sets it.
 */
export async function runLoginStep(
  step: LoginStep,
  o: { profileFile: string; marker: string; timeoutMs?: number; signal?: AbortSignal; spawn?: typeof spawn },
): Promise<LoginResult> {
  if (o.signal?.aborted) return { ok: false, exit: "stopped" };
  let child: ChildProcess;
  try {
    child = (o.spawn ?? spawn)(SANDBOX_EXEC, ["-f", o.profileFile, ...step.argv], {
      env: { ...step.env, [RUN_MARKER]: o.marker },
      stdio: ["pipe", "ignore", "ignore"],
      cwd: step.cwd,
      detached: true,
    });
  } catch {
    return { ok: false, exit: "spawn-failed" };
  }
  const pgid = child.pid;
  // Heard before anything else touches the child: a failed spawn's error comes a moment later.
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null } | "spawn-failed">((resolve) => {
    child.once("error", () => {
      if (pgid === undefined) resolve("spawn-failed");
    });
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const { stdin } = child;
  if (pgid === undefined || !stdin) {
    await done;
    return { ok: false, exit: "spawn-failed" };
  }
  let why: "timeout" | "stopped" | undefined;
  const end = (reason: "timeout" | "stopped"): void => {
    why ??= reason;
    killQuietly(-pgid, "SIGKILL");
  };
  const timer = setTimeout(() => end("timeout"), o.timeoutMs ?? LOGIN_TIMEOUT_MS);
  const onAbort = (): void => end("stopped");
  o.signal?.addEventListener("abort", onAbort, { once: true });
  stdin.on("error", () => {});
  stdin.end(step.stdin);
  const ended = await done;
  clearTimeout(timer);
  o.signal?.removeEventListener("abort", onAbort);
  if (ended === "spawn-failed") return { ok: false, exit: "spawn-failed" };
  killQuietly(-pgid, "SIGKILL");
  if (why !== undefined) return { ok: false, exit: why, pgid };
  if (ended.signal !== null) return { ok: false, exit: `signal-${ended.signal}`, pgid };
  if (ended.code !== 0) return { ok: false, exit: `exit-${ended.code}`, pgid };
  return { ok: true, pgid };
}
