import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { pluginVersion } from "../src/lib/version.ts";
import {
  MIGRATIONS_DIR,
  checkUpgradeState,
  currentFactoryVersion,
  pluginMigrations,
  readFactoryVersion,
  upgradeState,
  writeFactoryVersion,
} from "../src/upgrade/state.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function throwsCode(fn: () => unknown, code: string, exitCode: number, message?: RegExp): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, code, e.message);
    assert.equal(e.exitCode, exitCode);
    if (message) assert.match(e.message, message);
    return true;
  });
}

/** A temp plugin root at version `version`, whose migrations folder holds `files` (empty modules). */
function plugin(t: TestContext, files: string[], version = "9.9.9"): string {
  const dir = tempDir(t);
  mkdirSync(join(dir, ".claude-plugin"));
  writeFileSync(join(dir, ".claude-plugin/plugin.json"), `{\n  "version": "${version}"\n}\n`);
  mkdirSync(join(dir, MIGRATIONS_DIR), { recursive: true });
  for (const f of files) writeFileSync(join(dir, MIGRATIONS_DIR, f), "export default {};\n");
  return dir;
}

/** A temp workspace whose `factory-version` holds `text`, or none when `text` is undefined. */
function workspace(t: TestContext, text?: string): string {
  const dir = tempDir(t);
  if (text !== undefined) writeFileSync(join(dir, "factory-version"), text);
  return dir;
}

test("pluginMigrations lists the ids of the migration files, sorted, and nothing else", (t) => {
  const p = plugin(t, ["0002-b.ts", "0001-a.ts", ".gitkeep", "0003-C.ts", "003-d.ts", "0004-e.js", "notes.md"]);
  assert.deepEqual(pluginMigrations(p), ["0001-a", "0002-b"]);
  assert.deepEqual(pluginMigrations(tempDir(t)), [], "no folder, no migrations");
  // The plugin's own folder: every name in it is a migration, or .gitkeep.
  const own = readdirSync(join(root, MIGRATIONS_DIR)).filter((n) => n !== ".gitkeep");
  assert.deepEqual(pluginMigrations(root), own.map((n) => n.replace(/\.ts$/, "")).sort());
});

test("upgradeState compares sets of ids, never versions", (t) => {
  const p = plugin(t, ["0001-a.ts", "0002-b.ts"]);
  assert.deepEqual(upgradeState(workspace(t, "made-by: 9.9.9\nmigration: 0001-a\n"), p), {
    kind: "pending",
    pending: ["0002-b"],
    lastBy: "9.9.9",
  });
  const newer = "made-by: 0.1.0\nupgraded-by: 0.3.0\nmigration: 0001-a\nmigration: 0003-c\n";
  assert.deepEqual(upgradeState(workspace(t, newer), p), { kind: "newer", unknown: ["0003-c"], by: "0.3.0" });
  const same = "made-by: 0.1.9\nmigration: 0001-a\nmigration: 0002-b\n";
  assert.deepEqual(upgradeState(workspace(t, same), p), { kind: "same" });
  assert.deepEqual(upgradeState(workspace(t), p), {
    kind: "pending",
    pending: ["0001-a", "0002-b"],
    lastBy: "unrecorded",
  });
  // A plugin with no migrations, and a workspace with no file: the same.
  assert.deepEqual(upgradeState(workspace(t), plugin(t, [])), { kind: "same" });
});

test("checkUpgradeState refuses upgrade-pending and workspace-newer, each 65, and lets the same pass", (t) => {
  const p = plugin(t, ["0001-a.ts", "0002-b.ts"]);
  throwsCode(
    () => checkUpgradeState(workspace(t), p),
    "upgrade-pending",
    65,
    /^2 migration\(s\) pending \(workspace last upgraded by unrecorded\): .*factory-upgrade --dry-run/,
  );
  const newer = workspace(t, "made-by: 9.9.9\nmigration: 0001-a\nmigration: 0002-b\nmigration: 0003-c\n");
  throwsCode(() => checkUpgradeState(newer, p), "workspace-newer", 65, /upgraded by 9\.9\.9, newer than this plugin/);
  checkUpgradeState(workspace(t, "made-by: 0.1.9\nmigration: 0001-a\nmigration: 0002-b\n"), p);
});

test("factory-version reads CRLF, blank lines and a repeated migration the same, and refuses any other line", (t) => {
  const plain = readFactoryVersion(workspace(t, "made-by: 0.2.0\nupgraded-by: 0.3.0\nmigration: 0001-a\n"));
  assert.deepEqual(plain, { madeBy: "0.2.0", upgradedBy: "0.3.0", migrations: ["0001-a"] });
  for (const text of [
    "made-by: 0.2.0\r\nupgraded-by: 0.3.0\r\nmigration: 0001-a\r\n",
    "\nmade-by: 0.2.0\n\n  \nupgraded-by: 0.3.0\nmigration: 0001-a\n\n",
    "made-by: 0.2.0\nupgraded-by: 0.3.0\nmigration: 0001-a\nmigration: 0001-a\n",
    "migration: 0001-a\nupgraded-by: 0.3.0\nmade-by: 0.2.0",
  ]) {
    assert.deepEqual(readFactoryVersion(workspace(t, text)), plain, JSON.stringify(text));
  }
  assert.deepEqual(readFactoryVersion(workspace(t, "made-by: unknown\n")), { madeBy: "unknown", migrations: [] });
  assert.equal(readFactoryVersion(workspace(t)), undefined, "no file: made before 0.2.0");

  for (const text of [
    "made-by: 0.2.0\nmigration 0001-a\n",
    "made-by: 0.2.0\nmigration: 0001-A\n",
    "made-by: 0.2.0\nmigration: ../0001-a\n",
    "made-by: 0.2.0\nmigration:  0001-a\n",
    "made-by: 0.2.0\nmigration: 0001-a \n",
    "made-by: 0.2\n",
    "made-by: v0.2.0\n",
    "made-by: 0.2.0\nmade-by: 0.2.0\n",
    "made-by: 0.2.0\nupgraded-by: 0.3.0\nupgraded-by: 0.4.0\n",
    "made-by: 0.2.0\nrun: r0001\n",
    "made-by: 0.2.0\r\r\n",
    "upgraded-by: 0.3.0\nmigration: 0001-a\n",
    "",
  ]) {
    throwsCode(() => readFactoryVersion(workspace(t, text)), "bad-factory-version", 65);
  }
  const folder = workspace(t);
  mkdirSync(join(folder, "factory-version"));
  throwsCode(() => readFactoryVersion(folder), "bad-factory-version", 65, /can't be read \(EISDIR\)/);
  // The runs and the guard refuse it too, through upgradeState.
  throwsCode(() => upgradeState(workspace(t, "migration 0001-a\n"), plugin(t, [])), "bad-factory-version", 65);
});

test("writeFactoryVersion writes made-by, upgraded-by, then the migrations, and reads back the same", (t) => {
  const ws = workspace(t);
  writeFactoryVersion(ws, { madeBy: "0.2.0", upgradedBy: "0.3.0", migrations: ["0001-a", "0002-b"] });
  const text = readFileSync(join(ws, "factory-version"), "utf8");
  assert.equal(text, "made-by: 0.2.0\nupgraded-by: 0.3.0\nmigration: 0001-a\nmigration: 0002-b\n");
  writeFactoryVersion(ws, { madeBy: "0.2.0", migrations: [] });
  assert.equal(readFileSync(join(ws, "factory-version"), "utf8"), "made-by: 0.2.0\n");
  assert.deepEqual(readdirSync(ws), ["factory-version"], "no temp file is left");
  assert.deepEqual(readFactoryVersion(ws), { madeBy: "0.2.0", migrations: [] });
});

test("currentFactoryVersion is made and upgraded by the plugin's version, with every migration", (t) => {
  const p = plugin(t, ["0002-b.ts", "0001-a.ts"], "1.4.0");
  assert.deepEqual(currentFactoryVersion(p), { madeBy: "1.4.0", upgradedBy: "1.4.0", migrations: ["0001-a", "0002-b"] });
  const ws = workspace(t);
  writeFactoryVersion(ws, currentFactoryVersion(p));
  assert.deepEqual(upgradeState(ws, p), { kind: "same" });
  const own = currentFactoryVersion(root);
  assert.equal(own.madeBy, pluginVersion(root));
  assert.deepEqual(own.migrations, pluginMigrations(root));
});
