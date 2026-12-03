import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { runOk } from "../src/lib/proc.ts";
import { bringBranchBack, createClone, noWorkerStarted, runnerDir, takeClone } from "../src/run/clone.ts";
import { withLock } from "../src/run/lock.ts";
import type { TakenClone } from "../src/run/clone.ts";
import { alive, factory, hasRef, record, runDir, runIn, until } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import type { FakeBehavior, FakeRecord } from "./helpers/fake-claude.ts";
import { gitEnv, tempDir, tempHome, tempRepo, TEST_RUN } from "./helpers/tmp.ts";

/*
 * The bring-back takes the runs' lock in turns of one second (R114): between them a stop can end
 * the wait, and the whole wait is bounded by `lockWaitMs`. A helper child holds the lock meanwhile.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMMIT = { path: "work.txt", content: "w\n" };
const BRANCH = "factory/r0001";
const LATE = /came after the worker had ended/;

const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Holder {
  pid: number;
  /** Makes the helper let go of the lock (within 20 ms): a killed one would stay a zombie, seen alive, while its parent is busy. */
  letGo: () => void;
}

/**
 * A helper child that takes `withLock` on `runsDir`, writes `held` to a file of its own, and
 * sleeps inside the lock (at most 30 s, or until `letGo`), then lets go. Resolves once it holds it.
 */
async function holdLock(t: TestContext, runsDir: string): Promise<Holder> {
  const own = tempDir(t);
  const held = join(own, "held");
  const letgo = join(own, "letgo");
  const lock = pathToFileURL(join(root, "src/run/lock.ts")).href;
  const script = [
    `import { existsSync, writeFileSync } from "node:fs";`,
    `import { withLock } from ${JSON.stringify(lock)};`,
    `const [runsDir, held, letgo] = process.argv.slice(1);`,
    `withLock(runsDir, () => {`,
    `  writeFileSync(held, "held");`,
    `  const end = Date.now() + 30000;`,
    `  while (Date.now() < end && !existsSync(letgo)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);`,
    `}, 30000);`,
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, runsDir, held, letgo], {
    stdio: "ignore",
  });
  assert.ok(child.pid !== undefined);
  const pid = child.pid;
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  });
  await until(() => existsSync(held), 15_000);
  return { pid, letGo: () => writeFileSync(letgo, "") };
}

/** A taken clone whose branch has one commit beyond the base, and a runs folder of its own. */
function takenWithCommit(t: TestContext): { taken: TakenClone; o: Parameters<typeof bringBranchBack>[1]; repo: string; env: NodeJS.ProcessEnv } {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const env = gitEnv(home);
  const git = (cwd: string, ...args: string[]): string => runOk("git", ["-C", cwd, ...args], { env }).stdout.trim();
  const base = git(repo, "rev-parse", "HEAD");
  const wroot = join(home, ".factory-worktrees");
  const dir = join(wroot, "demo/r0001");
  createClone({ repo, dir, branch: BRANCH, base, env });
  writeFileSync(join(dir, "one.txt"), "one\n");
  git(dir, "add", "one.txt");
  git(dir, "commit", "-q", "-m", "one");
  const taken = takeClone(noWorkerStarted(), dir, wroot);
  const runsDir = join(home, "factories/demo/runs");
  const runDir = join(runsDir, "r0001");
  mkdirSync(runDir, { recursive: true });
  const o = { repo, branch: BRANCH, base, sandboxPrefix: [], env, repoEnv: env, runId: TEST_RUN, runsDir, runDir, stopped: () => false };
  return { taken, o, repo, env };
}

/**
 * A git first on PATH for `env` that writes the subcommand and GIT_NO_LAZY_FETCH of each call in
 * `repo` (`git -C <repo> …`) to `ctl/calls`, and, with `hang`, stays in that subcommand there
 * (writing its pid to `ctl/pid`) instead of running it.
 */
function wrappedGit(t: TestContext, env: NodeJS.ProcessEnv, repo: string, hang?: string): { env: NodeJS.ProcessEnv; ctl: string } {
  const bin = tempDir(t);
  const ctl = tempDir(t);
  const real = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8", env }).stdout.trim();
  const script = [
    "#!/bin/sh",
    `[ "$1 $2" = "-C ${repo}" ] || exec "${real}" "$@"`,
    'for a in "$@"; do',
    '  case "$a" in fetch|rev-parse|merge-base) echo "$a ${GIT_NO_LAZY_FETCH:-unset}" >> "' + ctl + '/calls"; break ;; esac',
    "done",
    ...(hang === undefined ? [] : ['for a in "$@"; do', `  if [ "$a" = "${hang}" ]; then echo $$ > "${ctl}/pid"; exec sleep 30; fi`, "done"]),
    `exec "${real}" "$@"`,
    "",
  ].join("\n");
  writeFileSync(join(bin, "git"), script);
  chmodSync(join(bin, "git"), 0o755);
  return { env: { ...env, PATH: `${bin}:${env.PATH ?? process.env.PATH ?? ""}` }, ctl };
}

const refIn = (repo: string, env: NodeJS.ProcessEnv): boolean =>
  spawnSync("git", ["-C", repo, "show-ref", "--verify", "--quiet", `refs/heads/${BRANCH}`], { env }).status === 0;

describe("bringBranchBack takes the runs' lock in turns", { skip: process.platform !== "darwin" }, () => {
  test("the lock held past lockWaitMs → lock-busy (75) naming the whole wait, nothing fetched", async (t) => {
    const { taken, o, repo, env } = takenWithCommit(t);
    const holder = await holdLock(t, o.runsDir);
    const started = Date.now();
    let thrown: unknown;
    try {
      await bringBranchBack(taken, { ...o, lockWaitMs: 1500 });
    } catch (e) {
      thrown = e;
    }
    const took = Date.now() - started;
    assert.ok(thrown instanceof FactoryError, String(thrown));
    assert.equal(thrown.code, "lock-busy");
    assert.equal(thrown.exitCode, 75);
    assert.ok(took >= 1500 && took <= 3000, `took ${took} ms`);
    assert.match(thrown.message, new RegExp(`held by pid ${holder.pid} for over 1\\.5 s`));
    assert.doesNotMatch(thrown.message, /for over 1 s/);
    assert.match(thrown.message, /remove it/);
    assert.equal(refIn(repo, env), false);
    assert.equal(existsSync(join(o.runsDir, "r0001/own-commits")), false);
  });

  test("the helper gone after one second → the branch comes back", async (t) => {
    const { taken, o, repo, env } = takenWithCommit(t);
    const holder = await holdLock(t, o.runsDir);
    const timer = setTimeout(holder.letGo, 1000);
    t.after(() => clearTimeout(timer));
    const got = await bringBranchBack(taken, { ...o, lockWaitMs: 1500 });
    assert.ok(got !== null && "head" in got);
    assert.equal(runOk("git", ["-C", repo, "rev-parse", `refs/heads/${BRANCH}`], { env }).stdout.trim(), got.head);
  });

  test("a fetch that hangs under the lock ends at stepTimeoutMs, killed, the lock let go and no ref left (code M10)", async (t) => {
    const { taken, o, repo, env } = takenWithCommit(t);
    const git = wrappedGit(t, o.repoEnv, repo, "fetch");
    const started = Date.now();
    let thrown: unknown;
    try {
      await bringBranchBack(taken, { ...o, repoEnv: git.env, stepTimeoutMs: 1500, lockWaitMs: 1500 });
    } catch (e) {
      thrown = e;
    }
    const took = Date.now() - started;
    assert.ok(thrown instanceof FactoryError, String(thrown));
    assert.equal(thrown.code, "command-failed");
    assert.match(thrown.message, /fetch .*took over 1\.5 s/);
    assert.ok(took < 5000, `took ${took} ms`);
    const pid = Number(readFileSync(join(git.ctl, "pid"), "utf8"));
    assert.equal(alive(pid), false, "the hung fetch is killed");
    assert.equal(refIn(repo, env), false);
    // The lock is free: a second take gets it at once.
    assert.equal(
      (() => {
        let ran = false;
        withLock(o.runsDir, () => (ran = true), 100);
        return ran;
      })(),
      true,
    );
  });

  test("the fetch, rev-parse and merge-base under the lock run with GIT_NO_LAZY_FETCH=1 (code M10)", async (t) => {
    const { taken, o, repo, env } = takenWithCommit(t);
    const git = wrappedGit(t, o.repoEnv, repo);
    const got = await bringBranchBack(taken, { ...o, repoEnv: git.env, stepTimeoutMs: 30_000 });
    assert.ok(got !== null && "head" in got);
    assert.ok(refIn(repo, env));
    const calls = readFileSync(join(git.ctl, "calls"), "utf8").trim().split("\n");
    for (const sub of ["fetch", "rev-parse", "merge-base"]) assert.ok(calls.includes(`${sub} 1`), `${sub}: ${calls.join(" | ")}`);
  });

  test("a stop about one second in, the lock still held → { stopped: true } within two seconds, nothing fetched", async (t) => {
    const { taken, o, repo, env } = takenWithCommit(t);
    await holdLock(t, o.runsDir);
    const started = Date.now();
    const got = await bringBranchBack(taken, { ...o, lockWaitMs: 10_000, stopped: () => Date.now() - started >= 900 });
    const took = Date.now() - started;
    assert.deepEqual(got, { stopped: true });
    assert.ok(took < 2000, `took ${took} ms`);
    assert.equal(refIn(repo, env), false);
    assert.equal(existsSync(join(o.runsDir, "r0001/own-commits")), false);
  });
});

/**
 * A factory whose fake waits for `go` after its commit and report, so a test can act while the
 * run is under way (as `gated` in run-lifecycle.test.ts).
 */
function gated(t: TestContext, b: Omit<FakeBehavior, "commit" | "waitFor"> = {}): { f: Factory; go: string } {
  const gate = tempDir(t);
  const go = join(gate, "go");
  t.after(() => {
    mkdirSync(gate, { recursive: true });
    writeFileSync(go, "");
  });
  const f = factory(t);
  f.env.PATH = `${installFakeClaude(t, { ...b, commit: COMMIT, waitFor: go })}:${process.env.PATH ?? ""}`;
  return { f, go };
}

/** The fake's record in run `id`'s clone, once the fake has written it (it has committed by then). */
async function fakeStarted(f: Factory, id: string): Promise<FakeRecord> {
  const file = join(f.clone(id), ".factory-output/fake-record.json");
  await until(() => existsSync(file));
  return JSON.parse(readFileSync(file, "utf8")) as FakeRecord;
}

/** Once the runner has written run `id`'s bundle: it is at the bring-back's lock, or about to be. */
const atBringBack = (f: Factory, id: string): Promise<void> =>
  until(() => existsSync(join(runnerDir(f.clone(id)), "branch.bundle")), 30_000);

interface Bin {
  pid: number;
  done: Promise<{ code: number | null; stdout: string; stderr: string; at: number }>;
  finished: () => boolean;
}

/** `bin/factory-run builder --brief <brief> --base main` as a process of its own, from the workspace. */
function startBin(t: TestContext, f: Factory): Bin {
  const child = spawn(join(root, "bin/factory-run"), ["builder", "--brief", f.brief, "--base", "main"], {
    cwd: f.workspace,
    env: f.env,
    stdio: "pipe",
  });
  let stdout = "";
  let stderr = "";
  let finished = false;
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
  const done = new Promise<Awaited<Bin["done"]>>((resolveDone) =>
    child.once("close", (code) => {
      finished = true;
      resolveDone({ code, stdout, stderr, at: Date.now() });
    }),
  );
  assert.ok(child.pid !== undefined);
  const pid = child.pid;
  t.after(() => {
    try {
      if (!finished) process.kill(pid, "SIGKILL");
    } catch {}
  });
  return { pid, done, finished: () => finished };
}

/** A run that ended at a stop during the lock's wait: nothing fetched, the clone kept, no late note. */
function assertStoppedAtLock(f: Factory, r: { code: number | null; stderr: string }, reason: string): void {
  assert.equal(r.code, 4, r.stderr);
  const rec = record(f, "r0001");
  assert.deepEqual([rec.state, rec.reason, rec.fetched], ["stopped", reason, false]);
  assert.equal(rec.exitCode, 4);
  assert.ok(rec.kept && rec.kept.length > 0, "the clone is kept");
  assert.equal(hasRef(f, `refs/heads/${BRANCH}`), false);
  assert.equal(existsSync(join(runDir(f, "r0001"), "own-commits")), false);
  assert.doesNotMatch(r.stderr, LATE);
}

describe("factory-run's bring-back waits for the runs' lock in turns", { skip: process.platform !== "darwin" }, () => {
  test("the lock held past RunIo.lockWaitMs → failed, lock-busy, nothing fetched, the clone kept", async (t) => {
    const { f, go } = gated(t);
    const running = runIn(f, "builder", [], { lockWaitMs: 1500 });
    await fakeStarted(f, "r0001");
    await holdLock(t, join(f.workspace, "runs"));
    writeFileSync(go, "");
    const r: Ran = await running;
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.failure, rec.fetched], ["failed", "lock-busy", "lock-busy", false]);
    assert.ok(rec.kept && rec.kept.length > 0, "the clone is kept");
    assert.equal(hasRef(f, `refs/heads/${BRANCH}`), false);
    assert.match(readFileSync(join(runDir(f, "r0001"), "failure.log"), "utf8"), /for over 1\.5 s/);
  });

  test("the lock let go after one second → the branch comes back", async (t) => {
    const { f, go } = gated(t);
    const running = runIn(f, "builder", [], { lockWaitMs: 1500 });
    await fakeStarted(f, "r0001");
    const holder = await holdLock(t, join(f.workspace, "runs"));
    writeFileSync(go, "");
    const timer = setTimeout(holder.letGo, 1000);
    t.after(() => clearTimeout(timer));
    const r = await running;
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.fetched], ["done", true]);
    assert.ok(hasRef(f, `refs/heads/${BRANCH}`));
  });

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    test(`${signal} once the worker has ended, the lock held → stopped within two seconds, nothing fetched`, async (t) => {
      const { f, go } = gated(t);
      const runner = startBin(t, f);
      const fake = await fakeStarted(f, "r0001");
      await holdLock(t, join(f.workspace, "runs"));
      writeFileSync(go, "");
      await until(() => !alive(fake.pid), 30_000);
      await atBringBack(f, "r0001");
      const sent = Date.now();
      process.kill(runner.pid, signal);
      const r = await runner.done;
      assert.ok(r.at - sent < 2000, `took ${r.at - sent} ms`);
      assertStoppedAtLock(f, r, signal);
    });
  }

  test("a stop at the lock plus a change outside → exit 2, state stopped, nothing fetched", async (t) => {
    const { f, go } = gated(t);
    const runner = startBin(t, f);
    const fake = await fakeStarted(f, "r0001");
    await holdLock(t, join(f.workspace, "runs"));
    writeFileSync(join(f.repo, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 0\n");
    writeFileSync(go, "");
    await until(() => !alive(fake.pid), 30_000);
    await atBringBack(f, "r0001");
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.equal(r.code, 2, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.exitCode, rec.fetched], ["stopped", "SIGTERM", 2, false]);
    assert.deepEqual(rec.integrity, ["main-checkout-changed:.git/hooks/pre-commit"]);
    assert.ok(rec.kept && rec.kept.length > 0, "the clone is kept");
    assert.equal(hasRef(f, `refs/heads/${BRANCH}`), false);
  });

  test("a worker ended at a usage limit, then SIGTERM at the held lock → stopped-limit (3), its reset kept, nothing fetched (code M5)", async (t) => {
    const { f, go } = gated(t, { exit: 1, result: { is_error: true, result: "You've hit your session limit · resets 3pm" } });
    const runner = startBin(t, f);
    const fake = await fakeStarted(f, "r0001");
    await holdLock(t, join(f.workspace, "runs"));
    writeFileSync(go, "");
    await until(() => !alive(fake.pid), 30_000);
    await atBringBack(f, "r0001");
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.equal(r.code, 3, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.exitCode, rec.fetched], ["stopped-limit", "usage-limit", 3, false]);
    assert.match(rec.resetsAt ?? "", /^\d{4}-\d{2}-\d{2}T15:00:00[+-]\d{2}:\d{2}$/);
    assert.match(r.stderr, /SIGTERM came while the bring-back waited for the runs' lock: nothing was brought back/);
    assert.ok(rec.kept && rec.kept.length > 0, "the clone is kept");
    assert.equal(hasRef(f, `refs/heads/${BRANCH}`), false);
    assert.doesNotMatch(r.stderr, LATE);
  });

  test("SIGTERM during the worker, the lock held → the runner waits, then brings the branch back", async (t) => {
    const { f } = gated(t);
    const runner = startBin(t, f);
    const fake = await fakeStarted(f, "r0001");
    const holder = await holdLock(t, join(f.workspace, "runs"));
    process.kill(runner.pid, "SIGTERM");
    await until(() => !alive(fake.pid), 30_000);
    await sleepMs(3000);
    assert.equal(runner.finished(), false, "the runner still waits for the lock");
    assert.ok(alive(runner.pid));
    holder.letGo();
    const r = await runner.done;
    assert.equal(r.code, 4, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.fetched], ["stopped", "SIGTERM", true]);
    assert.ok(hasRef(f, `refs/heads/${BRANCH}`));
  });

  test("SIGTERM during the worker, then SIGINT at the lock → stopped as the first stop, nothing fetched", async (t) => {
    const { f } = gated(t);
    const runner = startBin(t, f);
    const fake = await fakeStarted(f, "r0001");
    await holdLock(t, join(f.workspace, "runs"));
    process.kill(runner.pid, "SIGTERM");
    await until(() => !alive(fake.pid), 30_000);
    await atBringBack(f, "r0001");
    const sent = Date.now();
    process.kill(runner.pid, "SIGINT");
    const r = await runner.done;
    assert.ok(r.at - sent < 2000, `took ${r.at - sent} ms`);
    assertStoppedAtLock(f, r, "SIGTERM");
  });

  test("a signal after the worker, the lock free → late: the note is said and the branch comes back", async (t) => {
    const f = factory(t, { commit: COMMIT });
    // A git first on PATH that holds the bundle's verify (before the lock) until the signal is in.
    const bin = tempDir(t);
    const ctl = tempDir(t);
    const real = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const script = [
      "#!/bin/sh",
      'if [ "$1" = "-C" ] && [ "$3 $4" = "bundle verify" ]; then',
      `  touch "${ctl}/at"; while [ ! -f "${ctl}/go" ]; do sleep 0.05; done`,
      "fi",
      `exec "${real}" "$@"`,
      "",
    ].join("\n");
    writeFileSync(join(bin, "git"), script);
    chmodSync(join(bin, "git"), 0o755);
    f.env.PATH = `${bin}:${f.env.PATH ?? ""}`;
    t.after(() => {
      mkdirSync(ctl, { recursive: true });
      writeFileSync(join(ctl, "go"), "");
    });
    const runner = startBin(t, f);
    await until(() => existsSync(join(ctl, "at")), 60_000);
    process.kill(runner.pid, "SIGTERM");
    await sleepMs(200);
    writeFileSync(join(ctl, "go"), "");
    const r = await runner.done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /r0001: SIGTERM came after the worker had ended: the run finishes as it was/);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.fetched], ["done", true]);
    assert.ok(hasRef(f, `refs/heads/${BRANCH}`));
  });
});
