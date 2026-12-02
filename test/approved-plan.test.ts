import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { layout } from "../src/lib/paths.ts";
import { pinnedGit } from "../src/lib/pinned-git.ts";
import { writeFactoryVersion } from "../src/upgrade/state.ts";
import { approvedPlan, checkDrift, driftMessage } from "../src/work/approved.ts";
import type { ApprovedPlan } from "../src/work/approved.ts";
import { workContext } from "../src/work/context.ts";
import type { WorkContext } from "../src/work/context.ts";
import { factory } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { gitEnv, tempDir, tempHome } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SLUG = "unitconv";
const PLAN = "# Unitconv plan\n\n### Task 1: A synthetic task\n\nConvert one unit.\n";

const refused = (code: string, exit = 65) => (e: unknown): boolean =>
  e instanceof FactoryError && e.code === code && e.exitCode === exit;

/** A folder holding a `git` that logs each call to `log` and fails: first on the PATH, it shows whether any git ran. */
function gitTrap(t: TestContext): { path: string; log: string } {
  const dir = tempDir(t);
  const log = join(dir, "git-calls");
  writeFileSync(join(dir, "git"), `#!/bin/sh\necho "$@" >> '${log}'\nexit 1\n`, { mode: 0o755 });
  return { path: dir, log };
}

/** Writes `proposals/<slug>/STATUS.md` and, for each `[n, text]`, `plan-v<n>.md`. */
function propose(workspace: string, status: string, plans: [number, string | Buffer][] = [], slug = SLUG): void {
  const dir = join(workspace, "proposals", slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "STATUS.md"), status);
  for (const [n, text] of plans) writeFileSync(join(dir, `plan-v${n}.md`), text);
}

/** A test factory with `work/unitconv` made from main; `commitPlan` commits the copy at `docs/plans/unitconv.md` there. */
interface PlanFactory extends Factory {
  commitPlan: (bytes: string | Buffer, path?: string) => string;
}

function planFactory(t: TestContext, lines: string[] = [], repo?: string): PlanFactory {
  const f = factory(t, {}, { lines, repo });
  f.git("branch", `work/${SLUG}`, "main");
  const commitPlan = (bytes: string | Buffer, path = `docs/plans/${SLUG}.md`): string => {
    const blob = f.git("hash-object", "-w", "--", writeTemp(t, bytes));
    f.git("read-tree", `work/${SLUG}`);
    f.git("update-index", "--add", "--cacheinfo", `100644,${blob},${path}`);
    const tree = f.git("write-tree");
    const commit = f.git("commit-tree", tree, "-p", `work/${SLUG}`, "-m", "docs: a synthetic plan copy");
    f.git("update-ref", `refs/heads/work/${SLUG}`, commit);
    f.git("read-tree", "main");
    return commit;
  };
  return { ...f, commitPlan };
}

function writeTemp(t: TestContext, bytes: string | Buffer): string {
  const file = join(tempDir(t), "blob");
  writeFileSync(file, bytes);
  return file;
}

function ctxOf(f: Factory): WorkContext {
  return workContext(f.workspace, f.env);
}

test("approvedPlan takes the last plan-v<n>: promoted line of STATUS.md and that version's bytes", (t) => {
  const f = factory(t);
  const v2 = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a, 0x0d, 0x0a]);
  propose(
    f.workspace,
    "size: medium\ndesign-v1: promoted 1a2b3c4\nplan-v1: promoted 1f2e3d4\nplan-v2: under review\nplan-v2: promoted 7c8d9e0\n",
    [
      [1, PLAN],
      [2, v2],
    ],
  );
  const plan = approvedPlan(f.workspace, SLUG);
  assert.ok(plan);
  assert.equal(plan.version, 2);
  assert.equal(plan.promoted, "7c8d9e0");
  assert.equal(plan.path, `proposals/${SLUG}/plan-v2.md`);
  assert.ok(Buffer.isBuffer(plan.text));
  assert.deepEqual(plan.text, v2);
});

test("approvedPlan with one promotion reads it; with none, or no STATUS.md, it is undefined", (t) => {
  const f = factory(t);
  assert.equal(approvedPlan(f.workspace, SLUG), undefined);
  propose(f.workspace, "size: medium\nplan-v1: under review\ndesign-v2: promoted 1a2b3c4\n", [[1, PLAN]]);
  assert.equal(approvedPlan(f.workspace, SLUG), undefined);
  propose(f.workspace, "plan-v1: promoted 1f2e3d4\nplan-v1: stopped\n", [[1, PLAN]]);
  const plan = approvedPlan(f.workspace, SLUG);
  assert.equal(plan?.version, 1);
  assert.equal(plan?.promoted, "1f2e3d4");
  assert.equal(plan?.text.toString("utf8"), PLAN);
});

test("a promoted line naming a missing plan file is plan-unpromoted", (t) => {
  const f = factory(t);
  propose(f.workspace, "plan-v1: promoted 1f2e3d4\nplan-v3: promoted 7c8d9e0\n", [[1, PLAN]]);
  assert.throws(() => approvedPlan(f.workspace, SLUG), refused("plan-unpromoted"));
});

/** Slugs `WORK_SLUG` refuses: each would reach a path or a revision. */
const BAD_SLUGS = ["", "../x", "Unitconv", "unrecorded", "a/b", "-x", "a".repeat(41), "x:y", "--all"];

test("a slug WORK_SLUG refuses never reaches a path or git", (t) => {
  const f = planFactory(t);
  propose(f.workspace, "plan-v1: promoted 1f2e3d4\n", [[1, PLAN]]);
  const ctx = ctxOf(f);
  const plan = approvedPlan(f.workspace, SLUG);
  assert.ok(plan);
  const trap = gitTrap(t);
  // A pinned git whose own calls find only the trap: any `ls-tree` or `log` would be logged.
  const trapped: WorkContext = { ...ctx, g: pinnedGit(f.repo, { ...f.env, PATH: trap.path }) };
  for (const slug of BAD_SLUGS) {
    assert.throws(() => approvedPlan(f.workspace, slug), refused("usage", 64), slug);
    assert.throws(() => checkDrift(trapped, slug, plan, `work/${SLUG}`), refused("usage", 64), slug);
    assert.throws(() => driftMessage(trapped, slug, plan, `work/${SLUG}`), refused("usage", 64), slug);
  }
  assert.equal(existsSync(trap.log), false, "git ran");
});

test("checkDrift passes when the work branch's copy is byte for byte the approved one", (t) => {
  const f = planFactory(t);
  const bytes = Buffer.concat([Buffer.from(PLAN), Buffer.from([0xff, 0x0a])]);
  propose(f.workspace, "plan-v1: promoted 1f2e3d4\n", [[1, bytes]]);
  f.commitPlan(bytes);
  const ctx = ctxOf(f);
  const plan = approvedPlan(f.workspace, SLUG) as ApprovedPlan;
  checkDrift(ctx, SLUG, plan, `work/${SLUG}`);
  assert.equal(driftMessage(ctx, SLUG, plan, `work/${SLUG}`), undefined);
});

test("in a sha256 repo the copy is compared by its sha256 blob id: the same bytes pass, one byte more drifts", (t) => {
  const home = tempHome(t);
  const repo = tempDir(t);
  const git = (...args: string[]): void => {
    execFileSync("git", args, { cwd: repo, env: gitEnv(home), stdio: "pipe" });
  };
  git("init", "-q", "--object-format=sha256", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# test repo\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "initial commit");
  const f = planFactory(t, [], repo);
  propose(f.workspace, "plan-v1: promoted 1f2e3d4\n", [[1, PLAN]]);
  f.commitPlan(PLAN);
  assert.equal(f.git("rev-parse", `work/${SLUG}`).length, 64);
  const ctx = ctxOf(f);
  const plan = approvedPlan(f.workspace, SLUG) as ApprovedPlan;
  checkDrift(ctx, SLUG, plan, `work/${SLUG}`);
  f.commitPlan(`${PLAN}\n`);
  assert.throws(() => checkDrift(ctx, SLUG, plan, `work/${SLUG}`), refused("plan-drift"));
});

test("every git call of the drift check is ctx.g's: a git found on ctx.g.env's PATH never runs", (t) => {
  const f = planFactory(t);
  propose(f.workspace, "plan-v1: promoted 1f2e3d4\n", [[1, PLAN]]);
  f.commitPlan(PLAN);
  const ctx = ctxOf(f);
  const plan = approvedPlan(f.workspace, SLUG) as ApprovedPlan;
  const trap = gitTrap(t);
  const trapped: WorkContext = { ...ctx, g: { ...ctx.g, env: { ...ctx.g.env, PATH: trap.path } } };
  checkDrift(trapped, SLUG, plan, `work/${SLUG}`);
  assert.equal(existsSync(trap.log), false, "a git outside ctx.g ran");
});

test("a CRLF copy, a newline more or less, or any other byte, is plan-drift naming the commit that changed it", (t) => {
  const variants: [string, Buffer][] = [
    ["crlf", Buffer.from(PLAN.replaceAll("\n", "\r\n"))],
    ["newline more", Buffer.from(`${PLAN}\n`)],
    ["newline less", Buffer.from(PLAN.slice(0, -1))],
    ["invalid utf-8 byte", Buffer.concat([Buffer.from(PLAN), Buffer.from([0xfe])])],
  ];
  for (const [what, copy] of variants) {
    const approved = what === "invalid utf-8 byte" ? Buffer.concat([Buffer.from(PLAN), Buffer.from([0xff])]) : PLAN;
    const f = planFactory(t);
    propose(f.workspace, "plan-v1: superseded by v2\nplan-v2: promoted 1f2e3d4\n", [[2, approved]]);
    const commit = f.commitPlan(copy);
    const short = f.git("log", "-1", "--format=%h", commit);
    const ctx = ctxOf(f);
    const plan = approvedPlan(f.workspace, SLUG) as ApprovedPlan;
    const message =
      `work/${SLUG}:docs/plans/${SLUG}.md differs from proposals/${SLUG}/plan-v2.md (promoted 1f2e3d4); ` +
      `last changed in ${short}`;
    assert.equal(driftMessage(ctx, SLUG, plan, `work/${SLUG}`), message, what);
    assert.throws(
      () => checkDrift(ctx, SLUG, plan, `work/${SLUG}`),
      (e: unknown) => refused("plan-drift")(e) && (e as Error).message === message,
      what,
    );
  }
});

test("no copy on the work branch is plan-drift, last changed in none", (t) => {
  const f = planFactory(t);
  propose(f.workspace, "plan-v1: promoted 1f2e3d4\n", [[1, PLAN]]);
  const ctx = ctxOf(f);
  const plan = approvedPlan(f.workspace, SLUG) as ApprovedPlan;
  const message =
    `work/${SLUG}:docs/plans/${SLUG}.md differs from proposals/${SLUG}/plan-v1.md (promoted 1f2e3d4); ` +
    "last changed in none";
  assert.equal(driftMessage(ctx, SLUG, plan, `work/${SLUG}`), message);
  assert.throws(() => checkDrift(ctx, SLUG, plan, `work/${SLUG}`), refused("plan-drift"));
});

test("a copy deleted on the work branch is plan-drift naming the deleting commit", (t) => {
  const f = planFactory(t);
  propose(f.workspace, "plan-v1: promoted 1f2e3d4\n", [[1, PLAN]]);
  f.commitPlan(PLAN);
  f.git("read-tree", `work/${SLUG}`);
  f.git("rm", "-q", "--cached", "--", `docs/plans/${SLUG}.md`);
  const tree = f.git("write-tree");
  const removed = f.git("commit-tree", tree, "-p", `work/${SLUG}`, "-m", "docs: drop the plan copy");
  f.git("update-ref", `refs/heads/work/${SLUG}`, removed);
  f.git("read-tree", "main");
  const ctx = ctxOf(f);
  const plan = approvedPlan(f.workspace, SLUG) as ApprovedPlan;
  const short = f.git("log", "-1", "--format=%h", removed);
  assert.match(driftMessage(ctx, SLUG, plan, `work/${SLUG}`) ?? "", new RegExp(`differs from .*; last changed in ${short}$`));
});

test("promote.plan-dir names where the copy is read, and is checked as repo-relative before any git", (t) => {
  const f = planFactory(t, ["promote.plan-dir: docs/approved"]);
  propose(f.workspace, "plan-v1: promoted 1f2e3d4\n", [[1, PLAN]]);
  f.commitPlan(PLAN, `docs/approved/${SLUG}.md`);
  const ctx = ctxOf(f);
  assert.equal(ctx.planDir, "docs/approved");
  checkDrift(ctx, SLUG, approvedPlan(f.workspace, SLUG) as ApprovedPlan, `work/${SLUG}`);

  for (const bad of ["../outside", "/abs/plans", "~/plans"]) {
    const g = planFactory(t, [`promote.plan-dir: ${bad}`]);
    const trap = gitTrap(t);
    assert.throws(() => workContext(g.workspace, { ...g.env, PATH: `${trap.path}:${g.env.PATH ?? ""}` }), refused("bad-config"), bad);
    assert.equal(existsSync(trap.log), false, `${bad}: git ran`);
  }
});

test("workContext gives the recorded repo, the settings and parallel.shared-files", (t) => {
  const f = factory(t, {}, { lines: ["parallel.shared-files: package.json, src/shared/", "main-branch: main"] });
  const ctx = ctxOf(f);
  assert.equal(ctx.workspace, f.workspace);
  assert.equal(ctx.repo, f.repo);
  assert.equal(ctx.c.values.get("repo")?.value, f.repo);
  assert.equal(ctx.runsDir, join(f.workspace, "runs"));
  assert.equal(ctx.mainBranch, "main");
  assert.equal(ctx.planDir, "docs/plans");
  assert.deepEqual(ctx.sharedFiles, ["package.json", "src/shared/"]);
  assert.equal(ctx.g.read(ctx.repo, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim(), "main");
  assert.deepEqual(ctxOf(factory(t)).sharedFiles, []);
});

test("workContext refuses a workspace needing an upgrade, or upgraded by a newer plugin, before any git", (t) => {
  const cases: [string, (f: Factory) => void][] = [
    ["upgrade-pending", (f) => writeFactoryVersion(f.workspace, { madeBy: "0.1.0", migrations: [] })],
    ["workspace-newer", (f) => appendFileSync(join(f.workspace, "factory-version"), "migration: 9999-future\n")],
    ["workspace-unregistered", (f) => writeFileSync(layout({ HOME: f.home }).workspacesFile, "", { mode: 0o600 })],
  ];
  for (const [code, setup] of cases) {
    const f = factory(t);
    setup(f);
    const trap = gitTrap(t);
    assert.throws(() => workContext(f.workspace, { ...f.env, PATH: `${trap.path}:${f.env.PATH ?? ""}` }), refused(code), code);
    assert.equal(existsSync(trap.log), false, `${code}: git ran: ${existsSync(trap.log) ? readFileSync(trap.log, "utf8") : ""}`);
  }
});

test("workContext checks the recorded repo after the upgrade state: a repo other than the recorded one is refused", (t) => {
  const f = factory(t);
  const md = join(f.workspace, "factory.md");
  const other = tempDir(t);
  writeFileSync(md, readFileSync(md, "utf8").replace(`repo: ${f.repo}`, `repo: ${other}`));
  assert.throws(() => ctxOf(f), refused("repo-mismatch"));
  writeFactoryVersion(f.workspace, { madeBy: "0.1.0", migrations: [] });
  assert.throws(() => ctxOf(f), refused("upgrade-pending"));
});

test("factory-run --leftovers keeps its own checks: src/run/control.ts does not use workContext", () => {
  const control = readFileSync(join(root, "src/run/control.ts"), "utf8");
  assert.doesNotMatch(control, /workContext|checkUpgradeState/);
});
