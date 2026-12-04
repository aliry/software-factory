import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { parseFactoryBlock } from "../config/parse.ts";
import type { Layer } from "../config/parse.ts";
import { isRepoRelative, knownRoles, resolveLayers, validate } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { ENGINES } from "../engines/index.ts";
import { FactoryError } from "../lib/errors.ts";
import { checkDir } from "../lib/no-link.ts";
import { gateDir, sharedMemoryDir, waiversDir, waiversRoot } from "../lib/owner-paths.ts";
import { canonicalLoose, realpathLoose, repoPlacement, repoTooWide } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { runOk } from "../lib/proc.ts";
import { shellWord } from "../lib/shell.ts";
import { pluginVersion } from "../lib/version.ts";
import { checkRepo, ownerGitEnv } from "../run/clone.ts";
import { builderRoles } from "../run/roles.ts";
import { FACTORY_VERSION, currentFactoryVersion, formatFactoryVersion } from "../upgrade/state.ts";
import {
  checkIntegrationSlot,
  coordinatorDeny,
  coordinatorRules,
  mergeSettings,
  repoCommonDir,
} from "./permissions.ts";
import { flaggedPaths, gitPlace, previewFolder, shown } from "./preview.ts";
import type { Preview } from "./preview.ts";

/**
 * One step of `factory-init`: a folder to make, a file to write (`detail` is its text), git's, or
 * the workspace's line to add to the list of workspaces (`path` is the list's file). The
 * `-in-place` and `-all` git steps make an existing folder of code a repo (`--git-init`).
 */
export interface Action {
  kind: "mkdir" | "write" | "git-init" | "git-commit" | "git-init-in-place" | "git-commit-all" | "register";
  path: string;
  /** A write's text; a git-init's branch; a git-commit's message; the workspace a register adds. */
  detail?: string;
  /**
   * The workspace's git-init only: the product repo, recorded in the new repo's `.git/config` as
   * `factory.repo` (ruling S11, `checkRecordedRepo`), in its real path's on-disk case.
   */
  repo?: string;
  /** The workspace's git-init only: the project's name, recorded beside it as `factory.project` (ruling S19). */
  project?: string;
  /** A mkdir of one of the owner's protected folders: made 0700 by `applyInit`, as `Owned` says. */
  owned?: Owned;
}

/**
 * How `applyInit` makes a protected folder (spec 5.2, 5.3.1, 5.4 point 6): `code` (65) refuses a
 * link or anything but a folder found there, its reader's code; `fresh`, when set, refuses a folder
 * found there already, which is otherwise kept as it is.
 */
export interface Owned {
  code: string;
  fresh?: { code: string; message: string };
}

export interface InitOptions {
  project: string;
  repo: string;
  /** `~/factories/<project>` when left out. */
  workspace?: string;
  dryRun: boolean;
  /** Make the repo folder, which holds code but no git, a repo in place (spec 4.2). */
  gitInit?: boolean;
  /** With `gitInit`: commit the paths the preview flags too, on the owner's yes to them (R34). */
  acceptFlagged?: boolean;
  /** A folder of the repo, repo-relative (`isRepoRelative`), that `factory.md` names as its `scope` (spec 7.3). */
  scope?: string;
}

export const MAIN_BRANCH = "main";
export const WORKSPACE_COMMIT = "factory created from the defaults";
/** The product repo's first commit: nothing in it names the factory. */
export const REPO_COMMIT = "initial commit";
/** The ledger's first `next:` for a new repo, or an adopted one without work. */
export const NEXT_INTAKE = "intake with the owner, then design this factory";
/** The ledger's first `next:` for an adopted repo with work (spec 4.1). */
export const NEXT_ONBOARDING = "onboarding: survey the existing code";

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/** The templates' folder in the plugin. */
export function templatesDir(l: Layout): string {
  return join(l.pluginRoot, "templates");
}

/**
 * `text` with each `{{name}}` replaced by `values[name]`, in one pass, so a value that itself
 * holds `{{…}}` is never expanded again. A placeholder without a value is a bug in a template.
 */
export function render(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{([a-z]+)\}\}/g, (_m, name: string) => {
    const value = values[name];
    if (value === undefined) throw new FactoryError("template-placeholder", `no value for {{${name}}}`, 70);
    return value;
  });
}

/** The regular files under `dir`, as sorted `/`-joined paths relative to it. */
function templateFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, prefix)).sort()) {
    const rel = prefix === "" ? name : `${prefix}/${name}`;
    const st = lstatSync(join(dir, rel));
    if (st.isDirectory()) out.push(...templateFiles(dir, rel));
    else if (st.isFile()) out.push(rel);
  }
  return out;
}

/** The local time as `YYYY-MM-DD HH:MM`, the ledger's form. */
function stamp(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The workspace and repo `o` names, realpathed through their deepest existing folder. */
export function targets(o: InitOptions, l: Layout): { workspace: string; repo: string } {
  return {
    workspace: realpathLoose(o.workspace ?? join(l.factoriesRoot, o.project)),
    repo: realpathLoose(o.repo),
  };
}

/**
 * The values the templates are rendered with; `next` is the ledger's first step, by what the repo
 * holds, and `version` the plugin's.
 */
function values(o: InitOptions, l: Layout, info: RepoInfo, now: Date): Record<string, string> {
  const { workspace, repo } = targets(o, l);
  return {
    project: o.project,
    repo,
    workspace,
    date: stamp(now),
    next: info.work ? NEXT_ONBOARDING : NEXT_INTAKE,
    version: pluginVersion(l.pluginRoot),
  };
}

/** `text` with `key: value` added as the last line of its factory block. */
export function addSetting(text: string, key: string, value: string): string {
  const lines = text.split("\n");
  const open = lines.findIndex((line) => /^```factory\s*$/.test(line));
  const close = lines.findIndex((line, i) => i > open && /^```\s*$/.test(line));
  if (open < 0 || close < 0) throw new FactoryError("template-block", "a template has no factory block", 70);
  lines.splice(close, 0, `${key}: ${value}`);
  return lines.join("\n");
}

/**
 * How the product repo is set up, and, for an adopted repo, its current branch and what it holds.
 * `init-here` is a folder of code to be made a repo in place, then adopted (`--git-init`).
 */
export interface RepoInfo {
  mode: "create" | "adopt" | "init-here";
  branch?: string;
  /**
   * Whether the current branch holds work (`holdsWork`); never for a new repo or a branch with no
   * commits. For `init-here`, whether the first commit will.
   */
  work: boolean;
  /** An adopted repo's uncommitted changes, counted: tracked paths changed (a rename once), and untracked files. */
  uncommitted?: { changed: number; untracked: number };
  /** For `init-here`: what the first commit will hold (`previewFolder`). */
  preview?: Preview;
}

/** Top-level boilerplate (R32): `README*`, `LICENSE*`, `CLAUDE.md`, `.gitignore`, `.gitattributes`, any case. */
const BOILERPLATE = /^(?:readme.*|license.*|claude\.md|\.gitignore|\.gitattributes)$/is;

/**
 * Whether a tree of `/`-joined repo-relative `paths` holds work (R32): a file in any folder, or a
 * top-level file other than the boilerplate. No paths, none.
 */
export function holdsWork(paths: readonly string[]): boolean {
  return paths.some((p) => p.includes("/") || !BOILERPLATE.test(p));
}

/**
 * `git status --porcelain=v1 -z` counted: each `??` entry is untracked, each other one changed. A
 * rename's or copy's entry is followed by its source path, which isn't counted again.
 */
function countStatus(out: string): { changed: number; untracked: number } {
  const fields = out.split("\0");
  let changed = 0;
  let untracked = 0;
  for (let i = 0; i < fields.length; i++) {
    const xy = (fields[i] ?? "").slice(0, 2);
    if (xy === "") continue;
    if (xy === "??") untracked++;
    else {
      changed++;
      if (/[RC]/.test(xy)) i++;
    }
  }
  return { changed, untracked };
}

/**
 * The new workspace's `factory.md`: the template, plus `main-branch` for an adopted repo on another
 * branch, and `scope` when the owner named one.
 */
function factoryMd(o: InitOptions, l: Layout, repo: RepoInfo, now: Date): string {
  let text = render(readFileSync(join(templatesDir(l), "workspace/factory.md"), "utf8"), values(o, l, repo, now));
  if (repo.branch !== undefined && repo.branch !== MAIN_BRANCH) text = addSetting(text, "main-branch", repo.branch);
  if (o.scope !== undefined) text = addSetting(text, "scope", o.scope);
  return text;
}

/** The workspace's record of changes to the factory, relative to the workspace. */
const CHANGES = "factory-changes.md";

/**
 * The new workspace's `factory-changes.md`: its template's `text`, rendered, plus an entry for the
 * scope the owner named, when they did.
 */
function factoryChanges(text: string, o: InitOptions, now: Date): string {
  if (o.scope === undefined) return text;
  return (
    `${text}\n## ${stamp(now)} — scope named by the owner at setup\n` +
    `- what: scope: ${o.scope}\n- why: the owner named this folder of the repo at setup\n`
  );
}

/** The workspace's Claude Code settings, relative to the workspace. */
const SETTINGS = ".claude/settings.json";

/**
 * The workspace's `.claude/settings.json`: the template's, with the coordinator's allow rules,
 * `acceptEdits`, the integration worktree, `<worktreesRoot>/<project>/integration`, as an additional
 * directory, and the coordinator's deny rules merged in, its integration commits and merges pinned to
 * the product repo's own hooks folder and to that worktree's own git folder (spec 8.2, rulings S4, S5,
 * S7, S18). Refuses `integration-taken` (65) when another worktree already holds the git folder's name.
 */
function settingsJson(
  template: string,
  workspace: string,
  repo: string,
  project: string,
  l: Layout,
  env: NodeJS.ProcessEnv,
): string {
  const integration = join(l.worktreesRoot, project, "integration");
  const common = repoCommonDir(repo, env);
  const config = realpathLoose(l.configRoot);
  const paths = { workspace, repo, integration, common, hooks: join(common, "hooks"), config };
  // The rules name the integration worktree's git folder, so no other worktree may hold its name.
  checkIntegrationSlot(paths);
  const { settings } = mergeSettings(template, coordinatorRules(paths), [integration], coordinatorDeny(paths));
  return `${JSON.stringify(settings, null, 2)}\n`;
}

/** The plugin's defaults and the owner's profile (the template's, when there is none yet), read. */
function ownerLayers(l: Layout): { defaults: Layer; profile: Layer } {
  const defaults = parseFactoryBlock(readFileSync(join(l.pluginRoot, "defaults/factory.md"), "utf8"), "defaults");
  const profileFile = existsSync(l.profileFile) ? l.profileFile : join(templatesDir(l), "profile.md");
  return { defaults, profile: parseFactoryBlock(readFileSync(profileFile, "utf8"), "profile") };
}

/** The settings of the new workspace, from the repo's state already gathered. */
function settingsOf(o: InitOptions, l: Layout, repo: RepoInfo): Effective {
  const project = parseFactoryBlock(factoryMd(o, l, repo, new Date()), "project");
  return resolveLayers({ ...ownerLayers(l), project }, targets(o, l).workspace, l);
}

/**
 * Why `repo` can't be a product repo (`repoTooWide`), or undefined when it can: the home folder or
 * a folder above it, or one that is or holds the code root `c` resolves to, `workspace` (when
 * given), the factories folder or the workers' clones.
 */
export function widthOf(repo: string, l: Layout, c: Effective, workspace?: string): string | undefined {
  const codeRoot = c.values.get("sandbox.code-root")?.value;
  return repoTooWide(repo, {
    home: l.home,
    factoriesRoot: l.factoriesRoot,
    worktreesRoot: l.worktreesRoot,
    ...(workspace === undefined ? {} : { workspace }),
    ...(codeRoot !== undefined && isAbsolute(codeRoot) ? { codeRoot } : {}),
  });
}

export function tooWide(repo: string, why: string): FactoryError {
  return refuse(
    "repo-too-wide",
    `the product repo can't be ${repo}: ${why}, which workers must never read; name the product's own repo folder`,
  );
}

/**
 * `--git-preview`'s width check: refuses (`repo-too-wide`, 65) a folder that is the home folder or
 * above it, or that is or holds the code root of the defaults and the owner's profile, the
 * factories folder or the workers' clones. It reads the settings, never the folder, so such a
 * folder's names are never listed.
 */
export function checkPreviewWidth(folder: string, l: Layout): void {
  const project: Layer = { source: "project", entries: new Map() };
  const why = widthOf(folder, l, resolveLayers({ ...ownerLayers(l), project }, l.factoriesRoot, l));
  if (why !== undefined) throw tooWide(folder, why);
}

/**
 * The settings the new workspace will resolve to: the plugin's defaults, the profile (the
 * template's, when there is none yet), and the `factory.md` about to be written. `info` is the
 * repo's, from `inspectRepo`, when the caller has it already.
 */
export function initSettings(
  o: InitOptions,
  l: Layout,
  env: NodeJS.ProcessEnv = process.env,
  info: RepoInfo = inspectRepo(targets(o, l).repo, env, { gitInit: o.gitInit, project: o.project }),
): Effective {
  return settingsOf(o, l, info);
}

/** Whether a folder is empty; throws `<what>-not-folder` (65) for anything else there. */
function isEmptyFolder(path: string, what: string): boolean {
  if (!lstatSync(path).isDirectory()) throw refuse(`${what}-not-folder`, `${path} is not a folder`);
  return readdirSync(path).length === 0;
}

/** `path` itself when it exists, else its deepest existing ancestor. */
function deepestExisting(path: string): string {
  let p = path;
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
  return p;
}

/**
 * How the product repo is set up: `create` (a new repo, in a new or empty folder) or `adopt` (an
 * existing repo, at its top folder, left as it is, with its current branch); with `o.gitInit`,
 * `init-here` (a folder of code to be made a repo on `main`), and nothing else. Refuses (65):
 * - a path inside another repo, existing or not, or in git's own folders: a bare repo, or a repo's
 *   `.git` or a folder in it (`repo-not-top`). Inside a repo's work tree, the message gives the
 *   command for that repo's top folder with this folder as its scope, `factory-init <project>
 *   --repo <top> --scope <folder>`, with `o.project` as `<project>` when it is given (spec 7.3)
 * - a path git refuses to read, as a repo it won't trust for its owner (`repo-git-refused`): never
 *   taken for a folder outside any repo (`gitPlace`)
 * - a folder that holds files but is no git repo (`repo-not-git`), unless `o.gitInit`
 * - a folder holding a `.git` that git can't read (`repo-has-git`), left as it is
 * - with `o.gitInit`, an empty or new folder, or a repo (`git-init-not-needed`)
 * - with `o.gitInit`, a folder whose first commit would hold nothing, its files all ignored or
 *   its folders all empty (`repo-nothing-to-commit`), since that commit would fail
 * - a repo the runner wouldn't clone from, by the runner's own check (`checkRepo`: a linked
 *   worktree, or objects outside the repo, as in a submodule's checkout), its code kept
 * - a detached HEAD (`repo-detached`): `main-branch` must name a branch
 *
 * An adopted repo holds work when its current branch's tree does (`holdsWork`, from
 * `git ls-tree`), and none while that branch has no commits. Its uncommitted changes are counted
 * from `git status`, every untracked file listed and renames found whatever the owner's config
 * says. Neither git command writes to the repo. A folder to be made a repo holds work when its
 * first commit will (`previewFolder`, which leaves the folder untouched): its files, and each
 * nested repo, which `git add -A` adds as one entry.
 */
export function inspectRepo(
  repo: string,
  env: NodeJS.ProcessEnv = process.env,
  o: { gitInit?: boolean; project?: string } = {},
): RepoInfo {
  const gitEnv = ownerGitEnv(env);
  const git = (dir: string, args: string[]): { status: number | null; out: string } => {
    const r = spawnSync("git", ["--no-optional-locks", "-C", dir, ...args], { env: gitEnv, encoding: "utf8" });
    return { status: r.error ? null : r.status, out: (r.stdout ?? "").trim() };
  };
  const notNeeded = (what: string): FactoryError =>
    refuse("git-init-not-needed", `${repo} is ${what}; leave out --git-init`);
  const empty = existsSync(repo) ? isEmptyFolder(repo, "repo") : true;
  const place = gitPlace(deepestExisting(repo), gitEnv);
  if (place.kind === "git-dir") {
    throw refuse(
      "repo-not-top",
      `${repo} is a bare repo or inside a repo's git folder; give a repo's top folder, or another`,
    );
  }
  const ownGit = (): boolean => existsSync(repo) && lstatSync(join(repo, ".git"), { throwIfNoEntry: false }) !== undefined;
  if (place.kind === "refused" && !ownGit()) {
    throw refuse("repo-git-refused", `git can't say whether ${repo} is in a repo: ${place.message}`);
  }
  if (place.kind !== "work-tree") {
    if (empty) {
      if (o.gitInit === true) throw notNeeded(existsSync(repo) ? "an empty folder" : "a new folder");
      return { mode: "create", work: false };
    }
    if (ownGit()) {
      throw refuse("repo-has-git", `${repo} holds a .git that git can't read; mend or remove it, then run again`);
    }
    if (o.gitInit !== true) {
      throw refuse(
        "repo-not-git",
        `${repo} holds files but is not a git repo; give an empty folder or a git repo, ` +
          `or, to make it one, start with factory-init --git-preview ${repo}`,
      );
    }
    const preview = previewFolder(repo, env);
    // A nested repo is one gitlink entry, named without its trailing `/`.
    const entries = [...preview.paths, ...preview.nested.map((n) => n.replace(/\/$/, ""))];
    if (entries.length === 0) {
      throw refuse(
        "repo-nothing-to-commit",
        `${repo} holds nothing git add -A would commit (only ignored files or empty folders); ` +
          "add a file, or leave out --git-init",
      );
    }
    return { mode: "init-here", branch: MAIN_BRANCH, work: holdsWork(entries), preview };
  }
  // As the file system spells them, so a path given in another case on a case-insensitive volume matches.
  const isTop = place.top !== "" && existsSync(repo) && realpathSync.native(place.top) === realpathSync.native(repo);
  if (!isTop) {
    const inside = `${repo} is inside the git repo ${place.top}`;
    const rel = place.top === "" ? "" : relative(canonicalLoose(place.top), canonicalLoose(repo));
    if (!isRepoRelative(rel)) throw refuse("repo-not-top", `${inside}; give that repo's top folder, or another`);
    const command = `factory-init ${o.project ?? "<project>"} --repo ${shellWord(place.top)} --scope ${shellWord(rel)}`;
    throw refuse("repo-not-top", `${inside}; give the repo's top folder, with this folder as its scope: ${command}`);
  }
  if (o.gitInit === true) throw notNeeded("a git repo already");
  checkRepo(repo, gitEnv);
  const head = git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (head.status !== 0 || head.out === "") {
    throw refuse("repo-detached", `${repo} has a detached HEAD; check out its main branch first`);
  }
  // Raw output: `-z` paths are NUL-separated, and a name may start or end with a space.
  const raw = (args: string[]): string =>
    runOk("git", ["--no-optional-locks", "-C", repo, ...args], { env: gitEnv }).stdout;
  const born = git(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).status === 0;
  const tracked = born ? raw(["ls-tree", "-r", "-z", "--name-only", "HEAD"]).split("\0") : [];
  const status = raw(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--renames"]);
  return {
    mode: "adopt",
    branch: head.out,
    work: holdsWork(tracked.filter((p) => p !== "")),
    uncommitted: countStatus(status),
  };
}

/** The owner's shared protected folders (spec 5.2, 5.3.1, 5.4 point 6), each with the code its reader refuses a link with. */
function sharedFolders(l: Pick<Layout, "configRoot">): { path: string; code: string }[] {
  return [
    { path: sharedMemoryDir(l), code: "memory-unreadable" },
    { path: waiversRoot(l), code: "waiver-unreadable" },
    { path: gateDir(l), code: "gate-unconfirmed" },
  ];
}

/** The refusal of a project's waivers folder that is there already, in any form (`waivers-exist`, 65). */
function waiversExist(path: string): { code: string; message: string } {
  return {
    code: "waivers-exist",
    message:
      `${path} is there already, and a new factory never takes over the waivers of one made before ` +
      "under that name; pick another project name, or move that folder away, then run again",
  };
}

/**
 * The actions that set up `o.project` (design §9, R28), in order: with `o.gitInit`, first the
 * folder of code made a repo on `main` in place, with one commit of what `git add -A` adds (spec
 * 4.2), so a missing git identity or a refusing hook fails before anything else is made, then
 * adopted as below; the owner's profile from `templates/profile.md` when there is none; the
 * workspace from `templates/workspace/`, its `.claude/settings.json` with the coordinator's allow
 * rules, `acceptEdits` and the integration worktree merged in (`settingsJson`), with `o.scope` as
 * `scope:` in `factory.md` and an entry in `factory-changes.md` when the owner named one, with a
 * current `factory-version` (`currentFactoryVersion`), and its first commit; the product repo, created on
 * `main` with `templates/repo/CLAUDE.md`, or adopted untouched (its branch goes in `factory.md` as
 * `main-branch` when it isn't `main`); last, the workspace's real path, as the file system spells
 * it, added to `~/.config/software-factory/workspaces`, the folders `factory-briefing` briefs. The
 * workspace's `memory/`, and the config folder's `memory/`, `waivers/<project>/` and `gate/`, are
 * made mode 0700 where absent, before any write to them, so none is first made by a write.
 * Nothing is changed here. Refuses (65):
 * - a workspace path that holds anything, or isn't a folder
 * - a repo inside the workspace, the factories folder, the workers' clones or the workers' Claude
 *   folder (`repo-placement`, `repoPlacement`), then a repo too wide (`repo-too-wide`: the home folder or above it, or
 *   one holding the code root, the workspace or the factory's roots), both before the repo is read
 * - a repo `inspectRepo` refuses
 * - with `o.gitInit`, a first commit that would hold a flagged path (`repo-flagged`), unless
 *   `o.acceptFlagged`
 * - settings that `factory-config check` would refuse (a profile below the floor, say)
 * - a shared `memory`, `waivers` or `gate` folder that is a link or not a folder (`checkDir`,
 *   walked from the config folder's real path, so a linked config folder is followed), with the
 *   code its reader refuses it with: `memory-unreadable`, `waiver-unreadable` or
 *   `gate-unconfirmed`
 * - a `waivers/<project>` folder there already, in any form, a link too (`waivers-exist`): left by
 *   a factory removed, or another's of the same name, its waivers would carry over to this one
 */
export function planInit(o: InitOptions, l: Layout, env: NodeJS.ProcessEnv = process.env): Action[] {
  const { workspace, repo } = targets(o, l);
  const now = new Date();
  const t = templatesDir(l);
  const actions: Action[] = [];

  if (existsSync(workspace) && !isEmptyFolder(workspace, "workspace")) {
    throw refuse("workspace-not-empty", `${workspace} is not empty; give a new or empty folder with --workspace`);
  }
  const placed = repoPlacement(repo, { ...l, workspace });
  if (placed !== undefined) {
    throw refuse("repo-placement", `the product repo can't be in ${placed}, a folder the factory keeps for itself`);
  }
  // Before the repo is read: a folder too wide is never previewed, flagged or offered a `.gitignore`.
  const wide = widthOf(repo, l, settingsOf(o, l, { mode: "create", work: false }), workspace);
  if (wide !== undefined) throw tooWide(repo, wide);
  const info = inspectRepo(repo, env, { gitInit: o.gitInit, project: o.project });
  const flagged = info.preview === undefined ? [] : flaggedPaths(info.preview);
  if (flagged.length > 0 && o.acceptFlagged !== true) {
    throw refuse(
      "repo-flagged",
      `${flagged.length} flagged path(s) would be committed: ${flagged.map(shown).join(", ")}`,
    );
  }
  const v = values(o, l, info, now);
  const problems = validate(
    settingsOf(o, l, info),
    knownRoles(workspace, l),
    builderRoles(workspace, l.pluginRoot),
    ENGINES,
  );
  if (problems.length > 0) {
    throw refuse("settings-invalid", `the new factory's settings don't pass check:\n${problems.join("\n")}`);
  }
  // From the config folder's real path, the one the deny rules name: a linked config folder is
  // followed once, and only the protected folders below it are walked.
  const config = realpathLoose(l.configRoot);
  const shared = sharedFolders({ configRoot: config }).filter((f) => !checkDir(f.path, config, f.code));
  // Its parent walked above, `waivers/<project>` itself is lstat'd: never adopted, not even a link.
  const waivers = waiversDir({ configRoot: config }, o.project);
  const taken = waiversExist(waivers);
  if (lstatSync(waivers, { throwIfNoEntry: false }) !== undefined) throw refuse(taken.code, taken.message);

  if (info.mode === "init-here") {
    actions.push({ kind: "git-init-in-place", path: repo, detail: MAIN_BRANCH });
    actions.push({ kind: "git-commit-all", path: repo, detail: REPO_COMMIT });
  }
  if (!existsSync(l.configRoot)) actions.push({ kind: "mkdir", path: l.configRoot });
  for (const f of shared) actions.push({ kind: "mkdir", path: f.path, owned: { code: f.code } });
  actions.push({ kind: "mkdir", path: waivers, owned: { code: "waiver-unreadable", fresh: taken } });
  if (!existsSync(l.profileFile)) {
    const text = render(readFileSync(join(t, "profile.md"), "utf8"), v);
    actions.push({ kind: "write", path: l.profileFile, detail: text });
  }

  if (!existsSync(workspace)) actions.push({ kind: "mkdir", path: workspace });
  const made = new Set<string>();
  for (const rel of templateFiles(join(t, "workspace"))) {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (!made.has(dir)) actions.push({ kind: "mkdir", path: join(workspace, dir) });
      made.add(dir);
    }
    const text =
      rel === "factory.md"
        ? factoryMd(o, l, info, now)
        : rel === SETTINGS
          ? settingsJson(render(readFileSync(join(t, "workspace", rel), "utf8"), v), workspace, repo, o.project, l, env)
          : rel === CHANGES
            ? factoryChanges(render(readFileSync(join(t, "workspace", rel), "utf8"), v), o, now)
            : render(readFileSync(join(t, "workspace", rel), "utf8"), v);
    actions.push({ kind: "write", path: join(workspace, rel), detail: text });
  }
  actions.push({ kind: "mkdir", path: join(workspace, "memory"), owned: { code: "memory-unreadable" } });
  // The templates are current, so every migration the plugin has counts as applied (spec 3.4).
  const version = formatFactoryVersion(currentFactoryVersion(l.pluginRoot));
  actions.push({ kind: "write", path: join(workspace, FACTORY_VERSION), detail: version });
  actions.push({
    kind: "git-init",
    path: workspace,
    detail: MAIN_BRANCH,
    repo: canonicalLoose(repo),
    project: o.project,
  });
  actions.push({ kind: "git-commit", path: workspace, detail: WORKSPACE_COMMIT });

  if (info.mode === "create") {
    if (!existsSync(repo)) actions.push({ kind: "mkdir", path: repo });
    actions.push({ kind: "git-init", path: repo, detail: MAIN_BRANCH });
    const text = render(readFileSync(join(t, "repo/CLAUDE.md"), "utf8"), v);
    actions.push({ kind: "write", path: join(repo, "CLAUDE.md"), detail: text });
    actions.push({ kind: "git-commit", path: repo, detail: REPO_COMMIT });
  }
  // Last, so the briefing never names a workspace an undone run removed.
  actions.push({ kind: "register", path: l.workspacesFile, detail: canonicalLoose(workspace) });
  return actions;
}
