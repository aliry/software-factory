import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { FactoryError } from "../lib/errors.ts";
import { runProcesses, workerGone } from "./clone.ts";
import type { WorkerGone } from "./clone.ts";
import { SANDBOX_EXEC } from "./setup.ts";

/* Step 8 of a run: the worker, in the sandbox, and the proof that nothing of it is left. */

/** How long the runner waits for a finished worker's leftover processes to go, after killing them. */
const REAP_MS = 10_000;
/** How long the runner then waits for the worker's output pipes to close. */
const DRAIN_MS = 5_000;

/** True when `p` settles within `ms`; false (and `p` left alone) otherwise. */
async function within(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  try {
    return await Promise.race([p.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface Worker {
  /** Undefined when it couldn't be started. */
  pid: number | undefined;
  code: number | null;
  /** Waits, at most `DRAIN_MS` once the run's processes are gone, for its output to reach the run folder. */
  drain: () => Promise<void>;
}

/**
 * Starts the worker in a process group of its own (detached, so its pid is the group's id), with
 * no stdin, and waits for it to exit. Its stdout and stderr come through pipes, which the runner
 * writes to `log.jsonl` and `stderr.log`: the run folder is in the workspace, which the sandbox
 * denies, and a worker can't even `fstat` a file there (Node aborts on that at start).
 */
export async function runWorker(
  argv: string[],
  o: { profile: string; env: Record<string, string>; cwd: string; runDir: string },
): Promise<Worker> {
  const out = createWriteStream(join(o.runDir, "log.jsonl"), { flags: "wx" });
  const err = createWriteStream(join(o.runDir, "stderr.log"), { flags: "wx" });
  const child = spawn(SANDBOX_EXEC, ["-p", o.profile, "claude", ...argv], {
    cwd: o.cwd,
    env: o.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.pipe(out);
  child.stderr.pipe(err);
  const written = Promise.all([finished(out), finished(err)]).then(
    () => undefined,
    () => undefined,
  );
  const drain = async (): Promise<void> => {
    if (await within(written, DRAIN_MS)) return;
    // Something that outlived the run's processes (one the marker can't see) still holds a pipe.
    child.stdout.destroy();
    child.stderr.destroy();
    out.end();
    err.end();
    await written;
  };
  const code = await new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("exit", (exit) => resolve(exit));
  });
  return { pid: child.pid, code, drain };
}

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Gone already, or never ours.
  }
}

/**
 * Ends what is left of a finished worker: kills its process group and every process carrying
 * the run's marker, waits, and returns the proof that none is left. Throws `worker-alive` when
 * that takes longer than `REAP_MS`.
 */
export async function reap(pgid: number, marker: string): Promise<WorkerGone> {
  const deadline = Date.now() + REAP_MS;
  for (;;) {
    kill(-pgid);
    for (const pid of runProcesses(marker)) kill(pid);
    try {
      return workerGone(pgid, marker);
    } catch (e) {
      if (!(e instanceof FactoryError) || e.code !== "worker-alive" || Date.now() >= deadline) throw e;
    }
    await sleep(100);
  }
}
