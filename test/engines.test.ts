import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { EFFORTS } from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { layout, realpathLoose } from "../src/lib/paths.ts";
import type { Layout } from "../src/lib/paths.ts";
import { claudeArgs, claudeEngine, classify } from "../src/engines/claude.ts";
import { copilotEngine, copilotReady, copilotTokenFile, readCopilotToken, VERIFIED_COPILOT } from "../src/engines/copilot.ts";
import type { Engine, EngineRun, EngineSandbox } from "../src/engines/engine.ts";
import { ENGINES, engineNamed, profileRules } from "../src/engines/index.ts";
import { closedFoldersOf } from "../src/run/env.ts";
import { sbplString } from "../src/run/profile.ts";
import { factory, runIn, SYNTHETIC_TOKEN, writeToken } from "./helpers/factory.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import { tempDir } from "./helpers/tmp.ts";

const NOW = new Date("2026-11-29T12:00:00Z");

test("the registry holds claude and copilot, once each, and any other name is unknown-engine", () => {
  assert.deepEqual(
    ENGINES.map((e) => e.name),
    ["claude", "copilot"],
  );
  assert.equal(new Set(ENGINES.map((e) => e.name)).size, ENGINES.length);
  assert.equal(engineNamed("claude"), ENGINES[0]);
  assert.equal(engineNamed("copilot"), copilotEngine);
  assert.throws(() => engineNamed("nope"), {
    code: "unknown-engine",
    exitCode: 65,
    message: "no engine named nope; the engines are claude, copilot",
  });
});

test("the Claude engine gives 0.2.0's values", () => {
  const l = layout({ HOME: "/h" });
  const c: Effective = {
    values: new Map(),
    renamed: [],
    renamedKeys: [],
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

test("closedFoldersOf: Claude's private folders, not its prefix entry", () => {
  assert.deepEqual(closedFoldersOf("/h", [claudeEngine]), ["/h/.claude", "/h/Library/Caches/claude-cli-nodejs"]);
});

test("claudeEngine's CLAUDE_CODE_TMPDIR is the run's temp folder realpathed, through a link", (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, "real"));
  symlinkSync(join(dir, "real"), join(dir, "link"));
  const runTmp = join(dir, "link/r0001.tmp");
  const r: EngineRun = { modelId: "opus", effort: "high", clone: "/w/c", runTmp, roleFile: "/w/c/role.md", sessionId: "s" };
  const tmp = claudeEngine.controlEnv(r, layout({ HOME: "/h" })).CLAUDE_CODE_TMPDIR;
  assert.equal(tmp, join(realpathSync(join(dir, "real")), "r0001.tmp"));
  assert.notEqual(tmp, runTmp);
});

const RUN: EngineRun = {
  modelId: "opus",
  effort: "high",
  clone: "/h/.factory-worktrees/demo/r0001",
  runTmp: "/h/.factory-worktrees/demo/r0001.tmp",
  roleFile: "/h/.factory-worktrees/demo/r0001/.factory-input/role.md",
  sessionId: "s",
};

const OTHER_SANDBOX: EngineSandbox = {
  writable: ["/h/.other-write"],
  allowBack: ["/h/.other-back"],
  readOnly: { literals: [], subpaths: [], except: [] },
  denied: ["/h/.other-denied"],
};

/** An engine of its own: its own places, programs and sandbox, nothing of Claude's. */
const other: Engine = {
  ...claudeEngine,
  name: "other",
  execPatterns: ["/other$"],
  ownerPrivate: (home) => [join(home, ".other")],
  sandbox: () => OTHER_SANDBOX,
};

test("profileRules: the run's engine's allowances, every engine's private places, the others' programs", () => {
  const l = layout({ HOME: "/h" });
  const rules = profileRules(claudeEngine, RUN, l, [claudeEngine, other]);
  assert.ok(rules.ownerPrivate.includes("/h/.claude"), rules.ownerPrivate.join("\n"));
  assert.ok(rules.ownerPrivate.includes("/h/.other"), rules.ownerPrivate.join("\n"));
  assert.deepEqual(rules.execDenied, ["/other$"]);
  assert.deepEqual(rules.sandbox, claudeEngine.sandbox(RUN, l));
  // "Other" is by name: a copy of the run's engine is not another engine.
  assert.deepEqual(profileRules({ ...claudeEngine }, RUN, l, [claudeEngine, other]).execDenied, ["/other$"]);
  // The other way round: the run's engine's own sandbox, never the registry's first.
  const reverse = profileRules(other, RUN, l, [claudeEngine, other]);
  assert.deepEqual(reverse.sandbox, OTHER_SANDBOX);
  assert.deepEqual(reverse.execDenied, claudeEngine.execPatterns);
});

test("profileRules: the real registry gives a Claude worker Copilot's places and program", () => {
  const l = layout({ HOME: "/h" });
  const rules = profileRules(claudeEngine, RUN, l);
  for (const place of copilotEngine.ownerPrivate("/h")) assert.ok(rules.ownerPrivate.includes(place), place);
  assert.deepEqual(rules.execDenied, ["/copilot$"]);
});

test("profileRules: refuses a registry without the run's engine once, or with a name twice", () => {
  const l = layout({ HOME: "/h" });
  for (const engines of [[], [other], [claudeEngine, claudeEngine], [claudeEngine, other, { ...other }]]) {
    assert.throws(() => profileRules(claudeEngine, RUN, l, engines), { code: "internal-error" }, engines.map((e) => e.name).join(","));
  }
});

test("profileRules: refuses an engine whose allowBack reaches another engine's private places or its own denied", () => {
  const l = layout({ HOME: "/h" });
  const leaky = (allowBack: string[], denied: string[] = []): Engine => ({
    ...other,
    sandbox: () => ({ ...OTHER_SANDBOX, allowBack, denied }),
  });
  for (const allowBack of [["/h/.copilot/session-state"], ["/h/.agents"], ["/h"], ["/h/.claude.json.backup"], ["/h/.claude/x"]]) {
    assert.throws(() => profileRules(leaky(allowBack), RUN, l, [claudeEngine, copilotEngine, leaky(allowBack)]), {
      code: "internal-error",
    }, allowBack[0]);
  }
  assert.throws(() => profileRules(leaky(["/h/.own-denied/x"], ["/h/.own-denied"]), RUN, l, [claudeEngine, leaky([])]), {
    code: "internal-error",
  });
  // Another engine's prefix entry alone (`~/.x.json*`): an allowBack of the folder that holds it undoes it.
  const prefixOnly: Engine = { ...claudeEngine, name: "prefix-only", execPatterns: [], ownerPrivate: (h) => [join(h, ".x.json*")] };
  assert.throws(() => profileRules(leaky(["/h"]), RUN, l, [leaky(["/h"]), prefixOnly]), { code: "internal-error" });
  assert.doesNotThrow(() => profileRules(leaky(["/h/.y"]), RUN, l, [leaky(["/h/.y"]), prefixOnly]));
  // Its own private places are its own: Claude's log folder sits in Claude's cache.
  assert.doesNotThrow(() => profileRules(claudeEngine, RUN, l));
  assert.doesNotThrow(() => profileRules(leaky(["/h/.other/back"]), RUN, l, [claudeEngine, leaky([])]));
});

test("a dry run's profile holds every engine of io.engines: the other's program and private place", async (t) => {
  const f = factory(t, { commit: { path: "greeting.txt", content: "hello\n" } });
  const r = await runIn(f, "builder", ["--dry-run"], { engines: [claudeEngine, other] });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.includes('(regex #"/other$")'), r.stdout);
  assert.ok(r.stdout.includes(`(subpath ${sbplString(join(realpathLoose(f.home), ".other"))})`), r.stdout);
  assert.ok(!r.stdout.includes('(regex #"/copilot$")'), "the registry is io.engines, not ENGINES");
});

// ---------------------------------------------------------------------------------------------
// Copilot

const NO_PROGRAM = { state: "no-program", why: "no executable copilot on the workers' PATH" };

test("ready: the program on the workers' PATH, then the token file, never its text", (t) => {
  const home = tempDir(t);
  const l = layout({ HOME: home });
  const bin = tempDir(t);
  const named = join(bin, "copilot");
  assert.deepEqual(copilotReady(l, { PATH: bin }), NO_PROGRAM, "nothing on PATH");
  assert.deepEqual(copilotReady(l, {}), NO_PROGRAM, "no PATH");
  symlinkSync(join(bin, "nowhere"), named);
  assert.deepEqual(copilotReady(l, { PATH: bin }), NO_PROGRAM, "a dangling link");
  rmSync(named);
  mkdirSync(named);
  assert.deepEqual(copilotReady(l, { PATH: bin }), NO_PROGRAM, "a folder");
  const flat = tempDir(t);
  writeFileSync(join(flat, "copilot"), "#!/bin/sh\n", { mode: 0o644 });
  assert.deepEqual(copilotReady(l, { PATH: flat }), NO_PROGRAM, "a file that can't run");
  const standIn = installStandIn(t, "copilot", {});
  // A relative entry never counts, even when it names a folder holding copilot.
  assert.deepEqual(copilotReady(l, { PATH: relative(process.cwd(), standIn) }), NO_PROGRAM, "a relative entry");
  const env = { PATH: `${bin}:${flat}:${standIn}` };
  const file = copilotTokenFile(l);
  assert.equal(file, join(l.configRoot, "copilot/token"));
  assert.deepEqual(copilotReady(l, env), { state: "missing", why: `no token file at ${file}` });

  const unusable = (setUp: () => void, why: string, what: string): void => {
    rmSync(file, { recursive: true, force: true });
    setUp();
    const r = copilotReady(l, env);
    assert.deepEqual(r, { state: "unusable", why }, what);
    assert.ok(!r.why.includes(SYNTHETIC_TOKEN), what);
  };
  const text = (body: string, mode = 0o600) => (): void => void writeToken(home, body, mode);
  unusable(() => {
    const good = join(home, "elsewhere/token");
    mkdirSync(dirname(good), { recursive: true });
    writeFileSync(good, `${SYNTHETIC_TOKEN}\n`, { mode: 0o600 });
    mkdirSync(dirname(file), { recursive: true });
    symlinkSync(good, file);
  }, "the token file is a link", "a link to a good file");
  unusable(() => mkdirSync(file, { recursive: true }), "the token file is not a regular file", "a folder");
  unusable(() => {
    mkdirSync(dirname(file), { recursive: true });
    assert.equal(spawnSync("mkfifo", ["-m", "600", file]).status, 0);
  }, "the token file is not a regular file", "a FIFO");
  unusable(text(`${SYNTHETIC_TOKEN}\n`, 0o640), "the token file can be read by others (mode 0640): chmod 600 it", "0640");
  unusable(text(`${SYNTHETIC_TOKEN}\n`, 0o604), "the token file can be read by others (mode 0604): chmod 600 it", "0604");
  unusable(text(`${SYNTHETIC_TOKEN}\n`, 0o644), "the token file can be read by others (mode 0644): chmod 600 it", "0644");
  unusable(text(`${SYNTHETIC_TOKEN}\n`, 0o200), "the token file can't be read (EACCES)", "0200");
  unusable(text(""), "the token file is empty", "an empty file");
  unusable(text("\n"), "the token file is empty", "a lone line ending");
  unusable(text("a\nb\n"), "the token file has more than one line", "two lines");
  unusable(text(`${SYNTHETIC_TOKEN}\n\n`), "the token file has more than one line", "two line endings");
  unusable(text(`${SYNTHETIC_TOKEN}\r`), "the token file has more than one line", "a lone carriage return");
  const notFine = "the token file doesn't hold a fine-grained token (github_pat_…)";
  for (const prefix of ["ghp_", "gho_"]) unusable(text(`${prefix}${"0".repeat(36)}\n`), notFine, prefix);
  unusable(text(` ${SYNTHETIC_TOKEN}\n`), notFine, "a leading space");
  unusable(text("x".repeat(5000)), "the token file is larger than 4 KiB", "5000 bytes");
  unusable(text(`${SYNTHETIC_TOKEN}${"0".repeat(5000)}`), "the token file is larger than 4 KiB", "a long token");

  for (const body of [`${SYNTHETIC_TOKEN}\n`, SYNTHETIC_TOKEN, `${SYNTHETIC_TOKEN}\r\n`]) {
    rmSync(file, { recursive: true, force: true });
    writeToken(home, body);
    assert.deepEqual(copilotReady(l, env), { state: "ok", why: "" }, JSON.stringify(body));
    assert.deepEqual(readCopilotToken(l), { token: SYNTHETIC_TOKEN }, JSON.stringify(body));
  }
  // The program comes first: a good token with no program is no-program.
  assert.deepEqual(copilotReady(l, { PATH: bin }), NO_PROGRAM);
  // A program found through a link is the program.
  const linked = tempDir(t);
  symlinkSync(join(standIn, "copilot"), join(linked, "copilot"));
  assert.deepEqual(copilotReady(l, { PATH: linked }), { state: "ok", why: "" });
});

test("the token reader refuses a token file that isn't the reader's own, by its uid", (t) => {
  const home = tempDir(t);
  const l = layout({ HOME: home });
  writeToken(home);
  const uid = process.getuid?.() ?? 0;
  assert.deepEqual(readCopilotToken(l, () => uid + 1), { state: "unusable", why: "the token file is not yours" });
  assert.deepEqual(readCopilotToken(l, () => uid), { token: SYNTHETIC_TOKEN });
});

test("ready spawns nothing: the program on PATH is looked at, never started", (t) => {
  const home = tempDir(t);
  const l = layout({ HOME: home });
  const marker = join(tempDir(t), "spawned");
  const bin = installStandIn(t, "copilot", { shell: `touch '${marker}'` });
  writeToken(home);
  assert.deepEqual(copilotReady(l, { PATH: bin }), { state: "ok", why: "" });
  assert.equal(existsSync(marker), false, "ready started copilot");
  // The positive control: the same stand-in, started, touches the marker.
  const ran = spawnSync(join(bin, "copilot"), ["-p", "x"], { cwd: tempDir(t), encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(existsSync(marker), true);
});

function effective(l: Layout, values: [string, { value: string; source: string }][]): Effective {
  return {
    values: new Map(values),
    renamed: [],
    renamedKeys: [],
    workspace: "/w",
    home: l.home,
    factoriesRoot: l.factoriesRoot,
    worktreesRoot: l.worktreesRoot,
  };
}

test("the Copilot table: the profile's line only, of the model's family", () => {
  const l = layout({ HOME: "/h" });
  const line = (source: string): Effective =>
    effective(l, [["engines.copilot.models.opus", { value: "claude-opus-4.5", source }]]);
  assert.equal(copilotEngine.modelId(line("profile"), "opus"), "claude-opus-4.5");
  assert.equal(copilotEngine.modelId(line("profile"), "claude-opus-5-5"), undefined);
  assert.equal(copilotEngine.modelId(line("profile"), "sonnet"), undefined);
  for (const source of ["project", "defaults", "stage:building@profile"]) {
    assert.equal(copilotEngine.modelId(line(source), "opus"), undefined, source);
  }
  assert.equal(copilotEngine.floorHolds("opus", "claude-opus-4.5"), true);
  assert.equal(copilotEngine.floorHolds("sonnet", "claude-sonnet-4.5"), true);
  assert.equal(copilotEngine.floorHolds("claude-fable-5", "claude-fable-1.2"), true);
  assert.equal(copilotEngine.floorHolds("opus", "claude-sonnet-4.5"), false);
  assert.equal(copilotEngine.floorHolds("opus", "auto"), false);
  assert.equal(copilotEngine.floorHolds("sonnet", "gpt-5"), false);
  assert.equal(copilotEngine.floorHolds("sonnet", "claude-haiku-4.5"), false);
  assert.equal(copilotEngine.floorHolds("haiku", "claude-haiku-4.5"), false);
  assert.equal(copilotEngine.floorHolds("opus", "claude-opus-"), false);
  assert.equal(copilotEngine.effortsFor("claude-opus-4.5"), undefined);
});

test("VERIFIED_COPILOT is the version docs/verified-cli.md's Copilot part names as verified", () => {
  const doc = readFileSync(join(import.meta.dirname, "../docs/verified-cli.md"), "utf8");
  const title = "# What this Copilot CLI version does, verified\n";
  assert.ok(doc.includes(title), "the Copilot part's title");
  const part = doc.slice(doc.indexOf(title));
  const header = part.split("\n").slice(0, 4).join("\n");
  const named = /\*\*(\d+\.\d+\.\d+) is the verified version\*\* \(`VERIFIED_COPILOT`\)/.exec(header)?.[1];
  assert.equal(named, VERIFIED_COPILOT);
  assert.equal(copilotEngine.verifiedVersion, VERIFIED_COPILOT);
  const headings = part.split("\n").filter((line) => /^## C\d+\. /.test(line)).map((line) => /^## (C\d+)\./.exec(line)?.[1]);
  assert.deepEqual(headings, Array.from({ length: 16 }, (_, i) => `C${i + 1}`));
  for (const h of ["## How the Copilot probes ran", "## Copilot consequences, by task"]) {
    assert.ok(part.split("\n").includes(h), h);
  }
  assert.ok(!doc.includes("github_pat_"), "no token prefix anywhere in the file");
  assert.ok(!/gh[pousr]_/.test(doc), "no gh?_ token prefix anywhere in the file");
  assert.ok(!doc.includes("/Users/"), "no real home path anywhere in the file");
});

test("Copilot's probe-free members", () => {
  const l = layout({ HOME: "/h" });
  assert.deepEqual(
    [copilotEngine.name, copilotEngine.command, copilotEngine.title, copilotEngine.verifiedVersion, copilotEngine.modelTable],
    ["copilot", "copilot", "GitHub Copilot CLI", VERIFIED_COPILOT, true],
  );
  assert.deepEqual(copilotEngine.ownerPrivate("/h"), ["/h/.copilot", "/h/Library/Caches/copilot", "/h/.config/github-copilot", "/h/.agents"]);
  assert.deepEqual(copilotEngine.execPatterns, ["/copilot$"]);
  assert.deepEqual([copilotEngine.secretEnv, copilotEngine.setupLines(l, {}, {})], [[], []]);
  assert.equal(copilotEngine.workersFolder(l), undefined);
  assert.equal(copilotEngine.ready, copilotReady);
});

test("Copilot can't run before the probes", () => {
  const l = layout({ HOME: "/h" });
  const unbuilt = { code: "engine-unbuilt", exitCode: 65, message: "Copilot runs wait for the probes (spec 10.6)" };
  assert.throws(() => copilotEngine.args(RUN), unbuilt, "args");
  assert.throws(() => copilotEngine.stage(RUN, "p"), unbuilt, "stage");
  assert.throws(() => copilotEngine.sandbox(RUN, l), unbuilt, "sandbox");
  assert.throws(() => copilotEngine.controlEnv(RUN, l), unbuilt, "controlEnv");
  assert.throws(() => copilotEngine.checkEnv(l, {}), unbuilt, "checkEnv");
  assert.throws(() => copilotEngine.classify({ exit: 0, log: [], stderr: "", now: NOW, modelId: "x" }), unbuilt, "classify");
  assert.throws(() => copilotEngine.scrub(RUN), unbuilt, "scrub");
});
