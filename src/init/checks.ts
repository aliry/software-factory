import { spawnSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Layout } from "../lib/paths.ts";
import { VERIFIED_CLAUDE } from "../engines/claude.ts";
import { VERIFIED_COPILOT, copilotProgram, withCopilotCheckEnv } from "../engines/copilot.ts";
import { ENGINES } from "../engines/index.ts";
import { workerPathOf } from "../run/env.ts";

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

/**
 * The `check copilot:` line (S28): the version of the `copilot` the workers would run, found by
 * absolute path on the workers' `PATH` (`copilotProgram`), run in Copilot's check environment
 * (`withCopilotCheckEnv`: a scratch home, never the owner's `~/.copilot`). No such program is
 * `not installed (optional)`; no scratch home is `unknown`.
 */
function copilotCheck(env: NodeJS.ProcessEnv, l: Layout): string {
  const PATH = workerPathOf(l, env, ENGINES);
  const workerEnv = PATH === undefined ? { ...env } : { ...env, PATH };
  const program = copilotProgram(workerEnv);
  if (program === undefined) return "check copilot: not installed (optional)";
  let v: string;
  try {
    v = withCopilotCheckEnv(l, workerEnv, (checkEnv) => versionOf(program, checkEnv));
  } catch {
    // No scratch home (an unusable temp folder): a check refuses nothing.
    v = "unknown";
  }
  return `check copilot: ${v === "missing" ? "not installed (optional)" : againstVerified(v, VERIFIED_COPILOT)}`;
}

/**
 * The toolchain's check lines (spec 8.3, R90): `check node:` for `node`, by default the Node
 * running this; `check git:` and `check claude:` for the commands on `env`'s PATH; and `check
 * sandbox-exec:`. Given the layout, `check copilot:` last (`copilotCheck`). They inform, and
 * refuse nothing.
 */
export function toolChecks(env: NodeJS.ProcessEnv, node: string = process.versions.node, l?: Layout): string[] {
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
    ...(l === undefined ? [] : [copilotCheck(env, l)]),
  ];
}
