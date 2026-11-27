import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { canonicalLoose } from "../lib/paths.ts";
import { ownerGitEnv } from "../run/clone.ts";

/*
 * The product repo a workspace was made for, recorded as `factory.repo` in the workspace's own
 * `.git/config` (ruling S11). `factory.md`, which names the repo the tools read, is the
 * coordinator's to edit; that file is not (its edit tools are denied the workspace's `.git/`). Every
 * tool that runs git in the repo calls `checkRecordedRepo` before it does, so a repo planted where
 * the coordinator or a worker can write, whose config and hooks would run programs, is never one a
 * tool runs git in. `factory-init` records the repo; migration 0001 records it for an older
 * workspace (`recordRepo`); an owner who moves the repo sets it with `git config` (the README).
 */

/** The key, in the workspace's `.git/config`. */
export const REPO_KEY = "factory.repo";

function configFile(workspace: string): string {
  return join(workspace, ".git", "config");
}

/** The workspace's `.git` is a folder of its own (never a link or a `gitdir:` file). */
function hasGitFolder(workspace: string): boolean {
  return lstatSync(join(workspace, ".git"), { throwIfNoEntry: false })?.isDirectory() === true;
}

/** `git config --file <workspace>/.git/config <args>`, from no repo's folder: it reads that one file. */
function gitConfig(workspace: string, args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync("git", ["config", "--file", configFile(workspace), ...args], {
    cwd: "/",
    env: ownerGitEnv(env),
    encoding: "utf8",
  });
}

/**
 * Records `repo`, as its real path in its on-disk case, as the workspace's product repo. Throws
 * `workspace-not-repo` (65) when the workspace's `.git` isn't a folder, and `git-failed` (70) when
 * git can't write it.
 */
export function recordRepo(workspace: string, repo: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!hasGitFolder(workspace)) {
    const why = `the workspace has no .git folder to record its repo in: ${workspace}`;
    throw new FactoryError("workspace-not-repo", why, 65);
  }
  const r = gitConfig(workspace, ["--replace-all", REPO_KEY, canonicalLoose(repo)], env);
  if (r.error || r.status !== 0) {
    throw new FactoryError("git-failed", `git config could not record the repo in ${configFile(workspace)}`, 70);
  }
}

/**
 * The product repo the workspace recorded, or undefined when it recorded none (no `.git` folder, no
 * config file, or no `factory.repo`). Throws `git-failed` (70) for a config file git can't read.
 */
export function recordedRepo(workspace: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!hasGitFolder(workspace)) return undefined;
  const r = gitConfig(workspace, ["--null", "--get", REPO_KEY], env);
  if (r.status === 1) return undefined;
  if (r.error || r.status !== 0) {
    throw new FactoryError("git-failed", `git config could not read ${configFile(workspace)}`, 70);
  }
  const value = r.stdout.endsWith("\0") ? r.stdout.slice(0, -1) : r.stdout;
  return value === "" ? undefined : value;
}

/**
 * Refuses, before any git runs in `repo`, a repo that isn't the one `workspace` recorded: their real
 * paths, in on-disk case, must be the same. Throws `repo-unrecorded` (65) when the workspace recorded
 * none, and `repo-mismatch` (65) when they differ.
 */
export function checkRecordedRepo(workspace: string, repo: string, env: NodeJS.ProcessEnv = process.env): void {
  const recorded = recordedRepo(workspace, env);
  if (recorded === undefined) {
    throw new FactoryError(
      "repo-unrecorded",
      "the workspace records no product repo (factory.repo in its .git/config): run factory-upgrade, which records it",
      65,
    );
  }
  if (canonicalLoose(recorded) !== canonicalLoose(repo)) {
    throw new FactoryError(
      "repo-mismatch",
      `factory.md's repo, ${repo}, isn't the repo this workspace was made for, ${recorded} ` +
        "(factory.repo in its .git/config): if the repo moved, the owner sets both (README, Configuration)",
      65,
    );
  }
}
