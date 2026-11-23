import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseFactoryBlock } from "../config/parse.ts";
import { knownRoles, resolveLayers, validate } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { canonicalLoose, isWithin, realpathLoose } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { checkRepo, ownerGitEnv } from "../run/clone.ts";

/**
 * One step of `factory-init`: a folder to make, a file to write (`detail` is its text), git's, or
 * the workspace's line to add to the list of workspaces (`path` is the list's file).
 */
export interface Action {
  kind: "mkdir" | "write" | "git-init" | "git-commit" | "register";
  path: string;
  /** A write's text; a git-init's branch; a git-commit's message; the workspace a register adds. */
  detail?: string;
}

export interface InitOptions {
  project: string;
  repo: string;
  /** `~/factories/<project>` when left out. */
  workspace?: string;
  dryRun: boolean;
}

export const MAIN_BRANCH = "main";
export const WORKSPACE_COMMIT = "factory created from the defaults";
/** The product repo's first commit: nothing in it names the factory. */
export const REPO_COMMIT = "initial commit";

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

/** The values the templates are rendered with. */
function values(o: InitOptions, l: Layout, now: Date): Record<string, string> {
  const { workspace, repo } = targets(o, l);
  return { project: o.project, repo, workspace, date: stamp(now) };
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

/** How the product repo is set up, and an adopted repo's current branch. */
export interface RepoInfo {
  mode: "create" | "adopt";
  branch?: string;
}

/** The new workspace's `factory.md`: the template, plus `main-branch` for an adopted repo on another branch. */
function factoryMd(o: InitOptions, l: Layout, repo: RepoInfo, now: Date): string {
  const text = render(readFileSync(join(templatesDir(l), "workspace/factory.md"), "utf8"), values(o, l, now));
  return repo.branch === undefined || repo.branch === MAIN_BRANCH ? text : addSetting(text, "main-branch", repo.branch);
}

/** The settings of the new workspace, from the repo's state already gathered. */
function settingsOf(o: InitOptions, l: Layout, repo: RepoInfo): Effective {
  const t = templatesDir(l);
  const defaults = parseFactoryBlock(readFileSync(join(l.pluginRoot, "defaults/factory.md"), "utf8"), "defaults");
  const profileFile = existsSync(l.profileFile) ? l.profileFile : join(t, "profile.md");
  const profile = parseFactoryBlock(readFileSync(profileFile, "utf8"), "profile");
  const project = parseFactoryBlock(factoryMd(o, l, repo, new Date()), "project");
  return resolveLayers({ defaults, profile, project }, targets(o, l).workspace, l);
}

/**
 * The settings the new workspace will resolve to: the plugin's defaults, the profile (the
 * template's, when there is none yet), and the `factory.md` about to be written.
 */
export function initSettings(o: InitOptions, l: Layout, env: NodeJS.ProcessEnv = process.env): Effective {
  return settingsOf(o, l, inspectRepo(targets(o, l).repo, env));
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
 * existing repo, at its top folder, left as it is, with its current branch). Refuses (65):
 * - a path inside another repo, existing or not (`repo-not-top`)
 * - a folder that holds files but is no git repo (`repo-not-git`)
 * - a repo the runner wouldn't clone from, by the runner's own check (`checkRepo`: a linked
 *   worktree, or objects outside the repo, as in a submodule's checkout), its code kept
 * - a detached HEAD (`repo-detached`): `main-branch` must name a branch
 */
export function inspectRepo(repo: string, env: NodeJS.ProcessEnv = process.env): RepoInfo {
  const gitEnv = ownerGitEnv(env);
  const git = (dir: string, args: string[]): { status: number | null; out: string } => {
    const r = spawnSync("git", ["--no-optional-locks", "-C", dir, ...args], { env: gitEnv, encoding: "utf8" });
    return { status: r.error ? null : r.status, out: (r.stdout ?? "").trim() };
  };
  const empty = existsSync(repo) ? isEmptyFolder(repo, "repo") : true;
  const top = git(deepestExisting(repo), ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0) {
    if (empty) return { mode: "create" };
    throw refuse("repo-not-git", `${repo} holds files but is not a git repo; give an empty folder or a git repo`);
  }
  // As the file system spells them, so a path given in another case on a case-insensitive volume matches.
  const isTop = top.out !== "" && existsSync(repo) && realpathSync.native(top.out) === realpathSync.native(repo);
  if (!isTop) {
    throw refuse("repo-not-top", `${repo} is inside the git repo ${top.out}; give that repo's top folder, or another`);
  }
  checkRepo(repo, gitEnv);
  const head = git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (head.status !== 0 || head.out === "") {
    throw refuse("repo-detached", `${repo} has a detached HEAD; check out its main branch first`);
  }
  return { mode: "adopt", branch: head.out };
}

/**
 * The actions that set up `o.project` (design §9, R28), in order: the owner's profile from
 * `templates/profile.md` when there is none; the workspace from `templates/workspace/` with its
 * first commit; the product repo, created on `main` with `templates/repo/CLAUDE.md`, or adopted
 * untouched (its branch goes in `factory.md` as `main-branch` when it isn't `main`); last, the
 * workspace's real path, as the file system spells it, added to `~/.config/software-factory/workspaces`,
 * the folders `factory-briefing` briefs. Nothing is changed here. Refuses (65):
 * - a workspace path that holds anything, or isn't a folder
 * - a repo `inspectRepo` refuses
 * - a repo inside the workspace, the factories folder or the workers' clones, which workers can't read
 * - settings that `factory-config check` would refuse (a repo too wide, a profile below the floor)
 */
export function planInit(o: InitOptions, l: Layout, env: NodeJS.ProcessEnv = process.env): Action[] {
  const { workspace, repo } = targets(o, l);
  const now = new Date();
  const v = values(o, l, now);
  const t = templatesDir(l);
  const actions: Action[] = [];

  if (existsSync(workspace) && !isEmptyFolder(workspace, "workspace")) {
    throw refuse("workspace-not-empty", `${workspace} is not empty; give a new or empty folder with --workspace`);
  }
  for (const [root, what] of [
    [workspace, "the workspace"],
    [l.factoriesRoot, "the factories folder"],
    [l.worktreesRoot, "the workers' clones folder"],
  ] as const) {
    if (isWithin(repo, root)) {
      throw refuse("repo-placement", `the product repo can't be in ${what}, which workers can't read`);
    }
  }
  const info = inspectRepo(repo, env);
  const problems = validate(settingsOf(o, l, info), knownRoles(workspace, l));
  if (problems.length > 0) {
    throw refuse("settings-invalid", `the new factory's settings don't pass check:\n${problems.join("\n")}`);
  }

  if (!existsSync(l.profileFile)) {
    if (!existsSync(l.configRoot)) actions.push({ kind: "mkdir", path: l.configRoot });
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
      rel === "factory.md" ? factoryMd(o, l, info, now) : render(readFileSync(join(t, "workspace", rel), "utf8"), v);
    actions.push({ kind: "write", path: join(workspace, rel), detail: text });
  }
  actions.push({ kind: "git-init", path: workspace, detail: MAIN_BRANCH });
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
