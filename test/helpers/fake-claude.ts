import type { TestContext } from "node:test";
import { VERIFIED_CLAUDE } from "../../src/engines/claude.ts";
import { installStandIn } from "./stand-in.ts";
import type { StandInBehavior, StandInRecord } from "./stand-in.ts";

/** What the stand-in `claude` does: the shared behavior, and Claude's own. Each field is optional. */
export interface FakeBehavior extends StandInBehavior {
  /** Fields over the default `result` event; null writes no `result` event at all. */
  result?: object | null;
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
export type FakeRecord = StandInRecord;

/**
 * What gets added to the environment below the runner, before the fake sees it: macOS's
 * CoreFoundation in `sandbox-exec` adds `__CF_USER_TEXT_ENCODING`, and the shim's `/bin/sh` the rest.
 */
export const ADDED_BELOW_RUNNER: readonly string[] = ["__CF_USER_TEXT_ENCODING", "PWD", "SHLVL", "OLDPWD", "_"];

/** A bin folder holding the stand-in `claude` (`installStandIn`). Put the folder first on `PATH`. */
export function installFakeClaude(t: TestContext, b: FakeBehavior): string {
  return installStandIn(t, "claude", { version: VERIFIED_CLAUDE, ...b });
}
