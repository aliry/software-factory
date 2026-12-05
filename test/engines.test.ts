import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { EFFORTS } from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { layout, realpathLoose } from "../src/lib/paths.ts";
import type { Layout } from "../src/lib/paths.ts";
import { claudeArgs, claudeEngine, classify } from "../src/engines/claude.ts";
import {
  classifyCopilot,
  COPILOT_LIMIT_PATTERNS,
  COPILOT_ROLE_PROMPT,
  copilotArgs,
  copilotCache,
  copilotCheckEnv,
  copilotControlEnv,
  copilotEngine,
  copilotHome,
  copilotLoginStep,
  copilotReady,
  copilotSettings,
  copilotSandbox,
  copilotStage,
  copilotTokenFile,
  COPILOT_READ_ONLY_STAGING,
  COPILOT_USAGE_FILE,
  LOGIN_ROUTE,
  PROMPT_ROUTE,
  readCopilotToken,
  VERIFIED_COPILOT,
} from "../src/engines/copilot.ts";
import { BUDGET_UNITS } from "../src/engines/engine.ts";
import type { Engine, EngineRun, EngineSandbox, LoginStep } from "../src/engines/engine.ts";
import { ENGINES, engineNamed, profileRules } from "../src/engines/index.ts";
import { parseReset } from "../src/engines/reset.ts";
import { closedFoldersOf, PASSED_ENV, workerSpawnEnv } from "../src/run/env.ts";
import { sbplString, workerEnv } from "../src/run/profile.ts";
import { factory, runIn, SYNTHETIC_TOKEN, writeToken } from "./helpers/factory.ts";
import { copilotRules } from "./helpers/rules.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import { NOT_LOGGED_IN_STDERR } from "./helpers/stand-in-copilot.ts";
import { tempDir } from "./helpers/tmp.ts";
import { PROPOSED_ARGS, SETTINGS, STORED_ROUTE } from "./probes/copilot-probes.ts";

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
    ceilings: new Map(),
    layers: { defaults: { source: "defaults", entries: new Map() }, profile: undefined, project: { source: "project", entries: new Map() } },
    workspace: "/w",
    home: l.home,
    factoriesRoot: l.factoriesRoot,
    worktreesRoot: l.worktreesRoot,
    pluginRoot: l.pluginRoot,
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
  assert.deepEqual(rules.execDenied, copilotEngine.execPatterns);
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

test("profileRules: refuses a readOnly.except inside another engine's private places or denied", () => {
  const l = layout({ HOME: "/h" });
  const excepting = (except: string[]): Engine => ({
    ...other,
    sandbox: () => ({ ...OTHER_SANDBOX, allowBack: [], readOnly: { literals: ["/h/.ro"], subpaths: [], except } }),
  });
  for (const except of [["/h/.copilot/x"], ["/h/.claude"], ["/h/.claude.json.lock"], ["/h/Library/Keychains/login.keychain-db"]]) {
    const engine = excepting(except);
    assert.throws(() => profileRules(engine, RUN, l, [claudeEngine, copilotEngine, engine]), { code: "internal-error" }, except[0]);
  }
  assert.doesNotThrow(() => profileRules(excepting(["/h/.ro/state"]), RUN, l, [claudeEngine, copilotEngine, excepting([])]));
  // Another engine's denied, from its own sandbox: Copilot's Keychains, undone by a Claude-like allowBack.
  const keychains: Engine = { ...other, sandbox: () => ({ ...OTHER_SANDBOX, allowBack: ["/h/Library/Keychains"] }) };
  assert.throws(() => profileRules(keychains, RUN, l, [copilotEngine, keychains]), { code: "internal-error" });
});

test("profileRules: refuses an allowBack or except in the factory's config folder outside the engine's own workers' folder", () => {
  const l = layout({ HOME: "/h" });
  const token = copilotTokenFile(l);
  const placed = (allowBack: string[], except: string[] = []): Engine => ({
    ...other,
    workersFolder: () => undefined,
    sandbox: () => ({ ...OTHER_SANDBOX, allowBack, readOnly: { literals: [], subpaths: [], except } }),
  });
  for (const [allowBack, except] of [
    [[token], []],
    [[], [token]],
    [["/h/.config/software-factory/copilot"], []],
    [["/h/.config/software-factory"], []],
    [["/h/.config"], []],
    [[], ["/h/.config/software-factory/profile.md"]],
    [[l.workerClaudeDir], []],
  ] as const) {
    const engine = placed([...allowBack], [...except]);
    assert.throws(() => profileRules(engine, RUN, l, [claudeEngine, copilotEngine, engine]), { code: "internal-error" }, [...allowBack, ...except].join());
  }
  // The engine's own workers' folder is its own: Claude's.
  assert.doesNotThrow(() => profileRules(claudeEngine, RUN, l));
  const ownFolder: Engine = { ...placed([join(l.configRoot, "other/x")]), workersFolder: () => ({ dir: join(l.configRoot, "other") }) };
  assert.doesNotThrow(() => profileRules(ownFolder, RUN, l, [claudeEngine, copilotEngine, ownFolder]));
  // A workers' folder that holds the token gives no way to it.
  const wide: Engine = { ...placed([token]), workersFolder: () => ({ dir: l.configRoot }) };
  assert.throws(() => profileRules(wide, RUN, l, [claudeEngine, copilotEngine, wide]), { code: "internal-error" });
});

test("profileRules: compares places in any case, as the sandbox does", () => {
  const l = layout({ HOME: "/h" });
  const cased = (allowBack: string[], except: string[] = []): Engine => ({
    ...other,
    sandbox: () => ({ ...OTHER_SANDBOX, allowBack, readOnly: { literals: [], subpaths: [], except } }),
  });
  for (const [allowBack, except] of [
    [["/h/.COPILOT/x"], []],
    [["/h/.Claude.JSON.backup"], []],
    [[], ["/h/library/keychains/x"]],
    [["/h/.Config/Software-Factory/Copilot/token"], []],
    // Unicode folding, as the sandbox's: a long s is an s, ß is ss, and so is the capital ẞ (which lower-cases to ß).
    [["/h/.config/ſoftware-factory/copilot/token"], []],
    [[], ["/h/Library/Keychainſ/x"]],
    [["/h/.ßh/id_ed25519"], []],
    [["/h/.ẞh/id_ed25519"], []],
    [["/h/.zsh_seẞions"], []],
  ] as const) {
    const engine = cased([...allowBack], [...except]);
    assert.throws(() => profileRules(engine, RUN, l, [claudeEngine, copilotEngine, engine]), { code: "internal-error" }, [...allowBack, ...except].join());
  }
});

test("profileRules: refuses an allowBack into a place every worker is denied, by its group", () => {
  const l = layout({ HOME: "/h" });
  const back = (allowBack: string[]): Engine => ({ ...other, sandbox: () => ({ ...OTHER_SANDBOX, allowBack }) });
  const places = { workspace: "/w/space", codeRoot: "/c/code" };
  for (const allowBack of [
    ["/h/factories/x"],
    ["/h/.factory-worktrees/other/r0002"],
    ["/w/space/notes"],
    ["/c/code/src"],
    [join(l.pluginRoot, "roles")],
    ["/h/.ssh/x"],
    ["/h/.gitconfig"],
    ["/h/.config/gh"],
    ["/h/.netrc"],
    ["/h/.docker/config.json"],
  ]) {
    const engine = back(allowBack);
    assert.throws(() => profileRules(engine, RUN, l, [claudeEngine, engine], places), { code: "internal-error" }, allowBack[0]);
  }
  // The run's own clone and temp are in the worktrees folder, and its own.
  for (const allowBack of [[join(RUN.clone, "x")], [join(RUN.runTmp, "x")]]) {
    const engine = back(allowBack);
    assert.doesNotThrow(() => profileRules(engine, RUN, l, [claudeEngine, engine], places), allowBack[0]);
  }
  // Without the places, the workspace and code root aren't known.
  const outside = back(["/w/space/notes"]);
  assert.doesNotThrow(() => profileRules(outside, RUN, l, [claudeEngine, outside]));
  assert.doesNotThrow(() => profileRules(claudeEngine, RUN, l, ENGINES, places));
  assert.doesNotThrow(() => profileRules(copilotEngine, RUN, l, ENGINES, places));
});

test("a dry run's profile holds every engine of io.engines: the other's program and private place", async (t) => {
  const f = factory(t, { commit: { path: "greeting.txt", content: "hello\n" } });
  // Named copilot, for the defaults set engines.copilot.fable, and a registry without that name refuses it.
  const r = await runIn(f, "builder", ["--dry-run"], { engines: [claudeEngine, { ...other, name: "copilot" }] });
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
  // The positive control: the same stand-in, started (and logged in), touches the marker.
  const copilotHomeDir = tempDir(t);
  writeFileSync(join(copilotHomeDir, "config.json"), "{}\n");
  const ran = spawnSync(join(bin, "copilot"), ["-p", "x"], { cwd: tempDir(t), env: { PATH: "/usr/bin:/bin", COPILOT_HOME: copilotHomeDir }, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(existsSync(marker), true);
});

function effective(l: Layout, values: [string, { value: string; source: string }][]): Effective {
  return {
    values: new Map(values),
    renamed: [],
    renamedKeys: [],
    ceilings: new Map(),
    layers: { defaults: { source: "defaults", entries: new Map() }, profile: undefined, project: { source: "project", entries: new Map() } },
    workspace: "/w",
    home: l.home,
    factoriesRoot: l.factoriesRoot,
    worktreesRoot: l.worktreesRoot,
    pluginRoot: l.pluginRoot,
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
  assert.deepEqual(headings, [...Array.from({ length: 17 }, (_, i) => `C${i + 1}`), "C21", "C22"]);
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
  assert.deepEqual([copilotEngine.secretEnv, copilotEngine.setupLines(l, {}, {})], [[], []]);
  assert.equal(copilotEngine.workersFolder(l), undefined);
  assert.equal(copilotEngine.ready, copilotReady);
});

test("copilotEngine's exec patterns: the real paths C11 found, an npm loader's, not a look-alike", () => {
  const denied = (path: string): boolean => copilotEngine.execPatterns.some((pattern) => new RegExp(pattern).test(path));
  // Verified C11: the Homebrew cask's link and the real binary it points to.
  for (const path of ["/opt/homebrew/bin/copilot", "/opt/homebrew/Caskroom/copilot-cli/1.0.70/copilot"]) {
    assert.ok(denied(path), path);
  }
  // Not seen (C11): an npm install, whose `copilot` links to a loader script in the package.
  assert.ok(denied("/usr/local/lib/node_modules/@github/copilot/npm-loader.js"));
  assert.ok(denied("/Users/someone/.nvm/versions/node/v24.0.0/lib/node_modules/@github/copilot/index.js"));
  for (const path of ["/usr/local/bin/copilot2", "/opt/homebrew/bin/copilot-other", "/x/node_modules/@github/copilot-sdk/index.js"]) {
    assert.ok(!denied(path), path);
  }
  assert.ok(!copilotEngine.execPatterns.some((pattern) => claudeEngine.execPatterns.includes(pattern)));
});

test("copilotSandbox: nothing writable, the Keychains denied, its home and staged settings read-only (S29, C15)", () => {
  const l = layout({ HOME: "/h" });
  const sandbox = copilotSandbox(RUN, l);
  assert.deepEqual(sandbox.denied, ["/h/Library/Keychains"]);
  assert.deepEqual([sandbox.writable, sandbox.allowBack], [[], []]);
  assert.equal(COPILOT_READ_ONLY_STAGING, true);
  const staged = copilotStage(RUN, "");
  assert.ok(staged.every((file) => file.readOnly === COPILOT_READ_ONLY_STAGING));
  assert.deepEqual(sandbox.readOnly, {
    literals: [RUN.runTmp, copilotHome(RUN.runTmp), ...staged.map((file) => file.path)],
    subpaths: [],
    except: [],
  });
  assert.deepEqual(copilotEngine.sandbox(RUN, l), sandbox);
  assert.deepEqual(profileRules(copilotEngine, RUN, l), copilotRules(RUN, l));
});

test("the refusal that waited for the probes is gone: Copilot scrubs its home and cache, and reads its usage file", () => {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk(join(import.meta.dirname, "../src"));
  assert.ok(files.length > 0);
  for (const file of files) assert.ok(!readFileSync(file, "utf8").includes("engine-unbuilt"), file);
  assert.deepEqual(copilotEngine.scrub(RUN), [copilotHome(RUN.runTmp), copilotCache(RUN.runTmp)]);
  assert.equal(copilotEngine.usageFile, COPILOT_USAGE_FILE);
});

test("copilotEngine's efforts are the verified table's", () => {
  assert.deepEqual(copilotEngine.effortsFor("claude-sonnet-5.5"), EFFORTS);
  assert.deepEqual(copilotEngine.effortsFor("claude-opus-5.5"), ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(copilotEngine.effortsFor("claude-opus-0.test"), undefined);
});

// ---------------------------------------------------------------------------------------------
// Copilot's run pieces (Task 12): the routes the gate chose, verified C3 (stored login) and C8 (route a)

const COPILOT_RUN: EngineRun = {
  modelId: "claude-sonnet-5.5",
  effort: "xhigh",
  clone: "/h/.factory-worktrees/demo/r0001",
  runTmp: "/h/.factory-worktrees/demo/r0001.tmp",
  roleFile: "/h/.factory-worktrees/demo/r0001/.factory-input/role.md",
  sessionId: "0b5e5a1e-0000-4000-8000-000000000001",
};

/** S25: flags never passed; a trailing `*` is a stem. */
const NEVER_FLAGS = [
  "--trust-folder",
  "--enable-memory",
  "--share",
  "--share-gist",
  "--sandbox",
  "--autopilot",
  "--resume",
  "--continue",
  "--connect",
  "--add-github-mcp-*",
  "--enable-all-github-mcp-tools",
  "--mcp-github-auth",
  "--additional-mcp-config",
  "--plugin-dir",
];

test("the routes are the gate's: the stored login (C3) and the role file named by a fixed prompt (C8)", () => {
  assert.equal(LOGIN_ROUTE, "stored");
  assert.equal(PROMPT_ROUTE, "no-custom-instructions");
});

test("the probe script's chosen routes are copilotArgs and copilotSettings, exactly", () => {
  const r = COPILOT_RUN;
  const run = { prompt: COPILOT_ROLE_PROMPT, model: r.modelId, effort: r.effort, runTmp: r.runTmp, sessionId: r.sessionId };
  assert.deepEqual([...PROPOSED_ARGS(run, STORED_ROUTE), "--stream", "off"], copilotArgs(r));
  assert.deepEqual({ ...SETTINGS, storeTokenPlaintext: true }, JSON.parse(copilotSettings()));
});

test("Copilot's argv, exactly, for the chosen routes", () => {
  const r = COPILOT_RUN;
  const args = copilotArgs(r);
  assert.deepEqual(args, [
    "-p",
    COPILOT_ROLE_PROMPT,
    "--model",
    "claude-sonnet-5.5",
    "--reasoning-effort",
    "xhigh",
    "--output-format",
    "json",
    "--allow-all-tools",
    "--allow-all-paths",
    "--allow-all-urls",
    "--deny-tool",
    "shell(git push)",
    "--deny-tool",
    "shell(git credential)",
    "--deny-tool",
    "shell(gh)",
    "--deny-tool",
    "shell(security)",
    "--disable-builtin-mcps",
    "--no-ask-user",
    "--no-auto-update",
    "--sync-session=off",
    "--session-id",
    r.sessionId,
    "--usage-output-file",
    "/h/.factory-worktrees/demo/r0001.tmp/copilot-usage.json",
    "--no-custom-instructions",
    "--stream",
    "off",
  ]);
  assert.ok(COPILOT_ROLE_PROMPT.includes(".factory-input/role.md"));
  // The model and effort are always named: the seat's default isn't Claude (C5).
  assert.deepEqual(copilotArgs({ ...r, modelId: "claude-opus-5.5", effort: "low" }).slice(2, 6), [
    "--model",
    "claude-opus-5.5",
    "--reasoning-effort",
    "low",
  ]);
  assert.ok(!args.some((a) => a.startsWith("--secret-env-vars")), "no env token on the stored route");
  for (const flag of NEVER_FLAGS) {
    const stem = flag.endsWith("*") ? flag.slice(0, -1) : undefined;
    for (const a of args) {
      assert.ok(a !== flag && !a.startsWith(`${flag}=`), `${flag} passed as ${a}`);
      if (stem !== undefined) assert.ok(!a.startsWith(stem), `${flag} passed as ${a}`);
    }
  }
});

test("Copilot's environment, exactly, even when the runner's has the owner's tokens", (t) => {
  const runTmp = join(tempDir(t), "r0001.tmp");
  const r = { ...COPILOT_RUN, runTmp };
  const l = layout({ HOME: "/h" });
  const secrets = {
    GH_TOKEN: "gho_owner-gh",
    GITHUB_TOKEN: "ghp_owner-github",
    COPILOT_GITHUB_TOKEN: SYNTHETIC_TOKEN,
    COPILOT_MODEL: "gpt-owner",
    COPILOT_ALLOW_ALL: "owner-allow-all",
    COPILOT_PROVIDER_BASE_URL: "https://owner.example",
    COPILOT_HOME: "/h/.copilot",
  };
  const parent = { HOME: "/h", PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", TERM: "xterm", USER: "someone", ...secrets };
  const control = copilotControlEnv(r, l);
  const tmp = realpathLoose(runTmp);
  assert.deepEqual(control, {
    COPILOT_HOME: join(tmp, "copilot-home"),
    COPILOT_CACHE_HOME: join(tmp, "copilot-cache"),
    COPILOT_AUTO_UPDATE: "false",
    COPILOT_DISABLE_LOGIN_SHELL_ENV: "1",
    COPILOT_PLUGIN_DIR_ONLY: "true",
  });
  const env = workerSpawnEnv(parent, { runTmp, runId: "demo.r0001", l, engines: ENGINES, control });
  const expected = [...PASSED_ENV, ...Object.keys(workerEnv({ runTmp }, "demo.r0001")), ...Object.keys(control)];
  assert.deepEqual(Object.keys(env).sort(), [...new Set(expected)].sort());
  for (const [key, value] of Object.entries(secrets)) {
    assert.ok(!Object.values(env).includes(value), `${key}'s value reached the worker`);
  }
  assert.equal(env.COPILOT_GITHUB_TOKEN, undefined, "the stored route puts no token in the environment");
  assert.equal(env.COPILOT_HOME, join(tmp, "copilot-home"));
  // The runner's own git entries, which a product's tests reset to after Copilot adds its own (C10).
  assert.equal(env.GIT_CONFIG_COUNT, "1");
  assert.deepEqual(Object.keys(env).filter((k) => /^GIT_CONFIG_(KEY|VALUE)_/.test(k)).sort(), ["GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]);
});

test("Copilot's homes are in the realpathed run temp, through a link", (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, "real"));
  symlinkSync(join(dir, "real"), join(dir, "link"));
  const r = { ...COPILOT_RUN, runTmp: join(dir, "link/r0001.tmp") };
  const real = join(realpathSync(join(dir, "real")), "r0001.tmp");
  const control = copilotControlEnv(r, layout({ HOME: "/h" }));
  assert.equal(control.COPILOT_HOME, join(real, "copilot-home"));
  assert.equal(control.COPILOT_CACHE_HOME, join(real, "copilot-cache"));
  assert.deepEqual(copilotStage(r, "P").map((f) => f.path), [join(real, "copilot-home/settings.json")]);
  const args = copilotArgs(r);
  assert.equal(args[args.indexOf("--usage-output-file") + 1], join(real, "copilot-usage.json"), "the usage file is spelled as the homes are");
});

test("the staged settings", () => {
  const staged = copilotStage(COPILOT_RUN, "P");
  assert.deepEqual(staged, [
    { path: "/h/.factory-worktrees/demo/r0001.tmp/copilot-home/settings.json", readOnly: true, text: copilotSettings() },
  ]);
  const text = copilotSettings();
  assert.ok(text.endsWith("}\n"));
  assert.deepEqual(JSON.parse(text), {
    remoteExport: false,
    continueOnAutoMode: false,
    autoUpdate: false,
    memory: false,
    ide: { autoConnect: false },
    includeCoAuthoredBy: false,
    storeTokenPlaintext: true,
  });
  assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 2)}\n`, "two-space indented");
  assert.ok(!staged.some((f) => f.path.endsWith("copilot-instructions.md")), "route (a) stages no instructions file");
});

test("the login step: the token on stdin only, the program by its absolute path, the worker's environment", (t) => {
  const home = tempDir(t);
  const l = layout({ HOME: home });
  const runTmp = join(tempDir(t), "r0001.tmp");
  const r = { ...COPILOT_RUN, runTmp };
  const bin = tempDir(t);
  const program = join(bin, "copilot");
  writeFileSync(program, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  // The worker's environment, as the runner gives it (`workerSpawnEnv`), with the owner's tokens
  // added as a careless caller might: the step drops them.
  const worker = workerSpawnEnv({ HOME: home, PATH: `rel:${bin}:/usr/bin:/bin`, USER: "someone" }, {
    runTmp,
    runId: "demo.r0001",
    l,
    engines: ENGINES,
    control: copilotControlEnv(r, l),
  });
  const env = { ...worker, GH_TOKEN: "gho_owner", GITHUB_TOKEN: "ghp_owner", COPILOT_GITHUB_TOKEN: "x" };

  const step = (): LoginStep => copilotLoginStep(r, l, env);
  assert.throws(step, { code: "engine-logged-out", exitCode: 65, message: `no token file at ${copilotTokenFile(l)}` });
  writeToken(home, `${SYNTHETIC_TOKEN}\n`, 0o644);
  assert.throws(step, (e: unknown) => {
    assert.ok(e instanceof Error && !e.message.includes(SYNTHETIC_TOKEN));
    return (e as { code?: string }).code === "engine-logged-out";
  });
  rmSync(copilotTokenFile(l));
  writeToken(home, `${SYNTHETIC_TOKEN}\r\n`);

  // Only an absolute PATH entry's regular executable counts: a relative entry's never does.
  const relative = join(process.cwd(), "rel/copilot");
  assert.equal(existsSync(relative), false);
  assert.throws(() => copilotLoginStep(r, l, { ...env, PATH: "rel:/usr/bin:/bin" }), { code: "engine-missing", exitCode: 65 });

  // The staged settings, exactly, or the login fails closed: missing, a link, or changed.
  const tmp = realpathLoose(runTmp);
  const dir = join(tmp, "copilot-home");
  const settings = join(dir, "settings.json");
  const failsClosed = { code: "engine-login-failed", exitCode: 1 };
  assert.throws(step, failsClosed, "no settings.json");
  mkdirSync(dir, { recursive: true });
  const elsewhere = join(tempDir(t), "settings.json");
  writeFileSync(elsewhere, copilotSettings());
  symlinkSync(elsewhere, settings);
  assert.throws(step, failsClosed, "a link");
  rmSync(settings);
  writeFileSync(settings, copilotSettings().replace('"memory": false', '"memory": true'));
  assert.throws(step, failsClosed, "changed");
  rmSync(settings);
  writeFileSync(settings, copilotSettings());
  assert.equal(existsSync(join(dir, "tmp")), false, "nothing made before the checks pass");

  const got = step();
  assert.equal(got.stdin, `${SYNTHETIC_TOKEN}\n`);
  assert.deepEqual(got.argv, [program, "login", "--with-token"]);
  assert.equal(got.cwd, dir, "the login runs in the run's home, never the clone");
  assert.equal(got.env.FACTORY_RUN, "demo.r0001");
  assert.equal(got.env.GIT_CONFIG_GLOBAL, join(tmp, "gitconfig"), "the worker's git isolation");
  const { GH_TOKEN: _gh, GITHUB_TOKEN: _github, COPILOT_GITHUB_TOKEN: _copilot, ...kept } = env;
  assert.deepEqual(got.env, {
    ...kept,
    COPILOT_AUTO_UPDATE: "false",
    COPILOT_DISABLE_LOGIN_SHELL_ENV: "1",
    COPILOT_PLUGIN_DIR_ONLY: "true",
    COPILOT_HOME: dir,
    COPILOT_CACHE_HOME: join(tmp, "copilot-cache"),
    TMPDIR: join(dir, "tmp"),
  });
  assert.equal(statSync(join(dir, "tmp")).mode & 0o777, 0o700, "the login's temp folder, in the home");
  assert.ok(!Object.values(got.env).some((v) => v.includes(SYNTHETIC_TOKEN)), "no token in the login's environment");
  for (const key of ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"]) assert.equal(Object.hasOwn(got.env, key), false, key);
  // The login's home is the worker's.
  assert.equal(got.env.COPILOT_HOME, copilotControlEnv(r, l).COPILOT_HOME);
});

test("copilotCheckEnv carries PASSED_ENV, the controls, and HOME, TMPDIR and the homes in its scratch folder, nothing else of the owner's", () => {
  const l = layout({ HOME: "/h" });
  const owner = {
    HOME: "/h",
    PATH: "/usr/bin",
    LANG: "C",
    TERM: "xterm",
    USER: "someone",
    GH_TOKEN: "gho_owner",
    GITHUB_TOKEN: "ghp_owner",
    COPILOT_GITHUB_TOKEN: SYNTHETIC_TOKEN,
    COPILOT_HOME: "/h/.copilot",
    COPILOT_MODEL: "gpt",
    COPILOT_ALLOW_ALL: "true",
    TMPDIR: "/var/folders/x",
  };
  assert.deepEqual(copilotCheckEnv(l, owner, "/s"), {
    HOME: "/s/home-root",
    TMPDIR: "/s/tmp",
    PATH: "/usr/bin",
    LANG: "C",
    TERM: "xterm",
    USER: "someone",
    COPILOT_AUTO_UPDATE: "false",
    COPILOT_DISABLE_LOGIN_SHELL_ENV: "1",
    COPILOT_PLUGIN_DIR_ONLY: "true",
    COPILOT_HOME: "/s/home",
    COPILOT_CACHE_HOME: "/s/cache",
    XDG_CONFIG_HOME: "/s/xdg/config",
    XDG_CACHE_HOME: "/s/xdg/cache",
    XDG_STATE_HOME: "/s/xdg/state",
    XDG_DATA_HOME: "/s/xdg/data",
  });
  // Absolute PATH entries only: never `.`, an empty entry or a relative one, which resolve in the cwd.
  assert.equal(copilotCheckEnv(l, { ...owner, PATH: ".::bin:/usr/bin:./x:/bin:" }, "/s").PATH, "/usr/bin:/bin");
  const filled = copilotCheckEnv(l, { HOME: "/h" }, "/s");
  assert.ok(filled.USER !== undefined && filled.USER.length > 0, "USER filled in from the account");
  assert.equal("PATH" in filled, false);
  for (const scratch of ["", "s", "./s"]) {
    assert.throws(
      () => copilotCheckEnv(l, owner, scratch),
      (err: unknown) => err instanceof FactoryError && err.code === "internal-error",
      JSON.stringify(scratch),
    );
  }
});

// ---------------------------------------------------------------------------------------------
// Copilot's outcome (Task 13): the recorded shapes of C2, C5, C6, C7; C16's limits unverified

const COPILOT_FIXTURES = join(import.meta.dirname, "fixtures/copilot");
const FIXTURE_SESSION = "00000000-0000-4000-8000-0000000000c6";
const MAPPED = "claude-sonnet-5.5";

const eventsOf = (name: string): string[] => readFileSync(join(COPILOT_FIXTURES, `${name}.jsonl`), "utf8").split("\n");
const usageOf = (name: string): string => readFileSync(join(COPILOT_FIXTURES, `${name}.json`), "utf8");

function copilotOutcome(log: string[], exit: number | null, o: { stderr?: string; usage?: string } = {}) {
  return classifyCopilot({ exit, log, stderr: o.stderr ?? "", now: NOW, modelId: MAPPED, ...(o.usage !== undefined ? { usage: o.usage } : {}) });
}

const stateOf = (o: { state: string; reason: string }): [string, string] => [o.state, o.reason];

/** `name`'s events with its `session.error` message replaced by `message`. */
function withError(name: string, message: string): string[] {
  return eventsOf(name).map((line) => {
    if (!line.includes('"session.error"')) return line;
    const e = JSON.parse(line) as { data: { message: string } };
    e.data.message = message;
    return JSON.stringify(e);
  });
}

test("classifyCopilot reads each recorded shape", () => {
  const done = { state: "done", reason: "success", sessionId: FIXTURE_SESSION, numTurns: 2 };
  assert.deepEqual(copilotOutcome(eventsOf("success"), 0, { usage: usageOf("usage") }), { ...done, usage: { "premium-requests": 1 } });
  assert.deepEqual(copilotOutcome(eventsOf("success"), 0), done, "no usage file, no usage");
  assert.deepEqual(copilotOutcome(eventsOf("denied-tool"), 0), done, "a denied tool goes on (C14)");
  assert.deepEqual(
    copilotOutcome(eventsOf("success"), 0, { usage: usageOf("usage-other-models") }),
    { ...done, usage: { "premium-requests": 1.33 }, otherModels: ["claude-haiku-4.5"] },
  );

  // C2 (d): a result-only stream with the stderr; C2 (b): a refused token's ending events.
  assert.deepEqual(stateOf(copilotOutcome(eventsOf("not-logged-in"), 1, { stderr: NOT_LOGGED_IN_STDERR })), ["failed", "not-logged-in"]);
  const refused = [
    { type: "session.info", data: { infoType: "synthetic" } },
    { type: "session.error", data: { errorType: "error", message: "Synthetic refusal." } },
    { type: "assistant.idle", data: {} },
    { type: "result", sessionId: FIXTURE_SESSION, exitCode: 1, usage: { premiumRequests: 0 } },
  ].map((e) => JSON.stringify(e));
  assert.deepEqual(stateOf(copilotOutcome(refused, 1)), ["failed", "not-logged-in"]);

  assert.deepEqual(stateOf(copilotOutcome(eventsOf("model-missing"), 1)), ["failed", "model-unavailable"]);
  assert.deepEqual(stateOf(copilotOutcome(eventsOf("effort-refused"), 1)), ["failed", "effort-unsupported"]);

  // C16 is unverified: the words are the help's (spec 10.1).
  const rate = copilotOutcome(eventsOf("rate-limit"), 1);
  assert.deepEqual(stateOf(rate), ["stopped-limit", "usage-limit"]);
  assert.equal(rate.resetsAt, undefined, "no time named, none read");
  const timed = "You've hit your weekly rate limit, resets 3pm";
  const timedOutcome = copilotOutcome(withError("rate-limit", timed), 1);
  assert.ok(timedOutcome.resetsAt !== undefined);
  assert.equal(timedOutcome.resetsAt, parseReset(timed, NOW));
  const plan = copilotOutcome(eventsOf("plan-budget"), 1);
  assert.deepEqual(stateOf(plan), ["stopped-limit", "usage-limit"]);
  assert.ok(plan.resetsAt !== undefined);
  assert.equal(plan.resetsAt, parseReset("Plan: 100% used, resets Dec 1, 12am", NOW));

  assert.deepEqual(stateOf(copilotOutcome([], 71, { stderr: "sandbox-exec: sandbox_apply: Operation not permitted\n" })), ["failed", "nested-sandbox"]);
  assert.deepEqual(stateOf(copilotOutcome(eventsOf("success"), 2)), ["failed", "exit-2"]);
  assert.deepEqual(stateOf(copilotOutcome(eventsOf("success"), null)), ["failed", "killed"]);
  assert.ok(!("costUsd" in copilotOutcome(eventsOf("success"), 0, { usage: usageOf("usage") })), "never a cost");

  const badSession = eventsOf("success").map((line) => line.replaceAll(FIXTURE_SESSION, "not a session id!"));
  assert.equal(copilotOutcome(badSession, 0).sessionId, undefined);
});

test("classifyCopilot: a finished run stays done whatever its stderr says (a repo's tools write there)", () => {
  const done = { state: "done", reason: "success", sessionId: FIXTURE_SESSION, numTurns: 2 };
  assert.deepEqual(copilotOutcome(eventsOf("success"), 0, { stderr: "sandbox_apply: Operation not permitted\n" }), done);
  assert.deepEqual(copilotOutcome(eventsOf("success"), 0, { stderr: NOT_LOGGED_IN_STDERR }), done);
  // A failed run with Copilot's events: the stderr words are the tools', so no nested-sandbox and no not-logged-in.
  assert.deepEqual(stateOf(copilotOutcome(eventsOf("success"), 2, { stderr: "sandbox_apply: Operation not permitted\n" })), ["failed", "exit-2"]);
  assert.deepEqual(stateOf(copilotOutcome(eventsOf("success"), 2, { stderr: NOT_LOGGED_IN_STDERR })), ["failed", "exit-2"]);
  // Events but no result event: Copilot ran, so a stderr naming sandbox_apply is still not nested-sandbox.
  const noResult = eventsOf("success").filter((line) => !line.includes('"type":"result"'));
  assert.ok(noResult.length > 0 && noResult.length < eventsOf("success").length, "the fixture has a result event to drop");
  assert.deepEqual(stateOf(copilotOutcome(noResult, 1, { stderr: "sandbox_apply: Operation not permitted\n" })), ["failed", "no-result"]);
  // C2 (d)'s shape needs a non-zero exit: an exit 0 with the line is not read as logged out.
  assert.deepEqual(stateOf(copilotOutcome(eventsOf("not-logged-in"), 0, { stderr: NOT_LOGGED_IN_STDERR })), ["failed", "exit-1"]);
});

test("classifyCopilot: a limit is the session's own words, and a result's exitCode is named only when a whole positive number", () => {
  // The worker's own stderr (its tools' output) can't make a run a limit stop: only session.error.
  const limitWords = "You've hit your weekly rate limit, resets 3pm\n";
  assert.deepEqual(stateOf(copilotOutcome(eventsOf("model-missing"), 1, { stderr: limitWords })), ["failed", "model-unavailable"]);
  const errored = (exitCode: number): string[] => [
    ...eventsOf("success").filter((line) => line !== "" && !line.includes('"type":"result"')),
    JSON.stringify({ type: "session.error", data: { errorType: "error", message: "Something else." } }),
    JSON.stringify({ type: "result", sessionId: FIXTURE_SESSION, exitCode, usage: { premiumRequests: 0 } }),
  ];
  assert.deepEqual(stateOf(copilotOutcome(errored(3), 0)), ["failed", "exit-3"]);
  for (const exitCode of [0.5, -1, 0]) {
    assert.deepEqual(stateOf(copilotOutcome(errored(exitCode), 0)), ["failed", "session-error"], String(exitCode));
  }
  assert.deepEqual(stateOf(copilotOutcome(errored(3), 2)), ["failed", "exit-2"]);
});

test("COPILOT_LIMIT_PATTERNS take the help's limit words (C16, unverified)", () => {
  for (const text of [
    "You've hit the rate limit for this model.",
    "You've hit your session rate limit.",
    "You’ve reached your weekly rate limit.",
    "Plan: 100% used, resets Dec 1, 12am",
  ]) {
    assert.ok(COPILOT_LIMIT_PATTERNS.some((p) => p.test(text)), text);
  }
  assert.ok(!COPILOT_LIMIT_PATTERNS.some((p) => p.test('Execution failed: Model "x" is not available.')));
});

test("classifyCopilot: a cut log and a bad usage file never throw (Review Focus 4)", () => {
  const events = eventsOf("success").filter((line) => line !== "");
  const last = events.at(-1) ?? "";
  const cut = [...events.slice(0, 3), "not json", ...events.slice(3, -1), "{ also not json", last.slice(0, Math.floor(last.length / 2))];
  for (const exit of [null, 0, 1]) {
    assert.deepEqual(stateOf(copilotOutcome(cut, exit)), ["failed", "no-result"], String(exit));
  }
  for (const usage of ["", "not json", '{"totalPremiumRequestCost": -1}', '{"totalPremiumRequestCost": "1"}', "[]", "null", '{"modelMetrics": "x"}']) {
    const o = copilotOutcome(eventsOf("success"), 0, { usage });
    assert.equal("usage" in o, false, usage);
    assert.equal("otherModels" in o, false, usage);
  }
});

test("each engine says whether its silence means something, what it meters, and has a meter (R149)", () => {
  for (const e of ENGINES) {
    assert.equal(typeof e.stallMeaningful, "boolean", e.name);
    assert.ok(Array.isArray(e.metered), e.name);
    for (const unit of e.metered) assert.ok(BUDGET_UNITS.includes(unit), `${e.name}: ${unit}`);
    assert.equal(new Set(e.metered).size, e.metered.length, e.name);
    const meter = e.meter();
    assert.equal(typeof meter.line, "function", e.name);
    assert.deepEqual(Object.keys(meter.total()).filter((k) => !e.metered.some((u) => u === k)), [], e.name);
    assert.equal(typeof e.finalAccount({ log: [] }), "object", e.name);
  }
});
