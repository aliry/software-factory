import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import type { Dirent } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Layout } from "../lib/paths.ts";
import { VERIFIED_CLAUDE } from "../engines/claude.ts";
import { VERIFIED_COPILOT, copilotCheckEnv, copilotProgram, copilotVersion } from "../engines/copilot.ts";
import { ENGINES } from "../engines/index.ts";
import { unlockInPlace } from "../run/clone.ts";
import { withWorkerPath } from "../run/env.ts";

/** The superpowers plugin, as Claude Code's install record keys it. */
export const SUPERPOWERS = "superpowers@claude-plugins-official";

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/**
 * Whether `~/.claude/plugins/installed_plugins.json` has a `superpowers@claude-plugins-official`
 * key, under its `plugins` object or at its top. A missing or unreadable file is false.
 */
export function superpowersInstalled(l: Layout): boolean {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(join(l.home, ".claude/plugins/installed_plugins.json"), "utf8"));
  } catch {
    return false;
  }
  if (!isRecord(data)) return false;
  return (isRecord(data.plugins) && SUPERPOWERS in data.plugins) || SUPERPOWERS in data;
}

/** The oldest Node and git the factory supports (spec 8.3). */
const MIN_NODE = "26.3";
const MIN_GIT = "2.40";
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** Below 0, 0 or above 0 as `a` is older than, the same as or newer than `b`, part by part; a missing part is 0. */
function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * The first dotted version `<command> --version` prints (`git version 2.50.1 (Apple Git-155)` gives
 * `2.50.1`), found on `env`'s PATH; `missing` when there is no such command, and `unknown` when it
 * fails or prints no version.
 */
function versionOf(command: string, env: NodeJS.ProcessEnv): string {
  const r = spawnSync(command, ["--version"], {
    env,
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
  });
  if (r.error !== undefined && "code" in r.error && r.error.code === "ENOENT") return "missing";
  if (r.error !== undefined || r.status !== 0) return "unknown";
  return /\d+(?:\.\d+)+/.exec(r.stdout)?.[0] ?? "unknown";
}

/** `<v>`, with `, older than <min>` when it is. */
function atLeast(v: string, min: string): string {
  return compareVersions(v, min) < 0 ? `${v}, older than ${min}` : v;
}

/** A CLI's version against the one verified, or `missing` or `unknown`. */
function againstVerified(v: string, verified: string): string {
  if (v === "missing" || v === "unknown") return v;
  const order = compareVersions(v, verified);
  if (order === 0) return `${v} (the verified version)`;
  return `${v} (${order > 0 ? "newer" : "older"} than the verified ${verified})`;
}

/** How long the version check may take before its process group is killed, in milliseconds. */
const COPILOT_CHECK_MS = 60_000;

/** The most of the version check's stdout that is read, in bytes. */
const COPILOT_CHECK_MAX_BYTES = 64 * 1024;

/**
 * A fresh scratch folder for the version check (`sf-copilot-check-*` in the temp folder, mode
 * 0700), with the `HOME` and `TMPDIR` that `checkEnv` puts in it made (mode 0700); undefined when
 * the temp folder is unusable (missing, or not absolute: nothing is made in the cwd then).
 */
function newScratch(l: Layout, env: NodeJS.ProcessEnv): { scratch: string; checkEnv: Record<string, string> } | undefined {
  const parent = tmpdir();
  if (!isAbsolute(parent)) return undefined;
  let scratch: string;
  try {
    scratch = mkdtempSync(join(parent, "sf-copilot-check-"));
  } catch {
    return undefined;
  }
  const checkEnv = copilotCheckEnv(l, env, scratch);
  try {
    for (const dir of [checkEnv.HOME, checkEnv.TMPDIR]) if (dir !== undefined) mkdirSync(dir, { mode: 0o700 });
  } catch {
    removeScratch(scratch);
    return undefined;
  }
  return { scratch, checkEnv };
}

/**
 * Makes every real folder in `dir`, `dir` included, writable by its owner again, top down, never
 * following a link: each is found by its folder's listing (no link is walked into) and unlocked
 * with `-h` tools (`unlockInPlace`), so a link swapped in has only itself changed.
 */
function unlockFolders(dir: string): void {
  unlockInPlace(dir);
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) if (e.isDirectory()) unlockFolders(join(dir, e.name));
}

/**
 * Removes the scratch folder, best effort: once, then, if that failed and it is still a real
 * folder, once more after unlocking its folders (`unlockFolders`). True when it is gone.
 */
function removeScratch(scratch: string): boolean {
  try {
    rmSync(scratch, { recursive: true, force: true });
    return true;
  } catch {
    // A folder the check made unwritable, say: unlocked below, without following a link.
  }
  try {
    if (lstatSync(scratch, { throwIfNoEntry: false })?.isDirectory() === true) unlockFolders(scratch);
    rmSync(scratch, { recursive: true, force: true });
    return true;
  } catch {
    return lstatSync(scratch, { throwIfNoEntry: false }) === undefined;
  }
}

/** Kills the process group `pid` leads, if any is left. */
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Gone already.
  }
}

/** `path`, written `~/…` when it is under `home`: what a printed line names. */
function shown(path: string, home: string): string {
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/**
 * `<program> --version` in `checkEnv`, its cwd the scratch folder: its stdout (at most
 * `COPILOT_CHECK_MAX_BYTES`) and how it ended. It runs in a process group of its own, killed
 * (SIGKILL) once the program exits, so nothing it started outlives it or holds its stdout, and
 * after `COPILOT_CHECK_MS` at the latest. `started` is given the group's leader.
 */
function runVersion(
  program: string,
  checkEnv: Record<string, string>,
  cwd: string,
  started: (pid: number | undefined) => void,
): Promise<{ status: number | null; stdout: string; error: boolean; missing: boolean }> {
  return new Promise((done) => {
    const child = spawn(program, ["--version"], { cwd, env: checkEnv, stdio: ["ignore", "pipe", "ignore"], detached: true });
    started(child.pid);
    const chunks: Buffer[] = [];
    let size = 0;
    let status: number | null = null;
    let finished = false;
    const finish = (r: { error: boolean; missing: boolean }): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(grace);
      killGroup(child.pid);
      child.stdout.destroy();
      done({ status, stdout: Buffer.concat(chunks).toString("utf8"), ...r });
    };
    const timer = setTimeout(() => finish({ error: true, missing: false }), COPILOT_CHECK_MS);
    let grace: NodeJS.Timeout | undefined;
    child.stdout.on("data", (chunk: Buffer) => {
      if (size < COPILOT_CHECK_MAX_BYTES) chunks.push(chunk.subarray(0, COPILOT_CHECK_MAX_BYTES - size));
      size += chunk.length;
    });
    child.on("error", (err: NodeJS.ErrnoException) => finish({ error: true, missing: err.code === "ENOENT" }));
    child.on("exit", (code) => {
      status = code;
      // What the program started dies with it; its stdout then closes, which ends the check.
      killGroup(child.pid);
      grace = setTimeout(() => finish({ error: false, missing: false }), 1000);
    });
    child.on("close", () => finish({ error: false, missing: false }));
  });
}

/** The signals during the version check that remove its scratch, then end this process. */
const TRAPPED: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];

/**
 * The `check copilot:` lines (S28): the version of the `copilot` the workers would run, found by
 * absolute path on the workers' `PATH` (`copilotProgram`), run in Copilot's check environment
 * (`copilotCheckEnv`: `HOME`, `TMPDIR` and Copilot's homes in a scratch folder, never the
 * owner's) with that folder as its cwd. Only `GitHub Copilot CLI <x.y.z>.` is a version
 * (`copilotVersion`); anything else is `unknown`. No such program is `not installed (optional)`;
 * no scratch folder is `unknown`. The scratch is removed after, and on SIGINT, SIGTERM, SIGHUP or
 * SIGQUIT (`TRAPPED`), which then end this process as they would have; when it can't be removed, a
 * line under the version names it.
 */
async function copilotCheck(env: NodeJS.ProcessEnv, l: Layout): Promise<string[]> {
  const workerEnv = withWorkerPath(l, env, ENGINES);
  const program = copilotProgram(workerEnv);
  if (program === undefined) return ["check copilot: not installed (optional)"];
  const made = newScratch(l, workerEnv);
  if (made === undefined) return ["check copilot: unknown"];
  const { scratch, checkEnv } = made;
  let pid: number | undefined;
  const onSignal = (signal: NodeJS.Signals): void => {
    killGroup(pid);
    if (!removeScratch(scratch)) process.stderr.write(`factory-init: left behind: ${shown(scratch, l.home)}\n`);
    for (const s of TRAPPED) process.off(s, onSignal);
    process.kill(process.pid, signal);
  };
  for (const s of TRAPPED) process.on(s, onSignal);
  let v: string;
  try {
    const r = await runVersion(program, checkEnv, scratch, (p) => {
      pid = p;
    });
    if (r.missing) v = "missing";
    else if (r.error || r.status !== 0) v = "unknown";
    else v = copilotVersion(r.stdout) ?? "unknown";
  } finally {
    for (const s of TRAPPED) process.off(s, onSignal);
  }
  const line = `check copilot: ${v === "missing" ? "not installed (optional)" : againstVerified(v, VERIFIED_COPILOT)}`;
  if (removeScratch(scratch)) return [line];
  return [line, `  the version check's scratch folder was left behind: ${shown(scratch, l.home)}`];
}

/**
 * The toolchain's check lines (spec 8.3, R90): `check node:` for `node`, by default the Node
 * running this; `check git:` and `check claude:` for the commands on `env`'s PATH; and `check
 * sandbox-exec:`. Given the layout, `check copilot:` last (`copilotCheck`). They inform, and
 * refuse nothing.
 */
export async function toolChecks(
  env: NodeJS.ProcessEnv,
  node: string = process.versions.node,
  l?: Layout,
): Promise<string[]> {
  const git = versionOf("git", env);
  let sandboxExec = "present";
  try {
    accessSync(SANDBOX_EXEC, constants.X_OK);
  } catch {
    sandboxExec = "missing";
  }
  return [
    `check node: ${atLeast(node, MIN_NODE)}`,
    `check git: ${git === "missing" || git === "unknown" ? git : atLeast(git, MIN_GIT)}`,
    `check sandbox-exec: ${sandboxExec}`,
    `check claude: ${againstVerified(versionOf("claude", env), VERIFIED_CLAUDE)}`,
    ...(l === undefined ? [] : await copilotCheck(env, l)),
  ];
}
