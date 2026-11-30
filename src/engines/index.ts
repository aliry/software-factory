import { basename, dirname, join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { canonicalLoose, isWithin } from "../lib/paths.ts";
import { closedFoldersOf } from "../run/env.ts";
import { claudeEngine } from "./claude.ts";
import { copilotEngine } from "./copilot.ts";
import type { Layout } from "../lib/paths.ts";
import type { ProfileRules } from "../run/profile.ts";
import type { Engine, EngineRun } from "./engine.ts";

/** Every engine this plugin knows. */
export const ENGINES: readonly Engine[] = [claudeEngine, copilotEngine];

/** The engine called `name`; any other name throws `unknown-engine` (exit 65). */
export function engineNamed(name: string, engines: readonly Engine[] = ENGINES): Engine {
  const engine = engines.find((e) => e.name === name);
  if (engine) return engine;
  const names = engines.map((e) => e.name).join(", ");
  throw new FactoryError("unknown-engine", `no engine named ${name}; the engines are ${names}`, 65);
}

/** Every engine's private folders of the owner's (`ownerPrivate`), without the prefix entries (a trailing `*`). */
export function closedFolders(home: string, engines: readonly Engine[] = ENGINES): string[] {
  return closedFoldersOf(home, engines);
}

/**
 * True when the folder `dir` and the private place `entry` overlap: one holds the other. A prefix
 * entry (a trailing `*`) holds every name in its folder that starts with it.
 */
function overlaps(dir: string, entry: string): boolean {
  if (!entry.endsWith("*")) return isWithin(dir, entry) || isWithin(entry, dir);
  const named = entry.slice(0, -1);
  const prefix = join(canonicalLoose(dirname(named)), basename(named));
  return canonicalLoose(dir).startsWith(prefix) || isWithin(dirname(named), dir);
}

/**
 * What the sandbox profile of `engine`'s worker for run `r` adds to the rules every worker gets:
 * the engine's own allowances, every engine's private places of the owner's, and the programs of
 * every other engine (by name, so a copy of `engine` is still `engine`). The registry must name
 * each engine once, `engine` among them, and since the profile allows `allowBack` back after
 * every private deny, an `allowBack` place that overlaps another engine's private places, or the
 * engine's own `denied`, is refused: each is an `internal-error`, never a profile with a deny lost.
 */
export function profileRules(engine: Engine, r: EngineRun, l: Layout, engines: readonly Engine[] = ENGINES): ProfileRules {
  const names = engines.map((e) => e.name);
  if (new Set(names).size !== names.length) {
    throw new FactoryError("internal-error", `the engines' names aren't unique: ${names.join(", ")}`);
  }
  if (!names.includes(engine.name)) {
    throw new FactoryError("internal-error", `the engines (${names.join(", ")}) don't hold the run's engine, ${engine.name}`);
  }
  const sandbox = engine.sandbox(r, l);
  const othersPrivate = engines.filter((e) => e.name !== engine.name).flatMap((e) => e.ownerPrivate(l.home));
  for (const back of sandbox.allowBack) {
    const hit = [...othersPrivate, ...sandbox.denied].find((place) => overlaps(back, place));
    if (hit !== undefined) {
      throw new FactoryError("internal-error", `${engine.name}'s allowBack ${back} would undo the deny of ${hit}`);
    }
  }
  return {
    sandbox,
    ownerPrivate: engines.flatMap((e) => e.ownerPrivate(l.home)),
    execDenied: engines.filter((e) => e.name !== engine.name).flatMap((e) => e.execPatterns),
  };
}
