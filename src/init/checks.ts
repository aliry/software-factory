import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Layout } from "../lib/paths.ts";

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
 * Whether the workers' own Claude login exists (R4, verified Q9): `claude auth status` with
 * `CLAUDE_CONFIG_DIR` set to the workers' folder exits 0 with `"loggedIn": true` when it does,
 * and 1 with `"loggedIn": false` when it doesn't. Anything else is `unknown`. A folder that isn't
 * there yet is `missing` without running claude. Its output is read for that one field and
 * dropped: it names the account.
 */
export function workerLoggedIn(l: Layout, env: NodeJS.ProcessEnv): "ok" | "missing" | "unknown" {
  if (!existsSync(l.workerClaudeDir)) return "missing";
  const r = spawnSync("claude", ["auth", "status"], {
    env: { ...env, CLAUDE_CONFIG_DIR: l.workerClaudeDir },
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

const shellWord = (s: string): string => (/^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The command that logs the workers in, for the owner to run in their own terminal (verified Q9). */
export function loginCommand(l: Layout): string {
  return `CLAUDE_CONFIG_DIR=${shellWord(l.workerClaudeDir)} claude auth login --claudeai`;
}
