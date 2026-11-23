import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parseFactoryBlock } from "../config/parse.ts";
import { knownRoles, resolveLayers, validate } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { isWithin, realpathLoose } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { ownerGitEnv } from "../run/clone.ts";

/** One step of `factory-init`: a folder to make, a file to write (`detail` is its text), or git's. */
export interface Action {
  kind: "mkdir" | "write" | "git-init" | "git-commit";
  path: string;
  /** A write's text; a git-init's branch; a git-commit's message. */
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

/**
 * The settings the new workspace will resolve to: the plugin's defaults, the profile (the
 * template's, when there is none yet), and the `factory.md` about to be written.
 */
export function initSettings(o: InitOptions, l: Layout): Effective {
  const t = templatesDir(l);
  const defaults = parseFactoryBlock(readFileSync(join(l.pluginRoot, "defaults/factory.md"), "utf8"), "defaults");
  const profileFile = existsSync(l.profileFile) ? l.profileFile : join(t, "profile.md");
  const profile = parseFactoryBlock(readFileSync(profileFile, "utf8"), "profile");
  const factoryMd = render(readFileSync(join(t, "workspace/factory.md"), "utf8"), values(o, l, new Date()));
  const project = parseFactoryBlock(factoryMd, "project");
  return resolveLayers({ defaults, profile, project }, targets(o, l).workspace, l);
}

/** Whether a folder is empty; throws `<what>-not-folder` (65) for anything else there. */
function isEmptyFolder(path: string, what: string): boolean {
  if (!lstatSync(path).isDirectory()) throw refuse(`${what}-not-folder`, `${path} is not a folder`);
  return readdirSync(path).length === 0;
}

/**
 * How the product repo is set up: `create` (a new repo, in a new or empty folder) or `adopt` (an
 * existing repo, at its top folder, left as it is). Refuses (65) a folder that holds files but is
 * no git repo, and one inside another repo.
 */
export function repoMode(repo: string, env: NodeJS.ProcessEnv = process.env): "create" | "adopt" {
  if (!existsSync(repo)) return "create";
  const empty = isEmptyFolder(repo, "repo");
  const r = spawnSync("git", ["--no-optional-locks", "-C", repo, "rev-parse", "--show-toplevel"], {
    env: ownerGitEnv(env),
    encoding: "utf8",
  });
  if (r.status === 0) {
    const top = r.stdout.trim();
    if (top !== "" && realpathSync(top) === repo) return "adopt";
    throw refuse("repo-not-top", `${repo} is inside another git repo; give that repo's top folder, or another folder`);
  }
  if (empty) return "create";
  throw refuse("repo-not-git", `${repo} holds files but is not a git repo; give an empty folder or a git repo`);
}

/**
 * The actions that set up `o.project` (design §9, R28), in order: the workspace from
 * `templates/workspace/` with its first commit; the product repo, created on `main` with
 * `templates/repo/CLAUDE.md`, or adopted untouched; the owner's profile from
 * `templates/profile.md` when there is none. Nothing is changed here. Refuses (65):
 * - a workspace path that holds anything, or isn't a folder
 * - a repo path that holds files but no git repo, or sits inside another repo
 * - a repo inside the workspace, the factories folder or the workers' clones, which workers can't read
 * - settings that `factory-config check` would refuse (a repo too wide, a profile below the floor)
 */
export function planInit(o: InitOptions, l: Layout, env: NodeJS.ProcessEnv = process.env): Action[] {
  const { workspace, repo } = targets(o, l);
  const v = values(o, l, new Date());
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
  const mode = repoMode(repo, env);
  const problems = validate(initSettings(o, l), knownRoles(workspace, l));
  if (problems.length > 0) {
    throw refuse("settings-invalid", `the new factory's settings don't pass check:\n${problems.join("\n")}`);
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
    const text = render(readFileSync(join(t, "workspace", rel), "utf8"), v);
    actions.push({ kind: "write", path: join(workspace, rel), detail: text });
  }
  actions.push({ kind: "git-init", path: workspace, detail: MAIN_BRANCH });
  actions.push({ kind: "git-commit", path: workspace, detail: WORKSPACE_COMMIT });

  if (mode === "create") {
    if (!existsSync(repo)) actions.push({ kind: "mkdir", path: repo });
    actions.push({ kind: "git-init", path: repo, detail: MAIN_BRANCH });
    const text = render(readFileSync(join(t, "repo/CLAUDE.md"), "utf8"), v);
    actions.push({ kind: "write", path: join(repo, "CLAUDE.md"), detail: text });
    actions.push({ kind: "git-commit", path: repo, detail: REPO_COMMIT });
  }

  if (!existsSync(l.profileFile)) {
    if (!existsSync(l.configRoot)) actions.push({ kind: "mkdir", path: l.configRoot });
    const text = render(readFileSync(join(t, "profile.md"), "utf8"), v);
    actions.push({ kind: "write", path: l.profileFile, detail: text });
  }
  return actions;
}
