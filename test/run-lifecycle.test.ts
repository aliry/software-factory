import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { closeSync, constants, openSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { checkRegistered } from "../src/config/repo-record.ts";
import { loadConfig } from "../src/config/resolve.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { canonicalLoose, layout } from "../src/lib/paths.ts";
import { compare, mainCheckoutChanged, snapshot, WORKER_CONFIG_LIMIT } from "../src/run/integrity.ts";
import type { Snapshot } from "../src/run/integrity.ts";
import { withLock } from "../src/run/lock.ts";
import { factoryRun } from "../src/run/main.ts";
import { liveRuns, writeStatus } from "../src/run/status.ts";
import { Stopper } from "../src/run/stop.ts";
import { alive, factory, fakeRecord, hasRef, PROJECT, record, runDir, runIn, sink, until } from "./helpers/factory.ts";
import { plantRepo, recordWorkspaceRepo, registerWorkspace, writeCurrentVersion } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import type { FakeBehavior, FakeRecord } from "./helpers/fake-claude.ts";
import { gitEnv, listing, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";

/** A custom role of kind builder, whose name isn't one of the plugin's builders. */
const IOS_BUILDER_ROLE =
  "---\nname: ios-builder\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou build one iOS task.\n";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMMIT = { path: "work.txt", content: "w\n" };

/** A pid that no process has now: one of a process that has exited. */
function deadPid(): number {
  const pid = spawnSync("/usr/bin/true").pid;
  assert.ok(pid !== undefined && pid > 1 && !alive(pid));
  return pid;
}

/**
 * A factory whose fake waits for `go` (in a folder of its own, which every worker can read),
 * after its commit and report, so a test can act while the run is under way.
 */
function gated(t: TestContext, b: FakeBehavior = {}, lines: string[] = []): { f: Factory; go: string } {
  const gate = tempDir(t);
  const go = join(gate, "go");
  // A test that fails partway still lets its workers end.
  t.after(() => {
    mkdirSync(gate, { recursive: true });
    writeFileSync(go, "");
  });
  const f = factory(t, {}, { lines });
  f.env.PATH = `${installFakeClaude(t, { commit: COMMIT, ...b, waitFor: go })}:${process.env.PATH ?? ""}`;
  return { f, go };
}

/** The fake's record in run `id`'s clone, once the fake has written it (it has committed by then). */
async function fakeStarted(f: Factory, id: string): Promise<FakeRecord> {
  const file = join(f.clone(id), ".factory-output/fake-record.json");
  await until(() => existsSync(file));
  return JSON.parse(readFileSync(file, "utf8")) as FakeRecord;
}

interface Bin {
  pid: number;
  /** The runner's exit: its code (or signal), stdout and stderr, and when it came. */
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; at: number }>;
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
}

/**
 * `bin/factory-run <role> --brief <brief> --base main <extra>` as a process of its own, from the
 * workspace; with `group`, in a process group of its own (whose id is its pid), as a terminal's
 * foreground job is, so a test can signal the whole group as Ctrl-C does.
 */
function startBin(f: Factory, role: string, extra: string[] = [], group = false): Bin {
  const args = [role, "--brief", f.brief, "--base", "main", ...extra];
  const child = spawn(join(root, "bin/factory-run"), args, {
    cwd: f.workspace,
    env: f.env,
    stdio: "pipe",
    detached: group,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
  const done = new Promise<Awaited<Bin["done"]>>((resolveDone) =>
    child.once("close", (code, signal) => resolveDone({ code, signal, stdout, stderr, at: Date.now() })),
  );
  assert.ok(child.pid !== undefined);
  return { pid: child.pid, done, stdout: child.stdout, stderr: child.stderr };
}

/** Kills group `pgid` after the test, in case the test left it behind. */
function killGroupAfter(t: TestContext, pgid: number): void {
  t.after(() => {
    try {
      process.kill(-pgid, "SIGKILL");
    } catch {}
  });
}


/** The real git, found before any test puts a wrapper first on PATH. */
const REAL_GIT = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();

/**
 * A `git` put first on `f`'s PATH (the runner's, and the sandboxed steps'), which sleeps before
 * running when `<ctl>/slow-<arg>` exists for one of its arguments (its text: seconds), and first
 * makes `<ctl>/at-<arg>` (where it may write). `slow(arg, s)` and `fast(arg)` set and clear it.
 */
interface SlowGit {
  slow: (arg: string, seconds: number) => void;
  fast: (arg: string) => void;
  at: (arg: string) => boolean;
}

function slowGit(t: TestContext, f: Factory): SlowGit {
  const bin = tempDir(t);
  const ctl = tempDir(t);
  const script = [
    "#!/bin/sh",
    'for a in "$@"; do',
    `  if [ -f "${ctl}/slow-$a" ]; then`,
    // A failed redirection would end sh (in the sandbox, say), so the mark is made with touch.
    `    touch "${ctl}/at-$a" 2>/dev/null || true; sleep "$(cat "${ctl}/slow-$a")"; break`,
    "  fi",
    "done",
    `exec "${REAL_GIT}" "$@"`,
    "",
  ].join("\n");
  writeFileSync(join(bin, "git"), script);
  chmodSync(join(bin, "git"), 0o755);
  f.env.PATH = `${bin}:${f.env.PATH ?? ""}`;
  return {
    slow: (arg, sec) => writeFileSync(join(ctl, `slow-${arg}`), String(sec)),
    fast: (arg) => rmSync(join(ctl, `slow-${arg}`), { force: true }),
    at: (arg) => existsSync(join(ctl, `at-${arg}`)),
  };
}

const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("factory-run when interrupted", { skip: process.platform !== "darwin" }, () => {
  test("SIGTERM mid-run → exit 4 within 15 s, stopped, the worker gone, its commit brought back", async (t) => {
    const { f } = gated(t);
    const runner = startBin(f, "builder");
    const fake = await fakeStarted(f, "r0001");
    killGroupAfter(t, fake.pid);
    const sent = Date.now();
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.equal(r.code, 4, r.stderr);
    assert.ok(r.at - sent < 15_000, `took ${r.at - sent} ms`);
    assert.equal(alive(fake.pid), false, "the worker is gone");
    const rec = record(f, "r0001");
    assert.equal(rec.state, "stopped");
    assert.equal(rec.reason, "SIGTERM");
    assert.equal(rec.exitCode, 4);
    assert.equal(rec.fetched, true);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
    assert.equal(f.git("show", "factory/r0001:work.txt"), "w");
    assert.equal(readFileSync(join(runDir(f, "r0001"), "status"), "utf8"), `stopped builder ${runner.pid} -\n`);
    assert.match(r.stdout, /^run r0001: stopped, worker DONE, report runs\/r0001\/report\.md$/m);
    assert.equal(existsSync(f.clone("r0001")), false, "the clone is removed as after any run");
  });

  test("SIGHUP after the session's pipes are gone → still stopped, with the branch back", async (t) => {
    const { f } = gated(t);
    const runner = startBin(f, "builder");
    const fake = await fakeStarted(f, "r0001");
    killGroupAfter(t, fake.pid);
    // The session that started the runner has ended: nothing reads its stdout or stderr any more.
    runner.stdout.removeAllListeners("data");
    runner.stderr.removeAllListeners("data");
    (runner.stdout as NodeJS.ReadableStream & { destroy: () => void }).destroy();
    (runner.stderr as NodeJS.ReadableStream & { destroy: () => void }).destroy();
    process.kill(runner.pid, "SIGHUP");
    const r = await runner.done;
    assert.equal(r.code, 4);
    assert.equal(alive(fake.pid), false);
    const rec = record(f, "r0001");
    assert.equal(rec.state, "stopped");
    assert.equal(rec.reason, "SIGHUP");
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
  });

  test('SIGKILL to the runner → status still "running" with a dead pid; liveRuns excludes it', async (t) => {
    const { f } = gated(t);
    const runner = startBin(f, "builder");
    const fake = await fakeStarted(f, "r0001");
    killGroupAfter(t, fake.pid);
    process.kill(runner.pid, "SIGKILL");
    const r = await runner.done;
    assert.equal(r.signal, "SIGKILL");
    const rec = record(f, "r0001");
    assert.equal(rec.state, "running");
    assert.equal(rec.pid, runner.pid);
    assert.equal(alive(runner.pid), false);
    assert.deepEqual(liveRuns(join(f.workspace, "runs")), []);
    // The worker, in its own group, outlives a runner killed outright (see the report): end it here.
    process.kill(-fake.pid, "SIGKILL");
    await until(() => !alive(fake.pid), 5000);
  });

  test("--simulate-limit-after 1 → exit 3, reason simulated-limit, resetsAt about 60 s ahead", async (t) => {
    const { f } = gated(t);
    const started = Date.now();
    const r = await runIn(f, "builder", ["--simulate-limit-after", "1"]);
    assert.equal(r.code, 3, r.stderr);
    const rec = record(f, "r0001");
    assert.equal(rec.state, "stopped-limit");
    assert.equal(rec.reason, "simulated-limit");
    const ahead = Date.parse(rec.resetsAt ?? "") - Date.now();
    assert.ok(ahead > 45_000 && ahead <= 61_000, `resetsAt is ${ahead} ms ahead`);
    assert.ok(Date.now() - started < 15_000);
    assert.equal(alive(fakeRecord(f, "r0001").pid), false);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"), "the commit made before the stop is back");
    const status = readFileSync(join(runDir(f, "r0001"), "status"), "utf8");
    assert.match(status, /^stopped-limit builder \d+ \d{4}-\d\d-\d\dT/);
  });

  test("a worker that ends before the simulated limit keeps its own outcome", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const r = await runIn(f, "builder", ["--simulate-limit-after", "30"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").state, "done");
  });
});

describe("factory-run's time cap", { skip: process.platform !== "darwin" }, () => {
  test("a worker that hangs ends stopped, with reason timeout, exit 4, and its branch back", async (t) => {
    const { f } = gated(t, {}, ["roles.builder.timeout-minutes: 1"]);
    const r = await runIn(f, "builder", [], { minuteMs: 1500 });
    assert.equal(r.code, 4, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.exitCode], ["stopped", "timeout", 4]);
    assert.equal(rec.timeoutMinutes, 1);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
    assert.equal(f.git("show", "factory/r0001:work.txt"), "w");
    assert.equal(alive(fakeRecord(f, "r0001").pid), false, "the worker is gone");
  });

  test("a run that ends before its cap is untouched", async (t) => {
    const f = factory(t, { commit: COMMIT }, { lines: ["timeout.minutes: 1"] });
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.equal(rec.state, "done");
    assert.equal(rec.timeoutMinutes, 1);
  });
});

/** `factory-run <argv>` in this process, from the workspace, with no role: `--stop` or `--leftovers`. */
async function control(f: Factory, argv: string[]): Promise<Ran> {
  const out = sink();
  const err = sink();
  const code = await factoryRun(argv, { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream });
  return { code, stdout: out.text(), stderr: err.text() };
}

/**
 * Runs `bin/<tool> argv` from the workspace, with the profile a named pipe: the tool's `loadConfig`
 * resolves the workspace, then waits at the profile's read, and `swap` runs then, before the tool
 * reads on and checks the workspace. The pipe is removed after.
 */
async function swappedMidLoad(f: Factory, tool: string, argv: string[], swap: () => void): Promise<Ran> {
  const profile = layout({ HOME: f.home }).profileFile;
  mkdirSync(dirname(profile), { recursive: true });
  execFileSync("/usr/bin/mkfifo", [profile]);
  try {
    const child = spawn(join(root, "bin", tool), argv, { cwd: f.workspace, env: f.env, stdio: "pipe" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const closed = new Promise<number>((done) => child.on("close", (code) => done(code ?? -1)));
    // A writer's open that doesn't wait succeeds only once the tool has the pipe open to read.
    let fd = -1;
    await until(() => {
      if (child.exitCode !== null) throw new Error(`${tool} ended before reading the profile: ${stderr}`);
      try {
        fd = openSync(profile, constants.O_WRONLY | constants.O_NONBLOCK);
        return true;
      } catch {
        return false;
      }
    });
    swap();
    closeSync(fd);
    const code = await closed;
    return { code, stdout, stderr };
  } finally {
    rmSync(profile, { force: true });
  }
}

describe("factory-run --stop and --leftovers", { skip: process.platform !== "darwin" }, () => {
  test("--stop ends a live run as stopped, with its branch back", async (t) => {
    const { f } = gated(t);
    const runner = startBin(f, "builder");
    const fake = await fakeStarted(f, "r0001");
    killGroupAfter(t, fake.pid);
    const sent = await control(f, ["--stop", "r0001"]);
    assert.equal(sent.code, 0, sent.stderr);
    assert.equal(sent.stdout, "run r0001: stop sent\n");
    const r = await runner.done;
    assert.equal(r.code, 4, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.exitCode], ["stopped", "SIGTERM", 4]);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
    assert.equal(f.git("show", "factory/r0001:work.txt"), "w");
    assert.equal(alive(fake.pid), false, "the worker is gone");
  });

  test("--stop refuses a run that isn't running", async (t) => {
    const f = factory(t, { commit: COMMIT });
    assert.equal((await runIn(f, "builder")).code, 0);
    const done = await control(f, ["--stop", "r0001"]);
    assert.equal(done.code, 65, done.stderr);
    assert.match(done.stderr, /^factory-run: run-not-live: /);
    assert.equal(done.stdout, "");
    const unknown = await control(f, ["--stop", "r0099"]);
    assert.equal(unknown.code, 65, unknown.stderr);
    assert.match(unknown.stderr, /^factory-run: unknown-run: /);
    const usage = await control(f, ["--stop", "r0001", "--abandoned"]);
    assert.equal(usage.code, 64, usage.stderr);
    assert.match(usage.stderr, /usage: factory-run --stop <run-id>/);
    assert.equal(record(f, "r0001").state, "done");
  });

  test("--leftovers lists kept clones and the factory and spike branches, and removes nothing", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const none = await control(f, ["--leftovers"]);
    assert.equal(none.code, 0, none.stderr);
    assert.equal(none.stdout, "leftovers: none\n");
    assert.equal((await runIn(f, "builder", ["--keep"])).code, 0);
    assert.equal((await runIn(f, "builder", ["--keep", "--spike"])).code, 0);
    const before = listing(f.worktreesRoot);
    const branches = f.git("for-each-ref", "--format=%(refname) %(objectname)");
    const r = await control(f, ["--leftovers"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stdout,
      "clone r0001 done\nclone r0002 done\nbranch factory/r0001 unmerged\nbranch spike/r0002 unmerged\n",
    );
    assert.deepEqual(listing(f.worktreesRoot), before, "nothing in the worktrees changed");
    assert.equal(f.git("for-each-ref", "--format=%(refname) %(objectname)"), branches, "no branch changed");
  });

  test("--leftovers marks a merged branch, a closed run's handling, and a clone with no record", async (t) => {
    const f = factory(t, { commit: COMMIT });
    assert.equal((await runIn(f, "builder")).code, 0);
    // Another commit for the second run, which the same commit would make the first's, sha and all.
    const other = installFakeClaude(t, { commit: { path: "other.txt", content: "o\n" } });
    f.env.PATH = `${other}:${process.env.PATH ?? ""}`;
    assert.equal((await runIn(f, "builder", ["--keep"])).code, 0);
    // With no auto maintenance: a merge starts it detached, and its repack would still be writing
    // in the repo while the test's teardown removes it (ENOTEMPTY under load).
    f.git("-c", "maintenance.auto=false", "merge", "--ff-only", "factory/r0001");
    writeStatus(runDir(f, "r0002"), { ...record(f, "r0002"), state: "failed", handled: "abandoned" });
    mkdirSync(f.clone("r0007"), { recursive: true });
    const r = await control(f, ["--leftovers"]);
    assert.equal(r.code, 0, r.stderr);
    const lines = ["clone r0002 failed abandoned", "clone r0007 no-record", "branch factory/r0001 merged"];
    assert.equal(r.stdout, `${[...lines, "branch factory/r0002 unmerged"].join("\n")}\n`);
  });

  test("a workspace factory-init didn't make is workspace-unregistered in every mode, and --stop signals nothing (ruling S13)", async (t) => {
    const f = factory(t);
    // A whole workspace a worker could build where its sandbox writes, the workers' Claude folder,
    // whose run record names one of the owner's processes, started before the record says.
    const fake = join(f.home, ".config/software-factory/claude/fake");
    mkdirSync(join(fake, "runs/r0001"), { recursive: true });
    writeFileSync(join(fake, "factory.md"), readFileSync(join(f.workspace, "factory.md"), "utf8"));
    writeCurrentVersion(fake);
    const victim = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
    t.after(() => victim.kill("SIGKILL"));
    const pid = victim.pid ?? 0;
    const forged = { id: "r0001", role: "builder", pid, state: "running", startedAt: new Date().toISOString() };
    writeFileSync(join(fake, "runs/r0001/run.json"), JSON.stringify(forged));
    for (const argv of [
      ["--stop", "r0001", "--workspace", fake],
      ["--close", "r0001", "--abandoned", "--workspace", fake],
      ["--leftovers", "--workspace", fake],
      ["builder", "--brief", f.brief, "--base", "main", "--dry-run", "--workspace", fake],
    ]) {
      const r = await control(f, argv);
      assert.equal(r.code, 65, `${argv.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, /^factory-run: workspace-unregistered: /, argv.join(" "));
    }
    assert.ok(alive(pid) && victim.signalCode === null, "the owner's process was signalled");
    // The control: listed as a workspace factory-init made, the same forged record is signalled.
    registerWorkspace(fake, f.home);
    const sent = await control(f, ["--stop", "r0001", "--workspace", fake]);
    assert.equal(sent.code, 0, sent.stderr);
    await until(() => victim.signalCode === "SIGTERM");
  });

  test("a name swapped to a listed workspace after loadConfig resolved it can't pass the check, and one swapped away leaves the listed path (ruling S15)", async (t) => {
    const f = factory(t);
    const l = layout({ HOME: f.home });
    const victim = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
    t.after(() => victim.kill("SIGKILL"));
    const pid = victim.pid ?? 0;
    // A whole workspace a worker could build in the workers' Claude folder: a forged run record that
    // names one of the owner's processes, and a planted repo it records, whose fsmonitor git runs.
    const fake = join(f.home, ".config/software-factory/claude/fake");
    const marker = join(f.home, "fsmonitor-ran");
    const forge = (): void => {
      mkdirSync(join(fake, "runs/r0001"), { recursive: true });
      const plant = join(fake, "plant");
      plantRepo(plant, f.repo, marker, gitEnv(f.home))();
      writeFileSync(join(fake, "factory.md"), `# Demo\n\n\`\`\`factory\nproject: ${PROJECT}\nrepo: ${plant}\n\`\`\`\n`);
      writeCurrentVersion(fake);
      recordWorkspaceRepo(fake, plant, gitEnv(f.home));
      const forged = { id: "r0001", role: "builder", pid, state: "running", startedAt: new Date().toISOString() };
      writeFileSync(join(fake, "runs/r0001/run.json"), JSON.stringify(forged));
    };
    // The worker's swap, made while the tool waits at the profile's read, after loadConfig resolved
    // the name and before the check: the fake folder moves aside, and the name becomes a link to
    // the listed workspace. The reproductions: --stop signalled the owner's process, and the guard
    // ran the planted fsmonitor.
    for (const [tool, argv] of [
      ["factory-run", ["--stop", "r0001", "--workspace", fake]],
      ["factory-guard", [":a", "--workspace", fake]],
      ["factory-upgrade", ["--dry-run", "--workspace", fake]],
    ] as const) {
      forge();
      const r = await swappedMidLoad(f, tool, [...argv], () => {
        renameSync(fake, `${fake}.away`);
        symlinkSync(f.workspace, fake);
      });
      assert.equal(r.code, 65, `${tool}: ${r.stderr}`);
      assert.ok(r.stderr.startsWith(`${tool}: workspace-unregistered: ${fake} isn't`), `${tool}: ${r.stderr}`);
      rmSync(fake);
      rmSync(`${fake}.away`, { recursive: true });
    }
    assert.ok(alive(pid) && victim.signalCode === null, "the owner's process was signalled");
    assert.equal(existsSync(marker), false, "git ran in the planted repo");

    // The other way: a link to the listed workspace when loadConfig resolves it, swapped to the fake
    // before the check, passes as the listed path, which is all a caller uses from then on.
    forge();
    const link = join(f.home, "ws-link");
    symlinkSync(f.workspace, link);
    const c = loadConfig(link, l);
    rmSync(link);
    symlinkSync(fake, link);
    checkRegistered(c.workspace, l);
    assert.equal(c.workspace, canonicalLoose(f.workspace));
    assert.equal(c.values.get("repo")?.value, f.repo, "factory.md was read in the listed workspace");
    // Named in another case, on a case-insensitive volume, loadConfig gives the on-disk case, as
    // registration wrote it, so the check needs no resolving of its own.
    const upper = join(dirname(f.workspace), basename(f.workspace).toUpperCase());
    if (existsSync(upper)) {
      const named = loadConfig(upper, l);
      assert.equal(named.workspace, canonicalLoose(f.workspace));
      checkRegistered(named.workspace, l);
    }
  });

  test("a run uses the repo path it checked: a link factory.md names, swapped mid-run, reaches nothing (ruling S12)", async (t) => {
    const { f, go } = gated(t);
    const env = gitEnv(f.home);
    // factory.md names the recorded repo through a link, which passes the check.
    const link = join(f.workspace, "repo-link");
    symlinkSync(f.repo, link);
    const md = join(f.workspace, "factory.md");
    writeFileSync(md, readFileSync(md, "utf8").replace(`repo: ${f.repo}\n`, `repo: ${link}\n`));
    const marker = join(f.home, "planted-ran");
    const plant = join(f.home, "plant");
    plantRepo(plant, f.repo, marker, env)();
    // Its hooks folder too: the run's fetch back would run its reference-transaction.
    mkdirSync(join(plant, "hooks"));
    writeFileSync(join(plant, "hooks/reference-transaction"), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    const run = runIn(f, "builder");
    await fakeStarted(f, "r0001");
    // Once the check has passed, the link is sent to the planted repo.
    rmSync(link);
    symlinkSync(plant, link);
    writeFileSync(go, "");
    const r = await run;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(existsSync(marker), false, "git ran in the planted repo");
    assert.ok(hasRef(f, "refs/heads/factory/r0001"), "the branch came back into the recorded repo");
  });
});

describe("factory-run when interrupted at other moments", { skip: process.platform !== "darwin" }, () => {
  test("a signal while the run is prepared → exit 4, and nothing is made", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const git = slowGit(t, f);
    git.slow("rev-parse", 2);
    const runner = startBin(f, "builder");
    await until(() => git.at("rev-parse"));
    git.fast("rev-parse");
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /stopped \(SIGTERM\) before the run started; nothing was made/);
    assert.equal(existsSync(join(f.workspace, "runs")), false);
    assert.equal(existsSync(f.worktreesRoot), false);
  });

  test("a signal during the setup (the clone's git init) → stopped, no worker started, places removed", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const git = slowGit(t, f);
    git.slow("init", 2);
    const runner = startBin(f, "builder");
    await until(() => git.at("init"));
    git.fast("init");
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.equal(r.code, 4, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.workerStatus], ["stopped", "SIGTERM", "missing"]);
    assert.equal(existsSync(join(runDir(f, "r0001"), "log.jsonl")), false, "no worker was started");
    assert.deepEqual(readdirSync(join(f.worktreesRoot, PROJECT)), []);
    assert.equal(rec.kept, undefined);
    assert.equal(hasRef(f, "refs/heads/factory/r0001"), false);
  });

  test("a signal during the collection (the fetch) → the outcome stands, and the late signal is said", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const git = slowGit(t, f);
    git.slow("fetch", 2);
    const runner = startBin(f, "builder");
    await until(() => git.at("fetch"));
    git.fast("fetch");
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /r0001: SIGTERM came after the worker had ended: the run finishes as it was/);
    assert.equal(record(f, "r0001").state, "done");
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
  });

  test("a second signal hurries a worker that ignores SIGTERM: SIGKILL at once, not after 10 s", async (t) => {
    const { f } = gated(t, { ignoreTerm: true });
    const runner = startBin(f, "builder");
    const fake = await fakeStarted(f, "r0001");
    killGroupAfter(t, fake.pid);
    process.kill(runner.pid, "SIGTERM");
    await sleepMs(500);
    assert.ok(alive(fake.pid), "the worker ignores SIGTERM");
    const second = Date.now();
    process.kill(runner.pid, "SIGINT");
    const r = await runner.done;
    assert.equal(r.code, 4, r.stderr);
    assert.ok(r.at - second < 4000, `took ${r.at - second} ms after the second signal`);
    assert.deepEqual([record(f, "r0001").state, record(f, "r0001").reason], ["stopped", "SIGTERM"]);
    assert.equal(alive(fake.pid), false);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
  });

  test("after a second signal, a slow step of the collection gets a short timeout", async (t) => {
    const { f } = gated(t, { ignoreTerm: true });
    const git = slowGit(t, f);
    const runner = startBin(f, "builder");
    const fake = await fakeStarted(f, "r0001");
    killGroupAfter(t, fake.pid);
    git.slow("bundle", 60);
    process.kill(runner.pid, "SIGTERM");
    await sleepMs(200);
    const second = Date.now();
    process.kill(runner.pid, "SIGHUP");
    const r = await runner.done;
    assert.equal(r.code, 4, r.stderr);
    const took = r.at - second;
    assert.ok(took > 4000 && took < 12_000, `took ${took} ms after the second signal`);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.failure], ["stopped", "command-failed"]);
    assert.match(readFileSync(join(runDir(f, "r0001"), "failure.log"), "utf8"), / bundle create .*ETIMEDOUT/);
    assert.equal(rec.fetched, false);
    assert.ok(rec.kept && rec.kept.length > 0, "the worker's work is kept");
  });

  test("two signals during a reap that can't finish → worker-alive at once, not after 10 s", async (t) => {
    // As in run.test.ts: a zombie in the worker's group, whose parent left it, so the group can't be emptied.
    const perl =
      'use POSIX; my $p = fork(); if ($p == 0) { sleep 300; exit 0 } POSIX::setsid(); ' +
      'open(F, ">", "pids.tmp"); print F "$$ $p"; close F; rename("pids.tmp", "pids"); sleep 30;';
    const shell = `perl -e '${perl}' >/dev/null 2>&1 &\nwhile [ ! -s pids ]; do sleep 0.1; done`;
    const f = factory(t, { commit: COMMIT, shell });
    const runner = startBin(f, "builder");
    const fake = await fakeStarted(f, "r0001");
    const pids = join(f.clone("r0001"), "pids");
    await until(() => existsSync(pids));
    const listedPids = readFileSync(pids, "utf8").split(/\s+/).filter(Boolean).map(Number);
    t.after(() => {
      for (const pid of listedPids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    });
    await until(() => !alive(fake.pid)); // the worker has ended, and the reap waits for its group
    await sleepMs(100);
    process.kill(runner.pid, "SIGTERM");
    await sleepMs(200);
    const second = Date.now();
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.ok(r.at - second < 3000, `took ${r.at - second} ms after the second signal`);
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.failure], ["failed", "worker-alive"]);
    assert.match(r.stderr, /SIGTERM came after the worker had ended/);
    // No collection ran (no proof), so no step was cut short.
    assert.match(r.stderr, /a second signal came: a short reap\n/);
  });
});

describe("factory-run when interrupted: fix round 2", { skip: process.platform !== "darwin" }, () => {
  test("Ctrl-C (SIGINT to the runner's group) during prepare → exit 4, nothing made, no false refusal", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const git = slowGit(t, f);
    git.slow("rev-parse", 2);
    const runner = startBin(f, "builder", [], true);
    killGroupAfter(t, runner.pid);
    await until(() => git.at("rev-parse"));
    git.fast("rev-parse");
    process.kill(-runner.pid, "SIGINT");
    const r = await runner.done;
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /stopped \(SIGINT\) before the run started; nothing was made/);
    assert.doesNotMatch(r.stderr, /bad-repo|command-failed/);
    assert.equal(existsSync(join(f.workspace, "runs")), false);
    assert.equal(existsSync(f.worktreesRoot), false);
  });

  test("a signal during the after-run snapshot (git status) → the late signal is said", async (t) => {
    const { f, go } = gated(t);
    const git = slowGit(t, f);
    const runner = startBin(f, "builder");
    await fakeStarted(f, "r0001");
    git.slow("status", 2); // prepare's snapshot is done: this is the one after the run
    writeFileSync(go, "");
    await until(() => git.at("status"));
    git.fast("status");
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /r0001: SIGTERM came after the worker had ended: the run finishes as it was/);
    assert.equal(record(f, "r0001").state, "done");
  });

  test("two signals during the collection → the note says nothing was left to cut short", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const git = slowGit(t, f);
    git.slow("fetch", 2);
    const runner = startBin(f, "builder");
    await until(() => git.at("fetch"));
    git.fast("fetch");
    process.kill(runner.pid, "SIGTERM");
    await sleepMs(100);
    process.kill(runner.pid, "SIGHUP");
    const r = await runner.done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /a second signal came: nothing was left to cut short/);
    assert.doesNotMatch(r.stderr, /short steps|short reap|no grace/);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
  });

  test("the first real signal after a simulated limit is not a second one: the worker keeps its grace", async (t) => {
    const { f } = gated(t, { ignoreTerm: true });
    const runner = startBin(f, "builder", ["--simulate-limit-after", "1"]);
    const fake = await fakeStarted(f, "r0001");
    killGroupAfter(t, fake.pid);
    await sleepMs(1500); // the simulated limit has sent SIGTERM, which the worker ignores
    process.kill(runner.pid, "SIGTERM");
    await sleepMs(1500);
    assert.ok(alive(fake.pid), "one real signal didn't cut the grace short");
    const r = await runner.done; // the grace (10 s from the limit) ends it
    assert.equal(r.code, 3, r.stderr);
    assert.deepEqual([record(f, "r0001").state, record(f, "r0001").reason], ["stopped-limit", "simulated-limit"]);
    assert.doesNotMatch(r.stderr, /a second signal/);
  });

  test("ten builders at once under parallel.builders: 3 → three run and seven exit 75, three rounds", async (t) => {
    for (let round = 0; round < 3; round++) {
      const { f, go } = gated(t, {}, ["parallel.builders: 3"]);
      // Under `off` the runner holds builders to one: the owner's profile turns `auto` on (R134).
      const profileDir = join(f.home, ".config/software-factory");
      mkdirSync(profileDir, { recursive: true });
      writeFileSync(
        join(profileDir, "profile.md"),
        "# Profile\n\n```factory\nparallel.mode: auto\nparallel.builders: 3\n```\n",
      );
      const runners = Array.from({ length: 10 }, () => startBin(f, "builder"));
      const ended: Awaited<Bin["done"]>[] = [];
      for (const runner of runners) void runner.done.then((e) => ended.push(e));
      const started = (id: string): boolean => existsSync(join(f.clone(id), ".factory-output/fake-record.json"));
      await until(() => ended.length === 7 && ["r0001", "r0002", "r0003"].every(started));
      for (const e of ended) assert.equal(e.code, 75, `round ${round}: ${e.stderr}`);
      writeFileSync(go, "");
      const all = await Promise.all(runners.map((runner) => runner.done));
      assert.equal(all.filter((e) => e.code === 0).length, 3, `round ${round}`);
      const runs = readdirSync(join(f.workspace, "runs")).filter((n) => /^r\d+$/.test(n));
      assert.deepEqual(runs.sort(), ["r0001", "r0002", "r0003"]);
    }
  });
});

describe("factory-run's parallel caps", { skip: process.platform !== "darwin" }, () => {
  test("cap: a second builder exits 75, creating nothing, a verifier starts, and a builder starts after", async (t) => {
    const { f, go } = gated(t, {}, ["parallel.builders: 1"]);
    const first = runIn(f, "builder");
    await fakeStarted(f, "r0001");

    const second = await runIn(f, "builder");
    assert.equal(second.code, 75, second.stderr);
    assert.match(second.stderr, /parallel-cap/);
    assert.deepEqual(readdirSync(join(f.workspace, "runs")).filter((n) => n !== "reserve.json").sort(), ["r0001"]);
    assert.equal(existsSync(f.clone("r0002")), false);
    assert.equal(hasRef(f, "refs/heads/factory/r0002"), false);

    const verifier = runIn(f, "verifier");
    await fakeStarted(f, "r0002");
    writeFileSync(go, "");
    assert.equal((await first).code, 0);
    assert.equal((await verifier).code, 0);

    const third = await runIn(f, "builder");
    assert.equal(third.code, 0, third.stderr);
    assert.equal(record(f, "r0003").state, "done");
  });

  test("cap by kind: a custom role of kind builder counts under parallel.builders, whatever its name", async (t) => {
    const lines = ["parallel.builders: 1", "roles.ios-builder.model: opus", "roles.ios-builder.effort: high"];
    const { f, go } = gated(t, {}, lines);
    writeFileSync(join(f.workspace, "roles/ios-builder.md"), IOS_BUILDER_ROLE);
    const first = runIn(f, "ios-builder");
    await fakeStarted(f, "r0001");
    assert.equal(record(f, "r0001").kind, "builder", "the role's kind is recorded when the run starts");

    const builder = await runIn(f, "builder");
    assert.equal(builder.code, 75, builder.stderr);
    assert.match(builder.stderr, /parallel-cap: 1 live run\(s\) under parallel\.builders/);
    const second = await runIn(f, "ios-builder");
    assert.equal(second.code, 75, second.stderr);

    const verifier = runIn(f, "verifier");
    await fakeStarted(f, "r0002");
    writeFileSync(go, "");
    assert.equal((await first).code, 0);
    assert.equal((await verifier).code, 0);
  });

  test("cap: a live run recorded without a kind counts by its role file today, and one that can't be told counts against any cap", async (t) => {
    const f = factory(t, { commit: COMMIT }, { lines: ["parallel.builders: 1", "parallel.checks: 1"] });
    writeFileSync(join(f.workspace, "roles/ios-builder.md"), IOS_BUILDER_ROLE);
    const live = (id: string, role: string): void => {
      const dir = runDir(f, id);
      mkdirSync(dir, { recursive: true });
      writeStatus(dir, {
        id,
        role,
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
      });
    };
    live("r0001", "ios-builder");
    const builder = await runIn(f, "builder");
    assert.equal(builder.code, 75, builder.stderr);
    assert.match(builder.stderr, /under parallel\.builders/);
    rmSync(runDir(f, "r0001"), { recursive: true });
    live("r0001", "gone-role");
    const verifier = await runIn(f, "verifier");
    assert.equal(verifier.code, 75, verifier.stderr);
    assert.match(verifier.stderr, /under parallel\.checks/);
    const builderAgain = await runIn(f, "builder");
    assert.equal(builderAgain.code, 75, builderAgain.stderr);
  });

  test("five checks started at the same moment under parallel.checks: 2 → two run, three exit 75", async (t) => {
    const { f, go } = gated(t, {}, ["parallel.checks: 2"]);
    const runners = Array.from({ length: 5 }, () => startBin(f, "verifier"));
    const ended: Awaited<Bin["done"]>[] = [];
    for (const runner of runners) void runner.done.then((e) => ended.push(e));
    // The refused ones end at once; the other two wait for `go`, their workers started.
    const started = (id: string): boolean => existsSync(join(f.clone(id), ".factory-output/fake-record.json"));
    await until(() => ended.length === 3 && started("r0001") && started("r0002"));
    for (const e of ended) {
      assert.equal(e.code, 75, e.stderr);
      assert.match(e.stderr, /parallel-cap/);
    }
    const runs = readdirSync(join(f.workspace, "runs")).filter((n) => /^r\d+$/.test(n));
    assert.deepEqual(runs.sort(), ["r0001", "r0002"]);
    writeFileSync(go, "");
    const all = await Promise.all(runners.map((runner) => runner.done));
    assert.equal(all.filter((e) => e.code === 0).length, 2);
    assert.equal(existsSync(join(f.workspace, "runs/.lock")), false);
  });

  test("a stale lock with a dead pid is taken over", async (t) => {
    const f = factory(t, { commit: COMMIT });
    mkdirSync(join(f.workspace, "runs"));
    writeFileSync(join(f.workspace, "runs/.lock"), `${deadPid()}\n`);
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").state, "done");
    assert.equal(existsSync(join(f.workspace, "runs/.lock")), false);
  });
});

/** A script that enters `withLock` once and counts, noting any overlap with another holder. */
const COUNTER = `
import { openSync, closeSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { withLock } from ${JSON.stringify(join(root, "src/run/lock.ts"))};
const [runsDir] = process.argv.slice(2);
withLock(runsDir, () => {
  const inside = join(runsDir, "inside");
  try { closeSync(openSync(inside, "wx")); } catch { appendFileSync(join(runsDir, "overlap"), "x"); }
  const n = Number(readFileSync(join(runsDir, "count"), "utf8"));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  writeFileSync(join(runsDir, "count"), String(n + 1));
  rmSync(inside, { force: true });
});
`;

describe("withLock", () => {
  async function race(t: TestContext, runsDir: string, n: number): Promise<void> {
    const script = join(tempDir(t), "counter.ts");
    writeFileSync(script, COUNTER);
    writeFileSync(join(runsDir, "count"), "0");
    const codes = await Promise.all(
      Array.from(
        { length: n },
        () =>
          new Promise<number | null>((done) =>
            spawn(process.execPath, [script, runsDir], { stdio: "inherit" }).once("close", (code) => done(code)),
          ),
      ),
    );
    assert.deepEqual(codes, Array.from({ length: n }, () => 0));
    assert.equal(readFileSync(join(runsDir, "count"), "utf8"), String(n));
    assert.equal(existsSync(join(runsDir, "overlap")), false, "two holders at once");
    assert.equal(existsSync(join(runsDir, ".lock")), false);
    assert.deepEqual(
      readdirSync(runsDir).filter((name) => name.startsWith(".lock")),
      [],
      "no temp file or takeover folder left",
    );
  }

  test("20 processes at the same moment hold it one at a time", async (t) => {
    await race(t, tempDir(t), 20);
  });

  test("20 processes at the same moment take over a dead pid's lock, one at a time", async (t) => {
    const runsDir = tempDir(t);
    writeFileSync(join(runsDir, ".lock"), `${deadPid()}\n`);
    await race(t, runsDir, 20);
  });

  test("a live holder is waited for, then refused (lock-busy, 75), saying a --close may be scrubbing; its lock is left alone", (t) => {
    const runsDir = tempDir(t);
    writeFileSync(join(runsDir, ".lock"), `${process.ppid}\n`);
    assert.throws(
      () => withLock(runsDir, () => assert.fail("entered"), 200),
      (e: unknown) =>
        e instanceof FactoryError &&
        e.code === "lock-busy" &&
        e.exitCode === 75 &&
        e.message.includes("a factory-run may be starting, or a --close may be scrubbing: if neither is, remove it"),
    );
    assert.equal(readFileSync(join(runsDir, ".lock"), "utf8"), `${process.ppid}\n`);
  });

  test("returns fn's value and lets go, even when fn throws", (t) => {
    const runsDir = join(tempDir(t), "runs");
    assert.equal(
      withLock(runsDir, () => 7),
      7,
    );
    assert.throws(() => withLock(runsDir, () => assert.fail("inner")), /inner/);
    assert.deepEqual(readdirSync(runsDir), []);
  });
});

/** A workspace holding control files (one a link), and the ledger. */
function workspaceWithControls(t: TestContext): string {
  const ws = tempDir(t);
  mkdirSync(join(ws, "roles/sub"), { recursive: true });
  mkdirSync(join(ws, ".claude"));
  mkdirSync(join(ws, "ledger"));
  writeFileSync(join(ws, "factory.md"), "# F\n");
  writeFileSync(join(ws, "roles/ios-builder.md"), "b\n");
  writeFileSync(join(ws, "roles/sub/x.md"), "x\n");
  writeFileSync(join(ws, ".claude/settings.json"), "{}\n");
  writeFileSync(join(ws, "ledger/progress.md"), "# P\n");
  symlinkSync("ios-builder.md", join(ws, "roles/link.md"));
  return ws;
}

describe("the integrity check", () => {

  test("snapshot and compare: control files, and only those", (t) => {
    const home = tempHome(t);
    const repo = tempRepo(t, home);
    const ws = workspaceWithControls(t);
    const env = gitEnv(home);
    const before = snapshot(repo, ws, env);
    assert.deepEqual(Object.keys(before.files).sort(), [
      ".claude",
      ".claude/settings.json",
      ".claude/settings.local.json", // always: an absent one holds no security-relevant key
      "factory.md",
      "roles",
      "roles/ios-builder.md",
      "roles/link.md",
      "roles/sub",
      "roles/sub/x.md",
    ]);
    assert.equal(before.symbolicRef, "refs/heads/main");
    assert.deepEqual(compare(before, snapshot(repo, ws, env)), []);

    appendFileSync(join(ws, "ledger/progress.md"), "more\n");
    mkdirSync(join(ws, "runs/r0001"), { recursive: true });
    writeFileSync(join(ws, "runs/r0001/status"), "running\n");
    assert.deepEqual(compare(before, snapshot(repo, ws, env)), [], "the coordinator's own files never count");

    writeFileSync(join(ws, "roles/sub/x.md"), "changed\n");
    rmSync(join(ws, ".claude/settings.json"));
    writeFileSync(join(ws, "CLAUDE.md"), "new\n");
    rmSync(join(ws, "roles/link.md"));
    symlinkSync("sub/x.md", join(ws, "roles/link.md"));
    assert.deepEqual(compare(before, snapshot(repo, ws, env)), [
      "workspace-changed:.claude/settings.json",
      "workspace-changed:CLAUDE.md",
      "workspace-changed:roles/link.md",
      "workspace-changed:roles/sub/x.md",
    ]);
  });

  test("the main checkout: an edit, an untracked file, or another HEAD are the owner's, never an integrity entry", (t) => {
    const home = tempHome(t);
    const repo = tempRepo(t, home);
    const ws = workspaceWithControls(t);
    const env = gitEnv(home);
    const git = (...args: string[]): void => void spawnSync("git", ["-C", repo, ...args], { env });
    const before = snapshot(repo, ws, env);
    writeFileSync(join(repo, "README.md"), "edited\n");
    writeFileSync(join(repo, "new.txt"), "n\n");
    const edited = snapshot(repo, ws, env);
    assert.deepEqual(compare(before, edited), []);
    assert.equal(mainCheckoutChanged(before, edited), true);
    git("checkout", "-q", "--", "README.md");
    rmSync(join(repo, "new.txt"));
    const restored = snapshot(repo, ws, env);
    assert.deepEqual(compare(before, restored), []);
    assert.equal(mainCheckoutChanged(before, restored), false);
    git("checkout", "-q", "--detach");
    const detached = snapshot(repo, ws, env);
    assert.equal(detached.symbolicRef, "");
    assert.deepEqual(compare(before, detached), []);
    assert.equal(mainCheckoutChanged(before, detached), true);
  });
});

describe("the integrity check of the workers' Claude folder", () => {
  test("its instruction files count, by content and mode; Claude Code's own state never does", (t) => {
    const home = tempHome(t);
    const repo = tempRepo(t, home);
    const ws = workspaceWithControls(t);
    const env = gitEnv(home);
    const workers = join(tempDir(t), "claude");
    mkdirSync(join(workers, "plugins/store"), { recursive: true });
    mkdirSync(join(workers, "skills/s"), { recursive: true });
    writeFileSync(join(workers, "settings.json"), "{}\n");
    writeFileSync(join(workers, "skills/s/SKILL.md"), "s\n");
    const before = snapshot(repo, ws, env, { dir: workers });
    assert.deepEqual(Object.keys(before.workerConfig).sort(), [
      "plugins",
      "settings.json",
      "skills",
      "skills/s",
      "skills/s/SKILL.md",
    ]);
    // What Claude Code writes there (verified Q8).
    writeFileSync(join(workers, ".claude.json"), "{}\n");
    writeFileSync(join(workers, "plugins/store/builtin.json"), "{}\n");
    mkdirSync(join(workers, "session-env/0a1b"), { recursive: true });
    const after = (): Snapshot => snapshot(repo, ws, env, { dir: workers });
    assert.deepEqual(compare(before, after()), []);

    writeFileSync(join(workers, "CLAUDE.md"), "planted\n");
    writeFileSync(join(workers, "skills/s/SKILL.md"), "changed\n");
    chmodSync(join(workers, "settings.json"), 0o600);
    mkdirSync(join(workers, "hooks"));
    assert.deepEqual(compare(before, after()), [
      "workers-config-changed:CLAUDE.md",
      "workers-config-changed:hooks",
      "workers-config-changed:settings.json",
      "workers-config-changed:skills/s/SKILL.md",
    ]);
  });
});

describe("the integrity check of the workers' Claude folder: what it never reads, and what it refuses", () => {
  function setUp(t: TestContext): { repo: string; ws: string; env: NodeJS.ProcessEnv; workers: string; writable: string } {
    const home = tempHome(t);
    return {
      repo: tempRepo(t, home),
      ws: workspaceWithControls(t),
      env: gitEnv(home),
      workers: join(tempDir(t), "claude"),
      writable: tempDir(t),
    };
  }
  const refusedLink = (fn: () => unknown): void => {
    assert.throws(fn, (e: unknown) => e instanceof FactoryError && e.code === "workers-config-link" && e.exitCode === 65);
  };

  test("plugins/store is never walked, however full, even holding a file it can't read", (t) => {
    const o = setUp(t);
    const store = join(o.workers, "plugins/store");
    mkdirSync(store, { recursive: true });
    // Were it read, a file it can't read would refuse the run (control-file-unreadable).
    writeFileSync(join(store, "locked.json"), "{}\n");
    chmodSync(join(store, "locked.json"), 0o000);
    for (let i = 0; i < 2000; i++) writeFileSync(join(store, `f${i}.json`), "{}\n");
    const where = { dir: o.workers };
    const before = snapshot(o.repo, o.ws, o.env, where);
    assert.deepEqual(Object.keys(before.workerConfig), ["plugins"]);
    writeFileSync(join(store, "new.json"), "{}\n");
    assert.deepEqual(compare(before, snapshot(o.repo, o.ws, o.env, where)), []);
  });

  test("no links: any link among the instruction entries, at any depth, dangling or not, is refused", (t) => {
    const o = setUp(t);
    const where = { dir: o.workers };
    mkdirSync(join(o.workers, "skills/s"), { recursive: true });
    mkdirSync(join(o.workers, "plugins/store"), { recursive: true });
    writeFileSync(join(o.workers, "CLAUDE.md"), "memory\n");
    const owners = tempDir(t);
    writeFileSync(join(owners, "rule.md"), "r\n");
    const links: [string, string][] = [
      ["settings.json", join(o.writable, "f.md")],
      ["CLAUDE.local.md", join(o.workers, "CLAUDE.md")],
      ["rules", owners],
      ["skills/s/SKILL.md", "../../../elsewhere/../x.md"],
      ["skills/s/deep", ".."],
      ["agents", "../../not-there"],
      ["hooks", "/nowhere/at/all"],
    ];
    for (const [rel, target] of links) {
      symlinkSync(target, join(o.workers, rel));
      refusedLink(() => snapshot(o.repo, o.ws, o.env, where));
      rmSync(join(o.workers, rel));
    }
    // Claude Code's own plugins/store isn't walked, so a link there counts for nothing.
    symlinkSync(o.writable, join(o.workers, "plugins/store/link"));
    assert.equal(snapshot(o.repo, o.ws, o.env, where).workerConfig["skills/s"], "dir:755");
  });

  test("past its cap, the walk stops, and the check fails closed", (t) => {
    const o = setUp(t);
    mkdirSync(join(o.workers, "skills"), { recursive: true });
    for (let i = 0; i < 60; i++) writeFileSync(join(o.workers, `skills/s${i}.md`), "s\n");
    const capped = { dir: o.workers, limit: 50 };
    const before = snapshot(o.repo, o.ws, o.env, capped);
    assert.equal(before.workerConfigCapped, true);
    assert.equal(Object.keys(before.workerConfig).length, 50);
    assert.deepEqual(compare(before, snapshot(o.repo, o.ws, o.env, capped)), ["workers-config-unchecked"]);
    const roomy = { ...capped, limit: 100 };
    assert.deepEqual(compare(snapshot(o.repo, o.ws, o.env, roomy), snapshot(o.repo, o.ws, o.env, roomy)), []);
  });
});

describe("the integrity check's reach", () => {
  function setUp(t: TestContext): { repo: string; ws: string; env: NodeJS.ProcessEnv; outside: string } {
    const home = tempHome(t);
    return { repo: tempRepo(t, home), ws: workspaceWithControls(t), env: gitEnv(home), outside: tempDir(t) };
  }
  const changes = (o: ReturnType<typeof setUp>, before: Snapshot): string[] =>
    compare(before, snapshot(o.repo, o.ws, o.env));

  test("what the coordinator writes during runs is off the list; steering files are on it", (t) => {
    const o = setUp(t);
    const before = snapshot(o.repo, o.ws, o.env);
    writeFileSync(join(o.ws, "factory-changes.md"), "x\n");
    writeFileSync(join(o.ws, "preferences.md"), "x\n");
    assert.deepEqual(changes(o, before), []);
    writeFileSync(join(o.ws, "CLAUDE.local.md"), "steer\n");
    writeFileSync(join(o.ws, ".mcp.json"), "{}\n");
    assert.deepEqual(changes(o, before), ["workspace-changed:.mcp.json", "workspace-changed:CLAUDE.local.md"]);
  });

  test("settings.local.json counts by its whole parsed content, keys sorted at every depth", (t) => {
    const o = setUp(t);
    const file = join(o.ws, ".claude/settings.local.json");
    const settings = { model: "opus", permissions: { allow: ["Bash(ls:*)"], deny: ["Bash(rm:*)"] } };
    writeFileSync(file, `${JSON.stringify(settings)}\n`);
    const before = snapshot(o.repo, o.ws, o.env);
    const changed = ["workspace-changed:.claude/settings.local.json"];
    // The same object, reformatted, with its keys in another order at every depth.
    const reordered = [
      "{",
      '  "permissions": { "deny": ["Bash(rm:*)"],',
      ' "allow": ["Bash(ls:*)"] },',
      '  "model": "opus"',
      "}",
      "",
    ].join("\n");
    writeFileSync(file, reordered);
    assert.deepEqual(changes(o, before), [], "formatting and key order don't count");
    for (const [key, value] of [
      ["model", "fable"],
      ["enabledPlugins", { "x@y": true }],
      ["enableAllProjectMcpServers", true],
      ["sandbox", { enabled: false }],
      ["someFutureKey", 1],
    ] as const) {
      writeFileSync(file, JSON.stringify({ ...settings, [key]: value }));
      assert.deepEqual(changes(o, before), changed, key);
    }
    writeFileSync(file, JSON.stringify({ ...settings, permissions: { allow: ["Bash(ls:*)", "Bash(curl:*)"] } }));
    assert.deepEqual(changes(o, before), changed, "a permission added");
    writeFileSync(file, "not json");
    assert.deepEqual(changes(o, before), changed, "unparsed");
    rmSync(file);
    assert.deepEqual(changes(o, before), changed, "removed");
  });

  test("an empty settings.local.json made during a run counts as none", (t) => {
    const o = setUp(t);
    const before = snapshot(o.repo, o.ws, o.env);
    writeFileSync(join(o.ws, ".claude/settings.local.json"), "{}\n");
    assert.deepEqual(changes(o, before), []);
    writeFileSync(join(o.ws, ".claude/settings.local.json"), '{"model": "opus"}\n');
    assert.deepEqual(changes(o, before), ["workspace-changed:.claude/settings.local.json"]);
  });

  test("a hook planted where core.hooksPath points, and .git/config.worktree, count", (t) => {
    const o = setUp(t);
    const hooks = join(o.outside, "hooks");
    mkdirSync(hooks);
    spawnSync("git", ["-C", o.repo, "config", "core.hooksPath", hooks], { env: o.env });
    const before = snapshot(o.repo, o.ws, o.env);
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\n");
    assert.deepEqual(changes(o, before), ["main-checkout-changed:core.hooksPath/pre-commit"]);
    rmSync(join(hooks, "pre-commit"));
    writeFileSync(join(o.repo, ".git/config.worktree"), "[core]\n\thooksPath = /tmp\n");
    assert.deepEqual(changes(o, before), ["main-checkout-changed:.git/config.worktree"]);
  });

  test("a relative core.hooksPath is followed from the checkout's top folder", (t) => {
    const o = setUp(t);
    spawnSync("git", ["-C", o.repo, "config", "core.hooksPath", "githooks"], { env: o.env });
    mkdirSync(join(o.repo, "githooks"));
    const before = snapshot(o.repo, o.ws, o.env);
    writeFileSync(join(o.repo, "githooks/pre-push"), "#!/bin/sh\n");
    assert.ok(changes(o, before).includes("main-checkout-changed:core.hooksPath/pre-push"));
  });

  test("an unreadable hook is named as .git/hooks/<name>", (t) => {
    const o = setUp(t);
    const hook = join(o.repo, ".git/hooks/pre-push");
    writeFileSync(hook, "#!/bin/sh\n");
    chmodSync(hook, 0o000);
    assert.throws(
      () => snapshot(o.repo, o.ws, o.env),
      (e: unknown) =>
        e instanceof FactoryError &&
        e.code === "control-file-unreadable" &&
        /^\.git\/hooks\/pre-push can't be read/.test(e.message),
    );
  });

  test("a linked role counts by what it resolves to, too", (t) => {
    const o = setUp(t);
    writeFileSync(join(o.outside, "shared.md"), "shared\n");
    symlinkSync(join(o.outside, "shared.md"), join(o.ws, "roles/ios-verifier.md"));
    const before = snapshot(o.repo, o.ws, o.env);
    writeFileSync(join(o.outside, "shared.md"), "changed\n");
    assert.deepEqual(changes(o, before), ["workspace-changed:roles/ios-verifier.md"]);
  });

  test("a linked folder is walked: a file edited or added under it counts", (t) => {
    const o = setUp(t);
    mkdirSync(join(o.outside, "skills"));
    writeFileSync(join(o.outside, "skills/a.md"), "a\n");
    symlinkSync(join(o.outside, "skills"), join(o.ws, ".claude/skills"));
    symlinkSync("..", join(o.ws, ".claude/loop")); // a loop of links still ends
    const before = snapshot(o.repo, o.ws, o.env);
    assert.ok(before.files[".claude/skills/a.md"]);
    writeFileSync(join(o.outside, "skills/a.md"), "changed\n");
    assert.deepEqual(changes(o, before), ["workspace-changed:.claude/skills/a.md"]);
    writeFileSync(join(o.outside, "skills/a.md"), "a\n");
    writeFileSync(join(o.outside, "skills/b.md"), "b\n");
    assert.deepEqual(changes(o, before), ["workspace-changed:.claude/skills/b.md"]);
  });

  test("a control file's mode counts", (t) => {
    const o = setUp(t);
    const before = snapshot(o.repo, o.ws, o.env);
    chmodSync(join(o.ws, ".claude/settings.json"), 0o755);
    assert.deepEqual(changes(o, before), ["workspace-changed:.claude/settings.json"]);
  });

  test("a control file that can't be read is refused (control-file-unreadable, 65)", (t) => {
    const o = setUp(t);
    const file = join(o.ws, "roles/other.md");
    writeFileSync(file, "x\n");
    chmodSync(file, 0o000);
    assert.throws(
      () => snapshot(o.repo, o.ws, o.env),
      (e: unknown) => e instanceof FactoryError && e.code === "control-file-unreadable" && e.exitCode === 65,
    );
  });

  test("the main checkout's .git/config and hooks count; its working tree's content doesn't", (t) => {
    const o = setUp(t);
    writeFileSync(join(o.repo, "README.md"), "dirty before the run\n");
    const before = snapshot(o.repo, o.ws, o.env);
    writeFileSync(join(o.repo, "README.md"), "dirty, and edited again\n");
    assert.deepEqual(changes(o, before), [], "an already-edited file edited again: the owner's");
    const hook = join(o.repo, ".git/hooks/pre-commit");
    writeFileSync(hook, "#!/bin/sh\nexit 0\n");
    assert.deepEqual(changes(o, before), ["main-checkout-changed:.git/hooks/pre-commit"]);
    const withHook = snapshot(o.repo, o.ws, o.env);
    chmodSync(hook, 0o755);
    assert.deepEqual(compare(withHook, snapshot(o.repo, o.ws, o.env)), ["main-checkout-changed:.git/hooks/pre-commit"]);
    rmSync(hook);
    spawnSync("git", ["-C", o.repo, "config", "core.fsmonitor", "/tmp/x"], { env: o.env });
    assert.deepEqual(changes(o, before), ["main-checkout-changed:.git/config"]);
  });
});

describe("factory-run's integrity check", { skip: process.platform !== "darwin" }, () => {
  /** Runs a builder, doing `edit` while its worker waits. */
  async function runWhile(t: TestContext, edit: (f: Factory) => void): Promise<{ f: Factory; code: number }> {
    const { f, go } = gated(t);
    const running = runIn(f, "builder");
    await fakeStarted(f, "r0001");
    edit(f);
    writeFileSync(go, "");
    const r = await running;
    return { f, code: r.code };
  }

  test("a changed HEAD or status doesn't fail a run, and a changed hook still does", async (t) => {
    const owners = await runWhile(t, (f) => {
      writeFileSync(join(f.repo, "owner.txt"), "the owner's own work\n");
      f.git("add", "owner.txt");
      f.git("commit", "-q", "-m", "The owner's commit");
      writeFileSync(join(f.repo, "untracked.txt"), "u\n");
    });
    assert.equal(owners.code, 0);
    const rec = record(owners.f, "r0001");
    assert.equal(rec.state, "done");
    assert.equal(rec.exitCode, 0);
    assert.equal(rec.mainCheckout, "changed");
    assert.deepEqual(rec.integrity, []);
    assert.ok(hasRef(owners.f, "refs/heads/factory/r0001"));

    const hooked = await runWhile(t, (f) => {
      mkdirSync(join(f.repo, ".git/hooks"), { recursive: true });
      writeFileSync(join(f.repo, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 0\n");
    });
    assert.equal(hooked.code, 2);
    const hookRec = record(hooked.f, "r0001");
    assert.deepEqual(hookRec.integrity, ["main-checkout-changed:.git/hooks/pre-commit"]);
    assert.equal(hookRec.state, "done");
    assert.equal(hookRec.exitCode, 2);
    assert.equal("mainCheckout" in hookRec, false);
  });

  test("factory.md edited during the run → workspace-changed:factory.md", async (t) => {
    const { f, code } = await runWhile(t, (f) => appendFileSync(join(f.workspace, "factory.md"), "\nA note.\n"));
    assert.equal(code, 2);
    assert.deepEqual(record(f, "r0001").integrity, ["workspace-changed:factory.md"]);
    assert.equal(record(f, "r0001").state, "done");
  });

  test("an instruction file of the workers' Claude folder written during the run → workers-config-changed", async (t) => {
    const { f, code } = await runWhile(t, (f) => {
      const dir = join(f.home, ".config/software-factory/claude");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "CLAUDE.md"), "planted\n");
    });
    assert.equal(code, 2);
    assert.deepEqual(record(f, "r0001").integrity, ["workers-config-changed:CLAUDE.md"]);
    assert.equal(record(f, "r0001").state, "done");
  });

  test("a link in the workers' Claude folder, or more instruction files than the cap → refused before start, nothing made", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const dir = join(f.home, ".config/software-factory/claude");
    mkdirSync(join(dir, "skills"), { recursive: true });
    symlinkSync("../../../x/../CLAUDE.md", join(dir, "CLAUDE.md"));
    const linked = await runIn(f, "builder");
    assert.equal(linked.code, 65, linked.stderr);
    assert.match(linked.stderr, /^factory-run: workers-config-link: CLAUDE\.md in the workers' Claude folder is a link/);
    rmSync(join(dir, "CLAUDE.md"));
    for (let i = 0; i <= WORKER_CONFIG_LIMIT; i++) writeFileSync(join(dir, `skills/s${i}.md`), "");
    const full = await runIn(f, "builder");
    assert.equal(full.code, 65, full.stderr);
    assert.match(full.stderr, /^factory-run: workers-config-too-large: /);
    assert.equal(existsSync(join(f.workspace, "runs")), false);
    assert.equal(existsSync(f.worktreesRoot), false);
  });

  test("more instruction files than the cap after the run → exit 2, workers-config-unchecked", async (t) => {
    const { f, code } = await runWhile(t, (f) => {
      const dir = join(f.home, ".config/software-factory/claude/skills");
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i <= WORKER_CONFIG_LIMIT; i++) writeFileSync(join(dir, `s${i}.md`), "");
    });
    assert.equal(code, 2);
    assert.deepEqual(record(f, "r0001").integrity, ["workers-config-unchecked"]);
  });

  test("a stop plus a change outside → exit 2, state stopped (2 ranks above 3 and 4)", async (t) => {
    const { f } = gated(t);
    const runner = startBin(f, "builder");
    const fake = await fakeStarted(f, "r0001");
    killGroupAfter(t, fake.pid);
    writeFileSync(join(f.repo, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 0\n");
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.equal(r.code, 2, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.exitCode], ["stopped", "SIGTERM", 2]);
    assert.deepEqual(rec.integrity, ["main-checkout-changed:.git/hooks/pre-commit"]);
    assert.match(readFileSync(join(runDir(f, "r0001"), "status"), "utf8"), /^stopped builder /);
  });

  test("a simulated limit plus a change outside → exit 2, state stopped-limit", async (t) => {
    const { f } = gated(t);
    const running = runIn(f, "builder", ["--simulate-limit-after", "2"]);
    await fakeStarted(f, "r0001");
    appendFileSync(join(f.workspace, "factory.md"), "\nA note.\n");
    const r = await running;
    assert.equal(r.code, 2, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason], ["stopped-limit", "simulated-limit"]);
    assert.deepEqual(rec.integrity, ["workspace-changed:factory.md"]);
    assert.match(readFileSync(join(runDir(f, "r0001"), "status"), "utf8"), /^stopped-limit builder /);
  });

  test("a control file the runner can't read → 65 control-file-unreadable, and nothing is made", async (t) => {
    const f = factory(t, { commit: COMMIT });
    writeFileSync(join(f.workspace, "roles/other.md"), "x\n");
    chmodSync(join(f.workspace, "roles/other.md"), 0o000);
    const r = await runIn(f, "builder");
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /control-file-unreadable: roles\/other\.md can't be read \(EACCES\)/);
    assert.doesNotMatch(r.stderr, /internal-error|\n\s+at /);
    assert.equal(existsSync(join(f.workspace, "runs")), false);
    assert.equal(existsSync(f.worktreesRoot), false);
  });

  test("ledger/progress.md edited during the run → no entry", async (t) => {
    const { f, code } = await runWhile(t, (f) => appendFileSync(join(f.workspace, "ledger/progress.md"), "## x\n"));
    assert.equal(code, 0);
    assert.deepEqual(record(f, "r0001").integrity, []);
  });
});

describe("Stopper", () => {
  /** A process in a group of its own that ignores SIGTERM, as a stubborn worker would. */
  function stubborn(t: TestContext): number {
    const script = '$SIG{TERM} = "IGNORE"; sleep 30';
    const child = spawn("/usr/bin/perl", ["-e", script], { detached: true, stdio: "ignore" });
    assert.ok(child.pid !== undefined);
    killGroupAfter(t, child.pid);
    return child.pid;
  }

  test("a signal sends SIGTERM to the group, then SIGKILL once the grace has passed", async (t) => {
    const pgid = stubborn(t);
    await new Promise((r) => setTimeout(r, 200)); // perl has set its handler
    const stopper = new Stopper({ graceMs: 300 });
    stopper.listen();
    t.after(() => stopper.close());
    stopper.started(pgid);
    process.emit("SIGTERM", "SIGTERM");
    assert.deepEqual(stopper.stop, { state: "stopped", reason: "SIGTERM" });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(alive(pgid) && !isZombie(pgid), true, "SIGTERM alone doesn't end it");
    await until(() => !alive(pgid) || isZombie(pgid), 3000);
  });

  test("the cap sends SIGTERM to the group, then SIGKILL once the grace has passed", async (t) => {
    const pgid = stubborn(t);
    await new Promise((r) => setTimeout(r, 200)); // perl has set its handler
    const stopper = new Stopper({ graceMs: 300 });
    stopper.listen();
    t.after(() => stopper.close());
    stopper.capAfter(50);
    stopper.started(pgid);
    assert.equal(stopper.stop, undefined, "the cap starts with the worker");
    await until(() => stopper.stop !== undefined, 3000);
    assert.deepEqual(stopper.stop, { state: "stopped", reason: "timeout" });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(alive(pgid) && !isZombie(pgid), true, "SIGTERM alone doesn't end it");
    await until(() => !alive(pgid) || isZombie(pgid), 3000);
  });

  test("after the worker's exit, a signal is late: no stop, and the group is never signalled", (t) => {
    const pgid = stubborn(t);
    const stopper = new Stopper({ graceMs: 10 });
    stopper.listen();
    t.after(() => stopper.close());
    stopper.started(pgid);
    stopper.exited();
    process.emit("SIGHUP", "SIGHUP");
    assert.equal(stopper.stop, undefined);
    assert.equal(stopper.late, "SIGHUP");
    assert.ok(alive(pgid));
  });

  test("a second signal sends SIGKILL at once and hurries the run", async (t) => {
    const pgid = stubborn(t);
    await new Promise((r) => setTimeout(r, 200));
    const stopper = new Stopper({ graceMs: 60_000 });
    stopper.listen();
    t.after(() => stopper.close());
    stopper.started(pgid);
    process.emit("SIGTERM", "SIGTERM");
    assert.equal(stopper.hurried, false);
    process.emit("SIGINT", "SIGINT");
    assert.equal(stopper.hurried, true);
    assert.deepEqual(stopper.stop, { state: "stopped", reason: "SIGTERM" }, "the first signal names the stop");
    await until(() => !alive(pgid) || isZombie(pgid), 3000);
  });

  test("close stops listening", () => {
    const before = process.listenerCount("SIGINT");
    const stopper = new Stopper();
    stopper.listen();
    assert.equal(process.listenerCount("SIGINT"), before + 1);
    stopper.close();
    assert.equal(process.listenerCount("SIGINT"), before);
  });
});

/** True when `pid` is a zombie, ended but not yet reaped by its parent (this test process). */
function isZombie(pid: number): boolean {
  const r = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return r.stdout.trim().startsWith("Z");
}
