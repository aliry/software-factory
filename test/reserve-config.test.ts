import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { layout } from "../src/lib/paths.ts";
import type { Layout } from "../src/lib/paths.ts";
import { knownRoles, loadConfig, profileOnlyProblem, reserveSettings, validate } from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { builderRoles } from "../src/run/roles.ts";
import { ENGINES } from "../src/engines/index.ts";
import { tempDir } from "./helpers/tmp.ts";

/* Spec 5.6.7's keys, 6.1, 6.2 and 6.3; S67; 10.1 #21's keys. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "bin/factory-config");

const VALID = ["project: demo", "repo: ~/code/demo", "stage: building", "shape: product"];
const KEYS = ["reserve.at", "reserve.engines", "engines.claude.account"] as const;
/** A good value of each key, other than the defaults'. */
const GOOD: Record<(typeof KEYS)[number], string> = {
  "reserve.at": "70%",
  "reserve.engines": "copilot",
  "engines.claude.account": "separate",
};

function block(lines: string[]): string {
  return `# Settings\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`;
}

type Setup = { home: string; workspace: string; l: Layout };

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

const load = (s: Setup): Effective => loadConfig(s.workspace, s.l);

function problemsOf(s: Setup): string[] {
  const c = load(s);
  return validate(c, knownRoles(c.workspace, s.l), builderRoles(c.workspace, s.l.pluginRoot), ENGINES);
}

test("a reserve key's bad value is bad-value, from the profile's top level", (t) => {
  const cases: [string, string][] = [
    ["reserve.at", "49%"],
    ["reserve.at", "96%"],
    ["reserve.at", "80"],
    ["reserve.at", "80.5%"],
    ["reserve.at", "on"],
    ["reserve.at", "080%"],
    ["reserve.engines", "claude,claude"],
    ["reserve.engines", ""],
    ["reserve.engines", "all,copilot"],
    ["reserve.engines", "claude,"],
    ["engines.claude.account", "yes"],
  ];
  for (const [key, value] of cases) {
    const s = setup(t, VALID, [`${key}: ${value}`]);
    assert.deepEqual(problemsOf(s), [`bad-value: ${key} = ${value}  (profile)`], `${key}: ${value}`);
  }
});

test("each good value passes from the profile's top level", (t) => {
  const values: [string, string][] = [
    ["reserve.at", "50%"],
    ["reserve.at", "95%"],
    ["reserve.at", "off"],
    ["reserve.engines", "all"],
    ["reserve.engines", "copilot,claude"],
    ["engines.claude.account", "auto"],
    ["engines.claude.account", "shared"],
    ["engines.claude.account", "separate"],
  ];
  for (const [key, value] of values) {
    assert.deepEqual(problemsOf(setup(t, VALID, [`${key}: ${value}`])), [], `${key}: ${value}`);
  }
});

test("a name in reserve.engines that isn't a registered engine is unknown-engine", (t) => {
  const s = setup(t, VALID, ["reserve.engines: claude,codex"]);
  assert.deepEqual(problemsOf(s), ["unknown-engine: reserve.engines = claude,codex  (profile)"]);
});

test("account is a key of Claude's alone: engines.copilot.account is unknown-key", (t) => {
  const s = setup(t, VALID, ["engines.copilot.account: shared"]);
  assert.deepEqual(problemsOf(s), ["unknown-key: engines.copilot.account = shared  (profile)"]);
});

test("a reserve key on a project's line, or a stage line at any layer, is reserve-outside-profile", (t) => {
  for (const key of KEYS) {
    const value = GOOD[key];
    const head = (source: string): string => `reserve-outside-profile: ${key} = ${value}  (${source}) — `;
    const has = (problems: string[], source: string): boolean => problems.some((p) => p.startsWith(head(source)));

    const project = setup(t, [...VALID, `${key}: ${value}`]);
    const pp = problemsOf(project);
    assert.ok(has(pp, "project"), `${key} in the project: ${pp.join("\n")}`);
    assert.equal(pp.length, 1, pp.join("\n"));
    assert.ok(profileOnlyProblem(load(project), key)?.startsWith(head("project")));

    // Over a profile line of its own, the project's line is still refused.
    const over = problemsOf(setup(t, [...VALID, `${key}: ${value}`], [`${key}: ${value}`]));
    assert.ok(has(over, "project"), over.join("\n"));

    // A profile's stage line, of the project's stage or of another (latent), and a project's stage line.
    const current = problemsOf(setup(t, VALID, [`stages.building.${key}: ${value}`]));
    assert.ok(has(current, "stage:building@profile"), current.join("\n"));
    const latent = problemsOf(setup(t, VALID, [`stages.hardening.${key}: ${value}`]));
    assert.ok(has(latent, "stage:hardening@profile"), latent.join("\n"));
    assert.equal(latent.length, 1, latent.join("\n"));
    const projectStage = problemsOf(setup(t, [...VALID, `stages.maintaining.${key}: ${value}`]));
    assert.ok(has(projectStage, "stage:maintaining@project"), projectStage.join("\n"));
  }
});

test("the defaults' lines and the profile's top-level lines pass", (t) => {
  const defaults = setup(t, VALID);
  assert.deepEqual(problemsOf(defaults), []);
  const c = load(defaults);
  assert.deepEqual(c.values.get("reserve.at"), { value: "80%", source: "defaults" });
  assert.deepEqual(c.values.get("reserve.engines"), { value: "all", source: "defaults" });
  assert.deepEqual(c.values.get("engines.claude.account"), { value: "auto", source: "defaults" });
  for (const key of KEYS) assert.equal(profileOnlyProblem(c, key), undefined, key);

  const profile = setup(t, VALID, KEYS.map((k) => `${k}: ${GOOD[k]}`));
  assert.deepEqual(problemsOf(profile), []);
  for (const key of KEYS) assert.deepEqual(load(profile).values.get(key), { value: GOOD[key], source: "profile" });
});

test("reserveSettings: the defaults, all as every registered engine in ENGINES' order, and the profile's", (t) => {
  assert.deepEqual(reserveSettings(load(setup(t, VALID)), ENGINES), { at: 80, engines: ["claude", "copilot"], account: "auto" });
  const s = setup(t, VALID, ["reserve.at: off", "reserve.engines: copilot", "engines.claude.account: shared"]);
  assert.deepEqual(reserveSettings(load(s), ENGINES), { at: "off", engines: ["copilot"], account: "shared" });
  const two = setup(t, VALID, ["reserve.at: 55%", "reserve.engines: copilot, claude"]);
  assert.deepEqual(reserveSettings(load(two), ENGINES), { at: 55, engines: ["copilot", "claude"], account: "auto" });
});

test("reserveSettings refuses a line from outside the profile, and a bad value", (t) => {
  const outside = setup(t, [...VALID, "reserve.at: off"]);
  assert.throws(() => reserveSettings(load(outside), ENGINES), { code: "reserve-outside-profile" });
  const bad = setup(t, VALID, ["engines.claude.account: yes"]);
  assert.throws(() => reserveSettings(load(bad), ENGINES), { code: "bad-value" });
});

test("factory-config show prints the three lines with their sources", (t) => {
  const s = setup(t, VALID, ["reserve.engines: copilot"]);
  const r = spawnSync(cli, ["show"], { cwd: s.workspace, env: { ...process.env, HOME: s.home }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  for (const line of ["engines.claude.account = auto  (defaults)", "reserve.at = 80%  (defaults)", "reserve.engines = copilot  (profile)"]) {
    assert.ok(lines.includes(line), line);
  }
});
