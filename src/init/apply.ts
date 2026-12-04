import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { PROJECT_KEY, REPO_KEY } from "../config/repo-record.ts";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { ownerGitEnv } from "../run/clone.ts";
import type { Action, Owned } from "./plan.ts";

/** `applyInit`'s failure: the cause, and each path it couldn't remove, as `<path> (<code>)`. */
export class InitFailed extends FactoryError {
  leftBehind: string[];

  constructor(cause: FactoryError, leftBehind: string[]) {
    super(cause.code, cause.message, cause.exitCode);
    this.name = "InitFailed";
    this.leftBehind = leftBehind;
  }
}

/** Something this run made, to remove if a later step fails. */
interface Made {
  kind: "dir" | "file" | "tree" | "line";
  path: string;
  /** A tree renamed over an empty folder: the folder is made again once the tree is gone. */
  wasEmptyFolder?: boolean;
  /** A line this run added to the file `path` (which it created, if `created`). */
  line?: string;
  created?: boolean;
}

/** Removes the last line of `m.path` that is `m.line`; the file too when this run created it and nothing else is left. */
function removeLine(m: Made): void {
  const lines = readFileSync(m.path, "utf8").split("\n");
  const at = lines.lastIndexOf(m.line ?? "");
  if (at >= 0) lines.splice(at, 1);
  const text = lines.join("\n");
  if (m.created && text.trim() === "") unlinkSync(m.path);
  else writeFileSync(m.path, text);
}

/** The exit code of a run stopped by `signal`: 128 plus its number. */
const SIGNAL_EXIT: Readonly<Record<string, number>> = { SIGINT: 130, SIGTERM: 143 };

function interrupted(signal: string): FactoryError {
  return new FactoryError("interrupted", `stopped by ${signal}`, SIGNAL_EXIT[signal] ?? 1);
}

function errnoCode(e: unknown): string {
  return (e as NodeJS.ErrnoException).code ?? "unknown";
}

/** Runs an fs step, turning its error into one that names `path`, the final path, in full. */
function fsStep<T>(what: string, path: string, step: () => T): T {
  try {
    return step();
  } catch (e) {
    throw new FactoryError(`${what}-failed`, `${what} ${path}: ${errnoCode(e)}`);
  }
}

/** A protected folder's mode: the owner's alone. */
const OWNED_MODE = 0o700;

function notOwned(code: string, path: string, what: string): FactoryError {
  return new FactoryError(code, `${path} is ${what}, where the factory keeps its own records; it makes none through it`, 65);
}

/**
 * Makes the protected folder `path` (at `at`, its staged place when in a staged root) with
 * `mkdirSync(at, { mode: 0o700 })`, then `lstat`s it: a link or anything but a folder there is
 * refused with `owned.code` (65), its reader's code. A folder there already (one made since the
 * plan) is kept as it is, never re-moded, unless `owned.fresh` refuses it. Only a folder this run
 * made is set to 0700, whatever the umask, through a descriptor opened without following a link and
 * checked to be the folder the `lstat` saw. `onMade` runs as soon as the mkdir succeeds, so an undo
 * removes it whatever fails after.
 */
function makeOwned(path: string, at: string, owned: Owned, onMade: () => void): void {
  let madeHere = true;
  try {
    mkdirSync(at, { mode: OWNED_MODE });
  } catch (e) {
    if (errnoCode(e) !== "EEXIST") throw new FactoryError("mkdir-failed", `mkdir ${path}: ${errnoCode(e)}`);
    madeHere = false;
  }
  if (madeHere) onMade();
  const st = fsStep("mkdir", path, () => lstatSync(at));
  if (!st.isDirectory()) throw notOwned(owned.code, path, st.isSymbolicLink() ? "a link" : "not a folder");
  if (!madeHere) {
    if (owned.fresh !== undefined) throw new FactoryError(owned.fresh.code, owned.fresh.message, 65);
    return;
  }
  let fd: number;
  try {
    fd = openSync(at, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (e) {
    const errno = errnoCode(e);
    if (errno === "ELOOP" || errno === "ENOTDIR") throw notOwned(owned.code, path, "no longer the folder this run made");
    throw new FactoryError("chmod-failed", `chmod ${path}: ${errno}`);
  }
  try {
    const open = fstatSync(fd);
    if (open.dev !== st.dev || open.ino !== st.ino) throw notOwned(owned.code, path, "no longer the folder this run made");
    fsStep("chmod", path, () => fchmodSync(fd, OWNED_MODE));
  } finally {
    closeSync(fd);
  }
}

/** Removes what `made` lists, newest first; returns what it couldn't, as `<path> (<code>)`. */
function undo(made: Made[]): string[] {
  const left: string[] = [];
  for (const m of [...made].reverse()) {
    try {
      if (m.kind === "tree") {
        rmSync(m.path, { recursive: true, force: true });
        if (m.wasEmptyFolder) mkdirSync(m.path);
      } else if (m.kind === "file") unlinkSync(m.path);
      else if (m.kind === "line") removeLine(m);
      else rmdirSync(m.path);
    } catch (e) {
      left.push(`${m.path} (${errnoCode(e)})`);
    }
  }
  return left;
}

/**
 * Carries out `planInit`'s actions in order, as the owner, with git's location variables dropped
 * (`ownerGitEnv`).
 * - Each folder a `git-init` names (the workspace, a new repo) is built in a temp folder beside
 *   it and renamed into place only once its commit is made, so it never exists half made. The
 *   workspace's git-init also records the product repo (the action's `repo`) in its `.git/config`,
 *   as `factory.repo`.
 * - That commit adds exactly the files written there, with `git add -f`, so the owner's global
 *   excludes can't drop one.
 * - A write never replaces a file (`wx`).
 * - A register appends the workspace's line to the list of workspaces, unless the line is there
 *   already, and makes the list mode 0600 either way; an undo takes the line out again.
 * - On any failure, everything this run made is removed (a folder made above those, such as
 *   `~/factories`, only when empty), and `InitFailed` names the failing step's final path and
 *   what couldn't be removed. Git's own stderr (a hook's words, say) goes to stderr as it is.
 * - SIGINT and SIGTERM only set a flag while it runs: the step under way ends (git, which gets
 *   Ctrl-C too, may fail), no further step starts, everything is removed as for a failure, and
 *   the error is `interrupted`, exit 130 or 143. The flag is checked between steps, so a signal
 *   after the last one still undoes the run.
 * - A staged folder is made with a plain mkdir (the umask's mode); one renamed over an existing
 *   empty folder first takes that folder's mode. A protected folder's mkdir (`owned`) is made
 *   0700 by `makeOwned`, and refused when a link or anything but a folder is there.
 * - A `git-init-in-place` makes an existing folder of code a repo where it is (`--git-init`): it
 *   refuses (`repo-has-git`, 65) a `.git` already there, else records `<folder>/.git` for undo
 *   and runs `git init`. Its `git-commit-all` runs `git add -A` and the commit there, as the
 *   owner, with their identity and excludes. An undo removes that `.git` and nothing else in
 *   the folder.
 */
export async function applyInit(actions: Action[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const gitEnv = ownerGitEnv(env);
  const roots = actions.filter((a) => a.kind === "git-init").map((a) => a.path);
  const stages = new Map<string, string>();
  const written = new Map<string, string[]>();
  const made: Made[] = [];

  const rootOf = (p: string): string | undefined => roots.find((r) => p === r || p.startsWith(`${r}/`));
  /** Makes `dir` and every missing folder above it, each recorded. */
  const mkdirs = (dir: string): void => {
    if (existsSync(dir)) return;
    mkdirs(dirname(dir));
    fsStep("mkdir", dir, () => mkdirSync(dir));
    made.push({ kind: "dir", path: dir });
  };
  // A plain mkdir, so the stage gets the mode the umask gives any new folder (`mkdtemp` makes 0700).
  const newStage = (root: string): string => {
    const stage = join(dirname(root), `.${basename(root)}.init-${randomBytes(6).toString("hex")}`);
    fsStep("mkdir", root, () => mkdirSync(stage));
    return stage;
  };
  const stageOf = (root: string): string => {
    const known = stages.get(root);
    if (known !== undefined) return known;
    mkdirs(dirname(root));
    const stage = newStage(root);
    made.push({ kind: "tree", path: stage });
    stages.set(root, stage);
    written.set(root, []);
    return stage;
  };
  let signal: string | undefined;
  const onSignal = (s: NodeJS.Signals): void => {
    signal ??= s;
  };
  /** Runs git (its stderr is the caller's), and waits, so a signal's handler can run meanwhile. */
  const git = async (root: string, step: string, args: string[]): Promise<void> => {
    const r = await new Promise<{ code: number | null; sig: string | null; err?: unknown }>((done) => {
      const child = spawn("git", args, { env: gitEnv, stdio: ["ignore", "ignore", "inherit"] });
      child.on("error", (err) => done({ code: null, sig: null, err }));
      child.on("close", (code, sig) => done({ code, sig }));
    });
    if (r.code === 0) return;
    // Ctrl-C reaches git too, which may end before this process's handler has run.
    if (r.sig === "SIGINT" || r.sig === "SIGTERM") signal ??= r.sig;
    if (signal !== undefined) throw interrupted(signal);
    const how = r.err !== undefined ? errnoCode(r.err) : `exit ${r.code ?? r.sig ?? "?"}`;
    throw new FactoryError("git-failed", `git ${step} failed for ${root} (${how})`);
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    for (const a of actions) {
      if (signal !== undefined) throw interrupted(signal);
      const root = rootOf(a.path);
      if (a.kind === "mkdir" && a.owned !== undefined) {
        const owned = a.owned;
        if (root === undefined) {
          mkdirs(dirname(a.path));
          makeOwned(a.path, a.path, owned, () => made.push({ kind: "dir", path: a.path }));
        } else {
          // In the stage, which an undo removes whole.
          makeOwned(a.path, join(stageOf(root), relative(root, a.path)), owned, () => {});
        }
      } else if (a.kind === "mkdir") {
        if (root === undefined) mkdirs(a.path);
        else if (a.path === root) stageOf(root);
        else fsStep("mkdir", a.path, () => mkdirSync(join(stageOf(root), relative(root, a.path))));
      } else if (a.kind === "write") {
        const text = a.detail ?? "";
        if (root === undefined) {
          mkdirs(dirname(a.path));
          fsStep("write", a.path, () => writeFileSync(a.path, text, { flag: "wx" }));
          made.push({ kind: "file", path: a.path });
        } else {
          const rel = relative(root, a.path);
          fsStep("write", a.path, () => writeFileSync(join(stageOf(root), rel), text, { flag: "wx" }));
          written.get(root)?.push(rel);
        }
      } else if (a.kind === "register") {
        const line = a.detail;
        if (line === undefined || line.includes("\n")) {
          throw new FactoryError("internal-error", `no workspace, or not one line, to register in ${a.path}`);
        }
        mkdirs(dirname(a.path));
        const created = !existsSync(a.path);
        const text = created ? "" : fsStep("register", a.path, () => readFileSync(a.path, "utf8"));
        if (!text.split("\n").includes(line)) {
          const add = `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`;
          fsStep("register", a.path, () => appendFileSync(a.path, add, { mode: 0o600 }));
          made.push({ kind: "line", path: a.path, line, created });
        }
        // The briefing ignores a list its group or others can write, so it is made 0600 either way.
        fsStep("register", a.path, () => chmodSync(a.path, 0o600));
      } else if (a.kind === "git-init-in-place") {
        const dotGit = join(a.path, ".git");
        // Never recorded unless this run makes it, so an undo can't remove a .git it found.
        if (lstatSync(dotGit, { throwIfNoEntry: false }) !== undefined) {
          throw new FactoryError("repo-has-git", `${a.path} holds a .git already`, 65);
        }
        made.push({ kind: "tree", path: dotGit });
        await git(a.path, "init", ["init", "-q", "-b", a.detail ?? "main", "--", a.path]);
      } else if (a.kind === "git-commit-all") {
        // Only in a repo this run made: never a commit in a repo it found.
        if (a.detail === undefined || !made.some((m) => m.path === join(a.path, ".git"))) {
          throw new FactoryError("internal-error", `no git-init-in-place or no message for the commit in ${a.path}`);
        }
        await git(a.path, "add", ["-C", a.path, "add", "-A"]);
        await git(a.path, "commit", ["-C", a.path, "commit", "-q", "-m", a.detail]);
      } else if (a.kind === "git-init") {
        await git(a.path, "init", ["init", "-q", "-b", a.detail ?? "main", "--", stageOf(a.path)]);
        // The workspace's: the product repo it was made for, recorded where its coordinator can't edit it.
        if (a.repo !== undefined) {
          const config = join(stageOf(a.path), ".git", "config");
          await git(a.path, "config", ["config", "--file", config, REPO_KEY, a.repo]);
          // And its project's name, which migration 0001's re-run checks factory.md against (ruling S19).
          if (a.project !== undefined) await git(a.path, "config", ["config", "--file", config, PROJECT_KEY, a.project]);
        }
      } else {
        if (root === undefined || a.detail === undefined) {
          throw new FactoryError("internal-error", `no git-init or no message for the commit in ${a.path}`);
        }
        const stage = stageOf(root);
        await git(root, "add", ["-C", stage, "add", "-f", "--", ...(written.get(root) ?? [])]);
        await git(root, "commit", ["-C", stage, "commit", "-q", "-m", a.detail]);
        const wasEmptyFolder = existsSync(root);
        if (wasEmptyFolder) fsStep("chmod", root, () => chmodSync(stage, statSync(root).mode & 0o7777));
        fsStep("rename", root, () => renameSync(stage, root));
        made.splice(
          made.findIndex((m) => m.path === stage),
          1,
          { kind: "tree", path: root, wasEmptyFolder },
        );
        stages.delete(root);
      }
    }
    if (signal !== undefined) throw interrupted(signal);
  } catch (e) {
    // A signal that came with the failure (git killed by Ctrl-C) gets its handler run first.
    await new Promise((done) => setImmediate(done));
    const cause = signal !== undefined ? interrupted(signal) : toFactoryError(e);
    throw new InitFailed(cause, undo(made));
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}
