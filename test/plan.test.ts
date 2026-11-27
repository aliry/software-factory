import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { fenceLines } from "../src/guard/patterns.ts";
import { runBin } from "./helpers/cli.ts";
import { tempDir } from "./helpers/tmp.ts";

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

/** A temp HOME, and a PATH with Node's folder: factory-plan needs nothing else. */
function env(t: TestContext): NodeJS.ProcessEnv {
  return { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: tempDir(t) };
}

/** Writes `text` as `plan.md` in a temp folder, and runs `factory-plan` there. */
function plan(t: TestContext, text: string, args: (file: string) => string[]) {
  const dir = tempDir(t);
  const file = join(dir, "plan.md");
  writeFileSync(file, text);
  return { dir, ...runBin("factory-plan", args(file), { cwd: dir, env: env(t) }) };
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
  const r = plan(t, TWO_MILESTONES, (f) => ["task", f, "2", "--out", "t2.md"]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "task 2: 3 lines\n");
  const out = readFileSync(join(r.dir, "t2.md"), "utf8");
  assert.equal(out, "### Task 2: Two\n\nDo the second thing.\n");
  assert.ok(!out.includes("Milestone 2"), "Task 2's text runs into Milestone 2");
});

test("task ends a milestone's middle task at the next task, and the last at the end", (t) => {
  const first = plan(t, TWO_MILESTONES, (f) => ["task", f, "1", "--out", "t1.md"]);
  assert.equal(first.status, 0);
  assert.equal(readFileSync(join(first.dir, "t1.md"), "utf8"), "### Task 1: One\n\nDo the first thing.\n");
  const last = plan(t, TWO_MILESTONES, (f) => ["task", f, "3", "--out", "t3.md"]);
  assert.equal(last.status, 0);
  assert.equal(readFileSync(join(last.dir, "t3.md"), "utf8"), "### Task 3: Three\n\nDo the third thing.\n");
});

test("the plan in CRLF gives the same outline and the same task text", (t) => {
  const crlf = TWO_MILESTONES.replaceAll("\n", "\r\n");
  const r = plan(t, crlf, (f) => ["check", f]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, OUTLINE);
  const task = plan(t, crlf, (f) => ["task", f, "2", "--out", "t2.md"]);
  assert.equal(task.status, 0);
  assert.equal(readFileSync(join(task.dir, "t2.md"), "utf8"), "### Task 2: Two\n\nDo the second thing.\n");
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
  const one = plan(t, text, (f) => ["task", f, "1", "--out", "t1.md"]);
  assert.equal(one.status, 0);
  assert.match(readFileSync(join(one.dir, "t1.md"), "utf8"), /Still Task 1\.\n$/);
  const nine = plan(t, text, (f) => ["task", f, "9", "--out", "t9.md"]);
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
  const one = plan(t, text, (f) => ["task", f, "1", "--out", "t1.md"]);
  assert.equal(one.status, 0);
  assert.equal(readFileSync(join(one.dir, "t1.md"), "utf8"), text.split("\n").slice(2, 9).join("\n") + "\n");
});

test("task of a number the plan lacks is task-missing, and a number that isn't one exits 64", (t) => {
  const missing = plan(t, TWO_MILESTONES, (f) => ["task", f, "7", "--out", "f"]);
  assert.equal(missing.status, 65);
  assert.match(missing.stderr, /task-missing/);
  assert.equal(existsSync(join(missing.dir, "f")), false);
  const bad = plan(t, TWO_MILESTONES, (f) => ["task", f, "x", "--out", "f"]);
  assert.equal(bad.status, 64);
  assert.match(bad.stderr, /usage: factory-plan check <plan> \| task <plan> <n> --out <file>/);
});

test("a usage error exits 64, and a plan that can't be read is bad-file", (t) => {
  const bad = [[], ["check"], ["task", "plan.md", "1"], ["check", "plan.md", "--out", "f"], ["show", "plan.md"]];
  for (const args of bad) {
    const r = plan(t, TWO_MILESTONES, () => args);
    assert.equal(r.status, 64, `${args.join(" ")}: ${r.stderr}`);
  }
  const r = plan(t, TWO_MILESTONES, () => ["check", "nowhere.md"]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /bad-file/);
});

test("--out stays in the current folder: ../x, an absolute path elsewhere and a symlink are out-outside, and nothing is written", (t) => {
  // The tool runs in `dir`, inside a folder of the test's own, so `..` stays in it.
  const top = tempDir(t);
  const dir = join(top, "ws");
  mkdirSync(dir);
  writeFileSync(join(dir, "plan.md"), TWO_MILESTONES);
  const outside = join(top, "outside");
  mkdirSync(outside);
  for (const out of ["../escaped.md", join(outside, "abs.md"), "briefs/../../escaped.md"]) {
    const r = runBin("factory-plan", ["task", "plan.md", "1", "--out", out], { cwd: dir, env: env(t) });
    assert.equal(r.status, 65, `${out}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-plan: out-outside: /, out);
  }
  assert.deepEqual(readdirSync(top).sort(), ["outside", "ws"]);
  assert.deepEqual(readdirSync(outside), []);

  // A symlink in the folder, to a file outside it: refused, and its target untouched.
  writeFileSync(join(outside, "target.md"), "kept\n");
  symlinkSync(join(outside, "target.md"), join(dir, "link.md"));
  const linked = runBin("factory-plan", ["task", "plan.md", "1", "--out", "link.md"], { cwd: dir, env: env(t) });
  assert.equal(linked.status, 65, linked.stderr);
  assert.match(linked.stderr, /out-outside/);
  assert.equal(readFileSync(join(outside, "target.md"), "utf8"), "kept\n");
  // A symlinked folder that leads outside: refused too.
  symlinkSync(outside, join(dir, "away"));
  const away = runBin("factory-plan", ["task", "plan.md", "1", "--out", "away/t1.md"], { cwd: dir, env: env(t) });
  assert.equal(away.status, 65, away.stderr);
  assert.equal(existsSync(join(outside, "t1.md")), false);

  // briefs/x.md, and an absolute path inside the folder, work.
  mkdirSync(join(dir, "briefs"));
  const ok = runBin("factory-plan", ["task", "plan.md", "1", "--out", "briefs/x.md"], { cwd: dir, env: env(t) });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(readFileSync(join(dir, "briefs/x.md"), "utf8"), "### Task 1: One\n\nDo the first thing.\n");
  const inside = join(dir, "briefs/y.md");
  const abs = runBin("factory-plan", ["task", "plan.md", "2", "--out", inside], { cwd: dir, env: env(t) });
  assert.equal(abs.status, 0, abs.stderr);
});

test("fenceLines marks each fence's lines, opener and closer included, and lists the openers that never close", () => {
  const lines = ["a", "```", "b", "```", "c", "~~~~", "d", "~~~", "e"];
  const { inFence, unclosed } = fenceLines(lines);
  assert.deepEqual(inFence, [false, true, true, true, false, false, false, false, false]);
  assert.deepEqual(unclosed, [5, 7]);
  assert.deepEqual(fenceLines(["```js `x`", "y", "```"]), { inFence: [false, false, false], unclosed: [2] });
});
