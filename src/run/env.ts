import { userInfo } from "node:os";
import { isAbsolute } from "node:path";
import { isWithin } from "../lib/paths.ts";
import { workerEnv } from "./profile.ts";

/**
 * What a worker inherits from the runner's environment: R6's four, plus `USER`, which the login
 * needs (verified Q10: the Keychain lookup uses `$USER` as the account).
 */
export const PASSED_ENV = ["HOME", "PATH", "LANG", "TERM", "USER"] as const;

/** `PASSED_ENV` from `env` (a missing variable is left out), with a missing `USER` filled in from the account, so the login still works. */
export function passedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of PASSED_ENV) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  out.USER ??= userInfo().username;
  return out;
}

/**
 * `path` without the entries under `pluginRoot` or any of `closed` (the plugin's `bin/`, which
 * the coordinator's session puts on its PATH, and every installed plugin's, under `~/.claude`),
 * each realpathed, so a linked entry goes too. The sandbox denies reading those anyway; a worker
 * never needs them.
 */
export function workerPath(path: string, pluginRoot: string, closed: readonly string[]): string {
  const dirs = [pluginRoot, ...closed];
  return path
    .split(":")
    .filter((entry) => !(isAbsolute(entry) && dirs.some((dir) => isWithin(entry, dir))))
    .join(":");
}

/**
 * The worker's whole environment, as `env -i` would leave it plus what the runner sets:
 * `passedEnv(parent)`, the sandbox profile's `workerEnv` (the run marker, the run's temp folder
 * and caches, git's isolation and the worker identity), and the engine's controls (`control`,
 * its `controlEnv`). Nothing else from `parent` reaches the worker, and `PATH` loses its entries
 * under the plugin root and each of `closed` (`workerPath`). `runId` is the marker's qualified id,
 * `runMarker(project, id)`; anything else throws `bad-run-id` (exit 65).
 */
export function workerSpawnEnv(
  parent: NodeJS.ProcessEnv,
  o: { runTmp: string; runId: string; pluginRoot: string; closed: readonly string[]; control: Record<string, string> },
): Record<string, string> {
  const env = passedEnv(parent);
  if (env.PATH !== undefined) env.PATH = workerPath(env.PATH, o.pluginRoot, o.closed);
  return { ...env, ...workerEnv({ runTmp: o.runTmp }, o.runId), ...o.control };
}
