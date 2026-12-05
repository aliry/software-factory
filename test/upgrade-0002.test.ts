import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { recordProject } from "../src/config/repo-record.ts";
import { loadConfig } from "../src/config/resolve.ts";
import {
  coordinatorDeny,
  coordinatorRules,
  mergeSettings,
  pinnedIntegrationGit,
  repoCommonDir,
} from "../src/init/permissions.ts";
import type { CoordinatorPaths } from "../src/init/permissions.ts";
import { layout } from "../src/lib/paths.ts";
import { runOk } from "../src/lib/proc.ts";
import { pluginVersion } from "../src/lib/version.ts";
import { main as upgradeMain } from "../src/upgrade/cli.ts";
import type { UpgradeContext } from "../src/upgrade/migration.ts";
import migration from "../src/upgrade/migrations/0002-merge-tool.ts";
import quality0003, { RESERVE_NOTE } from "../src/upgrade/migrations/0003-quality-and-memory.ts";
import { writeFactoryVersion } from "../src/upgrade/state.ts";
import { PROJECT, factory, sink } from "./helpers/factory.ts";
import type { Ran } from "./helpers/factory.ts";
import { gitEnv, listing } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ID = "0002-merge-tool";
const SETTINGS = ".claude/settings.json";
const LOCAL = ".claude/settings.local.json";
/** What 0002 says of `work/<slug>`, in flight against `main`: what lands it, or stops it. */
const inFlight = (slug: string, main = "main"): string =>
  `\`work/${slug}\` has commits \`${main}\` lacks and no \`stopped:\` line in \`proposals/${slug}/STATUS.md\`: ` +
  "land it under 0.3.0 (install 0.3.0 again; no upgrade commit was made), or mark it stopped, then upgrade";
/** What 0002 says of a work branch whose name is no work's slug: no `STATUS.md` can stop it. */
const unstoppable = (name: string): string =>
  `\`${name}\` has commits \`main\` lacks, and its name holds no work's slug, so no \`STATUS.md\` can mark it stopped: ` +
  "land it under 0.3.0 (install 0.3.0 again; no upgrade commit was made), then upgrade";
/** The upgrade's refusal of 0002 for the works `lines` say. */
const IN_FLIGHT_OF = (...lines: string[]): string =>
  `migration ${ID}: can't run while a piece of work is in flight: ${lines.join("; ")}`;
const IN_FLIGHT = IN_FLIGHT_OF(inFlight("unitconv"));
const NOTES = migration.notes.map((n) => `note: ${n}`);
/**
 * 0003's lines in a dry run on `w`, a 0.3.0 workspace: its settings hold 0.5.0's rules already
 * (`coordinatorRules` and `coordinatorDeny` are the current ones), so it has no merge; the owner's
 * folders are yet to be made, the template's `preferences.md` is moved (R173) and there is no
 * `.gitignore`.
 */
function plan0003(w: W): string[] {
  return [
    `migration ${quality0003.id}: ${quality0003.summary}`,
    "  write memory/",
    ...["memory", "waivers", `waivers/${PROJECT}`, "gate"].map((f) => `  write ${w.p.config}/${f}/`),
    "  move preferences.md -> memory/imported-preferences.md",
    "  add-lines .gitignore",
    ...quality0003.notes.map((n) => `note: ${n}`),
    `note: ${RESERVE_NOTE}`,
  ];
}
/** The upgrade's output when it applies 0002 and 0003. */
const APPLIED = `migration ${ID}: applied\nmigration ${quality0003.id}: applied\n`;

/** 0.3.0's `coordinatorRules`: no `factory-merge`, and the integration worktree's raw `merge` before its `add`. */
function rules030(p: CoordinatorPaths): string[] {
  const i = pinnedIntegrationGit(p);
  const rules = coordinatorRules(p).filter((r) => r !== "Bash(factory-merge:*)");
  rules.splice(rules.indexOf(`Bash(${i} add:*)`), 0, `Bash(${i} merge:*)`);
  return rules;
}

/** The settings `factory-init` writes for `p` with `rules`: the template's, with them merged in. */
function initSettings(p: CoordinatorPaths & { config: string }, rules: string[]): Record<string, unknown> {
  const template = readFileSync(join(root, "templates/workspace", SETTINGS), "utf8");
  return mergeSettings(template, rules, [p.integration], coordinatorDeny(p)).settings;
}

interface W {
  home: string;
  ws: string;
  repo: string;
  env: NodeJS.ProcessEnv;
  p: CoordinatorPaths & { config: string };
  settings: () => { permissions: { allow: string[] } } & Record<string, unknown>;
  git: (...args: string[]) => string;
  repoGit: (...args: string[]) => string;
  upgrade: (args: string[], env?: NodeJS.ProcessEnv) => Promise<Ran>;
  ctx: () => UpgradeContext;
}

/** `path` with the last part of `root`, a folder it is in, in capitals: the same folder on a case-insensitive volume. */
function shout(path: string, root: string): string {
  return join(dirname(root), basename(root).toUpperCase(), relative(root, path));
}

/**
 * A workspace as 0.3.0's `factory-init` made it: its repo and project recorded, the settings
 * `factory-init` wrote with 0.3.0's rules, the template's `preferences.md`, and a `factory-version`
 * that lists 0001 alone, committed. `lines` go in factory.md's block. With `shout`, the rules spell
 * the repo and the home folder in capitals (`shout`), as `factory-init` wrote them from a path typed
 * in another case, while the workspace records the repo as the file system spells it.
 */
function workspace030(t: TestContext, o: { lines?: string[]; shout?: boolean } = {}): W {
  const f = factory(t, {}, { lines: o.lines });
  const env = gitEnv(f.home);
  const ws = f.workspace;
  recordProject(ws, PROJECT, env);
  const repo = o.shout === true ? shout(f.repo, f.repo) : f.repo;
  const common = repoCommonDir(repo, env);
  const worktrees = layout({ HOME: f.home }).worktreesRoot;
  const integration = join(o.shout === true ? shout(worktrees, f.home) : worktrees, PROJECT, "integration");
  const config = realpathSync(layout({ HOME: f.home }).configRoot);
  const p = { workspace: ws, repo, integration, common, hooks: join(common, "hooks"), config };
  const settings = initSettings(p, rules030(p));
  mkdirSync(join(ws, ".claude"), { recursive: true });
  mkdirSync(join(ws, "runs"));
  writeFileSync(join(ws, SETTINGS), `${JSON.stringify(settings, null, 2)}\n`);
  writeFactoryVersion(ws, { madeBy: "0.3.0", upgradedBy: "0.3.0", migrations: ["0001-coordinator-settings"] });
  writeFileSync(join(ws, "ledger/progress.md"), "# Progress\n\n## 2026-11-30 09:00 — M1 merged\n- next: intake\n");
  writeFileSync(join(ws, "preferences.md"), readFileSync(join(root, "test/fixtures/templates-0.4.0/workspace/preferences.md"), "utf8").replace("{{project}}", PROJECT));
  const git = (...args: string[]): string => runOk("git", ["-C", ws, ...args], { env }).stdout.trim();
  git("add", "-A");
  git("commit", "-q", "-m", "setup: factory created");
  const repoGit = (...args: string[]): string => runOk("git", ["-C", f.repo, ...args], { env }).stdout.trim();
  const upgrade = async (args: string[], e: NodeJS.ProcessEnv = env): Promise<Ran> => {
    const out = sink();
    const err = sink();
    const code = await upgradeMain([...args, "--workspace", ws], e, { stdout: out.stream, stderr: err.stream });
    return { code, stdout: out.text(), stderr: err.text() };
  };
  const ctx = (): UpgradeContext => {
    const l = layout({ HOME: f.home });
    const c = loadConfig(ws, l);
    return { workspace: c.workspace, pluginRoot: root, c, l, env };
  };
  const read = (): { permissions: { allow: string[] } } & Record<string, unknown> =>
    JSON.parse(readFileSync(join(ws, SETTINGS), "utf8")) as { permissions: { allow: string[] } } & Record<string, unknown>;
  return { home: f.home, ws, repo: f.repo, env, p, settings: read, git, repoGit, upgrade, ctx };
}

/** A branch `name` in the repo with one commit main lacks; main stays checked out. */
function unlanded(w: W, name: string): void {
  w.repoGit("switch", "-q", "-c", name);
  w.repoGit("commit", "-q", "--allow-empty", "-m", `${name}: a step`);
  w.repoGit("switch", "-q", "main");
}

/** `proposals/<slug>/STATUS.md` in the workspace, holding `text`. */
function status(w: W, slug: string, text: string): void {
  mkdirSync(join(w.ws, "proposals", slug), { recursive: true });
  writeFileSync(join(w.ws, "proposals", slug, "STATUS.md"), text);
}

/** The owner note that names `rule` in `file`, a rule that lets a raw merge through. */
function coveringNote(file: string, rule: string): string {
  return (
    `${file} allows ${rule}, which lets a raw git merge through without asking: 0002 leaves it, since it is ` +
    "yours; while it stays, a raw merge doesn't ask, and the check of the work branch's merges reports it " +
    "(unrecorded-merge)"
  );
}

/** The dry run and the upgrade are both refused `code`/`exit` with `stderr`, and nothing in the workspace changes. */
async function refused(w: W, exit: number, stderr: string | RegExp, env?: NodeJS.ProcessEnv): Promise<void> {
  const before = { listing: listing(w.ws), log: w.git("log", "--format=%s") };
  for (const args of [["--dry-run"], []]) {
    const r = await w.upgrade(args, env);
    assert.equal(r.code, exit, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    if (typeof stderr === "string") assert.equal(r.stderr, stderr);
    else assert.match(r.stderr, stderr);
    if (args.length > 0) {
      const lines = r.stdout.split("\n");
      assert.equal(lines[0], `migration ${ID}: ${migration.summary}`);
      assert.match(lines[1] ?? "", /^refused: /);
    }
  }
  assert.deepEqual({ listing: listing(w.ws), log: w.git("log", "--format=%s") }, before, "nothing was written");
}

test("0002 on a 0.3.0 workspace: the raw merge rule out, factory-merge's in, as a new workspace has them; a second run has nothing to do", async (t) => {
  const w = workspace030(t);
  const file = join(w.ws, SETTINGS);
  const raw = `Bash(${pinnedIntegrationGit(w.p)} merge:*)`;
  assert.ok(w.settings().permissions.allow.includes(raw), "the fixture holds 0.3.0's rule");
  assert.deepEqual(migration.check(w.ctx()), [{ how: "merge", path: SETTINGS }], "pending until applied");

  const before = listing(w.ws);
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.stderr, "");
  assert.equal(dry.code, 0);
  assert.equal(dry.stdout, [`migration ${ID}: ${migration.summary}`, `  merge ${SETTINGS}`, ...NOTES, ...plan0003(w), ""].join("\n"));
  assert.ok(
    dry.stdout.split("\n").some((line) => line.startsWith("note: ") && line.includes("your user settings (~/.claude/settings.json) aren't read")),
    "a note says the user settings aren't read",
  );
  assert.deepEqual(listing(w.ws), before, "the dry run wrote nothing");

  const ino = statSync(file).ino;
  const r = await w.upgrade([]);
  assert.equal(r.stderr, "");
  assert.equal(r.code, 0);
  assert.equal(r.stdout, APPLIED);
  // A new workspace's settings and an upgraded one's agree (Review Focus 5), rule for rule and in order.
  assert.deepEqual(w.settings(), initSettings(w.p, coordinatorRules(w.p)));
  assert.notEqual(statSync(file).ino, ino, "written through a temp file and a rename");
  assert.deepEqual(readdirSync(join(w.ws, ".claude")).filter((n) => n.endsWith(".tmp")), [], "no temp file left");
  const v = pluginVersion(root);
  assert.equal(
    readFileSync(join(w.ws, "factory-version"), "utf8"),
    `made-by: 0.3.0\nupgraded-by: ${v}\nmigration: 0001-coordinator-settings\nmigration: ${ID}\nmigration: ${quality0003.id}\n`,
  );
  // The template's preferences.md, with no entry, is moved and nothing is imported (R173).
  assert.equal(existsSync(join(w.ws, "preferences.md")), false);
  assert.ok(existsSync(join(w.ws, "memory/imported-preferences.md")));
  assert.equal(existsSync(join(w.ws, "memory/memory.md")), false, "no store written");
  assert.equal(w.git("status", "--porcelain"), "");
  assert.equal(w.git("log", "-1", "--format=%s"), `upgrade: 0.3.0 → ${v}`);

  assert.deepEqual(migration.check(w.ctx()), []);
  const after = listing(w.ws);
  assert.deepEqual(migration.apply(w.ctx()), []);
  assert.deepEqual(listing(w.ws), after, "a second apply wrote nothing");
  assert.deepEqual(await w.upgrade([]), { code: 0, stdout: "nothing to do\n", stderr: "" });
});

test("0002 takes out 0.3.0's raw merge rule whose paths are in another case than the record's, and names one so spelled that it leaves", async (t) => {
  const w = workspace030(t, { shout: true });
  if (!existsSync(w.p.repo)) {
    t.skip("the volume is case-sensitive");
    return;
  }
  assert.notEqual(w.p.repo, w.repo, "the rules spell the repo otherwise than the workspace records it");
  const raw = `Bash(${pinnedIntegrationGit(w.p)} merge:*)`;
  assert.ok(w.settings().permissions.allow.includes(raw), "the fixture holds 0.3.0's rule, so spelled");
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 0, dry.stderr);
  assert.equal(dry.stdout, [`migration ${ID}: ${migration.summary}`, `  merge ${SETTINGS}`, ...NOTES, ...plan0003(w), ""].join("\n"));
  const r = await w.upgrade([]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, APPLIED);
  assert.deepEqual(w.settings(), initSettings(w.p, coordinatorRules(w.p)), "a new workspace's settings, but for spelling");
  assert.deepEqual(await w.upgrade([]), { code: 0, stdout: "nothing to do\n", stderr: "" });

  // Rules so spelled that 0002 leaves: the owner's shorter one, and 0.3.0's own in settings.local.json, never written.
  const shorter = `Bash(${pinnedIntegrationGit(w.p)} merge --no-ff:*)`;
  const settings = w.settings();
  settings.permissions.allow.push(shorter);
  writeFileSync(join(w.ws, SETTINGS), `${JSON.stringify(settings, null, 2)}\n`);
  writeFileSync(join(w.ws, LOCAL), `${JSON.stringify({ permissions: { allow: [raw] } }, null, 2)}\n`);
  assert.deepEqual(migration.check(w.ctx()), [], "the owner's rule stays");
  assert.deepEqual(migration.ownerNotes(w.ctx()), [coveringNote(SETTINGS, shorter), coveringNote(LOCAL, raw)]);
});

test("0002 keeps every other rule, the owner's included, in place and in order, and names each that still lets a raw merge through, in settings.json and settings.local.json alike", async (t) => {
  const igit = (w: W): string => pinnedIntegrationGit(w.p);
  const covering = (w: W): string[] => [
    "Bash(git:*)",
    `Bash(git -C ${w.p.integration}:*)`,
    `Bash(${igit(w)} merge --no-ff:*)`,
    "Bash(git merge:*)",
    "Bash",
  ];
  const w = workspace030(t);
  const owners = covering(w);
  const settings = initSettings(w.p, rules030(w.p));
  const rules = (settings.permissions as { allow: string[] }).allow;
  const k = rules.indexOf("Bash(factory-plan:*)");
  const old = ["Bash(npm test:*)", ...rules.slice(0, k), "Bash(npx tsc:*)", ...rules.slice(k), ...owners];
  writeFileSync(join(w.ws, SETTINGS), `${JSON.stringify({ ...settings, permissions: { ...settings.permissions as object, allow: old } }, null, 2)}\n`);
  writeFileSync(join(w.ws, LOCAL), `${JSON.stringify({ permissions: { allow: ["Bash(ls:*)", ...owners] } }, null, 2)}\n`);
  // A work marked stopped that still has a commit main lacks, which doesn't block the upgrade.
  unlanded(w, "work/halted");
  status(w, "halted", "# halted\n\nstopped: by the owner, 2026-12-01\n");
  w.git("add", "-A");
  w.git("commit", "-q", "-m", "the owner's rules");

  const said = (file: string): string[] => owners.map((rule) => `note: ${coveringNote(file, rule)}`);
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 0, dry.stderr);
  assert.equal(
    dry.stdout,
    [
      `migration ${ID}: ${migration.summary}`,
      `  merge ${SETTINGS}`,
      ...NOTES,
      ...said(SETTINGS),
      ...said(LOCAL),
      "note: work/halted is marked stopped but still has 1 commit(s) main lacks: its merges made before 0.4.0 have no " +
        "records, so it lands only after each of them is adopted (factory-merge)",
      ...plan0003(w),
      "",
    ].join("\n"),
  );
  const local = readFileSync(join(w.ws, LOCAL), "utf8");
  const r = await w.upgrade([]);
  assert.equal(r.code, 0, r.stderr);
  const raw = `Bash(${igit(w)} merge:*)`;
  const expected = old.filter((x) => x !== raw);
  expected.splice(expected.indexOf("Bash(factory-branch:*)") + 1, 0, "Bash(factory-merge:*)");
  assert.deepEqual(w.settings().permissions.allow, expected, "only the raw merge rule left, and factory-merge's came in");
  assert.equal(readFileSync(join(w.ws, LOCAL), "utf8"), local, "settings.local.json is the owner's: never written");
});

test("0002 with no covering rule and no stopped work gives no owner note; a settings.local.json that isn't JSON is noted", async (t) => {
  const w = workspace030(t);
  writeFileSync(join(w.ws, LOCAL), "{ nope\n");
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 0, dry.stderr);
  assert.deepEqual(dry.stdout.split("\n").filter((l) => l.startsWith("note: ")), [
    ...NOTES,
    `note: ${LOCAL} isn't JSON, so 0002 can't tell whether it allows a raw git merge: check it by hand`,
    ...plan0003(w).filter((l) => l.startsWith("note: ")),
  ]);
});

test("a settings.json that won't parse is refused settings-unreadable, 65, with nothing written", async (t) => {
  const w = workspace030(t);
  writeFileSync(join(w.ws, SETTINGS), "{ not json\n");
  w.git("commit", "-q", "-am", "broken");
  const why = "the workspace's .claude/settings.json isn't JSON; mend it by hand, then run again";
  await refused(w, 65, `factory-upgrade: settings-unreadable: migration ${ID}: ${why}\n`);
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(
    dry.stdout,
    `migration ${ID}: ${migration.summary}\nrefused: settings-unreadable: ${why}\n` +
      `migration ${quality0003.id}: ${quality0003.summary}\nrefused: settings-unreadable: ${why}\n`,
  );
});

test("blockedByWork: a work branch with commits main lacks and no stopped: line is in flight, and the upgrade is refused with nothing written", async (t) => {
  // work/unitconv, with a STATUS.md that has no stopped: line.
  const a = workspace030(t);
  unlanded(a, "work/unitconv");
  status(a, "unitconv", "# unitconv\n\nplan-v2: approved\n");
  a.git("add", "-A");
  a.git("commit", "-q", "-m", "status");
  await refused(a, 65, `factory-upgrade: work-in-flight: ${IN_FLIGHT}\n`);
  assert.deepEqual(migration.blockedByWork?.(a.ctx()), [inFlight("unitconv")]);
  // The same, with GIT_DIR in the caller's environment naming an empty repo: the tool's git ignores it.
  const empty = join(a.home, "empty");
  runOk("git", ["init", "-q", empty], { env: a.env });
  await refused(a, 65, `factory-upgrade: work-in-flight: ${IN_FLIGHT}\n`, { ...a.env, GIT_DIR: join(empty, ".git") });

  // Names WORK_SLUG refuses are in flight, even with a STATUS.md that says stopped; so is a work with no proposals/ folder.
  for (const [name, line] of [
    ["work/Feature-X", unstoppable("work/Feature-X")],
    ["work/a/b", unstoppable("work/a/b")],
    ["work/nofolder", inFlight("nofolder")],
  ] as const) {
    const w = workspace030(t);
    unlanded(w, name);
    if (name !== "work/nofolder") {
      status(w, name.slice("work/".length), "# stopped\n\nstopped: by the owner, 2026-12-01\n");
      w.git("add", "-A");
      w.git("commit", "-q", "-m", "status");
    }
    await refused(w, 65, `factory-upgrade: work-in-flight: ${IN_FLIGHT_OF(line)}\n`);
  }

  // Each work in flight is named, in the order git lists them, under the main branch's own name; a stopped one isn't.
  const many = workspace030(t, { lines: ["main-branch: trunk"] });
  many.repoGit("branch", "trunk", "main");
  for (const name of ["work/beta", "work/alpha", "work/gamma"]) unlanded(many, name);
  status(many, "gamma", "# gamma\n\nstopped: by the owner, 2026-12-01\n");
  many.git("add", "-A");
  many.git("commit", "-q", "-m", "status");
  const lines = [inFlight("alpha", "trunk"), inFlight("beta", "trunk")];
  assert.deepEqual(migration.blockedByWork?.(many.ctx()), lines);
  await refused(many, 65, `factory-upgrade: work-in-flight: ${IN_FLIGHT_OF(...lines)}\n`);

  // A STATUS.md whose only "stopped" is in prose.
  const prose = workspace030(t);
  unlanded(prose, "work/unitconv");
  status(prose, "unitconv", "# unitconv\n\nnot stopped yet\nplan-v2: stopped\n");
  prose.git("add", "-A");
  prose.git("commit", "-q", "-m", "status");
  await refused(prose, 65, `factory-upgrade: work-in-flight: ${IN_FLIGHT}\n`);
});

test("blockedByWork fails closed: a STATUS.md that is a link or a folder, a git that fails, a main-branch that names no branch", async (t) => {
  // A link to a file with a stopped: line, and a folder: neither reads as a STATUS.md.
  const link = workspace030(t);
  unlanded(link, "work/unitconv");
  mkdirSync(join(link.ws, "proposals/unitconv"), { recursive: true });
  writeFileSync(join(link.ws, "elsewhere.md"), "stopped: by the owner, 2026-12-01\n");
  symlinkSync(join(link.ws, "elsewhere.md"), join(link.ws, "proposals/unitconv/STATUS.md"));
  link.git("add", "-A");
  link.git("commit", "-q", "-m", "a link");
  const notRegular = `factory-upgrade: work-in-flight: migration ${ID}: proposals/unitconv/STATUS.md is not a regular file\n`;
  await refused(link, 65, notRegular);
  const folder = workspace030(t);
  unlanded(folder, "work/unitconv");
  mkdirSync(join(folder.ws, "proposals/unitconv/STATUS.md"), { recursive: true });
  writeFileSync(join(folder.ws, "proposals/unitconv/STATUS.md/x"), "x\n");
  folder.git("add", "-A");
  folder.git("commit", "-q", "-m", "a folder");
  await refused(folder, 65, notRegular);

  // A git that fails for-each-ref.
  const failing = workspace030(t);
  const real = runOk("/bin/sh", ["-c", "command -v git"], { env: failing.env }).stdout.trim();
  const bin = join(failing.home, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\ncase "$*" in *for-each-ref*) echo "fatal: synthetic failure" >&2; exit 128;; esac\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  );
  const env = { ...failing.env, PATH: `${bin}:${failing.env.PATH ?? "/usr/bin:/bin"}` };
  await refused(failing, 70, /^factory-upgrade: git-failed: migration 0002-merge-tool: git can't list the work branches: fatal: synthetic failure\n$/, env);

  // A main-branch that names no branch, with a work branch to count: its rev-list fails.
  const nomain = workspace030(t, { lines: ["main-branch: nosuch"] });
  unlanded(nomain, "work/unitconv");
  await refused(nomain, 70, /^factory-upgrade: git-failed: migration 0002-merge-tool: git can't count the commits of refs\/heads\/work\/unitconv that nosuch lacks/);
  // With no work branch nothing is counted: a main branch still unborn doesn't block the upgrade.
  const unborn = workspace030(t, { lines: ["main-branch: nosuch"] });
  assert.deepEqual(migration.blockedByWork?.(unborn.ctx()), []);
});

test("blockedByWork fails closed on an empty main-branch and on a count that isn't a number, and its count ends its options before the ref (code M11)", async (t) => {
  // An empty main-branch ("main-branch: " reads as empty) is bad-config, never a count against refs/heads/.
  const empty = workspace030(t, { lines: ["main-branch: "] });
  unlanded(empty, "work/unitconv");
  await refused(empty, 65, `factory-upgrade: bad-config: migration ${ID}: main-branch is not set: 0002 can't tell which work has landed\n`);

  // A count git exits 0 on but prints no number for: git-failed, never read as 0, a landed work.
  const odd = workspace030(t);
  unlanded(odd, "work/unitconv");
  const real = runOk("/bin/sh", ["-c", "command -v git"], { env: odd.env }).stdout.trim();
  const bin = join(odd.home, "bin");
  mkdirSync(bin);
  const log = join(bin, "calls.log");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncase "$*" in *"rev-list --count"*) exit 0;; esac\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  );
  const env = { ...odd.env, PATH: `${bin}:${odd.env.PATH ?? "/usr/bin:/bin"}` };
  await refused(odd, 70, /^factory-upgrade: git-failed: migration 0002-merge-tool: git can't count the commits of refs\/heads\/work\/unitconv that main lacks/, env);
  const counts = readFileSync(log, "utf8").split("\n").filter((l) => l.includes("rev-list --count"));
  assert.ok(counts.length > 0);
  for (const c of counts) assert.ok(c.endsWith(" rev-list --count --end-of-options refs/heads/work/unitconv ^refs/heads/main"), c);
});

test("0002 refuses a main-branch that names a run's, a spike's or a work branch (bad-config), naming main-branch, with nothing written", async (t) => {
  // Under main-branch work/unitconv, rev-list work/unitconv ^work/unitconv counts 0: the work would read as landed.
  for (const name of ["work/unitconv", "factory/r0057", "Work/x", "spike/s1"]) {
    const w = workspace030(t, { lines: [`main-branch: ${name}`] });
    unlanded(w, "work/unitconv");
    const why = `factory-upgrade: bad-config: migration ${ID}: main-branch names a factory branch, not the main branch: ${name}\n`;
    await refused(w, 65, why);
  }
});

test("blockedByWork lets the upgrade through for a landed work and a stopped one", async (t) => {
  const w = workspace030(t);
  unlanded(w, "work/landed");
  w.repoGit("merge", "-q", "--ff-only", "work/landed");
  unlanded(w, "work/halted");
  status(w, "halted", "# halted\n\nstopped: by the owner, 2026-12-01\n");
  w.git("add", "-A");
  w.git("commit", "-q", "-m", "stopped");
  assert.deepEqual(migration.blockedByWork?.(w.ctx()), []);
  const r = await w.upgrade([]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, APPLIED);
});
