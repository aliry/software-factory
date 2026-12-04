import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FactoryError } from "../src/lib/errors.ts";
import { parseRunArgs } from "../src/run/args.ts";
import { FINDING_ID, SCENARIO_ID } from "../src/guard/text.ts";
import { composePrompt, parseRoleFile, resolveRole } from "../src/run/roles.ts";
import { PASSED_ENV, workerSpawnEnv } from "../src/run/env.ts";
import { workerEnv } from "../src/run/profile.ts";
import { CLAUDE_CONTROL_ENV, claudeArgs, claudeEngine, classify, LIMIT_PATTERNS, NOT_LOGGED_IN } from "../src/engines/claude.ts";
import type { EngineRun } from "../src/engines/engine.ts";
import { ENGINES } from "../src/engines/index.ts";
import { parseReset } from "../src/engines/reset.ts";
import { layout } from "../src/lib/paths.ts";
import { compare, mainCheckoutChanged } from "../src/run/integrity.ts";
import type { Snapshot } from "../src/run/integrity.ts";
import { pluginVersion } from "../src/lib/version.ts";
import { allocateRunId, liveRuns, pidAlive, readRun, workerStatusOf, writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Asserts that `fn` throws a FactoryError with this code and exit code. */
function throwsCode(fn: () => unknown, code: string, exitCode: number): void {
  assert.throws(fn, (e: unknown) => e instanceof FactoryError && e.code === code && e.exitCode === exitCode);
}

/** The Claude engine's controls for a worker with this Claude folder and temp folder. */
function claudeControl(workerClaudeDir: string, runTmp: string): Record<string, string> {
  const r: EngineRun = { modelId: "opus", effort: "high", clone: "/c", runTmp, roleFile: "/c/role.md", sessionId: "" };
  return claudeEngine.controlEnv(r, { ...layout({ HOME: "/h" }), workerClaudeDir });
}

const BASE_ARGS = ["builder", "--brief", "briefs/t1.md", "--base", "main"];

// ---------------------------------------------------------------------------------------------
// Arguments

test("args: --run sec-review → usage error; --run r0007 ok; repeated --input kept in order", () => {
  throwsCode(() => parseRunArgs([...BASE_ARGS, "--run", "sec-review"], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs([...BASE_ARGS, "--run", "r007"], "/ws"), "usage", 64);
  assert.equal(parseRunArgs([...BASE_ARGS, "--run", "r0007"], "/ws").run, "r0007");
  assert.equal(parseRunArgs([...BASE_ARGS, "--run", "r12345"], "/ws").run, "r12345");

  const a = parseRunArgs([...BASE_ARGS, "--input", "b.md", "--input", "/abs/a.md", "--input", "c"], "/ws");
  assert.deepEqual(a.inputs, ["/ws/b.md", "/abs/a.md", "/ws/c"]);
  assert.equal(a.brief, "/ws/briefs/t1.md");
  assert.equal(a.workspace, "/ws");
  assert.equal(a.role, "builder");
  assert.equal(a.base, "main");
  assert.equal(a.keep, false);
  assert.equal(a.spike, false);
  assert.equal(a.dryRun, false);
  assert.equal(a.run, undefined);
  assert.equal(a.simulateLimitAfter, undefined);
});

test("args: every option, and paths come back absolute", () => {
  const a = parseRunArgs(
    [
      "verifier",
      "--brief",
      "/b/brief.md",
      "--base",
      "factory/r0003",
      "--model",
      "fable",
      "--effort",
      "xhigh",
      "--milestone",
      "M2",
      "--work",
      "samplework",
      "--task",
      "5",
      "--workspace",
      "../ws",
      "--keep",
      "--spike",
      "--dry-run",
      "--simulate-limit-after",
      "1.5",
    ],
    "/home/x/here",
  );
  assert.deepEqual(a, {
    role: "verifier",
    brief: "/b/brief.md",
    base: "factory/r0003",
    run: undefined,
    inputs: [],
    model: "fable",
    effort: "xhigh",
    workspace: "/home/x/ws",
    milestone: "M2",
    work: "samplework",
    task: "5",
    keep: true,
    spike: true,
    dryRun: true,
    simulateLimitAfter: 1.5,
  });
});

test("args: usage errors", () => {
  throwsCode(() => parseRunArgs([], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs(["builder", "--base", "main"], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs(["builder", "--brief", "b.md"], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs([...BASE_ARGS, "extra"], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs([...BASE_ARGS, "--bogus"], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs(["../builder", "--brief", "b.md", "--base", "main"], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs([...BASE_ARGS, "--effort", "huge"], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs([...BASE_ARGS, "--simulate-limit-after", "soon"], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs([...BASE_ARGS, "--simulate-limit-after", "0"], "/ws"), "usage", 64);
  throwsCode(() => parseRunArgs([...BASE_ARGS, "--milestone", "../M1"], "/ws"), "usage", 64);
});

test("args: --milestone takes the shared milestone form (letters and digits only, 1 to 40), as scenario and finding ids have it", () => {
  for (const id of ["M1", "m2", "v12rc", "a".repeat(40)]) {
    assert.equal(parseRunArgs([...BASE_ARGS, "--milestone", id], "/ws").milestone, id);
    assert.match(`SC-${id}-01`, SCENARIO_ID);
    assert.match(`VER-${id}-1`, FINDING_ID);
  }
  for (const id of ["..", ".", "-x", "_x", "M_1", "M1.1", "m-2", "v1.2-rc", "a".repeat(41), "M 1", "M1/x", ""]) {
    throwsCode(() => parseRunArgs([...BASE_ARGS, `--milestone=${id}`], "/ws"), "usage", 64);
  }
});

test("args: --milestone refuses design, final and decisions, in any case: they name review folders", () => {
  for (const id of ["design", "final", "decisions", "Design", "FINAL", "fInAl", "Decisions", "DECISIONS"]) {
    throwsCode(() => parseRunArgs([...BASE_ARGS, "--milestone", id], "/ws"), "usage", 64);
  }
  for (const id of ["design1", "final2", "designs", "Mfinal", "predesign", "decision", "decisions2"]) {
    assert.equal(parseRunArgs([...BASE_ARGS, "--milestone", id], "/ws").milestone, id);
  }
});

test("args: --work takes a slug of 1 to 40 lowercase letters and digits", () => {
  assert.equal(parseRunArgs(BASE_ARGS, "/ws").work, undefined);
  for (const slug of ["samplework", "w1", "2026", "a".repeat(40)]) {
    assert.equal(parseRunArgs([...BASE_ARGS, "--work", slug], "/ws").work, slug);
    assert.match(`VER-${slug}-1`, FINDING_ID);
  }
  for (const slug of ["Sample-1", "sample-work", "Sample", "a_b", "a.b", "-x", "a".repeat(41), "", " a"]) {
    throwsCode(() => parseRunArgs([...BASE_ARGS, `--work=${slug}`], "/ws"), "usage", 64);
  }
  // `unrecorded` is `factory-metrics --all`'s label for runs that name no piece of work.
  throwsCode(() => parseRunArgs([...BASE_ARGS, "--work", "unrecorded"], "/ws"), "usage", 64);
  assert.equal(parseRunArgs([...BASE_ARGS, "--work", "unrecordedx"], "/ws").work, "unrecordedx");
});

// ---------------------------------------------------------------------------------------------
// Roles

const ROLE_FILE = `---
name: builder
kind: builder
clearance: open
commits: true
---

You build one task.
`;

test("role file frontmatter parsed; a workspace's own role is found there; missing → unknown-role", (t) => {
  const r = parseRoleFile(ROLE_FILE, "/p/roles/builder.md");
  assert.deepEqual(r, {
    name: "builder",
    path: "/p/roles/builder.md",
    kind: "builder",
    clearance: "open",
    commits: true,
    body: "You build one task.\n",
    bodyLine: 8,
  });
  const hidden = parseRoleFile(
    "---\nname: verifier\nkind: reviewer\nclearance: hidden\ncommits: false\n---\nCheck.\n",
    "/v.md",
  );
  assert.equal(hidden.clearance, "hidden");
  assert.equal(hidden.commits, false);
  assert.equal(hidden.kind, "reviewer");
  assert.equal(hidden.bodyLine, 7, "a body right after the frontmatter");

  throwsCode(() => parseRoleFile("no frontmatter\n", "/x.md"), "bad-role", 65);
  throwsCode(() => parseRoleFile("---\nname: x\nkind: boss\nclearance: open\ncommits: true\n---\n", "/x.md"), "bad-role", 65);
  throwsCode(() => parseRoleFile("---\nname: x\nkind: writer\nclearance: open\ncommits: yes\n---\n", "/x.md"), "bad-role", 65);
  throwsCode(() => parseRoleFile("---\nname: x\nkind: writer\ncommits: true\n---\n", "/x.md"), "bad-role", 65);
  const twice = "---\nname: x\nname: y\nkind: writer\nclearance: open\ncommits: true\n---\n";
  throwsCode(() => parseRoleFile(twice, "/x.md"), "bad-role", 65);

  const plugin = tempDir(t);
  const workspace = tempDir(t);
  mkdirSync(join(plugin, "roles"));
  mkdirSync(join(workspace, "roles"));
  writeFileSync(join(plugin, "roles/builder.md"), ROLE_FILE);
  writeFileSync(join(plugin, "roles/verifier.md"), ROLE_FILE.replace("name: builder", "name: verifier"));
  const custom = ROLE_FILE.replace("name: builder", "name: ios-builder").replace("You build one task.", "Project builder.");
  writeFileSync(join(workspace, "roles/ios-builder.md"), custom);

  const own = resolveRole("ios-builder", workspace, plugin);
  assert.equal(own.path, join(workspace, "roles/ios-builder.md"));
  assert.equal(own.body, "Project builder.\n");
  assert.equal(resolveRole("builder", workspace, plugin).path, join(plugin, "roles/builder.md"));
  assert.equal(resolveRole("verifier", workspace, plugin).path, join(plugin, "roles/verifier.md"));
  throwsCode(() => resolveRole("architect", workspace, plugin), "unknown-role", 65);
  throwsCode(() => resolveRole("../roles/builder", workspace, plugin), "unknown-role", 65);
  throwsCode(() => resolveRole("_common", workspace, plugin), "unknown-role", 65);

  writeFileSync(join(workspace, "roles/odd.md"), ROLE_FILE);
  throwsCode(() => resolveRole("odd", workspace, plugin), "bad-role", 65);
});

test("the plugin's roles/_common.md exists and has no frontmatter", () => {
  const text = readFileSync(join(root, "roles/_common.md"), "utf8");
  assert.ok(text.trim().length > 0);
  assert.ok(!text.startsWith("---"));
});

test("composePrompt puts the common text first", () => {
  const role = parseRoleFile(ROLE_FILE, "/p/roles/builder.md");
  assert.equal(composePrompt("Common rules.\n", role), "Common rules.\n\nYou build one task.\n");
  assert.equal(composePrompt("Common rules.", role), "Common rules.\n\nYou build one task.\n");
});

// ---------------------------------------------------------------------------------------------
// Environment

test("workerEnv drops everything else", (t) => {
  const runTmp = join(tempDir(t), "r0001.tmp");
  const parent: NodeJS.ProcessEnv = {
    HOME: "/Users/someone",
    PATH: "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    TERM: "xterm-256color",
    USER: "someone",
    SECRET_TOKEN: "s3cr3t",
    ANTHROPIC_API_KEY: "k",
    CLAUDE_CONFIG_DIR: "/Users/someone/.claude",
    CLAUDE_CODE_RETRY_WATCHDOG: "1",
    TMPDIR: "/var/folders/xx/T/",
    GIT_DIR: "/elsewhere/.git",
    FACTORY_RUN: "r9999",
  };
  const workerClaudeDir = "/Users/someone/.config/software-factory/claude";
  const pluginRoot = "/Users/someone/.claude/plugins/cache/software-factory/0.1.0";
  const env = workerSpawnEnv(parent, {
    runTmp,
    runId: "demo.r0001",
    l: { home: "/Users/someone", pluginRoot },
    engines: ENGINES,
    control: claudeControl(workerClaudeDir, runTmp),
  });

  assert.deepEqual([...PASSED_ENV], ["HOME", "PATH", "LANG", "TERM", "USER"]);
  const expected = [...PASSED_ENV, ...CLAUDE_CONTROL_ENV, ...Object.keys(workerEnv({ runTmp }, "demo.r0001"))];
  assert.deepEqual(Object.keys(env).sort(), [...new Set(expected)].sort());
  assert.equal(env.SECRET_TOKEN, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.CLAUDE_CODE_RETRY_WATCHDOG, undefined);
  assert.equal(env.GIT_DIR, undefined);

  assert.equal(env.HOME, "/Users/someone");
  assert.equal(env.PATH, "/usr/bin:/bin");
  assert.equal(env.USER, "someone");
  assert.equal(env.CLAUDE_CONFIG_DIR, workerClaudeDir);
  assert.equal(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  assert.equal(env.DISABLE_AUTOUPDATER, "1");
  assert.equal(env.TMPDIR, runTmp);
  assert.equal(env.FACTORY_RUN, "demo.r0001");
  assert.equal(env.GIT_CONFIG_GLOBAL, join(runTmp, "gitconfig"));
});

test("workerEnv: a variable the parent lacks is left out, but USER is filled in", (t) => {
  const runTmp = join(tempDir(t), "r0002.tmp");
  const env = workerSpawnEnv(
    { HOME: "/h", PATH: "/bin" },
    { runTmp, runId: "demo.r0002", l: { home: "/h", pluginRoot: "/p" }, engines: ENGINES, control: claudeControl("/w", runTmp) },
  );
  assert.equal("LANG" in env, false);
  assert.equal("TERM" in env, false);
  assert.ok(env.USER && env.USER.length > 0);
  for (const runId of ["../x", "r0002"]) {
    const o = { runTmp, runId, l: { home: "/h", pluginRoot: "/p" }, engines: ENGINES, control: claudeControl("/w", runTmp) };
    throwsCode(() => workerSpawnEnv({ HOME: "/h" }, o), "bad-run-id", 65);
  }
});

test("workerEnv: PATH loses every entry under the plugin root or ~/.claude, a linked one included", (t) => {
  const home = tempDir(t);
  const pluginRoot = join(home, "repos/software-factory");
  mkdirSync(join(pluginRoot, "bin"), { recursive: true });
  mkdirSync(join(home, ".claude/plugins/cache/other/bin"), { recursive: true });
  symlinkSync(pluginRoot, join(home, "sf-link"));
  const PATH = [
    "/usr/bin",
    join(pluginRoot, "bin"),
    join(home, ".claude/plugins/cache/other/bin"),
    join(home, ".claude"),
    join(home, "sf-link/bin"),
    join(home, ".claudette/bin"),
    "/bin",
  ].join(":");
  const runTmp = join(tempDir(t), "r0003.tmp");
  const env = workerSpawnEnv(
    { HOME: home, PATH },
    { runTmp, runId: "demo.r0003", l: { home, pluginRoot }, engines: ENGINES, control: claudeControl("/w", runTmp) },
  );
  assert.equal(env.PATH, ["/usr/bin", join(home, ".claudette/bin"), "/bin"].join(":"));
});

test("workerEnv: an engine's control that would set one of the runner's own variables is refused", (t) => {
  const runTmp = join(tempDir(t), "r0004.tmp");
  const spawnEnv = (control: Record<string, string>): Record<string, string> =>
    workerSpawnEnv(
      { HOME: "/h", PATH: "/bin" },
      { runTmp, runId: "demo.r0004", l: { home: "/h", pluginRoot: "/p" }, engines: ENGINES, control },
    );
  // The parent has no LANG nor TERM, so only their being passed names makes them the runner's.
  const own = ["FACTORY_RUN", "TMPDIR", "HOME", "PATH", "USER", "LANG", "TERM", "CI", "GIT_DIR", "GIT_CONFIG_GLOBAL", "XDG_CACHE_HOME"];
  for (const key of own) {
    assert.throws(() => spawnEnv({ [key]: "/elsewhere" }), { code: "internal-error" }, key);
  }
  // An object's inherited names (`toString`) are no variable of the runner's.
  for (const key of ["toString", "constructor"]) assert.equal(spawnEnv({ [key]: "1" })[key], "1", key);
  assert.equal(spawnEnv({ OTHER_CONTROL: "1" }).OTHER_CONTROL, "1");
});

test("the worker's PATH loses entries under Copilot's private folders too", (t) => {
  const home = tempDir(t);
  const PATH = ["/usr/bin", join(home, ".copilot/bin"), join(home, ".agents/bin"), join(home, ".agentsx/bin"), "/bin"].join(":");
  const runTmp = join(tempDir(t), "r0003.tmp");
  const env = workerSpawnEnv(
    { HOME: home, PATH },
    { runTmp, runId: "demo.r0003", l: { home, pluginRoot: "/p" }, engines: ENGINES, control: claudeControl("/w", runTmp) },
  );
  assert.equal(env.PATH, ["/usr/bin", join(home, ".agentsx/bin"), "/bin"].join(":"));
});

// ---------------------------------------------------------------------------------------------
// The claude invocation

test("claudeArgs: the exact argv for opus/high, with no --fallback-model", () => {
  const argv = claudeArgs({ model: "opus", effort: "high", promptFile: "/c/.factory-input/role.md" });
  assert.deepEqual(argv, [
    "-p",
    "--model",
    "opus",
    "--effort",
    "high",
    "--permission-mode",
    "auto",
    "--permission-prompts",
    "none",
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--append-system-prompt-file",
    "/c/.factory-input/role.md",
    "--output-format",
    "stream-json",
    "--verbose",
    "Your brief is .factory-input/brief.md. Read it first; it is your task.",
  ]);
  assert.ok(!argv.some((a) => a.includes("fallback")));
});

test("claudeArgs: refuses a model below the floor and an unknown effort", () => {
  throwsCode(() => claudeArgs({ model: "haiku", effort: "high", promptFile: "/p" }), "model-below-floor", 65);
  throwsCode(() => claudeArgs({ model: "claude-haiku-5-5", effort: "high", promptFile: "/p" }), "model-below-floor", 65);
  for (const model of ["sonnet ", " sonnet", "sonnet\n", "opus\n", "claude-sonnet-5-5 "]) {
    throwsCode(() => claudeArgs({ model, effort: "high", promptFile: "/p" }), "model-below-floor", 65);
  }
  assert.equal(claudeArgs({ model: "sonnet", effort: "high", promptFile: "/p" })[2], "sonnet");
  assert.equal(claudeArgs({ model: "claude-sonnet-5-5", effort: "high", promptFile: "/p" })[2], "claude-sonnet-5-5");
  throwsCode(() => claudeArgs({ model: "opus", effort: "turbo", promptFile: "/p" }), "bad-effort", 65);
  assert.equal(claudeArgs({ model: "claude-fable-5", effort: "max", promptFile: "/p" })[2], "claude-fable-5");
});

// ---------------------------------------------------------------------------------------------
// Classifying the outcome

const NOW = new Date("2026-11-22T20:00:00Z");
const SESSION = "0b6c3a52-7d3e-4c1f-9a8e-2f1d5b6c7e80";
const init = JSON.stringify({ type: "system", subtype: "init", session_id: SESSION, model: "claude-opus-5-5" });
const assistant = JSON.stringify({ type: "assistant", message: { content: [] }, session_id: SESSION });

function result(fields: Record<string, unknown>): string {
  return JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "All done.",
    session_id: SESSION,
    num_turns: 7,
    total_cost_usd: 0.4321,
    duration_ms: 12000,
    ...fields,
  });
}

function rateLimit(status: string, resetsAt: number): string {
  return JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status, resetsAt, rateLimitType: "five_hour" } });
}

test("classify: exit 0 + success result → done, carrying session id, turns and cost", () => {
  const o = classify(0, [init, assistant, "not json", "", result({})], "", NOW);
  assert.deepEqual(o, { state: "done", reason: "success", sessionId: SESSION, numTurns: 7, costUsd: 0.4321 });
});

test("classify: is_error result → failed with its subtype; no result line → failed no-result", () => {
  const o = classify(1, [init, result({ is_error: true, subtype: "error_max_turns", result: "" })], "", NOW);
  assert.equal(o.state, "failed");
  assert.equal(o.reason, "error_max_turns");
  assert.equal(o.sessionId, SESSION);

  // subtype stays "success" on an error (verified Q6): the terminal reason names it instead.
  const api = classify(1, [result({ is_error: true, terminal_reason: "api_error", result: "Overloaded" })], "", NOW);
  assert.deepEqual([api.state, api.reason], ["failed", "api_error"]);

  const none = classify(1, [init, assistant], "", NOW);
  assert.deepEqual([none.state, none.reason], ["failed", "no-result"]);
  assert.equal(none.sessionId, SESSION);
  assert.deepEqual([classify(0, [], "", NOW).state, classify(0, [], "", NOW).reason], ["failed", "no-result"]);

  const exit = classify(2, [result({})], "", NOW);
  assert.deepEqual([exit.state, exit.reason], ["failed", "exit-2"]);
  const killed = classify(null, [result({})], "", NOW);
  assert.deepEqual([killed.state, killed.reason], ["failed", "killed"]);
});

test("classify: sandbox_apply in stderr → failed nested-sandbox", () => {
  const o = classify(71, [], "sandbox-exec: sandbox_apply: Operation not permitted\n", NOW);
  assert.deepEqual(o, { state: "failed", reason: "nested-sandbox" });
});

test("classify: each verified limit phrase → stopped-limit", () => {
  const phrases = [
    "You've hit your session limit · resets 3:45pm",
    "You've hit your weekly limit · resets Mon 12:00am",
    "You've hit your Opus limit · resets 3:45pm",
    "You’ve hit your 5-hour limit · resets 3pm (Europe/London)",
    "You've hit your Sonnet limit",
    "You've hit your Fable limit · resets Nov 25, 3pm",
    "You've hit your usage credit limit · out of usage credits",
    "You've hit your monthly spend limit",
    "Usage limit reached",
    "Claude AI usage limit reached|1764000000",
    "You've reached your Fable limit for this week. Switch models?",
    "You're out of usage credits",
  ];
  for (const text of phrases) {
    assert.ok(LIMIT_PATTERNS.some((p) => p.test(text)), text);
    const o = classify(1, [init, result({ is_error: true, result: text })], "", NOW);
    assert.equal(o.state, "stopped-limit", text);
    assert.equal(o.reason, "usage-limit", text);
    assert.equal(o.sessionId, SESSION);
  }
  const withTime = classify(1, [result({ is_error: true, result: "You've hit your session limit · resets 3:45pm" })], "", NOW);
  assert.match(withTime.resetsAt ?? "", /^\d{4}-\d{2}-\d{2}T15:45:00[+-]\d{2}:\d{2}$/);
  const noTime = classify(1, [result({ is_error: true, result: "Usage limit reached" })], "", NOW);
  assert.equal(noTime.resetsAt, undefined);

  // A limit phrase in a successful result is just text.
  assert.equal(classify(0, [result({ result: "Usage limit reached" })], "", NOW).state, "done");
});

test("classify: a rejected rate_limit_event with an error result → stopped-limit at its resetsAt", () => {
  const lines = [
    init,
    rateLimit("allowed_warning", 1700000000),
    rateLimit("rejected", 1764000000),
    result({ is_error: true, result: "Something" }),
  ];
  const o = classify(1, lines, "", NOW);
  assert.equal(o.state, "stopped-limit");
  assert.equal(new Date(o.resetsAt ?? "").getTime(), 1764000000 * 1000);
  assert.match(o.resetsAt ?? "", /[+-]\d{2}:\d{2}$/);
  // The structured time wins over the text's.
  const limitText = result({ is_error: true, result: "You've hit your session limit · resets 3pm" });
  const both = classify(1, [rateLimit("rejected", 1764000000), limitText], "", NOW);
  assert.equal(new Date(both.resetsAt ?? "").getTime(), 1764000000 * 1000);
  // Only the last event counts.
  const events = [rateLimit("rejected", 1764000000), rateLimit("allowed", 1764000000)];
  const later = classify(1, [...events, result({ is_error: true, result: "x" })], "", NOW);
  assert.equal(later.state, "failed");
});

test("classify: an epoch resetsAt outside Date's range is absent, and the text's time is used", () => {
  for (const epoch of [1e13, -1e13, 1e300]) {
    const bare = classify(1, [rateLimit("rejected", epoch), result({ is_error: true, result: "x" })], "", NOW);
    assert.deepEqual([bare.state, bare.resetsAt], ["stopped-limit", undefined], String(epoch));
    const text = result({ is_error: true, result: "You've hit your session limit · resets 3:45pm" });
    const fallback = classify(1, [rateLimit("rejected", epoch), text], "", NOW);
    assert.match(fallback.resetsAt ?? "", /^\d{4}-\d{2}-\d{2}T15:45:00[+-]\d{2}:\d{2}$/, String(epoch));
  }
});

test("classify: not-logged-in text → failed not-logged-in", () => {
  const text = "Not logged in · Please run /login";
  assert.ok(NOT_LOGGED_IN.test(text));
  const line = result({ is_error: true, terminal_reason: "api_error", total_cost_usd: 0, result: text });
  const o = classify(1, [init, line], "", NOW);
  assert.equal(o.state, "failed");
  assert.equal(o.reason, "not-logged-in");
});

test("classify: reasons and ids are codes, never content", () => {
  const line = result({ is_error: true, subtype: "error: see /Users/someone/secret", session_id: "a b", result: "x" });
  const o = classify(1, [line], "", NOW);
  assert.equal(o.reason, "is-error");
  assert.equal(o.sessionId, undefined);
});

// ---------------------------------------------------------------------------------------------
// Reset times

test("parseReset: epoch, local time, a named zone, and none", () => {
  const epoch = parseReset("Claude AI usage limit reached|1764000000", NOW);
  assert.equal(new Date(epoch ?? "").getTime(), 1764000000 * 1000);
  assert.match(epoch ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);

  const local = parseReset("You've hit your session limit · resets 3pm", NOW);
  assert.match(local ?? "", /^\d{4}-\d{2}-\d{2}T15:00:00[+-]\d{2}:\d{2}$/);
  const at = new Date(local ?? "");
  assert.equal(at.getHours(), 15);
  assert.equal(at.getMinutes(), 0);
  assert.ok(at.getTime() > NOW.getTime());
  assert.ok(at.getTime() <= NOW.getTime() + 24 * 3600 * 1000);

  // 20:00Z is 12:00 in Los Angeles (UTC-8 in November): the reset is three hours on, that day.
  assert.equal(parseReset("You've hit your Opus limit · resets 3pm (America/Los_Angeles)", NOW), "2026-11-22T15:00:00-08:00");
  // Already past in that zone: the next day.
  assert.equal(parseReset("resets 9:30am (America/Los_Angeles)", NOW), "2026-11-23T09:30:00-08:00");
  assert.equal(parseReset("resets 12:00am (UTC)", NOW), "2026-11-23T00:00:00+00:00");
  assert.equal(parseReset("resets 12:30pm (Asia/Kolkata) · progress saved", NOW), "2026-11-23T12:30:00+05:30");
  // A date, a weekday (2026-11-22 is a Sunday), and a date with a year.
  assert.equal(parseReset("resets Nov 25, 3:45pm (UTC)", NOW), "2026-11-25T15:45:00+00:00");
  assert.equal(parseReset("resets Mon 12:00am (UTC)", NOW), "2026-11-23T00:00:00+00:00");
  assert.equal(parseReset("resets Sun 9pm (UTC)", NOW), "2026-11-22T21:00:00+00:00");
  assert.equal(parseReset("resets Sun 9am (UTC)", NOW), "2026-11-29T09:00:00+00:00");
  assert.equal(parseReset("resets Jan 2, 2027, 3pm (UTC)", NOW), "2027-01-02T15:00:00+00:00");
  assert.equal(parseReset("resets Jan 2, 3pm (UTC)", NOW), "2027-01-02T15:00:00+00:00");

  assert.equal(parseReset("You've hit your weekly limit", NOW), undefined);
  assert.equal(parseReset("resets soon", NOW), undefined);
  assert.equal(parseReset("resets 3pm (Not/AZone)", NOW), undefined);
  assert.equal(parseReset("resets 13pm", NOW), undefined);
  assert.equal(parseReset("", NOW), undefined);
});

// ---------------------------------------------------------------------------------------------
// Run records

function record(id: string, fields: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    role: "builder",
    model: "opus",
    effort: "high",
    base: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
    branch: `factory/${id}`,
    clone: `/h/.factory-worktrees/demo/${id}`,
    startedAt: new Date().toISOString(),
    pid: process.pid,
    state: "running",
    fetched: false,
    integrity: [],
    ...fields,
  };
}

test("allocateRunId: 20 concurrent child processes get 20 distinct ids", async (t) => {
  const runsDir = join(tempDir(t), "runs");
  const statusModule = join(root, "src/run/status.ts");
  const script = [
    `import { allocateRunId } from ${JSON.stringify(statusModule)};`,
    "process.stdout.write(allocateRunId(process.argv[1]));",
  ].join("\n");
  const children = Array.from({ length: 20 }, () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, runsDir], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    return once(child, "exit").then(([code]) => ({ code, out }));
  });
  const results = await Promise.all(children);
  for (const r of results) assert.equal(r.code, 0);
  const ids = results.map((r) => r.out).sort();
  assert.deepEqual(ids, Array.from({ length: 20 }, (_, i) => `r${String(i + 1).padStart(4, "0")}`));
  assert.deepEqual(readdirSync(runsDir).sort(), ids);
});

test("allocateRunId: takes the number after the highest, and skips a taken one", (t) => {
  const runsDir = join(tempDir(t), "runs");
  assert.equal(allocateRunId(runsDir), "r0001");
  mkdirSync(join(runsDir, "r0041"));
  mkdirSync(join(runsDir, "notes"));
  assert.equal(allocateRunId(runsDir), "r0042");
  mkdirSync(join(runsDir, "r9999"));
  assert.equal(allocateRunId(runsDir), "r10000");
});

test("writeStatus writes one status line and parseable run.json", (t) => {
  const runDir = tempDir(t);
  const r = record("r0012");
  writeStatus(runDir, r);
  assert.equal(readFileSync(join(runDir, "status"), "utf8"), `running builder ${process.pid} -\n`);
  assert.deepEqual(readRun(runDir), r);

  const resetsAt = "2026-11-22T23:00:00-08:00";
  const stopped = record("r0012", { state: "stopped-limit", role: "verifier", resetsAt, reason: "usage-limit" });
  writeStatus(runDir, stopped);
  assert.equal(readFileSync(join(runDir, "status"), "utf8"), `stopped-limit verifier ${process.pid} ${resetsAt}\n`);
  assert.deepEqual(JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")), stopped);
  assert.deepEqual(readdirSync(runDir).sort(), ["run.json", "status"]);

  writeFileSync(join(runDir, "run.json"), "{ not json");
  throwsCode(() => readRun(runDir), "bad-run-record", 1);
  writeFileSync(join(runDir, "run.json"), JSON.stringify({ id: "r1", state: "sleeping" }));
  throwsCode(() => readRun(runDir), "bad-run-record", 1);
  for (const pid of [0, -1, 1.5]) {
    writeFileSync(join(runDir, "run.json"), JSON.stringify(record("r0012", { pid })));
    throwsCode(() => readRun(runDir), "bad-run-record", 1);
  }
});

test("pidAlive: only a positive integer pid can be alive", () => {
  assert.equal(pidAlive(process.pid), true);
  // kill(0) and kill(-1) would signal a whole process group, and both succeed.
  assert.equal(pidAlive(0), false);
  assert.equal(pidAlive(-1), false);
  assert.equal(pidAlive(1.5), false);
});

test("liveRuns skips a running record whose pid is dead", (t) => {
  const runsDir = tempDir(t);
  const write = (r: RunRecord): void => {
    mkdirSync(join(runsDir, r.id));
    writeStatus(join(runsDir, r.id), r);
  };
  write(record("r0001", { pid: 111 }));
  write(record("r0002", { pid: 222 }));
  write(record("r0003", { pid: 333, state: "done" }));
  mkdirSync(join(runsDir, "r0004")); // just allocated, no record yet
  mkdirSync(join(runsDir, ".lock-not-a-run"));
  const live = liveRuns(runsDir, (r) => r.pid !== 222);
  assert.deepEqual(live.map((r) => r.id), ["r0001"]);

  // The default liveness check: this process is alive, and a pid past the system's range is not.
  write(record("r0005", { pid: process.pid }));
  write(record("r0006", { pid: 99999999 }));
  assert.deepEqual(liveRuns(runsDir).map((r) => r.id), ["r0005"]);
  assert.deepEqual(liveRuns(join(runsDir, "missing")), []);
  assert.ok(existsSync(join(runsDir, "r0004")));
});

test("workerStatusOf: DONE_WITH_CONCERNS is not read as DONE; no report → missing", () => {
  assert.equal(workerStatusOf("STATUS: DONE_WITH_CONCERNS\n\nDetails."), "DONE_WITH_CONCERNS");
  assert.equal(workerStatusOf("STATUS: DONE\n"), "DONE");
  assert.equal(workerStatusOf("# Report\r\nSTATUS: BLOCKED\r\nSTATUS: DONE\r\n"), "BLOCKED");
  assert.equal(workerStatusOf("Intro\nSTATUS: NEEDS_CONTEXT — two questions\n"), "NEEDS_CONTEXT");
  assert.equal(workerStatusOf("STATUS: DONE_WITH_TYPO\n"), "missing");
  assert.equal(workerStatusOf("  STATUS: DONE\n"), "missing");
  assert.equal(workerStatusOf(""), "missing");
  assert.equal(workerStatusOf(undefined), "missing");
});

// ---------------------------------------------------------------------------------------------
// The integrity check's comparison

function snap(fields: Partial<Snapshot> = {}): Snapshot {
  return {
    head: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
    symbolicRef: "refs/heads/main",
    status: "",
    git: { ".git/config": "file:644:c0" },
    files: { "factory.md": "file:644:f0" },
    workerConfig: {},
    workerConfigCapped: false,
    ...fields,
  };
}

test("compare: the main checkout's HEAD, branch and status are the owner's (mainCheckoutChanged), never an integrity entry", () => {
  const before = snap();
  const moved = snap({ head: "0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e", status: "?? new.txt\n" });
  assert.deepEqual(compare(before, moved), []);
  assert.equal(mainCheckoutChanged(before, moved), true);
  assert.equal(mainCheckoutChanged(before, snap({ symbolicRef: "" })), true);
  assert.equal(mainCheckoutChanged(before, snap({ status: " M README.md\n" })), true);
  assert.equal(mainCheckoutChanged(before, snap()), false);
  // Its git config and hooks still count.
  const hooked = snap({ git: { ".git/config": "file:644:c0", ".git/hooks/pre-commit": "file:755:h0" } });
  assert.deepEqual(compare(before, hooked), ["main-checkout-changed:.git/hooks/pre-commit"]);
  assert.equal(mainCheckoutChanged(before, hooked), false);
});

// ---------------------------------------------------------------------------------------------
// The plugin's version

test("pluginVersion: the version in .claude-plugin/plugin.json", (t) => {
  const manifest = JSON.parse(readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8")) as { version: string };
  assert.equal(pluginVersion(root), manifest.version);

  const plugin = tempDir(t);
  mkdirSync(join(plugin, ".claude-plugin"));
  const write = (text: string): void => writeFileSync(join(plugin, ".claude-plugin/plugin.json"), text);
  write('{"name": "software-factory", "version": "9.8.7"}\n');
  assert.equal(pluginVersion(plugin), "9.8.7");
  write('{"version": "0.0.0"}');
  assert.equal(pluginVersion(plugin), "0.0.0");
  write('{"version": "10.20.30"}');
  assert.equal(pluginVersion(plugin), "10.20.30");
  const notSemver = ["1.2", "1.2.3.4", "v1.2.3", "1.2.3-beta", "1.2.3+build", "01.2.3", "1.02.3", "1.2.03"];
  for (const version of [...notSemver, " 1.2.3", "1.2.3\n", "a.b.c"]) {
    write(JSON.stringify({ version }));
    throwsCode(() => pluginVersion(plugin), "bad-plugin-manifest", 65);
  }
  for (const text of ['{"name": "software-factory"}', '{"version": ""}', '{"version": 1}', "[]", "null", "{"]) {
    write(text);
    throwsCode(() => pluginVersion(plugin), "bad-plugin-manifest", 65);
  }
  throwsCode(() => pluginVersion(tempDir(t)), "bad-plugin-manifest", 65);
});
