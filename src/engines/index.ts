import { FactoryError } from "../lib/errors.ts";
import { claudeEngine } from "./claude.ts";
import type { Layout } from "../lib/paths.ts";
import type { ProfileRules } from "../run/profile.ts";
import type { Engine, EngineRun } from "./engine.ts";

/** Every engine this plugin knows. */
export const ENGINES: readonly Engine[] = [claudeEngine];

/** The engine called `name`; any other name throws `unknown-engine` (exit 65). */
export function engineNamed(name: string, engines: readonly Engine[] = ENGINES): Engine {
  const engine = engines.find((e) => e.name === name);
  if (engine) return engine;
  const names = engines.map((e) => e.name).join(", ");
  throw new FactoryError("unknown-engine", `no engine named ${name}; the engines are ${names}`, 65);
}

/** Every engine's private folders of the owner's (`ownerPrivate`), without the prefix entries (a trailing `*`). */
export function closedFolders(home: string, engines: readonly Engine[] = ENGINES): string[] {
  return engines.flatMap((e) => e.ownerPrivate(home)).filter((p) => !p.endsWith("*"));
}

/**
 * What the sandbox profile of `engine`'s worker for run `r` adds to the rules every worker gets:
 * the engine's own allowances, every engine's private places of the owner's, and the programs of
 * every other engine (by name, so a copy of `engine` is still `engine`).
 */
export function profileRules(engine: Engine, r: EngineRun, l: Layout, engines: readonly Engine[] = ENGINES): ProfileRules {
  return {
    sandbox: engine.sandbox(r, l),
    ownerPrivate: engines.flatMap((e) => e.ownerPrivate(l.home)),
    execDenied: engines.filter((e) => e.name !== engine.name).flatMap((e) => e.execPatterns),
  };
}
