import {
  accessSync,
  appendFileSync,
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls, escaped } from "../lib/escape.ts";
import { foldName, isWithin, realpathLoose } from "../lib/paths.ts";
import { pinnedGit } from "../lib/pinned-git.ts";
import { run, runBytes, runCapped, runOk } from "../lib/proc.ts";
import type { RunResult } from "../lib/proc.ts";
import { batchCheck, writeOwnCommits } from "../work/records.ts";
import { withLock } from "./lock.ts";
import { RUN_ID, RUN_MARKER } from "./profile.ts";
import { turns } from "./stop.ts";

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
 *   the sandbox, writes to a pipe the runner reads; once that step is proven gone, the runner
 *   checks the bundle, writes it into its own file, and fetches from that
 * - renames what it takes (the output folder) into the runner-only folder too, and walks it with
 *   lstat, following no symlink.
 * - runs a command that may follow a link (`chmod -N`'s path form, `chflags -R`, `chmod -R`) only
 *   on what is in the runner-only folder: the reap is a net, not a proof, and a process of the
 *   worker's that outlived it may swap anything it can write next to for a link, at any instant.
 *   Outside, only `-h` forms, that act on the entry itself (`unlockInPlace`), clear what stops the
 *   rename that brings an entry in (`moveIntoRunner`).
 */

const INPUT = ".factory-input";
const OUTPUT = ".factory-output";

declare const goneBrand: unique symbol;

/**
 * Proof that no process of the run is left. Only `workerGone`, `noWorkerStarted`, `reapMarked` and
 * `markerGone` make one.
 */
export interface WorkerGone {
  readonly [goneBrand]: true;
}

const GONE = Object.freeze({}) as WorkerGone;

/**
 * The pids of the owner's processes whose environment carries the run's marker (`workerEnv` puts
 * it there; `runId` is the qualified id, `runMarker(project, id)`), found with `ps -E`, which
 * shows the environment of the caller's own processes. A command line that holds the marker's
 * text counts too, which errs on the side of waiting. macOS
 * shows no environment for Apple's own binaries (`/bin/sleep`, `/usr/bin/perl`), so one of those
 * that left the group goes unseen; so does any process that left the group with a new environment
 * of its own, without the marker (a worker's own `claude` session, started in a session of its
 * own), which can outlive the run's stop. A net for a worker's stray server or tool, not a proof.
 */
export function runProcesses(runId: string): number[] {
  if (!RUN_ID.test(runId)) throw new FactoryError("bad-run-id", `not a project and run id: ${runId}`);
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
 * `worker-alive` otherwise: kill the group and `runProcesses(runId)`, wait, and check again. `runId`
 * is the qualified id (`runMarker(project, id)`), so what is found, and killed, is this factory's
 * run, never another project's run of the same number.
 */
export function workerGone(pgid: number, runId: string): WorkerGone {
  if (!Number.isInteger(pgid) || pgid <= 1) throw new FactoryError("bad-pgid", `not a process group id: ${pgid}`);
  try {
    process.kill(-pgid, 0);
    throw new FactoryError("worker-alive", `process group ${pgid} still has processes`);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // EPERM: a member the owner can't signal, or (seen on macOS) one killed but not yet reaped.
    if (code === "EPERM") throw new FactoryError("worker-alive", `process group ${pgid} still has processes`);
    if (code !== "ESRCH") throw e;
  }
  const left = runProcesses(runId);
  if (left.length > 0) {
    throw new FactoryError("worker-alive", `${left.length} process(es) of run ${runId} left the group and live on`);
  }
  return GONE;
}

/** Sends `signal` (SIGKILL by default) to `pid` (or to a group, as `-pgid`), if it is still there. */
export function killQuietly(pid: number, signal: NodeJS.Signals = "SIGKILL"): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Gone already.
  }
}

/** Waits `ms` without an event loop (the after-run steps are synchronous). */
export function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Ends what is left of a run's process that has returned (the worker, or a sandboxed step after
 * it): kills its process group and every process carrying the run's marker, then checks with
 * `workerGone`, every 50 ms, for at most `timeoutMs`. Returns the proof, or throws `worker-alive`.
 * A `pgid` that isn't one group's (1 or less: `kill(-1)` is every process) throws `bad-pgid`, and
 * nothing is killed.
 */
export function reapRun(pgid: number, runId: string, timeoutMs: number): WorkerGone {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const gone = reapOnce(pgid, runId, Date.now() >= deadline);
    if (gone) return gone;
    pause(50);
  }
}

/**
 * Ends every process carrying the run's marker (what a step before the worker, such as the login,
 * left once its own process group is gone, or all of it when the step never had a group of its
 * own): SIGKILLs each, every 50 ms, until none is left, and
 * returns the proof. Throws `worker-alive` once `timeoutMs` has passed with one still there, and
 * `bad-run-id` for a `runId` that isn't a qualified run id.
 */
export function reapMarked(runId: string, timeoutMs: number): WorkerGone {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = runProcesses(runId);
    if (left.length === 0) return GONE;
    if (Date.now() >= deadline) {
      throw new FactoryError("worker-alive", `${left.length} process(es) of run ${runId} live on`);
    }
    for (const pid of left) killQuietly(pid);
    pause(50);
  }
}

/** The proof when no process carries the run's marker, else undefined; it kills nothing. */
export function markerGone(runId: string): WorkerGone | undefined {
  return runProcesses(runId).length === 0 ? GONE : undefined;
}

/**
 * `reapRun` for the runner, between event-loop turns, so its signal handlers run while it waits.
 * Once `hurry()` is true, it waits at most `HURRY_REAP_MS` more instead of the rest of
 * `timeoutMs`: a member killed a moment ago reads as alive (EPERM) until it is reaped.
 */
export async function reapRunAsync(
  pgid: number,
  runId: string,
  timeoutMs: number,
  hurry: () => boolean,
): Promise<WorkerGone> {
  let deadline = Date.now() + timeoutMs;
  let hurried = false;
  for (;;) {
    if (!hurried && hurry()) {
      hurried = true;
      deadline = Math.min(deadline, Date.now() + HURRY_REAP_MS);
    }
    const gone = reapOnce(pgid, runId, Date.now() >= deadline);
    if (gone) return gone;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** How long a hurried reap (after a second signal) still waits for its proof. */
const HURRY_REAP_MS = 500;

/**
 * One round of a reap: kills the group and the marked processes, then the proof, or undefined
 * while they are still there (`worker-alive` is thrown instead on the `last` round).
 */
function reapOnce(pgid: number, runId: string, last: boolean): WorkerGone | undefined {
  if (!Number.isInteger(pgid) || pgid <= 1) throw new FactoryError("bad-pgid", `not a process group id: ${pgid}`);
  killQuietly(-pgid);
  for (const pid of runProcesses(runId)) killQuietly(pid);
  try {
    return workerGone(pgid, runId);
  } catch (e) {
    if (!(e instanceof FactoryError) || e.code !== "worker-alive" || last) throw e;
    return undefined;
  }
}

/** The proof for a run whose worker never started (setting up the clone failed). */
export function noWorkerStarted(): WorkerGone {
  return GONE;
}

/** `lstat`, or undefined when nothing is there. */
export function lstatOrNone(path: string): Stats | undefined {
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

/** The environment of the tools that unlock or remove an entry. */
const TOOL_ENV = { PATH: "/usr/bin:/bin" };

/**
 * A test's seam, unset in the product: called before each tool command that unlocks or removes an
 * entry, with the command and its arguments; what it returns, if anything, runs instead.
 */
export const toolHook: { before?: (cmd: string, args: string[]) => [string, string[]] | undefined } = {};

/** The command `toolHook` makes of `cmd` and `args`: themselves, unless a test's hook says otherwise. */
function hooked(cmd: string, args: string[]): [string, string[]] {
  return toolHook.before?.(cmd, args) ?? [cmd, args];
}

/** Runs a tool that unlocks or removes an entry. */
function tool(cmd: string, args: string[]): RunResult {
  const [c, a] = hooked(cmd, args);
  return run(c, a, { env: TOOL_ENV });
}

/** `tool`, but a non-zero exit throws `command-failed`. */
function toolOk(cmd: string, args: string[]): RunResult {
  const [c, a] = hooked(cmd, args);
  return runOk(c, a, { env: TOOL_ENV });
}

/** What an entry is: by its lstat, or by its folder's listing when an ACL refuses that. */
export type EntryKind = "folder" | "file" | "link" | "other";

/** The kind of an lstat'd entry, or of one its folder's listing names. */
function kindOf(st: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }): EntryKind {
  if (st.isDirectory()) return "folder";
  if (st.isSymbolicLink()) return "link";
  return st.isFile() ? "file" : "other";
}

/** What its folder's listing says `path` is; undefined when it names no such entry. */
function kindInListing(path: string): EntryKind | undefined {
  const name = basename(path);
  const d = opendirSync(dirname(path));
  try {
    for (let e = d.readSync(); e !== null; e = d.readSync()) if (e.name === name) return kindOf(e);
  } finally {
    d.closeSync();
  }
  return undefined;
}

/**
 * What is at `path`: by its lstat, or, when an ACL refuses that (`deny readattr`), by `listed` (its
 * folder's listing, read already) or else its folder's listing; undefined when nothing is there.
 */
export function kindAt(path: string, listed?: EntryKind): EntryKind | undefined {
  try {
    const st = lstatOrNone(path);
    return st ? kindOf(st) : undefined;
  } catch (e) {
    if (!lockedOut(e)) throw e;
    return listed ?? kindInListing(path);
  }
}

/**
 * True when `path` is the runner-only folder `runner` or under it, by its spelling: nothing but the
 * runner writes there (the sandbox denies it to the worker, even to a process that outlived the reap).
 */
function inRunner(path: string, runner: string): boolean {
  return runner.endsWith(".runner") && isAbsolute(runner) && (path === runner || path.startsWith(`${runner}${sep}`));
}

/**
 * `path` for a POSIX shell, in single quotes (where nothing expands: no `$(…)`, backtick, `$var`
 * or `!`), a `'` in it written `'\''`; or undefined when it holds anything but printable ASCII (a
 * control or a non-ASCII character), which no printed command carries. Only for a path the runner
 * made: a printed command never carries a name a worker chose.
 */
export function shellQuoted(path: string): string | undefined {
  return /^[\x20-\x7e]+$/.test(path) ? `'${path.replaceAll("'", "'\\''")}'` : undefined;
}

/**
 * An entry in the runner-only folder whose lock, an ACL no stock tool can clear (on a link, say),
 * stops its removal: where it is (`path`) and what it is (`kind`). Its code is why the lock stayed.
 */
export class StuckError extends FactoryError {
  path: string;
  kind: EntryKind;

  constructor(code: string, path: string, kind: EntryKind, why: string) {
    // `why` is often a tool's stderr, which names the path raw: escaped too, so no part of it starts a line.
    super(code, `${escaped(path)} can't be removed: ${escapeControls(why)}`);
    this.name = "StuckError";
    this.path = path;
    this.kind = kind;
  }
}

/**
 * Clears the user immutable and append-only flags, mode 0700 and every ACL entry on the entry
 * `path` itself, wherever it is, never following it (`chflags -h`, `chmod -h`): what stops renaming
 * it into the runner-only folder. A link swapped in has them cleared on itself, never on its target.
 * Best effort: the rename tried next says what is left. Nothing here has a path form (`clearAcl`).
 */
export function unlockInPlace(path: string): void {
  // The ACL first: one such as `deny readattr` stops `chflags` itself; again once the mode lets `chmod -N` open it.
  tool("/bin/chmod", ["-h", "-N", path]);
  tool("/usr/bin/chflags", ["-h", "nouchg,nouappnd", path]);
  tool("/bin/chmod", ["-h", "700", path]);
  tool("/bin/chmod", ["-h", "-N", path]);
}

/**
 * Renames `from`, whatever it is (never followed), to `to` in the runner-only folder. A flag, an
 * ACL or a mode that stops it is cleared on `from` itself (`unlockInPlace`) and the rename tried
 * again. A rename needs the folders' write access, not the entry's, so an ACL such as `deny list`
 * doesn't stop it; `deny delete`, a flag, or a folder's mode (its `..` changes) does. Nothing that
 * follows a link runs before an entry is in the runner-only folder.
 */
export function moveIntoRunner(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (e) {
    if (!lockedOut(e)) throw e;
    unlockInPlace(from);
    renameSync(from, to);
  }
}

/**
 * Clears the ACL of `path` itself, in the runner-only folder `runner`. `chmod -h -N` never follows
 * a link, but opens the entry, which an ACL such as `deny list` (a folder) or `deny read` refuses.
 * Then the path form, which doesn't open it but follows a link: only for a folder or a file
 * (`kindAt`), under `runner`, whose folders above are real (realpath). That holds only there: a
 * process of the worker's that outlived the reap may swap an entry it can write next to for a link
 * at any instant, between any check and the command. Anywhere else it throws `acl-not-cleared`,
 * and the entry is left; in the runner-only folder, a `StuckError` (`acl-not-cleared`) when the
 * path form fails too, or can't be used (a link with an ACL of its own: no stock tool clears it).
 */
function clearAcl(path: string, runner: string, listed?: EntryKind): void {
  const r = tool("/bin/chmod", ["-h", "-N", path]);
  if (r.status === 0) return;
  const failed = (why: string): FactoryError =>
    new FactoryError("acl-not-cleared", `clearing the ACL of ${escaped(path)} failed: ${escapeControls(why.trim())}`);
  if (!inRunner(path, runner)) throw failed(r.stderr);
  const kind = kindAt(path, listed);
  if (kind === undefined) return;
  const stuck = (why: string): StuckError => new StuckError("acl-not-cleared", path, kind, `its ACL stays: ${why.trim()}`);
  if (kind !== "folder" && kind !== "file") throw stuck(r.stderr);
  if (realpathSync(dirname(path)) !== dirname(path)) throw failed(r.stderr);
  const p = tool("/bin/chmod", ["-N", path]);
  if (p.status !== 0) throw stuck(p.stderr);
}

/**
 * Clears the user immutable and append-only flags and every ACL entry on `path` itself, in the
 * runner-only folder `runner`, never following it (`chflags -h`, `chmod -h -N`): an ACL such as
 * `deny delete` stops a rename or a removal as a flag does, and its owner may always clear it. The
 * ACL is tried first, as one such as `deny readattr` stops `chflags` itself. `chmod -h -N` opens
 * the entry, so one its owner can't read (mode 000) gets mode 0600 (0700, a folder) first; then
 * `clearAcl`, whose path form a folder or a file may need. Throws when the ACL can't be cleared.
 */
function clearFlagsAndAcl(path: string, runner: string, listed?: EntryKind): void {
  tool("/bin/chmod", ["-h", "-N", path]);
  tool("/usr/bin/chflags", ["-h", "nouchg,nouappnd", path]);
  if (tool("/bin/chmod", ["-h", "-N", path]).status === 0) return;
  const kind = kindAt(path, listed);
  if (kind === undefined) return;
  tool("/bin/chmod", ["-h", kind === "folder" ? "700" : "600", path]);
  clearAcl(path, runner, kind);
}

/**
 * Makes a real folder (`kindAt`, never a link) in the runner-only folder `runner` movable and
 * changeable by its owner: clears the user immutable and append-only flags and the ACL on it (not
 * below it) and sets mode 0700 (`chmod -h`). macOS won't rename a folder its owner can't write,
 * nor anything flagged immutable or denied by an ACL. Throws `acl-not-cleared` when the ACL stays.
 */
export function unlock(path: string, runner: string): void {
  if (kindAt(path) !== "folder") return;
  unlockFolder(path, runner, "folder");
  // Again, and said when they fail: what the ACL refused before it was cleared.
  toolOk("/usr/bin/chflags", ["-h", "nouchg,nouappnd", path]);
  toolOk("/bin/chmod", ["-h", "700", path]);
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
export function ensureRunnerDir(clone: string): string {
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
 * reads it. `dir` must be absolute, normalized and under `worktreesRoot`, and what is there must be a real
 * folder, not a symlink, whose realpath is its own path: a worker could have moved its clone aside
 * and planted a link. Anything else throws `bad-clone`, and nothing is touched. It is renamed
 * first (`moveIntoRunner`: a lock in the way is cleared on the folder itself, never through a
 * link), checked again there, and only then unlocked (`unlock`). A clone whose ACL no `-h` tool
 * clears (`deny list` with `deny delete`) can't be moved: `bad-clone`, with the command its owner
 * may run (`needs: /bin/chmod -N '<clone>' as the owner`: the clone's own path, which the runner
 * made; for a role whose clone is writable, the worker's profile allows file-write on
 * `(subpath <clone>)`, which includes that path itself, so a worker process that outlives the run
 * could put a link there after the message is printed: the owner checks it with `ls -ld` first).
 * Taking a clone that is
 * already taken (the clone path empty, the moved copy there) returns it again.
 */
export function takeClone(_gone: WorkerGone, dir: string, worktreesRoot: string): TakenClone {
  const root = realpathLoose(worktreesRoot);
  // A `.` or `..` part (or a trailing `/`) would make the last part something other than the clone.
  const origin = isAbsolute(dir) && resolve(dir) === dir ? join(realpathLoose(dirname(dir)), basename(dir)) : "";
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
      moveIntoRunner(origin, path);
    } catch (e) {
      const err = asFactoryError(e, "bad-clone", "moving the clone into the runner-only folder");
      // An ACL the `-h` tools can't clear (EACCES); a flag (EPERM) they clear before the rename is tried again.
      if (!(err instanceof FactoryError) || (e as NodeJS.ErrnoException).code !== "EACCES") throw err;
      const quoted = shellQuoted(origin);
      const fix =
        quoted === undefined
          ? "no command printed: its path is not plain printable text; its ACL needs clearing as the owner"
          : `needs: /bin/chmod -N ${quoted} as the owner`;
      throw new FactoryError("bad-clone", `${err.message} (${fix})`);
    }
    if (!realFolder(path)) throw new FactoryError("bad-clone", `the clone was replaced as it was moved: ${path}`);
    try {
      unlock(path, runner);
    } catch (e) {
      throw asFactoryError(e, "bad-clone", "unlocking the clone in the runner-only folder");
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
 * Checks that `repo` can be cloned for a worker, and returns the realpath of its objects folder:
 * a git repository (`bad-repo`), not a linked worktree (`repo-is-worktree`), whose objects are
 * inside it (`objects-outside-repo`). Each refusal exits 65. `env` is the owner's git environment.
 */
export function checkRepo(repo: string, env: NodeJS.ProcessEnv): string {
  const revParse = ["-C", repo, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"];
  const dirs = run("git", revParse, { env });
  if (dirs.status !== 0) throw new FactoryError("bad-repo", `not a git repository: ${repo}`, 65);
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
  // The profile reads back only the repo: objects elsewhere (the repo given as a subfolder, a
  // separate git dir, a submodule's checkout) would be unreadable to the worker, or need more read.
  if (!isWithin(objects, repo)) {
    throw new FactoryError(
      "objects-outside-repo",
      `the repo's objects are in ${objects}, outside ${repo}: set repo to the repository's top folder`,
      65,
    );
  }
  return objects;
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
  const objects = checkRepo(o.repo, env);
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

/**
 * Checks the inputs before anything is staged: each exists (`missing-input`), and no two, nor an
 * input and `role.md` or `brief.md`, share a basename (`input-collision`). Each refusal exits 65.
 */
export function checkInputs(inputs: string[]): void {
  const names = new Set(["role.md", "brief.md"]);
  for (const input of inputs) {
    if (!existsSync(input)) throw new FactoryError("missing-input", `no such input: ${input}`, 65);
    const name = basename(input);
    if (names.has(name)) throw new FactoryError("input-collision", `two inputs would both be ${INPUT}/${name}`, 65);
    names.add(name);
  }
}

/**
 * Writes `.factory-input/role.md` and `brief.md`, and copies each input there by its basename,
 * from `sources` (by default the inputs themselves): the real paths the runner's checks read, so a
 * link changed since points nowhere new.
 */
export function stageInputs(
  clone: string,
  rolePrompt: string,
  brief: string,
  inputs: string[],
  sources: string[] = inputs,
): void {
  checkInputs(inputs);
  if (sources.length !== inputs.length) throw new FactoryError("internal-error", "inputs and sources differ in number");
  const dir = join(clone, INPUT);
  // The folder is never tracked; one the base commit brought (a symlink, say) is refused, not written through.
  if (lstatOrNone(dir)) throw new FactoryError("input-folder-exists", `${INPUT} already exists in the clone`, 65);
  mkdirSync(dir);
  writeFileSync(join(dir, "role.md"), rolePrompt);
  writeFileSync(join(dir, "brief.md"), brief);
  for (const [i, input] of inputs.entries()) {
    const from = sources[i] ?? input;
    try {
      cpSync(from, join(dir, basename(input)), { recursive: true, dereference: true });
    } catch (e) {
      const why = (e as NodeJS.ErrnoException).code ?? "error";
      throw new FactoryError("stage-failed", `input ${input} could not be staged (${why})`);
    }
  }
}

/**
 * Keeps a copy of the run's inputs as staged (R47): each `<clone>/.factory-input/<basename>`, a
 * file or a folder, copied to `<runDir>/input/<basename>` before the worker starts, so the copy is
 * what the worker was handed. The caller passes only the inputs an open role could have been
 * handed (`openInputs`, R47 as amended): a hidden input (a scenario, an earlier report) is never
 * kept, so a report's quotes of it stay in the guard's set. `role.md` and `brief.md` aren't inputs:
 * the run folder keeps `prompt.md` and `brief.md` already. With no inputs, no `input/` is made. A
 * copy that fails throws `stage-failed`.
 */
export function keepInputs(clone: string, runDir: string, inputs: string[]): void {
  if (inputs.length === 0) return;
  const to = join(runDir, "input");
  for (const input of inputs) {
    const name = basename(input);
    try {
      mkdirSync(to, { recursive: true });
      cpSync(join(clone, INPUT, name), join(to, name), { recursive: true, force: false, errorOnExist: true });
    } catch (e) {
      const why = (e as NodeJS.ErrnoException).code ?? "error";
      throw new FactoryError("stage-failed", `input ${input} could not be kept in the run folder (${why})`);
    }
  }
}

/**
 * Moves a regular file with one link. Anything else (a link, hard link, device or flagged file)
 * stays, as skipped. A destination that refuses it is not the worker's doing: `collect-failed`.
 */
function moveFile(from: string, to: string, st: Stats): number {
  if (!st.isFile() || st.nlink !== 1) return 1;
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      try {
        accessSync(dirname(to), constants.W_OK);
      } catch {
        const why = `${dirname(to)} isn't writable`;
        throw new FactoryError("collect-failed", `the run folder refused ${basename(to)}: ${why}`);
      }
      return 1;
    }
    if (code !== "EXDEV") throw e;
    copyFileSync(from, to);
    unlinkSync(from);
  }
  return 0;
}

/**
 * Never brought into the workspace, at any depth: they would act there (a repo, Claude's settings,
 * instructions or MCP servers). Compared folded (`foldName`), in any case or look-alike spelling.
 */
const NEVER_COLLECTED = new Set([".git", ".claude", "claude.md", "claude.local.md", "agents.md", ".mcp.json"]);
const neverCollected = (name: string): boolean => NEVER_COLLECTED.has(foldName(name));

/**
 * Moves the regular files under `from` (a real folder in the runner-only folder `runner`) to the
 * same places under `to`, opening up each folder's mode first. Returns how many entries it skipped.
 */
function moveTree(from: string, to: string, runner: string, skip: Set<string> = new Set()): number {
  let skipped = 0;
  unlock(from, runner);
  for (const name of readdirSync(from)) {
    if (skip.has(name)) continue;
    if (neverCollected(name)) {
      skipped++;
      continue;
    }
    const src = join(from, name);
    const st = lstatSync(src);
    skipped += st.isDirectory() ? moveTree(src, join(to, name), runner) : moveFile(src, join(to, name), st);
  }
  return skipped;
}

/**
 * Moves the taken clone's `.factory-output/report.md` to `runDir/report.md`, and everything else
 * to `runDir/output/`, but `.git`, `.claude`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` and
 * `.mcp.json`, in any case, at any depth. The folder is first renamed, whatever it is, into the
 * runner-only folder, and only that copy is walked. Returns how many entries were left behind
 * (those names, links and other non-regular files). A mode or flag of the worker's that still
 * stops it throws `collect-failed`.
 */
export function collectOutputs(clone: TakenClone, runDir: string): { skipped: number } {
  checkTaken(clone);
  const out = join(clone.path, OUTPUT);
  if (!lstatOrNone(out)) return { skipped: 0 };
  try {
    const runner = ensureRunnerDir(clone.origin);
    const staged = join(runner, "output");
    if (lstatOrNone(staged)) removeTree(staged, runner);
    unlock(out, runner);
    renameSync(out, staged);
    if (!lstatSync(staged).isDirectory()) return { skipped: 1 };
    const report = join(staged, "report.md");
    unlock(staged, runner);
    const st = lstatOrNone(report);
    const skipped = st ? moveFile(report, join(runDir, "report.md"), st) : 0;
    return { skipped: skipped + moveTree(staged, join(runDir, "output"), runner, new Set(["report.md"])) };
  } catch (e) {
    throw asFactoryError(e, "collect-failed", "collecting the outputs");
  }
}

const BUNDLE_HEADERS = ["# v2 git bundle", "# v3 git bundle"];
const BUNDLE_HEADER_MAX = 64 * 1024;

/**
 * Checks a bundle's header as git reads it, up to the blank line that ends it: the signature, then
 * (v3 only) `@object-format=` capabilities and no other (a `@filter` one makes a partial bundle,
 * whose missing objects git would go looking for), then prerequisite and ref lines. A header
 * longer than 64 KiB, or anything else, throws `bad-bundle`.
 */
function checkBundleHeader(bundle: Buffer): void {
  const head = bundle.subarray(0, BUNDLE_HEADER_MAX).toString("latin1");
  const end = head.indexOf("\n\n");
  if (end < 0) throw new FactoryError("bad-bundle", "the bundle's header doesn't end within 64 KiB");
  const [signature = "", ...lines] = head.slice(0, end).split("\n");
  if (!BUNDLE_HEADERS.includes(signature)) throw new FactoryError("bad-bundle", "the bundle has no git bundle header");
  for (const line of lines) {
    if (line.startsWith("@")) {
      if (signature.includes("v3") && /^@object-format=[a-z0-9]+$/.test(line)) continue;
      const name = line.split("=")[0];
      throw new FactoryError("bad-bundle", `the bundle has a capability other than @object-format: ${name}`);
    }
    if (!/^-?[0-9a-f]{40}([0-9a-f]{24})?( .*)?$/.test(line)) {
      throw new FactoryError("bad-bundle", "the bundle's header has a line that is neither a prerequisite nor a ref");
    }
  }
}

/** The staging folders' names, compared folded (`foldName`), so another case or a look-alike counts. */
const RESERVED = new Set([INPUT, OUTPUT]);
const reserved = (name: string): boolean => RESERVED.has(foldName(name));

/** True when tree paths (`ls-tree -z --name-only`, NUL-separated) hold a staging folder's name at any depth. */
function holdsReserved(names: string): boolean {
  return names.split("\0").some((path) => path.split("/").some(reserved));
}

/**
 * Refuses (`reserved-path`, 65) a base whose tree already tracks `.factory-input` or
 * `.factory-output` at any depth: the clone would hold it where the run stages its inputs and
 * outputs, and the branch could not come back. `env` is the owner's git environment.
 */
export function checkBaseTree(repo: string, base: string, env: NodeJS.ProcessEnv): void {
  const list = ["--no-replace-objects", "-C", repo, "ls-tree", "-r", "-t", "-z", "--name-only", "--full-tree"];
  const names = runOk("git", [...list, "--end-of-options", base], { env: ownerGitEnv(env) }).stdout;
  if (holdsReserved(names)) {
    const what = `the base ${base.slice(0, 7)} tracks ${INPUT} or ${OUTPUT}, a run's staging folder`;
    throw new FactoryError("reserved-path", `${what}: start from a commit that doesn't`, 65);
  }
}

/**
 * Refuses (`reserved-path`, 65) a branch any of whose commits holds `.factory-input` or
 * `.factory-output` at any depth, as a folder, a file or a submodule: it would carry the worker's
 * role prompt, brief or inputs into the owner's repo. The bundle is fetched, with object checks,
 * into a bare repo of the runner's own, in the runner-only folder, whose alternates are the repo's
 * objects (the base is there), and every commit of `base..ref` has its whole tree listed there;
 * nothing reaches the owner's repo first. That repo is removed again on every path. Returns those
 * commits (`rev-list <ref> ^<base>`, newest first): the branch's new commits, which the caller
 * looks up in the product repo, never here, where the alternates make every one present.
 */
function checkReservedPaths(o: {
  bundle: string;
  runner: string;
  repo: string;
  ref: string;
  base: string;
  repoEnv: NodeJS.ProcessEnv;
}): string[] {
  const check = join(o.runner, "check.git");
  const git = (...args: string[]): string =>
    runOk("git", ["--no-replace-objects", "-C", check, ...args], { env: o.repoEnv }).stdout;
  if (lstatOrNone(check)) removeTree(check, o.runner);
  try {
    runOk("git", ["init", "-q", "--bare", check], { env: o.repoEnv });
    writeFileSync(join(check, "objects/info/alternates"), `${checkRepo(o.repo, o.repoEnv)}\n`);
    const fetch = ["fetch", "-q", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no"];
    git("-c", "transfer.fsckObjects=true", ...fetch, "--no-auto-maintenance", o.bundle, `${o.ref}:${o.ref}`);
    const commits = git("rev-list", "--end-of-options", o.ref, `^${o.base}`).split("\n").filter((c) => c !== "");
    for (const commit of commits) {
      const names = git("ls-tree", "-r", "-t", "-z", "--name-only", "--full-tree", "--end-of-options", commit);
      if (holdsReserved(names)) {
        const what = `commit ${commit.slice(0, 7)} holds ${INPUT} or ${OUTPUT}, a run's staging folder`;
        throw new FactoryError("reserved-path", `${what}: the branch is not brought back`, 65);
      }
    }
    return commits;
  } finally {
    removeTree(check, o.runner);
  }
}

/**
 * Brings the taken clone's `branch` into `repo` as a new ref, through a bundle. In the clone, git
 * runs only under `sandboxPrefix`, with the worker's `env`: build its profile and `workerEnv` with
 * `clone.path` as the clone and `clone.tmp` as the run's temp folder. Each sandboxed step runs in a
 * process group of its own; what it leaves behind, in the group or with the run's marker (`runId`),
 * is killed (`reapRun`), and must be gone within 5 s (`worker-alive` otherwise), and the taken
 * clone is checked again after it (`bad-clone`).
 * The sandboxed `bundle create` writes the bundle to a pipe the runner reads, and the runner writes
 * it into its own file in the runner-only folder, so no bundle ever sits where a worker could write
 * and the step holds no file of the runner's. On the owner's side, git runs with
 * `ownerGitEnv(repoEnv)` on that file only: its header checked, verified, fetched with object
 * checks and without tags, FETCH_HEAD, submodules or maintenance, and kept only if the new head
 * descends from `base`. Any failure once the fetch has started removes the ref again. Refuses
 * (`branch-exists`) when the repo already has the branch, and (`reserved-path`, 65) a branch whose
 * commits hold a staging folder, checked in a repo of the runner's own before the fetch.
 * The run's own commits (spec 6.4, call 22) are the branch's new commits the product repo lacks,
 * looked up there (`batchCheck` through `pinnedGit`, never in `check.git`); a lookup that fails is
 * `collect-failed` (R137). Some: they are written to `runDir`'s own-commits file before the fetch,
 * and the head must be one of them (`collect-failed` otherwise). None (the branch reset onto, or
 * fast-forwarded to, commits the repo already holds), or no commits beyond `base`: null, and no
 * file, ref or head. Otherwise the head.
 * The lookup, the file and the fetch run as one step under the runs' lock (`runsDir`), so a commit
 * two workers made alike is only the first fetcher's; the fetch and the checks after it each have
 * `stepTimeoutMs` (`command-failed` past it) and `GIT_NO_LAZY_FETCH=1`. The lock is taken in turns of `LOCK_TURN_MS`
 * (R114): after each failed try the event loop turns, so a signal reaches its handler, and then
 * `stopped()` is asked; true ends the wait with `{ stopped: true }`, nothing fetched. Past
 * `lockWaitMs` (by default `stepTimeoutMs` when given, else ten minutes, R140) the last `lock-busy`
 * (75) is thrown, naming the whole wait.
 */
export async function bringBranchBack(
  clone: TakenClone,
  o: {
    repo: string;
    branch: string;
    base: string;
    sandboxPrefix: string[];
    env: NodeJS.ProcessEnv;
    repoEnv: NodeJS.ProcessEnv;
    runId: string;
    /** How long a sandboxed step may take; ten minutes by default. */
    stepTimeoutMs?: number;
    /** The runs' folder, whose lock the fetch is under. */
    runsDir: string;
    /** The run's folder, where its own-commits file goes. */
    runDir: string;
    /** True once the run is to end rather than wait on for the lock; asked only after a failed try. */
    stopped: () => boolean;
    /** How long to wait for the runs' lock in all: `stepTimeoutMs`, else ten minutes, by default. */
    lockWaitMs?: number;
  },
): Promise<BroughtBack> {
  const ref = `refs/heads/${o.branch}`;
  const repoEnv = ownerGitEnv(o.repoEnv);
  const inClone = (...args: string[]): Buffer => {
    const argv = [...o.sandboxPrefix, "git", "-C", clone.path, ...args];
    let step: { pid: number; stdout: Buffer };
    try {
      // runBytes kills what is left in the step's group on every path, a timeout included.
      step = runBytes(argv[0]!, argv.slice(1), { env: o.env, timeoutMs: o.stepTimeoutMs ?? 10 * 60 * 1000 });
    } catch (e) {
      for (const pid of runProcesses(o.runId)) killQuietly(pid);
      throw e;
    }
    reapRun(step.pid, o.runId, 5000);
    checkTaken(clone);
    return step.stdout;
  };
  const inRepo = (...args: string[]): string => runOk("git", ["-C", o.repo, ...args], { env: repoEnv }).stdout.trim();
  const hasRef = (): boolean =>
    run("git", ["-C", o.repo, "show-ref", "--verify", "--quiet", ref], { env: repoEnv }).status === 0;
  if (hasRef()) throw new FactoryError("branch-exists", `the repo already has ${ref}`);
  if (!(Number(inClone("rev-list", "--count", `${o.base}..${ref}`).toString("utf8").trim()) > 0)) return null;
  const bundle = inClone("bundle", "create", "-q", "-", ref, `^${o.base}`);
  checkBundleHeader(bundle);
  const file = join(ensureRunnerDir(clone.origin), "branch.bundle");
  rmSync(file, { force: true });
  writeFileSync(file, bundle, { flag: "wx", mode: 0o600 });
  inRepo("bundle", "verify", "-q", file);
  const runner = ensureRunnerDir(clone.origin);
  const listed = checkReservedPaths({ bundle: file, runner, repo: o.repo, ref, base: o.base, repoEnv });
  const ownCommits = (): string[] => {
    try {
      const seen = batchCheck(pinnedGit(o.repo, o.repoEnv), o.repo, listed);
      return listed.filter((sha) => seen.get(sha) === "missing");
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      throw new FactoryError("collect-failed", `looking up the branch's own commits in the repo failed: ${why}`);
    }
  };
  // Under the lock, the fetch, rev-parse and merge-base below have the step's time limit, their
  // group killed past it, and never fetch a missing object from a promisor remote: a hung one would
  // hold the lock. The own-commits batch-check, show-ref and the cleanup update-ref have neither.
  const lockedEnv = { ...repoEnv, GIT_NO_LAZY_FETCH: "1" };
  const timeoutMs = o.stepTimeoutMs ?? 10 * 60 * 1000;
  const underLock = (...args: string[]): RunResult => {
    const r = runCapped("git", ["-C", o.repo, ...args], { env: lockedEnv, timeoutMs });
    if (r.timedOut) throw new FactoryError("command-failed", `git -C ${o.repo} ${args.join(" ")} took over ${timeoutMs / 1000} s`);
    return r;
  };
  const underLockOk = (...args: string[]): string => {
    const r = underLock(...args);
    if (r.status !== 0) {
      const how = r.status === null ? "did not start or was killed" : `exited ${r.status}`;
      throw new FactoryError("command-failed", `git -C ${o.repo} ${args.join(" ")} ${how}: ${r.stderr.trim().split("\n").slice(-5).join("\n")}`);
    }
    return r.stdout.trim();
  };
  const fetchIt = (): { head: string } | null => {
    const own = ownCommits();
    if (own.length === 0) return null;
    try {
      writeOwnCommits(o.runDir, own);
    } catch (e) {
      throw asFactoryError(e, "collect-failed", "writing the run's own-commits file");
    }
    try {
      // --no-tags: git would otherwise follow any tag in the bundle into the repo. Submodules are
      // never fetched: git would recurse into the owner's initialized ones, over the network.
      const fetch = ["fetch", "-q", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no"];
      underLockOk("-c", "transfer.fsckObjects=true", ...fetch, "--no-auto-maintenance", file, `${ref}:${ref}`);
      const head = underLockOk("rev-parse", "--verify", `${ref}^{commit}`);
      if (!own.includes(head)) throw new FactoryError("collect-failed", `${ref}'s head is not one of the run's own commits`);
      if (underLock("merge-base", "--is-ancestor", o.base, head).status !== 0) {
        throw new FactoryError("not-descendant", `${ref} does not descend from the base`);
      }
      return { head };
    } catch (e) {
      if (hasRef()) run("git", ["-C", o.repo, "update-ref", "-d", ref], { env: repoEnv });
      throw e;
    }
  };
  const lockWaitMs = o.lockWaitMs ?? o.stepTimeoutMs ?? 10 * 60 * 1000;
  const deadline = Date.now() + lockWaitMs;
  for (;;) {
    try {
      return withLock(o.runsDir, fetchIt, Math.max(0, Math.min(LOCK_TURN_MS, deadline - Date.now())));
    } catch (e) {
      if (!(e instanceof FactoryError) || e.code !== "lock-busy") throw e;
      await turns();
      if (o.stopped()) return { stopped: true };
      if (Date.now() >= deadline) {
        const message = e.message.replace(/ for over [0-9.]+ s/, ` for over ${lockWaitMs / 1000} s`);
        throw new FactoryError("lock-busy", message, e.exitCode);
      }
    }
  }
}

/** How long one turn at the runs' lock lasts, at the bring-back. */
const LOCK_TURN_MS = 1000;

/** What `bringBranchBack` returns: the head brought back, a stop that ended its wait, or null (no new commits). */
export type BroughtBack = { head: string } | { stopped: true } | null;

/** True for what a flag (EPERM) or an ACL or a mode (EACCES) may have stopped. */
function lockedOut(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "EACCES";
}

/**
 * Clears the flags, mode and ACL of the real folder `path` in the runner-only folder `runner`
 * (never a link: `listed` is what its folder's listing said, for when its lstat is refused), and
 * gives it mode 0700. Throws a `StuckError` when its ACL can't be cleared (`clearAcl`).
 */
function unlockFolder(path: string, runner: string, listed?: EntryKind): void {
  if (kindAt(path, listed) !== "folder") return;
  tool("/bin/chmod", ["-h", "-N", path]);
  tool("/usr/bin/chflags", ["-h", "nouchg,nouappnd", path]);
  tool("/bin/chmod", ["-h", "700", path]);
  clearAcl(path, runner, "folder");
}

/** Runs each of `fixes`, every one of them, and then throws the first one's error, if any. */
function allOf(...fixes: (() => void)[]): void {
  const errors: unknown[] = [];
  for (const fix of fixes) {
    try {
      fix();
    } catch (e) {
      errors.push(e);
    }
  }
  if (errors.length > 0) throw errors[0];
}

/**
 * `step()`, and, when a lock (`lockedOut`) stopped it and `fix` is set, `unlockIt()` and `step()`
 * once more. When that fails again on a lock that `unlockIt` said it couldn't clear (a
 * `StuckError`), that is what it throws: the entry and why it stays.
 */
function unlocking<T>(fix: boolean, step: () => T, unlockIt: () => void): T {
  try {
    return step();
  } catch (e) {
    if (!fix || !lockedOut(e)) throw e;
    let why: unknown;
    try {
      unlockIt();
    } catch (u) {
      why = u;
    }
    try {
      return step();
    } catch (again) {
      throw why instanceof StuckError && lockedOut(again) ? why : again;
    }
  }
}

/** At most `REMOVE_BATCH` entries of the folder `dir`, read one by one: each name and what its listing says it is. */
function someEntries(dir: string): { name: string; kind: EntryKind }[] {
  const entries: { name: string; kind: EntryKind }[] = [];
  const d = opendirSync(dir);
  try {
    for (let e = d.readSync(); e !== null && entries.length < REMOVE_BATCH; e = d.readSync()) {
      entries.push({ name: e.name, kind: kindOf(e) });
    }
  } finally {
    d.closeSync();
  }
  return entries;
}

/** How many names `removeWalk` reads from a folder at a time. */
const REMOVE_BATCH = 1024;

/** How many times `removeWalk` lists a folder again while it still holds something, before it gives up. */
const RELIST_MAX = 100;

/**
 * Removes `path` and everything under it, in the runner-only folder `runner`, never following a
 * link: each entry is lstat'd, a link is unlinked, and a folder is emptied and removed. `stop` is
 * called before each entry, and throws when the removal must end. With `fix`, a lock in the way of a
 * step (a flag, an ACL or a mode on the entry or, below the top, on its folder) is cleared on that
 * entry and its folder (`clearFlagsAndAcl`, `unlockFolder`), and the step tried again once. `listed`
 * is what the entry's folder's listing said it is.
 */
function removeWalk(path: string, runner: string, stop: () => void, fix: boolean, top = true, listed?: EntryKind): void {
  stop();
  const unlockUp = (): void => {
    if (!top) unlockFolder(dirname(path), runner, "folder");
  };
  // The entry first, then its folder: what is said when both stay is the entry's.
  const st = unlocking(fix, () => lstatOrNone(path), () => allOf(() => clearFlagsAndAcl(path, runner, listed), unlockUp));
  if (!st) return;
  const kind = kindOf(st);
  if (kind !== "folder") {
    unlocking(fix, () => unlinkSync(path), () => allOf(() => clearFlagsAndAcl(path, runner, kind), unlockUp));
    return;
  }
  for (let pass = 0; ; pass++) {
    const entries = unlocking(fix, () => someEntries(path), () => unlockFolder(path, runner, "folder"));
    if (entries.length === 0) break;
    if (pass >= RELIST_MAX) throw new FactoryError("remove-failed", `entries keep coming in ${path}`);
    for (const e of entries) removeWalk(join(path, e.name), runner, stop, fix, false, e.kind);
  }
  unlocking(fix, () => rmdirSync(path), () => allOf(() => unlockFolder(path, runner, "folder"), unlockUp));
}

/**
 * Runs one of `removeTree`'s batch steps, `cmd` with `args`, over `path`, for at most the time
 * `left()`; a step it cuts throws `remove-unfinished`. Each step is idempotent: one killed halfway
 * leaves nothing that the next removal can't do again.
 */
function batchStep(cmd: string, args: string[], left: () => number, path: string): void {
  const ms = left();
  if (!Number.isFinite(ms)) {
    tool(cmd, args);
    return;
  }
  const [c, a] = hooked(cmd, args);
  if (runCapped(c, a, { env: TOOL_ENV, timeoutMs: Math.max(1, Math.ceil(ms)) }).timedOut) {
    throw new FactoryError("remove-unfinished", `removing ${path} stopped at its deadline, in ${basename(cmd)}`);
  }
}

/**
 * Removes `path` and everything under it, never following a link (`removeWalk`). `path` must be in
 * the runner-only folder `runner` (`remove-failed` otherwise): what is anywhere else a surviving
 * process of the worker's may swap for a link, so it is first renamed there (`moveIntoRunner`).
 * When a lock is in the way it clears, below `path` and without following a link, the user
 * immutable and append-only flags (`chflags -R`), the ACLs (`find -P` and `chmod -h -N`), the
 * folders' modes (`find -P` and `chmod -h 700`) and the entries' (`chmod -R u+rw`: neither
 * `chflags -R` nor that follows a link), and removes it again, clearing what those could not reach
 * entry by entry. `left()` is the time it has left, in milliseconds: it is checked before each
 * entry and each of those steps, and caps each step; once it is spent the removal stops, leaving
 * the rest, `remove-unfinished`. Throws a `StuckError` for an entry whose ACL no stock tool clears, and
 * `remove-failed` when the locks can't be cleared otherwise.
 */
export function removeTree(path: string, runner: string, left: () => number = () => Infinity): void {
  if (!inRunner(path, runner)) throw new FactoryError("remove-failed", `not in the runner-only folder: ${path}`);
  const stop = (): void => {
    if (left() <= 0) throw new FactoryError("remove-unfinished", `removing ${path} stopped at its deadline`);
  };
  const unfinished = (e: unknown): boolean => e instanceof FactoryError && e.code === "remove-unfinished";
  try {
    removeWalk(path, runner, stop, false);
    return;
  } catch (e) {
    if (unfinished(e)) throw e;
  }
  try {
    let kind: EntryKind | undefined;
    try {
      kind = kindAt(path);
    } catch {
      // What refuses even its folder's listing: `removeWalk` says what.
    }
    if (kind === "folder") {
      const acls = ["-P", path, "!", "-type", "l", "-exec", "/bin/chmod", "-h", "-N", "{}", "+"];
      const steps: [string, string[]][] = [
        ["/usr/bin/chflags", ["-R", "nouchg,nouappnd", path]],
        ["/usr/bin/find", acls],
        ["/usr/bin/find", ["-P", path, "-type", "d", "-exec", "/bin/chmod", "-h", "700", "{}", "+"]],
        ["/bin/chmod", ["-R", "u+rw", path]],
        // `chmod -N` can't open an entry of mode 000: the ACLs again once the modes let it.
        ["/usr/bin/find", acls],
      ];
      for (const [cmd, args] of steps) {
        stop();
        batchStep(cmd, args, left, path);
      }
    }
    removeWalk(path, runner, stop, true, true, kind);
  } catch (e) {
    if (unfinished(e)) throw e;
    throw asFactoryError(e, "remove-failed", `removing ${path}`);
  }
}

/**
 * Removes the clone, its temp folder and the runner-only folder (which holds the taken clone, if
 * any), all of which must be normalized absolute paths under `worktreesRoot` (`bad-path`
 * otherwise). It needs no check of the clone folder: whatever is at the clone's and the temp
 * folder's paths, a planted symlink included, is renamed into the runner-only folder
 * (`moveIntoRunner`) and removed there, and nothing is followed. Removing what is already gone is fine.
 */
export function removeClone(_gone: WorkerGone, dir: string, tmp: string, worktreesRoot: string): void {
  const root = realpathLoose(worktreesRoot);
  // Folders above are realpathed, the last part is not: a link there is moved, never followed.
  const real = (path: string): string => join(realpathLoose(dirname(path)), basename(path));
  for (const path of [dir, tmp]) {
    if (!isAbsolute(path) || resolve(path) !== path || !real(path).startsWith(`${root}${sep}`)) {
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
        moveIntoRunner(path, join(runner, `remove-${stamp}-${i}`));
      } catch (e) {
        throw asFactoryError(e, "remove-failed", `moving ${path} aside`);
      }
    });
  }
  if (lstatOrNone(runner)) removeTree(runner, runner);
}
