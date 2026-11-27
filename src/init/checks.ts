import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { Layout } from "../lib/paths.ts";
import { shellWord } from "../lib/shell.ts";
import { PASSED_ENV } from "../run/env.ts";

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

/**
 * The environment of the login check: a worker's (`PASSED_ENV` from `env`, `USER` filled in from
 * the account when unset, verified Q10) and the workers' `CLAUDE_CONFIG_DIR`. None of the owner's
 * other variables reach it, so a key or token in theirs (`ANTHROPIC_API_KEY`, say) can't make the
 * workers look logged in.
 */
export function loginCheckEnv(l: Layout, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const key of PASSED_ENV) if (env[key] !== undefined) out[key] = env[key];
  out.USER ??= userInfo().username;
  out.CLAUDE_CONFIG_DIR = l.workerClaudeDir;
  return out;
}

/**
 * Whether the workers' own Claude login exists (R4, verified Q9): `claude auth status`, in the
 * workers' environment (`loginCheckEnv`), exits 0 with `"loggedIn": true` when it does,
 * and 1 with `"loggedIn": false` when it doesn't. Anything else is `unknown`. A folder that isn't
 * there yet is `missing` without running claude. Its output is read for that one field and
 * dropped: it names the account.
 */
export function workerLoggedIn(l: Layout, env: NodeJS.ProcessEnv): "ok" | "missing" | "unknown" {
  if (!existsSync(l.workerClaudeDir)) return "missing";
  const r = spawnSync("claude", ["auth", "status"], {
    env: loginCheckEnv(l, env),
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
  });
  if (r.error || r.status === null) return "unknown";
  let loggedIn: unknown;
  try {
    const data: unknown = JSON.parse(r.stdout);
    loggedIn = isRecord(data) ? data.loggedIn : undefined;
  } catch {
    return "unknown";
  }
  if (r.status === 0 && loggedIn === true) return "ok";
  if (r.status === 1 && loggedIn === false) return "missing";
  return "unknown";
}

/** The command that logs the workers in, for the owner to run in their own terminal (verified Q9). */
export function loginCommand(l: Layout): string {
  return `CLAUDE_CONFIG_DIR=${shellWord(l.workerClaudeDir)} claude auth login --claudeai`;
}

/** The Claude Code version this plugin's behavior was verified on (`docs/verified-cli.md`'s header). */
export const VERIFIED_CLAUDE = "2.1.332";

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

/** The claude version against `VERIFIED_CLAUDE`, or `missing` or `unknown`. */
function claudeAgainstVerified(v: string): string {
  if (v === "missing" || v === "unknown") return v;
  const order = compareVersions(v, VERIFIED_CLAUDE);
  if (order === 0) return `${v} (the verified version)`;
  return `${v} (${order > 0 ? "newer" : "older"} than the verified ${VERIFIED_CLAUDE})`;
}

/**
 * The toolchain's check lines (spec 8.3, R90): `check node:` for `node`, by default the Node
 * running this; `check git:` and `check claude:` for the commands on `env`'s PATH; and `check
 * sandbox-exec:`. They inform, and refuse nothing.
 */
export function toolChecks(env: NodeJS.ProcessEnv, node: string = process.versions.node): string[] {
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
    `check claude: ${claudeAgainstVerified(versionOf("claude", env))}`,
  ];
}
