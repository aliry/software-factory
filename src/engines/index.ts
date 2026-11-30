import { basename, dirname, join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { canonicalLoose } from "../lib/paths.ts";
import { claudeEngine } from "./claude.ts";
import { copilotEngine, copilotTokenFile } from "./copilot.ts";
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

/** `p` realpathed loosely and folded to lower case: the sandbox matches paths in any case. */
function folded(p: string): string {
  return canonicalLoose(p).toLowerCase();
}

/** True when `path` is `folder` or inside it, in any case. */
function within(path: string, folder: string): boolean {
  const p = folded(path);
  const f = folded(folder);
  return p === f || p.startsWith(f === "/" ? "/" : `${f}/`);
}

/**
 * True when the folder `dir` and the private place `entry` overlap: one holds the other, compared
 * in any case. A prefix entry (a trailing `*`) holds every name in its folder that starts with it.
 */
function overlaps(dir: string, entry: string): boolean {
  if (!entry.endsWith("*")) return within(dir, entry) || within(entry, dir);
  const named = entry.slice(0, -1);
  const prefix = join(canonicalLoose(dirname(named)), basename(named)).toLowerCase();
  return folded(dir).startsWith(prefix) || within(dirname(named), dir);
}

/**
 * What the sandbox profile of `engine`'s worker for run `r` adds to the rules every worker gets:
 * the engine's own allowances, every engine's private places of the owner's, and the programs of
 * every other engine (by name, so a copy of `engine` is still `engine`). The registry must name
 * each engine once, `engine` among them. The profile allows `allowBack` back after every private
 * deny, and `readOnly.except` writable after them, so an entry of either is refused when it
 * overlaps another engine's private places or `denied`, the engine's own `denied`, or the
 * factory's config folder (the workers' folders, the Copilot token, the owner's profile) outside
 * the engine's own workers' folder, or the token itself. Places compare in any case, as the
 * sandbox matches them. Each is an `internal-error`, never a profile with a deny lost.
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
  const others = engines.filter((e) => e.name !== engine.name);
  const closed = [
    ...others.flatMap((e) => [...e.ownerPrivate(l.home), ...e.sandbox(r, l).denied]),
    ...sandbox.denied,
    copilotTokenFile(l),
  ];
  const own = engine.workersFolder(l)?.dir;
  for (const back of [...sandbox.allowBack, ...sandbox.readOnly.except]) {
    const hit =
      closed.find((place) => overlaps(back, place)) ??
      (overlaps(back, l.configRoot) && !(own !== undefined && within(back, own)) ? l.configRoot : undefined);
    if (hit !== undefined) {
      throw new FactoryError("internal-error", `${engine.name}'s allowance ${back} would undo the deny of ${hit}`);
    }
  }
  return {
    sandbox,
    ownerPrivate: engines.flatMap((e) => e.ownerPrivate(l.home)),
    execDenied: others.flatMap((e) => e.execPatterns),
  };
}
