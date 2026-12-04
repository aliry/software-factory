import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { expandHome, layout } from "../src/lib/paths.ts";
import type { Layout } from "../src/lib/paths.ts";
import { parseFactoryBlock } from "../src/config/parse.ts";
import {
  ALLOWED_MODEL,
  ROLES,
  gates,
  knownRoles,
  loadConfig,
  resolveLayers,
  roleConfig,
  configNotes,
  roleTimeout,
  validate,
} from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { WINDOW_FILE, readWindow } from "../src/config/window.ts";
import { parseConfigArgs } from "../src/config/cli.ts";
import { builderRoles } from "../src/run/roles.ts";
import { ENGINES } from "../src/engines/index.ts";
import { claudeEngine } from "../src/engines/claude.ts";
import { copilotEngine } from "../src/engines/copilot.ts";
import type { Engine } from "../src/engines/engine.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "bin/factory-config");

/** A settings file: a line of prose, then one factory block. */
function block(lines: string[]): string {
  return `# Settings\n\nSome prose for people.\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`;
}

const VALID = ["project: demo", "repo: ~/code/demo", "stage: building", "shape: product"];

interface Setup {
  home: string;
  workspace: string;
  l: Layout;
}

/** A temp HOME and a temp workspace holding `project` as its factory block, plus a profile if given. */
function setup(t: TestContext, project: string[], profile?: string[]): Setup {
  const home = tempDir(t);
  const workspace = tempDir(t);
  writeFileSync(join(workspace, "factory.md"), block(project));
  if (profile) {
    mkdirSync(join(home, ".config/software-factory"), { recursive: true });
    writeFileSync(join(home, ".config/software-factory/profile.md"), block(profile));
  }
  return { home, workspace, l: layout({ HOME: home }) };
}

function load(t: TestContext, project: string[], profile?: string[]): Effective {
  const s = setup(t, project, profile);
  return loadConfig(s.workspace, s.l);
}

function entry(c: Effective, key: string): { value: string; source: string } | undefined {
  return c.values.get(key);
}

/** The problems `factory-config check` would report for `c`. */
function problems(c: Effective, engines: readonly Engine[] = ENGINES): string[] {
  const l = layout({ HOME: c.workspace });
  return validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot), engines);
}

function codes(problems: string[]): string[] {
  return problems.map((p) => p.split(":")[0] ?? "");
}

function run(args: string[], home: string, cwd: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(cli, args, { cwd, env: { ...process.env, HOME: home }, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("layout puts the factory's folders under HOME, realpathed", (t) => {
  const home = tempDir(t);
  const l = layout({ HOME: home });
  assert.equal(l.home, home);
  assert.equal(l.pluginRoot, root);
  assert.equal(l.configRoot, join(home, ".config/software-factory"));
  assert.equal(l.profileFile, join(home, ".config/software-factory/profile.md"));
  assert.equal(l.workerClaudeDir, join(home, ".config/software-factory/claude"));
  assert.equal(l.factoriesRoot, join(home, "factories"));
  assert.equal(l.worktreesRoot, join(home, ".factory-worktrees"));
  assert.throws(() => layout({}), FactoryError);
});

test("expandHome expands ~ and ~/ only", () => {
  assert.equal(expandHome("~", "/h"), "/h");
  assert.equal(expandHome("~/a/b", "/h"), "/h/a/b");
  assert.equal(expandHome("~bob/a", "/h"), "~bob/a");
  assert.equal(expandHome("/abs/~/x", "/h"), "/abs/~/x");
  assert.equal(expandHome("rel", "/h"), "rel");
});

test("reads only the first factory block", () => {
  const text = [
    "# Title",
    "```sh",
    "stage: exploring",
    "```",
    "```factory",
    "# a comment",
    "",
    "   project:   demo   ",
    "parallel.builders: 2",
    "guard.allow: one: two",
    "push.remote: ",
    "```",
    "```factory",
    "stage: hardening",
    "```",
  ].join("\n");
  const layer = parseFactoryBlock(text, "project");
  assert.equal(layer.source, "project");
  assert.deepEqual(
    [...layer.entries],
    [
      ["project", "demo"],
      ["parallel.builders", "2"],
      ["guard.allow", "one: two"],
      ["push.remote", ""],
    ],
  );
  assert.equal(parseFactoryBlock("no block here\n", "profile").entries.size, 0);
});

test("refuses a duplicate key", () => {
  const text = "```factory\nproject: a\nstage: building\nproject: b\n```\n";
  assert.throws(
    () => parseFactoryBlock(text, "project"),
    (e: unknown) => e instanceof FactoryError && e.code === "config-duplicate" && e.message.includes("project:4"),
  );
});

test('refuses a line without ": "', () => {
  for (const line of ["project=demo", "project:demo", "project"]) {
    assert.throws(
      () => parseFactoryBlock(`\`\`\`factory\n${line}\n\`\`\`\n`, "project"),
      (e: unknown) => e instanceof FactoryError && e.code === "config-syntax" && e.message.includes("project:2"),
      line,
    );
  }
  assert.throws(
    () => parseFactoryBlock("```factory\nproject: demo\n", "project"),
    (e: unknown) => e instanceof FactoryError && e.code === "config-syntax",
  );
});

test("project beats profile beats defaults", (t) => {
  const s = setup(t, [...VALID, "parallel.builders: 3"], ["parallel.builders: 2", "scenarios.depth: deep"]);
  const r = run(["show"], s.home, s.workspace);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split("\n");
  assert.ok(lines.includes("parallel.builders = 3  (project)"));
  assert.ok(lines.includes("scenarios.depth = deep  (profile)"));
  assert.ok(lines.includes("fix-rounds.cap = 5  (defaults)"));
  const keys = lines.map((line) => line.split(" = ")[0] ?? "");
  assert.deepEqual(keys, [...keys].sort());
});

test("role defaults match the owner's model rule", (t) => {
  const c = load(t, VALID);
  const table: [string, string, string][] = [
    ["architect", "opus", "xhigh"],
    ["design-checker", "fable", "high"],
    ["design-reviewer", "fable", "high"],
    ["builder", "sonnet", "high"],
    ["task-reviewer", "opus", "xhigh"],
    ["architecture-reviewer", "fable", "high"],
    ["security-reviewer", "fable", "high"],
    ["scenario-writer", "opus", "medium"],
    ["verifier", "opus", "medium"],
    ["stand-in-builder", "sonnet", "high"],
    ["final-reviewer", "opus", "xhigh"],
    ["board-product", "opus", "xhigh"],
    ["board-architecture", "fable", "xhigh"],
    ["board-risk", "fable", "xhigh"],
  ];
  for (const [name, model, effort] of table) {
    assert.deepEqual(roleConfig(c, name), { name, enabled: true, model, effort, engine: "claude", fableFallback: false });
  }
  assert.deepEqual(problems(c), []);
});

test("shape prototype turns no check off; a defaults shape line that would is reported", (t) => {
  const c = load(t, ["project: demo", "repo: /tmp/demo", "shape: prototype"]);
  assert.deepEqual(entry(c, "roles.security-reviewer.enabled"), { value: "true", source: "defaults" });
  for (const role of ["design-reviewer", "architecture-reviewer", "scenario-writer", "verifier", "final-reviewer"]) {
    assert.equal(roleConfig(c, role).enabled, true, role);
  }
  assert.deepEqual(entry(c, "scenarios.depth"), { value: "standard", source: "defaults" });
  assert.deepEqual(problems(c), []);

  // 0.4.0's prototype and exploring lines, in a test defaults layer: each is reported, latent or not.
  const text = readFileSync(join(root, "defaults/factory.md"), "utf8").replace(
    "```factory\n",
    "```factory\nshapes.prototype.roles.security-reviewer.enabled: false\nshapes.prototype.scenarios.depth: none\n" +
      "stages.exploring.roles.architecture-reviewer.enabled: false\n",
  );
  const defaults = parseFactoryBlock(text, "defaults");
  const project = parseFactoryBlock(block(["project: demo", "repo: /tmp/demo", "shape: prototype"]), "project");
  const old = resolveLayers({ defaults, profile: undefined, project }, c.workspace, layout({ HOME: c.workspace }));
  assert.deepEqual(entry(old, "roles.security-reviewer.enabled"), { value: "false", source: "shape:prototype" });
  assert.deepEqual(
    codes(problems(old)).filter((code) => code === "standing-compromise"),
    ["standing-compromise", "standing-compromise", "standing-compromise"],
  );
  const off = problems(old).filter((p) => p.startsWith("standing-compromise:"));
  assert.ok(off.some((p) => p.startsWith("standing-compromise: roles.security-reviewer.enabled = false  (shape:prototype): ")));
  assert.ok(off.some((p) => p.startsWith("standing-compromise: scenarios.depth = none  (shape:prototype): ")));
  assert.ok(off.some((p) => p.startsWith("standing-compromise: roles.architecture-reviewer.enabled = false  (stage:exploring@defaults): ")));
});

test("a layer's stage lines apply right after it", (t) => {
  const c = load(t, ["project: demo", "stage: hardening", "scenarios.depth: standard"]);
  assert.deepEqual(entry(c, "roles.security-reviewer.effort"), { value: "xhigh", source: "stage:hardening@defaults" });
  assert.deepEqual(entry(c, "scenarios.depth"), { value: "standard", source: "project" });
  assert.deepEqual(entry(c, "gates.new-feature"), { value: "owner", source: "stage:hardening@defaults" });

  const fromProfile = load(t, ["project: demo", "stage: building"], ["stages.building.parallel.builders: 2"]);
  assert.deepEqual(entry(fromProfile, "parallel.builders"), { value: "2", source: "stage:building@profile" });

  const projectStage = load(t, [
    "project: demo",
    "stage: building",
    "parallel.checks: 2",
    "stages.building.parallel.checks: 4",
  ]);
  assert.deepEqual(entry(projectStage, "parallel.checks"), { value: "4", source: "stage:building@project" });

  const otherStage = load(t, ["project: demo", "stage: building"]);
  assert.deepEqual(entry(otherStage, "roles.security-reviewer.effort"), { value: "high", source: "defaults" });
});

test("autonomy presets", (t) => {
  const defaults = load(t, ["project: demo"]);
  assert.deepEqual(entry(defaults, "gates.design"), { value: "coordinator", source: "autonomy:autonomous@defaults" });

  const allDecisions = gates(load(t, ["project: demo", "autonomy: all-decisions"]));
  assert.deepEqual(allDecisions, {
    design: "owner",
    plan: "owner",
    scenarios: "owner",
    intent: "ask",
    "milestone-summary": "wait",
    merge: "owner",
    "new-feature": "coordinator",
  });

  const alone = load(t, ["project: demo", "autonomy: major-decisions"], ["autonomy: all-decisions"]);
  assert.deepEqual(entry(alone, "gates.merge"), { value: "owner", source: "autonomy:major-decisions@project" });
  assert.deepEqual(entry(alone, "gates.plan"), { value: "coordinator", source: "autonomy:major-decisions@project" });
  assert.deepEqual(entry(alone, "gates.scenarios"), {
    value: "owner-skim",
    source: "autonomy:major-decisions@project",
  });

  const profileGate = load(t, ["project: demo", "autonomy: major-decisions"], ["gates.merge: coordinator"]);
  assert.deepEqual(entry(profileGate, "gates.merge"), { value: "coordinator", source: "profile" });
  assert.equal(gates(profileGate).plan, "coordinator");

  const override = load(t, ["project: demo", "autonomy: major-decisions", "gates.plan: owner"]);
  assert.deepEqual(entry(override, "gates.plan"), { value: "owner", source: "project" });

  const kept = load(t, ["project: demo"], ["gates.merge: owner"]);
  assert.deepEqual(entry(kept, "gates.merge"), { value: "owner", source: "profile" });
});

test("an autonomy preset fills only the gates no explicit line sets", (t) => {
  const hardening = load(t, ["project: demo", "stage: hardening", "autonomy: major-decisions"]);
  assert.deepEqual(entry(hardening, "gates.new-feature"), { value: "owner", source: "stage:hardening@defaults" });
  assert.deepEqual(entry(hardening, "gates.merge"), { value: "owner", source: "autonomy:major-decisions@project" });

  const profileAutonomy = load(t, ["project: demo", "stage: hardening"], ["autonomy: all-decisions"]);
  assert.deepEqual(entry(profileAutonomy, "gates.new-feature"), {
    value: "owner",
    source: "stage:hardening@defaults",
  });

  const projectWins = load(t, ["project: demo", "stage: hardening", "gates.new-feature: coordinator"]);
  assert.deepEqual(entry(projectWins, "gates.new-feature"), { value: "coordinator", source: "project" });

  const profileGate = load(
    t,
    ["project: demo", "stage: hardening", "autonomy: all-decisions"],
    ["gates.merge: coordinator"],
  );
  assert.deepEqual(entry(profileGate, "gates.merge"), { value: "coordinator", source: "profile" });
  assert.deepEqual(entry(profileGate, "gates.plan"), { value: "owner", source: "autonomy:all-decisions@project" });

  const ownStage = load(
    t,
    ["project: demo", "stage: building", "gates.plan: coordinator", "stages.building.gates.plan: owner"],
    ["stages.building.gates.plan: coordinator"],
  );
  assert.deepEqual(entry(ownStage, "gates.plan"), { value: "owner", source: "stage:building@project" });

  const notCurrent = load(t, ["project: demo", "stage: building", "stages.hardening.gates.merge: owner"]);
  assert.deepEqual(entry(notCurrent, "gates.merge"), { value: "coordinator", source: "autonomy:autonomous@defaults" });
  assert.deepEqual(entry(notCurrent, "gates.new-feature"), {
    value: "coordinator",
    source: "autonomy:autonomous@defaults",
  });

  const stageAutonomy = load(t, ["project: demo", "stage: exploring", "stages.exploring.autonomy: all-decisions"]);
  assert.deepEqual(entry(stageAutonomy, "gates.design"), {
    value: "owner",
    source: "autonomy:all-decisions@stage:exploring@project",
  });
});

/** Each old level's gates, which its new name keeps (spec 13.1). */
const OLD_GATES = {
  balanced: {
    design: "owner",
    plan: "coordinator",
    scenarios: "owner-skim",
    intent: "ask",
    "milestone-summary": "inform",
    merge: "owner",
    "new-feature": "coordinator",
  },
  guided: {
    design: "owner",
    plan: "owner",
    scenarios: "owner",
    intent: "ask",
    "milestone-summary": "wait",
    merge: "owner",
    "new-feature": "coordinator",
  },
};

test("the old level names resolve as the new ones, and check notes the rename", (t) => {
  for (const [from, to] of [
    ["balanced", "major-decisions"],
    ["guided", "all-decisions"],
  ] as const) {
    const s = setup(t, [...VALID, `autonomy: ${from}`]);
    const c = loadConfig(s.workspace, s.l);
    assert.deepEqual(entry(c, "autonomy"), { value: to, source: "project" }, from);
    assert.deepEqual(c.renamed, [{ key: "autonomy", from, to, source: "project" }], from);
    for (const [gate, value] of Object.entries(OLD_GATES[from])) {
      assert.deepEqual(entry(c, `gates.${gate}`), { value, source: `autonomy:${to}@project` }, `${from} ${gate}`);
    }
    assert.deepEqual(problems(c), [], from);

    const check = run(["check"], s.home, s.workspace);
    assert.deepEqual(
      [check.status, check.stdout],
      [0, `note renamed-level: autonomy = ${from} → ${to}  (project)\n`],
      check.stderr,
    );
    const show = run(["show"], s.home, s.workspace);
    assert.ok(show.stdout.split("\n").includes(`autonomy = ${to}  (project)`), show.stdout);
  }
  assert.deepEqual(load(t, VALID).renamed, []);
  const careful = problems(load(t, [...VALID, "autonomy: careful"]));
  const unknownLevel = careful.filter((p) => !p.startsWith("missing-key: gates."));
  assert.deepEqual(unknownLevel, ["bad-value: autonomy = careful  (project)"]);
});

test("an old level name in a stage line passes check with a note, in the profile and in the project", (t) => {
  for (const [project, profile, source] of [
    [[...VALID, "stages.building.autonomy: guided"], undefined, "project"],
    [VALID, ["stages.building.autonomy: guided"], "profile"],
  ] as const) {
    const s = setup(t, [...project], profile && [...profile]);
    const c = loadConfig(s.workspace, s.l);
    assert.deepEqual(entry(c, "autonomy"), { value: "all-decisions", source: `stage:building@${source}` });
    assert.deepEqual(entry(c, "gates.plan"), {
      value: "owner",
      source: `autonomy:all-decisions@stage:building@${source}`,
    });
    assert.deepEqual(problems(c), [], source);
    const check = run(["check"], s.home, s.workspace);
    assert.equal(check.status, 0, `${source}: ${check.stdout}${check.stderr}`);
    assert.deepEqual(check.stdout.trimEnd().split("\n"), [
      `note renamed-level: autonomy = guided → all-decisions  (stage:building@${source})`,
      `note renamed-level: stages.building.autonomy = guided → all-decisions  (${source})`,
    ]);
  }

  // A stage that isn't the current one is noted too, and a new name in a stage line is not.
  const s = setup(t, [...VALID, "stages.hardening.autonomy: balanced", "stages.exploring.autonomy: all-decisions"]);
  const check = run(["check"], s.home, s.workspace);
  assert.deepEqual(
    [check.status, check.stdout],
    [0, "note renamed-level: stages.hardening.autonomy = balanced → major-decisions  (project)\n"],
  );
  const careful = problems(load(t, [...VALID, "stages.hardening.autonomy: careful"]));
  assert.deepEqual(careful, ["bad-value: stages.hardening.autonomy = careful  (project)"]);
});

/** `d` as an autonomy window writes a time: `YYYY-MM-DD HH:MM`, local. */
function localTime(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** An autonomy window's file, as R77 has the coordinator write it. */
function windowFile(level: string, scopeOrUntil: string): string {
  return `level: ${level}\n${scopeOrUntil}\nstarted: 2026-11-27 14:00\ndecision: D0007\n`;
}

test("a window in force shows its level and gates @window; a gate line the project set still wins; a time window past its end is no longer in force", (t) => {
  const s = setup(t, [...VALID, "autonomy: major-decisions", "gates.design: owner"]);
  const now = new Date();
  writeFileSync(join(s.workspace, WINDOW_FILE), windowFile("autonomous", "scope: milestone M3"));
  const c = loadConfig(s.workspace, s.l, { now });
  assert.deepEqual(entry(c, "autonomy"), { value: "autonomous", source: "window" });
  assert.deepEqual(entry(c, "gates.merge"), { value: "coordinator", source: "autonomy:autonomous@window" });
  assert.deepEqual(entry(c, "gates.design"), { value: "owner", source: "project" });
  // The window moves the level and the gates its preset fills, and nothing else of the owner's.
  rmSync(join(s.workspace, WINDOW_FILE));
  const own = loadConfig(s.workspace, s.l, { now });
  assert.deepEqual(entry(own, "autonomy"), { value: "major-decisions", source: "project" });
  assert.deepEqual([...c.values.keys()].sort(), [...own.values.keys()].sort());
  for (const [key, value] of own.values) {
    if (key !== "autonomy" && !key.startsWith("gates.")) assert.deepEqual(c.values.get(key), value, key);
  }

  // A time window holds until its end, and not from then on.
  const later = new Date(now.getTime() + 2 * 3600_000);
  writeFileSync(join(s.workspace, WINDOW_FILE), windowFile("all-decisions", `until: ${localTime(later)}`));
  assert.deepEqual(entry(loadConfig(s.workspace, s.l, { now }), "autonomy"), {
    value: "all-decisions",
    source: "window",
  });
  const earlier = new Date(now.getTime() - 3600_000);
  writeFileSync(join(s.workspace, WINDOW_FILE), windowFile("autonomous", `until: ${localTime(earlier)}`));
  const ended = loadConfig(s.workspace, s.l, { now });
  assert.deepEqual(entry(ended, "autonomy"), { value: "major-decisions", source: "project" });
  assert.deepEqual(entry(ended, "gates.merge"), { value: "owner", source: "autonomy:major-decisions@project" });

  // An old level name in a window is its new one.
  writeFileSync(join(s.workspace, WINDOW_FILE), windowFile("guided", "scope: work billing2"));
  assert.deepEqual(entry(loadConfig(s.workspace, s.l, { now }), "autonomy"), {
    value: "all-decisions",
    source: "window",
  });

  // A malformed window is ignored, and check reports it.
  writeFileSync(join(s.workspace, WINDOW_FILE), windowFile("autonomous", "scope: sprint 3"));
  assert.deepEqual(entry(loadConfig(s.workspace, s.l, { now }), "autonomy"), {
    value: "major-decisions",
    source: "project",
  });
  const get = run(["get", "autonomy"], s.home, s.workspace);
  assert.deepEqual([get.status, get.stdout], [0, "major-decisions\n"], get.stderr);
  const check = run(["check"], s.home, s.workspace);
  assert.deepEqual([check.status, check.stdout], [1, "bad-window: autonomy-window:2\n"], check.stderr);

  writeFileSync(join(s.workspace, WINDOW_FILE), windowFile("autonomous", "scope: milestone M3"));
  assert.deepEqual(run(["get", "autonomy"], s.home, s.workspace).stdout, "autonomous\n");
  const clean = run(["check"], s.home, s.workspace);
  assert.deepEqual([clean.status, clean.stdout], [0, ""], clean.stderr);
});

test("readWindow reads R77's four lines, and names the first line that is wrong", (t) => {
  const ws = tempDir(t);
  const now = new Date(2026, 10, 27, 15, 0);
  assert.deepEqual(readWindow(ws, now), { inForce: false });

  const write = (text: string): ReturnType<typeof readWindow> => {
    writeFileSync(join(ws, WINDOW_FILE), text);
    return readWindow(ws, now);
  };
  assert.deepEqual(write(windowFile("autonomous", "scope: milestone M3")), {
    window: { level: "autonomous", scope: "milestone M3", started: "2026-11-27 14:00", decision: "D0007" },
    inForce: true,
  });
  assert.deepEqual(write(windowFile("balanced", "scope: work billing2").trimEnd()), {
    window: { level: "major-decisions", scope: "work billing2", started: "2026-11-27 14:00", decision: "D0007" },
    inForce: true,
  });
  assert.deepEqual(write(windowFile("autonomous", "until: 2026-11-27 18:00")), {
    window: {
      level: "autonomous",
      until: new Date(2026, 10, 27, 18, 0),
      started: "2026-11-27 14:00",
      decision: "D0007",
    },
    inForce: true,
  });
  const ended = write(windowFile("autonomous", "until: 2026-11-27 15:00"));
  assert.deepEqual([ended.inForce, ended.problem, ended.window?.until], [false, undefined, now]);

  const wrong: [string, string][] = [
    ["", "autonomy-window:1"],
    ["\n", "autonomy-window:1"],
    [windowFile("careful", "scope: milestone M3"), "autonomy-window:1"],
    [windowFile("autonomous", "scope: sprint 3"), "autonomy-window:2"],
    [windowFile("autonomous", "scope: milestone M-3"), "autonomy-window:2"],
    [windowFile("autonomous", "scope: work unrecorded"), "autonomy-window:2"],
    [windowFile("autonomous", "scope: work Billing"), "autonomy-window:2"],
    [windowFile("autonomous", "until: 2026-02-30 18:00"), "autonomy-window:2"],
    [windowFile("autonomous", "until: 2026-11-27 24:00"), "autonomy-window:2"],
    [windowFile("autonomous", "until: 18:00"), "autonomy-window:2"],
    [windowFile("autonomous", "until: 1999-12-31 18:00"), "autonomy-window:2"],
    [windowFile("autonomous", "until: 2100-01-01 18:00"), "autonomy-window:2"],
    [windowFile("autonomous", "scope: milestone M3").replace("14:00", "14:0"), "autonomy-window:3"],
    [windowFile("autonomous", "scope: milestone M3").replace("D0007", "7"), "autonomy-window:4"],
    [windowFile("autonomous", "scope: milestone M3").replace("\n", "\r\n"), "autonomy-window:1"],
    [`${windowFile("autonomous", "scope: milestone M3")}models.fable: none\n`, "autonomy-window:5"],
    [`${windowFile("autonomous", "scope: milestone M3")}\n`, "autonomy-window:5"],
    ["level: autonomous\nscope: milestone M3\n", "autonomy-window:3"],
    [`${windowFile("autonomous", "scope: milestone M3")}${"x".repeat(2000)}`, "autonomy-window:5"],
  ];
  for (const [text, problem] of wrong) {
    assert.deepEqual(write(text), { inForce: false, problem }, JSON.stringify(text));
  }

  rmSync(join(ws, WINDOW_FILE));
  mkdirSync(join(ws, WINDOW_FILE));
  assert.deepEqual(readWindow(ws, now), { inForce: false, problem: "autonomy-window:1" });

  // A FIFO is not a plain file: malformed, at once. Read in a child, so a reader that waits for a
  // writer fails here instead of hanging the suite.
  rmSync(join(ws, WINDOW_FILE), { recursive: true });
  const fifo = spawnSync("/usr/bin/mkfifo", [join(ws, WINDOW_FILE)]);
  assert.equal(fifo.status, 0);
  const read = `import { readWindow } from ${JSON.stringify(join(root, "src/config/window.ts"))};
process.stdout.write(JSON.stringify(readWindow(process.argv[1], new Date())));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", read, ws], {
    timeout: 10_000,
    encoding: "utf8",
  });
  assert.equal(child.signal, null, "readWindow waited on a FIFO");
  assert.deepEqual(JSON.parse(child.stdout), { inForce: false, problem: "autonomy-window:1" }, child.stderr);
});

test("fable-implements, in check", (t) => {
  const builder = setup(t, [...VALID, "roles.builder.model: fable"]);
  const r = run(["check"], builder.home, builder.workspace);
  assert.deepEqual([r.status, r.stdout], [1, "fable-implements: roles.builder.model = fable  (project)\n"]);

  const porter = setup(t, [...VALID, "roles.porter.model: fable", "roles.porter.effort: high"]);
  mkdirSync(join(porter.workspace, "roles"));
  const role = "---\nname: porter\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou port one module.\n";
  writeFileSync(join(porter.workspace, "roles/porter.md"), role);
  const p = run(["check"], porter.home, porter.workspace);
  assert.deepEqual([p.status, p.stdout], [1, "fable-implements: roles.porter.model = fable  (project)\n"]);

  const reviewer = setup(t, [...VALID, "roles.task-reviewer.model: fable"]);
  const ok = run(["check"], reviewer.home, reviewer.workspace);
  assert.deepEqual([ok.status, ok.stdout], [0, ""], ok.stderr);

  // A full Fable name, and a stage line, on a builder role are refused too.
  for (const line of ["roles.stand-in-builder.model: claude-fable-5", "stages.hardening.roles.builder.model: fable"]) {
    assert.deepEqual(codes(problems(load(t, [...VALID, line]))), ["fable-implements"], line);
  }
});

test("board.size takes only 3 or 5, and critical sets 5", (t) => {
  assert.deepEqual(entry(load(t, VALID), "board.size"), { value: "3", source: "defaults" });
  const critical = load(t, ["project: demo", "repo: ~/code/demo", "shape: critical"]);
  assert.deepEqual(entry(critical, "board.size"), { value: "5", source: "shape:critical" });
  assert.deepEqual(problems(critical), []);
  assert.deepEqual(problems(load(t, [...VALID, "board.size: 5"])), []);
  assert.deepEqual(problems(load(t, [...VALID, "board.size: 4"])), ["bad-value: board.size = 4  (project)"]);
});

test("with engines.claude.fable: none, every seat resolves to Opus at xhigh", (t) => {
  const c = load(t, VALID, ["engines.claude.fable: none"]);
  for (const seat of ["board-product", "board-architecture", "board-risk"]) {
    assert.deepEqual(
      roleConfig(c, seat),
      { name: seat, enabled: true, model: "opus", effort: "xhigh", engine: "claude", fableFallback: seat !== "board-product" },
      seat,
    );
  }
  onFallback(c, ["board-architecture", "board-risk"], "engines.claude.fable@profile");
  assert.deepEqual(entry(c, "roles.board-product.model"), { value: "opus", source: "defaults" });
  assert.deepEqual(problems(c), []);
});

test("floor", (t) => {
  assert.equal(ALLOWED_MODEL.source, "^(sonnet|opus|fable|claude-(sonnet|opus|fable)-[a-z0-9-]+)$");
  for (const model of ["haiku", "claude-haiku-5-5", "opus-lite", "sonnet-lite", "claude-sonnet", "Opus", "Sonnet"]) {
    const c = load(t, [...VALID, `roles.builder.model: ${model}`]);
    assert.deepEqual(codes(problems(c)), ["model-below-floor"], model);
    assert.throws(
      () => roleConfig(c, "builder"),
      (e: unknown) => e instanceof FactoryError && e.code === "model-below-floor" && e.exitCode === 65,
    );
  }
  for (const model of ["claude-opus-5-5", "fable", "opus", "claude-fable-1"]) {
    const c = load(t, [...VALID, `roles.task-reviewer.model: ${model}`]);
    assert.deepEqual(problems(c), [], model);
    assert.equal(roleConfig(c, "task-reviewer").model, model);
  }
  // Sonnet passes the model floor, but ranks below the task reviewer's own default (opus).
  for (const model of ["sonnet", "claude-sonnet-5-5"]) {
    const c = load(t, [...VALID, `roles.task-reviewer.model: ${model}`]);
    assert.deepEqual(codes(problems(c)), ["standing-compromise"], model);
    assert.equal(roleConfig(c, "task-reviewer").model, model);
  }
  for (const model of ["sonnet", "claude-sonnet-5-5"]) {
    const c = load(t, [...VALID, `roles.builder.model: ${model}`]);
    assert.deepEqual(problems(c), [], model);
    assert.equal(roleConfig(c, "builder").model, model);
  }
  const fromProfile = load(t, VALID, ["roles.builder.model: haiku"]);
  assert.deepEqual(codes(problems(fromProfile)), ["model-below-floor"], "profile");
  const fromProject = load(t, [...VALID, "roles.task-reviewer.model: claude-haiku-5-5"]);
  assert.deepEqual(codes(problems(fromProject)), ["model-below-floor"], "project");
  const inStage = load(t, [...VALID, "stages.hardening.roles.builder.model: haiku"]);
  assert.deepEqual(codes(problems(inStage)), ["model-below-floor"]);
  const sonnetInStage = load(t, [...VALID, "stages.hardening.roles.builder.model: sonnet"]);
  assert.deepEqual(problems(sonnetInStage), []);
});

test("push.remote outside the project", (t) => {
  const isCode = (code: string) => (e: unknown) => e instanceof FactoryError && e.code === code;
  assert.throws(() => load(t, VALID, ["push.remote: origin"]), isCode("project-only-key"));
  assert.throws(() => load(t, VALID, ["stages.building.push.remote: origin"]), isCode("project-only-key"));
  assert.throws(() => load(t, [...VALID, "stages.building.push.remote: origin"]), isCode("project-only-key"));
  assert.throws(() => load(t, VALID, ["repo: /tmp/elsewhere"]), isCode("project-only-key"));
  const preset = "presets.all-decisions.gates.plan: coordinator";
  assert.throws(() => load(t, [...VALID, preset]), isCode("defaults-only-key"));
  assert.throws(() => load(t, VALID, ["shapes.tool.parallel.builders: 2"]), isCode("defaults-only-key"));

  const s = setup(t, VALID, ["push.remote: origin"]);
  const r = run(["check"], s.home, s.workspace);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^project-only-key: /);

  const allowed = load(t, [...VALID, "push.remote: origin"]);
  assert.deepEqual(entry(allowed, "push.remote"), { value: "origin", source: "project" });
});

test("auto-resume is off by default, takes off or on from any layer, and nothing else", (t) => {
  assert.deepEqual(entry(load(t, VALID), "auto-resume"), { value: "off", source: "defaults" });
  assert.deepEqual(entry(load(t, VALID, ["auto-resume: on"]), "auto-resume"), { value: "on", source: "profile" });
  const over = load(t, [...VALID, "auto-resume: off"], ["auto-resume: on"]);
  assert.deepEqual(entry(over, "auto-resume"), { value: "off", source: "project" });
  assert.deepEqual(problems(over), []);
  assert.deepEqual(problems(load(t, [...VALID, "auto-resume: yes"])), ["bad-value: auto-resume = yes  (project)"]);
});

test("scope is the project's alone: empty or a repo-relative folder", (t) => {
  for (const [line, value] of [
    ["scope: services/api", "services/api"],
    ["scope: ", ""],
  ] as const) {
    const c = load(t, [...VALID, line]);
    assert.deepEqual(problems(c), [], line);
    assert.deepEqual(entry(c, "scope"), { value, source: "project" }, line);
  }
  for (const value of ["/srv/api", "~/api", "a/../b"]) {
    assert.deepEqual(codes(problems(load(t, [...VALID, `scope: ${value}`]))), ["bad-value"], value);
  }
  const isProjectOnly = (e: unknown) => e instanceof FactoryError && e.code === "project-only-key" && e.exitCode === 65;
  assert.throws(() => load(t, VALID, ["scope: api"]), isProjectOnly);
  assert.throws(() => load(t, [...VALID, "stages.building.scope: api"]), isProjectOnly);
});

test("size fills the budgets no line sets, from the defaults' table", (t) => {
  const table = {
    small: { "budget.design-lines": "300", "budget.plan-lines": "400", "budget.review-rounds": "1" },
    medium: { "budget.design-lines": "800", "budget.plan-lines": "1200", "budget.review-rounds": "2" },
    large: { "budget.design-lines": "2000", "budget.plan-lines": "2500", "budget.review-rounds": "3" },
  };
  for (const [size, budgets] of Object.entries(table)) {
    const c = load(t, [...VALID, `size: ${size}`]);
    assert.deepEqual(problems(c), [], size);
    assert.deepEqual(entry(c, "size"), { value: size, source: "project" });
    for (const [key, value] of Object.entries(budgets)) {
      assert.deepEqual(entry(c, key), { value, source: `size:${size}@project` }, `${size} ${key}`);
    }
  }

  const set = load(t, [...VALID, "size: small", "stages.building.budget.review-rounds: 2"], ["budget.design-lines: 500"]);
  assert.deepEqual(problems(set), []);
  assert.deepEqual(entry(set, "budget.design-lines"), { value: "500", source: "profile" });
  assert.deepEqual(entry(set, "budget.review-rounds"), { value: "2", source: "stage:building@project" });
  assert.deepEqual(entry(set, "budget.plan-lines"), { value: "400", source: "size:small@project" });

  const none = load(t, VALID);
  assert.deepEqual([...none.values.keys()].filter((k) => k.startsWith("budget.")), []);
  const s = setup(t, VALID);
  const get = run(["get", "budget.design-lines"], s.home, s.workspace);
  assert.equal(get.status, 1);
  assert.match(get.stderr, /not-set: budget\.design-lines/);
});

test("size is the project's alone, and the budgets take only their forms", (t) => {
  const isCode = (code: string) => (e: unknown) => e instanceof FactoryError && e.code === code && e.exitCode === 65;
  assert.throws(() => load(t, VALID, ["size: small"]), isCode("project-only-key"));
  assert.throws(() => load(t, [...VALID, "stages.building.size: small"]), isCode("project-only-key"));
  assert.throws(() => load(t, VALID, ["sizes.small.budget.design-lines: 100"]), isCode("defaults-only-key"));
  for (const line of [
    "size: tiny",
    "size: unset",
    "budget.design-lines: 0",
    "budget.plan-lines: 100000",
    "budget.review-rounds: 10",
  ]) {
    const key = line.slice(0, line.indexOf(":"));
    const found = problems(load(t, [...VALID, line])).filter((p) => p.includes(` ${key} = `));
    assert.deepEqual(codes(found), ["bad-value"], line);
  }

  // A defaults line under `sizes.` names a size and a budget, or it is unknown.
  const s = setup(t, VALID);
  const defaults = parseFactoryBlock(readFileSync(join(root, "defaults/factory.md"), "utf8"), "defaults");
  const project = parseFactoryBlock(block(VALID), "project");
  for (const [key, value, code] of [
    ["sizes.tiny.budget.design-lines", "100", "unknown-key"],
    ["sizes.small.parallel.builders", "2", "unknown-key"],
    ["sizes.small.budget.design-lines", "0", "bad-value"],
  ] as const) {
    const withLine = { source: "defaults", entries: new Map([...defaults.entries, [key, value]]) };
    const c = resolveLayers({ defaults: withLine, profile: undefined, project }, s.workspace, s.l);
    const found = problems(c).filter((p) => p.includes(` ${key} = `));
    assert.deepEqual(codes(found), [code], key);
  }
});

test("size fills fix-rounds.cap beneath the size, and the defaults' line is the fallback", (t) => {
  for (const [size, cap] of [["small", "3"], ["medium", "5"], ["large", "5"]] as const) {
    const c = load(t, [...VALID, `size: ${size}`]);
    assert.deepEqual(problems(c), [], size);
    assert.deepEqual(entry(c, "fix-rounds.cap"), { value: cap, source: `size:${size}@project` }, size);
  }
  assert.deepEqual(entry(load(t, VALID), "fix-rounds.cap"), { value: "5", source: "defaults" });

  // A line above the defaults wins over the size: the profile's, a stage line of the project's.
  const profile = load(t, [...VALID, "size: small"], ["fix-rounds.cap: 4"]);
  assert.deepEqual(entry(profile, "fix-rounds.cap"), { value: "4", source: "profile" });
  const stage = load(t, [...VALID, "size: small", "stages.building.fix-rounds.cap: 6"]);
  assert.deepEqual(entry(stage, "fix-rounds.cap"), { value: "6", source: "stage:building@project" });

  // The size fills over the defaults' own stage lines too (R82).
  const s = setup(t, VALID);
  const defaults = parseFactoryBlock(readFileSync(join(root, "defaults/factory.md"), "utf8"), "defaults");
  const entries = new Map([...defaults.entries, ["stages.building.fix-rounds.cap", "7"]]);
  const withStage = { source: "defaults", entries };
  const small = parseFactoryBlock(block([...VALID, "size: small"]), "project");
  const c = resolveLayers({ defaults: withStage, profile: undefined, project: small }, s.workspace, s.l);
  assert.deepEqual(entry(c, "fix-rounds.cap"), { value: "3", source: "size:small@project" });
  const none = parseFactoryBlock(block(VALID), "project");
  const unsized = resolveLayers({ defaults: withStage, profile: undefined, project: none }, s.workspace, s.l);
  assert.deepEqual(entry(unsized, "fix-rounds.cap"), { value: "7", source: "stage:building@defaults" });
});

test("--size fills the budgets and the cap from that size's row", (t) => {
  const s = setup(t, [...VALID, "size: small"]);
  const get = run(["get", "budget.design-lines", "--size", "medium"], s.home, s.workspace);
  assert.deepEqual([get.status, get.stdout], [0, "800\n"]);
  const cap = run(["get", "fix-rounds.cap", "--size", "medium"], s.home, s.workspace);
  assert.deepEqual([cap.status, cap.stdout], [0, "5\n"]);
  const own = run(["get", "fix-rounds.cap"], s.home, s.workspace);
  assert.deepEqual([own.status, own.stdout], [0, "3\n"]);

  const show = run(["show", "--size", "large"], s.home, s.workspace);
  assert.equal(show.status, 0, show.stderr);
  const lines = show.stdout.split("\n");
  assert.ok(lines.includes("budget.plan-lines = 2500  (size:large@--size)"), show.stdout);
  assert.ok(lines.includes("fix-rounds.cap = 5  (size:large@--size)"), show.stdout);
  assert.ok(lines.includes("size = small  (project)"), show.stdout);

  const c = loadConfig(s.workspace, s.l, { size: "large" });
  assert.deepEqual(entry(c, "budget.review-rounds"), { value: "3", source: "size:large@--size" });
  // A line still wins over the size given, and a project with no size takes it too.
  const unsized = setup(t, VALID, ["budget.plan-lines: 900"]);
  const filled = loadConfig(unsized.workspace, unsized.l, { size: "small" });
  assert.deepEqual(entry(filled, "budget.plan-lines"), { value: "900", source: "profile" });
  assert.deepEqual(entry(filled, "budget.design-lines"), { value: "300", source: "size:small@--size" });

  const tiny = run(["get", "budget.design-lines", "--size", "tiny"], s.home, s.workspace);
  assert.equal(tiny.status, 64);
  assert.match(tiny.stderr, /usage: factory-config/);
});

test("intake.default-size is project, and small at maintaining", (t) => {
  assert.deepEqual(entry(load(t, VALID), "intake.default-size"), { value: "project", source: "defaults" });
  const maintaining = load(t, ["project: demo", "repo: ~/code/demo", "stage: maintaining"]);
  assert.deepEqual(problems(maintaining), []);
  assert.deepEqual(entry(maintaining, "intake.default-size"), { value: "small", source: "stage:maintaining@defaults" });
  for (const value of ["project", "small", "medium", "large"]) {
    assert.deepEqual(problems(load(t, VALID, [`intake.default-size: ${value}`])), [], value);
  }
  assert.deepEqual(problems(load(t, [...VALID, "intake.default-size: tiny"])), [
    "bad-value: intake.default-size = tiny  (project)",
  ]);
});

test("the time caps", (t) => {
  const c = load(t, VALID);
  assert.deepEqual(entry(c, "timeout.minutes"), { value: "120", source: "defaults" });
  for (const role of ["builder", "task-reviewer", "architect", "privacy-reviewer"]) {
    assert.equal(roleTimeout(c, role), 120, role);
  }

  const builder = load(t, [...VALID, "roles.builder.timeout-minutes: 30"]);
  assert.deepEqual(problems(builder), []);
  assert.equal(roleTimeout(builder, "builder"), 30);
  assert.equal(roleTimeout(builder, "task-reviewer"), 120);

  const both = load(t, [...VALID, "roles.builder.timeout-minutes: 30"], ["timeout.minutes: 999"]);
  assert.deepEqual(problems(both), []);
  assert.equal(roleTimeout(both, "builder"), 30);
  assert.equal(roleTimeout(both, "task-reviewer"), 999);

  // With no line at all, the cap is 120.
  c.values.delete("timeout.minutes");
  assert.equal(roleTimeout(c, "builder"), 120);

  for (const line of ["timeout.minutes: 0", "timeout.minutes: 1000", "roles.builder.timeout-minutes: x"]) {
    const key = line.slice(0, line.indexOf(":"));
    const found = problems(load(t, [...VALID, line]));
    assert.deepEqual(found, [`bad-value: ${key} = ${line.slice(key.length + 2)}  (project)`], line);
  }
});

test("a sizes line holds a budget or fix-rounds.cap, and nothing else", (t) => {
  const s = setup(t, VALID);
  const defaults = parseFactoryBlock(readFileSync(join(root, "defaults/factory.md"), "utf8"), "defaults");
  const project = parseFactoryBlock(block(VALID), "project");
  for (const [key, value, code] of [
    ["sizes.small.parallel.checks", "2", "unknown-key"],
    ["sizes.small.timeout.minutes", "30", "unknown-key"],
    ["sizes.small.fix-rounds.cap", "0", "bad-value"],
  ] as const) {
    const withLine = { source: "defaults", entries: new Map([...defaults.entries, [key, value]]) };
    const c = resolveLayers({ defaults: withLine, profile: undefined, project }, s.workspace, s.l);
    const found = problems(c).filter((p) => p.includes(` ${key} = `));
    assert.deepEqual(codes(found), [code], key);
  }
});

test("unknown key", (t) => {
  const c = load(t, [...VALID, "rolse.builder.model: opus", "roles.builder.colour: red", "gates.lunch: owner"]);
  const found = problems(c);
  assert.deepEqual(codes(found), ["unknown-key", "unknown-key", "unknown-key"]);
  assert.ok(found.some((p) => p.includes("rolse.builder.model")));
});

test("bad values", (t) => {
  const c = load(t, [
    "project: Demo Project",
    "repo: code/demo",
    "stage: shipping",
    "parallel.builders: 12",
    "roles.builder.effort: extreme",
    "gates.intent: owner",
    "sandbox.code-root: repos",
  ]);
  const found = problems(c);
  assert.equal(found.length, 7, found.join("\n"));
  assert.ok(
    found.every((p) => p.startsWith("bad-value: ")),
    found.join("\n"),
  );
  assert.deepEqual(codes(problems(load(t, ["stage: building"]))), ["missing-key", "missing-key"]);
});

test("a main-branch whose first component, case-folded, is factory, spike or work is bad-value, in check too", (t) => {
  for (const name of ["factory/r0057", "Work/x", "spike/s1", "work", "FACTORY"]) {
    assert.deepEqual(problems(load(t, [...VALID, `main-branch: ${name}`])), [`bad-value: main-branch = ${name}  (project)`], name);
  }
  for (const name of ["main", "trunk", "release/factory", "workshop", "factory-x/y"]) {
    assert.deepEqual(problems(load(t, [...VALID, `main-branch: ${name}`])), [], name);
  }
  const s = setup(t, [...VALID, "main-branch: factory/r0057"]);
  const r = run(["check"], s.home, s.workspace);
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.stdout, "bad-value: main-branch = factory/r0057  (project)\n");
});

test("custom role", (t) => {
  const lines = [...VALID, "roles.privacy-reviewer.model: opus", "roles.privacy-reviewer.effort: high"];
  const s = setup(t, lines);
  const c = loadConfig(s.workspace, s.l);
  assert.deepEqual(codes(validate(c, knownRoles(s.workspace, s.l), [], ENGINES)), ["unknown-role", "unknown-role"]);
  assert.equal(run(["check"], s.home, s.workspace).status, 1);

  mkdirSync(join(s.workspace, "roles"));
  writeFileSync(join(s.workspace, "roles/privacy-reviewer.md"), "# Privacy reviewer\n");
  assert.deepEqual(validate(c, knownRoles(s.workspace, s.l), [], ENGINES), []);
  assert.equal(run(["check"], s.home, s.workspace).status, 0);
  assert.deepEqual(roleConfig(c, "privacy-reviewer"), {
    name: "privacy-reviewer",
    enabled: true,
    model: "opus",
    effort: "high",
    engine: "claude",
    fableFallback: false,
  });

  const noEffort = load(t, [...VALID, "roles.privacy-reviewer.model: opus"]);
  assert.deepEqual(codes(validate(noEffort, [...knownRoles(s.workspace, s.l), "privacy-reviewer"], [], ENGINES)), ["missing-key"]);
  assert.throws(() => roleConfig(noEffort, "privacy-reviewer"), FactoryError);
});

test("a missing profile is fine", (t) => {
  const s = setup(t, VALID);
  const c = loadConfig(s.workspace, s.l);
  assert.ok([...c.values.values()].every((v) => !v.source.includes("profile")));
  assert.deepEqual(validate(c, knownRoles(s.workspace, s.l), [], ENGINES), []);
  assert.equal(c.workspace, s.workspace);
});

test("repo with ~/ expands against the temp HOME", (t) => {
  const s = setup(t, VALID);
  const c = loadConfig(s.workspace, s.l);
  assert.deepEqual(entry(c, "repo"), { value: join(s.home, "code/demo"), source: "project" });
  // The defaults deny no extra path: the installed plugin's own folder is always denied by the profile.
  assert.equal(entry(c, "sandbox.deny-read"), undefined);
  assert.deepEqual(entry(c, "sandbox.code-root"), { value: join(s.home, "repos"), source: "defaults" });
});

test("a sandbox.code-root that is the home or above it is refused, with a reason", (t) => {
  const s = setup(t, VALID);
  const problemsWith = (root: string): string[] => {
    mkdirSync(join(s.home, ".config/software-factory"), { recursive: true });
    writeFileSync(join(s.home, ".config/software-factory/profile.md"), block([`sandbox.code-root: ${root}`]));
    return validate(loadConfig(s.workspace, s.l), knownRoles(s.workspace, s.l), [], ENGINES);
  };
  for (const root of [s.home, `${s.home}/`, "~/", dirname(s.home), "/", s.home.replace(/^\/private\/var\//, "/var/")]) {
    const found = problemsWith(root);
    assert.equal(found.length, 1, `${root}: ${found.join("\n")}`);
    assert.match(found[0]!, /^code-root-holds-home: sandbox\.code-root = .*  \(profile\) — /, found.join("\n"));
    assert.match(found[0]!, /Claude Code/, found.join("\n"));
  }
  for (const root of [join(s.home, "repos"), "/opt/src", `${s.home}-other`]) {
    assert.deepEqual(problemsWith(root), [], root);
  }
  problemsWith("~/");
  const check = run(["check", "--workspace", s.workspace], s.home, s.workspace);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /^code-root-holds-home: sandbox\.code-root = /);
});

test("a repo that is the home or above, or is or holds a workspace, root or the code root, is refused", (t) => {
  const s = setup(t, VALID);
  const problemsWith = (repo: string): string[] => {
    writeFileSync(join(s.workspace, "factory.md"), block([...VALID.filter((l) => !l.startsWith("repo:")), `repo: ${repo}`]));
    return validate(loadConfig(s.workspace, s.l), knownRoles(s.workspace, s.l), [], ENGINES);
  };
  const wide = ["~/", dirname(s.home), s.workspace, dirname(s.workspace), s.l.factoriesRoot, s.l.worktreesRoot];
  // The default code root (~/repos), and the home folder spelled in another case.
  wide.push("~/repos", s.home.toUpperCase());
  for (const repo of wide) {
    const found = problemsWith(repo);
    assert.equal(found.length, 1, `${repo}: ${found.join("\n")}`);
    assert.match(found[0]!, /^repo-too-wide: repo = .*  \(project\) — it /, found.join("\n"));
  }
  for (const repo of ["~/code/demo", join(s.l.factoriesRoot, "demo/repo")]) {
    assert.deepEqual(problemsWith(repo), [], repo);
  }
});

test("parseConfigArgs", () => {
  assert.deepEqual(parseConfigArgs(["show", "--workspace", "/w"]), { command: "show", workspace: "/w" });
  assert.deepEqual(parseConfigArgs(["get", "roles.builder.model", "--workspace", "/w"]), {
    command: "get",
    key: "roles.builder.model",
    workspace: "/w",
  });
  assert.equal(parseConfigArgs(["check"]).workspace, process.cwd());
  assert.deepEqual(parseConfigArgs(["show", "--size", "medium", "--workspace", "/w"]), {
    command: "show",
    size: "medium",
    workspace: "/w",
  });
  const bad = [[], ["get"], ["show", "extra"], ["frobnicate"], ["check", "--bogus"], ["show", "--size", "tiny"]];
  for (const argv of bad) {
    assert.throws(
      () => parseConfigArgs(argv),
      (e: unknown) => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64,
      argv.join(" "),
    );
  }
});

test("CLI", (t) => {
  const s = setup(t, VALID);
  const elsewhere = tempDir(t);

  const show = run(["show"], s.home, s.workspace);
  assert.equal(show.status, 0, show.stderr);
  assert.ok(show.stdout.split("\n").includes("roles.builder.model = sonnet  (defaults; floor sonnet)"));
  assert.ok(show.stdout.split("\n").includes("project = demo  (project)"));

  const get = run(["get", "roles.builder.model", "--workspace", s.workspace], s.home, elsewhere);
  assert.deepEqual([get.status, get.stdout], [0, "sonnet\n"]);
  assert.equal(run(["get", "no.such.key", "--workspace", s.workspace], s.home, elsewhere).status, 1);

  const clean = run(["check", "--workspace", s.workspace], s.home, elsewhere);
  assert.deepEqual([clean.status, clean.stdout], [0, ""]);

  writeFileSync(join(s.workspace, "factory.md"), block([...VALID, "roles.builder.model: haiku", "fix-rounds.cap: 0"]));
  const dirty = run(["check"], s.home, s.workspace);
  assert.equal(dirty.status, 1);
  assert.deepEqual(codes(dirty.stdout.trimEnd().split("\n")).sort(), ["bad-value", "model-below-floor"]);

  writeFileSync(join(s.workspace, "factory.md"), block(["project: a", "project: b"]));
  const broken = run(["check"], s.home, s.workspace);
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /^config-duplicate: /);
  assert.equal(broken.stdout.trimEnd().split("\n").length, 1);
  assert.match(broken.stderr, /stops at the first/);

  for (const command of [["show"], ["check"], ["get", "project"]]) {
    assert.equal(run(command, s.home, elsewhere).status, 64, command.join(" "));
  }
  const usage = run([], s.home, s.workspace);
  assert.equal(usage.status, 64);
  assert.match(usage.stderr, /usage: factory-config/);
});

test("sandbox.writable counts only from the owner's profile: from factory.md or a stage line, check reports it (ruling S14)", (t) => {
  const outside = (lines: string[], profile?: string[]): string[] =>
    problems(load(t, lines, profile)).filter((p) => p.startsWith("writable-outside-profile: "));
  const project = outside([...VALID, "sandbox.writable: /tmp/cache"]);
  assert.equal(project.length, 1, project.join("\n"));
  assert.match(project[0] ?? "", /^writable-outside-profile: sandbox\.writable = \/tmp\/cache {2}\(project\) — /);
  const stage = outside([...VALID, "stages.building.sandbox.writable: /tmp/cache"]);
  assert.match(stage[0] ?? "", /\(stage:building@project\) — /);
  // A stage line of the profile's is refused too: the project picks the stage.
  const profileStage = outside(VALID, ["stages.building.sandbox.writable: /tmp/cache"]);
  assert.match(profileStage[0] ?? "", /\(stage:building@profile\) — /);
  // From the profile itself, it counts.
  assert.deepEqual(outside(VALID, ["sandbox.writable: /tmp/cache"]), []);

  const s = setup(t, [...VALID, "sandbox.writable: /tmp/cache"]);
  const r = run(["check"], s.home, s.workspace);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /writable-outside-profile: sandbox\.writable = \/tmp\/cache {2}\(project\)/);
});

test("a push.private-remotes URL that carries a credential is bad-value, and its value is never shown", (t) => {
  const listed = "git@github.com:sample-owner/sample-app.git";
  for (const url of ["https://sample-user:sample-token@example.invalid/o/n.git", "https://sample-token@github.com/o/n.git"]) {
    const value = `${listed}, ${url}`;
    const found = problems(load(t, VALID, [`push.private-remotes: ${value}`]));
    assert.deepEqual(codes(found), ["bad-value"], url);
    assert.ok(!found.join("\n").includes("sample-token"), url);
    const s = setup(t, VALID, [`push.private-remotes: ${value}`]);
    for (const args of [["check"], ["show"], ["get", "push.private-remotes"]]) {
      const r = run(args, s.home, s.workspace);
      assert.ok(!(r.stdout + r.stderr).includes("sample-token"), `${args.join(" ")}: ${url}`);
    }
    assert.match(run(["get", "push.private-remotes"], s.home, s.workspace).stdout, /^\(withheld: /);
  }
  // The ssh forms carry a user, no credential.
  for (const ok of [listed, "ssh://git@github.com/sample-owner/sample-app.git"]) {
    assert.deepEqual(codes(problems(load(t, VALID, [`push.private-remotes: ${ok}`]))), [], ok);
  }
});

test("push.private-remotes counts only from the owner's profile, and holds URLs separated by `,` (Task 35)", (t) => {
  const url = "git@github.com:sample-owner/sample-app.git";
  const outside = (lines: string[], profile?: string[]): string[] =>
    problems(load(t, lines, profile)).filter((p) => p.startsWith("remotes-outside-profile: "));
  const project = outside([...VALID, `push.private-remotes: ${url}`]);
  assert.equal(project.length, 1, project.join("\n"));
  assert.match(project[0] ?? "", /^remotes-outside-profile: push\.private-remotes = \S+ {2}\(project\) — /);
  assert.match(outside([...VALID, `stages.building.push.private-remotes: ${url}`])[0] ?? "", /\(stage:building@project\) — /);
  assert.match(outside(VALID, [`stages.building.push.private-remotes: ${url}`])[0] ?? "", /\(stage:building@profile\) — /);
  assert.deepEqual(outside(VALID, [`push.private-remotes: ${url}`]), []);
  // An empty line elsewhere grants nothing, so nothing is reported.
  assert.deepEqual(outside([...VALID, "push.private-remotes: "]), []);

  const value = (v: string): string[] => codes(problems(load(t, VALID, [`push.private-remotes: ${v}`])));
  assert.deepEqual(value(`${url}, https://github.com/sample-owner/b.git ,/samples/c.git`), []);
  assert.deepEqual(value(""), []);
  for (const bad of [`${url},,/samples/c.git`, `${url},`, "/samples/my repo.git"]) {
    assert.deepEqual(value(bad), ["bad-value"], bad);
  }

  const s = setup(t, [...VALID, `push.private-remotes: ${url}`]);
  const r = run(["check"], s.home, s.workspace);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /remotes-outside-profile: push\.private-remotes = \S+ {2}\(project\)/);
});

test("deploy.local.approved counts only from the owner's profile, and holds <repo path>:<sha256> entries (Task 36, ruling S20)", (t) => {
  const approval = `/Users/me/sample-app:${"a1".repeat(32)}`;
  const outside = (lines: string[], profile?: string[]): string[] =>
    problems(load(t, lines, profile)).filter((p) => p.startsWith("approval-outside-profile: "));
  const project = outside([...VALID, `deploy.local.approved: ${approval}`]);
  assert.equal(project.length, 1, project.join("\n"));
  assert.match(project[0] ?? "", /^approval-outside-profile: deploy\.local\.approved = \S+ {2}\(project\) — /);
  const stageLine = `stages.building.deploy.local.approved: ${approval}`;
  assert.match(outside([...VALID, stageLine])[0] ?? "", /\(stage:building@project\) — /);
  assert.match(outside(VALID, [stageLine])[0] ?? "", /\(stage:building@profile\) — /);
  assert.deepEqual(outside(VALID, [`deploy.local.approved: ${approval}`]), []);
  assert.deepEqual(outside([...VALID, "deploy.local.approved: "]), []);

  const value = (v: string): string[] => codes(problems(load(t, VALID, [`deploy.local.approved: ${v}`])));
  assert.deepEqual(value(`${approval}, /Users/me/My Code/other-app:${"0".repeat(64)}`), []);
  assert.deepEqual(value(""), []);
  const hex = "a1".repeat(32);
  for (const bad of [
    `${approval},`,
    "sample-app",
    `/Users/me/sample-app:${hex.toUpperCase()}`,
    `sample-app:${hex}`,
    `/Users/me/sample-app:${hex.slice(2)}`,
    `/Users/me/a,b:${hex}`,
  ]) {
    assert.deepEqual(value(bad), ["bad-value"], bad);
  }
  const cap = (v: string): string[] => codes(problems(load(t, [...VALID, `deploy.timeout-minutes: ${v}`])));
  assert.deepEqual(cap("10"), []);
  for (const bad of ["0", "1000", "ten"]) assert.deepEqual(cap(bad), ["bad-value"], bad);

  const s = setup(t, [...VALID, `deploy.local.approved: ${approval}`]);
  const r = run(["check"], s.home, s.workspace);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /approval-outside-profile: deploy\.local\.approved = \S+ {2}\(project\)/);
});

/** A synthetic Copilot table: ids of each family that no plan offers. */
const TABLE = [
  "engines.copilot.models.sonnet: claude-sonnet-0.test",
  "engines.copilot.models.opus: claude-opus-0.test",
  "engines.copilot.models.fable: claude-fable-0.test",
];
const LOGIN_HINT = ' to your profile (README, "The workers\' login")';

test("engine names a registered engine, at every key that takes one", (t) => {
  for (const line of ["engine: nope", "roles.builder.engine: nope", "engines.nope.fable: none"]) {
    const [key, value] = line.split(": ");
    assert.deepEqual(problems(load(t, [...VALID, line])), [`unknown-engine: ${key} = ${value}  (project)`], line);
  }
});

test("each role with a model line gets its engine from engine's layer", (t) => {
  const s = setup(t, VALID);
  const c = loadConfig(s.workspace, s.l);
  assert.deepEqual(entry(c, "engine"), { value: "claude", source: "defaults" });
  assert.deepEqual(entry(c, "roles.design-reviewer.engine"), { value: "claude", source: "engine@defaults" });
  const shown = run(["show"], s.home, s.workspace).stdout.split("\n");
  assert.ok(shown.includes("engine = claude  (defaults)"), shown.join("\n"));
  assert.ok(shown.includes("roles.design-reviewer.engine = claude  (engine@defaults)"), shown.join("\n"));

  const copilot = load(t, VALID, ["engine: copilot", ...TABLE]);
  for (const role of ROLES) {
    assert.deepEqual(entry(copilot, `roles.${role}.engine`), { value: "copilot", source: "engine@profile" }, role);
  }
  assert.equal(roleConfig(copilot, "builder").engine, "copilot");
  assert.deepEqual(problems(copilot), []);

  const pinned = load(t, VALID, ["engine: copilot", ...TABLE, "roles.builder.engine: claude"]);
  assert.deepEqual(entry(pinned, "roles.builder.engine"), { value: "claude", source: "profile" });
  assert.equal(roleConfig(pinned, "builder").engine, "claude");

  // With no engine line at any layer, a role's engine is Claude.
  const l = layout({ HOME: tempDir(t) });
  const bare = resolveLayers(
    {
      defaults: parseFactoryBlock(block(["roles.builder.model: sonnet", "roles.builder.effort: high"]), "defaults"),
      profile: undefined,
      project: parseFactoryBlock(block(VALID), "project"),
    },
    tempDir(t),
    l,
  );
  assert.equal(entry(bare, "roles.builder.engine"), undefined);
  assert.equal(roleConfig(bare, "builder").engine, "claude");
});

test("engines.<name>.fable takes available or none; other engines keys are unknown", (t) => {
  assert.deepEqual(problems(load(t, [...VALID, "engines.claude.fable: none"])), []);
  assert.deepEqual(problems(load(t, [...VALID, "engines.copilot.fable: available"])), []);
  assert.deepEqual(problems(load(t, [...VALID, "engines.claude.fable: maybe"])), [
    "bad-value: engines.claude.fable = maybe  (project)",
  ]);
  assert.deepEqual(problems(load(t, VALID, ["engines.claude.models.opus: claude-opus-x"])), [
    "unknown-key: engines.claude.models.opus = claude-opus-x  (profile)",
  ]);
  assert.deepEqual(problems(load(t, [...VALID, "engines.copilot.color: red"])), [
    "unknown-key: engines.copilot.color = red  (project)",
  ]);
});

test("the Copilot table counts only from the profile itself", (t) => {
  const why =
    " — it is honoured only from the owner's profile, ~/.config/software-factory/profile.md, never a stage line: " +
    "the owner adds it there";
  const line = "engines.copilot.models.opus: claude-opus-0.test";
  assert.deepEqual(problems(load(t, [...VALID, line])), [
    `model-table-outside-profile: engines.copilot.models.opus = claude-opus-0.test  (project)${why}`,
  ]);
  assert.deepEqual(problems(load(t, VALID, [`stages.building.${line}`])), [
    `model-table-outside-profile: engines.copilot.models.opus = claude-opus-0.test  (stage:building@profile)${why}`,
  ]);
  assert.deepEqual(problems(load(t, VALID, [line])), []);
  const defaults = readFileSync(join(root, "defaults/factory.md"), "utf8");
  assert.ok(!defaults.split("\n").some((l) => l.startsWith("engines.copilot.models.")));
});

test("a table line's id is of its model's family", (t) => {
  const lineProblems = (model: string, id: string): string[] =>
    problems(load(t, VALID, [`engines.copilot.models.${model}: ${id}`]));
  for (const [model, id] of [
    ["opus", "claude-sonnet-4.5"],
    ["opus", "auto"],
    ["opus", "gpt-5"],
    ["haiku", "claude-haiku-4.5"],
    ["sonnet", "claude-haiku-0.test"],
    ["fable", "claude-opus-0.test"],
    ["claude-sonnet-5", "claude-opus-0.test"],
  ] as const) {
    assert.deepEqual(
      lineProblems(model, id),
      [`model-below-floor: engines.copilot.models.${model} = ${id}  (profile)`],
      `${model}: ${id}`,
    );
  }
  assert.deepEqual(lineProblems("opus", "Claude Opus"), ["bad-value: engines.copilot.models.opus = Claude Opus  (profile)"]);
  assert.deepEqual(lineProblems("sonnet", "claude-sonnet-0.test"), []);
  assert.deepEqual(lineProblems("claude-opus-5-5", "claude-opus-0.test"), []);
});

test("model-unmapped names the line to add", (t) => {
  assert.deepEqual(problems(load(t, VALID, ["roles.builder.engine: copilot"])), [
    `model-unmapped: roles.builder.model = sonnet  (defaults) — add engines.copilot.models.sonnet${LOGIN_HINT}`,
  ]);

  const twoMapped = ["engine: copilot", "engines.copilot.fable: available", TABLE[0] ?? "", TABLE[1] ?? ""];
  const fableHint =
    " — add engines.copilot.models.fable to your profile, or set engines.copilot.fable: none to run it on Opus at xhigh";
  const fableRoles = [
    "design-checker",
    "design-reviewer",
    "architecture-reviewer",
    "security-reviewer",
    "board-architecture",
    "board-risk",
  ];
  assert.deepEqual(
    problems(load(t, VALID, twoMapped)),
    fableRoles.map((role) => `model-unmapped: roles.${role}.model = fable  (defaults)${fableHint}`),
  );
  // A shape turns no role off, so prototype's roles are asked for their lines too; a disabled role isn't.
  const prototype = problems(load(t, ["project: demo", "repo: ~/code/demo", "shape: prototype"], twoMapped));
  assert.deepEqual(prototype, fableRoles.map((role) => `model-unmapped: roles.${role}.model = fable  (defaults)${fableHint}`));
  const off = problems(load(t, VALID, [...twoMapped, "roles.board-risk.enabled: false"]));
  assert.ok(!off.some((p) => p.includes("roles.board-risk.")), off.join("\n"));
  assert.ok(off.some((p) => p.includes("roles.design-checker.")), off.join("\n"));

  // Review Focus 3: a full name maps by its exact spelling, never by its family's alias.
  const fullName = load(
    t,
    [...VALID, "roles.task-reviewer.model: claude-opus-5-5"],
    ["roles.task-reviewer.engine: copilot", TABLE[1] ?? ""],
  );
  assert.deepEqual(problems(fullName), [
    `model-unmapped: roles.task-reviewer.model = claude-opus-5-5  (project) — add engines.copilot.models.claude-opus-5-5${LOGIN_HINT}`,
  ]);
});

test("effort-unsupported and effort-unverified, by the mapped id", (t) => {
  const verified: Engine = {
    ...copilotEngine,
    effortsFor: (id) => (id === "claude-opus-0.test" ? ["low", "medium", "high"] : undefined),
  };
  const unverified: Engine = { ...copilotEngine, effortsFor: () => undefined };
  const profile = ["roles.task-reviewer.engine: copilot", TABLE[1] ?? ""];
  const c = load(t, VALID, profile);
  assert.deepEqual(problems(c, [claudeEngine, verified]), [
    "effort-unsupported: roles.task-reviewer.effort = xhigh  (defaults) — claude-opus-0.test on copilot takes low|medium|high",
  ]);
  assert.deepEqual(configNotes(c, [claudeEngine, verified]), []);
  assert.deepEqual(problems(c, [claudeEngine, unverified]), []);
  assert.deepEqual(configNotes(c, [claudeEngine, unverified]), [
    "note effort-unverified: engines.copilot.models.opus = claude-opus-0.test",
  ]);

  // A check role turned off is a standing compromise, and its engine isn't asked about its effort.
  const off = load(t, VALID, [...profile, "roles.task-reviewer.enabled: false"]);
  assert.deepEqual(codes(problems(off, [claudeEngine, verified])), ["standing-compromise"]);
  assert.deepEqual(configNotes(off, [claudeEngine, unverified]), []);

  const s = setup(t, VALID, profile);
  const r = run(["check"], s.home, s.workspace);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, "note effort-unverified: engines.copilot.models.opus = claude-opus-0.test\n");
});

test("with the real registry, an id with no verified list passes with effort-unverified", (t) => {
  const c = load(t, VALID, ["roles.task-reviewer.engine: copilot", "engines.copilot.models.opus: claude-opus-0.test"]);
  assert.deepEqual(problems(c), []);
  assert.deepEqual(configNotes(c, ENGINES), ["note effort-unverified: engines.copilot.models.opus = claude-opus-0.test"]);
});

const FABLE_ROLES = ["design-checker", "design-reviewer", "architecture-reviewer", "security-reviewer"];

test("Copilot's Fable default is the probes'", (t) => {
  // C5: the tested seat has no Fable on Copilot, so the defaults say none.
  const c = load(t, VALID, ["roles.design-reviewer.engine: copilot"]);
  assert.deepEqual(entry(c, "engines.copilot.fable"), { value: "none", source: "defaults" });
  assert.deepEqual(entry(c, "roles.design-reviewer.model"), { value: "opus", source: "engines.copilot.fable@defaults" });
  assert.equal(roleConfig(c, "design-reviewer").fableFallback, true);
  assert.deepEqual(entry(c, "roles.security-reviewer.model"), { value: "fable", source: "defaults" });
});

/** `c`'s Fable roles are on Opus at xhigh from `source`, marked as the fallback. */
function onFallback(c: Effective, roles: readonly string[], source: string): void {
  for (const role of roles) {
    assert.deepEqual(entry(c, `roles.${role}.model`), { value: "opus", source }, role);
    assert.deepEqual(entry(c, `roles.${role}.effort`), { value: "xhigh", source }, role);
    assert.equal(roleConfig(c, role).fableFallback, true, role);
  }
}

test("engines.claude.fable: none puts every Fable role on Opus at xhigh, marked", (t) => {
  const available = load(t, VALID);
  assert.deepEqual(entry(available, "engines.claude.fable"), { value: "available", source: "defaults" });
  assert.deepEqual(entry(available, "roles.design-reviewer.model"), { value: "fable", source: "defaults" });
  assert.equal(roleConfig(available, "design-reviewer").fableFallback, false);

  const c = load(t, VALID, ["engines.claude.fable: none"]);
  onFallback(c, FABLE_ROLES, "engines.claude.fable@profile");
  assert.deepEqual(roleConfig(c, "design-reviewer"), {
    name: "design-reviewer",
    enabled: true,
    model: "opus",
    effort: "xhigh",
    engine: "claude",
    fableFallback: true,
  });
  assert.deepEqual(roleConfig(c, "builder"), {
    name: "builder",
    enabled: true,
    model: "sonnet",
    effort: "high",
    engine: "claude",
    fableFallback: false,
  });
  assert.deepEqual(roleConfig(c, "task-reviewer"), {
    name: "task-reviewer",
    enabled: true,
    model: "opus",
    effort: "xhigh",
    engine: "claude",
    fableFallback: false,
  });
  assert.deepEqual(entry(c, "roles.builder.model"), { value: "sonnet", source: "defaults" });
  assert.deepEqual(entry(c, "roles.task-reviewer.effort"), { value: "xhigh", source: "defaults" });
  assert.deepEqual(problems(c), []);
});

test("a Fable role's pinned effort, stage line or full name doesn't survive the fallback", (t) => {
  const off = "engines.claude.fable: none";
  const source = "engines.claude.fable@profile";
  for (const effort of ["max", "low"]) {
    onFallback(load(t, VALID, [off, `roles.design-reviewer.effort: ${effort}`]), ["design-reviewer"], source);
  }
  const staged = load(t, VALID, [off, "stages.building.roles.security-reviewer.model: fable"]);
  onFallback(staged, ["security-reviewer"], source);
  // The architect's default is opus: only an honoured stage line puts it on Fable, then on the fallback.
  const stagedOpus = load(t, VALID, [off, "stages.building.roles.architect.model: fable"]);
  onFallback(stagedOpus, ["architect"], source);
  const full = load(t, [...VALID, "roles.final-reviewer.model: claude-fable-5"], [off]);
  onFallback(full, ["final-reviewer"], source);
  // A stage line's effort counts no more than a pinned one.
  const raised = load(t, VALID, [off, "stages.building.roles.design-checker.effort: max"]);
  onFallback(raised, ["design-checker"], source);
});

test("models.fable is the old name of engines.claude.fable", (t) => {
  const c = load(t, VALID, ["models.fable: none"]);
  onFallback(c, FABLE_ROLES, "engines.claude.fable@profile");
  assert.equal(entry(c, "models.fable"), undefined);
  assert.deepEqual(entry(c, "engines.claude.fable"), { value: "none", source: "profile" });
  assert.deepEqual(c.renamedKeys, [{ from: "models.fable", to: "engines.claude.fable", source: "profile" }]);

  const s = setup(t, VALID, ["models.fable: none"]);
  const check = run(["check"], s.home, s.workspace);
  assert.deepEqual(
    [check.status, check.stdout],
    [0, "note renamed-key: models.fable → engines.claude.fable  (profile)\n"],
    check.stderr,
  );
  const get = run(["get", "models.fable"], s.home, s.workspace);
  assert.deepEqual([get.status, get.stdout, get.stderr], [1, "", "factory-config: not-set: models.fable\n"]);

  const staged = setup(t, VALID, ["stages.building.models.fable: none"]);
  const stagedCheck = run(["check"], staged.home, staged.workspace);
  assert.deepEqual(
    [stagedCheck.status, stagedCheck.stdout],
    [0, "note renamed-key: stages.building.models.fable → stages.building.engines.claude.fable  (profile)\n"],
    stagedCheck.stderr,
  );
  onFallback(loadConfig(staged.workspace, staged.l), FABLE_ROLES, "engines.claude.fable@stage:building@profile");

  assert.throws(() => load(t, VALID, ["models.fable: none", "engines.claude.fable: none"]), {
    code: "config-duplicate",
    exitCode: 65,
    message: "profile: models.fable and engines.claude.fable are the same setting",
  });
  assert.throws(
    () => load(t, [...VALID, "stages.building.models.fable: none", "stages.building.engines.claude.fable: none"]),
    {
      code: "config-duplicate",
      message: "project: stages.building.models.fable and stages.building.engines.claude.fable are the same setting",
    },
  );
  const both = setup(t, VALID, ["models.fable: none", "engines.claude.fable: available"]);
  const bothCheck = run(["check"], both.home, both.workspace);
  assert.deepEqual(
    [bothCheck.status, bothCheck.stdout],
    [1, "config-duplicate: profile: models.fable and engines.claude.fable are the same setting\n"],
  );

  // Each name in its own layer: the later layer wins, as for any key.
  const over = load(t, [...VALID, "engines.claude.fable: available"], ["models.fable: none"]);
  assert.deepEqual(entry(over, "roles.design-reviewer.model"), { value: "fable", source: "defaults" });
  assert.deepEqual(entry(over, "roles.design-reviewer.effort"), { value: "high", source: "defaults" });
  assert.equal(roleConfig(over, "design-reviewer").fableFallback, false);
  assert.deepEqual(configNotes(over, ENGINES), ["note renamed-key: models.fable → engines.claude.fable  (profile)"]);

  assert.deepEqual(problems(load(t, [...VALID, "models.fable: maybe"])), [
    "bad-value: engines.claude.fable = maybe  (project)",
  ]);
});

test("Fable on Claude, none on Copilot", (t) => {
  const c = load(t, VALID, [
    "engines.copilot.fable: none",
    "roles.design-reviewer.engine: copilot",
    TABLE[0] ?? "",
    TABLE[1] ?? "",
  ]);
  onFallback(c, ["design-reviewer"], "engines.copilot.fable@profile");
  assert.equal(roleConfig(c, "design-reviewer").engine, "copilot");
  assert.deepEqual(roleConfig(c, "security-reviewer"), {
    name: "security-reviewer",
    enabled: true,
    model: "fable",
    effort: "high",
    engine: "claude",
    fableFallback: false,
  });
  assert.deepEqual(problems(c), []);
});

test("the fallback's xhigh must be one the mapped Opus id takes", (t) => {
  const verified: Engine = {
    ...copilotEngine,
    effortsFor: (id) => (id === "claude-opus-0.test" ? ["low", "medium", "high"] : undefined),
  };
  const c = load(t, VALID, ["engines.copilot.fable: none", "roles.design-reviewer.engine: copilot", TABLE[1] ?? ""]);
  assert.deepEqual(problems(c, [claudeEngine, verified]), [
    "effort-unsupported: roles.design-reviewer.effort = xhigh  (engines.copilot.fable@profile) — claude-opus-0.test on copilot takes low|medium|high",
  ]);
});

test("a refused table id gets no effort note and isn't asked for its efforts", (t) => {
  const asked: string[] = [];
  const spy: Engine = {
    ...copilotEngine,
    effortsFor: (id) => {
      asked.push(id);
      return undefined;
    },
  };
  for (const id of ["gpt-5", "claude-sonnet-0.test"]) {
    const c = load(t, VALID, ["roles.task-reviewer.engine: copilot", `engines.copilot.models.opus: ${id}`]);
    assert.deepEqual(problems(c, [claudeEngine, spy]), [
      `model-below-floor: engines.copilot.models.opus = ${id}  (profile)`,
    ]);
    assert.deepEqual(configNotes(c, [claudeEngine, spy]), [], id);
  }
  // An id not of TABLE_ID's form is refused by its form alone, whatever the engine's floor says.
  const lenient: Engine = { ...spy, floorHolds: () => true };
  const malformed = load(t, VALID, ["roles.task-reviewer.engine: copilot", "engines.copilot.models.opus: Claude Opus"]);
  assert.deepEqual(problems(malformed, [claudeEngine, lenient]), [
    "bad-value: engines.copilot.models.opus = Claude Opus  (profile)",
  ]);
  assert.deepEqual(configNotes(malformed, [claudeEngine, lenient]), []);
  assert.deepEqual(asked, []);
});

test("one fault, one line: an unknown role or a Fable builder on Copilot gets no model-unmapped", (t) => {
  const porter = problems(
    load(t, [...VALID, "roles.porter.model: opus", "roles.porter.effort: high"], ["engine: copilot", TABLE[0] ?? ""]),
  );
  assert.deepEqual(
    porter.filter((p) => p.includes("porter")),
    ["unknown-role: roles.porter.model = opus  (project)", "unknown-role: roles.porter.effort = high  (project)"],
  );
  const builder = problems(
    load(t, [...VALID, "roles.builder.model: fable"], ["roles.builder.engine: copilot", "engines.copilot.fable: available"]),
  );
  assert.deepEqual(builder, ["fable-implements: roles.builder.model = fable  (project)"]);
});

test("model-table-outside-profile only for a table line that is otherwise fine", (t) => {
  assert.deepEqual(problems(load(t, [...VALID, "engines.claude.models.opus: claude-opus-x"])), [
    "unknown-key: engines.claude.models.opus = claude-opus-x  (project)",
  ]);
  assert.deepEqual(problems(load(t, [...VALID, "engines.nope.models.opus: claude-opus-x"])), [
    "unknown-engine: engines.nope.models.opus = claude-opus-x  (project)",
  ]);
  assert.deepEqual(problems(load(t, [...VALID, "engines.copilot.models.opus: Claude Opus"])), [
    "bad-value: engines.copilot.models.opus = Claude Opus  (project)",
  ]);
});

test("a project line can't override the profile's table", (t) => {
  const why =
    " — it is honoured only from the owner's profile, ~/.config/software-factory/profile.md, never a stage line: " +
    "the owner adds it there";
  const profile = [TABLE[1] ?? ""];
  for (const [line, source] of [
    ["engines.copilot.models.opus: claude-opus-1.test", "project"],
    ["stages.building.engines.copilot.models.opus: claude-opus-1.test", "stage:building@project"],
  ] as const) {
    const c = load(t, [...VALID, line], profile);
    assert.deepEqual(
      problems(c),
      [`model-table-outside-profile: engines.copilot.models.opus = claude-opus-1.test  (${source})${why}`],
      line,
    );
    const id = copilotEngine.modelId(c, "opus");
    assert.ok(id === undefined || id === "claude-opus-0.test", `${line}: ${id ?? ""}`);
  }
});
