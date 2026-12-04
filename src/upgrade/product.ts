import { lstatSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { checkRecordedProject, checkRecordedRepo, recordedRepo } from "../config/repo-record.ts";
import { PROJECT_NAME } from "../config/resolve.ts";
import { repoCommonDir } from "../init/permissions.ts";
import type { CoordinatorPaths } from "../init/permissions.ts";
import { tooWide, widthOf } from "../init/plan.ts";
import { FactoryError } from "../lib/errors.ts";
import { canonicalLoose, realpathLoose, repoPlacement } from "../lib/paths.ts";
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
