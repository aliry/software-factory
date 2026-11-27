import { chmodSync, copyFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { VERIFIED_CLAUDE } from "../../src/init/checks.ts";
import { tempDir } from "./tmp.ts";

/** What the stand-in `claude` does. Each field is optional; see `fake-claude-impl.ts` for the defaults. */
export interface FakeBehavior {
  /** Its exit code (0). */
  exit?: number;
  /** Fields over the default `result` event; null writes no `result` event at all. */
  result?: object | null;
  /** `.factory-output/report.md` (`STATUS: DONE` and a line); null writes none. */
  report?: string | null;
  /** A file it writes and commits in its folder. */
  commit?: { path: string; content: string };
  /** How long it sleeps before it ends. */
  sleepMs?: number;
  /**
   * A `/bin/sh -c` script it runs in its folder once its outputs are written, with its stdout and
   * stderr (the runner's pipes) and `$NODE` set to Node's path.
   */
  shell?: string;
  /** A path it waits for, before it ends. */
  waitFor?: string;
  /** Whether it ignores SIGTERM, as a stubborn worker would. */
  ignoreTerm?: boolean;
  /** Text it writes to stderr. */
  stderr?: string;
  /** Reads and writes it tries; each comes back in the record with whether it worked. */
  probes?: { op: "read" | "write"; path: string }[];
  /**
   * What `claude auth status` prints and exits with (not logged in, exit 1, otherwise). With
   * `onlyFor`, only when `CLAUDE_CONFIG_DIR` is that folder; logged out for any other. With
   * `envFile`, it first writes its whole environment there, as JSON. With `onlyWithEnv`, only when
   * that variable is set (a stand-in for a token that would sign Claude Code in).
   */
  authStatus?: { exit: number; out: string; onlyFor?: string; envFile?: string; onlyWithEnv?: string };
  /** The version `claude --version` prints, as `<version> (Claude Code)` (`VERIFIED_CLAUDE` when left out). */
  version?: string;
}

/** What the fake writes to `.factory-output/fake-record.json`. */
export interface FakeRecord {
  /** Its pid: the worker's, and its group's id (`sandbox-exec` and the shim exec it). */
  pid: number;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  /** Each file in `.factory-input/` by name, with its text. */
  inputs: Record<string, string>;
  probes: { op: "read" | "write"; path: string; ok: boolean }[];
}

/**
 * What gets added to the environment below the runner, before the fake sees it: macOS's
 * CoreFoundation in `sandbox-exec` adds `__CF_USER_TEXT_ENCODING`, and the shim's `/bin/sh` the rest.
 */
export const ADDED_BELOW_RUNNER: readonly string[] = ["__CF_USER_TEXT_ENCODING", "PWD", "SHLVL", "OLDPWD", "_"];

const IMPL = join(dirname(fileURLToPath(import.meta.url)), "fake-claude-impl.ts");

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * A bin folder holding `claude`, a sh shim that runs a copy of `fake-claude-impl.ts`, and
 * `behavior.json`. The copy sits beside the shim, outside the plugin's source, which the workers'
 * sandbox denies. Put the folder first on `PATH`.
 */
export function installFakeClaude(t: TestContext, b: FakeBehavior): string {
  const bin = tempDir(t);
  const impl = join(bin, "fake-claude-impl.ts");
  copyFileSync(IMPL, impl);
  writeFileSync(join(bin, "behavior.json"), `${JSON.stringify({ version: VERIFIED_CLAUDE, ...b })}\n`);
  const shim = join(bin, "claude");
  writeFileSync(shim, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(impl)} "$@"\n`);
  chmodSync(shim, 0o755);
  return bin;
}
