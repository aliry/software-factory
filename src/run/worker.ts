import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { SANDBOX_EXEC } from "./setup.ts";

/* Step 8 of a run: the worker, in the sandbox. */

/** How long the runner waits for a finished worker's leftover processes to go, after killing them (`reapRun`). */
export const REAP_MS = 10_000;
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
  /**
   * Waits, at most `DRAIN_MS` once the run's processes are gone, for its output to reach the run
   * folder, then cuts off the pipes something still holds. Returns how many it cut off (0 to 2).
   */
  drain: () => Promise<number>;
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
  const open = new Set(["stdout", "stderr"]);
  const done = (name: string) => (): void => void open.delete(name);
  const written = Promise.all([
    finished(out).then(done("stdout"), done("stdout")),
    finished(err).then(done("stderr"), done("stderr")),
  ]);
  const drain = async (): Promise<number> => {
    if (await within(written, DRAIN_MS)) return 0;
    // Something that outlived the run's processes (one the marker can't see) still holds a pipe.
    const cut = open.size;
    child.stdout.destroy();
    child.stderr.destroy();
    out.end();
    err.end();
    await written;
    return cut;
  };
  const code = await new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("exit", (exit) => resolve(exit));
  });
  return { pid: child.pid, code, drain };
}
