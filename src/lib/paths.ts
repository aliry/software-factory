import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FactoryError } from "./errors.ts";

/** Where the factory keeps things, all realpathed (so /var resolves to /private/var). */
export interface Layout {
  home: string;
  pluginRoot: string;
  configRoot: string;
  profileFile: string;
  /** The workspaces `factory-init` made, one real path per line: the only folders `factory-briefing` briefs. */
  workspacesFile: string;
  workerClaudeDir: string;
  factoriesRoot: string;
  worktreesRoot: string;
}

/** `p` realpathed through its deepest existing ancestor, so a path that doesn't exist yet resolves too. */
export function realpathLoose(p: string): string {
  if (existsSync(p)) return realpathSync(p);
  const parent = dirname(p);
  if (parent === p) return p;
  return join(realpathLoose(parent), basename(p));
}

/**
 * `p` realpathed loosely, as the file system spells it (`realpath(3)`, so in its on-disk case): on a
 * case-insensitive volume `/USERS/x` and `/Users/x` are one folder, and compare equal only this way.
 */
export function canonicalLoose(p: string): string {
  if (existsSync(p)) return realpathSync.native(p);
  const parent = dirname(p);
  if (parent === p) return p;
  return join(canonicalLoose(parent), basename(p));
}

/** True when the path `p` is the folder `f` or inside it, both spelled alike. */
function contains(p: string, f: string): boolean {
  return p === f || p.startsWith(f === "/" ? "/" : `${f}/`);
}

/**
 * True when `path` is `folder` or inside it, after realpathing both (loosely): in their on-disk
 * case, or with `fold`, as the file system and the sandbox compare names (`foldName`).
 */
export function isWithin(path: string, folder: string, o: { fold?: boolean } = {}): boolean {
  const spell = (x: string): string => (o.fold === true ? foldName(canonicalLoose(x)) : canonicalLoose(x));
  return contains(spell(path), spell(folder));
}

/**
 * Why `repo` can't be a product repo, or undefined when it can: the profile reads the repo back
 * before its denies, and a repo that held the home folder, a workspace, the factory's roots or the
 * owner's code root would make them readable to workers, or (denied) leave the clone without its
 * objects. With no `workspace` (a preview, before there is a project), that check is left out.
 */
export function repoTooWide(
  repo: string,
  r: { home: string; workspace?: string; factoriesRoot: string; worktreesRoot: string; codeRoot?: string },
): string | undefined {
  if (isWithin(r.home, repo)) return "it is the home folder or a folder above it";
  if (r.codeRoot !== undefined && isWithin(r.codeRoot, repo)) return "it is or holds the code root (sandbox.code-root)";
  if (r.workspace !== undefined && isWithin(r.workspace, repo)) return "it is or holds the factory's workspace";
  if (isWithin(r.factoriesRoot, repo)) return "it is or holds the factories folder";
  if (isWithin(r.worktreesRoot, repo)) return "it is or holds the workers' clones";
  return undefined;
}

/**
 * The folder the factory keeps for itself that `repo` lies in, or undefined when it lies in none:
 * the workspace (when given), the factories folder, the workers' clones and the workers' Claude
 * folder. Workers can't read the first three, and they write the last, so a repo in any of them is
 * never a product repo (`repo-placement`): `factory-init` and migration 0001 refuse it alike.
 */
export function repoPlacement(
  repo: string,
  r: { workspace?: string; factoriesRoot: string; worktreesRoot: string; workerClaudeDir: string },
): string | undefined {
  const roots: [string | undefined, string][] = [
    [r.workspace, "the workspace"],
    [r.factoriesRoot, "the factories folder"],
    [r.worktreesRoot, "the workers' clones folder"],
    [r.workerClaudeDir, "the workers' Claude folder"],
  ];
  return roots.find(([root]) => root !== undefined && isWithin(repo, root))?.[1];
}

/** `~` and `~/…` against `home`; anything else unchanged. */
export function expandHome(p: string, home: string): string {
  if (p === "~") return home;
  if (p.startsWith("~/")) return join(home, p.slice(2));
  return p;
}

export function layout(env: NodeJS.ProcessEnv = process.env): Layout {
  const raw = env.HOME;
  if (!raw || !isAbsolute(raw)) throw new FactoryError("no-home", "HOME is unset or not an absolute path", 65);
  const home = realpathLoose(raw);
  const configRoot = realpathLoose(join(home, ".config/software-factory"));
  return {
    home,
    pluginRoot: realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), "../..")),
    configRoot,
    profileFile: realpathLoose(join(configRoot, "profile.md")),
    workspacesFile: realpathLoose(join(configRoot, "workspaces")),
    workerClaudeDir: realpathLoose(join(configRoot, "claude")),
    factoriesRoot: realpathLoose(join(home, "factories")),
    worktreesRoot: realpathLoose(join(home, ".factory-worktrees")),
  };
}

/**
 * A file name as the macOS file system compares it: NFKC-normalized, then lower-, upper- and
 * lower-cased. The file system ignores case (`CLAUDE.MD` is `CLAUDE.md` there), and the folding
 * maps a look-alike (`ſ`, which upper-cases to `S`, or a full-width letter) onto the name it
 * imitates. The first lower-casing makes it a fixpoint: `ẞ` lower-cases to `ß`, which only then
 * upper-cases to `SS`.
 */
export function foldName(name: string): string {
  return name.normalize("NFKC").toLowerCase().toUpperCase().toLowerCase();
}
