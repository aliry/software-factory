import {
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { realpathLoose } from "../lib/paths.ts";
import { run, runOk } from "../lib/proc.ts";
import { RUN_ID, RUN_MARKER } from "./profile.ts";

/*
 * A worker's clone (R3): its own `.git`, objects shared with the product repo through
 * alternates, one branch at the base, and no remote. Once a worker has run in it, everything in
 * the clone and its temp folder is the worker's (it can even move the clone aside and leave a
 * symlink in its place), so the runner:
 * - acts on it only after every process of the run is gone (`WorkerGone`): its process group, and
 *   every process that carries the run's marker
 * - first checks the clone folder and moves it into a runner-only folder, `<clone>.runner`, which
 *   the sandbox denies (it is under the worktrees root, and not under the clone), and works only
 *   on that moved copy (`TakenClone`)
 * - never again runs git there outside the sandbox: the branch leaves as a bundle that git, under
 *   the sandbox, writes to its stdout, straight into the runner's own file, which is checked and
 *   then fetched
 * - renames what it takes (the output folder) into the runner-only folder too, and walks it with
 *   lstat, following no symlink.
 */

const INPUT = ".factory-input";
const OUTPUT = ".factory-output";

declare const goneBrand: unique symbol;

/** Proof that no process of the run is left. Only `workerGone` and `noWorkerStarted` make one. */
export interface WorkerGone {
  readonly [goneBrand]: true;
}

const GONE = Object.freeze({}) as WorkerGone;

/**
 * The pids of the owner's processes whose environment carries the run's marker (`workerEnv` puts
 * it there), found with `ps -E`, which shows the environment of the caller's own processes. A
 * command line that holds the marker's text counts too, which errs on the side of waiting. macOS
 * shows no environment for Apple's own binaries (`/bin/sleep`, `/usr/bin/perl`), so one of those
 * that left the group goes unseen: a net for a worker's stray server or tool, not a proof.
 */
export function runProcesses(runId: string): number[] {
  if (!RUN_ID.test(runId)) throw new FactoryError("bad-run-id", `not a run id: ${runId}`);
  const ps = runOk("/bin/ps", ["-E", "-ww", "-ax", "-o", "pid=,command="], { env: { PATH: "/usr/bin:/bin" } });
  const marker = ` ${RUN_MARKER}=${runId}`;
  const pids: number[] = [];
  for (const line of ps.stdout.split("\n")) {
    const at = line.indexOf(marker);
    if (at < 0) continue;
    const next = line[at + marker.length];
    if (next !== undefined && next !== " ") continue;
    const pid = Number(line.trim().split(" ")[0]);
    if (Number.isInteger(pid) && pid !== process.pid) pids.push(pid);
  }
  return pids;
}

/**
 * Checks that no process of the run is left, and returns the proof the after-run steps take: the
 * run's process group (the worker was spawned detached, so its pid is the group id) is gone, and
 * no process carries the run's marker (one that left the group with `setsid` still does). Throws
 * `worker-alive` otherwise: kill the group and `runProcesses(runId)`, wait, and check again.
 */
export function workerGone(pgid: number, runId: string): WorkerGone {
  if (!Number.isInteger(pgid) || pgid <= 1) throw new FactoryError("bad-pgid", `not a process group id: ${pgid}`);
  try {
    process.kill(-pgid, 0);
    throw new FactoryError("worker-alive", `process group ${pgid} still has processes`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
  const left = runProcesses(runId);
  if (left.length > 0) {
    throw new FactoryError("worker-alive", `${left.length} process(es) of run ${runId} left the group and live on`);
  }
  return GONE;
}

/** The proof for a run whose worker never started (setting up the clone failed). */
export function noWorkerStarted(): WorkerGone {
  return GONE;
}

/** `lstat`, or undefined when nothing is there. */
function lstatOrNone(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/**
 * The environment for git on the owner's side: the caller's, without any GIT_* or XDG_* variable,
 * except `GIT_CONFIG_NOSYSTEM`, which only ever reads less config.
 */
export function ownerGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if ((!key.startsWith("GIT_") && !key.startsWith("XDG_")) || key === "GIT_CONFIG_NOSYSTEM") out[key] = value;
  }
  return out;
}

/**
 * Makes a real folder (lstat'd, never a link) of the worker's movable and changeable by its owner:
 * clears the user immutable and append-only flags on it (not below it) and sets mode 0700. macOS
 * won't rename a folder its owner can't write, nor anything flagged immutable.
 */
function unlock(path: string): void {
  if (!lstatOrNone(path)?.isDirectory()) return;
  runOk("/usr/bin/chflags", ["-h", "nouchg,nouappnd", path], { env: { PATH: "/usr/bin:/bin" } });
  chmodSync(path, 0o700);
}

/** Wraps a file-system error from the worker's files (its modes or flags) as a FactoryError with `code`. */
function asFactoryError(e: unknown, code: string, what: string): unknown {
  if (e instanceof FactoryError) return e;
  const errno = (e as NodeJS.ErrnoException).code;
  return new FactoryError(code, `${what} failed: ${errno ?? (e as Error).message}`);
}

/** The runner-only folder beside a clone. */
export function runnerDir(clone: string): string {
  return `${clone}.runner`;
}

/** Makes (or checks) the runner-only folder: a real folder, mode 0700. */
function ensureRunnerDir(clone: string): string {
  const dir = runnerDir(clone);
  if (!lstatOrNone(dir)) mkdirSync(dir, { mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new FactoryError("bad-runner-dir", `not a folder: ${dir}`);
  chmodSync(dir, 0o700);
  return dir;
}

declare const takenBrand: unique symbol;

/**
 * A clone the runner has checked and moved into its runner-only folder, and a fresh folder there
 * for the bundle step. Only `takeClone` makes one, and only with a `WorkerGone` proof.
 */
export interface TakenClone {
  readonly [takenBrand]: true;
  /** Where the clone was, under the worktrees root (realpathed folders above, the name as given). */
  readonly origin: string;
  /** Where it is now: `<origin>.runner/clone`. */
  readonly path: string;
  /** An empty folder the runner made for the bundle step: `<origin>.runner/tmp`. */
  readonly tmp: string;
}

/** `path` if it is a real folder (not a link) whose realpath is itself; undefined otherwise. */
function realFolder(path: string): string | undefined {
  const st = lstatOrNone(path);
  if (!st?.isDirectory()) return undefined;
  return realpathSync(path) === path ? path : undefined;
}

/**
 * Checks the clone folder at `dir` and moves it into the runner-only folder, before any step
 * reads it. `dir` must be absolute and under `worktreesRoot`, and what is there must be a real
 * folder, not a symlink, whose realpath is its own path: a worker could have moved its clone aside
 * and planted a link. Anything else throws `bad-clone`, and nothing is touched. Taking a clone
 * that is already taken (the clone path empty, the moved copy there) returns it again.
 */
export function takeClone(_gone: WorkerGone, dir: string, worktreesRoot: string): TakenClone {
  const root = realpathLoose(worktreesRoot);
  const origin = isAbsolute(dir) ? join(realpathLoose(dirname(dir)), basename(dir)) : "";
  if (!origin.startsWith(`${root}${sep}`)) {
    throw new FactoryError("bad-clone", `the clone is not a path under the worktrees root: ${dir}`);
  }
  const runner = runnerDir(origin);
  const path = join(runner, "clone");
  if (lstatOrNone(origin)) {
    if (!realFolder(origin)) throw new FactoryError("bad-clone", `the clone is not a real folder: ${origin}`);
    ensureRunnerDir(origin);
    if (lstatOrNone(path)) throw new FactoryError("bad-clone", `the runner-only folder already holds a clone: ${path}`);
    try {
      unlock(origin);
      renameSync(origin, path);
    } catch (e) {
      throw asFactoryError(e, "bad-clone", "moving the clone into the runner-only folder");
    }
  } else if (!realFolder(path)) {
    throw new FactoryError("bad-clone", `no clone at ${origin}`);
  }
  const tmp = join(runner, "tmp");
  if (lstatOrNone(tmp)) removeTree(tmp, runner);
  mkdirSync(tmp, { mode: 0o700 });
  return { origin, path, tmp } as TakenClone;
}

/** Throws `bad-clone` unless the taken clone is still a real folder at its place: a sandboxed step could swap it. */
function checkTaken(clone: TakenClone): void {
  if (!realFolder(clone.path)) throw new FactoryError("bad-clone", `the taken clone was replaced: ${clone.path}`);
}

/**
 * Makes the clone at `dir`, which must not exist yet, on `branch` at `base`. The repo and the
 * base are checked first, so a bad one leaves nothing behind.
 */
export function createClone(o: {
  repo: string;
  dir: string;
  branch: string;
  base: string;
  env?: NodeJS.ProcessEnv;
}): void {
  const env = ownerGitEnv(o.env ?? process.env);
  const git = (...args: string[]): string => runOk("git", args, { env }).stdout.trim();
  // A folder already there could hold a previous worker's hooks, which `checkout` would run.
  if (lstatOrNone(o.dir)) throw new FactoryError("clone-exists", `the clone's folder already exists: ${o.dir}`, 65);
  const revParse = ["-C", o.repo, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"];
  const dirs = run("git", revParse, { env });
  if (dirs.status !== 0) throw new FactoryError("bad-repo", `not a git repository: ${o.repo}`, 65);
  const [gitDirOfRepo = "", common = ""] = dirs.stdout.trim().split("\n");
  // A linked worktree's objects live in its main worktree's .git, outside the repo, where the
  // sandbox denies reading them (under the code root, say), so the clone's alternates would break.
  if (realpathSync(gitDirOfRepo) !== realpathSync(common)) {
    throw new FactoryError(
      "repo-is-worktree",
      `the repo is a linked worktree, whose objects live in ${common}: set repo to its main worktree`,
      65,
    );
  }
  const objects = realpathSync(join(common, "objects"));
  const base = run("git", ["-C", o.repo, "rev-parse", "--verify", "--quiet", `${o.base}^{commit}`], { env });
  if (base.status !== 0) throw new FactoryError("bad-base", `not a commit in the repo: ${o.base}`, 65);

  git("init", "-q", o.dir);
  const dir = realpathSync(o.dir);
  const gitDir = join(dir, ".git");
  mkdirSync(join(gitDir, "objects/info"), { recursive: true });
  writeFileSync(join(gitDir, "objects/info/alternates"), `${objects}\n`);
  git("-C", dir, "update-ref", `refs/heads/${o.branch}`, base.stdout.trim());
  git("-C", dir, "checkout", "-q", o.branch);
  const config: [string, string][] = [
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
    // An empty value resets the list, so no helper from the owner's config is asked.
    ["credential.helper", ""],
    ["push.default", "nothing"],
    ["core.hooksPath", join(gitDir, "hooks")],
  ];
  for (const [key, value] of config) git("-C", dir, "config", "--local", key, value);
  mkdirSync(join(gitDir, "hooks"), { recursive: true });
  writeFileSync(join(gitDir, "hooks/pre-push"), '#!/bin/sh\necho "pushing is not allowed here" >&2\nexit 1\n');
  chmodSync(join(gitDir, "hooks/pre-push"), 0o755);
  const exclude = join(gitDir, "info/exclude");
  mkdirSync(join(gitDir, "info"), { recursive: true });
  const before = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  appendFileSync(exclude, `${before === "" || before.endsWith("\n") ? "" : "\n"}${INPUT}/\n${OUTPUT}/\n`);
}

/** Writes `.factory-input/role.md` and `brief.md`, and copies each input there by its basename. */
export function stageInputs(clone: string, rolePrompt: string, brief: string, inputs: string[]): void {
  const names = new Set(["role.md", "brief.md"]);
  for (const input of inputs) {
    if (!existsSync(input)) throw new FactoryError("missing-input", `no such input: ${input}`, 65);
    const name = basename(input);
    if (names.has(name)) throw new FactoryError("input-collision", `two inputs would both be ${INPUT}/${name}`, 65);
    names.add(name);
  }
  const dir = join(clone, INPUT);
  // The folder is never tracked; one the base commit brought (a symlink, say) is refused, not written through.
  if (lstatOrNone(dir)) throw new FactoryError("input-folder-exists", `${INPUT} already exists in the clone`, 65);
  mkdirSync(dir);
  writeFileSync(join(dir, "role.md"), rolePrompt);
  writeFileSync(join(dir, "brief.md"), brief);
  for (const input of inputs) cpSync(input, join(dir, basename(input)), { recursive: true, dereference: true });
}

/** Moves a regular file with one link. Anything else (a link, hard link, device or flagged file) stays, as skipped. */
function moveFile(from: string, to: string, st: Stats): number {
  if (!st.isFile() || st.nlink !== 1) return 1;
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") return 1;
    if (code !== "EXDEV") throw e;
    copyFileSync(from, to);
    unlinkSync(from);
  }
  return 0;
}

/** Never brought into the workspace, at any depth: they would act there (a repo, Claude's settings or instructions). */
const NEVER_COLLECTED = new Set([".git", ".claude", "CLAUDE.md", "AGENTS.md"]);

/**
 * Moves the regular files under `from` (a real folder in the runner-only folder) to the same
 * places under `to`, opening up each folder's mode first. Returns how many entries it skipped.
 */
function moveTree(from: string, to: string, skip: Set<string> = new Set()): number {
  let skipped = 0;
  unlock(from);
  for (const name of readdirSync(from)) {
    if (skip.has(name)) continue;
    if (NEVER_COLLECTED.has(name)) {
      skipped++;
      continue;
    }
    const src = join(from, name);
    const st = lstatSync(src);
    skipped += st.isDirectory() ? moveTree(src, join(to, name)) : moveFile(src, join(to, name), st);
  }
  return skipped;
}

/**
 * Moves the taken clone's `.factory-output/report.md` to `runDir/report.md`, and everything else
 * to `runDir/output/`, but `.git`, `.claude`, `CLAUDE.md` and `AGENTS.md` at any depth. The folder
 * is first renamed, whatever it is, into the runner-only folder, and only that copy is walked.
 * Returns how many entries were left behind (those names, links and other non-regular files). A
 * mode or flag of the worker's that still stops it throws `collect-failed`.
 */
export function collectOutputs(clone: TakenClone, runDir: string): { skipped: number } {
  checkTaken(clone);
  const out = join(clone.path, OUTPUT);
  if (!lstatOrNone(out)) return { skipped: 0 };
  try {
    const staged = join(ensureRunnerDir(clone.origin), "output");
    if (lstatOrNone(staged)) removeTree(staged, dirname(staged));
    unlock(out);
    renameSync(out, staged);
    if (!lstatSync(staged).isDirectory()) return { skipped: 1 };
    const report = join(staged, "report.md");
    unlock(staged);
    const st = lstatOrNone(report);
    const skipped = st ? moveFile(report, join(runDir, "report.md"), st) : 0;
    return { skipped: skipped + moveTree(staged, join(runDir, "output"), new Set(["report.md"])) };
  } catch (e) {
    throw asFactoryError(e, "collect-failed", "collecting the outputs");
  }
}

const BUNDLE_HEADERS = ["# v2 git bundle\n", "# v3 git bundle\n"];

/**
 * Checks the runner's own bundle file: a git bundle header, and no `@filter` capability (a
 * partial bundle, whose missing objects git would go looking for). Anything else throws `bad-bundle`.
 */
function checkBundle(file: string): void {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const head = Buffer.alloc(64 * 1024);
    const n = readSync(fd, head, 0, head.length, 0);
    const text = head.subarray(0, n).toString("latin1");
    if (!BUNDLE_HEADERS.some((h) => text.startsWith(h))) {
      throw new FactoryError("bad-bundle", "the bundle has no git bundle header");
    }
    for (const line of text.split("\n").slice(1)) {
      if (!line.startsWith("@")) break;
      if (line.startsWith("@filter")) throw new FactoryError("bad-bundle", "the bundle is a partial (@filter) bundle");
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Brings the taken clone's `branch` into `repo` as a new ref, through a bundle. In the clone, git
 * runs only under `sandboxPrefix`, with the worker's `env`: build its profile and `workerEnv` with
 * `clone.path` as the clone and `clone.tmp` as the run's temp folder. The sandboxed `bundle create`
 * writes the bundle to its stdout, which goes straight into the runner's own file in the
 * runner-only folder, so no bundle ever sits where a worker could write. After each sandboxed step
 * the taken clone is checked again (`bad-clone`). On the owner's side, git runs with
 * `ownerGitEnv(repoEnv)` on that file only: its header checked, verified, fetched with object
 * checks and without tags, FETCH_HEAD, submodules or maintenance, and kept only if the new head
 * descends from `base`. Any failure once the fetch has started removes the ref again. Returns the
 * head, or null (and makes no ref) when the branch has no commits beyond `base`. Refuses
 * (`branch-exists`) when the repo already has the branch.
 */
export function bringBranchBack(
  clone: TakenClone,
  o: {
    repo: string;
    branch: string;
    base: string;
    sandboxPrefix: string[];
    env: NodeJS.ProcessEnv;
    repoEnv: NodeJS.ProcessEnv;
  },
): { head: string } | null {
  const ref = `refs/heads/${o.branch}`;
  const repoEnv = ownerGitEnv(o.repoEnv);
  const inClone = (args: string[], stdoutFd?: number): string => {
    const argv = [...o.sandboxPrefix, "git", "-C", clone.path, ...args];
    const out = runOk(argv[0]!, argv.slice(1), { env: o.env, stdoutFd }).stdout.trim();
    checkTaken(clone);
    return out;
  };
  const inRepo = (...args: string[]): string => runOk("git", ["-C", o.repo, ...args], { env: repoEnv }).stdout.trim();
  const hasRef = (): boolean =>
    run("git", ["-C", o.repo, "show-ref", "--verify", "--quiet", ref], { env: repoEnv }).status === 0;
  if (hasRef()) throw new FactoryError("branch-exists", `the repo already has ${ref}`);
  if (!(Number(inClone(["rev-list", "--count", `${o.base}..${ref}`])) > 0)) return null;
  const file = join(ensureRunnerDir(clone.origin), "branch.bundle");
  rmSync(file, { force: true });
  const fd = openSync(file, "wx", 0o600);
  try {
    inClone(["bundle", "create", "-q", "-", ref, `^${o.base}`], fd);
  } finally {
    closeSync(fd);
  }
  checkBundle(file);
  inRepo("bundle", "verify", "-q", file);
  try {
    // --no-tags: git would otherwise follow any tag in the bundle into the repo. Submodules are
    // never fetched: git would recurse into the owner's initialized ones, over the network.
    const fetch = ["fetch", "-q", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no"];
    inRepo("-c", "transfer.fsckObjects=true", ...fetch, "--no-auto-maintenance", file, `${ref}:${ref}`);
    const head = inRepo("rev-parse", "--verify", `${ref}^{commit}`);
    if (run("git", ["-C", o.repo, "merge-base", "--is-ancestor", o.base, head], { env: repoEnv }).status !== 0) {
      throw new FactoryError("not-descendant", `${ref} does not descend from the base`);
    }
    return { head };
  } catch (e) {
    if (hasRef()) run("git", ["-C", o.repo, "update-ref", "-d", ref], { env: repoEnv });
    throw e;
  }
}

/**
 * Makes every folder under `path` (which is under `root`) writable by its owner, since a worker
 * may leave some read-only. It follows no symlink: each folder is lstat'd and its realpath must be
 * itself, under `root`, before it is changed or listed.
 */
function makeWritable(path: string, root: string): void {
  if (!lstatOrNone(path)?.isDirectory()) return;
  if (realpathSync(path) !== path || !path.startsWith(`${root}${sep}`)) return;
  chmodSync(path, 0o700);
  for (const name of readdirSync(path)) makeWritable(join(path, name), root);
}

/**
 * `rmSync`, and again after clearing the user immutable and append-only flags below `path`
 * (`chflags -R` follows no symlink) and making its folders writable (`path` is under `root`).
 * Throws `remove-failed` when that isn't enough.
 */
function removeTree(path: string, root: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    try {
      if (lstatOrNone(path)?.isDirectory()) {
        run("/usr/bin/chflags", ["-R", "nouchg,nouappnd", path], { env: { PATH: "/usr/bin:/bin" } });
      }
      makeWritable(path, root);
      rmSync(path, { recursive: true, force: true });
    } catch (e) {
      throw asFactoryError(e, "remove-failed", `removing ${path}`);
    }
  }
}

/**
 * Removes the clone, its temp folder and the runner-only folder (which holds the taken clone, if
 * any), all of which must be under `worktreesRoot` (`bad-path` otherwise). It needs no check of
 * the clone folder: whatever is at the clone's and the temp folder's paths, a planted symlink
 * included, is renamed into the runner-only folder and removed there, and nothing is followed.
 * Removing what is already gone is fine.
 */
export function removeClone(_gone: WorkerGone, dir: string, tmp: string, worktreesRoot: string): void {
  const root = realpathLoose(worktreesRoot);
  // Folders above are realpathed, the last part is not: a link there is moved, never followed.
  const real = (path: string): string => join(realpathLoose(dirname(path)), basename(path));
  for (const path of [dir, tmp]) {
    if (!isAbsolute(path) || !real(path).startsWith(`${root}${sep}`)) {
      throw new FactoryError("bad-path", `not a path under the worktrees root: ${path}`);
    }
  }
  const clone = real(dir);
  const runner = runnerDir(clone);
  const targets = [clone, real(tmp)].filter((p) => lstatOrNone(p));
  if (targets.length > 0) {
    ensureRunnerDir(clone);
    const stamp = `${process.pid}-${Date.now()}`;
    targets.forEach((path, i) => {
      try {
        unlock(path);
        renameSync(path, join(runner, `remove-${stamp}-${i}`));
      } catch (e) {
        throw asFactoryError(e, "remove-failed", `moving ${path} aside`);
      }
    });
  }
  if (lstatOrNone(runner)) removeTree(runner, dirname(runner));
}
