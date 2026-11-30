import { join } from "node:path";
import { claudeEngine } from "../../src/engines/claude.ts";
import type { EngineRun } from "../../src/engines/engine.ts";
import { profileRules } from "../../src/engines/index.ts";
import { layout } from "../../src/lib/paths.ts";
import type { Layout } from "../../src/lib/paths.ts";
import type { ProfileRules, SandboxPaths } from "../../src/run/profile.ts";

/** The workers' Claude folder under `home`, where `layout` puts it. */
export function workerClaudeDir(home: string): string {
  return layout({ HOME: home }).workerClaudeDir;
}

/** What `profileRules` gives a Claude worker working in `p.clone`, with the layout and the run built from `p`. */
export function claudeRules(p: SandboxPaths): ProfileRules {
  const l: Layout = {
    ...layout({ HOME: p.home }),
    home: p.home,
    pluginRoot: p.pluginRoot,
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
