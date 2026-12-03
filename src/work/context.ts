import { join } from "node:path";
import { checkRegistered, useRecordedRepo } from "../config/repo-record.ts";
import { isRepoRelative, isReservedMainBranch, loadConfig, reservedMainBranchMessage, sharedFiles } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import { layout } from "../lib/paths.ts";
import { pinnedGit } from "../lib/pinned-git.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";
import { checkUpgradeState } from "../upgrade/state.ts";

/*
 * The one entry of the records tools (`factory-merge`, `factory-run --tasks`, `factory-plan graph
 * --work` and `task --work`; R112, R129): the workspace's checks and its settings, all before any
 * git runs. `factory-run --leftovers` keeps its own 0.3.0 checks (`src/run/control.ts`), so it still
 * works before an upgrade (R57).
 */

export interface WorkContext {
  /** The workspace, as `loadConfig` resolved it and `checkRegistered` found it listed. */
  workspace: string;
  /** The recorded product repo's real path (`useRecordedRepo`): every git call runs here. */
  repo: string;
  /** The settings, with `repo` set to the recorded path. */
  c: Effective;
  /** git in `repo` with its pins (`pinnedGit`). */
  g: PinnedGit;
  /** `<workspace>/runs`. */
  runsDir: string;
  /** `main-branch`. */
  mainBranch: string;
  /** `promote.plan-dir`, repo-relative, with no empty or `.` part and no trailing `/`. */
  planDir: string;
  /** `parallel.shared-files` (`sharedFiles`). */
  sharedFiles: string[];
}

function badConfig(message: string): FactoryError {
  return new FactoryError("bad-config", message, 65);
}

function setting(c: Effective, key: string): string {
  const value = c.values.get(key)?.value;
  if (value === undefined || value === "") throw badConfig(`${key} is not set`);
  return value;
}

/** A branch name `main-branch` may hold, as the settings' own check takes it. */
const MAIN_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/** `promote.plan-dir`, `isRepoRelative`-checked, in the form a revision's path takes (`docs/plans`, or `""` for the top). */
function planDirOf(c: Effective): string {
  const dir = setting(c, "promote.plan-dir");
  if (!isRepoRelative(dir) || /[\u0000-\u001f\u007f]/.test(dir)) {
    throw badConfig(`promote.plan-dir is not a folder relative to the repo: ${escapeControls(dir)}`);
  }
  return dir
    .split("/")
    .filter((part) => part !== "" && part !== ".")
    .join("/");
}

/**
 * The workspace's checks, in this order and before any git: one `factory-init` made, as
 * `loadConfig` resolved it (`checkRegistered`, `workspace-unregistered`), at this plugin's migrations
 * (`checkUpgradeState`: `upgrade-pending`, `workspace-newer`), the settings (`bad-config`: no
 * `repo`, a `main-branch` that isn't a branch name or names a factory branch (`isReservedMainBranch`),
 * a `promote.plan-dir` that isn't repo-relative),
 * then the recorded repo (`useRecordedRepo`: `repo-unrecorded`, `repo-mismatch`). Each refusal is 65.
 */
export function workContext(workspace: string, env: NodeJS.ProcessEnv): WorkContext {
  const l = layout(env);
  const loaded = loadConfig(workspace, l);
  checkRegistered(loaded.workspace, l);
  // A records tool reads what another version's tools wrote: it fails closed (R129).
  checkUpgradeState(loaded.workspace, l.pluginRoot);
  const mainBranch = setting(loaded, "main-branch");
  if (!MAIN_BRANCH.test(mainBranch) || mainBranch.includes("..") || /[/.]$/.test(mainBranch) || mainBranch.endsWith(".lock")) {
    throw badConfig(`main-branch is not a branch name: ${escapeControls(mainBranch)}`);
  }
  if (isReservedMainBranch(mainBranch)) throw badConfig(reservedMainBranchMessage(mainBranch));
  const planDir = planDirOf(loaded);
  // From here on, the recorded repo's path, never factory.md's string (rulings S11, S12).
  const { c, repo } = useRecordedRepo(loaded, setting(loaded, "repo"), env);
  return {
    workspace: c.workspace,
    repo,
    c,
    g: pinnedGit(repo, env),
    runsDir: join(c.workspace, "runs"),
    mainBranch,
    planDir,
    sharedFiles: sharedFiles(c),
  };
}
