import { userInfo } from "node:os";
import { isAbsolute } from "node:path";
import type { Engine } from "../engines/engine.ts";
import { FactoryError } from "../lib/errors.ts";
import { isWithin } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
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

/** Every engine's private folders of the owner's (`ownerPrivate`), without the prefix entries (a trailing `*`). */
export function closedFoldersOf(home: string, engines: readonly Engine[]): string[] {
  return engines.flatMap((e) => e.ownerPrivate(home)).filter((p) => !p.endsWith("*"));
}

/**
 * A worker's `PATH`: `env`'s, less its entries under the plugin root and every engine's private
 * folders (`workerPath`); undefined when `env` has none. The one place a worker's `PATH` is built.
 */
export function workerPathOf(
  l: Pick<Layout, "home" | "pluginRoot">,
  env: NodeJS.ProcessEnv,
  engines: readonly Engine[],
): string | undefined {
  return env.PATH === undefined ? undefined : workerPath(env.PATH, l.pluginRoot, closedFoldersOf(l.home, engines));
}

/**
 * `env` with a worker's `PATH` (`workerPathOf`), or a copy of `env` when it has none: what an
 * engine's setup lines and Copilot's version check look programs up on, so both see the same one.
 */
export function withWorkerPath(
  l: Pick<Layout, "home" | "pluginRoot">,
  env: NodeJS.ProcessEnv,
  engines: readonly Engine[],
): NodeJS.ProcessEnv {
  const PATH = workerPathOf(l, env, engines);
  return PATH === undefined ? { ...env } : { ...env, PATH };
}

/** The runner's own variables, which no engine's control may set: `PASSED_ENV`, `workerEnv`'s, and any `GIT_*`. */
function runnersOwn(key: string, own: Record<string, string>): boolean {
  return Object.hasOwn(own, key) || PASSED_ENV.some((k) => k === key) || key.startsWith("GIT_");
}

/**
 * The worker's whole environment, as `env -i` would leave it plus what the runner sets:
 * `passedEnv(parent)`, the sandbox profile's `workerEnv` (the run marker, the run's temp folder
 * and caches, git's isolation and the worker identity), and the engine's controls (`control`,
 * its `controlEnv`). Nothing else from `parent` reaches the worker, and `PATH` is the worker's
 * (`workerPathOf`, over `engines`). `runId` is the marker's qualified id, `runMarker(project, id)`;
 * anything else throws `bad-run-id` (exit 65). A control that would set one of the runner's own
 * variables (`FACTORY_RUN`, `TMPDIR`, `HOME`, `PATH`, any `GIT_*`, …) throws `internal-error`.
 */
export function workerSpawnEnv(
  parent: NodeJS.ProcessEnv,
  o: {
    runTmp: string;
    runId: string;
    l: Pick<Layout, "home" | "pluginRoot">;
    engines: readonly Engine[];
    control: Record<string, string>;
  },
): Record<string, string> {
  const env = passedEnv(parent);
  const path = workerPathOf(o.l, parent, o.engines);
  if (path !== undefined) env.PATH = path;
  const own = { ...env, ...workerEnv({ runTmp: o.runTmp }, o.runId) };
  const clash = Object.keys(o.control).filter((key) => runnersOwn(key, own));
  if (clash.length > 0) {
    throw new FactoryError("internal-error", `an engine's controls would set the runner's own ${clash.join(", ")}`);
  }
  return { ...own, ...o.control };
}
