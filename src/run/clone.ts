import {
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  fstatSync,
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
  writeSync,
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
 * - never again runs git there outside the sandbox: the branch leaves as a bundle made under the
 *   sandbox in a runner-made folder, and is fetched only from a checked copy of that bundle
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

/** The environment for git on the owner's side: the caller's, without any GIT_* or XDG_* variable. */
export function ownerGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith("GIT_") && !key.startsWith("XDG_")) out[key] = value;
  }
  return out;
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
    renameSync(origin, path);
  } else if (!realFolder(path)) {
    throw new FactoryError("bad-clone", `no clone at ${origin}`);
  }
  const tmp = join(runner, "tmp");
  if (lstatOrNone(tmp)) removeTree(tmp, runner);
  mkdirSync(tmp, { mode: 0o700 });
  return { origin, path, tmp } as TakenClone;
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

/** Moves a regular file with one link. Anything else (a symlink, a hard link, a device) stays, counted as skipped. */
function moveFile(from: string, to: string, st: Stats): number {
  if (!st.isFile() || st.nlink !== 1) return 1;
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    copyFileSync(from, to);
    unlinkSync(from);
  }
  return 0;
}

/** Moves the regular files under `from` to the same places under `to`. Returns how many entries it skipped. */
function moveTree(from: string, to: string, skip: Set<string> = new Set()): number {
  let skipped = 0;
  for (const name of readdirSync(from)) {
    if (skip.has(name)) continue;
    const src = join(from, name);
    const st = lstatSync(src);
    skipped += st.isDirectory() ? moveTree(src, join(to, name)) : moveFile(src, join(to, name), st);
  }
  return skipped;
}

/**
 * Moves the taken clone's `.factory-output/report.md` to `runDir/report.md`, and everything else
 * to `runDir/output/`. The folder is first renamed, whatever it is, into the runner-only folder,
 * and only that copy is walked. Returns how many entries were left behind (links and other
 * non-regular files).
 */
export function collectOutputs(clone: TakenClone, runDir: string): { skipped: number } {
  const out = join(clone.path, OUTPUT);
  if (!lstatOrNone(out)) return { skipped: 0 };
  const staged = join(ensureRunnerDir(clone.origin), "output");
  rmSync(staged, { recursive: true, force: true });
  renameSync(out, staged);
  if (!lstatSync(staged).isDirectory()) return { skipped: 1 };
  const report = join(staged, "report.md");
  const st = lstatOrNone(report);
  const skipped = st ? moveFile(report, join(runDir, "report.md"), st) : 0;
  return { skipped: skipped + moveTree(staged, join(runDir, "output"), new Set(["report.md"])) };
}

const BUNDLE_HEADERS = ["# v2 git bundle\n", "# v3 git bundle\n"];

/**
 * Copies the bundle the sandboxed step wrote at `from` to the runner's own file `to`. The path
 * is opened without following a symlink, and must be a regular file with one link that starts
 * with a bundle header; a FIFO doesn't block the open. Anything else throws `bad-bundle`.
 */
function copyBundle(from: string, to: string): void {
  let fd: number;
  try {
    fd = openSync(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    throw new FactoryError("bad-bundle", `the bundle can't be opened as a file: ${(e as Error).message}`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw new FactoryError("bad-bundle", "the bundle is not a regular file");
    const head = Buffer.alloc(BUNDLE_HEADERS[0]!.length);
    const n = readSync(fd, head, 0, head.length, 0);
    if (!BUNDLE_HEADERS.includes(head.subarray(0, n).toString("latin1"))) {
      throw new FactoryError("bad-bundle", "the bundle has no git bundle header");
    }
    rmSync(to, { force: true });
    const out = openSync(to, "wx", 0o600);
    try {
      const buf = Buffer.alloc(1 << 20);
      for (let pos = 0; ; ) {
        const got = readSync(fd, buf, 0, buf.length, pos);
        if (got === 0) break;
        for (let off = 0; off < got; ) off += writeSync(out, buf, off, got - off);
        pos += got;
      }
    } finally {
      closeSync(out);
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Brings the taken clone's `branch` into `repo` as a new ref, through a bundle. In the clone, git
 * runs only under `sandboxPrefix`, with the worker's `env`: build its profile and `workerEnv` with
 * `clone.path` as the clone and `clone.tmp` as the run's temp folder, where the bundle is written.
 * On the owner's side, git runs with `ownerGitEnv(repoEnv)` and reads only a checked copy of the
 * bundle in the runner-only folder, taken once `clone.tmp` is checked to be the runner's own
 * folder still: verified, fetched with object checks and without tags or FETCH_HEAD, and kept only
 * if the new head descends from `base`. Returns the head, or null (and makes no ref) when the
 * branch has no commits beyond `base`. Refuses (`branch-exists`) when the repo already has the branch.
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
  const bundlePath = join(clone.tmp, "branch.bundle");
  const inClone = (...args: string[]): string => {
    const argv = [...o.sandboxPrefix, "git", "-C", clone.path, ...args];
    return runOk(argv[0]!, argv.slice(1), { env: o.env }).stdout.trim();
  };
  const inRepo = (...args: string[]): string => runOk("git", ["-C", o.repo, ...args], { env: repoEnv }).stdout.trim();
  if (run("git", ["-C", o.repo, "show-ref", "--verify", "--quiet", ref], { env: repoEnv }).status === 0) {
    throw new FactoryError("branch-exists", `the repo already has ${ref}`);
  }
  if (!(Number(inClone("rev-list", "--count", `${o.base}..${ref}`)) > 0)) return null;
  inClone("bundle", "create", bundlePath, ref, `^${o.base}`);
  // The sandboxed step could write anywhere under `clone.tmp`, the folder itself included.
  if (!realFolder(clone.tmp)) throw new FactoryError("bad-bundle", "the bundle's folder was replaced");
  const copy = join(ensureRunnerDir(clone.origin), "branch.bundle");
  copyBundle(bundlePath, copy);
  inRepo("bundle", "verify", "-q", copy);
  // --no-tags: git would otherwise follow any tag in the bundle into the repo.
  inRepo("-c", "transfer.fsckObjects=true", "fetch", "-q", "--no-tags", "--no-write-fetch-head", copy, `${ref}:${ref}`);
  const head = inRepo("rev-parse", "--verify", `${ref}^{commit}`);
  if (run("git", ["-C", o.repo, "merge-base", "--is-ancestor", o.base, head], { env: repoEnv }).status !== 0) {
    inRepo("update-ref", "-d", ref, head);
    throw new FactoryError("not-descendant", `${ref} does not descend from the base`);
  }
  return { head };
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

/** `rmSync`, and again after making its folders writable (`path` is under `root`). */
function removeTree(path: string, root: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    makeWritable(path, root);
    rmSync(path, { recursive: true, force: true });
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
    targets.forEach((path, i) => renameSync(path, join(runner, `remove-${stamp}-${i}`)));
  }
  if (lstatOrNone(runner)) removeTree(runner, dirname(runner));
}
