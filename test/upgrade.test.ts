import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { layout } from "../src/lib/paths.ts";
import { runOk } from "../src/lib/proc.ts";
import { pluginVersion } from "../src/lib/version.ts";
import { USAGE as UPGRADE_USAGE, main as upgradeMain, parseUpgradeArgs } from "../src/upgrade/cli.ts";
import { loadMigrations } from "../src/upgrade/migration.ts";
import {
  MIGRATIONS_DIR,
  checkUpgradeState,
  currentFactoryVersion,
  pluginMigrations,
  readFactoryVersion,
  upgradeState,
  writeFactoryVersion,
} from "../src/upgrade/state.ts";
import { runBin } from "./helpers/cli.ts";
import { factory, registerWorkspace, sink, writeCurrentVersion } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { gitEnv, listing, tempDir } from "./helpers/tmp.ts";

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

/* factory-upgrade: a temp plugin root at 9.9.9 whose migrations the tests write. */

/** A migration `0001-a` that writes `a.txt`, with a note and a repo note. */
const MIGRATION_A = `import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const holds = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

export default {
  id: "0001-a",
  introducedIn: "9.9.9",
  summary: "a.txt for every workspace",
  notes: ["a.txt is new"],
  templates: [],
  check: (u) => (holds(join(u.workspace, "a.txt")) === "a\\n" ? [] : [{ how: "write", path: "a.txt" }]),
  ownerNotes: () => [],
  repoNotes: () => ["the repo has no a.txt, and is left as it is"],
  apply: (u) => writeFileSync(join(u.workspace, "a.txt"), "a\\n"),
};
`;

/** A migration `0002-b` that adds `b.log` to `.gitignore`, and throws while the plugin root holds `fail.flag`. */
const MIGRATION_B = `import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ignored = (u) => {
  try {
    return readFileSync(join(u.workspace, ".gitignore"), "utf8").split("\\n").includes("b.log");
  } catch {
    return false;
  }
};

export default {
  id: "0002-b",
  introducedIn: "9.9.9",
  summary: "b.log is ignored",
  notes: ["b.log stays out of the workspace's commits"],
  templates: [".gitignore"],
  check: (u) => (ignored(u) ? [] : [{ how: "add-lines", path: ".gitignore" }]),
  ownerNotes: () => ["the profile is left as it is"],
  repoNotes: () => [],
  apply: (u) => {
    if (existsSync(join(u.pluginRoot, "fail.flag"))) throw new Error("synthetic failure");
    if (!ignored(u)) appendFileSync(join(u.workspace, ".gitignore"), "b.log\\n");
  },
};
`;

/** A temp plugin root at 9.9.9 whose migrations folder holds `files` (name to source). */
function pluginWith(t: TestContext, files: Record<string, string>): string {
  const dir = plugin(t, []);
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, MIGRATIONS_DIR, name), source);
  return dir;
}

const LEDGER = [
  "# Progress",
  "",
  "## 2026-11-24 09:00 — setup: factory created",
  "- run: none",
  "- result: the workspace and the product repo are ready (plugin 0.1.0)",
  "- next: intake with the owner",
  "",
].join("\n");

interface Ws {
  f: Factory;
  ws: string;
  git: (...args: string[]) => string;
  upgrade: (args: string[], o?: { pluginRoot?: string; lockWaitMs?: number }) => Promise<Ran>;
}

/**
 * A test factory whose workspace is a git repo with one commit, made before 0.2.0: no
 * `factory-version`, a ledger with one entry, a `.gitignore` and a `runs/` folder.
 */
function upgradeWorkspace(t: TestContext, pluginRoot: string): Ws {
  const f = factory(t);
  const ws = f.workspace;
  rmSync(join(ws, "factory-version"));
  writeFileSync(join(ws, "ledger/progress.md"), LEDGER);
  writeFileSync(join(ws, ".gitignore"), ".cache/\n");
  // As in a workspace that has had runs: the upgrade's lock is made in it.
  mkdirSync(join(ws, "runs"));
  const git = (...args: string[]): string => runOk("git", ["-C", ws, ...args], { env: gitEnv(f.home) }).stdout.trim();
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "setup: factory created");
  const upgrade = async (args: string[], o: { pluginRoot?: string; lockWaitMs?: number } = {}): Promise<Ran> => {
    const out = sink();
    const err = sink();
    const code = await upgradeMain([...args, "--workspace", ws], f.env, {
      pluginRoot,
      ...o,
      stdout: out.stream,
      stderr: err.stream,
    });
    return { code, stdout: out.text(), stderr: err.text() };
  };
  return { f, ws, git, upgrade };
}

/** The workspace as git and the file system see it: its status, then its listing. */
function snapshot(w: Ws): { status: string; listing: string[]; log: string } {
  const status = w.git("status", "--porcelain");
  return { status, listing: listing(w.ws), log: w.git("log", "--format=%H %s") };
}

const DRY_RUN = [
  "migration 0001-a: a.txt for every workspace",
  "  write a.txt",
  "note: a.txt is new",
  "repo note: the repo has no a.txt, and is left as it is",
  "migration 0002-b: b.log is ignored",
  "  add-lines .gitignore",
  "note: b.log stays out of the workspace's commits",
  "note: the profile is left as it is",
  "",
].join("\n");

test("the dry run prints the plan and changes nothing", async (t) => {
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A, "0002-b.ts": MIGRATION_B });
  const w = upgradeWorkspace(t, p);
  writeFileSync(join(w.ws, "notes.txt"), "uncommitted\n");
  const before = snapshot(w);
  const r = await w.upgrade(["--dry-run"]);
  assert.equal(r.stderr, "");
  assert.equal(r.code, 0);
  assert.equal(r.stdout, DRY_RUN);
  assert.deepEqual(snapshot(w), before);
});

test("an upgrade commits pending work first, applies in id order, records each id, ledgers and commits", async (t) => {
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A, "0002-b.ts": MIGRATION_B });
  const w = upgradeWorkspace(t, p);
  writeFileSync(join(w.ws, "notes.txt"), "uncommitted\n");
  const r = await w.upgrade([]);
  assert.equal(r.stderr, "");
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "migration 0001-a: applied\nmigration 0002-b: applied\n");

  assert.deepEqual(w.git("log", "--format=%s").split("\n"), [
    "upgrade: unrecorded → 9.9.9",
    "upgrade: pending work before unrecorded → 9.9.9",
    "setup: factory created",
  ]);
  assert.equal(w.git("show", "--name-only", "--format=", "HEAD~1"), "notes.txt");
  const changed = w.git("show", "--name-only", "--format=", "HEAD").split("\n").sort();
  assert.deepEqual(changed, [".gitignore", "a.txt", "factory-version", "ledger/progress.md"]);
  assert.equal(w.git("status", "--porcelain"), "", "everything is committed");

  // No factory-version before: made by unknown (PF20), upgraded by the plugin, both ids in order.
  const recorded = readFileSync(join(w.ws, "factory-version"), "utf8");
  assert.equal(recorded, "made-by: unknown\nupgraded-by: 9.9.9\nmigration: 0001-a\nmigration: 0002-b\n");
  assert.equal(readFileSync(join(w.ws, "a.txt"), "utf8"), "a\n");
  assert.equal(readFileSync(join(w.ws, ".gitignore"), "utf8"), ".cache/\nb.log\n");

  const ledger = readFileSync(join(w.ws, "ledger/progress.md"), "utf8");
  assert.ok(ledger.startsWith(LEDGER), "the ledger's entries stay as they were");
  const entry = ledger.slice(LEDGER.length).split("\n");
  assert.match(entry[1] ?? "", /^## \d{4}-\d{2}-\d{2} \d{2}:\d{2} — upgrade: unrecorded → 9\.9\.9$/);
  assert.deepEqual(entry.slice(2), ["- run: none", "- result: migrations 0001-a, 0002-b", "- next: intake with the owner", ""]);
  assert.equal(entry[0], "", "a blank line before the entry");

  const log = w.git("log", "--format=%H");
  const again = await w.upgrade([]);
  assert.deepEqual(again, { code: 0, stdout: "nothing to do\n", stderr: "" });
  assert.equal((await w.upgrade(["--dry-run"])).stdout, "nothing to do\n");
  assert.equal(w.git("log", "--format=%H"), log, "nothing more is committed");
  assert.deepEqual(upgradeState(w.ws, p), { kind: "same" });
});

test("a waiting runner's runs/.lock.<pid>.tmp stays out of the upgrade's commits, whether .gitignore ignores it or not", async (t) => {
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A });
  for (const ignored of [false, true]) {
    const w = upgradeWorkspace(t, p);
    if (ignored) {
      writeFileSync(join(w.ws, ".gitignore"), ".cache/\nruns/.lock*\n");
      w.git("commit", "-q", "-am", "ignore the lock");
    }
    // A runner waiting on the lock has its temp file beside it; and some pending work.
    writeFileSync(join(w.ws, "runs/.lock.424242.tmp"), "424242\n");
    writeFileSync(join(w.ws, "notes.txt"), "uncommitted\n");
    const r = await w.upgrade([]);
    assert.equal(r.stderr, "", `ignored: ${ignored}`);
    assert.equal(r.code, 0);
    assert.equal(w.git("ls-files", "--", "runs"), "", "no lock file was committed");
    assert.equal(w.git("show", "--name-only", "--format=", "HEAD~1"), "notes.txt");
    assert.equal(readFileSync(join(w.ws, "runs/.lock.424242.tmp"), "utf8"), "424242\n", "the runner's file stays");
  }
});

test("nothing pending, with uncommitted changes: nothing to do, and a note to commit them, exit 0", async (t) => {
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A });
  const w = upgradeWorkspace(t, p);
  assert.equal((await w.upgrade([])).code, 0);
  // As a previous upgrade that failed at its final commit leaves it.
  writeFileSync(join(w.ws, "notes.txt"), "uncommitted\n");
  const r = await w.upgrade([]);
  assert.deepEqual(r, {
    code: 0,
    stdout: "nothing to do\nnote: the workspace has uncommitted changes; commit them before the next step\n",
    stderr: "",
  });
  assert.match(w.git("status", "--porcelain"), /notes\.txt/, "nothing was committed");
});

/** A `running` record of run `id`, whose runner is this test process. */
function liveRecord(ws: string, id: string): void {
  mkdirSync(join(ws, "runs", id), { recursive: true });
  const record = {
    id,
    role: "builder",
    model: "opus",
    effort: "high",
    base: "0".repeat(40),
    branch: `factory/${id}`,
    clone: "/nowhere",
    startedAt: new Date().toISOString(),
    pid: process.pid,
    state: "running",
    fetched: false,
    integrity: [],
  };
  writeFileSync(join(ws, "runs", id, "run.json"), `${JSON.stringify(record, null, 2)}\n`);
}

test("it refuses while a run is live, and while runs/.lock is held", async (t) => {
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A, "0002-b.ts": MIGRATION_B });
  const live = upgradeWorkspace(t, p);
  liveRecord(live.ws, "r0001");
  const before = snapshot(live);
  const r = await live.upgrade([]);
  assert.equal(r.code, 65);
  assert.match(r.stderr, /^factory-upgrade: run-live: run r0001's runner, pid \d+, is alive: /);
  assert.equal(r.stdout, "");
  assert.deepEqual(snapshot(live), before);
  // The dry run reads only, and works while a run is live.
  assert.equal((await live.upgrade(["--dry-run"])).stdout, DRY_RUN);

  const held = upgradeWorkspace(t, p);
  writeFileSync(join(held.ws, "runs/.lock"), `${process.pid}\n`);
  const heldBefore = snapshot(held);
  const busy = await held.upgrade([], { lockWaitMs: 100 });
  assert.equal(busy.code, 75);
  assert.match(busy.stderr, /^factory-upgrade: lock-busy: runs\/\.lock is held by pid \d+/);
  assert.deepEqual(snapshot(held), heldBefore);
});

test("a migration that fails leaves factory-version naming the ones applied; a rerun applies the rest", async (t) => {
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A, "0002-b.ts": MIGRATION_B });
  const w = upgradeWorkspace(t, p);
  writeFileSync(join(p, "fail.flag"), "");
  const r = await w.upgrade([]);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, "migration 0001-a: applied\n");
  assert.equal(r.stderr, "factory-upgrade: internal-error: synthetic failure; applied: 0001-a\n");
  const recorded = readFileSync(join(w.ws, "factory-version"), "utf8");
  assert.equal(recorded, "made-by: unknown\nupgraded-by: 9.9.9\nmigration: 0001-a\n");
  assert.equal(w.git("log", "--format=%s"), "setup: factory created", "nothing is committed");

  rmSync(join(p, "fail.flag"));
  const rerun = await w.upgrade([]);
  assert.deepEqual(rerun, { code: 0, stdout: "migration 0002-b: applied\n", stderr: "" });
  assert.deepEqual(upgradeState(w.ws, p), { kind: "same" });
  assert.deepEqual(w.git("log", "--format=%s").split("\n"), [
    "upgrade: 9.9.9 → 9.9.9",
    "upgrade: pending work before 9.9.9 → 9.9.9",
    "setup: factory created",
  ]);
  const ledger = readFileSync(join(w.ws, "ledger/progress.md"), "utf8");
  assert.ok(ledger.endsWith("- result: migrations 0002-b\n- next: intake with the owner\n"), ledger);
});

test("a newer workspace is refused, and a migration blocked by work in flight refuses work-in-flight", async (t) => {
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A, "0002-b.ts": MIGRATION_B });
  const newer = upgradeWorkspace(t, p);
  writeFileSync(join(newer.ws, "factory-version"), "made-by: 9.9.9\nmigration: 0001-a\nmigration: 0003-c\n");
  const before = snapshot(newer);
  for (const args of [[], ["--dry-run"]]) {
    const r = await newer.upgrade(args);
    assert.equal(r.code, 65, args.join(" "));
    assert.match(r.stderr, /^factory-upgrade: workspace-newer: this workspace was upgraded by 9\.9\.9, newer than this plugin/);
    assert.equal(r.stdout, "");
  }
  assert.deepEqual(snapshot(newer), before);

  const blocked = MIGRATION_B.replace('templates: [".gitignore"],', 'templates: [".gitignore"],\n  blockedByWork: () => ["work/x is in flight", "work/y too"],');
  const q = pluginWith(t, { "0001-a.ts": MIGRATION_A, "0002-b.ts": blocked });
  const w = upgradeWorkspace(t, q);
  const wBefore = snapshot(w);
  const r = await w.upgrade([]);
  assert.equal(r.code, 65);
  assert.equal(r.stderr, "factory-upgrade: work-in-flight: migration 0002-b: can't run while a piece of work is in flight: work/x is in flight; work/y too\n");
  assert.equal(r.stdout, "");
  assert.deepEqual(snapshot(w), wBefore);
  // The dry run shows the refusal under its migration, and exits as the upgrade would.
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 65);
  const lines = dry.stdout.split("\n");
  assert.equal(lines[4], "migration 0002-b: b.log is ignored");
  assert.match(lines[5] ?? "", /^refused: work-in-flight: can't run while a piece of work is in flight/);
  assert.equal(lines.length, 7, "nothing more under it");
  assert.deepEqual(snapshot(w), wBefore);
});

test("a check that throws refuses the upgrade with its code before anything changes", async (t) => {
  const errors = pathToFileURL(join(root, "src/lib/errors.ts")).href;
  const refusal = 'throw new FactoryError("settings-unreadable", "synthetic refusal", 65)';
  const throwing = `import { FactoryError } from "${errors}";\n${MIGRATION_B}`.replace(
    /check: .*\n/,
    `check: () => {\n    ${refusal};\n  },\n`,
  );
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A, "0002-b.ts": throwing });
  const w = upgradeWorkspace(t, p);
  const before = snapshot(w);
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 65);
  assert.deepEqual(dry.stdout.split("\n").slice(4), [
    "migration 0002-b: b.log is ignored",
    "refused: settings-unreadable: synthetic refusal",
    "",
  ]);
  const r = await w.upgrade([]);
  assert.deepEqual(r, {
    code: 65,
    stdout: "",
    stderr: "factory-upgrade: settings-unreadable: migration 0002-b: synthetic refusal\n",
  });
  assert.deepEqual(snapshot(w), before);
});

test("a module whose id isn't its file's is bad-migration (70), and a bad flag is a usage error (64)", async (t) => {
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A, "0002-b.ts": MIGRATION_B.replace('id: "0002-b"', 'id: "0002-c"') });
  await assert.rejects(loadMigrations(p), (e: unknown) => {
    assert.ok(e instanceof FactoryError && e.code === "bad-migration" && e.exitCode === 70, String(e));
    return true;
  });
  const w = upgradeWorkspace(t, p);
  const r = await w.upgrade(["--dry-run"]);
  assert.equal(r.code, 70);
  assert.match(r.stderr, /^factory-upgrade: bad-migration: .*0002-b\.ts/);
  const ids = (await loadMigrations(pluginWith(t, { "0002-b.ts": MIGRATION_B, "0001-a.ts": MIGRATION_A }))).map((m) => m.id);
  assert.deepEqual(ids, ["0001-a", "0002-b"], "in id order");

  const bad = await w.upgrade(["--bogus"]);
  assert.equal(bad.code, 64);
  assert.ok(bad.stderr.endsWith(`${UPGRADE_USAGE}\n`), bad.stderr);
  assert.equal(parseUpgradeArgs(["--dry-run", "--workspace", "/samples/dir"]).dryRun, true);
  assert.throws(() => parseUpgradeArgs(["now"]), /unexpected argument: now/);

  // The shim runs the tool with this plugin's own migrations, which the workspace may lack.
  writeCurrentVersion(w.ws);
  const shim = runBin("factory-upgrade", ["--dry-run"], { env: w.f.env, cwd: w.ws });
  assert.deepEqual(shim, { status: 0, stdout: "nothing to do\n", stderr: "" });
});

test("a ledger with no next: line, or a workspace that isn't a repo of its own, is refused before anything changes", async (t) => {
  const p = pluginWith(t, { "0001-a.ts": MIGRATION_A });
  const w = upgradeWorkspace(t, p);
  writeFileSync(join(w.ws, "ledger/progress.md"), "# Progress\n");
  w.git("commit", "-q", "-am", "a ledger with no entry");
  const before = snapshot(w);
  const r = await w.upgrade([]);
  assert.equal(r.code, 65);
  assert.match(r.stderr, /^factory-upgrade: bad-ledger: ledger\/progress\.md has no - next: line/);
  assert.deepEqual(snapshot(w), before);

  const loose = upgradeWorkspace(t, p);
  rmSync(join(loose.ws, ".git"), { recursive: true });
  const looseBefore = listing(loose.ws);
  const r2 = await loose.upgrade([]);
  assert.equal(r2.code, 65);
  assert.match(r2.stderr, /^factory-upgrade: workspace-not-repo: /);
  assert.deepEqual(listing(loose.ws), looseBefore);
});

test("a workspace factory-init didn't make is workspace-unregistered, in the dry run and the upgrade, before any check runs (rulings S13, S15)", async (t) => {
  // A check that leaves a marker in the workspace, were it run.
  const marking = MIGRATION_A.replace("check: (u) => (", 'check: (u) => (writeFileSync(join(u.workspace, "checked"), ""), ');
  assert.notEqual(marking, MIGRATION_A);
  const p = pluginWith(t, { "0001-a.ts": marking });
  const w = upgradeWorkspace(t, p);
  rmSync(layout({ HOME: w.f.home }).workspacesFile);
  const before = snapshot(w);
  for (const args of [["--dry-run"], []]) {
    const r = await w.upgrade(args);
    assert.equal(r.code, 65, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-upgrade: workspace-unregistered: /, args.join(" "));
    assert.equal(r.stdout, "");
  }
  assert.deepEqual(snapshot(w), before, "nothing changed, and no check ran");
  // The control: listed, the dry run runs the check, which leaves its marker.
  registerWorkspace(w.ws, w.f.home);
  assert.equal((await w.upgrade(["--dry-run"])).code, 0);
  assert.equal(existsSync(join(w.ws, "checked")), true);
});
