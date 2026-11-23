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
  /** An open file descriptor the child's stdout goes to, byte for byte; `stdout` then comes back empty. */
  stdoutFd?: number;
}

/** Runs `cmd` with `args` (no shell) and waits. A command that can't start, or is killed by a signal, has status null. */
export function run(cmd: string, args: string[], o: RunOptions = {}): RunResult {
  const r = spawnSync(cmd, args, {
    cwd: o.cwd,
    env: o.env ?? process.env,
    input: o.input,
    stdio: ["pipe", o.stdoutFd ?? "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const stderr = r.error ? `${r.stderr ?? ""}${r.error.message}\n` : r.stderr;
  return { status: r.error ? null : r.status, stdout: r.stdout ?? "", stderr };
}

/** A command line for a message, with long arguments (a sandbox profile, say) cut short. */
function describe(cmd: string, args: string[]): string {
  return [cmd, ...args].map((a) => (a.length > 120 ? `${a.slice(0, 40)}…` : a)).join(" ");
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
