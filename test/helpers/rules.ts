import { join } from "node:path";
import { claudeEngine } from "../../src/engines/claude.ts";
import { copilotSandbox } from "../../src/engines/copilot.ts";
import type { EngineRun } from "../../src/engines/engine.ts";
import { ENGINES, profileRules } from "../../src/engines/index.ts";
import { layout } from "../../src/lib/paths.ts";
import type { Layout } from "../../src/lib/paths.ts";
import type { ProfileRules, SandboxPaths } from "../../src/run/profile.ts";

/** The workers' Claude folder under `home`, where `layout` puts it. */
export function workerClaudeDir(home: string): string {
  return layout({ HOME: home }).workerClaudeDir;
}

/** The layout of the factory `p` names. */
export function layoutOf(p: SandboxPaths): Layout {
  return {
    ...layout({ HOME: p.home }),
    home: p.home,
    pluginRoot: p.pluginRoot,
    factoriesRoot: p.factoriesRoot,
    worktreesRoot: p.worktreesRoot,
  };
}

/** The run of a worker working in `p.clone`. */
export function runOf(p: SandboxPaths): EngineRun {
  return {
    modelId: "opus",
    effort: "high",
    clone: p.clone,
    runTmp: p.runTmp,
    roleFile: join(p.clone, ".factory-input/role.md"),
    sessionId: "s",
  };
}

/** What `profileRules` gives a Claude worker working in `p.clone`, with the layout and the run built from `p`. */
export function claudeRules(p: SandboxPaths): ProfileRules {
  return profileRules(claudeEngine, runOf(p), layoutOf(p));
}

/** What `profileRules(copilotEngine, r, l)` gives a Copilot worker once Task 15 wires its sandbox. */
export function copilotRules(r: EngineRun, l: Layout): ProfileRules {
  return {
    sandbox: copilotSandbox(r, l),
    ownerPrivate: ENGINES.flatMap((e) => e.ownerPrivate(l.home)),
    execDenied: claudeEngine.execPatterns,
  };
}
