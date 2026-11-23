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

/*
 * A worker's clone (R3): its own `.git`, objects shared with the product repo through
 * alternates, one branch at the base, and no remote. Once a worker has run in it, everything in
 * the clone and its temp folder is the worker's, so the runner:
 * - acts on it only after every process of the run is gone (`WorkerGone`)
 * - never again runs git there outside the sandbox: the branch leaves as a bundle made under the
 *   sandbox, and is fetched only from a checked copy of that bundle
 * - first renames what it takes (the output folder, the clone itself on removal) into a
 *   runner-only folder, `<clone>.runner`, which the sandbox denies (it is under the worktrees
 *   root, and not under the clone), and then walks it with lstat, following no symlink.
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
 * Checks that the run's process group (the worker was spawned detached, so its pid is the group
 * id) has no process left, and returns the proof the after-run steps take. Throws `worker-alive`
 * otherwise: kill the group and wait first.
 */
export function workerGone(pgid: number): WorkerGone {
  if (!Number.isInteger(pgid) || pgid <= 1) throw new FactoryError("bad-pgid", `not a process group id: ${pgid}`);
  try {
    process.kill(-pgid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return GONE;
  }
  throw new FactoryError("worker-alive", `process group ${pgid} still has processes`);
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
 * Moves `.factory-output/report.md` to `runDir/report.md`, and everything else to `runDir/output/`.
 * The folder is first renamed, whatever it is, into the runner-only folder, and only that copy is
 * walked. Returns how many entries were left behind (links and other non-regular files).
 */
export function collectOutputs(_gone: WorkerGone, clone: string, runDir: string): { skipped: number } {
  const out = join(clone, OUTPUT);
  if (!lstatOrNone(out)) return { skipped: 0 };
  const staged = join(ensureRunnerDir(clone), "output");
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
 * Brings the clone's `branch` into `repo` as a new ref, through a bundle. In the clone, git runs
 * only under `sandboxPrefix`, with the worker's `env`. On the owner's side, git runs with
 * `ownerGitEnv(repoEnv)` and reads only a checked copy of the bundle in the runner-only folder:
 * verified, fetched with object checks and without tags or FETCH_HEAD, and kept only if the new
 * head descends from `base`. Returns the head, or null (and makes no ref) when the branch has no
 * commits beyond `base`. Refuses (`branch-exists`) when the repo already has the branch.
 */
export function bringBranchBack(
  _gone: WorkerGone,
  o: {
    repo: string;
    clone: string;
    branch: string;
    base: string;
    sandboxPrefix: string[];
    env: NodeJS.ProcessEnv;
    repoEnv: NodeJS.ProcessEnv;
    bundlePath: string;
  },
): { head: string } | null {
  const ref = `refs/heads/${o.branch}`;
  const repoEnv = ownerGitEnv(o.repoEnv);
  const inClone = (...args: string[]): string => {
    const argv = [...o.sandboxPrefix, "git", "-C", o.clone, ...args];
    return runOk(argv[0]!, argv.slice(1), { env: o.env }).stdout.trim();
  };
  const inRepo = (...args: string[]): string => runOk("git", ["-C", o.repo, ...args], { env: repoEnv }).stdout.trim();
  if (run("git", ["-C", o.repo, "show-ref", "--verify", "--quiet", ref], { env: repoEnv }).status === 0) {
    throw new FactoryError("branch-exists", `the repo already has ${ref}`);
  }
  if (!(Number(inClone("rev-list", "--count", `${o.base}..${ref}`)) > 0)) return null;
  inClone("bundle", "create", o.bundlePath, ref, `^${o.base}`);
  const copy = join(ensureRunnerDir(o.clone), "branch.bundle");
  copyBundle(o.bundlePath, copy);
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
 * Removes the clone, its temp folder and the runner-only folder, all of which must be under
 * `worktreesRoot` (`bad-path` otherwise). The clone and temp folder are first renamed into the
 * runner-only folder, and removed there. Removing what is already gone is fine.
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
