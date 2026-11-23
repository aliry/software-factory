import { userInfo } from "node:os";
import { workerEnv } from "./profile.ts";

/**
 * What a worker inherits from the runner's environment: R6's four, plus `USER`, which the login
 * needs (verified Q10: the Keychain lookup uses `$USER` as the account).
 */
export const PASSED_ENV = ["HOME", "PATH", "LANG", "TERM", "USER"] as const;

/**
 * R6's controls, which the runner sets itself and never inherits. `TMPDIR`, R6's per-run temp
 * folder, comes with the profile's `workerEnv`. `CLAUDE_CODE_RETRY_WATCHDOG` is never set
 * (verified Q12), so a usage limit ends the run.
 */
export const CONTROL_ENV = ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_DISABLE_AUTO_MEMORY", "DISABLE_AUTOUPDATER"] as const;

/**
 * The worker's whole environment, as `env -i` would leave it plus what the runner sets:
 * `PASSED_ENV` from `parent` (a missing variable is left out, but a missing `USER` is filled in
 * from the account, so the login still works), the sandbox profile's `workerEnv` (the run marker,
 * the run's temp folder and caches, git's isolation and the worker identity), and R6's controls.
 * Nothing else from `parent` reaches the worker. `runId` is the marker's qualified id,
 * `runMarker(project, id)`; anything else throws `bad-run-id` (exit 65).
 */
export function workerSpawnEnv(
  parent: NodeJS.ProcessEnv,
  o: { workerClaudeDir: string; runTmp: string; runId: string },
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PASSED_ENV) {
    const value = parent[key];
    if (value !== undefined) env[key] = value;
  }
  env.USER ??= userInfo().username;
  return {
    ...env,
    ...workerEnv({ runTmp: o.runTmp }, o.runId),
    CLAUDE_CONFIG_DIR: o.workerClaudeDir,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    DISABLE_AUTOUPDATER: "1",
  };
}
