import { FactoryError } from "../lib/errors.ts";
import { claudeEngine } from "./claude.ts";
import type { Engine } from "./engine.ts";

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
