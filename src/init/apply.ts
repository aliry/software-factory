import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { ownerGitEnv } from "../run/clone.ts";
import type { Action } from "./plan.ts";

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
  kind: "dir" | "file" | "tree";
  path: string;
  /** A tree renamed over an empty folder: the folder is made again once the tree is gone. */
  wasEmptyFolder?: boolean;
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

/** Removes what `made` lists, newest first; returns what it couldn't, as `<path> (<code>)`. */
function undo(made: Made[]): string[] {
  const left: string[] = [];
  for (const m of [...made].reverse()) {
    try {
      if (m.kind === "tree") {
        rmSync(m.path, { recursive: true, force: true });
        if (m.wasEmptyFolder) mkdirSync(m.path);
      } else if (m.kind === "file") unlinkSync(m.path);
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
 *   it and renamed into place only once its commit is made, so it never exists half made.
 * - That commit adds exactly the files written there, with `git add -f`, so the owner's global
 *   excludes can't drop one.
 * - A write never replaces a file (`wx`).
 * - On any failure, everything this run made is removed (a folder made above those, such as
 *   `~/factories`, only when empty), and `InitFailed` names the failing step's final path and
 *   what couldn't be removed. Git's own stderr (a hook's words, say) goes to stderr as it is.
 */
export function applyInit(actions: Action[], env: NodeJS.ProcessEnv = process.env): void {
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
  const stageOf = (root: string): string => {
    const known = stages.get(root);
    if (known !== undefined) return known;
    mkdirs(dirname(root));
    const stage = fsStep("mkdir", root, () => mkdtempSync(join(dirname(root), `.${basename(root)}.init-`)));
    made.push({ kind: "tree", path: stage });
    stages.set(root, stage);
    written.set(root, []);
    return stage;
  };
  const git = (root: string, step: string, args: string[]): void => {
    const r = spawnSync("git", args, { env: gitEnv, stdio: ["ignore", "ignore", "inherit"] });
    if (r.error || r.status !== 0) {
      const how = r.error ? errnoCode(r.error) : `exit ${r.status ?? r.signal ?? "?"}`;
      throw new FactoryError("git-failed", `git ${step} failed for ${root} (${how})`);
    }
  };

  try {
    for (const a of actions) {
      const root = rootOf(a.path);
      if (a.kind === "mkdir") {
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
      } else if (a.kind === "git-init") {
        git(a.path, "init", ["init", "-q", "-b", a.detail ?? "main", "--", stageOf(a.path)]);
      } else {
        if (root === undefined || a.detail === undefined) {
          throw new FactoryError("internal-error", `no git-init or no message for the commit in ${a.path}`);
        }
        const stage = stageOf(root);
        git(root, "add", ["-C", stage, "add", "-f", "--", ...(written.get(root) ?? [])]);
        git(root, "commit", ["-C", stage, "commit", "-q", "-m", a.detail]);
        const wasEmptyFolder = existsSync(root);
        fsStep("rename", root, () => renameSync(stage, root));
        made.splice(
          made.findIndex((m) => m.path === stage),
          1,
          { kind: "tree", path: root, wasEmptyFolder },
        );
        stages.delete(root);
      }
    }
  } catch (e) {
    throw new InitFailed(toFactoryError(e), undo(made));
  }
}
