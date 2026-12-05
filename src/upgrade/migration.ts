import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import type { Layout } from "../lib/paths.ts";
import { MIGRATIONS_DIR, pluginMigrations } from "./state.ts";

/*
 * What a migration is (spec 3.6): a module in `src/upgrade/migrations/`, named by its id, whose
 * default export brings one workspace one step forward. Only `factory-upgrade` imports them (R56).
 */

/** What a migration acts on: one workspace, with its settings, and the plugin that upgrades it. */
export interface UpgradeContext {
  workspace: string;
  pluginRoot: string;
  c: Effective;
  l: Layout;
  env: NodeJS.ProcessEnv;
}

/**
 * One path a migration would change, and how: the dry run prints them, a `move` with its target
 * (`  move <path> -> <to>`, R172), and each of `lines`, escaped by the migration, under it.
 */
export interface Change {
  how: "write" | "merge" | "add-lines" | "move" | "remove";
  path: string;
  /** A `move`'s target. */
  to?: string;
  /** What the dry run shows under the change: the lines a move keeps, or a write removes. */
  lines?: readonly string[];
}

export interface Migration {
  id: string;
  introducedIn: string;
  summary: string;
  notes: readonly string[];
  /** Workspace template paths this migration refreshes (Task 18's drift test). */
  templates: readonly string[];
  /**
   * The pieces of work in flight it can't run past, a line each naming its branch and what to do;
   * none when it can run.
   */
  blockedByWork?: (u: UpgradeContext) => readonly string[];
  check(u: UpgradeContext): Change[];
  /** Owner notes: config the upgrade leaves alone (the profile). */
  ownerNotes(u: UpgradeContext): string[];
  repoNotes(u: UpgradeContext): string[];
  /**
   * Idempotent: acts on what the files hold. Returns the lines the upgrade prints after its
   * `applied` line (what it recorded, say), or nothing.
   */
  apply(u: UpgradeContext): string[] | void;
}

function bad(file: string, why: string): FactoryError {
  return new FactoryError("bad-migration", `${file} ${why}`, 70);
}

/** Why `v` isn't a migration with the id `id`, or undefined when it is one. */
function notAMigration(v: unknown, id: string): string | undefined {
  if (typeof v !== "object" || v === null) return "has no default export that is a migration";
  const m = v as Record<string, unknown>;
  if (m.id !== id) return `names the id ${JSON.stringify(m.id)}, not its file's, ${id}`;
  for (const key of ["introducedIn", "summary"]) if (typeof m[key] !== "string") return `has no ${key}`;
  for (const key of ["notes", "templates"]) if (!Array.isArray(m[key])) return `has no ${key} list`;
  for (const key of ["check", "ownerNotes", "repoNotes", "apply"]) {
    if (typeof m[key] !== "function") return `has no ${key} function`;
  }
  if (m.blockedByWork !== undefined && typeof m.blockedByWork !== "function") return "has a blockedByWork that isn't a function";
  return undefined;
}

/**
 * The plugin's migrations, in id order: each file `pluginMigrations` lists, imported, and its
 * default export. A module that can't be imported, or whose export isn't a migration whose `id` is
 * its file's, is `bad-migration` (70): the plugin's own fault, caught only here (R56).
 */
export async function loadMigrations(pluginRoot: string): Promise<Migration[]> {
  const out: Migration[] = [];
  for (const id of pluginMigrations(pluginRoot)) {
    const file = join(pluginRoot, MIGRATIONS_DIR, `${id}.ts`);
    let mod: { default?: unknown };
    try {
      mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    } catch (e) {
      throw bad(file, `can't be imported: ${e instanceof Error ? e.message : String(e)}`);
    }
    const why = notAMigration(mod.default, id);
    if (why !== undefined) throw bad(file, why);
    out.push(mod.default as Migration);
  }
  return out;
}
