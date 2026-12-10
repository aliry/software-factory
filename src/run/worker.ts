import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import type { WriteStream } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { SANDBOX_EXEC } from "./setup.ts";

/* Step 8 of a run: the worker, in the sandbox. */

/** How long the runner waits for a finished worker's leftover processes to go, after killing them (`reapRun`). */
export const REAP_MS = 10_000;
/** How long the runner then waits for the worker's output pipes to close. */
const DRAIN_MS = 5_000;

/** The longest log line, in bytes without its newline, that `onLine` is given (spec 5.6.3, call 38). */
export const LINE_MAX = 1024 * 1024;
/** The bytes of a line's start that `onHead` is given, a line too long for `onLine` included (spec 5.6.4). */
export const HEAD_BYTES = 64;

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
  /** The run folder's files that failed while the worker wrote (`log.jsonl: ENOSPC`, say). */
  outputErrors: string[];
  /**
   * The longest gap, in whole seconds, between the worker's start and its first line of
   * `log.jsonl`, two of its lines, or its last line and its exit (spec 5.6.2). Read once `drain`
   * has settled: a line the pipe still held at the exit counts then.
   */
  readonly longestSilenceS: number;
}

/**
 * Listens to `src` beside its pipe and gives `onLine` each whole line (its newline dropped) of up
 * to `LINE_MAX` bytes, in order, with the time its last bytes came, and its first `HEAD_BYTES`
 * bytes. A longer line's bytes are dropped here until its newline, past its head, and it is given
 * as undefined with that head; the pipe still copies it whole. A last line with no newline is
 * given once `src` ends.
 */
function readLines(src: Readable, onLine: (line: string | undefined, atMs: number, head: string) => void): void {
  let held: Buffer[] = [];
  let size = 0;
  let tooLong = false;
  let head = Buffer.alloc(0);
  const take = (piece: Buffer): void => {
    if (head.length < HEAD_BYTES) head = Buffer.concat([head, piece.subarray(0, HEAD_BYTES - head.length)]);
    if (tooLong) return;
    if (size + piece.length > LINE_MAX) {
      tooLong = true;
      held = [];
      size = 0;
      return;
    }
    held.push(piece);
    size += piece.length;
  };
  const end = (atMs: number): void => {
    onLine(tooLong ? undefined : Buffer.concat(held, size).toString("utf8"), atMs, head.toString("utf8"));
    held = [];
    size = 0;
    tooLong = false;
    head = Buffer.alloc(0);
  };
  src.on("data", (chunk: Buffer | string) => {
    const atMs = Date.now();
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    let from = 0;
    for (let nl = bytes.indexOf(10, from); nl >= 0; nl = bytes.indexOf(10, from)) {
      take(bytes.subarray(from, nl));
      end(atMs);
      from = nl + 1;
    }
    if (from < bytes.length) take(bytes.subarray(from));
  });
  src.once("end", () => {
    if (size > 0 || tooLong) end(Date.now());
  });
}

/**
 * Carries `src` into the file `dst`. If the file fails (a full disk, say), the error's code is
 * kept and `src` is still read to its end, its data dropped, so the worker never blocks on a full
 * pipe. Settles once `src` has ended and the file is finished or failed.
 */
function carry(src: Readable, dst: WriteStream, name: string, errors: string[]): Promise<void> {
  src.pipe(dst);
  dst.once("error", (e: NodeJS.ErrnoException) => {
    errors.push(`${name}: ${e.code ?? "error"}`);
    src.unpipe(dst);
    src.resume();
  });
  const ignore = (): undefined => undefined;
  return Promise.all([finished(src).catch(ignore), finished(dst).catch(ignore)]).then(ignore);
}

/**
 * Starts the worker (`argv`, its program first) in a process group of its own (detached, so its pid is the group's id), with
 * no stdin (a pipe given to `input` for a steerable run, spec 5.6.4), and waits for it to exit. Its stdout and stderr come through pipes, which the runner
 * writes to `log.jsonl` and `stderr.log`: the run folder is in the workspace, which the sandbox
 * denies, and a worker can't even `fstat` a file there (Node aborts on that at start).
 */
export async function runWorker(
  argv: string[],
  o: {
    /** The sandbox profile's file (`writeProfile`), written before the worker starts. */
    profileFile: string;
    env: Record<string, string>;
    cwd: string;
    runDir: string;
    /** Told the worker's pid (its group's id) once it has started, and when it has exited. */
    onStart?: (pgid: number) => void;
    onExit?: () => void;
    /**
     * Given each whole line of `log.jsonl` up to `LINE_MAX` bytes, in order, as it is copied, with its
     * arrival in ms since the epoch. It runs in the pipe's data handler: it must neither throw nor
     * wait, and a stop it wants goes through the `Stopper` (the budget's, spec 5.6.3).
     */
    onLine?: (line: string, atMs: number) => void;
    /**
     * Given each line's first `HEAD_BYTES` bytes and the whole line, which is undefined for a line
     * over `LINE_MAX`; as `onLine`, it must neither throw nor wait.
     */
    onHead?: (head: string, line: string | undefined) => void;
    /** With it, the worker's stdin is a pipe, given here once the worker is spawned; without it, ignored. */
    input?: (stdin: Writable) => void;
  },
): Promise<Worker> {
  const out = createWriteStream(join(o.runDir, "log.jsonl"), { flags: "wx" });
  const err = createWriteStream(join(o.runDir, "stderr.log"), { flags: "wx" });
  const child = spawn(SANDBOX_EXEC, ["-f", o.profileFile, ...argv], {
    cwd: o.cwd,
    env: o.env,
    detached: true,
    stdio: [o.input ? "pipe" : "ignore", "pipe", "pipe"],
  });
  if (o.input && child.stdin) {
    // A worker that ends with its input open makes a write fail (EPIPE): the relay sees it, never the run.
    child.stdin.on("error", () => undefined);
    o.input(child.stdin);
  }
  const { stdout, stderr } = child;
  if (stdout === null || stderr === null) throw new Error("the worker's output pipes were not made");
  // Gaps are measured on the monotonic clock, so a step of the wall clock can't skew them.
  const startMs = performance.now();
  const outputErrors: string[] = [];
  // The longest gap between two lines so far, and the last line's time (the start's before one).
  let longestMs = 0;
  let lastMs = startMs;
  readLines(stdout, (line, atMs, head) => {
    const nowMs = performance.now();
    longestMs = Math.max(longestMs, nowMs - lastMs);
    lastMs = nowMs;
    if (line !== undefined) o.onLine?.(line, atMs);
    o.onHead?.(head, line);
  });
  const open = new Set(["log.jsonl", "stderr.log"]);
  const pipe = (src: Readable, dst: WriteStream, name: string): Promise<void> =>
    carry(src, dst, name, outputErrors).then(() => void open.delete(name));
  const written = Promise.all([pipe(stdout, out, "log.jsonl"), pipe(stderr, err, "stderr.log")]);
  const drain = async (): Promise<number> => {
    if (await within(written, DRAIN_MS)) return 0;
    // Something that outlived the worker (one the marker can't see, or one the reap couldn't end) still holds a pipe.
    const cut = open.size;
    stdout.destroy();
    stderr.destroy();
    out.end();
    err.end();
    await written;
    return cut;
  };
  let exitMs = startMs;
  const code = new Promise<number | null>((resolve) => {
    const ended = (exit: number | null): void => {
      exitMs = performance.now();
      o.onExit?.();
      resolve(exit);
    };
    child.once("error", () => ended(null));
    child.once("exit", (exit) => ended(exit));
  });
  if (child.pid !== undefined) o.onStart?.(child.pid);
  return {
    pid: child.pid,
    code: await code,
    drain,
    outputErrors,
    get longestSilenceS(): number {
      // A line the pipe gave after the exit was written before it: no gap after it.
      return Math.floor(Math.max(longestMs, exitMs - lastMs) / 1000);
    },
  };
}
