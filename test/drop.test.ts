import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runOk } from "../src/lib/proc.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { parseDropArgs, parseFactoryRunArgs } from "../src/run/args.ts";
import { factoryRun } from "../src/run/main.ts";
import type { RunIo } from "../src/run/main.ts";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { alive, factory, PROJECT, record, runDir, sink, SYNTHETIC_TOKEN } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { gitEnv } from "./helpers/tmp.ts";

/*
 * `factory-run --drop <run-id>` (spec 5.4, 6.4 `--drop`): a task given up, recorded `handled:
 * dropped` on its latest run only, beside `--close`, whose `--abandoned` keeps its meaning.
 */

const BASE = "0".repeat(40);

function deadPid(): number {
  const pid = spawnSync("/usr/bin/true").pid;
  assert.ok(pid !== undefined && pid > 1 && !alive(pid));
  return pid;
}

function rec(id: string, fields: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    role: "builder",
    kind: "builder",
    commits: true,
    model: "opus",
    effort: "high",
    milestone: "M2",
    work: "unitconv",
    task: "5",
    base: BASE,
    branch: `factory/${id}`,
    clone: `/nowhere/${id}`,
    startedAt: new Date().toISOString(),
    pid: deadPid(),
    state: "done",
    fetched: false,
    integrity: [],
    ...fields,
  };
}

function put(f: Factory, r: RunRecord): RunRecord {
  mkdirSync(runDir(f, r.id), { recursive: true });
  writeStatus(runDir(f, r.id), r);
  return r;
}

const json = (f: Factory, id: string): string => readFileSync(join(runDir(f, id), "run.json"), "utf8");

async function runArgv(f: Factory, argv: string[], io: Partial<RunIo> = {}): Promise<Ran> {
  const out = sink();
  const err = sink();
  const code = await factoryRun(argv, { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream, ...io });
  return { code, stdout: out.text(), stderr: err.text() };
}

const drop = (f: Factory, id: string): Promise<Ran> => runArgv(f, ["--drop", id]);

/** `--drop <id>` refused with `code` (65), its stderr matching `message`, and nothing written. */
async function refused(f: Factory, id: string, code: string, message?: RegExp): Promise<void> {
  const before = existsSync(join(runDir(f, id), "run.json")) ? json(f, id) : undefined;
  const r = await drop(f, id);
  assert.equal(r.code, 65, r.stderr);
  assert.equal(r.stdout, "");
  assert.ok(r.stderr.startsWith(`factory-run: ${code}: `), r.stderr);
  if (message !== undefined) assert.match(r.stderr, message);
  if (before !== undefined) assert.equal(json(f, id), before, `${id}'s record changed`);
}

/** A Copilot run `id` whose runner is gone, its run temp holding the login's token; returns the run temp. */
function copilotLeftover(f: Factory, id: string, fields: Partial<RunRecord> = {}): string {
  const tmp = `${f.clone(id)}.tmp`;
  mkdirSync(join(tmp, "copilot-home"), { recursive: true });
  mkdirSync(f.clone(id), { recursive: true });
  writeFileSync(join(tmp, "copilot-home/config.json"), `${SYNTHETIC_TOKEN}\n`);
  put(f, rec(id, { engine: "copilot", clone: f.clone(id), ...fields }));
  return tmp;
}

test("parseDropArgs: one run id, with only --workspace", () => {
  assert.deepEqual(parseDropArgs(["--drop", "r0059"], "/ws"), { drop: "r0059", workspace: "/ws" });
  assert.deepEqual(parseDropArgs(["--drop", "r0059", "--workspace", "w"], "/ws"), { drop: "r0059", workspace: "/ws/w" });
  assert.deepEqual(parseFactoryRunArgs(["--drop=r0059"], "/ws"), { drop: "r0059", workspace: "/ws" });
  for (const argv of [["--drop"], ["--drop", "59"], ["--drop", "r0059", "x"], ["--drop", "r0059", "--abandoned"], ["--drop", "r0059", "--tasks", "w"]]) {
    assert.throws(
      () => parseFactoryRunArgs(argv, "/ws"),
      (e: unknown) => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64,
      argv.join(" "),
    );
  }
});

test("the usage names --drop", async (t) => {
  const f = factory(t);
  const r = await runArgv(f, ["--drop", "nope"]);
  assert.equal(r.code, 64);
  assert.ok(r.stderr.includes("usage: factory-run --drop <run-id> [--workspace <dir>]\n"), r.stderr);
});

test("--drop: a task's latest run, ended in any state, closed --abandoned or not, is dropped; again prints the same", async (t) => {
  const f = factory(t);
  const cases: [string, Partial<RunRecord>, string][] = [
    ["r0051", { task: "1", state: "done", reason: "success" }, "done"],
    ["r0052", { task: "2", state: "failed", reason: "worker-exit" }, "failed"],
    ["r0053", { task: "3", state: "stopped" }, "stopped"],
    ["r0054", { task: "4", state: "stopped-limit", handled: "abandoned" }, "stopped-limit"],
    ["r0059", { task: "5", state: "done" }, "done"],
  ];
  for (const [id, fields, state] of cases) {
    const before = put(f, rec(id, fields));
    const task = fields.task ?? "";
    const r = await drop(f, id);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `run ${id}: ${state}, handled: dropped (T${task})\n`);
    assert.deepEqual(record(f, id), { ...before, handled: "dropped" });
    const again = await drop(f, id);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(again.stdout, r.stdout);
    assert.deepEqual(record(f, id), { ...before, handled: "dropped" });
  }

  // A running record whose runner is gone becomes failed, runner-gone, then dropped.
  const gone = put(f, rec("r0060", { task: "6", state: "running" }));
  const r = await drop(f, "r0060");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, "run r0060: failed, handled: dropped (T6)\n");
  assert.deepEqual(record(f, "r0060"), { ...gone, state: "failed", reason: "runner-gone", handled: "dropped" });
});

test("--drop refuses, writing nothing: unknown-run, bad-run-record, not-a-task, run-live, already-handled, not-latest", async (t) => {
  const f = factory(t);
  await refused(f, "r0099", "unknown-run");

  mkdirSync(runDir(f, "r0010"), { recursive: true });
  writeFileSync(join(runDir(f, "r0010"), "run.json"), "{ not json");
  await refused(f, "r0010", "bad-run-record");
  mkdirSync(runDir(f, "r0011"), { recursive: true });
  writeStatus(runDir(f, "r0011"), { ...rec("r0011"), id: "r0012" });
  await refused(f, "r0011", "bad-run-record");
  put(f, rec("r0013", { base: "main" }));
  await refused(f, "r0013", "bad-run-record");
  // Another run's record that can't be read: the task's latest run can't be told.
  put(f, rec("r0014", { task: "4" }));
  await refused(f, "r0014", "bad-run-record");
  for (const id of ["r0010", "r0011", "r0013"]) writeStatus(runDir(f, id), rec(id, { task: "1" }));

  const noTask = rec("r0020");
  delete noTask.task;
  put(f, noTask);
  put(f, rec("r0021", { task: "F1" }));
  put(f, rec("r0022", { task: "suite" }));
  for (const id of ["r0020", "r0021", "r0022"]) await refused(f, id, "not-a-task");

  put(f, rec("r0030", { task: "3", state: "running", pid: process.pid }));
  await refused(f, "r0030", "run-live");
  put(f, rec("r0031", { task: "3", state: "failed" }));
  const stray = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    env: { PATH: "/usr/bin:/bin", FACTORY_RUN: `${PROJECT}.r0031` },
    stdio: "ignore",
  });
  t.after(() => stray.kill("SIGKILL"));
  await new Promise((resolve) => stray.once("spawn", resolve));
  await refused(f, "r0031", "run-live", /1 process\(es\) carry the run's marker/);
  stray.kill("SIGKILL");
  await new Promise((resolve) => stray.once("exit", resolve));

  // A run closed --replaced-by says so, and nothing the code doesn't check (code M8).
  put(f, rec("r0057", { state: "failed", handled: "replaced-by r0058" }));
  put(f, rec("r0058", { state: "failed" }));
  await refused(f, "r0057", "already-handled", /^factory-run: already-handled: run r0057 is already closed as replaced-by r0058\n$/);
  // An earlier fix round: the later round is the latest.
  writeStatus(runDir(f, "r0057"), rec("r0057", { state: "done" }));
  await refused(f, "r0057", "not-latest", /^factory-run: not-latest: r0057 is not T5's latest run; drop r0058\n$/);
  // A builder whose task's review at the head ran after it: the review is the latest, of any role.
  put(f, rec("r0059", { role: "task-reviewer", kind: "reviewer", commits: false }));
  for (const id of ["r0057", "r0058"]) {
    await refused(f, id, "not-latest", new RegExp(`^factory-run: not-latest: ${id} is not T5's latest run; drop r0059\\n$`));
  }
  // Another work's run of the same task number is not this task's.
  put(f, rec("r0060", { work: "other" }));
  const ok = await drop(f, "r0059");
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout, "run r0059: done, handled: dropped (T5)\n");
});

test("--drop empties the run temp first, then records; scrub-incomplete records nothing", { skip: process.platform !== "darwin" }, async (t) => {
  const f = factory(t);
  const tmp = copilotLeftover(f, "r0059", { state: "failed" });
  t.after(() => {
    if (existsSync(dirname(tmp))) chmodSync(dirname(tmp), 0o700);
  });
  chmodSync(dirname(tmp), 0o500);
  let stuck: Ran;
  try {
    stuck = await drop(f, "r0059");
  } finally {
    chmodSync(dirname(tmp), 0o700);
  }
  assert.equal(stuck.code, 65, stuck.stderr);
  assert.match(stuck.stderr, /^factory-run: scrub-incomplete: .*nothing was recorded/);
  assert.equal(stuck.stdout, "");
  assert.equal(record(f, "r0059").handled, undefined);
  assert.equal(readFileSync(join(tmp, "copilot-home/config.json"), "utf8"), `${SYNTHETIC_TOKEN}\n`);

  const r = await drop(f, "r0059");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `scrubbed ${join(tmp, "copilot-home")}\nrun r0059: failed, handled: dropped (T5)\n`);
  assert.deepEqual(readdirSync(tmp), []);
  assert.equal(record(f, "r0059").handled, "dropped");
});

test("--close --abandoned is unchanged: on a done run it only empties a run temp left, else refuses run-done", { skip: process.platform !== "darwin" }, async (t) => {
  const f = factory(t);
  const tmp = copilotLeftover(f, "r0059", { state: "done", reason: "success" });
  const before = json(f, "r0059");
  const r = await runArgv(f, ["--close", "r0059", "--abandoned"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, `scrubbed ${join(tmp, "copilot-home")}\nrun r0059: done (success), handled: -\n`);
  assert.equal(json(f, "r0059"), before);
  const again = await runArgv(f, ["--close", "r0059", "--abandoned"]);
  assert.equal(again.code, 65);
  assert.match(again.stderr, /^factory-run: run-done: /);
  assert.equal(json(f, "r0059"), before);
});

test("--drop: --tasks then shows the task dropped", async (t) => {
  const f = factory(t);
  const genv = gitEnv(f.home);
  const git = (...args: string[]): string => runOk("git", ["-C", f.repo, ...args], { env: genv }).stdout.trim();
  const plan = "# Unitconv\n\n## Milestone 1: units\n\n### Task 5: length\n### Task 6: mass\n";
  mkdirSync(join(f.repo, "docs/plans"), { recursive: true });
  writeFileSync(join(f.repo, "docs/plans/unitconv.md"), plan);
  git("add", "docs/plans/unitconv.md");
  git("commit", "-q", "-m", "the plan");
  mkdirSync(join(f.workspace, "proposals/unitconv"), { recursive: true });
  writeFileSync(join(f.workspace, "proposals/unitconv/plan-v1.md"), plan);
  writeFileSync(join(f.workspace, "proposals/unitconv/STATUS.md"), "plan-v1: promoted 0a1b2c3\n");
  git("branch", "work/unitconv", "main");
  const integration = join(f.worktreesRoot, PROJECT, "integration");
  mkdirSync(dirname(integration), { recursive: true });
  git("worktree", "add", "-q", integration, "work/unitconv");
  const main = git("rev-parse", "main");
  put(f, rec("r0058", { base: main, state: "failed" }));
  put(f, rec("r0059", { base: main, role: "task-reviewer", kind: "reviewer", commits: false }));
  assert.match((await runArgv(f, ["--tasks", "unitconv"])).stdout, /^task 5 ended$/m);
  const r = await drop(f, "r0059");
  assert.equal(r.code, 0, r.stderr);
  const listed = await runArgv(f, ["--tasks", "unitconv"]);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /^task 5 dropped$/m);
});
