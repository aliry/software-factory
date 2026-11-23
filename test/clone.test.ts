import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { run, runOk } from "../src/lib/proc.ts";
import { bringBranchBack, collectOutputs, createClone, noWorkerStarted, removeClone } from "../src/run/clone.ts";
import { runnerDir, runProcesses, stageInputs, takeClone, workerGone } from "../src/run/clone.ts";
import type { TakenClone } from "../src/run/clone.ts";
import { sandboxProfile, workerEnv } from "../src/run/profile.ts";
import type { SandboxPaths } from "../src/run/profile.ts";
import { gitEnv, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";

const BRANCH = "factory/r0001";
/** No test here starts a worker process. */
const GONE = noWorkerStarted();

interface Setup {
  home: string;
  repo: string;
  base: string;
  dir: string;
  tmp: string;
  root: string;
  env: NodeJS.ProcessEnv;
  git: (cwd: string, ...args: string[]) => string;
}

/** A temp HOME and repo, and where run r0001's clone and temp folder would go (not yet made). */
function setup(t: TestContext): Setup {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const env = gitEnv(home);
  const git = (cwd: string, ...args: string[]): string => runOk("git", ["-C", cwd, ...args], { env }).stdout.trim();
  const root = join(home, ".factory-worktrees");
  const dir = join(root, "demo/r0001");
  return { home, repo, base: git(repo, "rev-parse", "HEAD"), dir, tmp: `${dir}.tmp`, root, env, git };
}

/** `setup`, with the clone made at the repo's head. */
function cloned(t: TestContext): Setup {
  const s = setup(t);
  createClone({ repo: s.repo, dir: s.dir, branch: BRANCH, base: s.base, env: s.env });
  return s;
}

function commitIn(s: Setup, cwd: string, file: string): void {
  writeFileSync(join(cwd, file), `${file}\n`);
  s.git(cwd, "add", file);
  s.git(cwd, "commit", "-q", "-m", `add ${file}`);
}

interface BackOptions {
  sandboxPrefix?: string[];
  env?: NodeJS.ProcessEnv;
  repoEnv?: NodeJS.ProcessEnv;
}

/** Where `takeClone` moves `s`'s clone, and the bundle step's folder beside it. */
const takenPath = (s: Setup): string => join(runnerDir(s.dir), "clone");
const takenBundle = (s: Setup): string => join(runnerDir(s.dir), "tmp/branch.bundle");

/** Takes `s`'s clone and brings run r0001's branch back from it, through a bundle. */
function back(s: Setup, o: BackOptions = {}): { head: string } | null {
  return bringBranchBack(takeClone(GONE, s.dir, s.root), {
    repo: s.repo,
    branch: BRANCH,
    base: s.base,
    sandboxPrefix: o.sandboxPrefix ?? [],
    env: o.env ?? s.env,
    repoEnv: o.repoEnv ?? s.env,
  });
}

/**
 * A sandbox prefix that stands in for a worker who controls the sandboxed step: it runs the
 * command, then, after `bundle create`, runs `script` (with $SF_CLONE and $SF_BUNDLE set).
 */
function tamper(s: Setup, script: string): BackOptions {
  const swap = `"$@" || exit; case "$*" in *"bundle create"*) ${script};; esac`;
  return {
    sandboxPrefix: ["/bin/sh", "-c", swap, "sh"],
    env: { ...s.env, SF_CLONE: takenPath(s), SF_BUNDLE: takenBundle(s) },
  };
}

/** `s`'s clone, taken. */
const take = (s: Setup): TakenClone => takeClone(GONE, s.dir, s.root);

/** Asserts `fn` throws a FactoryError with `code`. */
function assertCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (e: unknown) => e instanceof FactoryError && e.code === code);
}

describe("proc", () => {
  test("run returns the status and output; runOk throws command-failed on a non-zero exit", () => {
    const r = run("/bin/sh", ["-c", 'cat; echo err >&2; exit 3'], { input: "in\n" });
    assert.deepEqual(r, { status: 3, stdout: "in\n", stderr: "err\n" });
    assert.equal(runOk("/bin/sh", ["-c", "echo ok"]).stdout, "ok\n");
    assertCode(() => runOk("/bin/sh", ["-c", "exit 1"]), "command-failed");
    assertCode(() => runOk("/nonexistent/sf-command", []), "command-failed");
  });

  test("run uses the environment it is given, and only that", () => {
    const r = run("/usr/bin/env", [], { env: { SF_ONLY: "1" } });
    assert.equal(r.stdout, "SF_ONLY=1\n");
  });
});

describe("the worker clone", () => {
  test("clone shares objects through alternates and has one branch at base", (t) => {
    const s = setup(t);
    const before = s.git(s.repo, "for-each-ref");
    createClone({ repo: s.repo, dir: s.dir, branch: BRANCH, base: s.base, env: s.env });

    const alternates = readFileSync(join(s.dir, ".git/objects/info/alternates"), "utf8");
    assert.equal(alternates.trim(), realpathSync(join(s.repo, ".git/objects")));
    const counts = s.git(s.dir, "count-objects", "-v");
    assert.match(counts, /^count: 0$/m);
    assert.match(counts, /^in-pack: 0$/m);

    assert.equal(s.git(s.dir, "for-each-ref", "--format=%(refname) %(objectname)"), `refs/heads/${BRANCH} ${s.base}`);
    assert.equal(s.git(s.dir, "symbolic-ref", "HEAD"), `refs/heads/${BRANCH}`);
    assert.equal(s.git(s.dir, "remote"), "");
    assert.equal(s.git(s.dir, "status", "--porcelain"), "");
    assert.equal(readFileSync(join(s.dir, "README.md"), "utf8"), "# test repo\n");
    assert.equal(s.git(s.repo, "for-each-ref"), before);
  });

  test("an existing folder at the clone's path is refused", (t) => {
    const s = setup(t);
    mkdirSync(s.dir, { recursive: true });
    const make = (): void => createClone({ repo: s.repo, dir: s.dir, branch: BRANCH, base: s.base, env: s.env });
    assertCode(make, "clone-exists");
  });

  test("a bad repo or base is refused before anything is made", (t) => {
    const s = setup(t);
    const notRepo = tempDir(t);
    assertCode(() => createClone({ repo: notRepo, dir: s.dir, branch: BRANCH, base: s.base, env: s.env }), "bad-repo");
    assert.equal(existsSync(s.dir), false);
    const missing = "0".repeat(40);
    assertCode(() => createClone({ repo: s.repo, dir: s.dir, branch: BRANCH, base: missing, env: s.env }), "bad-base");
    assert.equal(existsSync(s.dir), false);
  });

  test("a product repo that is a linked worktree → repo-is-worktree, nothing made", (t) => {
    const s = setup(t);
    const linked = join(tempDir(t), "linked");
    s.git(s.repo, "worktree", "add", "-q", "-b", "side", linked);
    const make = (): void => createClone({ repo: linked, dir: s.dir, branch: BRANCH, base: s.base, env: s.env });
    assertCode(make, "repo-is-worktree");
    assert.throws(make, /linked worktree/);
    assert.equal(existsSync(s.dir), false);
    // A folder inside the main worktree is still the main worktree.
    mkdirSync(join(s.repo, "sub"));
    createClone({ repo: join(s.repo, "sub"), dir: s.dir, branch: BRANCH, base: s.base, env: s.env });
    assert.equal(s.git(s.dir, "rev-parse", "HEAD"), s.base);
  });

  test("clone config resets credential helpers and refuses push", (t) => {
    const s = setup(t);
    writeFileSync(join(s.home, ".gitconfig"), '[credential]\n\thelper = "!echo password=sf-leaked"\n', { flag: "a" });
    createClone({ repo: s.repo, dir: s.dir, branch: BRANCH, base: s.base, env: s.env });

    const local = (key: string): string => s.git(s.dir, "config", "--local", "--get", key);
    assert.equal(local("commit.gpgsign"), "false");
    assert.equal(local("tag.gpgsign"), "false");
    assert.equal(local("push.default"), "nothing");
    assert.equal(local("core.hooksPath"), join(s.dir, ".git/hooks"));
    // The global helper comes first, then the clone's empty value, which resets the list.
    const helpers = runOk("git", ["-C", s.dir, "config", "--get-all", "credential.helper"], { env: s.env }).stdout;
    assert.equal(helpers, "!echo password=sf-leaked\n\n");
    const fill = run("git", ["-C", s.dir, "credential", "fill"], {
      env: { ...s.env, GIT_TERMINAL_PROMPT: "0" },
      input: "protocol=https\nhost=example.invalid\n\n",
    });
    assert.doesNotMatch(fill.stdout, /password/);

    const bare = join(tempDir(t), "bare.git");
    s.git(s.home, "init", "-q", "--bare", bare);
    const push = run("git", ["-C", s.dir, "push", `file://${bare}`, "HEAD"], { env: s.env });
    assert.notEqual(push.status, 0);
    assert.match(push.stderr, /pushing is not allowed here/);
    assert.equal(s.git(bare, "for-each-ref"), "");
    assert.equal(s.git(bare, "rev-list", "--all"), "");
  });

  test("inputs land in .factory-input and git status stays clean", (t) => {
    const s = cloned(t);
    const src = tempDir(t);
    writeFileSync(join(src, "diff.patch"), "synthetic diff\n");
    mkdirSync(join(src, "notes"));
    writeFileSync(join(src, "notes/a.md"), "synthetic note\n");
    stageInputs(s.dir, "role text\n", "brief text\n", [join(src, "diff.patch"), join(src, "notes")]);

    const input = join(s.dir, ".factory-input");
    assert.equal(readFileSync(join(input, "role.md"), "utf8"), "role text\n");
    assert.equal(readFileSync(join(input, "brief.md"), "utf8"), "brief text\n");
    assert.equal(readFileSync(join(input, "diff.patch"), "utf8"), "synthetic diff\n");
    assert.equal(readFileSync(join(input, "notes/a.md"), "utf8"), "synthetic note\n");
    mkdirSync(join(s.dir, ".factory-output"));
    writeFileSync(join(s.dir, ".factory-output/report.md"), "STATUS: DONE\n");
    assert.equal(s.git(s.dir, "status", "--porcelain", "--ignored=no"), "");
  });

  test("two inputs with one basename → input-collision", (t) => {
    const s = cloned(t);
    const a = tempDir(t);
    const b = tempDir(t);
    for (const d of [a, b]) writeFileSync(join(d, "notes.md"), "synthetic\n");
    assertCode(() => stageInputs(s.dir, "r", "b", [join(a, "notes.md"), join(b, "notes.md")]), "input-collision");
    writeFileSync(join(a, "brief.md"), "synthetic\n");
    assertCode(() => stageInputs(s.dir, "r", "b", [join(a, "brief.md")]), "input-collision");
    assert.equal(existsSync(join(s.dir, ".factory-input")), false);
  });

  test("a .factory-input the base commit tracks (a symlink out) → input-folder-exists, nothing written", (t) => {
    const s = setup(t);
    const outside = tempDir(t);
    symlinkSync(outside, join(s.repo, ".factory-input"));
    s.git(s.repo, "add", ".factory-input");
    s.git(s.repo, "commit", "-q", "-m", "a symlink");
    createClone({ repo: s.repo, dir: s.dir, branch: BRANCH, base: s.git(s.repo, "rev-parse", "HEAD"), env: s.env });
    assertCode(() => stageInputs(s.dir, "r", "b", []), "input-folder-exists");
    assert.deepEqual(readdirSync(outside), []);
  });

  test("a missing input → missing-input", (t) => {
    const s = cloned(t);
    assertCode(() => stageInputs(s.dir, "r", "b", [join(tempDir(t), "nope.md")]), "missing-input");
  });

  test("outputs: report.md to runDir/report.md, the rest under output/; no output folder is fine", (t) => {
    const s = cloned(t);
    const out = join(s.dir, ".factory-output");
    mkdirSync(join(out, "notes"), { recursive: true });
    writeFileSync(join(out, "report.md"), "STATUS: DONE\n");
    writeFileSync(join(out, "design.md"), "synthetic design\n");
    writeFileSync(join(out, "notes/a.md"), "synthetic note\n");
    const runDir = join(tempDir(t), "runs/r0001");
    mkdirSync(runDir, { recursive: true });
    const taken = take(s);
    assert.deepEqual(collectOutputs(taken, runDir), { skipped: 0 });
    assert.equal(readFileSync(join(runDir, "report.md"), "utf8"), "STATUS: DONE\n");
    assert.equal(readFileSync(join(runDir, "output/design.md"), "utf8"), "synthetic design\n");
    assert.equal(readFileSync(join(runDir, "output/notes/a.md"), "utf8"), "synthetic note\n");
    assert.equal(existsSync(join(runDir, "output/report.md")), false);
    assert.equal(existsSync(join(taken.path, ".factory-output")), false);

    const empty = cloned(t);
    const runDir2 = join(tempDir(t), "runs/r0002");
    mkdirSync(runDir2, { recursive: true });
    assert.deepEqual(collectOutputs(take(empty), runDir2), { skipped: 0 });
    assert.deepEqual(readdirSync(runDir2), []);
  });

  test("outputs: the folder is renamed out first; symlinks and hard links are left behind, never followed", (t) => {
    const s = cloned(t);
    const outside = tempDir(t);
    writeFileSync(join(outside, "secret.txt"), "synthetic secret\n");
    writeFileSync(join(outside, "report.md"), "synthetic decoy\n");
    const out = join(s.dir, ".factory-output");
    mkdirSync(out);
    symlinkSync(join(outside, "secret.txt"), join(out, "report.md"));
    symlinkSync(outside, join(out, "linked-dir"));
    writeFileSync(join(s.dir, "tracked.txt"), "synthetic\n");
    runOk("/bin/ln", [join(s.dir, "tracked.txt"), join(out, "hard.txt")]);
    const runDir = join(tempDir(t), "runs/r0001");
    mkdirSync(runDir, { recursive: true });
    const taken = take(s);
    assert.deepEqual(collectOutputs(taken, runDir), { skipped: 3 });
    assert.deepEqual(readdirSync(runDir), []);
    assert.equal(existsSync(join(taken.path, ".factory-output")), false);
    assert.equal(statSync(runnerDir(s.dir)).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(outside).sort(), ["report.md", "secret.txt"]);

    // The output folder itself a symlink to a folder outside: nothing is taken from there.
    const s2 = cloned(t);
    symlinkSync(outside, join(s2.dir, ".factory-output"));
    const runDir2 = join(tempDir(t), "runs/r0002");
    mkdirSync(runDir2, { recursive: true });
    assert.deepEqual(collectOutputs(take(s2), runDir2), { skipped: 1 });
    assert.deepEqual(readdirSync(runDir2), []);
    assert.deepEqual(readdirSync(outside).sort(), ["report.md", "secret.txt"]);
  });

  test("a committed branch comes back as factory/r0001 at the clone's head", (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    commitIn(s, s.dir, "two.txt");
    const head = s.git(s.dir, "rev-parse", "HEAD");
    assert.deepEqual(back(s), { head });
    assert.equal(s.git(s.repo, "rev-parse", `refs/heads/${BRANCH}`), head);
    assert.equal(s.git(s.repo, "remote"), "");
    assert.equal(s.git(s.repo, "branch", "--show-current"), "main");
    assert.equal(existsSync(join(s.repo, ".git/FETCH_HEAD")), false);
  });

  test("a tag smuggled into the bundle is not fetched", (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    s.git(s.dir, "tag", "v9.9.9");
    // The bundle is rewritten with a tag ref beside the branch.
    assert.ok(back(s, tamper(s, `git -C "$SF_CLONE" bundle create -q "$SF_BUNDLE" ${BRANCH} v9.9.9 ^${s.base}`)));
    assert.match(s.git(takenPath(s), "bundle", "list-heads", takenBundle(s)), /refs\/tags\/v9\.9\.9/);
    assert.equal(s.git(s.repo, "tag", "--list"), "");
  });

  test("no new commits → null, no ref", (t) => {
    const s = cloned(t);
    const before = s.git(s.repo, "for-each-ref");
    assert.equal(back(s), null);
    assert.equal(s.git(s.repo, "for-each-ref"), before);
    assert.equal(existsSync(takenBundle(s)), false);
  });

  const SWAPS: [string, string][] = [
    ["a symlink to the real bundle", 'mv "$SF_BUNDLE" "$SF_BUNDLE.real" && ln -s "$SF_BUNDLE.real" "$SF_BUNDLE"'],
    ["a bare repo", 'rm "$SF_BUNDLE" && git init -q --bare "$SF_BUNDLE"'],
    ["a second hard link", 'ln "$SF_BUNDLE" "$SF_BUNDLE.2"'],
    ["a FIFO", 'rm "$SF_BUNDLE" && mkfifo "$SF_BUNDLE"'],
    ["a file with no bundle header", 'echo "synthetic" > "$SF_BUNDLE"'],
    ["its folder swapped for a symlink", 'd=$(dirname "$SF_BUNDLE") && mv "$d" "$d.real" && ln -s "$d.real" "$d"'],
  ];
  for (const [what, script] of SWAPS) {
    test(`the bundle path swapped for ${what} → bad-bundle, no ref`, (t) => {
      const s = cloned(t);
      commitIn(s, s.dir, "one.txt");
      const before = s.git(s.repo, "for-each-ref");
      assertCode(() => back(s, tamper(s, script)), "bad-bundle");
      assert.equal(s.git(s.repo, "for-each-ref"), before);
    });
  }

  test("a malformed object in the bundle fails the fetch's object check, no ref", (t) => {
    const s = cloned(t);
    const tree = s.git(s.dir, "rev-parse", "HEAD^{tree}");
    const body = `tree ${tree}\nparent ${s.base}\nauthor A a@x> 1 +0000\ncommitter C <c@x> 1 +0000\n\nmsg\n`;
    const bad = runOk("git", ["-C", s.dir, "hash-object", "-t", "commit", "--literally", "-w", "--stdin"], {
      env: s.env,
      input: body,
    }).stdout.trim();
    s.git(s.dir, "update-ref", `refs/heads/${BRANCH}`, bad);
    const before = s.git(s.repo, "for-each-ref");
    assertCode(() => back(s), "command-failed");
    assert.equal(s.git(s.repo, "for-each-ref"), before);
  });

  test("the owner's git gets neither the worker's environment nor GIT_* or XDG_* variables", (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    mkdirSync(s.tmp);
    const trace = join(s.tmp, "trace.log");
    const decoy = join(tempDir(t), "decoy.git");
    s.git(s.home, "init", "-q", "--bare", decoy);
    const got = back(s, {
      env: { ...s.env, GIT_TRACE: trace },
      repoEnv: { ...s.env, GIT_DIR: decoy, XDG_CONFIG_HOME: join(s.home, "nowhere") },
    });
    assert.ok(got);
    assert.equal(s.git(s.repo, "rev-parse", `refs/heads/${BRANCH}`), got.head);
    assert.equal(s.git(decoy, "for-each-ref"), "");
    const traced = readFileSync(trace, "utf8");
    assert.match(traced, /bundle.*create/);
    assert.doesNotMatch(traced, /fetch|verify/);
  });

  test("a branch the repo already has → branch-exists, unchanged", (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    s.git(s.repo, "branch", BRANCH);
    assertCode(() => back(s), "branch-exists");
    assert.equal(s.git(s.repo, "rev-parse", `refs/heads/${BRANCH}`), s.base);
  });

  test("a branch that doesn't descend from the base → not-descendant, no ref", (t) => {
    const s = cloned(t);
    s.git(s.dir, "checkout", "-q", "--orphan", "rewritten");
    s.git(s.dir, "commit", "-q", "-m", "a new root");
    s.git(s.dir, "branch", "-f", BRANCH, "rewritten");
    const before = s.git(s.repo, "for-each-ref");
    assertCode(() => back(s), "not-descendant");
    assert.equal(s.git(s.repo, "for-each-ref"), before);
  });

  test("removeClone removes both folders and is idempotent", (t) => {
    const s = cloned(t);
    mkdirSync(join(s.tmp, "cache/locked"), { recursive: true });
    writeFileSync(join(s.tmp, "cache/locked/x"), "synthetic\n");
    chmodSync(join(s.tmp, "cache/locked"), 0o555);
    chmodSync(join(s.dir, ".git"), 0o555);
    removeClone(GONE, s.dir, s.tmp, s.root);
    assert.equal(existsSync(s.dir), false);
    assert.equal(existsSync(s.tmp), false);
    assert.equal(existsSync(runnerDir(s.dir)), false);
    assert.ok(existsSync(join(s.repo, ".git/objects")));
    removeClone(GONE, s.dir, s.tmp, s.root);
  });

  test("removeClone never changes or walks a folder outside through a symlink", (t) => {
    const s = cloned(t);
    const outside = tempDir(t);
    mkdirSync(join(outside, "kept"));
    writeFileSync(join(outside, "kept/x"), "synthetic\n");
    chmodSync(join(outside, "kept"), 0o555);
    mkdirSync(join(s.dir, "locked"));
    symlinkSync(join(outside, "kept"), join(s.dir, "locked/link"));
    chmodSync(join(s.dir, "locked"), 0o555);
    removeClone(GONE, s.dir, s.tmp, s.root);
    assert.equal(existsSync(s.dir), false);
    assert.equal(statSync(join(outside, "kept")).mode & 0o777, 0o555);
    assert.equal(readFileSync(join(outside, "kept/x"), "utf8"), "synthetic\n");
    chmodSync(join(outside, "kept"), 0o755);
  });

  test("removeClone refuses a relative path or one outside the worktrees root", (t) => {
    const s = cloned(t);
    assertCode(() => removeClone(GONE, "r0001", s.tmp, s.root), "bad-path");
    const elsewhere = tempDir(t);
    assertCode(() => removeClone(GONE, elsewhere, s.tmp, s.root), "bad-path");
    assertCode(() => removeClone(GONE, s.dir, join(s.root, "../outside.tmp"), s.root), "bad-path");
    assertCode(() => removeClone(GONE, s.root, s.tmp, s.root), "bad-path");
    assert.ok(existsSync(elsewhere));
    assert.ok(existsSync(s.dir));
  });

  test("workerGone: refused while the run's process group lives, given once it is gone", async (t) => {
    const child = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });
    t.after(() => child.kill("SIGKILL"));
    await once(child, "spawn");
    const pgid = child.pid!;
    assertCode(() => workerGone(pgid, "r0001"), "worker-alive");
    process.kill(-pgid, "SIGKILL");
    await once(child, "exit");
    assert.ok(workerGone(pgid, "r0001"));
    assertCode(() => workerGone(1, "r0001"), "bad-pgid");
    assertCode(() => workerGone(0, "r0001"), "bad-pgid");
    assertCode(() => workerGone(pgid, "r0001 x"), "bad-run-id");
  });

  test("workerGone: a process that left the group (setsid) is found by the run's marker", async (t) => {
    const runId = `r${process.pid}`;
    const pidFile = join(tempDir(t), "pid");
    // The leader starts a process that leaves the group (Node's `detached` calls setsid) and lives
    // on, then exits. Node, not an Apple binary: `ps -E` shows no environment for those.
    const away = `const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"],
      { detached: true, stdio: "ignore" }); require("fs").writeFileSync(process.argv[1], String(c.pid)); c.unref();`;
    const env = { PATH: "/usr/bin:/bin", ...workerEnv({ runTmp: tempDir(t) }, runId) };
    const leader = spawn(process.execPath, ["-e", away, pidFile], { detached: true, stdio: "ignore", env });
    await once(leader, "exit");
    const pid = Number(readFileSync(pidFile, "utf8"));
    t.after(() => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    });
    assert.ok(pid > 1);
    assert.throws(() => process.kill(-leader.pid!, 0), { code: "ESRCH" }, "the group itself is gone");
    assert.deepEqual(runProcesses(runId), [pid]);
    assert.deepEqual(runProcesses(`${runId}0`), [], "another run's id is a different word");
    assertCode(() => workerGone(leader.pid!, runId), "worker-alive");
    process.kill(pid, "SIGKILL");
    for (let i = 0; i < 100 && runProcesses(runId).length > 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(workerGone(leader.pid!, runId));
  });

  test("takeClone: a link at the clone path to a sibling run's clone is refused, and nothing is touched", (t) => {
    const s = cloned(t);
    const sibling = join(s.root, "demo/r0002");
    mkdirSync(join(sibling, ".factory-output"), { recursive: true });
    writeFileSync(join(sibling, ".factory-output/report.md"), "synthetic sibling report\n");
    const aside = join(s.tmp, "moved-aside");
    mkdirSync(s.tmp);
    renameSync(s.dir, aside);
    symlinkSync("../r0002", s.dir);
    assertCode(() => take(s), "bad-clone");
    assert.equal(lstatSync(s.dir).isSymbolicLink(), true);
    assert.deepEqual(readdirSync(join(sibling, ".factory-output")), ["report.md"]);
    assert.equal(existsSync(runnerDir(s.dir)), false);
    assert.equal(existsSync(runnerDir(sibling)), false);
  });

  test("takeClone: moves the checked clone into the runner-only folder, with a fresh tmp; again returns it", (t) => {
    const s = cloned(t);
    const taken = take(s);
    assert.equal(taken.path, join(runnerDir(s.dir), "clone"));
    assert.equal(taken.tmp, join(runnerDir(s.dir), "tmp"));
    assert.equal(existsSync(s.dir), false);
    assert.equal(s.git(taken.path, "rev-parse", "HEAD"), s.base);
    assert.deepEqual(readdirSync(taken.tmp), []);
    assert.equal(statSync(taken.tmp).mode & 0o777, 0o700);
    writeFileSync(join(taken.tmp, "old"), "x");
    assert.deepEqual(take(s), taken);
    assert.deepEqual(readdirSync(taken.tmp), []);
    assertCode(() => takeClone(GONE, join(tempDir(t), "r0001"), s.root), "bad-clone");
    assertCode(() => takeClone(GONE, "r0001", s.root), "bad-clone");
    assertCode(() => takeClone(GONE, join(s.root, "demo/r0009"), s.root), "bad-clone");
  });
});

describe("the worker clone under the sandbox profile", { skip: process.platform !== "darwin" }, () => {
  test("a committed branch comes back as factory/r0001 at the clone's head, with the real profile", (t) => {
    const s = cloned(t);
    mkdirSync(s.tmp);
    const p: SandboxPaths = {
      home: s.home,
      clone: s.dir,
      runTmp: s.tmp,
      workerClaudeDir: join(s.home, ".config/software-factory/claude"),
      repo: s.repo,
      codeRoot: join(s.home, "repos"),
      workspace: join(s.home, "factories/demo"),
      factoriesRoot: join(s.home, "factories"),
      worktreesRoot: join(s.home, ".factory-worktrees"),
      pluginRoot: join(s.home, "plugins/software-factory"),
      extraWritable: [],
      extraDenyRead: [],
    };
    mkdirSync(p.workerClaudeDir, { recursive: true });
    const prefix = ["/usr/bin/sandbox-exec", "-p", sandboxProfile(p)];
    const env = { HOME: s.home, PATH: "/usr/bin:/bin", LANG: "C", GIT_CONFIG_NOSYSTEM: "1", ...workerEnv(p, "r0001") };
    stageInputs(s.dir, "role\n", "brief\n", []);

    // The worker's side: a commit in the clone, inside the sandbox.
    const script = 'cd "$1" && echo x > x.txt && git add x.txt && git commit -q -m "add x" && git rev-parse HEAD';
    const commit = run(prefix[0]!, [...prefix.slice(1), "/bin/sh", "-c", script, "sh", s.dir], { env });
    assert.equal(commit.status, 0, commit.stderr);
    const head = commit.stdout.trim();
    const denied = run(prefix[0]!, [...prefix.slice(1), "/bin/sh", "-c", 'echo x > "$1/x.txt"', "sh", s.repo], { env });
    assert.match(denied.stderr, /Operation not permitted/);
    // The runner-only folder beside the clone is out of the worker's reach.
    mkdirSync(runnerDir(s.dir), { mode: 0o700 });
    const write = ["/bin/sh", "-c", 'echo x > "$1/x"', "sh", runnerDir(s.dir)];
    const runner = run(prefix[0]!, [...prefix.slice(1), ...write], { env });
    assert.match(runner.stderr, /Operation not permitted/);

    // The bundle step runs on the taken clone, under a profile for where it is now.
    const taken = take(s);
    const q: SandboxPaths = { ...p, clone: taken.path, runTmp: taken.tmp };
    const stepPrefix = ["/usr/bin/sandbox-exec", "-p", sandboxProfile(q)];
    const stepEnv = { ...env, ...workerEnv(q, "r0001") };
    const got = bringBranchBack(taken, {
      repo: s.repo,
      branch: BRANCH,
      base: s.base,
      sandboxPrefix: stepPrefix,
      env: stepEnv,
      repoEnv: s.env,
    });
    assert.deepEqual(got, { head });
    assert.equal(s.git(s.repo, "rev-parse", `refs/heads/${BRANCH}`), head);
  });
});
