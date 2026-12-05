import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { recordProject, recordRepo } from "../src/config/repo-record.ts";
import { loadConfig } from "../src/config/resolve.ts";
import { coordinatorDeny, coordinatorRules, mergeSettings, repoCommonDir, rulesAdded050 } from "../src/init/permissions.ts";
import type { CoordinatorPaths } from "../src/init/permissions.ts";
import { render } from "../src/init/plan.ts";
import { layout } from "../src/lib/paths.ts";
import { runOk } from "../src/lib/proc.ts";
import { pluginVersion } from "../src/lib/version.ts";
import { main as upgradeMain } from "../src/upgrade/cli.ts";
import type { UpgradeContext } from "../src/upgrade/migration.ts";
import { METRICS_HEADER } from "../src/upgrade/migrations/0001-coordinator-settings.ts";
import migration, {
  IGNORED_050,
  METRICS_HEADER_050,
  compromiseLines,
  roleCopyPlan,
} from "../src/upgrade/migrations/0003-quality-and-memory.ts";
import { writeFactoryVersion } from "../src/upgrade/state.ts";
import { ARCHITECT_040, BUILDER_040 } from "../src/upgrade/texts-0.4.0.ts";
import { registerWorkspace, sink } from "./helpers/factory.ts";
import type { Ran } from "./helpers/factory.ts";
import { gitEnv, listing, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(root, "test/fixtures/templates-0.4.0/workspace");
const ID = "0003-quality-and-memory";
const PROJECT = "sample-app";
const SETTINGS = ".claude/settings.json";
const COMPROMISE_WHY = "removed by the upgrade to 0.5.0: since 0.5.0 a compromise is a waiver for one work";
const LISTED_WHY =
  "every run is `bad-config` until you remove it; put what it adds in memory, or for the architect or the builder in " +
  "`roles/<name>.add.md`";
const PROFILE_WHY = "every run is `bad-config` until you remove it from your profile";
const RESERVE_NOTE =
  "from 0.5.0, once the coordinator's Claude subscription is 80% spent, new runs start on another engine the owner " +
  "set up, where one can take them; `reserve.at: off` in the profile keeps them on Claude";
const NOTES = migration.notes.map((n) => `note: ${n}`);
const OWNER_RULE = "Bash(make test:*)";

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

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

interface W {
  home: string;
  ws: string;
  repo: string;
  env: NodeJS.ProcessEnv;
  p: CoordinatorPaths & { config: string };
  config: string;
  git: (...args: string[]) => string;
  repoGit: (...args: string[]) => string;
  upgrade: (args: string[]) => Promise<Ran>;
  ctx: () => UpgradeContext;
  read: (rel: string) => string;
}

/** 0.4.0's coordinator rules for `p`: today's, less what 0.5.0 adds (`rulesAdded050`). */
function settings040(p: CoordinatorPaths & { config: string }): Record<string, unknown> {
  const added = rulesAdded050(p);
  const template = readFileSync(join(FIXTURE, SETTINGS), "utf8");
  const allow = [...coordinatorRules(p).filter((r) => !added.allow.includes(r)), OWNER_RULE];
  const deny = coordinatorDeny(p).filter((r) => !added.deny.includes(r));
  return mergeSettings(template, allow, [p.integration], deny).settings;
}

/**
 * A workspace as 0.4.0's `factory-init` made it: 0.4.0's templates rendered for `sample-app`, a
 * temp repo, its repo and project recorded, 0.4.0's settings with an owner's own rule (or, with
 * `rules: "current"`, every rule a 0.5.0 init writes), a `factory-version` made by 0.4.0 with 0001
 * and 0002, committed and listed. `edit` changes its files before the commit; `profile` lines go in
 * the owner's profile's block.
 */
function workspace040(
  t: TestContext,
  o: { edit?: (ws: string) => void; profile?: string[]; rules?: "040" | "current" } = {},
): W {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const ws = join(home, "factories", PROJECT);
  const values = { project: PROJECT, repo, workspace: ws, date: "2026-12-01", version: "0.4.0", next: "intake" };
  for (const rel of files(FIXTURE)) {
    mkdirSync(dirname(join(ws, rel)), { recursive: true });
    writeFileSync(join(ws, rel), render(readFileSync(join(FIXTURE, rel), "utf8"), values));
  }
  mkdirSync(join(ws, "runs"));
  const env = gitEnv(home);
  registerWorkspace(ws, home);
  const l = layout({ HOME: home });
  const config = realpathSync(l.configRoot);
  const common = repoCommonDir(repo, env);
  const integration = join(l.worktreesRoot, PROJECT, "integration");
  const p = { workspace: ws, repo, integration, common, hooks: join(common, "hooks"), config };
  const settings =
    o.rules === "current"
      ? mergeSettings(readFileSync(join(FIXTURE, SETTINGS), "utf8"), [...coordinatorRules(p), OWNER_RULE], [integration], coordinatorDeny(p)).settings
      : settings040(p);
  writeFileSync(join(ws, SETTINGS), `${JSON.stringify(settings, null, 2)}\n`);
  writeFactoryVersion(ws, {
    madeBy: "0.4.0",
    upgradedBy: "0.4.0",
    migrations: ["0001-coordinator-settings", "0002-merge-tool"],
  });
  if (o.profile !== undefined) writeFileSync(l.profileFile, `# Profile\n\n\`\`\`factory\n${o.profile.join("\n")}\n\`\`\`\n`);
  o.edit?.(ws);
  const git = (...args: string[]): string => runOk("git", ["-C", ws, ...args], { env }).stdout.trim();
  git("init", "-q", "-b", "main");
  recordRepo(ws, repo, env);
  recordProject(ws, PROJECT, env);
  git("add", "-A");
  git("commit", "-q", "-m", "setup: factory created");
  const repoGit = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env }).stdout.trim();
  const upgrade = async (args: string[]): Promise<Ran> => {
    const out = sink();
    const err = sink();
    const code = await upgradeMain([...args, "--workspace", ws], env, { stdout: out.stream, stderr: err.stream });
    return { code, stdout: out.text(), stderr: err.text() };
  };
  const ctx = (): UpgradeContext => {
    const c = loadConfig(ws, l);
    return { workspace: c.workspace, pluginRoot: root, c, l, env };
  };
  const read = (rel: string): string => readFileSync(join(ws, rel), "utf8");
  return { home, ws, repo, env, p, config, git, repoGit, upgrade, ctx, read };
}

/** The folders 0003 makes, as the dry run names them. */
function folderLines(w: W): string[] {
  return [
    "  write memory/",
    `  write ${w.config}/memory/`,
    `  write ${w.config}/waivers/`,
    `  write ${w.config}/waivers/${PROJECT}/`,
    `  write ${w.config}/gate/`,
  ];
}

/** The folders 0003 makes, as absolute paths. */
function folders(w: W): string[] {
  const c = w.config;
  return [join(w.ws, "memory"), join(c, "memory"), join(c, "waivers"), join(c, "waivers", PROJECT), join(c, "gate")];
}

/** Runs the upgrade, checks it applied 0003 alone, then that a second run and a second `apply` change nothing. */
async function upgradeOnce(w: W): Promise<void> {
  const r = await w.upgrade([]);
  assert.equal(r.stderr, "");
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `migration ${ID}: applied\n`);
  assert.equal(w.git("status", "--porcelain"), "", "everything is committed");
  const after = listing(w.ws);
  assert.deepEqual(migration.check(w.ctx()), [], "nothing left to do");
  assert.deepEqual(migration.apply(w.ctx()), []);
  assert.deepEqual(listing(w.ws), after, "a second apply wrote nothing");
  assert.deepEqual(await w.upgrade([]), { code: 0, stdout: "nothing to do\n", stderr: "" });
  assert.deepEqual(listing(w.ws), after);
}

test("the 0.4.0 texts are pinned by their sha256 (R162)", () => {
  assert.equal(sha256(ARCHITECT_040), "78c23b95f0b9047b04e11fa492a41b54646ef940d3b820217b17c5f2ec8ffab3");
  assert.equal(sha256(BUILDER_040), "510cccf9b8e7c3105ad4d9a029f9e7f1965b4546c364ae29606e9781a99fe39d");
  assert.ok(ARCHITECT_040.endsWith("\n") && BUILDER_040.endsWith("\n"));
  assert.equal(METRICS_HEADER_050.split("|").length - 2, 12, "twelve columns");
});

test("0003 on a plain 0.4.0 workspace: the rules merged, the folders made 0700, .gitignore the template's, and a second run changes nothing", async (t) => {
  const w = workspace040(t);
  const before = listing(w.ws);
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.stderr, "");
  assert.equal(dry.code, 0);
  assert.equal(
    dry.stdout,
    [
      `migration ${ID}: ${migration.summary}`,
      `  merge ${SETTINGS}`,
      ...folderLines(w),
      "  add-lines .gitignore",
      ...NOTES,
      `note: ${RESERVE_NOTE}`,
      "",
    ].join("\n"),
  );
  assert.deepEqual(listing(w.ws), before, "the dry run wrote nothing");
  for (const f of folders(w)) assert.equal(existsSync(f), false, `${f} isn't made by the dry run`);

  await upgradeOnce(w);
  const settings = JSON.parse(w.read(SETTINGS)) as { permissions: { allow: string[]; deny: string[] } };
  const added = rulesAdded050(w.p);
  for (const rule of added.allow) assert.ok(settings.permissions.allow.includes(rule), rule);
  for (const rule of added.deny) assert.ok(settings.permissions.deny.includes(rule), rule);
  assert.ok(settings.permissions.allow.includes(OWNER_RULE), "the owner's own rule is kept");
  for (const f of folders(w)) {
    const st = lstatSync(f);
    assert.ok(st.isDirectory(), f);
    assert.equal(st.mode & 0o777, 0o700, f);
  }
  // A 0.4.0 copy with the lines appended is the template, byte for byte.
  assert.equal(w.read(".gitignore"), readFileSync(join(root, "templates/workspace/.gitignore"), "utf8"));
  assert.deepEqual(
    IGNORED_050.map((i) => i.line),
    ["memory/.lock*", "memory/.memory.md.*", "runs/*/steer/*.tmp", "runs/reserve.json*"],
  );
  for (const i of IGNORED_050) assert.match(i.comment, /^# /);
  assert.equal(w.read("metrics.md"), readFileSync(join(root, "templates/workspace/metrics.md"), "utf8"), "the template copy is left");
  const v = pluginVersion(root);
  assert.equal(
    w.read("factory-version"),
    `made-by: 0.4.0\nupgraded-by: ${v}\nmigration: 0001-coordinator-settings\nmigration: 0002-merge-tool\nmigration: ${ID}\n`,
  );
  assert.equal(w.git("log", "-1", "--format=%s"), `upgrade: 0.4.0 → ${v}`);
});

test("0003 on a workspace whose 0001 merge already holds 0.5.0's rules has no merge to do (R154)", async (t) => {
  const w = workspace040(t, { rules: "current" });
  const text = w.read(SETTINGS);
  assert.ok(!migration.check(w.ctx()).some((c) => c.path === SETTINGS));
  await upgradeOnce(w);
  assert.equal(w.read(SETTINGS), text, "settings.json unchanged");
});

test("0003 removes the project's standing compromises, each printed with its line number, and records them in one entry; the profile's it names", async (t) => {
  const block = "shape: unset\n";
  const added = "shape: unset\nroles.verifier.model: sonnet\n# keep this comment\n  stages.exploring.scenarios.depth: none\n";
  const w = workspace040(t, {
    edit: (ws) => writeFileSync(join(ws, "factory.md"), readFileSync(join(ws, "factory.md"), "utf8").replace(block, added)),
    profile: ["roles.builder.effort: low"],
  });
  const original = w.read("factory.md");
  const changes = w.read("factory-changes.md");
  const profile = readFileSync(layout({ HOME: w.home }).profileFile, "utf8");
  // The upgrade reads these settings without refusing them: it is what removes them.
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.stderr, "");
  assert.equal(dry.code, 0);
  const lines = dry.stdout.split("\n");
  assert.deepEqual(lines.slice(0, 5), [
    `migration ${ID}: ${migration.summary}`,
    "  write factory.md",
    "    line 12: roles.verifier.model: sonnet",
    "    line 14: stages.exploring.scenarios.depth: none",
    "  add-lines factory-changes.md",
  ]);
  const profileNote = lines.find((line) => line.startsWith("note: ") && line.includes("roles.builder.effort"));
  assert.ok(profileNote?.includes(PROFILE_WHY), dry.stdout);

  await upgradeOnce(w);
  assert.equal(
    w.read("factory.md"),
    original.replace("roles.verifier.model: sonnet\n", "").replace("  stages.exploring.scenarios.depth: none\n", ""),
    "every other byte is kept",
  );
  const entry = w.read("factory-changes.md").slice(changes.length);
  assert.equal(entry.match(/^## /gm)?.length, 1, "one entry");
  assert.ok(entry.includes("roles.verifier.model: sonnet") && entry.includes("stages.exploring.scenarios.depth: none"), entry);
  assert.ok(entry.includes(COMPROMISE_WHY), entry);
  assert.equal(readFileSync(layout({ HOME: w.home }).profileFile, "utf8"), profile, "the profile is untouched");
});

test("compromiseLines finds the keys in the first factory block as parseFactoryBlock reads it", () => {
  const text = [
    "# Title",
    "```factory",
    "project: x",
    "  # roles.verifier.model: sonnet",
    "   roles.verifier.model : sonnet\r",
    "",
    "stages.exploring.scenarios.depth: none",
    "```",
    "```factory",
    "scenarios.depth: none",
    "```",
  ].join("\n");
  assert.deepEqual(compromiseLines(text, ["roles.verifier.model", "stages.exploring.scenarios.depth", "scenarios.depth"]), [
    { line: 5, key: "roles.verifier.model" },
    { line: 7, key: "stages.exploring.scenarios.depth" },
  ]);
  assert.deepEqual(compromiseLines("no block\n", ["scenarios.depth"]), []);
});

test("a builder copy that only added becomes roles/builder.add.md, shown as a move with its lines; the architect's 0.4.0 text alone is removed", async (t) => {
  const w = workspace040(t, {
    edit: (ws) => {
      mkdirSync(join(ws, "roles"));
      writeFileSync(join(ws, "roles/builder.md"), `${BUILDER_040}- run the linter first\n- keep commits small\n`);
      writeFileSync(join(ws, "roles/architect.md"), ARCHITECT_040);
      writeFileSync(join(ws, "roles/_notes.md"), "mine\n");
      writeFileSync(join(ws, "roles/translator.md"), "---\nkind: writer\n---\nA custom role.\n");
    },
  });
  assert.deepEqual(roleCopyPlan(w.ws, root), {
    convert: [{ name: "builder", added: "- run the linter first\n- keep commits small\n" }],
    remove: ["architect"],
    listed: [],
  });
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 0, dry.stderr);
  const lines = dry.stdout.split("\n");
  const at = lines.indexOf("  move roles/builder.md -> roles/builder.add.md");
  assert.ok(at > 0, dry.stdout);
  assert.deepEqual(lines.slice(at + 1, at + 3), ["    - run the linter first", "    - keep commits small"]);
  assert.ok(lines.includes("  remove roles/architect.md"), dry.stdout);

  await upgradeOnce(w);
  assert.equal(w.read("roles/builder.add.md"), "- run the linter first\n- keep commits small\n");
  assert.deepEqual(readdirSync(join(w.ws, "roles")).sort(), ["_notes.md", "builder.add.md", "translator.md"]);
});

test("any other copy of a library role is listed with 6.4's words and left unchanged", async (t) => {
  const w = workspace040(t, {
    edit: (ws) => {
      mkdirSync(join(ws, "roles"));
      writeFileSync(join(ws, "roles/builder.md"), BUILDER_040.replace(/\n[^\n]+\n/, "\nchanged line\n"));
      writeFileSync(join(ws, "roles/architect.md"), ARCHITECT_040.replace(/^---\n/, "---\nextra: front matter\n"));
      writeFileSync(join(ws, "roles/security-reviewer.md"), "# my security reviewer\n");
    },
  });
  const before = ["builder.md", "architect.md", "security-reviewer.md"].map((f) => w.read(`roles/${f}`));
  const plan = roleCopyPlan(w.ws, root);
  assert.deepEqual(plan.convert, []);
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(plan.listed.map((x) => x.file), ["architect.md", "builder.md", "security-reviewer.md"]);
  for (const x of plan.listed) assert.ok(x.why.endsWith(LISTED_WHY), x.why);
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 0, dry.stderr);
  for (const file of ["architect.md", "builder.md", "security-reviewer.md"]) {
    assert.ok(dry.stdout.split("\n").some((l) => l.startsWith(`note: roles/${file}: `) && l.endsWith(LISTED_WHY)), dry.stdout);
  }
  assert.ok(!dry.stdout.includes("  move ") && !dry.stdout.includes("  remove roles"), dry.stdout);
  await upgradeOnce(w);
  assert.deepEqual(["builder.md", "architect.md", "security-reviewer.md"].map((f) => w.read(`roles/${f}`)), before);
});

test("a builder copy whose additions would be refused, or whose add file is there with other text, is listed; one whose add file holds its lines is removed", (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, "roles"));
  writeFileSync(join(dir, "roles/builder.md"), `${BUILDER_040}---\nfront: matter\n---\n`);
  writeFileSync(join(dir, "roles/architect.md"), `${ARCHITECT_040}- one\n`);
  writeFileSync(join(dir, "roles/architect.add.md"), "- other\n");
  let plan = roleCopyPlan(dir, root);
  assert.deepEqual(plan.listed.map((x) => x.file), ["architect.md", "builder.md"]);
  assert.deepEqual([plan.convert, plan.remove], [[], []]);
  writeFileSync(join(dir, "roles/architect.add.md"), "- one\n");
  plan = roleCopyPlan(dir, root);
  assert.deepEqual(plan.remove, ["architect"], "an earlier run cut short: the copy goes");
  writeFileSync(join(dir, "roles/builder.md"), `${BUILDER_040}${"x".repeat(17 * 1024)}\n`);
  assert.deepEqual(roleCopyPlan(dir, root).listed.map((x) => x.file), ["builder.md"], "over 16 KB");
});

test("a metrics.md with 0001's header gets 0.5.0's, its separator widened and two — cells before each row's date; one changed by hand is left with a note", async (t) => {
  const table = [
    "# Metrics",
    "",
    "Some text.",
    "",
    METRICS_HEADER,
    `|${"---|".repeat(10)}`,
    "| M1 | 4/5 | none | 1/2 | 0 | 0 | builder: 3 | 0 | 2h | 2026-11-30 |",
    "| unitconv | — | none | 0/0 | 0 | 0 | builder: 1 | 0 | 10m | 2026-12-01 |",
    "",
    "After.",
    "",
  ].join("\n");
  const w = workspace040(t, { edit: (ws) => writeFileSync(join(ws, "metrics.md"), table) });
  const dry = await w.upgrade(["--dry-run"]);
  assert.ok(dry.stdout.split("\n").includes("  write metrics.md"), dry.stdout);
  await upgradeOnce(w);
  assert.equal(
    w.read("metrics.md"),
    [
      "# Metrics",
      "",
      "Some text.",
      "",
      METRICS_HEADER_050,
      `|${"---|".repeat(12)}`,
      "| M1 | 4/5 | none | 1/2 | 0 | 0 | builder: 3 | 0 | 2h | — | — | 2026-11-30 |",
      "| unitconv | — | none | 0/0 | 0 | 0 | builder: 1 | 0 | 10m | — | — | 2026-12-01 |",
      "",
      "After.",
      "",
    ].join("\n"),
  );

  const hand = "# Metrics\n\n| milestone | my own | date |\n|---|---|---|\n";
  const h = workspace040(t, { edit: (ws) => writeFileSync(join(ws, "metrics.md"), hand) });
  const said = await h.upgrade(["--dry-run"]);
  assert.ok(said.stdout.split("\n").includes("note: metrics.md was changed by hand: its header is left as it is"), said.stdout);
  assert.ok(!said.stdout.includes("  write metrics.md"));
  await upgradeOnce(h);
  assert.equal(h.read("metrics.md"), hand);
});

test("a leftover check-in-idle is a remove", async (t) => {
  const w = workspace040(t, { edit: (ws) => writeFileSync(join(ws, "check-in-idle"), "2\n") });
  const dry = await w.upgrade(["--dry-run"]);
  assert.ok(dry.stdout.split("\n").includes("  remove check-in-idle"), dry.stdout);
  await upgradeOnce(w);
  assert.equal(existsSync(join(w.ws, "check-in-idle")), false);
});

test("the reserve's owner note is there only when the plugin has the reserve", (t) => {
  const w = workspace040(t);
  assert.ok(existsSync(join(root, "src/run/reserve.ts")));
  assert.ok(migration.ownerNotes(w.ctx()).includes(RESERVE_NOTE));
  const plugin = tempDir(t);
  cpSync(join(root, "templates"), join(plugin, "templates"), { recursive: true });
  const notes = migration.ownerNotes({ ...w.ctx(), pluginRoot: plugin });
  assert.ok(!notes.some((n) => /reserve/i.test(n)), notes.join("\n"));
});

test("a link where a folder goes is refused with its reader's code, and nothing is written", async (t) => {
  for (const [where, code] of [
    ["gate", "gate-unconfirmed"],
    ["memory", "memory-unreadable"],
    ["waivers", "waiver-unreadable"],
    ["workspace memory", "memory-unreadable"],
  ] as const) {
    const w = workspace040(t, {
      edit: (ws) => writeFileSync(join(ws, "check-in-idle"), "1\n"),
    });
    const elsewhere = tempDir(t);
    if (where === "workspace memory") {
      symlinkSync(elsewhere, join(w.ws, "memory"));
      w.git("add", "-A");
      w.git("commit", "-q", "-m", "a link");
    } else symlinkSync(elsewhere, join(w.config, where));
    const before = { listing: listing(w.ws), log: w.git("log", "--format=%s"), config: listing(w.config) };
    for (const args of [["--dry-run"], []]) {
      const r = await w.upgrade(args);
      assert.equal(r.code, 65, `${where}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, new RegExp(`^factory-upgrade: ${code}: migration ${ID}: `), where);
    }
    assert.deepEqual({ listing: listing(w.ws), log: w.git("log", "--format=%s"), config: listing(w.config) }, before, where);
    assert.deepEqual(readdirSync(elsewhere), [], "nothing written through the link");
  }
});

test("a project name another workspace records, or a waivers folder that holds a file, is refused waivers-exist, nothing written", async (t) => {
  const w = workspace040(t);
  const other = join(w.home, "factories/other");
  mkdirSync(other, { recursive: true });
  runOk("git", ["init", "-q", "-b", "main", other], { env: w.env });
  recordProject(other, PROJECT, w.env);
  registerWorkspace(other, w.home);
  const before = { listing: listing(w.ws), config: listing(w.config) };
  const r = await w.upgrade([]);
  assert.equal(r.code, 65, r.stdout + r.stderr);
  assert.match(r.stderr, /^factory-upgrade: waivers-exist: /);
  assert.ok(r.stderr.includes(realpathSync(other)), r.stderr);
  assert.deepEqual({ listing: listing(w.ws), config: listing(w.config) }, before);

  const v = workspace040(t);
  mkdirSync(join(v.config, "waivers", PROJECT), { recursive: true });
  writeFileSync(join(v.config, "waivers", PROJECT, "old.md"), "a waiver\n");
  const dry = await v.upgrade(["--dry-run"]);
  assert.equal(dry.code, 65);
  assert.match(dry.stderr, /^factory-upgrade: waivers-exist: /);
});

test("an owner note names a settings deny rule for a gate folder other than the tools'", (t) => {
  const w = workspace040(t);
  const settings = JSON.parse(w.read(SETTINGS)) as { permissions: { deny: string[] } };
  settings.permissions.deny.push("Edit(//elsewhere/gate/**)");
  writeFileSync(join(w.ws, SETTINGS), `${JSON.stringify(settings, null, 2)}\n`);
  const notes = migration.ownerNotes(w.ctx());
  assert.ok(notes.some((n) => n.includes("/elsewhere/gate") && n.includes(join(w.config, "gate"))), notes.join("\n"));
});

test("0003 is refused work-in-flight while a work with an approved change note or a promoted plan hasn't landed, and nothing is written", async (t) => {
  const why = (line: string): string => `factory-upgrade: work-in-flight: migration ${ID}: can't run while a piece of work is in flight: ${line}\n`;
  const land = "land it under 0.4.0 (install 0.4.0 again; no upgrade commit was made), or mark it stopped, then upgrade";
  const status = (ws: string, slug: string, text: string): void => {
    mkdirSync(join(ws, "proposals", slug), { recursive: true });
    writeFileSync(join(ws, "proposals", slug, "STATUS.md"), text);
  };

  // An approved change note, and no work branch yet.
  const a = workspace040(t, { edit: (ws) => status(ws, "unitconv", "size: small\nchange-v1: approved\n") });
  const before = { listing: listing(a.ws), log: a.git("log", "--format=%s") };
  for (const args of [["--dry-run"], []]) {
    const r = await a.upgrade(args);
    assert.equal(r.code, 65);
    assert.equal(
      r.stderr,
      why(
        "`proposals/unitconv/STATUS.md` has an approved change note or a promoted plan, no `stopped:` line and no " +
          `\`work/unitconv\` branch: ${land}`,
      ),
    );
  }
  assert.deepEqual({ listing: listing(a.ws), log: a.git("log", "--format=%s") }, before);
  for (const f of folders(a).slice(1)) assert.equal(existsSync(f), false, f);

  // A promoted plan whose branch has commits main lacks.
  const b = workspace040(t, { edit: (ws) => status(ws, "search", "size: medium\nplan-v1: promoted 1a2b3c4\n") });
  b.repoGit("switch", "-q", "-c", "work/search");
  b.repoGit("commit", "-q", "--allow-empty", "-m", "search: a step");
  b.repoGit("switch", "-q", "main");
  const r = await b.upgrade([]);
  assert.equal(r.code, 65);
  assert.equal(r.stderr, why(`\`work/search\` has commits \`main\` lacks and no \`stopped:\` line in \`proposals/search/STATUS.md\`: ${land}`));

  // Landed (its branch is in main), or stopped: the upgrade goes ahead.
  const c = workspace040(t, {
    edit: (ws) => {
      status(ws, "landed", "size: small\nchange-v1: approved\n");
      status(ws, "dropped", "size: small\nchange-v1: approved\nstopped: by the owner, 2026-12-02\n");
    },
  });
  c.repoGit("branch", "work/landed");
  await upgradeOnce(c);
});

test("a work the ledger records as landed is no work in flight, its branch deleted; one it doesn't name still is", async (t) => {
  const landed = (slug: string) => (ws: string): void => {
    mkdirSync(join(ws, "proposals", "unitconv"), { recursive: true });
    writeFileSync(join(ws, "proposals", "unitconv", "STATUS.md"), "size: small\nchange-v1: approved\n");
    appendFileSync(
      join(ws, "ledger/progress.md"),
      `\n## 2026-12-01 16:00 — merge: work/${slug} fast-forwarded\n- run: none\n- result: main at 1a2b3c4\n- next: intake\n`,
    );
  };
  await upgradeOnce(workspace040(t, { edit: landed("unitconv") }));

  const other = workspace040(t, { edit: landed("unitconv2") });
  const r = await other.upgrade(["--dry-run"]);
  assert.equal(r.code, 65, r.stdout);
  assert.match(r.stderr, /^factory-upgrade: work-in-flight: .*`proposals\/unitconv\/STATUS.md`/);
});

test("the upgrade writes through no link in the workspace: at a temp file's name, at factory-changes.md or at a folder; the target is unchanged", async (t) => {
  const compromise = (ws: string): void =>
    writeFileSync(join(ws, "factory.md"), readFileSync(join(ws, "factory.md"), "utf8").replace("shape: unset\n", "shape: unset\nroles.verifier.model: sonnet\n"));
  for (const name of [`.gitignore.${process.pid}.tmp`, `factory.md.${process.pid}.tmp`, "factory-changes.md", ".claude"]) {
    const w = workspace040(t, { edit: compromise });
    const elsewhere = tempDir(t);
    const victim = join(elsewhere, "victim.md");
    writeFileSync(victim, "the owner's own file\n");
    if (name === ".claude") {
      cpSync(join(w.ws, SETTINGS), join(elsewhere, "settings.json"));
      rmSync(join(w.ws, ".claude"), { recursive: true });
      symlinkSync(elsewhere, join(w.ws, ".claude"));
    } else {
      rmSync(join(w.ws, name), { force: true });
      symlinkSync(victim, join(w.ws, name));
    }
    w.git("add", "-A");
    w.git("commit", "-q", "-m", "a link");
    const before = { listing: listing(w.ws), log: w.git("log", "--format=%s"), elsewhere: listing(elsewhere) };
    for (const args of [["--dry-run"], []]) {
      const r = await w.upgrade(args);
      assert.equal(r.code, 65, `${name}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /^factory-upgrade: (workspace-link|settings-unreadable): migration 0003-quality-and-memory: /, name);
    }
    assert.equal(readFileSync(victim, "utf8"), "the owner's own file\n", name);
    assert.deepEqual({ listing: listing(w.ws), log: w.git("log", "--format=%s"), elsewhere: listing(elsewhere) }, before, name);
  }
});

test("apply, called with a temp file's name taken by a link, refuses and writes nothing through it", (t) => {
  const w = workspace040(t);
  const victim = join(tempDir(t), "victim.md");
  writeFileSync(victim, "the owner's own file\n");
  symlinkSync(victim, join(w.ws, `.gitignore.${process.pid}.tmp`));
  assert.throws(() => migration.apply(w.ctx()), { code: "workspace-link" });
  assert.equal(readFileSync(victim, "utf8"), "the owner's own file\n");
  assert.ok(lstatSync(join(w.ws, ".gitignore")).isFile());
});

test("the dry run prints a move's target and the lines under a change", async (t) => {
  const w = workspace040(t, {
    edit: (ws) => {
      mkdirSync(join(ws, "roles"));
      writeFileSync(join(ws, "roles/builder.md"), `${BUILDER_040}- a\u001b[31m line\n`);
    },
  });
  const dry = await w.upgrade(["--dry-run"]);
  const lines = dry.stdout.split("\n");
  const at = lines.indexOf("  move roles/builder.md -> roles/builder.add.md");
  assert.equal(lines[at + 1], "    - a\\u001b[31m line", "control characters escaped");
  assert.equal(statSync(join(w.ws, "roles/builder.md")).isFile(), true);
});
