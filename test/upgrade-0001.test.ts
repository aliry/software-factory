import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { recordedProject, recordedRepo, recordRepo } from "../src/config/repo-record.ts";
import { loadConfig } from "../src/config/resolve.ts";
import { coordinatorDeny, coordinatorRules, repoHooks } from "../src/init/permissions.ts";
import { render } from "../src/init/plan.ts";
import { layout } from "../src/lib/paths.ts";
import { runOk } from "../src/lib/proc.ts";
import { pluginVersion } from "../src/lib/version.ts";
import { factoryRun } from "../src/run/main.ts";
import { main as upgradeMain } from "../src/upgrade/cli.ts";
import migration, { METRICS_HEADER, METRICS_HEADER_0_1 } from "../src/upgrade/migrations/0001-coordinator-settings.ts";
import merge0002 from "../src/upgrade/migrations/0002-merge-tool.ts";
import quality0003, { METRICS_HEADER_050, RESERVE_NOTE } from "../src/upgrade/migrations/0003-quality-and-memory.ts";
import { upgradeState } from "../src/upgrade/state.ts";
import { runBin } from "./helpers/cli.ts";
import { factory, registerWorkspace, sink, until } from "./helpers/factory.ts";
import type { Ran } from "./helpers/factory.ts";
import { gitEnv, listing, tempHome, tempRepo } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(root, "test/fixtures/templates-0.1.0/workspace");
const ID = "0001-coordinator-settings";
const SUMMARY = "the coordinator's permissions, git-ignored caches, the renamed levels and the template copies";
const NOTES = [
  "note: the owner's edits in the main checkout no longer fail a run",
  "note: small work after the first merge takes the light lane, and the maintaining stage proposes it",
  "note: fix-rounds.cap at size: small falls from 5 to 3, which checks less",
  "note: the default models change, for every project: builders and the stand-in builder run on Sonnet (was Opus), " +
    "the final reviewer on Opus at xhigh (was Fable at high), the design checker on Fable (was Opus) and the " +
    "task reviewer at xhigh (was high); a roles line in your profile or factory.md keeps the model and effort you want",
  "note: the verifier and the scenario writer run at medium effort (was high and xhigh), which checks less",
  "note: the base words are reported at the start and at each merge only",
  "note: at autonomous, a major decision, turning down a reviewer's Blocker or Major among them, now goes to a " +
    "board of three or five seats, three to ten runs, which spends more usage",
];
/** 0002's lines in a dry run that plans it with no refusal and no owner note: 0.1.0's settings lack factory-merge's rule. */
const PLAN_0002 = [
  `migration ${merge0002.id}: ${merge0002.summary}`,
  "  merge .claude/settings.json",
  ...merge0002.notes.map((n) => `note: ${n}`),
];
/**
 * 0003's lines in a dry run that plans it on a 0.1.0 workspace under `home`: 0.1.0's settings lack
 * 0.5.0's rules, the owner's folders are yet to be made, the template's `preferences.md` is moved
 * (R173), `.gitignore` lacks 0.5.0's lines, and `extra` are its other changes, after the move.
 */
function plan0003(home: string, extra: string[] = []): string[] {
  const config = realpathSync(layout({ HOME: home }).configRoot);
  return [
    `migration ${quality0003.id}: ${quality0003.summary}`,
    "  merge .claude/settings.json",
    "  write memory/",
    ...["memory", "waivers", "waivers/sample-app", "gate"].map((f) => `  write ${config}/${f}/`),
    "  move preferences.md -> memory/imported-preferences.md",
    ...extra,
    "  add-lines .gitignore",
    ...quality0003.notes.map((n) => `note: ${n}`),
    `note: ${RESERVE_NOTE}`,
  ];
}
const REPO_NOTES = [
  "repo note: the repo's CLAUDE.md is missing, or still setup's placeholder: the next plan's first task writes it",
  "repo note: no toolchain probe is on record: the next intake runs one",
];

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

interface Ws {
  home: string;
  repo: string;
  ws: string;
  env: NodeJS.ProcessEnv;
  git: (...args: string[]) => string;
  upgrade: (args: string[]) => Promise<Ran>;
}

/**
 * A workspace as 0.1.0's setup made it: 0.1.0's templates rendered for `sample-app`, a temp repo
 * and the date 2026-11-24, committed, and listed as a workspace factory-init made, with a `runs/`
 * folder. `edit` changes its files before the commit.
 */
function workspace010(t: TestContext, edit: (ws: string) => void = () => {}): Ws {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const ws = join(home, "factories/sample-app");
  const values = { project: "sample-app", repo, workspace: ws, date: "2026-11-24" };
  for (const rel of files(FIXTURE)) {
    mkdirSync(dirname(join(ws, rel)), { recursive: true });
    writeFileSync(join(ws, rel), render(readFileSync(join(FIXTURE, rel), "utf8"), values));
  }
  // As in a workspace that has had runs: the upgrade's lock is made in it.
  mkdirSync(join(ws, "runs"));
  edit(ws);
  const env = gitEnv(home);
  const git = (...args: string[]): string => runOk("git", ["-C", ws, ...args], { env }).stdout.trim();
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "setup: factory created");
  registerWorkspace(ws, home);
  const upgrade = async (args: string[]): Promise<Ran> => {
    const out = sink();
    const err = sink();
    const code = await upgradeMain([...args, "--workspace", ws], env, { stdout: out.stream, stderr: err.stream });
    return { code, stdout: out.text(), stderr: err.text() };
  };
  return { home, repo, ws, env, git, upgrade };
}

/** The coordinator's paths for `w`, as factory-init gives them. */
function paths(w: Ws) {
  const integration = join(layout({ HOME: w.home }).worktreesRoot, "sample-app", "integration");
  const config = realpathSync(layout({ HOME: w.home }).configRoot);
  return { workspace: w.ws, repo: w.repo, integration, hooks: repoHooks(w.repo, w.env), config };
}

const settingsOf = (w: Ws): { permissions: Record<string, unknown> } & Record<string, unknown> =>
  JSON.parse(readFileSync(join(w.ws, ".claude/settings.json"), "utf8")) as {
    permissions: Record<string, unknown>;
  } & Record<string, unknown>;

/** 0001's whole block in the dry run of a 0.1.0 workspace as `workspace010` makes it. */
function plan0001(w: Ws): string[] {
  return [
    `migration ${ID}: ${SUMMARY}`,
    "  write factory-version",
    "  merge .claude/settings.json",
    "  add-lines .gitignore",
    "  write metrics.md",
    ...NOTES,
    `note: the workspace will record ${w.repo}, the repo factory.md names, as its product repo (factory.repo in its ` +
      ".git/config): the tools then run git only there; check it is this factory's repo",
    ...REPO_NOTES,
  ];
}

test("0001 applied twice changes nothing the second time, and its dry run changes nothing", async (t) => {
  const w = workspace010(t);
  const before = listing(w.ws);
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.stderr, "");
  assert.equal(dry.code, 0);
  assert.equal(
    dry.stdout,
    [
      ...plan0001(w),
      ...PLAN_0002,
      ...plan0003(w.home),
      "",
    ].join("\n"),
  );
  assert.deepEqual(listing(w.ws), before, "the dry run changed nothing");

  const r = await w.upgrade([]);
  assert.equal(r.stderr, "");
  assert.equal(r.code, 0);
  // 0001 already wrote 0.4.0's rules, so 0002 changes nothing and says nothing.
  assert.equal(
    r.stdout,
    `migration ${ID}: applied\nfactory.repo: ${w.repo}\nmigration ${merge0002.id}: applied\nmigration ${quality0003.id}: applied\n`,
    "the recorded repo is printed",
  );
  const v = pluginVersion(root);
  assert.equal(
    readFileSync(join(w.ws, "factory-version"), "utf8"),
    `made-by: unknown\nupgraded-by: ${v}\nmigration: ${ID}\nmigration: ${merge0002.id}\nmigration: ${quality0003.id}\n`,
  );
  assert.deepEqual(upgradeState(w.ws, root), { kind: "same" });
  assert.equal(recordedRepo(w.ws, w.env), w.repo, "factory.repo records the repo");
  // An unchanged copy becomes the current template, byte for byte.
  for (const rel of [".gitignore", "metrics.md"]) {
    assert.equal(readFileSync(join(w.ws, rel), "utf8"), readFileSync(join(root, "templates/workspace", rel), "utf8"), rel);
  }
  assert.equal(settingsOf(w).permissions.defaultMode, "acceptEdits", "set, since it was absent");
  // The template's preferences.md, with no entry, is moved and nothing is imported (R173).
  assert.equal(existsSync(join(w.ws, "preferences.md")), false);
  assert.ok(existsSync(join(w.ws, "memory/imported-preferences.md")));
  assert.equal(existsSync(join(w.ws, "memory/memory.md")), false, "no store written");
  assert.equal(w.git("status", "--porcelain"), "", "everything is committed");
  assert.deepEqual(w.git("log", "--format=%s").split("\n"), [`upgrade: unrecorded → ${v}`, "setup: factory created"]);
  const l1 = listing(w.ws);

  // apply again, by itself, then the tool: nothing changes.
  const l = layout({ HOME: w.home });
  const c = loadConfig(w.ws, l);
  migration.apply({ workspace: c.workspace, pluginRoot: root, c, l, env: w.env });
  assert.deepEqual(listing(w.ws), l1, "a second apply changed something");
  assert.deepEqual(migration.check({ workspace: c.workspace, pluginRoot: root, c, l, env: w.env }), []);
  assert.deepEqual(await w.upgrade([]), { code: 0, stdout: "nothing to do\n", stderr: "" });
  assert.deepEqual(listing(w.ws), l1);
});

test("on a 0.1.0 workspace, 0002 is refused work-in-flight for a work branch with a commit main lacks, and nothing is written or recorded (R144)", async (t) => {
  const w = workspace010(t);
  const repoGit = (...args: string[]): string => runOk("git", ["-C", w.repo, ...args], { env: w.env }).stdout.trim();
  repoGit("switch", "-q", "-c", "work/unitconv");
  repoGit("commit", "-q", "--allow-empty", "-m", "unitconv: a step");
  repoGit("switch", "-q", "main");
  const settings = join(w.ws, ".claude/settings.json");
  const before = { listing: listing(w.ws), log: w.git("log", "--format=%s"), settings: readFileSync(settings, "utf8") };
  const why =
    "migration 0002-merge-tool: can't run while a piece of work is in flight: `work/unitconv` has commits `main` lacks and no " +
    "`stopped:` line in `proposals/unitconv/STATUS.md`: land it under 0.3.0 (install 0.3.0 again; no upgrade commit was made), " +
    "or mark it stopped, then upgrade";
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 65);
  assert.equal(
    dry.stdout,
    [
      ...plan0001(w),
      `migration ${merge0002.id}: ${merge0002.summary}`,
      `refused: work-in-flight: ${why.slice(`migration ${merge0002.id}: `.length)}`,
      `migration ${quality0003.id}: ${quality0003.summary}`,
      `refused: work-in-flight: ${why.slice(`migration ${merge0002.id}: `.length).replace("land it under 0.3.0 (install 0.3.0 again;", "land it under the release this workspace was last upgraded by (install it again;")}`,
      "",
    ].join("\n"),
  );
  assert.equal(dry.stderr, `factory-upgrade: work-in-flight: ${why}\n`);
  const r = await w.upgrade([]);
  assert.equal(r.code, 65);
  assert.equal(r.stderr, `factory-upgrade: work-in-flight: ${why}\n`);
  assert.equal(existsSync(join(w.ws, "factory-version")), false, "no factory-version was written");
  assert.equal(recordedRepo(w.ws, w.env), undefined, "nothing was recorded");
  const after = { listing: listing(w.ws), log: w.git("log", "--format=%s"), settings: readFileSync(settings, "utf8") };
  assert.deepEqual(after, before, "settings.json unchanged, and no commit made");
});

test("on a 0.1.0 workspace, 0002 finds factory.md's repo under 0001's checks before any git runs: a repo in the workers' Claude folder is refused, and no git names it (R144)", async (t) => {
  const w = workspace010(t);
  const plant = join(w.home, ".config/software-factory/claude/plant");
  mkdirSync(plant, { recursive: true });
  // A git repo, so that only the placement check keeps git out of it.
  runOk("git", ["init", "-q", plant], { env: w.env });
  const md = join(w.ws, "factory.md");
  writeFileSync(md, readFileSync(md, "utf8").replace(/^repo: .*$/m, `repo: ${plant}`));
  w.git("commit", "-q", "-am", "the planted repo");
  // A stand-in git first on PATH: it logs its arguments, then runs the real one.
  const real = runOk("/bin/sh", ["-c", "command -v git"], { env: w.env }).stdout.trim();
  const bin = join(w.home, "bin");
  const log = join(w.home, "git.log");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const env = { ...w.env, PATH: `${bin}:${w.env.PATH ?? "/usr/bin:/bin"}` };
  const out = sink();
  const err = sink();
  const code = await upgradeMain(["--dry-run", "--workspace", w.ws], env, { stdout: out.stream, stderr: err.stream });
  assert.equal(code, 65, err.text());
  const lines = out.text().split("\n");
  assert.equal(lines[0], `migration ${ID}: ${SUMMARY}`);
  assert.match(lines[1] ?? "", /^refused: repo-placement: factory\.md's repo, .*, is in the workers' Claude folder: /);
  assert.equal(lines[2], `migration ${merge0002.id}: ${merge0002.summary}`);
  assert.equal(lines[3], lines[1], "0002 refuses in 0001's words");
  assert.match(err.text(), /^factory-upgrade: repo-placement: migration 0001-coordinator-settings: /);
  const calls = readFileSync(log, "utf8");
  assert.notEqual(calls, "", "the stand-in git ran");
  assert.equal(calls.includes(plant), false, `a git call named the planted repo:\n${calls}`);
});

test("the upgrade takes what it now ignores out of the index: a lease, the guard's cache and a deploy log committed by 0.1.0's tools stay on disk, untracked", async (t) => {
  const w = workspace010(t, (ws) => {
    // What a 0.2.0 session and a run leave in a 0.1.0 workspace, which the commit before the upgrade stages.
    writeFileSync(join(ws, "coordinator.lease"), "pid 1\n");
    mkdirSync(join(ws, ".cache/guard"), { recursive: true });
    writeFileSync(join(ws, ".cache/guard/x.json"), "[]\n");
    writeFileSync(join(ws, "runs/deploy-20261127-1200.log"), "output\n");
  });
  assert.match(w.git("ls-files"), /coordinator\.lease/, "the fixture tracks the lease, as the workspace before the upgrade does");
  const r = await w.upgrade([]);
  assert.equal(r.code, 0, r.stderr);
  const tracked = w.git("ls-files").split("\n");
  for (const path of ["coordinator.lease", ".cache/guard/x.json", "runs/deploy-20261127-1200.log"]) {
    assert.equal(tracked.includes(path), false, `${path} is still tracked`);
    assert.ok(readFileSync(join(w.ws, path), "utf8") !== "", `${path} is gone from disk`);
  }
  assert.equal(w.git("status", "--porcelain"), "", "the workspace is clean: the lease is ignored now");
  // A second apply finds nothing to untrack.
  const l = layout({ HOME: w.home });
  const c = loadConfig(w.ws, l);
  migration.apply({ workspace: c.workspace, pluginRoot: root, c, l, env: w.env });
  assert.equal(w.git("status", "--porcelain"), "");
});

test("it merges the allow rules, keeping the owner's entries, and sets defaultMode only when absent", async (t) => {
  const owner = { allow: ["Bash(npm test:*)", "Bash(factory-run:*)"], deny: ["Read(//secret/**)"], defaultMode: "plan" };
  const w = workspace010(t, (ws) => {
    const file = join(ws, ".claude/settings.json");
    const s = JSON.parse(readFileSync(file, "utf8")) as { permissions: { allow: string[] } } & Record<string, unknown>;
    const allow = [...s.permissions.allow, ...owner.allow];
    const permissions = { ...s.permissions, allow, deny: owner.deny, defaultMode: owner.defaultMode };
    writeFileSync(file, `${JSON.stringify({ ...s, model: "opus", permissions }, null, 2)}\n`);
  });
  const template = JSON.parse(readFileSync(join(FIXTURE, ".claude/settings.json"), "utf8")) as {
    permissions: { allow: string[] };
  } & Record<string, unknown>;
  const r = await w.upgrade([]);
  assert.equal(r.code, 0, r.stderr);
  const s = settingsOf(w);
  const p = paths(w);
  const had = [...template.permissions.allow, ...owner.allow];
  // Every entry that was there stays, in its place; each missing rule is added once, after them.
  const added = coordinatorRules(p).filter((rule) => !had.includes(rule));
  assert.deepEqual(s.permissions.allow, [...had, ...added]);
  assert.deepEqual(s.permissions.deny, [...owner.deny, ...coordinatorDeny(p)]);
  assert.deepEqual(s.permissions.additionalDirectories, [p.integration]);
  assert.equal(s.permissions.defaultMode, "plan", "the owner's mode stays");
  assert.equal(s.model, "opus");
  assert.deepEqual(s.enabledPlugins, template.enabledPlugins);
});

test("0001 names the integration worktree's git folder in its rules, and refuses a repo where another worktree holds that name (ruling S18)", async (t) => {
  const w = workspace010(t);
  const r = await w.upgrade([]);
  assert.equal(r.code, 0, r.stderr);
  const p = paths(w);
  const gitDir = `--git-dir=${join(w.repo, ".git/worktrees/integration")} --work-tree=${p.integration}`;
  const allow = settingsOf(w).permissions.allow as string[];
  const integration = allow.filter((a) => a.includes(p.integration) && a.startsWith("Bash(git "));
  // add, commit, rev-parse, merge-base and the exact switch: merge left GIT_INTEGRATION (call 23).
  assert.equal(integration.length, 5, integration.join("\n"));
  for (const rule of integration) assert.ok(rule.includes(gitDir), rule);

  const taken = workspace010(t);
  runOk("git", ["-C", taken.repo, "worktree", "add", "-q", "--detach", join(taken.home, "elsewhere/integration")], {
    env: taken.env,
  });
  const dry = await taken.upgrade(["--dry-run"]);
  assert.equal(dry.code, 65);
  assert.match(dry.stderr, /integration-taken/);
  assert.equal((await taken.upgrade([])).code, 65);
  assert.equal(recordedRepo(taken.ws, taken.env), undefined, "nothing was recorded");
});

/** What a steered coordinator does to make `factory-upgrade` run 0001 again: forget it was applied. */
function forgetApplied(w: Ws): void {
  const file = join(w.ws, "factory-version");
  writeFileSync(file, readFileSync(file, "utf8").replace(/^migration: .*\n/m, ""));
}

test("a replay of 0001 takes the repo and the project from what the workspace recorded, and refuses a factory.md that names another (ruling S19)", async (t) => {
  const w = workspace010(t);
  assert.equal((await w.upgrade([])).code, 0);
  const settingsBefore = readFileSync(join(w.ws, ".claude/settings.json"), "utf8");
  const factoryMd = readFileSync(join(w.ws, "factory.md"), "utf8");
  const refused = async (edit: (text: string) => string, code: RegExp): Promise<void> => {
    writeFileSync(join(w.ws, "factory.md"), edit(factoryMd));
    forgetApplied(w);
    for (const args of [["--dry-run"], []]) {
      const r = await w.upgrade(args);
      assert.equal(r.code, 65, `${args.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, code);
    }
    assert.equal(readFileSync(join(w.ws, ".claude/settings.json"), "utf8"), settingsBefore, "no rule was written");
  };
  // Another project's name (a valid one), and a path as a name: neither builds a folder of rules.
  await refused((text) => text.replace("project: sample-app", "project: other-project"), /project-mismatch/);
  await refused((text) => text.replace("project: sample-app", "project: ../factories/prod/x"), /bad-config|project-mismatch/);
  // Another repo: the recorded one is the repo, never what factory.md says by then.
  const other = tempRepo(t, w.home);
  await refused((text) => text.replace(`repo: ${w.repo}`, `repo: ${other}`), /repo-mismatch/);
  assert.equal(recordedRepo(w.ws, w.env), w.repo);
  assert.equal(recordedProject(w.ws, w.env), "sample-app", "the record is the project's own");
});

test("0001 trusts factory.md's project only when the workspace records neither key: a recorded repo with no project is project-unrecorded (ruling S19)", async (t) => {
  const w = workspace010(t);
  // factory.repo was recorded (by an earlier build or the owner); factory.md's project was edited since.
  recordRepo(w.ws, w.repo, w.env);
  const md = join(w.ws, "factory.md");
  writeFileSync(md, readFileSync(md, "utf8").replace("project: sample-app", "project: other-project"));
  w.git("commit", "-q", "-am", "the coordinator renamed the project");
  const before = readFileSync(join(w.ws, ".claude/settings.json"), "utf8");
  for (const args of [["--dry-run"], []]) {
    const r = await w.upgrade(args);
    assert.equal(r.code, 65, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, /project-unrecorded/);
    assert.match(r.stderr, /git -C \S+ config factory\.project other-project/);
  }
  assert.equal(readFileSync(join(w.ws, ".claude/settings.json"), "utf8"), before, "no rule was written");
  assert.equal(recordedProject(w.ws, w.env), undefined, "nothing was recorded");
  // The owner records the name; the upgrade then runs.
  runOk("git", ["-C", w.ws, "config", "factory.project", "other-project"], { env: w.env });
  assert.equal((await w.upgrade([])).code, 0);
  assert.equal(recordedProject(w.ws, w.env), "other-project");
});

test("0001 refuses a project that isn't a project's name before it builds any path, on a workspace that recorded none", async (t) => {
  const w = workspace010(t, (ws) => {
    const file = join(ws, "factory.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("project: sample-app", "project: ../x"));
  });
  const r = await w.upgrade(["--dry-run"]);
  assert.equal(r.code, 65, r.stderr);
  assert.match(r.stderr, /bad-config/);
});

test("metrics.md: an unchanged copy becomes the new template; a used one keeps its rows, with — under worker time and 0.5.0's two new columns", async (t) => {
  const old = readFileSync(join(FIXTURE, "metrics.md"), "utf8");
  const separator = `|${"---|".repeat(9)}`;
  const rows = [
    "| M1 | 7/8 (88%) | ARCH 0B 1M 3m; SEC 0H 2L; VER 1 | 1.4/3 | 0 | 0 | builder 9, task-reviewer 12 | 1 | 2026-11-24 |",
    "| M2 | 8/8 (100%) | ARCH 0B 0M 1m | 1.0/1 | 0 | 0 | builder 4, task-reviewer 4 | 0 | 2026-11-24 |",
  ];
  const used = `${old}\n${METRICS_HEADER_0_1}\n${separator}\n${rows.join("\n")}\n`;
  const w = workspace010(t, (ws) => writeFileSync(join(ws, "metrics.md"), used));
  const dry = await w.upgrade(["--dry-run"]);
  assert.match(dry.stdout, /^ {2}write metrics\.md$/m);
  assert.equal((await w.upgrade([])).code, 0);
  // 0001 puts worker time in, then 0003 lessons applied and stalled / budget / steered / continued.
  const expected = [
    METRICS_HEADER_050,
    `|${"---|".repeat(12)}`,
    "| M1 | 7/8 (88%) | ARCH 0B 1M 3m; SEC 0H 2L; VER 1 | 1.4/3 | 0 | 0 | builder 9, task-reviewer 12 | 1 | — | — | — | 2026-11-24 |",
    "| M2 | 8/8 (100%) | ARCH 0B 0M 1m | 1.0/1 | 0 | 0 | builder 4, task-reviewer 4 | 0 | — | — | — | 2026-11-24 |",
  ];
  assert.equal(readFileSync(join(w.ws, "metrics.md"), "utf8"), `${old}\n${expected.join("\n")}\n`, "the prose stays");

  // A copy changed by hand, with no 0.1.0 header, is left as it is, with a note.
  const hand = "# Metrics\n\n| milestone | done |\n|---|---|\n| M1 | yes |\n";
  const h = workspace010(t, (ws) => writeFileSync(join(ws, "metrics.md"), hand));
  const hdry = await h.upgrade(["--dry-run"]);
  assert.doesNotMatch(hdry.stdout, /write metrics\.md/);
  assert.match(hdry.stdout, /^note: metrics\.md was changed by hand: its header is left as it is$/m);
  assert.equal((await h.upgrade([])).code, 0);
  assert.equal(readFileSync(join(h.ws, "metrics.md"), "utf8"), hand);
});

test("it renames balanced in factory.md, with a factory-changes.md entry, and only notes the profile's guided", async (t) => {
  const profile = "# Profile\n\n```factory\nautonomy: guided\nstages.hardening.autonomy: balanced\n```\n";
  const w = workspace010(t, (ws) => {
    const md = join(ws, "factory.md");
    const lines = ["autonomy:  balanced", "stages.hardening.autonomy: guided", "sandbox.writable: ~/scratch"];
    writeFileSync(md, readFileSync(md, "utf8").replace("shape: unset\n", `shape: unset\n${lines.join("\n")}\n`));
  });
  const profileFile = layout({ HOME: w.home }).profileFile;
  mkdirSync(dirname(profileFile), { recursive: true });
  writeFileSync(profileFile, profile);
  const changesBefore = readFileSync(join(w.ws, "factory-changes.md"), "utf8");

  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 0, dry.stderr);
  const out = dry.stdout.split("\n");
  assert.deepEqual(out.slice(1, 7), [
    "  write factory-version",
    "  merge .claude/settings.json",
    "  add-lines .gitignore",
    "  write metrics.md",
    "  write factory.md",
    "  add-lines factory-changes.md",
  ]);
  for (const note of [
    "note: the profile still says autonomy: guided, which works until 1.0; its new name is all-decisions",
    "note: the profile still says stages.hardening.autonomy: balanced, which works until 1.0; its new name is major-decisions",
    "note: factory.md sets sandbox.writable: ~/scratch, which is no longer honoured there: sandbox.writable belongs " +
      "in the owner's profile now (~/.config/software-factory/profile.md); move it there by hand",
  ]) {
    assert.ok(out.includes(note), `${note}\n${dry.stdout}`);
  }

  assert.equal((await w.upgrade([])).code, 0);
  const md = readFileSync(join(w.ws, "factory.md"), "utf8");
  assert.match(md, /^autonomy: {2}major-decisions$/m, "only the value changes");
  assert.match(md, /^stages\.hardening\.autonomy: all-decisions$/m);
  assert.match(md, /^sandbox\.writable: ~\/scratch$/m, "left for the owner to move");
  const changes = readFileSync(join(w.ws, "factory-changes.md"), "utf8");
  assert.ok(changes.startsWith(changesBefore));
  const entry = changes.slice(changesBefore.length).split("\n");
  const heading = /^## \d{4}-\d{2}-\d{2} — autonomy level renamed by the 0\.2\.0 upgrade$/;
  assert.equal(entry[0], "");
  assert.match(entry[1] ?? "", heading);
  assert.deepEqual(entry.slice(2, 5), [
    "- what: autonomy: balanced is now major-decisions",
    "- why: the levels are named by how they route a decision (0.2.0)",
    "",
  ]);
  assert.match(entry[5] ?? "", heading);
  assert.deepEqual(entry.slice(6), [
    "- what: stages.hardening.autonomy: guided is now all-decisions",
    "- why: the levels are named by how they route a decision (0.2.0)",
    "",
  ]);
  assert.equal(readFileSync(profileFile, "utf8"), profile, "the profile is the owner's, and isn't edited");
});

test("a settings.json that isn't JSON: the dry run prints refused: settings-unreadable, and the upgrade exits 65, changing nothing", async (t) => {
  const w = workspace010(t, (ws) => writeFileSync(join(ws, ".claude/settings.json"), "{ not json\n"));
  const before = { listing: listing(w.ws), status: w.git("status", "--porcelain") };
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 65);
  const why = "the workspace's .claude/settings.json isn't JSON; mend it by hand, then run again";
  // 0002 refuses in 0001's words; the stderr is 0001's, the first refusal in id order.
  assert.equal(
    dry.stdout,
    `migration ${ID}: ${SUMMARY}\nrefused: settings-unreadable: ${why}\n` +
      `migration ${merge0002.id}: ${merge0002.summary}\nrefused: settings-unreadable: ${why}\n` +
      `migration ${quality0003.id}: ${quality0003.summary}\nrefused: settings-unreadable: ${why}\n`,
  );
  assert.equal(dry.stderr, `factory-upgrade: settings-unreadable: migration ${ID}: ${why}\n`);
  const r = await w.upgrade([]);
  assert.equal(r.code, 65);
  assert.match(r.stderr, /^factory-upgrade: settings-unreadable: /);
  assert.deepEqual({ listing: listing(w.ws), status: w.git("status", "--porcelain") }, before);
});

test("a repo factory.md names inside the workspace is refused, and never recorded (repo-placement)", async (t) => {
  // factory.md names a folder inside the workspace, where the coordinator could plant a repo.
  const w = workspace010(t, (ws) => {
    const md = join(ws, "factory.md");
    mkdirSync(join(ws, "notes"));
    writeFileSync(md, readFileSync(md, "utf8").replace(/^repo: .*$/m, `repo: ${join(ws, "notes")}`));
  });
  const before = listing(w.ws);
  const dry = await w.upgrade(["--dry-run"]);
  assert.equal(dry.code, 65);
  assert.match(dry.stdout, /^refused: repo-placement: factory\.md's repo, .*, is in the workspace: /m);
  const r = await w.upgrade([]);
  assert.equal(r.code, 65);
  assert.match(r.stderr, /^factory-upgrade: repo-placement: /);
  assert.equal(recordedRepo(w.ws, w.env), undefined);
  assert.deepEqual(listing(w.ws), before);
});

test("factory.md's repo is checked before it is recorded: relative, too wide, not a git work tree, or in the workers' Claude folder (ruling S16)", async (t) => {
  const cases: [string, (w: { home: string; repo: string }) => string, RegExp][] = [
    ["bad-config", () => "repos/app", /isn't an absolute path/],
    ["repo-too-wide", (w) => w.home, /the home folder or a folder above it/],
    ["repo-too-wide", (w) => join(w.home, "repos"), /holds the code root/],
    ["repo-not-git", (w) => join(w.home, "missing"), /isn't a git work tree/],
    ["repo-not-git", (w) => join(w.repo, "src"), /isn't a git work tree/],
    ["repo-placement", (w) => join(w.home, ".config/software-factory/claude/plant"), /is in the workers' Claude folder/],
  ];
  for (const [code, repoOf, why] of cases) {
    const w = workspace010(t, () => {});
    // The code root, which the profile names, holds the repos: a repo can't be it, or hold it.
    const profileFile = layout({ HOME: w.home }).profileFile;
    mkdirSync(dirname(profileFile), { recursive: true });
    writeFileSync(profileFile, "```factory\nsandbox.code-root: ~/repos\n```\n");
    mkdirSync(join(w.repo, "src"), { recursive: true });
    const named = repoOf(w);
    const md = join(w.ws, "factory.md");
    writeFileSync(md, readFileSync(md, "utf8").replace(/^repo: .*$/m, `repo: ${named}`));
    w.git("commit", "-q", "-am", "another repo");
    const before = listing(w.ws);
    const dry = await w.upgrade(["--dry-run"]);
    assert.equal(dry.code, 65, `${named}: ${dry.stdout}`);
    assert.match(dry.stdout, new RegExp(`^refused: ${code}: `, "m"), named);
    assert.match(dry.stdout, why, named);
    const r = await w.upgrade([]);
    assert.equal(r.code, 65, named);
    assert.match(r.stderr, new RegExp(`^factory-upgrade: ${code}: `), named);
    assert.equal(recordedRepo(w.ws, w.env), undefined, `${named} was recorded`);
    assert.deepEqual(listing(w.ws), before, named);
  }
});

test("a linked worktree, whose .git is a file naming its git folder, is a work tree 0001 records", async (t) => {
  const w = workspace010(t, () => {});
  const linked = join(dirname(w.repo), `${w.repo.split("/").at(-1) ?? "repo"}-linked`);
  t.after(() => rmSync(linked, { recursive: true, force: true }));
  runOk("git", ["-C", w.repo, "worktree", "add", "-q", "-b", "side", linked], { env: w.env });
  const md = join(w.ws, "factory.md");
  writeFileSync(md, readFileSync(md, "utf8").replace(/^repo: .*$/m, `repo: ${linked}`));
  w.git("commit", "-q", "-am", "the linked worktree");
  const r = await w.upgrade([]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(recordedRepo(w.ws, w.env), linked);
});

test("a workspace with no .claude/ folder gets one, with the merged settings", async (t) => {
  const w = workspace010(t, (ws) => rmSync(join(ws, ".claude"), { recursive: true }));
  const r = await w.upgrade([]);
  assert.equal(r.code, 0, r.stderr);
  const s = settingsOf(w);
  assert.deepEqual(s.permissions.allow, coordinatorRules(paths(w)));
  assert.equal(w.git("status", "--porcelain"), "");
});

test("a workspace with no factory-version is pending 0001: factory-run and factory-guard refuse upgrade-pending, and --close, --stop and --leftovers still work", async (t) => {
  const f = factory(t);
  rmSync(join(f.workspace, "factory-version"));
  const run = async (argv: string[]): Promise<Ran> => {
    const out = sink();
    const err = sink();
    const code = await factoryRun(argv, { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream });
    return { code, stdout: out.text(), stderr: err.text() };
  };
  const pending = /upgrade-pending: 3 migration\(s\) pending \(workspace last upgraded by unrecorded\)/;
  const r = await run(["builder", "--brief", f.brief, "--base", "main", "--dry-run"]);
  assert.equal(r.code, 65, r.stderr);
  assert.match(r.stderr, pending);
  const g = runBin("factory-guard", ["main"], { env: f.env, cwd: f.workspace });
  assert.equal(g.status, 65, g.stderr);
  assert.match(g.stderr, pending);

  assert.deepEqual(await run(["--leftovers"]), { code: 0, stdout: "leftovers: none\n", stderr: "" });
  // A live run's record, whose runner is a process of the test's, and a failed one.
  const victim = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  t.after(() => victim.kill("SIGKILL"));
  const live = { id: "r0001", role: "builder", pid: victim.pid, state: "running", startedAt: new Date().toISOString() };
  const failed = { ...live, id: "r0002", pid: 1, state: "failed", reason: "worker-exit" };
  for (const rec of [live, failed]) {
    mkdirSync(join(f.workspace, "runs", rec.id), { recursive: true });
    writeFileSync(join(f.workspace, "runs", rec.id, "run.json"), JSON.stringify(rec));
  }
  assert.deepEqual(await run(["--stop", "r0001"]), { code: 0, stdout: "run r0001: stop sent\n", stderr: "" });
  await until(() => victim.signalCode === "SIGTERM");
  const closed = await run(["--close", "r0002", "--abandoned"]);
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(closed.stdout, "run r0002: failed (worker-exit), handled: abandoned\n");
});
