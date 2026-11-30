import { test } from "node:test";
import assert from "node:assert/strict";
import { EFFORTS } from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { layout, realpathLoose } from "../src/lib/paths.ts";
import { claudeArgs, claudeEngine, classify } from "../src/engines/claude.ts";
import type { EngineRun } from "../src/engines/engine.ts";
import { closedFolders, ENGINES, engineNamed } from "../src/engines/index.ts";

const NOW = new Date("2026-11-29T12:00:00Z");

test("the registry holds claude, and any other name is unknown-engine", () => {
  assert.deepEqual(
    ENGINES.map((e) => e.name),
    ["claude"],
  );
  assert.equal(engineNamed("claude"), ENGINES[0]);
  assert.throws(() => engineNamed("nope"), {
    code: "unknown-engine",
    exitCode: 65,
    message: "no engine named nope; the engines are claude",
  });
});

test("the Claude engine gives 0.2.0's values", () => {
  const l = layout({ HOME: "/h" });
  const c: Effective = {
    values: new Map(),
    renamed: [],
    workspace: "/w",
    home: l.home,
    factoriesRoot: l.factoriesRoot,
    worktreesRoot: l.worktreesRoot,
  };
  const r: EngineRun = {
    modelId: "opus",
    effort: "high",
    clone: "/w/c",
    runTmp: "/w/c.tmp",
    roleFile: "/w/c/.factory-input/role.md",
    sessionId: "s",
  };
  const ok = JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "abc", num_turns: 2 });
  assert.deepEqual(claudeEngine.args(r), claudeArgs({ model: "opus", effort: "high", promptFile: r.roleFile }));
  assert.deepEqual(claudeEngine.controlEnv(r, l), {
    CLAUDE_CONFIG_DIR: l.workerClaudeDir,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_TMPDIR: realpathLoose(r.runTmp),
  });
  assert.deepEqual(
    [claudeEngine.modelId(c, "claude-opus-5-5"), claudeEngine.effortsFor("x")],
    ["claude-opus-5-5", EFFORTS],
  );
  assert.deepEqual([claudeEngine.stage(r, "p"), claudeEngine.scrub(r), claudeEngine.secretEnv], [[], [], []]);
  assert.equal(claudeEngine.ready, undefined);
  assert.equal(claudeEngine.beforeWorker, undefined);
  assert.deepEqual(claudeEngine.workersFolder(l), { dir: l.workerClaudeDir });
  assert.deepEqual(
    claudeEngine.classify({ exit: 0, log: [ok], stderr: "", now: NOW, modelId: "opus" }),
    classify(0, [ok], "", NOW),
  );
});

test("closedFolders: Claude's private folders, not its prefix entry", () => {
  assert.deepEqual(closedFolders("/h", [claudeEngine]), ["/h/.claude", "/h/Library/Caches/claude-cli-nodejs"]);
});
