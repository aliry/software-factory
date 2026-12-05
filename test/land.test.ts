import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { loadConfig } from "../src/config/resolve.ts";
import { USAGE, land, parseLandArgs } from "../src/land/cli.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { layout } from "../src/lib/paths.ts";
import { pinnedGit } from "../src/lib/pinned-git.ts";
import { runOk } from "../src/lib/proc.ts";
import { readRecords } from "../src/work/records.ts";
import { writeFactoryVersion } from "../src/upgrade/state.ts";
import { mergeRun, writeRun } from "./helpers/bar-records.ts";
import type { BarFixture } from "./helpers/bar-records.ts";
import { runBin } from "./helpers/cli.ts";
import { PROJECT, factory } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { gitEnv, listing, tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCENARIOS = join(root, "test/fixtures/scenarios/M1.md");

/** A test factory whose `work/samplework`, checked out in the integration worktree, is one change ahead of main. */
interface LandFactory extends Factory {
  integration: string;
  /** Writes `files` in the integration worktree and commits them on `work/samplework` as the coordinator; returns the new head. */
  commitOnWork: (files: Record<string, string>) => string;
  /** A builder run of the work changing `files`, made at its tip and merged as `factory-merge` merges; returns the merge. */
  runOnWork: (files: Record<string, string>) => string;
  /** Records the light lane's checks (`test/helpers/bar-records.ts`): each merged builder run's task review, and a security review and a suite run at the tip. */
  meetBar: () => void;
}

/**
 * The change ahead of main is a coordinator's commit, or with `run`, a merged builder run (r0001),
 * the light lane's evidence: a landing test records the runs its lane needs with `meetBar`.
 */
function landFactory(t: TestContext, o: { run?: boolean } = {}): LandFactory {
  const f = factory(t);
  const integration = join(f.worktreesRoot, PROJECT, "integration");
  f.git("worktree", "add", "-q", "-b", "work/samplework", integration, "main");
  const inI = (...args: string[]): string =>
    runOk("git", ["-C", integration, ...args], { env: gitEnv(f.home) }).stdout.trim();
  const write = (files: Record<string, string>): void => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(integration, path)), { recursive: true });
      writeFileSync(join(integration, path), content);
      inI("add", "-f", "--", path);
    }
  };
  const commitOnWork = (files: Record<string, string>): string => {
    write(files);
    inI("commit", "-q", "-m", "feat: a synthetic change");
    return inI("rev-parse", "HEAD");
  };
  const tip = (): string => inI("rev-parse", "work/samplework");
  // The bar's records helper, its git in the integration worktree, where work/samplework is checked out.
  const bar: BarFixture = {
    workspace: f.workspace,
    repo: f.repo,
    slug: "samplework",
    main: "main",
    env: gitEnv(f.home),
    g: pinnedGit(f.repo, gitEnv(f.home)),
    c: loadConfig(f.workspace, layout({ HOME: f.home })),
    git: inI,
    commit: (branch, files, message, from) => {
      inI("checkout", "-q", ...(from === undefined ? [branch] : ["-B", branch, from]));
      write(Object.fromEntries(Object.entries(files).flatMap(([k, v]) => (v === null ? [] : [[k, v]]))));
      inI("commit", "-q", "--allow-empty", "-m", message);
      const head = inI("rev-parse", "HEAD");
      inI("checkout", "-q", "work/samplework");
      return head;
    },
    status: () => undefined,
  };
  const runsDir = join(f.workspace, "runs");
  const nextId = (): string => `r${String(readRecords(runsDir).length + 1).padStart(4, "0")}`;
  const check = (role: string, base: string): void => {
    writeRun(f.workspace, { id: nextId(), role, work: "samplework", model: "fable", effort: "xhigh", base });
  };
  const runOnWork = (files: Record<string, string>): string => {
    const id = nextId();
    writeRun(f.workspace, { id, role: "builder", work: "samplework", task: "1", model: "fable", effort: "xhigh", base: tip() });
    return mergeRun(bar, id, files).merged ?? "";
  };
  const meetBar = (): void => {
    const records = readRecords(runsDir);
    const reviewed = new Set(records.filter((r) => r.role === "task-reviewer").map((r) => r.base));
    for (const r of records) {
      if (r.role === "builder" && r.head !== undefined && !reviewed.has(r.head)) check("task-reviewer", r.head);
    }
    check("security-reviewer", tip());
    check("builder", tip());
  };
  const change = { "src/greet.ts": "export const greet = (): string => 'hello';\n" };
  if (o.run === true) runOnWork(change);
  else commitOnWork(change);
  return { ...f, integration, commitOnWork, runOnWork, meetBar };
}

/** What `factory-land` prints for a work whose lane is light by its merged builder run r0001. */
const LANE = "lane: light (merged builder run r0001; no plan, no milestone)\n";

/** A folder holding a `git` that touches `marker` and fails: on the PATH first, it shows whether any git ran. */
function gitTrap(t: TestContext): { path: string; marker: string } {
  const dir = tempDir(t);
  const marker = join(dir, "git-ran");
  writeFileSync(join(dir, "git"), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
  return { path: dir, marker };
}

function landBin(f: Factory, args: string[], env: NodeJS.ProcessEnv = f.env, cwd = f.workspace) {
  return runBin("factory-land", args, { env, cwd });
}

/** The main checkout, byte for byte, its `.git` folder included: what a refusal must leave as it was. */
function checkout(f: Factory): string[] {
  return listing(f.repo);
}

test("a slug fast-forwards the main branch to work/<slug>, in the main checkout", (t) => {
  const f = landFactory(t, { run: true });
  f.meetBar();
  const old = f.git("rev-parse", "main");
  const work = f.git("rev-parse", "work/samplework");
  const r = landBin(f, ["samplework"]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `${LANE}work/samplework: landed on main, ${old.slice(0, 7)}..${work.slice(0, 7)}\n`);
  assert.equal(f.git("rev-parse", "main"), work);
  assert.equal(f.git("symbolic-ref", "HEAD"), "refs/heads/main");
  assert.equal(readFileSync(join(f.repo, "src/greet.ts"), "utf8"), "export const greet = (): string => 'hello';\n");
  assert.equal(f.git("status", "--porcelain", "--untracked-files=all"), "");
  // A fast-forward: no merge commit but factory-merge's own.
  assert.equal(f.git("rev-list", "--merges", `${old}..main`), work);
});

test("--workspace names the workspace from another folder, and main-branch names the branch landed on", (t) => {
  const f = landFactory(t, { run: true });
  f.meetBar();
  const old = f.git("rev-parse", "main");
  f.git("branch", "trunk", "main");
  f.git("switch", "-q", "trunk");
  const md = join(f.workspace, "factory.md");
  writeFileSync(md, readFileSync(md, "utf8").replace("```factory\n", "```factory\nmain-branch: trunk\n"));
  const work = f.git("rev-parse", "work/samplework");
  const r = landBin(f, ["--workspace", f.workspace, "samplework"], f.env, f.home);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `${LANE}work/samplework: landed on trunk, ${old.slice(0, 7)}..${work.slice(0, 7)}\n`);
  assert.equal(f.git("rev-parse", "trunk"), work);
  assert.equal(f.git("rev-parse", "main"), old);
});

test("parseLandArgs takes one slug and --workspace, and nothing else", () => {
  assert.deepEqual(parseLandArgs(["samplework"], "/samples/cwd"), { slug: "samplework", workspace: "/samples/cwd" });
  assert.deepEqual(parseLandArgs(["onboarding", "--workspace", "w"], "/samples/cwd"), {
    slug: "onboarding",
    workspace: "/samples/cwd/w",
  });
  const usage = (e: unknown): boolean => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64;
  for (const argv of USAGE_ERRORS) assert.throws(() => parseLandArgs(argv, "/samples/cwd"), usage, argv.join(" "));
});

/** What factory-land refuses (64) before anything else: a bad slug, a second one, any option but --workspace. */
const USAGE_ERRORS: readonly string[][] = [
  [],
  ["Bad-1"],
  ["unrecorded"],
  [""],
  ["work/a"],
  ["refs/heads/work/a"],
  ["a", "b"],
  ["a", "main"],
  ["--no-ff", "a"],
  ["a", "--no-ff"],
  ["a", "--autostash"],
  ["a", "--no-verify"],
  ["a", "--squash"],
  ["a", "--strategy=ours"],
  ["-s", "ours", "a"],
  ["-C", "/tmp", "a"],
  ["a", "-C", "/tmp"],
  ["-c", "core.hooksPath=/tmp", "a"],
  ["a", "--", "b"],
  ["--", "--no-ff"],
  ["--end-of-options", "a"],
  ["a", "--workspace"],
  ["a", "--workspace", ""],
  ["a", "--workspace=/tmp", "--work", "a"],
  ["--help"],
];

test("every argument but one slug and --workspace exits 64 with the usage, and runs no git", (t) => {
  const f = landFactory(t);
  const trap = gitTrap(t);
  const env = { ...f.env, PATH: `${trap.path}:${f.env.PATH ?? ""}` };
  const before = checkout(f);
  for (const argv of USAGE_ERRORS) {
    const r = landBin(f, argv, env);
    assert.equal(r.status, 64, argv.join(" "));
    assert.equal(r.stdout, "", argv.join(" "));
    assert.match(r.stderr, /^factory-land: .+\n/, argv.join(" "));
    assert.ok(r.stderr.endsWith(`\n${USAGE}\n`), argv.join(" "));
    assert.equal(existsSync(trap.marker), false, `git ran for: ${argv.join(" ")}`);
  }
  assert.deepEqual(checkout(f), before);
});

test("an unregistered workspace is refused before any git runs, with nothing changed", (t) => {
  const f = landFactory(t);
  writeFileSync(layout({ HOME: f.home }).workspacesFile, "", { mode: 0o600 });
  const trap = gitTrap(t);
  const before = checkout(f);
  const r = landBin(f, ["samplework"], { ...f.env, PATH: `${trap.path}:${f.env.PATH ?? ""}` });
  assert.equal(r.status, 65);
  assert.match(r.stderr, /^factory-land: workspace-unregistered: /);
  assert.equal(existsSync(trap.marker), false, "git ran");
  assert.deepEqual(checkout(f), before);
});

test("a workspace with a migration pending is refused (upgrade-pending), with nothing changed", (t) => {
  const f = landFactory(t);
  writeFactoryVersion(f.workspace, { madeBy: "0.1.0", migrations: [] });
  const before = checkout(f);
  const r = landBin(f, ["samplework"]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /^factory-land: upgrade-pending: /);
  assert.deepEqual(checkout(f), before);
});

test("a repo other than the recorded one, a bad project or a main-branch the repo lacks is refused", (t) => {
  const cases: [string, string, string][] = [
    ["repo", "repo-mismatch", "other"],
    ["project", "bad-config", "../escape"],
    ["main-branch", "bad-config", "nosuchbranch"],
  ];
  for (const [key, code, value] of cases) {
    const f = landFactory(t);
    const md = join(f.workspace, "factory.md");
    const v = value === "other" ? tempDir(t) : value;
    const text = readFileSync(md, "utf8");
    const changed = text.includes(`\n${key}: `)
      ? text.replace(new RegExp(`\\n${key}: [^\\n]*`), `\n${key}: ${v}`)
      : text.replace("```factory\n", `\`\`\`factory\n${key}: ${v}\n`);
    writeFileSync(md, changed);
    const before = checkout(f);
    const r = landBin(f, ["samplework"]);
    assert.equal(r.status, 65, `${key}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`^factory-land: ${code}: `), key);
    assert.deepEqual(checkout(f), before, key);
  }
});

/** A `running` record of run `id`, whose runner is this test process. */
function liveRecord(workspace: string, id: string): void {
  mkdirSync(join(workspace, "runs", id), { recursive: true });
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
  writeFileSync(join(workspace, "runs", id, "run.json"), `${JSON.stringify(record, null, 2)}\n`);
}

test("a run that may be live is refused (run-live) first, with nothing changed", (t) => {
  const f = landFactory(t);
  liveRecord(f.workspace, "r0001");
  // A dirty checkout too: run-live comes first.
  writeFileSync(join(f.repo, "owner-notes.txt"), "synthetic\n");
  const before = checkout(f);
  const r = landBin(f, ["samplework"]);
  assert.equal(r.status, 65);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^factory-land: run-live: run r0001's runner, pid \d+, is alive: /);
  assert.deepEqual(checkout(f), before);
});

test("a held runs/.lock is waited for, then refused (lock-busy), with nothing changed", (t) => {
  const f = landFactory(t);
  mkdirSync(join(f.workspace, "runs"));
  writeFileSync(join(f.workspace, "runs/.lock"), `${process.pid}\n`);
  const before = checkout(f);
  const busy = (e: unknown): boolean => e instanceof FactoryError && e.code === "lock-busy" && e.exitCode === 75;
  assert.throws(() => land({ slug: "samplework", workspace: f.workspace }, f.env, { lockWaitMs: 100 }), busy);
  assert.deepEqual(checkout(f), before);
});

test("a main checkout off the main branch is refused (not-on-main), with nothing changed", (t) => {
  for (const how of ["another branch", "detached"] as const) {
    const f = landFactory(t);
    if (how === "another branch") f.git("switch", "-q", "-c", "owner-topic");
    else f.git("switch", "-q", "--detach", "main");
    const before = checkout(f);
    const r = landBin(f, ["samplework"]);
    assert.equal(r.status, 65, how);
    assert.match(r.stderr, /^factory-land: not-on-main: /, how);
    assert.deepEqual(checkout(f), before, how);
  }
});

test("a main checkout with anything uncommitted is refused (checkout-dirty), with nothing changed or stashed", (t) => {
  const changes: [string, (f: LandFactory) => void][] = [
    ["an untracked file", (f) => writeFileSync(join(f.repo, "owner-notes.txt"), "synthetic\n")],
    ["an untracked file in a new folder", (f) => {
      mkdirSync(join(f.repo, "drafts"));
      writeFileSync(join(f.repo, "drafts/owner.txt"), "synthetic\n");
    }],
    ["a tracked file changed", (f) => writeFileSync(join(f.repo, "README.md"), "# the owner's edit\n")],
    ["a staged change", (f) => {
      writeFileSync(join(f.repo, "README.md"), "# staged\n");
      f.git("add", "README.md");
    }],
  ];
  for (const [name, change] of changes) {
    const f = landFactory(t);
    // Even with autostash on in the repo's config, nothing is stashed.
    f.git("config", "merge.autoStash", "true");
    change(f);
    const before = checkout(f);
    const r = landBin(f, ["samplework"]);
    assert.equal(r.status, 65, name);
    assert.match(r.stderr, /^factory-land: checkout-dirty: /, name);
    assert.deepEqual(checkout(f), before, name);
    assert.equal(f.git("for-each-ref", "refs/stash"), "", name);
  }
});

test("a missing work branch is refused (no-branch), with nothing changed", (t) => {
  const f = landFactory(t);
  const before = checkout(f);
  const r = landBin(f, ["otherwork"]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /^factory-land: no-branch: work\/otherwork /);
  assert.deepEqual(checkout(f), before);
});

test("a main branch that moved past the work branch is refused (not-fast-forward), with nothing changed", (t) => {
  const f = landFactory(t);
  writeFileSync(join(f.repo, "owner.md"), "# the owner's commit\n");
  f.git("add", "owner.md");
  f.git("commit", "-q", "-m", "the owner's commit");
  const before = checkout(f);
  const r = landBin(f, ["samplework"]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /^factory-land: not-fast-forward: /);
  assert.deepEqual(checkout(f), before);
});

test("a work branch with nothing to land is refused (nothing-to-land), with nothing changed", (t) => {
  const f = landFactory(t);
  f.git("branch", "work/empty", "main");
  const before = checkout(f);
  const r = landBin(f, ["empty"]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /^factory-land: nothing-to-land: /);
  assert.deepEqual(checkout(f), before);
});

test("a scenario's value on the work branch is refused (guard-hit), naming the count and kinds only", (t) => {
  const f = landFactory(t, { run: true });
  mkdirSync(join(f.workspace, "scenarios"));
  copyFileSync(SCENARIOS, join(f.workspace, "scenarios/M1.md"));
  f.runOnWork({ "notes.md": "Quenby oat milk\nSC-M1-02\n" });
  f.meetBar();
  const before = checkout(f);
  const r = landBin(f, ["samplework"]);
  assert.equal(r.status, 65, r.stderr);
  assert.equal(r.stdout, "");
  // Both values, in the run's commit and again in factory-merge's merge of it.
  assert.match(r.stderr, /^factory-land: guard-hit: 4 hit\(s\) \(guard-value, scenario-id\) /);
  for (const secret of ["Quenby", "SC-M1-02", "notes.md"]) assert.ok(!r.stderr.includes(secret), secret);
  assert.deepEqual(checkout(f), before);
});

test("a hooks folder the repo's files hold never runs at the landing; the repo's own hooks do", (t) => {
  const f = landFactory(t, { run: true });
  const planted = join(tempDir(t), "planted-ran");
  const owners = join(tempDir(t), "owners-ran");
  mkdirSync(join(f.repo, ".githooks"));
  writeFileSync(join(f.repo, ".githooks/post-merge"), `#!/bin/sh\ntouch '${planted}'\n`, { mode: 0o755 });
  f.git("add", ".githooks/post-merge");
  f.git("commit", "-q", "-m", "a tracked hooks folder");
  // The work branch takes in main's new commit, so the landing is still a fast-forward.
  runOk("git", ["-C", f.integration, "merge", "-q", "--no-edit", "main"], { env: gitEnv(f.home) });
  f.runOnWork({ "src/more.ts": "export const more = 1;\n" });
  f.meetBar();
  writeFileSync(join(f.repo, ".git/hooks/post-merge"), `#!/bin/sh\ntouch '${owners}'\n`, { mode: 0o755 });
  f.git("config", "core.hooksPath", ".githooks");

  const work = f.git("rev-parse", "work/samplework");
  const r = landBin(f, ["samplework"]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(f.git("rev-parse", "main"), work);
  assert.equal(existsSync(planted), false, "the tracked hook ran");
  assert.equal(existsSync(owners), true, "the repo's own post-merge hook didn't run");

  // The check is real: the same landing without the pin runs the tracked hook.
  f.commitOnWork({ "src/again.ts": "export const again = 2;\n" });
  f.git("merge", "-q", "--ff-only", "work/samplework");
  assert.equal(existsSync(planted), true, "git without the pin ran no planted hook");
});

test("a core.fsmonitor never runs at the main checkout's checks", (t) => {
  const f = landFactory(t, { run: true });
  f.meetBar();
  const ran = join(tempDir(t), "monitor-ran");
  const monitor = join(tempDir(t), "monitor.sh");
  writeFileSync(monitor, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`, { mode: 0o755 });
  f.git("config", "core.fsmonitor", monitor);
  // Dirty, so the landing stops at the status check, before the guard's scan.
  writeFileSync(join(f.repo, "README.md"), "# the owner's edit\n");
  const r = landBin(f, ["samplework"]);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-land: checkout-dirty: /);
  assert.equal(existsSync(ran), false, "the fsmonitor ran");

  // The check is real: git status without the pin runs it.
  runOk("git", ["-C", f.repo, "status", "--porcelain"], { env: gitEnv(f.home) });
  assert.equal(existsSync(ran), true, "git status without the pin ran no fsmonitor");
});

test("an ignored file of the owner's that the landing would overwrite fails it (git-failed), and is kept", (t) => {
  const f = landFactory(t, { run: true });
  writeFileSync(join(f.repo, ".gitignore"), "local.env\n");
  f.git("add", ".gitignore");
  f.git("commit", "-q", "-m", "ignore local.env");
  runOk("git", ["-C", f.integration, "merge", "-q", "--no-edit", "main"], { env: gitEnv(f.home) });
  f.runOnWork({ "local.env": "TRACKED=1\n" });
  f.meetBar();
  writeFileSync(join(f.repo, "local.env"), "OWNER=synthetic\n");
  const old = f.git("rev-parse", "main");
  const r = landBin(f, ["samplework"]);
  assert.equal(r.status, 70, r.stderr);
  assert.match(r.stderr, /^factory-land: git-failed: /);
  assert.equal(readFileSync(join(f.repo, "local.env"), "utf8"), "OWNER=synthetic\n");
  assert.equal(f.git("rev-parse", "main"), old);
});

test("a git failure at the merge exits 70 (git-failed)", (t) => {
  const f = landFactory(t, { run: true });
  f.meetBar();
  // A merge that only verified signatures may land: the work branch's commit has none.
  f.git("config", "merge.verifySignatures", "true");
  const old = f.git("rev-parse", "main");
  const r = landBin(f, ["samplework"]);
  assert.equal(r.status, 70, r.stderr);
  assert.match(r.stderr, /^factory-land: git-failed: /);
  assert.equal(f.git("rev-parse", "main"), old);
});

test("the commit the guard scanned is the one that lands, though work/<slug> moves before the merge", (t) => {
  const f = landFactory(t, { run: true });
  f.meetBar();
  mkdirSync(join(f.workspace, "scenarios"));
  copyFileSync(SCENARIOS, join(f.workspace, "scenarios/M1.md"));
  const scanned = f.git("rev-parse", "work/samplework");
  // A commit the guard would refuse, made on top, then the branch put back to the scanned one.
  const sneaky = f.commitOnWork({ "notes.md": "Quenby oat milk\n" });
  runOk("git", ["-C", f.integration, "reset", "-q", "--hard", scanned], { env: gitEnv(f.home) });
  // A stand-in git that moves work/samplework to it as the merge starts, as the coordinator's own
  // allowed git in the integration worktree could, then runs git.
  const real = runOk("/usr/bin/which", ["git"], { env: f.env }).stdout.trim();
  const dir = tempDir(t);
  const move = `'${real}' -C '${f.repo}' update-ref refs/heads/work/samplework ${sneaky}`;
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh\nfor a; do if [ "$a" = merge ]; then ${move}; break; fi; done\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  );
  const old = f.git("rev-parse", "main");
  const r = landBin(f, ["samplework"], { ...f.env, PATH: `${dir}:${f.env.PATH ?? ""}` });
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `${LANE}work/samplework: landed on main, ${old.slice(0, 7)}..${scanned.slice(0, 7)}\n`);
  assert.equal(f.git("rev-parse", "main"), scanned);
  // The branch did move: the unscanned commit is on it, and not on main.
  assert.equal(f.git("rev-parse", "work/samplework"), sneaky);
  assert.equal(existsSync(join(f.repo, "notes.md")), false);
});
