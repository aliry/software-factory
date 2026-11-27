import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Effective } from "./resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { canonicalLoose } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { ownerGitEnv } from "../run/clone.ts";

/*
 * Which workspace, and which product repo, the tools trust: what the coordinator and the workers
 * can't change.
 *
 * - The workspace must be one `factory-init` made: a line of `~/.config/software-factory/workspaces`
 *   (`checkRegistered`, ruling S13), as the briefing requires. The tools take a workspace from
 *   `--workspace` or the current folder, and a folder a worker can write could otherwise hold a
 *   whole workspace of its own: a `factory.md`, run records, a `.git/config`.
 * - The product repo is the one the workspace recorded as `factory.repo` in its own `.git/config`
 *   (ruling S11). `factory.md`, which names the repo the tools read, is the coordinator's to edit;
 *   that file is not (its edit tools are denied the workspace's `.git/`). Every tool that runs git in
 *   the repo checks the two agree before it does (`useRecordedRepo`), then uses the recorded path,
 *   never `factory.md`'s string, which a link swapped after the check could send elsewhere (ruling
 *   S12). So a repo planted where the coordinator or a worker can write, whose config and hooks would
 *   run programs, is never one a tool runs git in. `factory-init` records the repo; migration 0001
 *   records it for an older workspace (`recordRepo`); an owner who moves the repo sets it with
 *   `git config` (the README).
 */

/**
 * Refuses (`workspace-unregistered`, 65) a workspace that isn't a line of the list of workspaces
 * `factory-init` made, `l.workspacesFile`. `workspace` is the path the caller already resolved
 * (`loadConfig`'s `c.workspace`, or `realpathSync.native`'s, as `factory-init` wrote the line), and is
 * compared as given, never resolved again: a name swapped between the caller's resolution and this
 * check (a fake folder that becomes a link to a listed workspace) is then refused, and the caller
 * uses only that string from here on (ruling S15). As the briefing does, a list that isn't a regular
 * file of this user's, or that its group or others can write, counts for nothing.
 */
export function checkRegistered(workspace: string, l: Pick<Layout, "workspacesFile">): void {
  let lines: string[] = [];
  try {
    const st = statSync(l.workspacesFile);
    if (st.isFile() && st.uid === process.geteuid?.() && (st.mode & 0o022) === 0) {
      lines = readFileSync(l.workspacesFile, "utf8").split("\n");
    }
  } catch {
    // No list, or one that can't be read: no workspace is registered.
  }
  if (!lines.includes(workspace)) {
    throw new FactoryError(
      "workspace-unregistered",
      `${workspace} isn't a workspace factory-init made (it isn't listed in ${l.workspacesFile}): the factory's ` +
        "tools run only in its own workspaces; if this is one, the owner adds its path, as pwd -P prints it, there",
      65,
    );
  }
}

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
 * paths, in on-disk case, must be the same. Returns the recorded one's, which is all a caller may
 * use from then on. Throws `repo-unrecorded` (65) when the workspace recorded none, and
 * `repo-mismatch` (65) when they differ.
 */
export function checkRecordedRepo(workspace: string, repo: string, env: NodeJS.ProcessEnv = process.env): string {
  const recorded = recordedRepo(workspace, env);
  if (recorded === undefined) {
    throw new FactoryError(
      "repo-unrecorded",
      "the workspace records no product repo (factory.repo in its .git/config): factory-upgrade records it, " +
        "once this plugin's migration does, or the owner sets it with the README's git config line (Configuration)",
      65,
    );
  }
  const checked = canonicalLoose(recorded);
  if (checked !== canonicalLoose(repo)) {
    throw new FactoryError(
      "repo-mismatch",
      `factory.md's repo, ${repo}, isn't the repo this workspace was made for, ${recorded} ` +
        "(factory.repo in its .git/config): if the repo moved, the owner sets both (README, Configuration)",
      65,
    );
  }
  return checked;
}

/**
 * `checkRecordedRepo` for `c`'s workspace and `repo`, `c`'s setting: the recorded repo's real path,
 * and `c` with that path as its `repo`, so every git call after the check, the guard patterns'
 * included, runs in it, never in what `factory.md`'s string names by then (ruling S12).
 */
export function useRecordedRepo(c: Effective, repo: string, env: NodeJS.ProcessEnv): { c: Effective; repo: string } {
  const checked = checkRecordedRepo(c.workspace, repo, env);
  const values = new Map(c.values);
  values.set("repo", { value: checked, source: values.get("repo")?.source ?? "recorded" });
  return { c: { ...c, values }, repo: checked };
}
