import { spawnSync } from "node:child_process";
import { FactoryError } from "./errors.ts";

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  /** The child's whole environment; the parent's when left out. */
  env?: NodeJS.ProcessEnv;
  input?: string;
}

/** Runs `cmd` with `args` (no shell) and waits. A command that can't start, or is killed by a signal, has status null. */
export function run(cmd: string, args: string[], o: RunOptions = {}): RunResult {
  const r = spawnSync(cmd, args, {
    cwd: o.cwd,
    env: o.env ?? process.env,
    input: o.input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const stderr = r.error ? `${r.stderr ?? ""}${r.error.message}\n` : r.stderr;
  return { status: r.error ? null : r.status, stdout: r.stdout ?? "", stderr };
}

/** `run`'s result, and whether the command was stopped at its time limit. */
export interface CappedResult extends RunResult {
  timedOut: boolean;
}

/**
 * Runs `cmd` with `args` (no shell) in a session and process group of its own, as `runBytes` does,
 * with no stdin and no controlling terminal, so nothing it starts can prompt; waits for it at most
 * `timeoutMs`, then kills its whole group, whatever path it ends by. A command that can't start, or
 * is killed, has status null; one stopped at the limit is `timedOut`.
 */
export function runCapped(cmd: string, args: string[], o: { env: NodeJS.ProcessEnv; timeoutMs: number }): CappedResult {
  const r = spawnSync("/usr/bin/perl", ["-e", NEW_GROUP, cmd, ...args], {
    env: o.env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: o.timeoutMs,
    killSignal: "SIGKILL",
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.pid !== undefined && r.pid > 1) {
    try {
      process.kill(-r.pid, "SIGKILL");
    } catch {
      // The group is gone already.
    }
  }
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  const stderr = r.error ? `${r.stderr ?? ""}${r.error.message}\n` : (r.stderr ?? "");
  return { status: r.error ? null : r.status, stdout: r.stdout ?? "", stderr, timedOut };
}

/**
 * `runCapped`, in `cwd`, with the command's stdout and stderr both written to `fd`, an open file,
 * instead of read back: spawnSync then waits for the command alone, never for a pipe something it
 * started holds open. Whatever is left in its process group when it returns, by any path, is killed,
 * as by `runCapped`.
 */
export function runCappedToFile(
  cmd: string,
  args: string[],
  o: { env: NodeJS.ProcessEnv; cwd: string; timeoutMs: number; fd: number },
): { status: number | null; timedOut: boolean } {
  const r = spawnSync("/usr/bin/perl", ["-e", NEW_GROUP, cmd, ...args], {
    cwd: o.cwd,
    env: o.env,
    stdio: ["ignore", o.fd, o.fd],
    timeout: o.timeoutMs,
    killSignal: "SIGKILL",
  });
  if (r.pid !== undefined && r.pid > 1) {
    try {
      process.kill(-r.pid, "SIGKILL");
    } catch {
      // The group is gone already.
    }
  }
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  return { status: r.error ? null : r.status, timedOut };
}

/**
 * A command line for a message, with a long or multi-line argument (a sandbox profile, say) cut to
 * its first line, at most 40 characters of it.
 */
function describe(cmd: string, args: string[]): string {
  const short = (a: string): string =>
    a.length > 120 || a.includes("\n") ? `${(a.split("\n")[0] ?? "").slice(0, 40)}…` : a;
  return [cmd, ...args].map(short).join(" ");
}

/** `run`, but a non-zero exit (or a command that can't start) throws `command-failed`. */
export function runOk(cmd: string, args: string[], o: RunOptions = {}): RunResult {
  const r = run(cmd, args, o);
  if (r.status !== 0) {
    const tail = r.stderr.trim().split("\n").slice(-5).join("\n");
    const how = r.status === null ? "did not start or was killed" : `exited ${r.status}`;
    throw new FactoryError("command-failed", `${describe(cmd, args)} ${how}: ${tail}`);
  }
  return r;
}

/** Starts a new session (so a new process group, whose id is its pid), then execs its arguments. */
const NEW_GROUP = 'use POSIX (); POSIX::setsid() or die "setsid: $!\\n"; exec { $ARGV[0] } @ARGV or die "exec: $!\\n"';

/**
 * Runs `cmd` in a process group of its own, whose id is the returned pid (spawnSync has no
 * `detached`, so Apple's perl calls setsid and execs it), with no stdin; reads its stdout through
 * a pipe as bytes, and waits for it, at most `timeoutMs`. Whatever is left in its group when it
 * returns, by any path (a timeout included), is killed. A non-zero exit, a signal or a timeout
 * throws `command-failed`.
 */
export function runBytes(
  cmd: string,
  args: string[],
  o: { env: NodeJS.ProcessEnv; timeoutMs: number },
): { pid: number; stdout: Buffer } {
  const r = spawnSync("/usr/bin/perl", ["-e", NEW_GROUP, cmd, ...args], {
    env: o.env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: o.timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 2 * 1024 * 1024 * 1024,
  });
  if (r.pid !== undefined && r.pid > 1) {
    try {
      process.kill(-r.pid, "SIGKILL");
    } catch {
      // The group is gone already.
    }
  }
  if (r.error || r.status !== 0 || r.pid === undefined) {
    const tail = (r.stderr?.toString("utf8") ?? "").trim().split("\n").slice(-5).join("\n");
    const how = r.error ? r.error.message : `exited ${r.status ?? r.signal}`;
    throw new FactoryError("command-failed", `${describe(cmd, args)} ${how}: ${tail}`);
  }
  return { pid: r.pid, stdout: r.stdout };
}
