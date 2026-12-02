import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { run, runOk } from "../src/lib/proc.ts";
import { bringBranchBack, collectOutputs, createClone, noWorkerStarted, ownerGitEnv, removeClone } from "../src/run/clone.ts";
import { reapRun, runnerDir, runProcesses, stageInputs, takeClone, workerGone } from "../src/run/clone.ts";
import { markerGone, reapMarked, StuckError, toolHook, unlock } from "../src/run/clone.ts";
import { escapeControls, escaped } from "../src/lib/escape.ts";
import { RunRecorder } from "../src/run/record.ts";
import type { RunRecord } from "../src/run/status.ts";
import { Writable } from "node:stream";
import type { BroughtBack, TakenClone } from "../src/run/clone.ts";
import { sandboxProfile, workerEnv } from "../src/run/profile.ts";
import type { SandboxPaths } from "../src/run/profile.ts";
import { claudeRules, workerClaudeDir } from "./helpers/rules.ts";
import { gitEnv, TEST_RUN, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";
import { aclCanary, linkTrap, swapForLink, unlockTree } from "./helpers/acl.ts";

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

/** True when something (a link included) is at `path`. */
function lstatOrGone(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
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
  stepTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  repoEnv?: NodeJS.ProcessEnv;
}

/** Where `takeClone` moves `s`'s clone, and the runner's own copy of the bundle. */
const takenPath = (s: Setup): string => join(runnerDir(s.dir), "clone");
const takenBundle = (s: Setup): string => join(runnerDir(s.dir), "branch.bundle");

/** Run r0001's folder, where its own-commits file goes. */
function runFolder(s: Setup): string {
  const dir = join(s.home, "runs/r0001");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Takes `s`'s clone and brings run r0001's branch back from it, through a bundle. */
function back(s: Setup, o: BackOptions = {}): Promise<BroughtBack> {
  return bringBranchBack(takeClone(GONE, s.dir, s.root), {
    repo: s.repo,
    branch: BRANCH,
    base: s.base,
    sandboxPrefix: o.sandboxPrefix ?? [],
    env: o.env ?? s.env,
    repoEnv: o.repoEnv ?? s.env,
    runId: TEST_RUN,
    runsDir: join(s.home, "runs"),
    runDir: runFolder(s),
    stopped: () => false,
    ...(o.stepTimeoutMs !== undefined ? { stepTimeoutMs: o.stepTimeoutMs } : {}),
  });
}

/**
 * A sandbox prefix that stands in for a worker who controls the sandboxed step: in place of
 * `bundle create`, it runs `script` (with $SF_CLONE set, and the command as "$@"), whose stdout is
 * what the runner gets as the bundle. Every other command runs as given.
 */
function tamper(s: Setup, script: string): BackOptions {
  const swap = `case "$*" in *"bundle create"*) ${script};; *) exec "$@";; esac`;
  return { sandboxPrefix: ["/bin/sh", "-c", swap, "sh"], env: { ...s.env, SF_CLONE: takenPath(s) } };
}

/** `s`'s clone, taken. */
const take = (s: Setup): TakenClone => takeClone(GONE, s.dir, s.root);

/** `setup`, with the repo holding an initialized submodule, and the clone made at that commit. */
function withSubmodule(t: TestContext): Setup & { subsrc: string } {
  const s = setup(t);
  const subsrc = join(tempDir(t), "subsrc");
  mkdirSync(subsrc);
  s.git(subsrc, "init", "-q", "-b", "main");
  commitIn(s, subsrc, "s.txt");
  s.git(s.repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", subsrc, "sub");
  s.git(s.repo, "commit", "-q", "-m", "add submodule");
  appendFileSync(join(s.home, ".gitconfig"), '[protocol "file"]\n\tallow = always\n');
  const s2 = { ...s, base: s.git(s.repo, "rev-parse", "HEAD"), subsrc };
  createClone({ repo: s2.repo, dir: s2.dir, branch: BRANCH, base: s2.base, env: s2.env });
  return s2;
}

/** Every path under `dir`, folders marked with a trailing `/`. */
function tree(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    if (lstatSync(join(dir, r)).isDirectory()) out.push(`${r}/`, ...tree(dir, r));
    else out.push(r);
  }
  return out;
}

/** Runs `chflags` (the tests set and clear the user immutable flag with it). */
const chflags = (...args: string[]): void => void runOk("/usr/bin/chflags", args);

/** Asserts `fn` throws a FactoryError with `code`. */
function assertCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (e: unknown) => e instanceof FactoryError && e.code === code);
}

async function rejectsCode(fn: () => Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(fn, (e: unknown) => e instanceof FactoryError && e.code === code);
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
  });

  test("a repo whose objects aren't inside it → objects-outside-repo, nothing made", (t) => {
    const s = setup(t);
    const make = (repo: string): void => createClone({ repo, dir: s.dir, branch: BRANCH, base: s.base, env: s.env });
    // A subfolder of the repo: the sandbox would read back only the subfolder.
    mkdirSync(join(s.repo, "sub"));
    assertCode(() => make(join(s.repo, "sub")), "objects-outside-repo");
    // A separate git dir, and a submodule's checkout, whose objects are in the superproject's .git.
    const separate = join(tempDir(t), "separate");
    s.git(tempDir(t), "init", "-q", "-b", "main", `--separate-git-dir=${join(tempDir(t), "gitdir")}`, separate);
    commitIn(s, separate, "a.txt");
    assertCode(() => make(separate), "objects-outside-repo");
    const sub = withSubmodule(t);
    assertCode(() => make(join(sub.repo, "sub")), "objects-outside-repo");
    assert.equal(existsSync(s.dir), false);
    // The repo's top folder clones, under any spelling of its case.
    make(s.repo.toUpperCase());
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

  test("outputs: a read-only output folder and a mode-000 subfolder are still collected", (t) => {
    const s = cloned(t);
    const out = join(s.dir, ".factory-output");
    mkdirSync(join(out, "hidden"), { recursive: true });
    writeFileSync(join(out, "report.md"), "STATUS: DONE\n");
    writeFileSync(join(out, "hidden/a.md"), "synthetic\n");
    chmodSync(join(out, "hidden"), 0o000);
    chmodSync(out, 0o555);
    const runDir = join(tempDir(t), "runs/r0001");
    mkdirSync(runDir, { recursive: true });
    assert.deepEqual(collectOutputs(take(s), runDir), { skipped: 0 });
    assert.equal(readFileSync(join(runDir, "report.md"), "utf8"), "STATUS: DONE\n");
    assert.equal(readFileSync(join(runDir, "output/hidden/a.md"), "utf8"), "synthetic\n");
  });

  test("outputs: an immutable file stays behind, counted; a failure that can't be helped is a collect-failed", (t) => {
    const s = cloned(t);
    const out = join(s.dir, ".factory-output");
    mkdirSync(out);
    writeFileSync(join(out, "pinned.md"), "synthetic\n");
    chflags("uchg", join(out, "pinned.md"));
    const runDir = join(tempDir(t), "runs/r0001");
    mkdirSync(runDir, { recursive: true });
    const taken = take(s);
    try {
      assert.deepEqual(collectOutputs(taken, runDir), { skipped: 1 });
    } finally {
      chflags("-R", "nouchg", runnerDir(s.dir));
    }
    // The run folder unwritable: the error comes back as a FactoryError.
    const s2 = cloned(t);
    mkdirSync(join(s2.dir, ".factory-output"));
    writeFileSync(join(s2.dir, ".factory-output/a.md"), "synthetic\n");
    const locked = join(tempDir(t), "locked");
    mkdirSync(locked, { mode: 0o555 });
    assertCode(() => collectOutputs(take(s2), join(locked, "run")), "collect-failed");
    // A run folder that refuses the report: never counted as the worker's leftover.
    const s3 = cloned(t);
    mkdirSync(join(s3.dir, ".factory-output"));
    writeFileSync(join(s3.dir, ".factory-output/report.md"), "STATUS: DONE\n");
    const readOnly = join(tempDir(t), "run");
    mkdirSync(readOnly, { mode: 0o555 });
    assertCode(() => collectOutputs(take(s3), readOnly), "collect-failed");
  });

  test("outputs: .git, .claude, CLAUDE.md, CLAUDE.local.md, AGENTS.md and .mcp.json are never collected, in any case, at any depth", (t) => {
    const s = cloned(t);
    const out = join(s.dir, ".factory-output");
    // One spelling per folder: the macOS file system would make two spellings one file.
    const files = [".git/config", ".Claude/settings.json", "Claude.MD", "agents.MD", ".MCP.json"];
    files.push("deep/claude.md", "deep/CLAUDE.local.MD", "deep/AGENTS.md");
    // Look-alikes that fold onto a name: a long s (upper-cases to S) and full-width letters (NFKC).
    files.push("odd/agent\u017f.md", "odd/.mcp.j\u017fon", "wide/\uff23\uff2c\uff21\uff35\uff24\uff25.md");
    for (const file of files) {
      mkdirSync(dirname(join(out, file)), { recursive: true });
      writeFileSync(join(out, file), "synthetic\n");
    }
    writeFileSync(join(out, "deep/notes.md"), "synthetic\n");
    const runDir = join(tempDir(t), "runs/r0001");
    mkdirSync(runDir, { recursive: true });
    assert.deepEqual(collectOutputs(take(s), runDir), { skipped: 11 });
    assert.deepEqual(tree(runDir), ["output/", "output/deep/", "output/deep/notes.md"]);
  });

  test("a committed branch comes back as factory/r0001 at the clone's head", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    commitIn(s, s.dir, "two.txt");
    const head = s.git(s.dir, "rev-parse", "HEAD");
    assert.deepEqual(await back(s), { head });
    assert.equal(s.git(s.repo, "rev-parse", `refs/heads/${BRANCH}`), head);
    assert.equal(s.git(s.repo, "remote"), "");
    assert.equal(s.git(s.repo, "branch", "--show-current"), "main");
    assert.equal(existsSync(join(s.repo, ".git/FETCH_HEAD")), false);
  });

  test("a tag smuggled into the bundle is not fetched", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    s.git(s.dir, "tag", "v9.9.9");
    // The bundle is rewritten with a tag ref beside the branch.
    assert.ok(await back(s, tamper(s, `git -C "$SF_CLONE" bundle create -q - ${BRANCH} v9.9.9 ^${s.base}`)));
    assert.match(s.git(takenPath(s), "bundle", "list-heads", takenBundle(s)), /refs\/tags\/v9\.9\.9/);
    assert.equal(s.git(s.repo, "tag", "--list"), "");
  });

  test("no new commits → null, no ref", async (t) => {
    const s = cloned(t);
    const before = s.git(s.repo, "for-each-ref");
    assert.equal(await back(s), null);
    assert.equal(s.git(s.repo, "for-each-ref"), before);
    assert.equal(existsSync(takenBundle(s)), false);
  });

  test("the bundle comes through the sandboxed step's stdout into the runner's own file", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    const log = join(tempDir(t), "argv.log");
    const record = { sandboxPrefix: ["/bin/sh", "-c", 'echo "$*" >> "$SF_LOG"; exec "$@"', "sh"] };
    const got = await back(s, { ...record, env: { ...s.env, SF_LOG: log } });
    assert.ok(got);
    const create = readFileSync(log, "utf8").split("\n").find((l) => l.includes("bundle create"));
    assert.match(create ?? "", new RegExp(` bundle create -q - refs/heads/${BRANCH} \\^${s.base}$`));
    assert.deepEqual(readdirSync(join(runnerDir(s.dir), "tmp")), [], "nothing in the step's own folder");
    assert.equal(statSync(takenBundle(s)).mode & 0o777, 0o600);
    // The fetch read the runner's file: the new branch's reflog names it.
    const reflog = readFileSync(join(s.repo, ".git/logs/refs/heads", BRANCH), "utf8");
    assert.ok(reflog.includes(takenBundle(s)), reflog);
  });

  const BAD_STDOUT: [string, string][] = [
    ["no bundle header", 'echo "synthetic"'],
    ["a capability other than @object-format", '"$@" | sed "1s/.*/# v3 git bundle\\n@unknown=1/"'],
    ["a header that doesn't end within 64 KiB", "printf '# v2 git bundle\\n'; head -c 70000 /dev/zero | tr '\\0' a"],
    ["a header line that is neither a prerequisite nor a ref", '"$@" | sed "1s/.*/# v2 git bundle\\nnot a ref line/"'],
    ["a partial (@filter) bundle", 'git -C "$SF_CLONE" bundle create -q - --filter=blob:none "$SF_REF" "^$SF_BASE"'],
  ];
  for (const [what, script] of BAD_STDOUT) {
    test(`a bundle with ${what} → bad-bundle, no ref`, async (t) => {
      const s = cloned(t);
      commitIn(s, s.dir, "one.txt");
      const before = s.git(s.repo, "for-each-ref");
      const o = tamper(s, script);
      o.env = { ...o.env, SF_REF: `refs/heads/${BRANCH}`, SF_BASE: s.base };
      await rejectsCode(() => back(s, o), "bad-bundle");
      assert.equal(s.git(s.repo, "for-each-ref"), before);
    });
  }

  test("a v3 bundle with its @object-format capability is accepted", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    const head = s.git(s.dir, "rev-parse", "HEAD");
    const v3 = 'git -C "$SF_CLONE" bundle create -q --version=3 - "$SF_REF" "^$SF_BASE"';
    const o = tamper(s, v3);
    o.env = { ...o.env, SF_REF: `refs/heads/${BRANCH}`, SF_BASE: s.base };
    assert.deepEqual(await back(s, o), { head });
    assert.match(readFileSync(takenBundle(s), "latin1"), /^# v3 git bundle\n@object-format=sha1\n/);
  });

  test("the bundle step's stdout is a pipe the runner reads (Node's is a socket pair), never a file", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    const check = '{ [ -S /dev/stdout ] || [ -p /dev/stdout ]; } && [ ! -f /dev/stdout ] || { echo "not a pipe" >&2; exit 1; }';
    assert.ok(await back(s, tamper(s, `${check}; exec "$@"`)));
  });

  /** Whether `pid` (read from `file`) is still alive. */
  const alive = (file: string): boolean => {
    try {
      process.kill(Number(readFileSync(file, "utf8")), 0);
      return true;
    } catch {
      return false;
    }
  };
  const killLater = (t: TestContext, file: string): void =>
    t.after(() => {
      try {
        process.kill(Number(readFileSync(file, "utf8")), "SIGKILL");
      } catch {}
    });

  test("a bundle step that leaves a process behind in its group: it is killed, and the branch comes back", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    const pidFile = join(tempDir(t), "pid");
    killLater(t, pidFile);
    const o = tamper(s, '"$@"; /bin/sleep 30 </dev/null >/dev/null 2>&1 & echo $! > "$SF_PID"');
    o.env = { ...o.env, SF_PID: pidFile };
    assert.ok(await back(s, o));
    assert.equal(alive(pidFile), false, "the leftover in the step's group was killed");
  });

  test("a bundle step that leaves a marked process outside its group: it is killed, the branch comes back", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    const pidFile = join(tempDir(t), "pid");
    killLater(t, pidFile);
    // Node, not an Apple binary, so `ps -E` shows its marker; `detached` calls setsid.
    const away = `const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"],
      { detached: true, stdio: "ignore" }); require("fs").writeFileSync(process.env.SF_PID, String(c.pid)); c.unref();`;
    const o = tamper(s, `"$@"; ${JSON.stringify(process.execPath)} -e '${away}'`);
    o.env = { ...o.env, ...workerEnv({ runTmp: tempDir(t) }, TEST_RUN), SF_PID: pidFile };
    assert.ok(await back(s, o));
    assert.equal(alive(pidFile), false, "the marked process that left the group was killed");
  });

  test("a bundle step that times out: its group is killed, command-failed, no ref", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    const pidFile = join(tempDir(t), "pid");
    killLater(t, pidFile);
    const before = s.git(s.repo, "for-each-ref");
    // The leftover holds the pipe open, so the step only ends at its timeout.
    const o = tamper(s, '"$@"; /bin/sleep 30 & echo $! > "$SF_PID"');
    o.env = { ...o.env, SF_PID: pidFile };
    const started = Date.now();
    await rejectsCode(() => back(s, { ...o, stepTimeoutMs: 1000 }), "command-failed");
    assert.ok(Date.now() - started < 10_000);
    assert.equal(alive(pidFile), false, "the step's group was killed at the timeout");
    assert.equal(s.git(s.repo, "for-each-ref"), before);
    assert.equal(existsSync(takenBundle(s)), false);
  });

  test("the taken clone swapped for a link during a sandboxed step → bad-clone, no ref", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    const before = s.git(s.repo, "for-each-ref");
    const swap = '"$@" && mv "$SF_CLONE" "$SF_CLONE.x" && ln -s "$SF_CLONE.x" "$SF_CLONE"';
    await rejectsCode(() => back(s, tamper(s, swap)), "bad-clone");
    assert.equal(s.git(s.repo, "for-each-ref"), before);
  });

  test("a malformed object in the bundle fails the fetch's object check, no ref", async (t) => {
    const s = cloned(t);
    const tree = s.git(s.dir, "rev-parse", "HEAD^{tree}");
    const body = `tree ${tree}\nparent ${s.base}\nauthor A a@x> 1 +0000\ncommitter C <c@x> 1 +0000\n\nmsg\n`;
    const bad = runOk("git", ["-C", s.dir, "hash-object", "-t", "commit", "--literally", "-w", "--stdin"], {
      env: s.env,
      input: body,
    }).stdout.trim();
    s.git(s.dir, "update-ref", `refs/heads/${BRANCH}`, bad);
    const before = s.git(s.repo, "for-each-ref");
    await rejectsCode(() => back(s), "command-failed");
    assert.equal(s.git(s.repo, "for-each-ref"), before);
  });

  test("the owner's initialized submodule: the fetch never recurses into it; only the one ref changes", async (t) => {
    const s = withSubmodule(t);
    // The submodule's origin moves on, and the worker points the gitlink at that new commit.
    commitIn(s, s.subsrc, "later.txt");
    s.git(s.dir, "update-index", "--cacheinfo", `160000,${s.git(s.subsrc, "rev-parse", "HEAD")},sub`);
    s.git(s.dir, "commit", "-q", "-m", "bump the submodule");
    const sub = join(s.repo, ".git/modules/sub");
    const subBefore = tree(sub);
    const subRefs = s.git(sub, "for-each-ref");
    const before = s.git(s.repo, "for-each-ref", "--format=%(refname)");
    const got = await back(s);
    assert.ok(got);
    assert.deepEqual(tree(sub), subBefore, "nothing written in .git/modules/sub");
    assert.equal(s.git(sub, "for-each-ref"), subRefs);
    const after = s.git(s.repo, "for-each-ref", "--format=%(refname)");
    assert.deepEqual(after.split("\n").filter((r) => !before.split("\n").includes(r)), [`refs/heads/${BRANCH}`]);
  });

  test("a new root that bumps the gitlink to an unknown commit → not-descendant, no ref left", async (t) => {
    const s = withSubmodule(t);
    s.git(s.dir, "checkout", "-q", "--orphan", "rewritten");
    s.git(s.dir, "commit", "-q", "-m", "a new root");
    s.git(s.dir, "update-index", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
    s.git(s.dir, "commit", "-q", "-m", "bump");
    s.git(s.dir, "branch", "-f", BRANCH, "rewritten");
    const before = s.git(s.repo, "for-each-ref");
    await rejectsCode(() => back(s), "not-descendant");
    assert.equal(s.git(s.repo, "for-each-ref"), before);
  });

  test("a failure after the fetch has made the ref → the ref is removed again", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    // A git first on the owner's PATH that fails the step right after the fetch.
    const real = runOk("/usr/bin/which", ["git"]).stdout.trim();
    const bin = tempDir(t);
    const shim = join(bin, "git");
    const log = join(bin, "log");
    writeFileSync(shim, `#!/bin/sh\necho "$*" >> "${log}"\ncase "$*" in *"rev-parse --verify"*) exit 1;; esac\nexec "${real}" "$@"\n`);
    chmodSync(shim, 0o755);
    const before = s.git(s.repo, "for-each-ref");
    await rejectsCode(() => back(s, { repoEnv: { ...s.env, PATH: `${bin}:${s.env.PATH ?? ""}` } }), "command-failed");
    assert.equal(s.git(s.repo, "for-each-ref"), before);
    assert.match(readFileSync(log, "utf8"), / fetch .*--recurse-submodules=no --no-auto-maintenance /, "the fetch ran");
  });

  test("ownerGitEnv keeps GIT_CONFIG_NOSYSTEM and drops every other GIT_* and XDG_* variable", () => {
    const env = { PATH: "/usr/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_DIR: "/x", GIT_CONFIG_GLOBAL: "/y", XDG_CONFIG_HOME: "/z" };
    assert.deepEqual(ownerGitEnv(env), { PATH: "/usr/bin", GIT_CONFIG_NOSYSTEM: "1" });
  });

  test("the owner's git gets neither the worker's environment nor GIT_* or XDG_* variables", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    mkdirSync(s.tmp);
    const trace = join(s.tmp, "trace.log");
    const decoy = join(tempDir(t), "decoy.git");
    s.git(s.home, "init", "-q", "--bare", decoy);
    const got = await back(s, {
      env: { ...s.env, GIT_TRACE: trace },
      repoEnv: { ...s.env, GIT_DIR: decoy, XDG_CONFIG_HOME: join(s.home, "nowhere") },
    });
    assert.ok(got && "head" in got);
    assert.equal(s.git(s.repo, "rev-parse", `refs/heads/${BRANCH}`), got.head);
    assert.equal(s.git(decoy, "for-each-ref"), "");
    const traced = readFileSync(trace, "utf8");
    assert.match(traced, /bundle.*create/);
    assert.doesNotMatch(traced, /fetch|verify/);
  });

  test("a branch the repo already has → branch-exists, unchanged", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    s.git(s.repo, "branch", BRANCH);
    await rejectsCode(() => back(s), "branch-exists");
    assert.equal(s.git(s.repo, "rev-parse", `refs/heads/${BRANCH}`), s.base);
  });

  test("a worker that force-adds .factory-output/report.md in a commit → reserved-path (65), nothing fetched", async (t) => {
    const s = cloned(t);
    commitIn(s, s.dir, "one.txt");
    mkdirSync(join(s.dir, ".factory-output"));
    writeFileSync(join(s.dir, ".factory-output/report.md"), "STATUS: DONE\n");
    s.git(s.dir, "add", "-f", ".factory-output/report.md");
    s.git(s.dir, "commit", "-q", "-m", "the report");
    const head = s.git(s.dir, "rev-parse", "HEAD");
    const before = s.git(s.repo, "for-each-ref");
    await assert.rejects(
      () => back(s),
      (e: unknown) => e instanceof FactoryError && e.code === "reserved-path" && e.exitCode === 65,
    );
    assert.equal(s.git(s.repo, "for-each-ref"), before);
    assert.notEqual(run("git", ["-C", s.repo, "cat-file", "-e", head], { env: s.env }).status, 0, "no object fetched");
    assert.equal(existsSync(join(runnerDir(s.dir), "check.git")), false, "the check's repo is removed");
  });

  const RESERVED: [string, string[]][] = [
    ["a .factory-input at any depth", ["src/deep/.factory-input/role.md"]],
    ["a staging folder's name in another case", [".Factory-Output/report.md"]],
    ["a staging folder's name as a file", ["docs/.factory-input"]],
  ];
  for (const [what, files] of RESERVED) {
    test(`${what} → reserved-path, no ref`, async (t) => {
      const s = cloned(t);
      for (const file of files) {
        mkdirSync(dirname(join(s.dir, file)), { recursive: true });
        writeFileSync(join(s.dir, file), "synthetic\n");
        s.git(s.dir, "add", "-f", "--", file);
      }
      s.git(s.dir, "commit", "-q", "-m", "staged");
      const before = s.git(s.repo, "for-each-ref");
      await rejectsCode(() => back(s), "reserved-path");
      assert.equal(s.git(s.repo, "for-each-ref"), before);
    });
  }

  test("a staging folder committed, then removed in a later commit → reserved-path: the history holds it", async (t) => {
    const s = cloned(t);
    mkdirSync(join(s.dir, ".factory-input"), { recursive: true });
    writeFileSync(join(s.dir, ".factory-input/notes.md"), "synthetic\n");
    s.git(s.dir, "add", "-f", ".factory-input/notes.md");
    s.git(s.dir, "commit", "-q", "-m", "staged");
    s.git(s.dir, "rm", "-q", "-r", "--cached", ".factory-input");
    s.git(s.dir, "commit", "-q", "-m", "unstaged");
    commitIn(s, s.dir, "one.txt");
    const before = s.git(s.repo, "for-each-ref");
    await rejectsCode(() => back(s), "reserved-path");
    assert.equal(s.git(s.repo, "for-each-ref"), before);
  });

  test("a name that only contains a staging folder's name comes back", async (t) => {
    const s = cloned(t);
    mkdirSync(join(s.dir, "docs"));
    writeFileSync(join(s.dir, "docs/.factory-inputs.md"), "synthetic\n");
    s.git(s.dir, "add", "docs/.factory-inputs.md");
    s.git(s.dir, "commit", "-q", "-m", "docs");
    const head = s.git(s.dir, "rev-parse", "HEAD");
    assert.deepEqual(await back(s), { head });
    assert.equal(existsSync(join(runnerDir(s.dir), "check.git")), false);
  });

  test("a branch that doesn't descend from the base → not-descendant, no ref", async (t) => {
    const s = cloned(t);
    s.git(s.dir, "checkout", "-q", "--orphan", "rewritten");
    s.git(s.dir, "commit", "-q", "-m", "a new root");
    s.git(s.dir, "branch", "-f", BRANCH, "rewritten");
    const before = s.git(s.repo, "for-each-ref");
    await rejectsCode(() => back(s), "not-descendant");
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

  test("removeClone and takeClone: a read-only clone and run temp (mode 555) still go", (t) => {
    const s = cloned(t);
    mkdirSync(s.tmp);
    writeFileSync(join(s.tmp, "x"), "synthetic\n");
    chmodSync(s.dir, 0o555);
    chmodSync(s.tmp, 0o555);
    removeClone(GONE, s.dir, s.tmp, s.root);
    assert.equal(existsSync(s.dir), false);
    assert.equal(existsSync(s.tmp), false);
    assert.equal(existsSync(runnerDir(s.dir)), false);

    const s2 = cloned(t);
    chmodSync(s2.dir, 0o555);
    const taken = take(s2);
    assert.equal(s2.git(taken.path, "rev-parse", "HEAD"), s2.base);
    chmodSync(taken.path, 0o555);
    removeClone(GONE, s2.dir, s2.tmp, s2.root);
    assert.equal(existsSync(runnerDir(s2.dir)), false);
  });

  test("immutable flags the worker set: on the clone folder, and on a file inside, are cleared and it all goes", (t) => {
    const s = cloned(t);
    writeFileSync(join(s.dir, "locked.txt"), "synthetic\n");
    chflags("uchg", join(s.dir, "locked.txt"));
    chflags("uchg", s.dir);
    const taken = take(s);
    assert.ok(existsSync(join(taken.path, "locked.txt")));
    removeClone(GONE, s.dir, s.tmp, s.root);
    assert.equal(existsSync(runnerDir(s.dir)), false);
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

  test("removeClone never follows a link out of the clone or its run temp when it must clear ACLs: a canary's ACLs, flag and modes are left", (t) => {
    // The canary's hook first: no other hook's failure can skip it. Then the clean-up of the folders, before they are made.
    const canary = aclCanary(t);
    let s: Setup | undefined;
    t.after(() => s && unlockTree(s.root));
    s = cloned(t);
    linkTrap(s.dir, "d", canary);
    linkTrap(s.tmp, "d", canary);
    removeClone(GONE, s.dir, s.tmp, s.root);
    assert.equal(existsSync(s.dir), false);
    assert.equal(existsSync(s.tmp), false);
    assert.equal(existsSync(runnerDir(s.dir)), false);
    assert.deepEqual(canary.intact(), []);
    // The run temp itself a link to the canary folder, beside a clone that must be unlocked: the link goes, the canary stays.
    linkTrap(s.dir, "d", canary);
    symlinkSync(canary.dir, s.tmp);
    removeClone(GONE, s.dir, s.tmp, s.root);
    assert.equal(existsSync(runnerDir(s.dir)), false);
    assert.equal(lstatOrGone(s.tmp), false);
    assert.deepEqual(canary.intact(), []);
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
    assertCode(() => workerGone(pgid, TEST_RUN), "worker-alive");
    process.kill(-pgid, "SIGKILL");
    await once(child, "exit");
    assert.ok(workerGone(pgid, TEST_RUN));
    assertCode(() => workerGone(1, TEST_RUN), "bad-pgid");
    assertCode(() => workerGone(0, TEST_RUN), "bad-pgid");
    assertCode(() => workerGone(pgid, `${TEST_RUN} x`), "bad-run-id");
    // A bare run id is every factory's: only the qualified one names this run.
    assertCode(() => workerGone(pgid, "r0001"), "bad-run-id");
  });

  test("workerGone: a process that left the group (setsid) is found by the run's marker", async (t) => {
    const runId = TEST_RUN;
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
    assert.deepEqual(runProcesses(`u${process.pid}.r0001`), [], "another project's run of the same number");
    assertCode(() => workerGone(leader.pid!, runId), "worker-alive");
    process.kill(pid, "SIGKILL");
    for (let i = 0; i < 100 && runProcesses(runId).length > 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(workerGone(leader.pid!, runId));
  });

  test("reapMarked ends a marked process and returns a proof; markerGone gives none while one lives", async (t) => {
    const runId = TEST_RUN;
    const env = { PATH: "/usr/bin:/bin", ...workerEnv({ runTmp: tempDir(t) }, runId) };
    // Node, not an Apple binary: `ps -E` shows no environment for those.
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore", env });
    t.after(() => child.kill("SIGKILL"));
    await once(child, "spawn");
    for (let i = 0; i < 100 && runProcesses(runId).length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(runProcesses(runId), [child.pid]);
    assert.equal(markerGone(runId), undefined);
    const exited = once(child, "exit");
    assert.ok(reapMarked(runId, 5000));
    await exited;
    assert.deepEqual(runProcesses(runId), []);
    assert.ok(markerGone(runId));
    assertCode(() => reapMarked(`${runId} x`, 100), "bad-run-id");
  });

  test("reapRun: ends the run's group and its marked escapees, then gives the proof", async (t) => {
    const runId = TEST_RUN;
    const pidFile = join(tempDir(t), "pids");
    // The leader leaves one process in its group and one that left it (setsid) with the marker,
    // then exits, as a worker does: the runner reaps once the worker itself has exited.
    const away = `const { spawn } = require("child_process"); const sleep = ["-e", "setTimeout(() => {}, 30000)"];
      const inGroup = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
      const left = spawn(process.execPath, sleep, { detached: true, stdio: "ignore" });
      require("fs").writeFileSync(process.argv[1], inGroup.pid + " " + left.pid); process.exit(0);`;
    const env = { PATH: "/usr/bin:/bin", ...workerEnv({ runTmp: tempDir(t) }, runId) };
    const leader = spawn(process.execPath, ["-e", away, pidFile], { detached: true, stdio: "ignore", env });
    await once(leader, "exit");
    const pids = readFileSync(pidFile, "utf8").split(" ").map(Number);
    t.after(() => {
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    });
    assertCode(() => workerGone(leader.pid!, runId), "worker-alive");
    assert.ok(reapRun(leader.pid!, runId, 5000));
    const gone = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ESRCH";
      }
    };
    // Killed ones are reaped by launchd, a moment later.
    for (let i = 0; i < 100 && !pids.every(gone); i++) await new Promise((r) => setTimeout(r, 20));
    for (const pid of pids) assert.ok(gone(pid), `${pid} is gone`);
    // A pgid that isn't one process group's is refused before anything is killed (kill(-1) is everyone).
    assertCode(() => reapRun(1, runId, 100), "bad-pgid");
    assertCode(() => reapRun(0, runId, 100), "bad-pgid");
  });

  test("runOk's message shows a long or multi-line argument by its first line only", () => {
    const profile = `(version 1)\n(allow default)\n${"x".repeat(200)}`;
    const err = (() => {
      try {
        runOk("/bin/sh", ["-c", "exit 3", profile]);
      } catch (e) {
        return e as FactoryError;
      }
      return undefined;
    })();
    assert.ok(err);
    assert.equal(err.code, "command-failed");
    assert.ok(err.message.includes("(version 1)…"), err.message);
    assert.ok(!err.message.includes("(allow default)"), err.message);
    assert.ok(!err.message.includes("\n"), err.message);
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

  test("takeClone and removeClone refuse a path with a . or .. part, or a trailing /, and touch nothing", (t) => {
    const s = cloned(t);
    const odd = [`${s.root}/demo/../demo/r0001`, `${s.dir}/.`, `${s.dir}/`, `${s.dir}/../r0001`];
    for (const dir of odd) {
      assertCode(() => takeClone(GONE, dir, s.root), "bad-clone");
      assertCode(() => removeClone(GONE, dir, s.tmp, s.root), "bad-path");
      assertCode(() => removeClone(GONE, s.dir, `${dir}.tmp/.`, s.root), "bad-path");
    }
    assert.equal(s.git(s.dir, "rev-parse", "HEAD"), s.base);
    assert.equal(existsSync(runnerDir(s.dir)), false);
  });

  test("takeClone and removeClone: a clone or run temp a flag keeps from moving, swapped for a link to a canary just before any one command that unlocks it: each is link-safe (-h), the canary left", (t) => {
    // The canary's hook first, then the clean-up of the folders, before they are made.
    const canary = aclCanary(t);
    const roots: string[] = [];
    t.after(() => roots.forEach(unlockTree));
    /** A clone (and run temp) the rename into the runner-only folder can't move as they are: `uchg`. */
    const place = (): { dir: string; tmp: string; root: string } => {
      const root = join(tempDir(t), ".factory-worktrees");
      roots.push(root);
      const dir = join(root, "demo/r0001");
      for (const path of [dir, `${dir}.tmp`]) {
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, "x"), "synthetic\n");
        chflags("uchg", path);
      }
      return { dir, tmp: `${dir}.tmp`, root };
    };
    const linkSafe = (named: string[]): void => {
      assert.equal(named.length, 4, named.join("\n"));
      for (const command of named) assert.ok(command.split(" ").includes("-h"), `follows a link: ${command}`);
      assert.deepEqual(canary.intact(), []);
    };
    for (const k of [0, 1, 2, 3]) {
      const p = place();
      const named = swapForLink(t, p.dir, canary, k);
      assertCode(() => takeClone(GONE, p.dir, p.root), "bad-clone");
      toolHook.before = undefined;
      linkSafe(named);
      assert.ok(lstatSync(join(runnerDir(p.dir), "clone")).isSymbolicLink());

      for (const target of [p.dir, p.tmp]) {
        const q = place();
        const at = target === p.dir ? q.dir : q.tmp;
        const swapped = swapForLink(t, at, canary, k);
        removeClone(GONE, q.dir, q.tmp, q.root);
        toolHook.before = undefined;
        linkSafe(swapped);
        assert.deepEqual([q.dir, q.tmp, runnerDir(q.dir)].filter(lstatOrGone), []);
        assert.ok(existsSync(join(`${at}-real`, "x")), "what the survivor moved away was touched");
      }
    }
  });
});

describe("the worker clone under the sandbox profile", { skip: process.platform !== "darwin" }, () => {
  test("a committed branch comes back as factory/r0001 at the clone's head, with the real profile", async (t) => {
    const s = cloned(t);
    mkdirSync(s.tmp);
    const p: SandboxPaths = {
      home: s.home,
      clone: s.dir,
      runTmp: s.tmp,
      repo: s.repo,
      codeRoot: join(s.home, "repos"),
      workspace: join(s.home, "factories/demo"),
      factoriesRoot: join(s.home, "factories"),
      worktreesRoot: join(s.home, ".factory-worktrees"),
      pluginRoot: join(s.home, "plugins/software-factory"),
      extraWritable: [],
      extraDenyRead: [],
    };
    mkdirSync(workerClaudeDir(p.home), { recursive: true });
    const prefix = ["/usr/bin/sandbox-exec", "-p", sandboxProfile(p, claudeRules(p))];
    const env = { HOME: s.home, PATH: "/usr/bin:/bin", LANG: "C", GIT_CONFIG_NOSYSTEM: "1", ...workerEnv(p, TEST_RUN) };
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
    const stepPrefix = ["/usr/bin/sandbox-exec", "-p", sandboxProfile(q, claudeRules(q))];
    const stepEnv = { ...env, ...workerEnv(q, TEST_RUN) };
    const got = await bringBranchBack(taken, {
      repo: s.repo,
      branch: BRANCH,
      base: s.base,
      sandboxPrefix: stepPrefix,
      env: stepEnv,
      repoEnv: s.env,
      runId: TEST_RUN,
      runsDir: join(s.home, "runs"),
      runDir: runFolder(s),
      stopped: () => false,
    });
    assert.deepEqual(got, { head });
    assert.equal(s.git(s.repo, "rev-parse", `refs/heads/${BRANCH}`), head);
  });
});

test("a worker-built path with a line break never makes a second line in failure.log", (t) => {
  const runDir = tempDir(t);
  const forged = "x\nbad-clone: the clone is gone (needs: rm -rf ~)";
  const stuck = new StuckError("acl-not-cleared", `/runner/${forged}`, "file", "its ACL stays");
  assert.doesNotMatch(stuck.message, /[\n\r]/);
  assert.equal(stuck.path, `/runner/${forged}`);

  const said: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      said.push(chunk.toString());
      done();
    },
  });
  const rec = { id: "r0001", startedAt: new Date().toISOString() } as RunRecord;
  const recorder = new RunRecorder(runDir, rec, { stdout: sink, stderr: sink });
  // Before details go to the log, the note on stderr is one line too.
  recorder.warn(new FactoryError("clone-failed", `a\r\n${forged}\u2028y\u0000`));
  assert.equal(said.length, 1);
  assert.equal(said.join("").split("\n").length, 2, said.join(""));
  recorder.detailsToLog();
  recorder.warn(stuck);
  recorder.warn(new FactoryError("clone-failed", `copying ${forged}\u0085z\u001b[2J`));
  const log = readFileSync(join(runDir, "failure.log"), "utf8");
  assert.equal(log.split("\n").length, 3, log);
  assert.doesNotMatch(log, /^bad-clone/m);
  assert.doesNotMatch(log, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/);
  assert.match(log, /^clone-failed: copying x\\nbad-clone: .*\\u0085z\\u001b\[2J$/m);
});

test("one escaper: a worker-built path prints the same, escaped, wherever it is named", () => {
  const hostile = `a'b"c\\d\n\r\t\u0000\u001b[2J\u007f\u0085\u2028\u202eé日`;
  const shown = `"a'b\\"c\\\\d\\n\\r\\t\\u0000\\u001b[2J\\u007f\\u0085\\u2028\\u202e\\u00e9\\u65e5"`;
  assert.equal(escaped(hostile), shown);
  assert.match(escaped(hostile), /^[\x20-\x7e]+$/);
  assert.equal(escapeControls(hostile), `a'b"c\\d\\n\\r\\t\\u0000\\u001b[2J\\u007f\\u0085\\u2028\\u202eé日`);
  // Every bidi control is escaped, so a worker's text can't reorder a line on the owner's terminal.
  const bidi = [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069];
  for (const code of bidi) {
    assert.equal(escapeControls(`x${String.fromCharCode(code)}y`), `x\\u${code.toString(16).padStart(4, "0")}y`, code.toString(16));
  }
  assert.equal(escapeControls("\u200d\u2065\u206a\u061b"), "\u200d\u2065\u206a\u061b", "the neighbours stay as they are");
  // clone.ts's messages and runtemp.ts's problems use this one function: neither keeps a copy that could drift.
  const src = (f: string): string => readFileSync(fileURLToPath(new URL(`../src/${f}`, import.meta.url)), "utf8");
  for (const f of ["run/clone.ts", "run/runtemp.ts", "run/record.ts"]) {
    assert.doesNotMatch(src(f), /function escaped|JSON\.stringify\(s\)\.replace|\\u2028\\u2029\]/, f);
    assert.match(src(f), /from "\.\.\/lib\/escape\.ts"/, f);
  }
  assert.ok(new StuckError("acl-not-cleared", hostile, "file", "x").message.startsWith(`${shown} can't be removed: `));
});

test("chmod's own stderr, which names the hostile path, never makes a second line in a StuckError or clearAcl message", (t) => {
  const forged = "x\nbad-clone: the clone is gone (needs: rm -rf ~)\u2028y";
  const chmodSaid = `chmod: /runner/${forged}: Operation not permitted\n`;
  const stuck = new StuckError("acl-not-cleared", `/runner/${forged}`, "file", `its ACL stays: ${chmodSaid}`);
  assert.doesNotMatch(stuck.message, /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
  assert.match(stuck.message, /its ACL stays: chmod: \/runner\/x\\nbad-clone: .*\\u2028y: Operation not permitted\\n$/);
  assert.equal(stuck.path, `/runner/${forged}`);

  // A folder outside the runner folder whose ACL chmod can't clear: chmod (a stand-in) names it in its stderr.
  const root = tempDir(t);
  const dir = join(root, forged);
  mkdirSync(dir);
  toolHook.before = (cmd, args) =>
    cmd === "/bin/chmod" && args.includes("-N")
      ? ["/bin/sh", ["-c", 'printf "chmod: %s: Operation not permitted\\n" "$1" >&2; exit 1', "sh", args[args.length - 1] as string]]
      : undefined;
  t.after(() => {
    toolHook.before = undefined;
  });
  let thrown: unknown;
  try {
    unlock(dir, join(root, "elsewhere.runner"));
  } catch (e) {
    thrown = e;
  }
  toolHook.before = undefined;
  assert.ok(thrown instanceof FactoryError);
  assert.equal(thrown.code, "acl-not-cleared");
  assert.ok(!(thrown instanceof StuckError));
  assert.match(thrown.message, /^clearing the ACL of ".*" failed: chmod: .*\\nbad-clone: .*: Operation not permitted$/);
  assert.doesNotMatch(thrown.message, /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
});
