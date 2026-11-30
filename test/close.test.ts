import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { factoryRun } from "../src/run/main.ts";
import { parseCloseArgs, parseFactoryRunArgs, parseLeftoversArgs, parseStopArgs } from "../src/run/args.ts";
import { runMayLive } from "../src/run/control.ts";
import { markerGone, toolHook } from "../src/run/clone.ts";
import type { RunIo } from "../src/run/main.ts";
import { liveRuns, readRun, runnerLiveness, writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { alive, factory, PROJECT, record, runDir, runIn, sink, SYNTHETIC_TOKEN } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { tempDir } from "./helpers/tmp.ts";
import { aclOf, addAcl, noAclClears, unlockTree } from "./helpers/acl.ts";

function throwsCode(fn: () => unknown, code: string, exitCode: number): void {
  assert.throws(fn, (e: unknown) => e instanceof FactoryError && e.code === code && e.exitCode === exitCode);
}

/** A pid that no process has now: one of a process that has exited. */
function deadPid(): number {
  const pid = spawnSync("/usr/bin/true").pid;
  assert.ok(pid !== undefined && pid > 1 && !alive(pid));
  return pid;
}

/** A time before this process started: a record of a run whose runner had this pid before it was reused. */
function beforeThisProcess(): string {
  return new Date(Date.now() - process.uptime() * 1000 - 3_600_000).toISOString();
}

function rec(id: string, fields: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    role: "builder",
    kind: "builder",
    model: "opus",
    effort: "high",
    base: "0".repeat(40),
    branch: `factory/${id}`,
    clone: `/nowhere/${id}`,
    startedAt: new Date().toISOString(),
    pid: process.pid,
    state: "running",
    fetched: false,
    integrity: [],
    ...fields,
  };
}

function put(runsDir: string, r: RunRecord): void {
  mkdirSync(join(runsDir, r.id), { recursive: true });
  writeStatus(join(runsDir, r.id), r);
}

/** `factory-run --close <id> <extra>` in this process, from the workspace. */
async function close(f: Factory, id: string, extra: string[]): Promise<Ran> {
  return runArgv(f, ["--close", id, ...extra]);
}

/** `factory-run <argv>` in this process, from the workspace, with `io` over the test's. */
async function runArgv(f: Factory, argv: string[], io: Partial<RunIo> = {}): Promise<Ran> {
  const out = sink();
  const err = sink();
  const code = await factoryRun(argv, {
    env: f.env,
    cwd: f.workspace,
    stdout: out.stream,
    stderr: err.stream,
    ...io,
  });
  return { code, stdout: out.text(), stderr: err.text() };
}

test("runnerLiveness: the pid exists and its process started no later than the run", () => {
  assert.equal(runnerLiveness(process.pid, new Date().toISOString()), "alive");
  // The same pid, but the run started before this process did: the pid was reused.
  assert.equal(runnerLiveness(process.pid, beforeThisProcess()), "gone");
  assert.equal(runnerLiveness(deadPid(), new Date().toISOString()), "gone");
  // A start that can't be read can't show the process is another's.
  assert.equal(runnerLiveness(process.pid, "yesterday"), "unverified");
});

test("liveRuns: a reused pid no longer counts as the run's runner", (t) => {
  const runsDir = tempDir(t);
  put(runsDir, rec("r0001", { startedAt: beforeThisProcess() }));
  put(runsDir, rec("r0002"));
  put(runsDir, rec("r0003", { pid: deadPid() }));
  put(runsDir, rec("r0004", { startedAt: "not a time" }));
  // An unverified runner counts, so the cap fails closed.
  assert.deepEqual(liveRuns(runsDir).map((r) => r.id), ["r0002", "r0004"]);
});

test("the cap: a running record whose pid a later process reused doesn't block a run", async (t) => {
  const f = factory(t, { commit: { path: "work.txt", content: "w\n" } }, { lines: ["parallel.builders: 1"] });
  put(join(f.workspace, "runs"), rec("r0001", { startedAt: beforeThisProcess() }));
  const r = await runIn(f, "builder");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(record(f, "r0002").state, "done");
  // While a live one still does.
  put(join(f.workspace, "runs"), rec("r0003"));
  const capped = await runIn(f, "builder");
  assert.equal(capped.code, 75, capped.stderr);
  assert.match(capped.stderr, /parallel-cap/);
});

test("parseCloseArgs: one run, and exactly one of --replaced-by and --abandoned", () => {
  assert.deepEqual(parseCloseArgs(["--close", "r0003", "--abandoned"], "/ws"), {
    close: "r0003",
    abandoned: true,
    workspace: "/ws",
  });
  const replaced = parseCloseArgs(["--close", "r0003", "--replaced-by", "r0004", "--workspace", "w"], "/ws");
  assert.deepEqual(replaced, { close: "r0003", replacedBy: "r0004", abandoned: false, workspace: "/ws/w" });
  for (const argv of [
    ["--close", "r0003"],
    ["--close", "r0003", "--abandoned", "--replaced-by", "r0004"],
    ["--close", "r0003", "--replaced-by", "r0003"],
    ["--close", "3", "--abandoned"],
    ["--close", "r0003", "--replaced-by", "next"],
    ["--close", "r0003", "--abandoned", "builder"],
    ["--close", "r0003", "--abandoned", "--brief", "b.md"],
  ]) {
    throwsCode(() => parseCloseArgs(argv, "/ws"), "usage", 64);
  }
  assert.equal("close" in parseFactoryRunArgs(["--close", "r0003", "--abandoned"], "/ws"), true);
  assert.equal("role" in parseFactoryRunArgs(["builder", "--brief", "b.md", "--base", "main"], "/ws"), true);
});

test("--close refuses a live run, by its runner and by the run's marker, and changes nothing", async (t) => {
  const f = factory(t);
  const runsDir = join(f.workspace, "runs");
  put(runsDir, rec("r0001"));
  const live = await close(f, "r0001", ["--abandoned"]);
  assert.equal(live.code, 65, live.stderr);
  assert.match(live.stderr, /^factory-run: run-live: /);
  assert.equal(record(f, "r0001").state, "running");
  assert.equal(record(f, "r0001").handled, undefined);

  // A runner gone, but a process of the run lives on: it carries the run's marker.
  put(runsDir, rec("r0002", { state: "failed", reason: "worker-alive", pid: deadPid() }));
  const stray = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    env: { PATH: "/usr/bin:/bin", FACTORY_RUN: `${PROJECT}.r0002` },
    stdio: "ignore",
  });
  t.after(() => stray.kill("SIGKILL"));
  await new Promise((resolve) => stray.once("spawn", resolve));
  const marked = await close(f, "r0002", ["--abandoned"]);
  assert.equal(marked.code, 65, marked.stderr);
  assert.match(marked.stderr, /run-live: 1 process\(es\) carry the run's marker/);
  assert.equal(record(f, "r0002").handled, undefined);
  stray.kill("SIGKILL");
  await new Promise((resolve) => stray.once("exit", resolve));
  const after = await close(f, "r0002", ["--abandoned"]);
  assert.equal(after.code, 0, after.stderr);
});

test("--close: a dead running record becomes failed runner-gone, and a closed run is marked handled", async (t) => {
  const f = factory(t);
  const runsDir = join(f.workspace, "runs");
  const pid = deadPid();
  put(runsDir, rec("r0001", { pid }));
  put(runsDir, rec("r0002", { state: "running" }));
  const r = await close(f, "r0001", ["--replaced-by", "r0002"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, "run r0001: failed (runner-gone), handled: replaced-by r0002\n");
  const closed = record(f, "r0001");
  assert.equal(closed.state, "failed");
  assert.equal(closed.reason, "runner-gone");
  assert.equal(closed.handled, "replaced-by r0002");
  assert.equal(readFileSync(join(runDir(f, "r0001"), "status"), "utf8"), `failed builder ${pid} -\n`);

  // The same pid reused by a process that started after the run: the runner is gone too.
  put(runsDir, rec("r0003", { startedAt: beforeThisProcess() }));
  const reused = await close(f, "r0003", ["--abandoned"]);
  assert.equal(reused.code, 0, reused.stderr);
  assert.equal(record(f, "r0003").reason, "runner-gone");

  for (const [id, state] of [
    ["r0004", "stopped"],
    ["r0005", "stopped-limit"],
    ["r0006", "failed"],
  ] as const) {
    const before = rec(id, { state, reason: "usage-limit", pid: deadPid() });
    put(runsDir, before);
    const ended = await close(f, id, ["--abandoned"]);
    assert.equal(ended.code, 0, ended.stderr);
    assert.equal(ended.stdout, `run ${id}: ${state} (usage-limit), handled: abandoned\n`);
    assert.deepEqual(record(f, id), { ...before, handled: "abandoned" });
  }

  // Closing it the same way again is a no-op; another way is refused.
  const again = await close(f, "r0004", ["--abandoned"]);
  assert.equal(again.code, 0, again.stderr);
  const other = await close(f, "r0004", ["--replaced-by", "r0002"]);
  assert.equal(other.code, 65);
  assert.match(other.stderr, /^factory-run: already-handled: /);
  assert.equal(record(f, "r0004").handled, "abandoned");
});

test("--close refuses a done run, an unknown run and an unknown replacement", async (t) => {
  const f = factory(t);
  const runsDir = join(f.workspace, "runs");
  put(runsDir, rec("r0001", { state: "done", pid: deadPid() }));
  put(runsDir, rec("r0002", { state: "failed", pid: deadPid() }));
  const done = await close(f, "r0001", ["--abandoned"]);
  assert.equal(done.code, 65);
  assert.match(done.stderr, /^factory-run: run-done: /);
  const unknown = await close(f, "r0009", ["--abandoned"]);
  assert.equal(unknown.code, 65);
  assert.match(unknown.stderr, /^factory-run: unknown-run: /);
  const noReplacement = await close(f, "r0002", ["--replaced-by", "r0009"]);
  assert.equal(noReplacement.code, 65);
  assert.match(noReplacement.stderr, /^factory-run: unknown-run: /);
  assert.equal(readRun(runDir(f, "r0002")).handled, undefined);
  const usage = await close(f, "r0002", []);
  assert.equal(usage.code, 64);
  assert.match(usage.stderr, /usage: factory-run/);
});

test("parseStopArgs and parseLeftoversArgs: each stands alone, with only --workspace", () => {
  assert.deepEqual(parseStopArgs(["--stop", "r0003"], "/ws"), { stop: "r0003", workspace: "/ws" });
  assert.deepEqual(parseStopArgs(["--stop=r0003", "--workspace", "w"], "/ws"), { stop: "r0003", workspace: "/ws/w" });
  assert.deepEqual(parseLeftoversArgs(["--leftovers"], "/ws"), { leftovers: true, workspace: "/ws" });
  for (const argv of [
    ["--stop"],
    ["--stop", "3"],
    ["--stop", "r0003", "--abandoned"],
    ["--stop", "r0003", "--leftovers"],
    ["--stop", "r0003", "builder"],
    ["--stop", "r0003", "--keep"],
  ]) {
    throwsCode(() => parseStopArgs(argv, "/ws"), "usage", 64);
  }
  for (const argv of [["--leftovers", "r0003"], ["--leftovers", "--keep"], ["--leftovers=yes"]]) {
    throwsCode(() => parseLeftoversArgs(argv, "/ws"), "usage", 64);
  }
  assert.deepEqual(parseFactoryRunArgs(["--stop", "r0003"], "/ws"), { stop: "r0003", workspace: "/ws" });
  assert.deepEqual(parseFactoryRunArgs(["--leftovers"], "/ws"), { leftovers: true, workspace: "/ws" });
  throwsCode(() => parseFactoryRunArgs(["--close", "r0003", "--abandoned", "--stop", "r0003"], "/ws"), "usage", 64);
});

test("runMayLive: a running record whose runner isn't shown gone, or a process with the run's marker", async (t) => {
  assert.equal(runMayLive(rec("r0001"), PROJECT), true);
  assert.equal(runMayLive(rec("r0001", { startedAt: "not a time" }), PROJECT), true);
  assert.equal(runMayLive(rec("r0001", { pid: deadPid() }), PROJECT), false);
  assert.equal(runMayLive(rec("r0001", { startedAt: beforeThisProcess() }), PROJECT), false);
  assert.equal(runMayLive(rec("r0002", { state: "failed", pid: deadPid() }), PROJECT), false);
  const stray = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    env: { PATH: "/usr/bin:/bin", FACTORY_RUN: `${PROJECT}.r0002` },
    stdio: "ignore",
  });
  t.after(() => stray.kill("SIGKILL"));
  await new Promise((resolve) => stray.once("spawn", resolve));
  assert.equal(runMayLive(rec("r0002", { state: "failed", pid: deadPid() }), PROJECT), true);
});

test("--stop never signals a pid that may be another process's: unverified and gone refuse run-not-live", async (t) => {
  const f = factory(t);
  const runsDir = join(f.workspace, "runs");
  // A process the runner's pid could now name: it must outlive every refusal below.
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  t.after(() => other.kill("SIGKILL"));
  await new Promise((resolve) => other.once("spawn", resolve));
  assert.ok(other.pid !== undefined);
  put(runsDir, rec("r0001", { pid: other.pid, startedAt: "not a time" }));
  put(runsDir, rec("r0002", { pid: other.pid, startedAt: beforeThisProcess() }));
  put(runsDir, rec("r0003", { pid: deadPid() }));
  const unverified = await runArgv(f, ["--stop", "r0001"]);
  assert.equal(unverified.code, 65, unverified.stderr);
  assert.match(unverified.stderr, /^factory-run: run-not-live: .*can't be shown to be its runner/);
  for (const id of ["r0002", "r0003"]) {
    const gone = await runArgv(f, ["--stop", id]);
    assert.equal(gone.code, 65, gone.stderr);
    assert.match(gone.stderr, /^factory-run: run-not-live: .*is gone/);
    assert.equal(gone.stdout, "");
  }
  assert.equal(alive(other.pid), true, "no signal was sent");
  assert.equal(record(f, "r0001").state, "running", "a refusal changes no record");
});

test("without the reap's proof nothing is scrubbed, until --close; --leftovers flags it meanwhile", { skip: process.platform !== "darwin" }, async (t) => {
  const f = factory(t);
  const runsDir = join(f.workspace, "runs");
  // A Copilot run whose runner was killed during its login: the orphaned login wrote the token after.
  const tmp = `${f.clone("r0001")}.tmp`;
  for (const dir of [f.clone("r0001"), join(tmp, "copilot-home/tmp"), join(tmp, "copilot-cache"), join(tmp, "npm-cache")]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(tmp, "copilot-home/config.json"), `${SYNTHETIC_TOKEN}\n`);
  writeFileSync(join(tmp, "npm-cache/copy"), `${SYNTHETIC_TOKEN}\n`);
  put(runsDir, rec("r0001", { engine: "copilot", pid: deadPid(), clone: f.clone("r0001") }));
  // A Claude run's kept run temp: its engine scrubs nothing.
  mkdirSync(`${f.clone("r0002")}.tmp/cache`, { recursive: true });
  put(runsDir, rec("r0002", { engine: "claude", state: "failed", pid: deadPid(), clone: f.clone("r0002") }));

  const stray = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    env: { PATH: "/usr/bin:/bin", FACTORY_RUN: `${PROJECT}.r0001` },
    stdio: "ignore",
  });
  t.after(() => stray.kill("SIGKILL"));
  await new Promise((resolve) => stray.once("spawn", resolve));
  const live = await close(f, "r0001", ["--abandoned"]);
  assert.equal(live.code, 65, live.stderr);
  assert.match(live.stderr, /run-live/);
  assert.equal(readFileSync(join(tmp, "copilot-home/config.json"), "utf8"), `${SYNTHETIC_TOKEN}\n`, "scrubbed while a process of the run lives");
  const left = await runArgv(f, ["--leftovers"]);
  assert.equal(left.code, 0, left.stderr);
  assert.ok(left.stdout.includes("clone r0001 running unscrubbed\n"), left.stdout);
  assert.ok(left.stdout.includes("clone r0002 failed\n"), left.stdout);

  stray.kill("SIGKILL");
  await new Promise((resolve) => stray.once("exit", resolve));
  const closed = await close(f, "r0001", ["--abandoned"]);
  assert.equal(closed.code, 0, closed.stderr);
  assert.ok(closed.stdout.includes(`scrubbed ${join(tmp, "copilot-home")}\nscrubbed ${join(tmp, "copilot-cache")}\n`), closed.stdout);
  assert.ok(closed.stdout.endsWith("run r0001: failed (runner-gone), handled: abandoned\n"), closed.stdout);
  assert.deepEqual(readdirSync(tmp), []);
  const after = await runArgv(f, ["--leftovers"]);
  assert.ok(after.stdout.includes("clone r0001 failed abandoned\n"), after.stdout);

  const claude = await close(f, "r0002", ["--abandoned"]);
  assert.equal(claude.code, 0, claude.stderr);
  assert.doesNotMatch(claude.stdout, /scrubbed/);
  assert.ok(existsSync(`${f.clone("r0002")}.tmp/cache`));
});

/** Mode 0700 again on a folder a test shut, if it is still there. */
function restoreMode(path: string): void {
  if (existsSync(path)) chmodSync(path, 0o700);
}

/** A Copilot run `id` whose runner is gone, its run temp holding the login's token; returns the run temp. */
function copilotLeftover(f: Factory, id: string, fields: Partial<RunRecord> = {}): string {
  const tmp = `${f.clone(id)}.tmp`;
  mkdirSync(join(tmp, "copilot-home"), { recursive: true });
  mkdirSync(f.clone(id), { recursive: true });
  writeFileSync(join(tmp, "copilot-home/config.json"), `${SYNTHETIC_TOKEN}\n`);
  put(join(f.workspace, "runs"), rec(id, { engine: "copilot", pid: deadPid(), clone: f.clone(id), ...fields }));
  return tmp;
}

/** A process carrying run `id`'s marker, killed after the test. */
async function marked(t: { after: (fn: () => void) => void }, id: string): Promise<ReturnType<typeof spawn>> {
  const stray = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    env: { PATH: "/usr/bin:/bin", FACTORY_RUN: `${PROJECT}.${id}` },
    stdio: "ignore",
  });
  t.after(() => stray.kill("SIGKILL"));
  await new Promise((resolve) => stray.once("spawn", resolve));
  return stray;
}

test("--close never records a run whose scrub left something, and a run closed the same way is scrubbed again", { skip: process.platform !== "darwin" }, async (t) => {
  const f = factory(t);
  const tmp = copilotLeftover(f, "r0001");
  // The finally below restores the mode; this too, should the test stop between.
  t.after(() => restoreMode(dirname(tmp)));
  // The run temp can't be moved out of its folder.
  chmodSync(dirname(tmp), 0o500);
  let refused: Ran;
  try {
    refused = await close(f, "r0001", ["--abandoned"]);
  } finally {
    chmodSync(dirname(tmp), 0o700);
  }
  assert.equal(refused.code, 65, refused.stderr);
  assert.match(refused.stderr, /^factory-run: scrub-incomplete: .*scrub-failed \(EACCES\).*nothing was recorded/);
  assert.equal(refused.stdout, "");
  assert.deepEqual([record(f, "r0001").state, record(f, "r0001").handled], ["running", undefined]);
  assert.equal(readFileSync(join(tmp, "copilot-home/config.json"), "utf8"), `${SYNTHETIC_TOKEN}\n`);
  const left = await runArgv(f, ["--leftovers"]);
  assert.ok(left.stdout.includes("clone r0001 running unscrubbed\n"), left.stdout);

  const closed = await close(f, "r0001", ["--abandoned"]);
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(closed.stdout, `scrubbed ${join(tmp, "copilot-home")}\nrun r0001: failed (runner-gone), handled: abandoned\n`);

  // Then something writes there again (a process that left the group and hid its environment), under
  // a name made to forge a line of --close's: closing again the same way scrubs it, and names no entry the worker named.
  const forged = "x\nrun r0001: done (success), handled: abandoned";
  writeFileSync(join(tmp, forged), `${SYNTHETIC_TOKEN}\n`);
  mkdirSync(join(tmp, "npm-cache"));
  writeFileSync(join(tmp, "npm-cache/copy"), `${SYNTHETIC_TOKEN}\n`);
  const stray = await marked(t, "r0001");
  const live = await close(f, "r0001", ["--abandoned"]);
  assert.equal(live.code, 65, live.stderr);
  assert.match(live.stderr, /run-live/);
  assert.equal(readdirSync(tmp).length, 2, "scrubbed while a process of the run lives");
  stray.kill("SIGKILL");
  await new Promise((resolve) => stray.once("exit", resolve));
  const again = await close(f, "r0001", ["--abandoned"]);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(again.stdout, `scrubbed 2 other entries of ${tmp}\nrun r0001: failed (runner-gone), handled: abandoned\n`);
  assert.deepEqual(readdirSync(tmp), []);
  // Nothing left: the same close changes nothing, and the other way is refused.
  const idle = await close(f, "r0001", ["--abandoned"]);
  assert.equal(idle.stdout, "run r0001: failed (runner-gone), handled: abandoned\n");
  mkdirSync(runDir(f, "r0002"), { recursive: true });
  const other = await close(f, "r0001", ["--replaced-by", "r0002"]);
  assert.equal(other.code, 65, other.stderr);
  assert.match(other.stderr, /already-handled/);
});

test("--close: a marked process that appears between the liveness check and the scrub refuses run-live, and nothing is touched", { skip: process.platform !== "darwin" }, async (t) => {
  const f = factory(t);
  const tmp = copilotLeftover(f, "r0001");
  let stray: ReturnType<typeof spawn> | undefined;
  t.after(() => stray?.kill("SIGKILL"));
  const before = record(f, "r0001");
  // The liveness check found none; a marked process starts just before the scrub's own check.
  const raced = await runArgv(f, ["--close", "r0001", "--abandoned"], {
    markerGone: (runId) => {
      stray = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
        env: { PATH: "/usr/bin:/bin", FACTORY_RUN: runId },
        stdio: "ignore",
      });
      return markerGone(runId);
    },
  });
  assert.equal(raced.code, 65, raced.stderr);
  assert.match(raced.stderr, /^factory-run: run-live: a process carries run r0001's marker/);
  assert.equal(raced.stdout, "");
  assert.deepEqual(record(f, "r0001"), before);
  assert.deepEqual(readdirSync(tmp), ["copilot-home"]);
  assert.equal(readFileSync(join(tmp, "copilot-home/config.json"), "utf8"), `${SYNTHETIC_TOKEN}\n`);
});

test("--close of a run with an entry whose ACL no stock tool clears: refused, naming it by its path in the run temp, escaped, with a command that names only its aside folder; once dealt with, closed", { skip: process.platform !== "darwin" }, async (t) => {
  // Registered before the folders are made (hooks run in order).
  const locked: string[] = [];
  t.after(() => locked.forEach(unlockAll));
  const f = factory(t);
  locked.push(dirname(f.clone("r0001")));
  const tmp = copilotLeftover(f, "r0001");
  const name = "copy\nrun r0001: failed (runner-gone), handled: abandoned";
  writeFileSync(join(tmp, "copilot-home", name), `${SYNTHETIC_TOKEN}\n`);
  addAcl(join(tmp, "copilot-home", name), "everyone deny delete");
  noAclClears(t);
  const refused = await close(f, "r0001", ["--abandoned"]);
  toolHook.before = undefined;
  assert.equal(refused.code, 65, refused.stderr);
  assert.match(
    refused.stderr,
    /^factory-run: scrub-incomplete: run r0001's scrub could not remove what is left in \S+\.runner \(scrub-failed \(acl-not-cleared\): the entry named "copilot-home\/copy\\nrun r0001: failed \(runner-gone\), handled: abandoned" \(a name to read, never to run\) is stuck in the folder it was moved aside into \(needs: \/usr\/bin\/sudo \/bin\/rm -rf '\S+\.runner\/scrub-\d+-\d+-0'\)\): nothing was recorded/,
  );
  assert.equal(refused.stderr.split("\n").length, 2, "a name the worker chose was printed raw");
  assert.equal(refused.stdout, "");
  assert.equal(record(f, "r0001").handled, undefined);
  assert.deepEqual(readdirSync(tmp), []);

  // The owner clears its ACL: the next close removes it.
  unlockAll(`${f.clone("r0001")}.runner`);
  const closed = await close(f, "r0001", ["--abandoned"]);
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(closed.stdout, "run r0001: failed (runner-gone), handled: abandoned\n");
  assert.deepEqual(readdirSync(tmp), []);
});

/** A done Copilot run `id` whose clone and run temp are gone, its runner-only folder holding `aside` (a `scrub-*` or `remove-*`) with a token copy; returns the runner-only folder. */
function doneWithAside(f: Factory, id: string, aside: string): string {
  const runner = `${f.clone(id)}.runner`;
  mkdirSync(join(runner, aside), { recursive: true });
  writeFileSync(join(runner, aside, "copy"), `${SYNTHETIC_TOKEN}\n`);
  put(join(f.workspace, "runs"), rec(id, { engine: "copilot", state: "done", reason: "success", pid: deadPid(), clone: f.clone(id) }));
  return runner;
}

/** Clears every user flag and ACL a test set under `dir`, never following a link, and gives its folders mode 0700. */
const unlockAll = unlockTree;

test("--close of a done run with no run temp left but a scrub-* aside: refused while it can't be removed, naming where, then scrubbed", { skip: process.platform !== "darwin" }, async (t) => {
  // Registered before the folders are made (hooks run in order); the finally below restores the mode too.
  const locked: string[] = [];
  t.after(() => locked.forEach(unlockAll));
  const f = factory(t);
  const runner = `${f.clone("r0001")}.runner`;
  locked.push(runner);
  doneWithAside(f, "r0001", "scrub-1-2-0");
  const left = await runArgv(f, ["--leftovers"]);
  assert.ok(left.stdout.includes("clone r0001 done unscrubbed\n"), left.stdout);
  chmodSync(runner, 0o500);
  let refused: Ran;
  try {
    refused = await close(f, "r0001", ["--abandoned"]);
  } finally {
    chmodSync(runner, 0o700);
  }
  assert.equal(refused.code, 65, refused.stderr);
  assert.match(refused.stderr, /^factory-run: scrub-incomplete: run r0001's scrub could not remove what is left in \S+\.runner \(scrub-failed \(remove-failed\)\)/);
  assert.ok(!refused.stderr.includes(".tmp"), "it named the run temp, which is gone");
  assert.ok(existsSync(join(runner, "scrub-1-2-0")), "the aside is gone");
  const shut = await runArgv(f, ["--leftovers"]);
  assert.ok(shut.stdout.includes("clone r0001 done unscrubbed\n"), shut.stdout);
  const closed = await close(f, "r0001", ["--abandoned"]);
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(closed.stdout, "run r0001: done (success), handled: -\n");
  assert.equal(existsSync(runner), false);
  const again = await close(f, "r0001", ["--abandoned"]);
  assert.equal(again.code, 65, again.stderr);
  assert.match(again.stderr, /run-done/);
});

test("--close of a done run scrubs what a failed removal left aside (remove-*), its ACL cleared", { skip: process.platform !== "darwin" }, async (t) => {
  const locked: string[] = [];
  t.after(() => locked.forEach(unlockAll));
  const f = factory(t);
  const runner = `${f.clone("r0001")}.runner`;
  locked.push(runner);
  doneWithAside(f, "r0001", "remove-1-2-1");
  spawnSync("/bin/chmod", ["+a", "everyone deny delete", join(runner, "remove-1-2-1/copy")]);
  spawnSync("/bin/chmod", ["+a", "everyone deny delete_child", join(runner, "remove-1-2-1")]);
  const left = await runArgv(f, ["--leftovers"]);
  assert.ok(left.stdout.includes("clone r0001 done unscrubbed\n"), left.stdout);
  const closed = await close(f, "r0001", ["--abandoned"]);
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(closed.stdout, "run r0001: done (success), handled: -\n");
  assert.equal(existsSync(runner), false);
});

// An ACL a worker of a kept run left on a top-level entry of its run temp: `deny readattr` refuses
// even the lstat, and `deny delete` on a folder refuses its rename out.
for (const lock of [
  { name: "deny readattr on a top-level file", entry: "copy", folder: false, acl: "everyone deny readattr" },
  { name: "deny readattr on a top-level folder", entry: "d", folder: true, acl: "everyone deny readattr" },
  { name: "deny delete on a top-level folder", entry: "d", folder: true, acl: "everyone deny delete" },
]) {
  test(`--close of a kept run whose run temp holds a token copy behind ${lock.name}: the ACL is cleared and nothing is left`, { skip: process.platform !== "darwin" }, async (t) => {
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAll));
    const f = factory(t);
    const tmp = copilotLeftover(f, "r0001");
    locked.push(tmp);
    const entry = join(tmp, lock.entry);
    if (lock.folder) {
      mkdirSync(entry);
      writeFileSync(join(entry, "copy"), `${SYNTHETIC_TOKEN}\n`);
    } else {
      writeFileSync(entry, `${SYNTHETIC_TOKEN}\n`);
    }
    addAcl(entry, lock.acl);
    if (lock.acl.endsWith("readattr")) assert.throws(() => lstatSync(entry), { code: "EACCES" });
    else assert.match(aclOf(entry), /group:everyone deny delete/);
    const closed = await close(f, "r0001", ["--abandoned"]);
    assert.equal(closed.code, 0, closed.stderr);
    assert.ok(closed.stdout.endsWith("run r0001: failed (runner-gone), handled: abandoned\n"), closed.stdout);
    assert.deepEqual(readdirSync(tmp), [], "a token copy is left");
    assert.equal(existsSync(`${f.clone("r0001")}.runner`), false, "a token copy is left aside");
  });
}

test("--close never succeeds when something is left aside after its scrub said no problem", { skip: process.platform !== "darwin" }, async (t) => {
  const f = factory(t);
  const runner = doneWithAside(f, "r0001", "scrub-1-2-0");
  // A hidden process writes a new aside once the scrub has run: only the last look can see it.
  const raced = await runArgv(f, ["--close", "r0001", "--abandoned"], {
    faultAt: (at) => {
      if (at !== "close-scrubbed") return;
      mkdirSync(join(runner, "scrub-9-9-0"), { recursive: true });
      writeFileSync(join(runner, "scrub-9-9-0/copy"), `${SYNTHETIC_TOKEN}\n`);
    },
  });
  assert.equal(raced.code, 65, raced.stderr);
  assert.match(raced.stderr, /^factory-run: scrub-incomplete: run r0001's scrub could not remove what is left in \S+\.runner \(entries are left\)/);
  assert.equal(raced.stdout, "");
  const closed = await close(f, "r0001", ["--abandoned"]);
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(existsSync(runner), false);
});

test("--leftovers flags any non-empty run temp of an engine that scrubs, a scrub-* left beside the clone, and one it can't look at", { skip: process.platform !== "darwin" }, async (t) => {
  const f = factory(t);
  const runsDir = join(f.workspace, "runs");
  const put2 = (id: string, engine: string): string => {
    mkdirSync(f.clone(id), { recursive: true });
    put(runsDir, rec(id, { engine, state: "failed", pid: deadPid(), clone: f.clone(id) }));
    return `${f.clone(id)}.tmp`;
  };
  const npm = put2("r0001", "copilot");
  mkdirSync(join(npm, "npm-cache"), { recursive: true });
  writeFileSync(join(npm, "npm-cache/copy"), `${SYNTHETIC_TOKEN}\n`);
  mkdirSync(put2("r0002", "copilot"));
  mkdirSync(join(`${f.clone("r0002")}.runner`, "scrub-1-2-0"), { recursive: true });
  writeFileSync(put2("r0003", "copilot"), "not a folder");
  const shut = put2("r0004", "copilot");
  mkdirSync(join(shut, "copilot-home"), { recursive: true });
  const runner = `${f.clone("r0005")}.runner`;
  mkdirSync(put2("r0005", "copilot"));
  mkdirSync(join(runner, "clone"), { recursive: true });
  const claude = put2("r0006", "claude");
  mkdirSync(join(claude, "cache"), { recursive: true });
  t.after(() => {
    restoreMode(shut);
    restoreMode(runner);
  });
  chmodSync(shut, 0o000);
  let left: Ran;
  try {
    left = await runArgv(f, ["--leftovers"]);
  } finally {
    chmodSync(shut, 0o700);
  }
  assert.equal(left.code, 0, left.stderr);
  for (const line of ["r0001 failed unscrubbed", "r0002 failed unscrubbed", "r0003 failed unscrubbed", "r0004 failed unscrubbed", "r0005 failed", "r0006 failed"]) {
    assert.ok(left.stdout.includes(`clone ${line}\n`), `${line}: ${left.stdout}`);
  }
  // A runner-only folder that can't be read counts too.
  chmodSync(runner, 0o000);
  let shutRunner: Ran;
  try {
    shutRunner = await runArgv(f, ["--leftovers"]);
  } finally {
    chmodSync(runner, 0o700);
  }
  assert.ok(shutRunner.stdout.includes("clone r0005 failed unscrubbed\n"), shutRunner.stdout);
});
