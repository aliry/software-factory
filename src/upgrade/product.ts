import { lstatSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { checkRecordedProject, checkRecordedRepo, recordedRepo } from "../config/repo-record.ts";
import { PROJECT_NAME, isReservedMainBranch, reservedMainBranchMessage } from "../config/resolve.ts";
import { repoCommonDir } from "../init/permissions.ts";
import type { CoordinatorPaths } from "../init/permissions.ts";
import { tooWide, widthOf } from "../init/plan.ts";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import { canonicalLoose, realpathLoose, repoPlacement } from "../lib/paths.ts";
import { gitFailed, pinnedGit } from "../lib/pinned-git.ts";
import { WORK_SLUG } from "../run/args.ts";
import { isStopped, readStatus } from "../work/status-file.ts";
import type { UpgradeContext } from "./migration.ts";

/*
 * The product repo and the project a migration works with, found one way for every migration
 * (R144): 0001's checks, made before any git runs in the repo. Outside `migrations/`, so
 * `loadMigrations` never takes it for a migration.
 */

export function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

export function setting(u: UpgradeContext, key: string): string {
  const value = u.c.values.get(key)?.value ?? "";
  if (value === "") throw refuse("bad-config", `${key} is not set in factory.md`);
  return value;
}

/**
 * The product repo 0001 works with, and whether the workspace records it yet. A recorded repo
 * must be the one `factory.md` names (`checkRecordedRepo`). One not recorded yet is `factory.md`'s,
 * in its real path's on-disk case, which the dry run names before it is recorded (ruling S11), and
 * the real run prints once it is. Before any git runs in it, and before it is recorded, it must be
 * an absolute path (`bad-config`), in none of the folders the factory keeps for itself
 * (`repo-placement`: the coordinator or a worker could have planted it there), not too wide for
 * workers to be given (`repo-too-wide`, as setup checks it: ruling S16), and a git work tree, judged
 * from its `.git` alone, with no program run in it (`repo-not-git`).
 */
export function productRepo(u: UpgradeContext): { repo: string; recorded: boolean } {
  const named = setting(u, "repo");
  if (recordedRepo(u.workspace, u.env) !== undefined) {
    return { repo: checkRecordedRepo(u.workspace, named, u.env), recorded: true };
  }
  if (!isAbsolute(named)) throw refuse("bad-config", `factory.md's repo, ${named}, isn't an absolute path`);
  const repo = canonicalLoose(named);
  const placed = repoPlacement(repo, { ...u.l, workspace: u.workspace });
  if (placed !== undefined) {
    const why = `factory.md's repo, ${repo}, is in ${placed}: it can't be this factory's product repo`;
    throw refuse("repo-placement", why);
  }
  const wide = widthOf(repo, u.l, u.c, u.workspace);
  if (wide !== undefined) throw tooWide(repo, wide);
  if (!isWorkTree(repo)) {
    const why = `factory.md's repo, ${repo}, isn't a git work tree: it can't be recorded as this factory's repo`;
    throw refuse("repo-not-git", why);
  }
  return { repo, recorded: false };
}

/**
 * The project's name 0001 builds the integration worktree's path and rules from, and whether the
 * workspace records it yet. `factory.md`, which the coordinator edits, must name a project's name
 * (`bad-config`), and the one the workspace recorded when it recorded one (`project-mismatch`,
 * ruling S19): a re-run of 0001 never writes rules for a folder `factory.md` names by then. A workspace
 * that records its repo but not its project is refused (`project-unrecorded`): `factory.md`'s name is
 * trusted only when neither is recorded yet.
 */
export function projectName(u: UpgradeContext): { project: string; recorded: boolean } {
  const project = setting(u, "project");
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `factory.md's project, ${project}, isn't a project name`);
  const recorded = checkRecordedProject(u.workspace, project, u.env) !== undefined;
  // `factory.md`'s name is taken as the project's only on a true first run, when the workspace records
  // neither key. A recorded repo with no recorded project means `factory.md` could have been edited
  // since the workspace was made, and nothing the coordinator can't edit says what it was.
  if (!recorded && recordedRepo(u.workspace, u.env) !== undefined) {
    throw refuse(
      "project-unrecorded",
      `the workspace records its repo but not its project (factory.project in its .git/config), and ` +
        `factory.md, which the coordinator edits, says ${project}: if that is this project, the owner records it ` +
        `with git -C ${u.workspace} config factory.project ${project}, then runs factory-upgrade again`,
    );
  }
  return { project, recorded };
}

/**
 * True when `repo` holds a `.git` folder, or a `.git` file whose `gitdir:` line names an existing
 * folder (a linked worktree's or a submodule's). It reads the files only: no git runs in `repo`.
 */
function isWorkTree(repo: string): boolean {
  const dotGit = join(repo, ".git");
  const st = lstatSync(dotGit, { throwIfNoEntry: false });
  if (st?.isDirectory()) return true;
  if (st?.isFile() !== true || st.size > 4096) return false;
  const gitdir = /^gitdir: (.+?)\r?\n?$/.exec(readFileSync(dotGit, "utf8"))?.[1];
  return gitdir !== undefined && statSync(resolve(repo, gitdir), { throwIfNoEntry: false })?.isDirectory() === true;
}

/**
 * The coordinator's paths for `repo` and `project`, as `factory-init` builds them: the integration
 * worktree is `<worktreesRoot>/<project>/integration`, `common` the repo's common git folder
 * (`repoCommonDir`, which runs git only when `.git` is a file), `hooks` its `hooks` folder, and
 * `config` the real path of the owner's config folder, whose protected folders `coordinatorDeny` names.
 */
export function coordinatorPaths(
  u: UpgradeContext,
  repo: string,
  project: string,
): CoordinatorPaths & { config: string } {
  const integration = join(u.l.worktreesRoot, project, "integration");
  const common = repoCommonDir(repo, u.env);
  const config = realpathLoose(u.l.configRoot);
  return { workspace: u.workspace, repo, integration, common, hooks: join(common, "hooks"), config };
}

/** A work branch, the count of its commits the main branch lacks, and whether its `STATUS.md` has a `stopped:` line. */
export interface WorkBranch {
  ref: string;
  ahead: number;
  stopped: boolean;
}

const WORK = "refs/heads/work/";

/**
 * The workspace's `main-branch`, read raw (the upgrade never validates the settings): `bad-config`
 * (65) when it is empty, or names a factory branch (`isReservedMainBranch`), under which a work
 * branch would read as landed. `who` names the migration in the refusal.
 */
export function mainBranchOf(u: UpgradeContext, who: string): string {
  const main = u.c.values.get("main-branch")?.value ?? "";
  if (main === "") throw refuse("bad-config", `main-branch is not set: ${who} can't tell which work has landed`);
  if (isReservedMainBranch(main)) throw refuse("bad-config", reservedMainBranchMessage(main));
  return main;
}

/**
 * Every `work/*` branch of the product repo, with the count of its commits the main branch lacks
 * (0002's call 24, shared with 0003). The repo is `productRepo`'s, so git never runs in one 0001
 * refuses (R144); its git is `pinnedGit`'s, with the caller's GIT_* variables dropped. A branch with
 * commits to land counts as stopped only when its name is `work/<slug>` with a slug `WORK_SLUG`
 * takes and its `proposals/<slug>/STATUS.md`, a regular file (`readStatus`), has a `stopped:` line
 * (`isStopped`). Fails closed: a `main-branch` `mainBranchOf` refuses is `bad-config` (65), a git
 * command that fails is `git-failed` (70), a `STATUS.md` it can't read is `work-in-flight` (65).
 */
export function workBranches(u: UpgradeContext, who: string): WorkBranch[] {
  const { repo } = productRepo(u);
  const main = mainBranchOf(u, who);
  const git = pinnedGit(repo, u.env);
  const listed = git.read(repo, ["for-each-ref", "--format=%(refname)", WORK]);
  if (listed.status !== 0) throw gitFailed("git can't list the work branches", listed);
  const out: WorkBranch[] = [];
  for (const ref of listed.stdout.split("\n").filter((line) => line !== "")) {
    const counted = git.read(repo, ["rev-list", "--count", "--end-of-options", ref, `^refs/heads/${main}`]);
    const said = counted.stdout.trim();
    if (counted.status !== 0 || !/^\d+$/.test(said)) {
      throw gitFailed(`git can't count the commits of ${ref} that ${escapeControls(main)} lacks`, counted);
    }
    const ahead = Number(said);
    const slug = ref.slice(WORK.length);
    const status = ahead > 0 && WORK_SLUG.test(slug) ? readStatus(u.workspace, slug, "work-in-flight") : undefined;
    out.push({ ref, ahead, stopped: status !== undefined && isStopped(status) });
  }
  return out;
}

/**
 * The advice to land a work under `version`, the release the workspace was last upgraded by (the
 * one before the migration's); undefined, or no release's number, names it by what it is.
 */
export function landUnder(version: string | undefined): string {
  const named = version !== undefined && /^\d+\.\d+\.\d+$/.test(version);
  return named
    ? `land it under ${version} (install ${version} again; no upgrade commit was made)`
    : "land it under the release this workspace was last upgraded by (install it again; no upgrade commit was made)";
}

/**
 * What a migration says of `w`, a work in flight against `main` (escaped): land it under `version`
 * (`landUnder`), or stop it. A branch whose name `WORK_SLUG` refuses has no `STATUS.md` to stop it.
 */
export function inFlightLine(w: WorkBranch, main: string, version: string | undefined): string {
  const name = escapeControls(w.ref.slice("refs/heads/".length));
  const slug = w.ref.slice(WORK.length);
  const land = landUnder(version);
  if (!WORK_SLUG.test(slug)) {
    const why = "and its name holds no work's slug, so no `STATUS.md` can mark it stopped";
    return `\`${name}\` has commits \`${main}\` lacks, ${why}: ${land}, then upgrade`;
  }
  const why = `no \`stopped:\` line in \`proposals/${slug}/STATUS.md\``;
  return `\`${name}\` has commits \`${main}\` lacks and ${why}: ${land}, or mark it stopped, then upgrade`;
}
