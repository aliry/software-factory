import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMigrations } from "../src/upgrade/migration.ts";
import { METRICS_0_1, METRICS_HEADER, METRICS_HEADER_0_1 } from "../src/upgrade/migrations/0001-coordinator-settings.ts";
import { RECORDS } from "../src/upgrade/state.ts";

/*
 * The rule for later releases (spec 3.8, step 5): a change to a workspace template ships with a
 * migration that refreshes the workspace copies, unless the file is a record. The last release's
 * templates are kept in `test/fixtures/templates-<version>/` (R87).
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CURRENT = join(root, "templates/workspace");
const LAST = join(root, "test/fixtures/templates-0.1.0/workspace");
const LAST_RELEASE = join(root, "test/fixtures/templates-0.4.0/workspace");

/** The regular files under `dir`, as sorted `/`-joined paths relative to it. */
function files(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, prefix)).sort()) {
    const rel = prefix === "" ? name : `${prefix}/${name}`;
    if (lstatSync(join(dir, rel)).isDirectory()) out.push(...files(dir, rel));
    else out.push(rel);
  }
  return out;
}

const bytes = (dir: string, rel: string): Buffer | undefined =>
  existsSync(join(dir, rel)) ? readFileSync(join(dir, rel)) : undefined;

/** The paths whose bytes differ between `a` and `b`, or that only one holds. */
function changedBetween(a: string, b: string): string[] {
  return [...new Set([...files(a), ...files(b)])].sort().filter((rel) => {
    const now = bytes(a, rel);
    const then = bytes(b, rel);
    return now === undefined || then === undefined || !now.equals(then);
  });
}

test("each workspace template is the last release's, or a migration refreshes it, or it is a record", async () => {
  const refreshed = new Set((await loadMigrations(root)).flatMap((m) => [...m.templates]));
  const changed = changedBetween(CURRENT, LAST);
  assert.ok(changed.length > 0, "0.2.0 changes some template");
  const unhandled = changed.filter((rel) => !refreshed.has(rel) && !RECORDS.includes(rel));
  assert.deepEqual(unhandled, [], "a changed template no migration refreshes and no record names");
});

test("each template changed since 0.4.0, the last release, is one 0003 refreshes or a record (R87)", async () => {
  const m0003 = (await loadMigrations(root)).find((m) => m.id.startsWith("0003"));
  assert.ok(m0003, "0003 is loaded");
  const changed = changedBetween(CURRENT, LAST_RELEASE);
  assert.ok(changed.includes(".gitignore"), `0.5.0 changes .gitignore: ${changed.join(", ")}`);
  const unhandled = changed.filter((rel) => !m0003.templates.includes(rel) && !RECORDS.includes(rel));
  assert.deepEqual(unhandled, [], "a template changed since 0.4.0 that 0003 doesn't refresh and no record names");
});

test("0001's copy of 0.1.0's metrics.md is the fixture's, and its new header adds worker time before the date", () => {
  assert.equal(METRICS_0_1, readFileSync(join(LAST, "metrics.md"), "utf8"));
  const cells = (header: string): string[] => header.split("|").slice(1, -1).map((c) => c.trim());
  const then = cells(METRICS_HEADER_0_1);
  assert.deepEqual(cells(METRICS_HEADER), ["milestone or work", ...then.slice(1, -1), "worker time", "date"]);
});

test("0.5.0 ships no preferences.md template; 0003 names it, so a workspace's copy is handled (spec 5.1.4)", async () => {
  assert.equal(existsSync(join(CURRENT, "preferences.md")), false);
  const m0003 = (await loadMigrations(root)).find((m) => m.id.startsWith("0003"));
  assert.ok(m0003?.templates.includes("preferences.md"));
});
