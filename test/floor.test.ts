import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { layout } from "../src/lib/paths.ts";
import type { Layout } from "../src/lib/paths.ts";
import { parseFactoryBlock } from "../src/config/parse.ts";
import {
  CHECK_ROLES,
  configNotes,
  floorOf,
  knownRoles,
  loadConfig,
  meetsFloor,
  modelRank,
  resolveLayers,
  validate,
} from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { builderRoles } from "../src/run/roles.ts";
import { ENGINES } from "../src/engines/index.ts";
import { factory, runIn } from "./helpers/factory.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "bin/factory-config");
const DEFAULTS = readFileSync(join(root, "defaults/factory.md"), "utf8");

const OFF = "the bar keeps every check on; a lighter piece of work is the owner's waiver, for that work alone";
const VALID = ["project: demo", "repo: ~/code/demo", "stage: building", "shape: product"];

function block(lines: string[]): string {
  return `# Settings\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`;
}

/** A temp HOME and workspace holding `project` as its factory block, and `profile` as the owner's profile if given. */
function setup(t: TestContext, project: string[], profile?: string[]): { home: string; workspace: string; l: Layout } {
  const home = tempDir(t);
  const workspace = tempDir(t);
  writeFileSync(join(workspace, "factory.md"), block(project));
  if (profile) {
    mkdirSync(join(home, ".config/software-factory"), { recursive: true });
    writeFileSync(join(home, ".config/software-factory/profile.md"), block(profile));
  }
  return { home, workspace, l: layout({ HOME: home }) };
}

function problemsOf(c: Effective, l: Layout): string[] {
  return validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot), ENGINES);
}

/** `factory-config check`'s problems for a project and a profile, through `loadConfig` and `validate`. */
function problems(t: TestContext, project: string[], profile?: string[]): string[] {
  const s = setup(t, project, profile);
  return problemsOf(loadConfig(s.workspace, s.l), s.l);
}

function run(args: string[], home: string, cwd: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(cli, args, { cwd, env: { ...process.env, HOME: home }, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Each 6.2 row: a line, its value, and the why its problem line ends with. */
const ROWS: [string, string, string][] = [
  ["roles.security-reviewer.enabled", "false", OFF],
  ["scenarios.depth", "none", OFF],
  ["security.review-designs", "false", OFF],
  ["roles.builder.model", "sonnet", ""],
  ["roles.task-reviewer.model", "sonnet", "below the plugin's opus"],
  ["roles.verifier.effort", "low", "below the plugin's medium"],
];

test("standing-compromise for each 6.2 row, at the project and the profile, top-level and in a stage line", (t) => {
  for (const [key, value, why] of ROWS) {
    const expected = (source: string): string[] =>
      why === "" ? [] : [`standing-compromise: ${key} = ${value}  (${source}): ${why}`];
    assert.deepEqual(problems(t, [...VALID, `${key}: ${value}`]), expected("project"), key);
    assert.deepEqual(problems(t, VALID, [`${key}: ${value}`]), expected("profile"), key);
    const staged = `stages.exploring.${key}: ${value}`;
    assert.deepEqual(problems(t, [...VALID, staged]), expected("stage:exploring@project"), key);
    assert.deepEqual(problems(t, VALID, [staged]), expected("stage:exploring@profile"), key);
  }
  // Every check role, one at a time; a library role that isn't a check role may be off.
  for (const role of CHECK_ROLES) {
    assert.deepEqual(
      problems(t, [...VALID, `roles.${role}.enabled: false`]),
      [`standing-compromise: roles.${role}.enabled = false  (project): ${OFF}`],
      role,
    );
  }
  assert.deepEqual(problems(t, [...VALID, "roles.board-risk.enabled: false"]), []);
  assert.deepEqual(problems(t, [...VALID, "roles.architect.enabled: false"]), []);
  // The spec's own example line, and a model below the floor.
  assert.deepEqual(problems(t, VALID, ["stages.exploring.roles.verifier.effort: low"]), [
    "standing-compromise: roles.verifier.effort = low  (stage:exploring@profile): below the plugin's medium",
  ]);
  assert.deepEqual(problems(t, [...VALID, "roles.security-reviewer.model: sonnet"]), [
    "standing-compromise: roles.security-reviewer.model = sonnet  (project): below the plugin's fable",
  ]);
});

test("layer by layer: a line another layer overrides, or a latent stage line, is still reported", (t) => {
  assert.deepEqual(problems(t, [...VALID, "roles.verifier.enabled: true"], ["roles.verifier.enabled: false"]), [
    `standing-compromise: roles.verifier.enabled = false  (profile): ${OFF}`,
  ]);
  // Review Focus 3: the profile's latent exploring line, while the project is building.
  assert.deepEqual(problems(t, VALID, ["stages.exploring.roles.verifier.effort: low"]), [
    "standing-compromise: roles.verifier.effort = low  (stage:exploring@profile): below the plugin's medium",
  ]);
  // The project's own raise of the same key leaves the profile's line reported.
  assert.deepEqual(problems(t, [...VALID, "roles.verifier.effort: high"], ["roles.verifier.effort: low"]), [
    "standing-compromise: roles.verifier.effort = low  (profile): below the plugin's medium",
  ]);
  assert.deepEqual(
    problems(t, [...VALID, "stages.exploring.roles.verifier.effort: high"], ["stages.exploring.roles.verifier.effort: low"]),
    ["standing-compromise: roles.verifier.effort = low  (stage:exploring@profile): below the plugin's medium"],
  );
});

test("the effective pair: Opus meets a Fable role only at xhigh or max, after the Fable rule", (t) => {
  assert.deepEqual(problems(t, VALID, ["engines.claude.fable: none"]), []);
  assert.deepEqual(problems(t, [...VALID, "roles.design-reviewer.model: opus"]), [
    "standing-compromise: roles.design-reviewer = opus at high  (model: project; effort: defaults): Opus meets a Fable role only at xhigh or max",
  ]);
  for (const effort of ["xhigh", "max"]) {
    assert.deepEqual(problems(t, [...VALID, "roles.design-reviewer.model: opus", `roles.design-reviewer.effort: ${effort}`]), []);
  }
  assert.deepEqual(problems(t, [...VALID, "roles.design-reviewer.model: claude-opus-5-5"], ["roles.design-reviewer.effort: xhigh"]), []);
});

test("the floor comes from the defaults' base lines", (t) => {
  // A profile's raise isn't the floor: the project's medium stays at the plugin's.
  assert.deepEqual(problems(t, [...VALID, "roles.verifier.effort: medium"], ["roles.verifier.effort: high"]), []);
  // The hardening stage's xhigh raises; it isn't the security reviewer's floor.
  assert.deepEqual(problems(t, ["project: demo", "repo: ~/code/demo", "stage: hardening", "roles.security-reviewer.effort: high"]), []);
  assert.equal(modelRank("claude-opus-5-5"), modelRank("opus"));
  assert.deepEqual([modelRank("sonnet"), modelRank("opus"), modelRank("fable"), modelRank("haiku")], [0, 1, 2, undefined]);
  assert.deepEqual(problems(t, [...VALID, "roles.task-reviewer.model: claude-opus-5-5"]), []);
  assert.deepEqual(problems(t, [...VALID, "roles.task-reviewer.model: claude-sonnet-5-5"]), [
    "standing-compromise: roles.task-reviewer.model = claude-sonnet-5-5  (project): below the plugin's opus",
  ]);
  // A stronger model at a lower effort is refused: both must hold.
  assert.deepEqual(problems(t, [...VALID, "roles.builder.model: opus", "roles.builder.effort: medium"]), [
    "standing-compromise: roles.builder.effort = medium  (project): below the plugin's high",
  ]);

  const defaults = parseFactoryBlock(DEFAULTS, "defaults");
  assert.deepEqual(floorOf(defaults, "security-reviewer"), { model: "fable", effort: "high" });
  assert.deepEqual(floorOf(defaults, "builder"), { model: "sonnet", effort: "high" });
  assert.equal(floorOf(defaults, "ios-builder"), undefined);
  assert.equal(meetsFloor("opus", "xhigh", { model: "fable", effort: "high" }), true);
  assert.equal(meetsFloor("opus", "high", { model: "fable", effort: "high" }), false);
  assert.equal(meetsFloor("opus", "medium", { model: "sonnet", effort: "high" }), false);
  assert.equal(meetsFloor("fable", "high", { model: "opus", effort: "medium" }), true);

  // A custom role has no floor: neither its file nor any of its lines is a problem.
  const s = setup(t, [
    ...VALID,
    "roles.ios-builder.model: sonnet",
    "roles.ios-builder.effort: low",
    "roles.ios-builder.enabled: false",
    "stages.exploring.roles.ios-builder.effort: low",
  ]);
  mkdirSync(join(s.workspace, "roles"));
  const role = "---\nname: ios-builder\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou build the iOS app.\n";
  writeFileSync(join(s.workspace, "roles/ios-builder.md"), role);
  assert.deepEqual(problemsOf(loadConfig(s.workspace, s.l), s.l), []);
});

test("every run is bad-config while a standing compromise stands", async (t) => {
  const f = factory(t, {}, { lines: ["scenarios.depth: none"] });
  const r = await runIn(f, "verifier", ["--dry-run"]);
  assert.equal(r.code, 65, r.stderr);
  assert.match(r.stderr, /bad-config/);
  assert.match(r.stderr, /standing-compromise: scenarios\.depth = none {2}\(project\)/);
});

test("the plugin's defaults hold no compromise and no shape or stage line that lowers", (t) => {
  assert.deepEqual(problems(t, VALID), []);
  const entries = parseFactoryBlock(DEFAULTS, "defaults").entries;
  assert.equal(entries.get("security.review-designs"), "true");
  const lowering = [...entries.keys()].filter((k) => /^(shapes\.(prototype|tool)|stages\.exploring)\./.test(k));
  assert.deepEqual(lowering, []);

  // A defaults text given a shape line that lowers a check role: reported, latent or not, by its shape.
  const l = layout({ HOME: tempDir(t) });
  const workspace = tempDir(t);
  const withShape = parseFactoryBlock(DEFAULTS.replace("```factory\n", "```factory\nshapes.tool.roles.verifier.enabled: false\n"), "defaults");
  const project = parseFactoryBlock(block(VALID), "project");
  const c = resolveLayers({ defaults: withShape, profile: undefined, project }, workspace, l);
  assert.deepEqual(problemsOf(c, l), [`standing-compromise: roles.verifier.enabled = false  (shape:tool): ${OFF}`]);

  // A project's or a profile's shape line stays defaults-only-key.
  for (const [p, profile] of [
    [[...VALID, "shapes.tool.scenarios.depth: none"], undefined],
    [VALID, ["shapes.tool.scenarios.depth: none"]],
  ] as const) {
    const s = setup(t, [...p], profile && [...profile]);
    const r = run(["check"], s.home, s.workspace);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^defaults-only-key: /);
  }
});

test("note shape-unbarred, exit 0 alone", (t) => {
  for (const shape of ["prototype", "tool"]) {
    const s = setup(t, ["project: demo", "repo: ~/code/demo", `shape: ${shape}`]);
    const r = run(["check"], s.home, s.workspace);
    assert.deepEqual(
      [r.status, r.stdout],
      [0, `note shape-unbarred: shape = ${shape}  (project): since 0.5.0 a shape turns no check off\n`],
      r.stderr,
    );
  }
  const product = setup(t, VALID);
  assert.deepEqual(configNotes(loadConfig(product.workspace, product.l), ENGINES), []);
});

test("factory-config show prints a library role's floor beside its model and effort", (t) => {
  const s = setup(t, [
    "project: demo",
    "repo: ~/code/demo",
    "stage: hardening",
    "roles.verifier.effort: high",
    "roles.ios-builder.model: sonnet",
    "roles.ios-builder.effort: high",
  ]);
  const r = run(["show"], s.home, s.workspace);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  for (const line of [
    "roles.security-reviewer.effort = xhigh  (stage:hardening@defaults; floor high)",
    "roles.security-reviewer.model = fable  (defaults; floor fable)",
    "roles.verifier.effort = high  (project; floor medium)",
    "roles.ios-builder.effort = high  (project)",
    "roles.verifier.enabled = true  (defaults)",
  ]) {
    assert.ok(lines.includes(line), `show doesn't print ${line}:\n${r.stdout}`);
  }
  const get = run(["get", "roles.verifier.effort"], s.home, s.workspace);
  assert.deepEqual([get.status, get.stdout], [0, "high\n"]);
});
