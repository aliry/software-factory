import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { readRegular } from "../lib/no-link.ts";
import { pluginVersion } from "../lib/version.ts";

/*
 * What a workspace records of its upgrades (spec 3.4), and how it compares with the plugin's
 * migrations (spec 3.5). The comparison is of two sets of migration ids, never of version numbers.
 * The briefing reads the same two things in bash: keep the two readers in step.
 */

/** The plugin's migrations, relative to its root: one module per migration, named by its id (R56). */
export const MIGRATIONS_DIR = "src/upgrade/migrations";
/** A migration's file name; its id is the name without `.ts`. */
export const MIGRATION_FILE = /^(\d{4}-[a-z0-9-]+)\.ts$/;
const MIGRATION_ID = /^\d{4}-[a-z0-9-]+$/;

/**
 * The workspace files that start as copies of `templates/workspace/` and are history from then on
 * (R87): no migration refreshes them, whatever their template becomes. `memory/` is the memory
 * store's folder; `preferences.md`, from 0.5.0, is no record: 0003 imports it and moves it into
 * `memory/` (spec 6.4 step 4).
 */
export const RECORDS: readonly string[] = ["ledger/progress.md", "ledger/rulings.md", "factory-changes.md", "memory/"];

/** The workspace's record of its upgrades, at its top folder. */
export const FACTORY_VERSION = "factory-version";

/**
 * A version as `factory-version` records it: `MAJOR.MINOR.PATCH`, or `unknown` for a workspace
 * whose maker nobody recorded (written by an upgrade of a workspace that had no file).
 */
const RECORDED_VERSION = /^(?:(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)|unknown)$/;

/** The version the tools give a workspace with no `factory-version`: one made before 0.2.0 (R58). */
export const UNRECORDED = "unrecorded";

export interface FactoryVersion {
  madeBy: string;
  upgradedBy?: string;
  /** The ids of the migrations applied, each once, in the order the file lists them. */
  migrations: string[];
}

/**
 * The ids of the plugin's migrations, sorted: the names of `<pluginRoot>/src/upgrade/migrations/`
 * that match `MIGRATION_FILE`, less `.ts` (R56). No folder is no migrations, as the briefing's glob
 * finds none.
 */
export function pluginMigrations(pluginRoot: string): string[] {
  let names: string[];
  try {
    names = readdirSync(join(pluginRoot, MIGRATIONS_DIR));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const ids: string[] = [];
  for (const name of names) {
    const m = MIGRATION_FILE.exec(name);
    if (m?.[1] !== undefined) ids.push(m[1]);
  }
  return ids.sort();
}

function bad(path: string, why: string): FactoryError {
  return new FactoryError("bad-factory-version", `${path} ${why}: fix it by hand`, 65);
}

/**
 * The workspace's `factory-version`, read line by line (R58): `made-by: <v>`, at most one
 * `upgraded-by: <v>`, and `migration: <id>` lines, in any order. CRLF line ends, blank lines and
 * a repeated `migration:` line read as if they weren't there. Any other line, a second `made-by:`
 * or `upgraded-by:`, or no `made-by:` refuses `bad-factory-version` (65), and so does a file that
 * can't be read. No file is undefined: a workspace made before 0.2.0, with nothing applied.
 */
export function readFactoryVersion(workspace: string): FactoryVersion | undefined {
  const path = join(workspace, FACTORY_VERSION);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unreadable";
    if (code === "ENOENT") return undefined;
    throw bad(path, `can't be read (${code})`);
  }
  let madeBy: string | undefined;
  let upgradedBy: string | undefined;
  const migrations: string[] = [];
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (/^[ \t]*$/.test(line)) continue;
    const m = /^(made-by|upgraded-by|migration): (.*)$/.exec(line);
    const key = m?.[1];
    const value = m?.[2] ?? "";
    if (key === "migration" && MIGRATION_ID.test(value)) {
      if (!migrations.includes(value)) migrations.push(value);
    } else if (key === "made-by" && madeBy === undefined && RECORDED_VERSION.test(value)) {
      madeBy = value;
    } else if (key === "upgraded-by" && upgradedBy === undefined && RECORDED_VERSION.test(value)) {
      upgradedBy = value;
    } else {
      throw bad(path, `line ${i + 1} isn't made-by: <version>, upgraded-by: <version> or migration: <id>, once each`);
    }
  }
  if (madeBy === undefined) throw bad(path, "has no made-by: line");
  return { madeBy, ...(upgradedBy === undefined ? {} : { upgradedBy }), migrations };
}

/** `v` as `factory-version` holds it: `made-by`, then `upgraded-by` when there is one, then each `migration`. */
export function formatFactoryVersion(v: FactoryVersion): string {
  const lines = [
    `made-by: ${v.madeBy}`,
    ...(v.upgradedBy === undefined ? [] : [`upgraded-by: ${v.upgradedBy}`]),
    ...v.migrations.map((id) => `migration: ${id}`),
  ];
  return `${lines.join("\n")}\n`;
}

/** Writes `text` to `path` through a temp file beside it and a rename, so a reader sees one whole file. */
function writeWhole(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { flag: "wx" });
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Writes the workspace's `factory-version`, as one whole file; then drops each migration it lists
 * from `upgrade-started` (`recordStarted`), removing that file once it names none.
 */
export function writeFactoryVersion(workspace: string, v: FactoryVersion): void {
  writeWhole(join(workspace, FACTORY_VERSION), formatFactoryVersion(v));
  const started = startedIds(workspace);
  if (started.length === 0) return;
  const left = started.filter((id) => !v.migrations.includes(id));
  if (left.length === started.length) return;
  if (left.length === 0) rmSync(join(workspace, UPGRADE_STARTED), { force: true });
  else writeWhole(join(workspace, UPGRADE_STARTED), left.map((id) => `migration: ${id}\n`).join(""));
}

/**
 * The workspace's record of the migrations a run started and `factory-version` doesn't list yet,
 * one `migration: <id>` line each: written by a migration before a step a run cut short has to go
 * on from (0003's move of `preferences.md`), and dropped once `factory-version` lists it.
 */
export const UPGRADE_STARTED = "upgrade-started";

/**
 * The ids `upgrade-started` names; none when it is absent, or isn't a regular file of
 * `migration: <id>` lines alone (a link, a folder, another line): it is trusted only in its form.
 */
function startedIds(workspace: string): string[] {
  let text: string | undefined;
  try {
    text = readRegular(join(workspace, UPGRADE_STARTED), workspace, "bad-factory-version");
  } catch (e) {
    if (e instanceof FactoryError) return [];
    throw e;
  }
  if (text === undefined) return [];
  const ids: string[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const m = /^migration: (.*)$/.exec(line);
    if (m?.[1] === undefined || !MIGRATION_ID.test(m[1])) return [];
    if (!ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

/** Records in `upgrade-started` that a run of migration `id` started on the workspace. */
export function recordStarted(workspace: string, id: string): void {
  const ids = startedIds(workspace);
  if (ids.includes(id)) return;
  writeWhole(join(workspace, UPGRADE_STARTED), [...ids, id].map((x) => `migration: ${x}\n`).join(""));
}

/**
 * Whether a run of migration `id` started on the workspace: `upgrade-started` names it, or
 * `factory-version` lists it (a run that finished). A `factory-version` that can't be read is no.
 */
export function wasStarted(workspace: string, id: string): boolean {
  if (startedIds(workspace).includes(id)) return true;
  try {
    return readFactoryVersion(workspace)?.migrations.includes(id) === true;
  } catch (e) {
    if (e instanceof FactoryError) return false;
    throw e;
  }
}

/** What a workspace made by this plugin records: made and upgraded by its version, with every migration it has. */
export function currentFactoryVersion(pluginRoot: string): FactoryVersion {
  const v = pluginVersion(pluginRoot);
  return { madeBy: v, upgradedBy: v, migrations: pluginMigrations(pluginRoot) };
}

/**
 * How the workspace stands against the plugin (spec 3.5): `newer` when it lists a migration the
 * plugin doesn't have, else `pending` when the plugin has one it doesn't list, else `same`. The
 * version named is `upgraded-by`, else `made-by`, else `unrecorded`.
 */
export type UpgradeState =
  | { kind: "same" }
  | { kind: "pending"; pending: string[]; lastBy: string }
  | { kind: "newer"; unknown: string[]; by: string };

export function upgradeState(workspace: string, pluginRoot: string): UpgradeState {
  const plugin = pluginMigrations(pluginRoot);
  const v = readFactoryVersion(workspace);
  const applied = v?.migrations ?? [];
  const by = v === undefined ? UNRECORDED : (v.upgradedBy ?? v.madeBy);
  const unknown = applied.filter((id) => !plugin.includes(id)).sort();
  if (unknown.length > 0) return { kind: "newer", unknown, by };
  const pending = plugin.filter((id) => !applied.includes(id));
  if (pending.length > 0) return { kind: "pending", pending, lastBy: by };
  return { kind: "same" };
}

/**
 * Refuses (65) a workspace that isn't at the plugin's migrations: `upgrade-pending`, or
 * `workspace-newer`. `factory-run`'s runs and `factory-guard`'s range scans call it (R57).
 */
export function checkUpgradeState(workspace: string, pluginRoot: string): void {
  const s = upgradeState(workspace, pluginRoot);
  if (s.kind === "pending") {
    const why = `${s.pending.length} migration(s) pending (workspace last upgraded by ${s.lastBy})`;
    throw new FactoryError("upgrade-pending", `${why}: see the upgrade with factory-upgrade --dry-run`, 65);
  }
  if (s.kind === "newer") {
    const why = `this workspace was upgraded by ${s.by}, newer than this plugin`;
    throw new FactoryError("workspace-newer", `${why}: install ${s.by} or newer, or go back`, 65);
  }
}
