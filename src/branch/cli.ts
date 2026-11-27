import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistered, useRecordedRepo } from "../config/repo-record.ts";
import { loadConfig, PROJECT_NAME } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { repoHooks } from "../init/permissions.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { run } from "../lib/proc.ts";
import type { RunResult } from "../lib/proc.ts";
import { WORK_SLUG } from "../run/args.ts";
import { ownerGitEnv } from "../run/clone.ts";
import { checkUpgradeState } from "../upgrade/state.ts";

/*
 * `factory-branch <slug>`: makes the work branch `work/<slug>` from the main branch, in the
 * integration worktree, as the one git command it builds itself. An allow rule on a git prefix
 * can't hold that command to its one safe form, since git takes options anywhere, abbreviated and
 * negated (`--no-create`, `-C`, a free start point: rulings S1, S6); a rule on this tool can, since
 * it takes only a slug, checked against `WORK_SLUG`, and nothing else reaches git.
 */

export const USAGE = "usage: factory-branch <slug> [--workspace <dir>]";

export interface BranchArgs {
  /** The piece of work's slug (`WORK_SLUG`): the branch is `work/<slug>`. */
  slug: string;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/**
 * One slug, which `WORK_SLUG` takes, and `--workspace`, made absolute against `cwd`; any other
 * argument, an option git knows included, throws `usage` (exit 64), before anything else runs.
 */
export function parseBranchArgs(argv: string[], cwd: string = process.cwd()): BranchArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const [slug, ...more] = parsed.positionals;
  if (slug === undefined) throw usage("no slug");
  if (more.length > 0) throw usage(`unexpected argument: ${more[0] ?? ""}`);
  if (!WORK_SLUG.test(slug)) throw usage(`not a piece of work's slug: ${slug}`);
  const { workspace } = parsed.values;
  if (workspace === "") throw usage("--workspace is empty");
  return { slug, workspace: resolve(cwd, workspace ?? ".") };
}

function setting(c: Effective, key: string): string {
  const value = c.values.get(key)?.value;
  if (value === undefined || value === "") throw refuse("bad-config", `${key} is not set`);
  return value;
}

/** git in `dir`, its `-C`, with the product repo's hooks folder pinned and no fsmonitor, whatever a config says. */
function git(dir: string, hooks: string, args: string[], env: NodeJS.ProcessEnv): RunResult {
  const pins = ["-c", `core.hooksPath=${hooks}`, "-c", "core.fsmonitor=false"];
  return run("git", ["-C", dir, ...pins, ...args], { env });
}

function gitFailed(what: string, r: RunResult): FactoryError {
  const last = r.stderr.trim().split("\n").at(-1) ?? "";
  return new FactoryError("git-failed", `${what}${last === "" ? "" : `: ${last}`}`, 70);
}

/** `path` realpathed, in its on-disk case, or undefined when it can't be. */
function real(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/**
 * Refuses (`no-integration`, 65) an `integration` that isn't a linked worktree of `repo`, at that
 * very path: a folder whose real path is `expected` (no link on the way), with a `.git` file, whose
 * top folder is itself, whose common git folder is the repo's, and whose own git folder is one of
 * that folder's `worktrees/`, whose `gitdir` names this folder's `.git` back. So git runs in it only
 * once `.git` is there, and never then in a repo of its own, another repo's worktree, a folder of
 * another worktree, another linked worktree's git folder, or the main checkout's own (a `.git` file
 * naming either would move that checkout's HEAD).
 */
function checkIntegration(integration: string, expected: string, repo: string, hooks: string, env: NodeJS.ProcessEnv) {
  const not = (why: string): FactoryError =>
    refuse(
      "no-integration",
      `${integration} ${why}: the integration worktree is made with git worktree add at the work's first promotion`,
    );
  if (lstatSync(integration, { throwIfNoEntry: false })?.isDirectory() !== true || real(integration) !== expected) {
    throw not("isn't a folder there, reached through no link");
  }
  if (lstatSync(join(integration, ".git"), { throwIfNoEntry: false })?.isFile() !== true) {
    throw not("isn't a linked worktree (it has no .git file)");
  }
  const read = ["--no-optional-locks", "rev-parse", "--path-format=absolute"];
  const common = git(repo, hooks, [...read, "--git-common-dir"], env);
  if (common.status !== 0) throw gitFailed(`git can't name ${repo}'s common git folder`, common);
  const repoCommon = real(common.stdout.trim());
  const here = git(integration, hooks, [...read, "--show-toplevel", "--git-common-dir", "--git-dir"], env);
  const [top = "", itsCommon = "", itsGitDir = ""] = here.stdout.split("\n").map((s) => real(s.trim()) ?? "");
  if (here.status !== 0 || top !== expected) throw not("isn't a git worktree of its own");
  if (repoCommon === undefined || itsCommon !== repoCommon) throw not("isn't a worktree of the recorded repo");
  if (dirname(itsGitDir) !== join(repoCommon, "worktrees")) throw not("isn't a linked worktree of the recorded repo");
  // Which of the repo's linked worktrees: git's back-pointer, `<its git folder>/gitdir`, in the repo's
  // own `.git`, which neither the coordinator nor a worker can write, must name this folder's `.git`.
  // A `.git` file here naming another worktree's admin folder would move that worktree's HEAD.
  let back = "";
  try {
    back = readFileSync(join(itsGitDir, "gitdir"), "utf8").trim();
  } catch {
    // No back-pointer: not a worktree git made.
  }
  if (back === "" || real(back) !== join(expected, ".git")) {
    throw not("isn't the recorded repo's worktree there (its git folder names another)");
  }
}

/**
 * Makes `work/<slug>` from the main branch and switches the integration worktree to it, with
 * exactly `git -C <integration> -c core.hooksPath=<hooks> -c core.fsmonitor=false switch --no-track
 * -c work/<slug> --end-of-options refs/heads/<main-branch>`, where `<hooks>` is the product repo's
 * own hooks folder (`repoHooks`), and `--no-track` keeps it to the branch: no branch config is
 * written, whatever `branch.autoSetupMerge` says. Returns the line to print. Before any git runs,
 * the workspace must be one `factory-init` made, as `loadConfig` resolved it (`checkRegistered`,
 * rulings S13, S15), and at this plugin's migrations (`checkUpgradeState`, R57), and the repo the
 * one it recorded, whose recorded path is the one git is run in (`useRecordedRepo`, S11, S12). The
 * integration worktree is `<worktreesRoot>/<project>/integration`.
 *
 * Refuses (65) `workspace-unregistered`, `upgrade-pending`, `workspace-newer`, `repo-unrecorded`
 * and `repo-mismatch` as those do; `bad-config` for a project that isn't a project's name or a
 * `main-branch` that isn't a branch of the repo; `no-integration` (`checkIntegration`);
 * `integration-dirty` when the integration worktree has changes, untracked files included whatever
 * `status.showUntrackedFiles` says; and `branch-exists` when `work/<slug>` does. A git failure is
 * `git-failed` (70).
 */
export function createWorkBranch(args: BranchArgs, env: NodeJS.ProcessEnv = process.env): string {
  const l = layout(env);
  const loaded = loadConfig(args.workspace, l);
  checkRegistered(loaded.workspace, l);
  // Before any git runs: never from a workspace that needs an upgrade or is newer than this plugin (R57).
  checkUpgradeState(loaded.workspace, l.pluginRoot);
  const project = setting(loaded, "project");
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `not a project name: ${project}`);
  const mainBranch = setting(loaded, "main-branch");
  // From here on, the recorded repo's path, never factory.md's string (rulings S11, S12).
  const { repo } = useRecordedRepo(loaded, setting(loaded, "repo"), env);
  const gitEnv = ownerGitEnv(env);
  const hooks = repoHooks(repo, env);
  const mainRef = `refs/heads/${mainBranch}`;
  const hasRef = (ref: string, what: string): boolean => {
    const r = git(repo, hooks, ["--no-optional-locks", "show-ref", "--verify", "--quiet", ref], gitEnv);
    if (r.status === 0 || r.status === 1) return r.status === 0;
    throw gitFailed(`git can't read ${what}`, r);
  };
  if (!hasRef(mainRef, "the main branch")) {
    throw refuse("bad-config", `main-branch ${mainBranch} is not a branch of the repo`);
  }

  const integration = join(l.worktreesRoot, project, "integration");
  // Its real path, as git prints a top folder: the folder itself, through no link below the root.
  const expected = join(real(l.worktreesRoot) ?? l.worktreesRoot, project, "integration");
  checkIntegration(integration, expected, repo, hooks, gitEnv);
  const dirty = ["--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=normal"];
  const status = git(integration, hooks, dirty, gitEnv);
  if (status.status !== 0) throw gitFailed("git status failed in the integration worktree", status);
  if (status.stdout !== "") {
    throw refuse("integration-dirty", `${integration} has changes: commit or remove them, then run this again`);
  }
  const branch = `work/${args.slug}`;
  if (hasRef(`refs/heads/${branch}`, "the repo's branches")) {
    throw refuse("branch-exists", `${branch} already exists in the repo`);
  }

  const made = git(integration, hooks, ["switch", "--no-track", "-c", branch, "--end-of-options", mainRef], gitEnv);
  if (made.status !== 0) throw gitFailed(`git switch could not create ${branch}`, made);
  const head = git(repo, hooks, ["--no-optional-locks", "rev-parse", "--verify", `refs/heads/${branch}`], gitEnv);
  if (head.status !== 0) throw gitFailed(`git can't read ${branch}`, head);
  return `${branch}: created from ${mainBranch} at ${head.stdout.trim().slice(0, 7)}`;
}

/** Exits 0 once the branch is made; 64 on a usage error, 65 on a refusal, 70 on a git failure. */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): number {
  let args: BranchArgs;
  try {
    args = parseBranchArgs(argv, cwd);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-branch: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    process.stdout.write(`${createWorkBranch(args, env)}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-branch: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
