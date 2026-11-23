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
    workerClaudeDir: realpathLoose(join(configRoot, "claude")),
    factoriesRoot: realpathLoose(join(home, "factories")),
    worktreesRoot: realpathLoose(join(home, ".factory-worktrees")),
  };
}
