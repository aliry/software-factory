import { join } from "node:path";
import { claudeEngine } from "../../src/engines/claude.ts";
import type { EngineRun } from "../../src/engines/engine.ts";
import { profileRules } from "../../src/engines/index.ts";
import type { Layout } from "../../src/lib/paths.ts";
import type { ProfileRules, SandboxPaths } from "../../src/run/profile.ts";

/** The workers' Claude folder under `home`, where `layout` puts it. */
export function workerClaudeDir(home: string): string {
  return join(home, ".config/software-factory/claude");
}

/** What `profileRules` gives a Claude worker working in `p.clone`, with the layout and the run built from `p`. */
export function claudeRules(p: SandboxPaths): ProfileRules {
  const configRoot = join(p.home, ".config/software-factory");
  const l: Layout = {
    home: p.home,
    pluginRoot: p.pluginRoot,
    configRoot,
    profileFile: join(configRoot, "profile.md"),
    workspacesFile: join(configRoot, "workspaces"),
    workerClaudeDir: workerClaudeDir(p.home),
    factoriesRoot: p.factoriesRoot,
    worktreesRoot: p.worktreesRoot,
  };
  const r: EngineRun = {
    modelId: "opus",
    effort: "high",
    clone: p.clone,
    runTmp: p.runTmp,
    roleFile: join(p.clone, ".factory-input/role.md"),
    sessionId: "s",
  };
  return profileRules(claudeEngine, r, l);
}
