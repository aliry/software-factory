import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistered, useRecordedRepo } from "../config/repo-record.ts";
import { isReservedMainBranch, loadConfig, PROJECT_NAME, reservedMainBranchMessage } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { gitFailed, pinnedGit } from "../lib/pinned-git.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";
import { WORK_SLUG } from "../run/args.ts";
import { checkUpgradeState } from "../upgrade/state.ts";
import { readRecords } from "../work/records.ts";
import { isStopped, readStatus } from "../work/status-file.ts";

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

/** `path` realpathed, in its on-disk case, or undefined when it can't be. */
function real(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/** A version's promotion mark in `STATUS.md`, as `design-v2: promoted abc1234`. */
const PROMOTED_LINE = /^[^\s:]+: promoted(?:\s|$)/m;

/**
 * What used `slug` before, for the message, or `undefined` when nothing did (spec 6.4, call 27):
 * only what a work that got its branch leaves, a run record in `runsDir` whose `work` is `slug` and
 * that names a `milestone`, a `task` or a `merged`, or a `promoted` or `stopped:` line in
 * `proposals/<slug>/STATUS.md`. The intake's `STATUS.md`, the design runs and the toolchain probe
 * (`--work <slug>`, no milestone) come before the branch, and are not a use. Every record is read
 * (`readRecords`), so one of any work it can't read is `bad-run-record` (65): it might be the
 * earlier work's. A `STATUS.md` that is a link, a folder or can't be read is `slug-used` (65).
 */
export function slugUsed(workspace: string, runsDir: string, slug: string): string | undefined {
  for (const r of readRecords(runsDir)) {
    if (r.work !== slug) continue;
    if (r.milestone !== undefined) return `run ${r.id} of the work names milestone ${r.milestone}`;
    if (r.task !== undefined) return `run ${r.id} of the work names task ${r.task}`;
    if (r.merged !== undefined) return `run ${r.id} of the work was merged`;
  }
  const status = readStatus(workspace, slug, "slug-used");
  if (status === undefined) return undefined;
  if (PROMOTED_LINE.test(status)) return `proposals/${slug}/STATUS.md has a promoted line`;
  if (isStopped(status)) return `proposals/${slug}/STATUS.md has a stopped line`;
  return undefined;
}

/**
 * Refuses (`no-integration`, 65) an `integration` that isn't a linked worktree of `repo`, at that
 * very path: a folder whose real path is `expected` (no link on the way), with a `.git` file, whose
 * top folder is itself, whose common git folder is the repo's, and whose own git folder is one of
 * that folder's `worktrees/`, whose `gitdir` names this folder's `.git` back. So git runs in it only
 * once `.git` is there, and never then in a repo of its own, another repo's worktree, a folder of
 * another worktree, another linked worktree's git folder, or the main checkout's own (a `.git` file
 * naming either would move that checkout's HEAD). Returns that git folder, which every later git
 * call names itself (`--git-dir`), so the `.git` file, which the coordinator can write, is read
 * only here.
 */
export function checkIntegration(integration: string, expected: string, repo: string, g: PinnedGit): string {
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
  const read = ["rev-parse", "--path-format=absolute"];
  const common = g.read(repo, [...read, "--git-common-dir"]);
  if (common.status !== 0) throw gitFailed(`git can't name ${repo}'s common git folder`, common);
  const repoCommon = real(common.stdout.trim());
  const here = g.read(integration, [...read, "--show-toplevel", "--git-common-dir", "--git-dir"]);
  const [top = "", itsCommon = "", itsGitDir = ""] = here.stdout.split("\n").map((s) => real(s.trim()) ?? "");
  if (here.status !== 0 || top !== expected) throw not("isn't a git worktree of its own");
  if (repoCommon === undefined || itsCommon !== repoCommon) throw not("isn't a worktree of the recorded repo");
  if (dirname(itsGitDir) !== join(repoCommon, "worktrees")) throw not("isn't a linked worktree of the recorded repo");
  // Which of the repo's linked worktrees: git's back-pointer, `<its git folder>/gitdir`, in the repo's
  // own `.git`, which neither the coordinator nor a worker can write, must name this folder's `.git`.
  // A `.git` file here naming another worktree's admin folder would move that worktree's HEAD. The
  // back-pointer is resolved by its text alone, against that git folder when it is relative (a
  // `--relative-paths` worktree), never through a link: a link at another worktree's `.git`, or at
  // its folder, to this one's would otherwise pass.
  let back = "";
  try {
    back = readFileSync(join(itsGitDir, "gitdir"), "utf8").trim();
  } catch {
    // No back-pointer: not a worktree git made.
  }
  if (back === "" || resolve(itsGitDir, back) !== join(expected, ".git")) {
    throw not("isn't the recorded repo's worktree there (its git folder names another)");
  }
  return itsGitDir;
}

/**
 * Makes `work/<slug>` from the main branch and switches the integration worktree to it, with
 * exactly `git -C <integration> -c core.hooksPath=<hooks> -c core.fsmonitor=false -c
 * core.useReplaceRefs=false --git-dir=<its git folder> --work-tree=<integration> switch
 * --no-track -c work/<slug> --end-of-options
 * refs/heads/<main-branch>`, where `<hooks>` is the product repo's own hooks folder (`repoHooks`),
 * the git folder is the one `checkIntegration` checked, so a `.git` file rewritten since moves
 * nothing else, and `--no-track` keeps it to the branch: no branch config is written, whatever
 * `branch.autoSetupMerge` says. Returns the line to print. Before any git runs,
 * the workspace must be one `factory-init` made, as `loadConfig` resolved it (`checkRegistered`,
 * rulings S13, S15), and at this plugin's migrations (`checkUpgradeState`, R57), and the repo the
 * one it recorded, whose recorded path is the one git is run in (`useRecordedRepo`, S11, S12). The
 * integration worktree is `<worktreesRoot>/<project>/integration`.
 *
 * Refuses (65) `workspace-unregistered`, `upgrade-pending`, `workspace-newer`, `repo-unrecorded`
 * and `repo-mismatch` as those do; `slug-used` and `bad-run-record` (`slugUsed`), before any git runs; `bad-config` for a project that isn't a project's name, a
 * `main-branch` that names a factory branch (`isReservedMainBranch`, before any git runs) or one
 * that isn't a branch of the repo; `no-integration` (`checkIntegration`);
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
  // Before any git runs: a slug an earlier work used would bring its records into this one.
  const used = slugUsed(loaded.workspace, join(loaded.workspace, "runs"), args.slug);
  if (used !== undefined) {
    throw refuse("slug-used", `${args.slug} was used by an earlier work (${used}): name the work again`);
  }
  const project = setting(loaded, "project");
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `not a project name: ${project}`);
  const mainBranch = setting(loaded, "main-branch");
  // The coordinator can edit main-branch: a work branch started at a run's head would hold its commits unmerged.
  if (isReservedMainBranch(mainBranch)) throw refuse("bad-config", reservedMainBranchMessage(mainBranch));
  // From here on, the recorded repo's path, never factory.md's string (rulings S11, S12).
  const { repo } = useRecordedRepo(loaded, setting(loaded, "repo"), env);
  const g = pinnedGit(repo, env);
  const mainRef = `refs/heads/${mainBranch}`;
  const hasRef = (ref: string, what: string): boolean => {
    const r = g.read(repo, ["show-ref", "--verify", "--quiet", ref]);
    if (r.status === 0 || r.status === 1) return r.status === 0;
    throw gitFailed(`git can't read ${what}`, r);
  };
  if (!hasRef(mainRef, "the main branch")) {
    throw refuse("bad-config", `main-branch ${mainBranch} is not a branch of the repo`);
  }

  const integration = join(l.worktreesRoot, project, "integration");
  // Its real path, as git prints a top folder: the folder itself, through no link below the root.
  const expected = join(real(l.worktreesRoot) ?? l.worktreesRoot, project, "integration");
  const gitDir = checkIntegration(integration, expected, repo, g);
  // From here on, the git folder and the work tree just checked, never what the `.git` file says by then.
  const checked = [`--git-dir=${gitDir}`, `--work-tree=${expected}`];
  const status = g.read(integration, [...checked, "status", "--porcelain", "-z", "--untracked-files=normal"]);
  if (status.status !== 0) throw gitFailed("git status failed in the integration worktree", status);
  if (status.stdout !== "") {
    throw refuse("integration-dirty", `${integration} has changes: commit or remove them, then run this again`);
  }
  const branch = `work/${args.slug}`;
  if (hasRef(`refs/heads/${branch}`, "the repo's branches")) {
    throw refuse("branch-exists", `${branch} already exists in the repo`);
  }

  const made = g.run(integration, [...checked, "switch", "--no-track", "-c", branch, "--end-of-options", mainRef]);
  if (made.status !== 0) throw gitFailed(`git switch could not create ${branch}`, made);
  const head = g.read(repo, ["rev-parse", "--verify", `refs/heads/${branch}`]);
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
