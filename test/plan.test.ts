import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { fenceLines } from "../src/guard/patterns.ts";
import { runBin } from "./helpers/cli.ts";
import { registerWorkspace } from "./helpers/factory.ts";
import { listing, tempDir } from "./helpers/tmp.ts";

/** Synthetic plans, in the architect's template headings. */
const TWO_MILESTONES = [
  "# Sample Plan",
  "",
  "## Global Constraints",
  "",
  "- Keep it small.",
  "",
  "## Milestone 1: Setup",
  "",
  "When this milestone is done, the sample starts.",
  "",
  "### Task 1: One",
  "",
  "Do the first thing.",
  "",
  "### Task 2: Two",
  "",
  "Do the second thing.",
  "",
  "---",
  "",
  "## Milestone 2: More",
  "",
  "When this milestone is done, the sample does more.",
  "",
  "### Task 3: Three",
  "",
  "Do the third thing.",
  "",
].join("\n");

const OUTLINE = "M1 Setup\n  T1 One\n  T2 Two\nM2 More\n  T3 Three\nplan: 2 milestone(s), 3 task(s)\n";

/**
 * A temp HOME, and a PATH with Node's folder: factory-plan needs nothing else. `registered`, when
 * given, is listed as a workspace factory-init made, as `task` requires (ruling S15).
 */
function env(t: TestContext, registered?: string): NodeJS.ProcessEnv {
  const home = tempDir(t);
  if (registered !== undefined) registerWorkspace(registered, home);
  return { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home };
}

/** A temp folder made a factory workspace for `--out`: a `factory.md` and a `briefs/` folder. */
function workspace(t: TestContext): string {
  const dir = tempDir(t);
  writeFileSync(join(dir, "factory.md"), "# sample\n");
  mkdirSync(join(dir, "briefs"));
  return dir;
}

/** Writes `text` as `plan.md` in a temp workspace, and runs `factory-plan` there. */
function plan(t: TestContext, text: string, args: (file: string) => string[]) {
  const dir = workspace(t);
  const file = join(dir, "plan.md");
  writeFileSync(file, text);
  return { dir, ...runBin("factory-plan", args(file), { cwd: dir, env: env(t, dir) }) };
}

test("check prints a two-milestone plan's outline", (t) => {
  const r = plan(t, TWO_MILESTONES, (f) => ["check", f]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, OUTLINE);
});

test("a number used twice is task-duplicate", (t) => {
  const text = [
    "## Milestone 1: Setup",
    "",
    "### Task 1: One",
    "",
    "### Task 2: Two",
    "",
    "### Task 1: One again",
    "",
  ].join("\n");
  const r = plan(t, text, (f) => ["check", f]);
  assert.equal(r.status, 65);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /task-duplicate/);
  assert.match(r.stderr, /line 7\b/);
});

test("a fence that never closes is fence-unclosed", (t) => {
  const text = ["## Milestone 1: Setup", "", "### Task 1: One", "", "```sh", "echo one", ""].join("\n");
  const r = plan(t, text, (f) => ["check", f]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /fence-unclosed/);
  assert.match(r.stderr, /line 5\b/);
});

test("a task before the first milestone is task-outside-milestone", (t) => {
  const text = ["# Sample Plan", "", "### Task 1: One", "", "## Milestone 1: Setup", "", "### Task 2: Two", ""];
  const r = plan(t, text.join("\n"), (f) => ["check", f]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /task-outside-milestone/);
  assert.match(r.stderr, /line 3\b/);
});

test("a task after a heading that ends its milestone is task-outside-milestone", (t) => {
  const text = ["## Milestone 1: Setup", "", "### Task 1: One", "", "## Spec coverage", "", "### Task 2: Two", ""];
  const r = plan(t, text.join("\n"), (f) => ["check", f]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /task-outside-milestone/);
  assert.match(r.stderr, /line 7\b/);
});

test("a plan with no task is no-tasks", (t) => {
  const r = plan(t, "# Sample Plan\n\n## Milestone 1: Setup\n\nNothing yet.\n", (f) => ["check", f]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /no-tasks/);
});

test("task stops at the next milestone heading", (t) => {
  const r = plan(t, TWO_MILESTONES, (f) => ["task", f, "2", "--out", "briefs/t2.md"]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "task 2: 3 lines\n");
  const out = readFileSync(join(r.dir, "briefs/t2.md"), "utf8");
  assert.equal(out, "### Task 2: Two\n\nDo the second thing.\n");
  assert.ok(!out.includes("Milestone 2"), "Task 2's text runs into Milestone 2");
});

test("task ends a milestone's middle task at the next task, and the last at the end", (t) => {
  const first = plan(t, TWO_MILESTONES, (f) => ["task", f, "1", "--out", "briefs/t1.md"]);
  assert.equal(first.status, 0);
  assert.equal(readFileSync(join(first.dir, "briefs/t1.md"), "utf8"), "### Task 1: One\n\nDo the first thing.\n");
  const last = plan(t, TWO_MILESTONES, (f) => ["task", f, "3", "--out", "briefs/t3.md"]);
  assert.equal(last.status, 0);
  assert.equal(readFileSync(join(last.dir, "briefs/t3.md"), "utf8"), "### Task 3: Three\n\nDo the third thing.\n");
});

test("the plan in CRLF gives the same outline and the same task text", (t) => {
  const crlf = TWO_MILESTONES.replaceAll("\n", "\r\n");
  const r = plan(t, crlf, (f) => ["check", f]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, OUTLINE);
  const task = plan(t, crlf, (f) => ["task", f, "2", "--out", "briefs/t2.md"]);
  assert.equal(task.status, 0);
  assert.equal(readFileSync(join(task.dir, "briefs/t2.md"), "utf8"), "### Task 2: Two\n\nDo the second thing.\n");
});

test("### Task 9 inside a backtick fence and inside a tilde fence is no task", (t) => {
  const text = [
    "## Milestone 1: Setup",
    "",
    "### Task 1: One",
    "",
    "```md",
    "### Task 9: Quoted",
    "```",
    "",
    "~~~",
    "### Task 9: Quoted again",
    "~~~",
    "",
    "Still Task 1.",
    "",
  ].join("\n");
  const r = plan(t, text, (f) => ["check", f]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "M1 Setup\n  T1 One\nplan: 1 milestone(s), 1 task(s)\n");
  const one = plan(t, text, (f) => ["task", f, "1", "--out", "briefs/t1.md"]);
  assert.equal(one.status, 0);
  assert.match(readFileSync(join(one.dir, "briefs/t1.md"), "utf8"), /Still Task 1\.\n$/);
  const nine = plan(t, text, (f) => ["task", f, "9", "--out", "briefs/t9.md"]);
  assert.equal(nine.status, 65);
  assert.match(nine.stderr, /task-missing/);
});

test("a four-backtick fence holding a three-backtick line ends where the four-backtick fence closes", (t) => {
  const text = [
    "## Milestone 1: Setup",
    "",
    "### Task 1: One",
    "",
    "````md",
    "```",
    "### Task 9: Quoted",
    "```",
    "````",
    "",
    "### Task 2. Two",
    "",
    "Do the second thing.",
    "",
  ].join("\n");
  const r = plan(t, text, (f) => ["check", f]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "M1 Setup\n  T1 One\n  T2 Two\nplan: 1 milestone(s), 2 task(s)\n");
  const one = plan(t, text, (f) => ["task", f, "1", "--out", "briefs/t1.md"]);
  assert.equal(one.status, 0);
  assert.equal(readFileSync(join(one.dir, "briefs/t1.md"), "utf8"), text.split("\n").slice(2, 9).join("\n") + "\n");
});

test("task of a number the plan lacks is task-missing, and a number that isn't one exits 64", (t) => {
  const missing = plan(t, TWO_MILESTONES, (f) => ["task", f, "7", "--out", "briefs/f"]);
  assert.equal(missing.status, 65);
  assert.match(missing.stderr, /task-missing/);
  assert.equal(existsSync(join(missing.dir, "briefs/f")), false);
  const bad = plan(t, TWO_MILESTONES, (f) => ["task", f, "x", "--out", "briefs/f"]);
  assert.equal(bad.status, 64);
  assert.match(bad.stderr, /usage: factory-plan check <plan> \| task <plan> <n> --out <file>/);
});

test("a usage error exits 64, and a plan that can't be read is bad-file", (t) => {
  const bad = [[], ["check"], ["task", "plan.md", "1"], ["check", "plan.md", "--out", "briefs/f"], ["show", "plan.md"]];
  for (const args of bad) {
    const r = plan(t, TWO_MILESTONES, () => args);
    assert.equal(r.status, 64, `${args.join(" ")}: ${r.stderr}`);
  }
  const r = plan(t, TWO_MILESTONES, () => ["check", "nowhere.md"]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /bad-file/);
});

test("--out is a file in the workspace's briefs/: anything else is out-outside, and nothing is written", (t) => {
  // The tool runs in `dir`, inside a folder of the test's own, so `..` stays in it.
  const top = tempDir(t);
  const dir = join(top, "ws");
  mkdirSync(join(dir, "briefs"), { recursive: true });
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, ".git/config"), "[core]\n");
  mkdirSync(join(dir, ".claude"));
  writeFileSync(join(dir, "factory.md"), "# sample\n");
  writeFileSync(join(dir, "plan.md"), TWO_MILESTONES);
  const outside = join(top, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "target.md"), "kept\n");
  symlinkSync(join(outside, "target.md"), join(dir, "briefs/link.md"));
  symlinkSync(outside, join(dir, "briefs/away"));
  symlinkSync(join(dir, ".git"), join(dir, "briefs/dotgit"));
  writeFileSync(join(dir, "briefs/once.md"), "kept\n");
  linkSync(join(dir, "briefs/once.md"), join(dir, "briefs/twice.md"));
  mkdirSync(join(dir, "briefs/.Claude"));
  const before = listing(top);
  const e = env(t, dir);
  const run = (out: string) => runBin("factory-plan", ["task", "plan.md", "1", "--out", out], { cwd: dir, env: e });
  for (const out of [
    ".git/config", // the round 2 reproduction: a planted core.fsmonitor, then an allowed git status
    ".claude/settings.json",
    "x.md", // in the workspace, but not in briefs/
    "briefs/../.git/config",
    "briefs/dotgit/config", // a symlinked folder into .git
    "briefs/.Claude/settings.json", // a .claude component, in another case
    "../escaped.md",
    "briefs/../../escaped.md",
    join(outside, "abs.md"),
    "briefs/link.md", // a symlink to a file outside
    "briefs/away/t1.md", // a symlinked folder that leads outside
    "briefs/twice.md", // a file with a second link
  ]) {
    const r = run(out);
    assert.equal(r.status, 65, `${out}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-plan: out-outside: /, out);
  }
  assert.deepEqual(listing(top), before, "nothing was written");
  assert.equal(readFileSync(join(dir, ".git/config"), "utf8"), "[core]\n");
  assert.equal(readFileSync(join(outside, "target.md"), "utf8"), "kept\n");
  assert.equal(readFileSync(join(dir, "briefs/once.md"), "utf8"), "kept\n");

  // A new file in briefs/, an existing single-link one, and an absolute path into briefs/, work.
  const ok = run("briefs/M1-T1-task.md");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(readFileSync(join(dir, "briefs/M1-T1-task.md"), "utf8"), "### Task 1: One\n\nDo the first thing.\n");
  writeFileSync(join(dir, "briefs/old.md"), "a much longer old text than the task's own\n");
  assert.equal(run("briefs/old.md").status, 0);
  assert.equal(readFileSync(join(dir, "briefs/old.md"), "utf8"), "### Task 1: One\n\nDo the first thing.\n");
  assert.equal(run(join(dir, "briefs/abs.md")).status, 0);
});

test("--out naming a pipe in briefs/ is out-outside at once: it is never opened, so nothing waits on a reader", (t) => {
  const dir = workspace(t);
  writeFileSync(join(dir, "plan.md"), TWO_MILESTONES);
  execFileSync("/usr/bin/mkfifo", [join(dir, "briefs/pipe.md")]);
  const before = listing(dir);
  // A writer's open of a pipe waits for a reader: the timeout turns a hang into a failure.
  const bin = resolve(dirname(fileURLToPath(import.meta.url)), "../bin/factory-plan");
  const r = spawnSync(bin, ["task", "plan.md", "1", "--out", "briefs/pipe.md"], {
    cwd: dir,
    env: env(t, dir),
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(r.status, 65, `${r.signal ?? ""} ${r.stderr}`);
  assert.match(r.stderr, /^factory-plan: out-outside: /);
  assert.deepEqual(listing(dir), before, "nothing was written");
});

test("--out outside a factory workspace is out-outside: the current folder must hold factory.md", (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, "briefs"));
  writeFileSync(join(dir, "plan.md"), TWO_MILESTONES);
  const r = runBin("factory-plan", ["task", "plan.md", "1", "--out", "briefs/x.md"], { cwd: dir, env: env(t) });
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /out-outside/);
  assert.equal(existsSync(join(dir, "briefs/x.md")), false);
});

test("task in a workspace factory-init didn't make is workspace-unregistered, and nothing is written (rulings S13, S15)", (t) => {
  const dir = workspace(t);
  writeFileSync(join(dir, "plan.md"), TWO_MILESTONES);
  const before = listing(dir);
  const argv = ["task", "plan.md", "1", "--out", "briefs/t1.md"];
  const r = runBin("factory-plan", argv, { cwd: dir, env: env(t) });
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-plan: workspace-unregistered: /);
  assert.deepEqual(listing(dir), before, "nothing was written");
  // check reads the plan only, and writes nothing: it needs no workspace.
  assert.equal(runBin("factory-plan", ["check", "plan.md"], { cwd: dir, env: env(t) }).status, 0);
  // The control: listed, the same task is written.
  assert.equal(runBin("factory-plan", argv, { cwd: dir, env: env(t, dir) }).status, 0);
  assert.equal(existsSync(join(dir, "briefs/t1.md")), true);
});

test("fenceLines marks each fence's lines, opener and closer included, and lists the openers that never close", () => {
  const lines = ["a", "```", "b", "```", "c", "~~~~", "d", "~~~", "e"];
  const { inFence, unclosed } = fenceLines(lines);
  assert.deepEqual(inFence, [false, true, true, true, false, false, false, false, false]);
  assert.deepEqual(unclosed, [5, 7]);
  assert.deepEqual(fenceLines(["```js `x`", "y", "```"]), { inFence: [false, false, false], unclosed: [2] });
});
