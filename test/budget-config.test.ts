import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { layout } from "../src/lib/paths.ts";
import type { Layout } from "../src/lib/paths.ts";
import { knownRoles, loadConfig, profileBudget, roleBudget, validate } from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { builderRoles } from "../src/run/roles.ts";
import { ENGINES } from "../src/engines/index.ts";
import { claudeEngine } from "../src/engines/claude.ts";
import { copilotEngine } from "../src/engines/copilot.ts";
import type { Engine } from "../src/engines/engine.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "bin/factory-config");

const VALID = ["project: demo", "repo: ~/code/demo", "stage: building", "shape: product"];

function block(lines: string[]): string {
  return `# Settings\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`;
}

type Setup = { home: string; workspace: string; l: Layout };

/** A temp HOME and workspace holding `project` (after `VALID`) as its factory block, and `profile` as the owner's profile if given. */
function setup(t: TestContext, project: string[], profile?: string[]): Setup {
  const home = tempDir(t);
  const workspace = tempDir(t);
  writeFileSync(join(workspace, "factory.md"), block([...VALID, ...project]));
  if (profile) {
    mkdirSync(join(home, ".config/software-factory"), { recursive: true });
    writeFileSync(join(home, ".config/software-factory/profile.md"), block(profile));
  }
  return { home, workspace, l: layout({ HOME: home }) };
}

function load(s: Setup): Effective {
  return loadConfig(s.workspace, s.l);
}

function problemsOf(s: Setup, engines: readonly Engine[] = ENGINES): string[] {
  const c = load(s);
  return validate(c, knownRoles(c.workspace, s.l), builderRoles(c.workspace, s.l.pluginRoot), engines);
}

function outside(problems: string[]): string[] {
  return problems.filter((p) => p.startsWith("budget-outside-profile: "));
}

function run(args: string[], s: Setup): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(cli, args, { cwd: s.workspace, env: { ...process.env, HOME: s.home }, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("a run-budget that isn't none nor <n> tokens|premium-requests, n 1 to 9999999999, is bad-value", (t) => {
  for (const key of ["engines.claude.run-budget", "roles.builder.run-budget"]) {
    for (const bad of ["0 tokens", "10000000000 tokens", "5 dollars", "5tokens", "05 tokens", "5  tokens", ""]) {
      const s = setup(t, [], [`${key}: ${bad}`]);
      assert.ok(problemsOf(s).includes(`bad-value: ${key} = ${bad}  (profile)`), `${key}: ${bad}`);
    }
    for (const good of ["1 tokens", "9999999999 tokens", "300 premium-requests", "none"]) {
      const s = setup(t, [], [`${key}: ${good}`]);
      assert.deepEqual(
        problemsOf(s).filter((p) => p.startsWith("bad-value")),
        [],
        `${key}: ${good}`,
      );
    }
  }
  assert.ok(problemsOf(setup(t, [], ["engines.nope.run-budget: 5 tokens"])).includes(
    "unknown-engine: engines.nope.run-budget = 5 tokens  (profile)",
  ));
});

test("the plugin's defaults set no budget, and a role's line wins over its engine's; none sets none", (t) => {
  assert.equal(roleBudget(load(setup(t, [])), "builder"), undefined);

  const engine = load(setup(t, [], ["engines.claude.run-budget: 5000000 tokens"]));
  assert.deepEqual(roleBudget(engine, "builder"), { cap: 5000000, unit: "tokens", from: "engines.claude.run-budget@profile" });

  const both = load(setup(t, [], ["engines.claude.run-budget: 5000000 tokens", "roles.builder.run-budget: 2000000 tokens"]));
  assert.deepEqual(roleBudget(both, "builder"), { cap: 2000000, unit: "tokens", from: "roles.builder.run-budget@profile" });
  assert.deepEqual(roleBudget(both, "verifier"), { cap: 5000000, unit: "tokens", from: "engines.claude.run-budget@profile" });

  const staged = load(setup(t, [], ["engines.claude.run-budget: 5000000 tokens", "stages.building.roles.builder.run-budget: 3 tokens"]));
  assert.deepEqual(roleBudget(staged, "builder"), { cap: 3, unit: "tokens", from: "roles.builder.run-budget@stage:building@profile" });

  const none = load(setup(t, [], ["engines.claude.run-budget: 5000000 tokens", "roles.builder.run-budget: none"]));
  assert.equal(roleBudget(none, "builder"), undefined);
  assert.equal(roleBudget(none, "verifier")?.cap, 5000000);

  const copilot = load(setup(t, ["roles.builder.engine: copilot"], ["engines.claude.run-budget: 5000000 tokens"]));
  assert.equal(roleBudget(copilot, "builder"), undefined, "the builder's engine is copilot, which has no line");
});

test("profileBudget reads the profile alone, its stage lines included", (t) => {
  const s = setup(
    t,
    ["roles.builder.run-budget: 1 tokens"],
    ["engines.claude.run-budget: 5000000 tokens", "stages.building.roles.builder.run-budget: 4000000 tokens"],
  );
  const c = load(s);
  assert.deepEqual(profileBudget(c.layers, "builder", "claude"), {
    cap: 4000000,
    unit: "tokens",
    from: "roles.builder.run-budget@stage:building@profile",
  });
  assert.deepEqual(profileBudget(c.layers, "verifier", "claude"), {
    cap: 5000000,
    unit: "tokens",
    from: "engines.claude.run-budget@profile",
  });
  assert.equal(profileBudget(c.layers, "verifier", "copilot"), undefined);
  assert.equal(profileBudget(load(setup(t, ["engines.claude.run-budget: 1 tokens"])).layers, "builder", "claude"), undefined);
});

test("a project line, top-level or in a stage line, is budget-outside-profile where it gives, raises, removes or changes the unit of a budget", (t) => {
  const profile = ["engines.claude.run-budget: 5000000 tokens"];
  const refused: [string[], string[] | undefined, string][] = [
    // Where the profile alone gives none.
    [["roles.builder.run-budget: 1000 tokens"], undefined, "roles.builder.run-budget = 1000 tokens  (project)"],
    // Raising the profile's.
    [["roles.builder.run-budget: 6000000 tokens"], profile, "roles.builder.run-budget = 6000000 tokens  (project)"],
    [["engines.claude.run-budget: 6000000 tokens"], profile, "engines.claude.run-budget = 6000000 tokens  (project)"],
    // Saying none.
    [["roles.builder.run-budget: none"], profile, "roles.builder.run-budget = none  (project)"],
    [["engines.claude.run-budget: none"], undefined, "engines.claude.run-budget = none  (project)"],
    // Another unit.
    [["roles.builder.run-budget: 10 premium-requests"], profile, "roles.builder.run-budget = 10 premium-requests  (project)"],
    // In a stage line, the project's own stage or another.
    [["stages.building.roles.builder.run-budget: 6000000 tokens"], profile, "roles.builder.run-budget = 6000000 tokens  (stage:building@project)"],
    [["stages.hardening.roles.builder.run-budget: none"], profile, "roles.builder.run-budget = none  (stage:hardening@project)"],
  ];
  for (const [project, prof, line] of refused) {
    const found = outside(problemsOf(setup(t, project, prof)));
    assert.equal(found.length, 1, `${project.join()}: ${found.join("\n")}`);
    assert.ok(found[0]?.startsWith(`budget-outside-profile: ${line} — `), found.join("\n"));
  }
  // A lower figure, in the profile's unit, passes, top-level and in a stage line.
  for (const project of [
    ["roles.builder.run-budget: 4000000 tokens"],
    ["engines.claude.run-budget: 4000000 tokens"],
    ["stages.building.roles.builder.run-budget: 1 tokens"],
  ]) {
    assert.deepEqual(problemsOf(setup(t, project, profile)), [], project.join());
  }
  // A project stage line of another stage is held to the profile's lines for that stage.
  const latent = setup(t, ["stages.hardening.roles.builder.run-budget: 3000000 tokens"], [
    ...profile,
    "stages.hardening.roles.builder.run-budget: 2000000 tokens",
  ]);
  assert.equal(outside(problemsOf(latent)).length, 1);
  // A project top-level line is held to the profile's lines in every stage.
  const everyStage = setup(t, ["roles.builder.run-budget: 3000000 tokens"], [
    ...profile,
    "stages.hardening.roles.builder.run-budget: 2000000 tokens",
  ]);
  const [line] = outside(problemsOf(everyStage));
  assert.match(line ?? "", /builder \(the profile's 2000000 tokens, roles\.builder\.run-budget@stage:hardening@profile\)/);
});

test("a project's role line under the profile's engine line passes; a project's engine line over the profile's role line is refused for the builder", (t) => {
  const passes = setup(t, ["roles.builder.run-budget: 4000000 tokens"], ["engines.claude.run-budget: 5000000 tokens"]);
  assert.deepEqual(problemsOf(passes), []);

  const refused = setup(t, ["engines.claude.run-budget: 6000000 tokens"], ["roles.builder.run-budget: 5000000 tokens"]);
  const found = outside(problemsOf(refused));
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0] ?? "", /^budget-outside-profile: engines\.claude\.run-budget = 6000000 tokens {2}\(project\) — /);
  assert.match(found[0] ?? "", /builder \(the profile's 5000000 tokens, roles\.builder\.run-budget@profile\)/);
});

test("a budget in a unit the engine doesn't meter is budget-unmetered, naming what it meters", (t) => {
  const unmetered: Engine = { ...claudeEngine, metered: [] };
  const engines = [unmetered, copilotEngine];
  const tokens = problemsOf(setup(t, [], ["engines.claude.run-budget: 5000000 tokens"]), engines);
  assert.ok(
    tokens.includes("budget-unmetered: engines.claude.run-budget = 5000000 tokens  (profile) — claude meters none yet"),
    tokens.join("\n"),
  );

  const premium = problemsOf(setup(t, [], ["roles.builder.run-budget: 10 premium-requests"]));
  assert.ok(
    premium.includes("budget-unmetered: roles.builder.run-budget = 10 premium-requests  (profile) — claude meters tokens"),
    premium.join("\n"),
  );

  // A role's line is judged on the role's effective engine.
  const onCopilot = problemsOf(setup(t, ["roles.builder.engine: copilot"], ["roles.builder.run-budget: 5000000 tokens"]));
  assert.ok(
    onCopilot.includes("budget-unmetered: roles.builder.run-budget = 5000000 tokens  (profile) — copilot meters none yet"),
    onCopilot.join("\n"),
  );
  // A stage line of any stage is read too.
  const staged = problemsOf(setup(t, [], ["stages.hardening.engines.claude.run-budget: 5 premium-requests"]));
  assert.ok(
    staged.includes("budget-unmetered: engines.claude.run-budget = 5 premium-requests  (stage:hardening@profile) — claude meters tokens"),
    staged.join("\n"),
  );
  assert.deepEqual(problemsOf(setup(t, [], ["engines.claude.run-budget: 5000000 tokens", "roles.builder.run-budget: none"])), []);
});

test("factory-config show prints a project budget with the profile's figure", (t) => {
  const s = setup(t, ["roles.builder.run-budget: 4000000 tokens"], ["engines.claude.run-budget: 5000000 tokens"]);
  const show = run(["show"], s);
  assert.equal(show.status, 0, show.stderr);
  const lines = show.stdout.split("\n");
  assert.ok(lines.includes("engines.claude.run-budget = 5000000 tokens  (profile)"), show.stdout);
  assert.ok(lines.includes("roles.builder.run-budget = 4000000 tokens  (project; the profile's 5000000)"), show.stdout);
  assert.equal(run(["check"], s).status, 0);

  const staged = setup(t, ["stages.building.engines.claude.run-budget: 1000 tokens"], ["engines.claude.run-budget: 5000000 tokens"]);
  assert.ok(
    run(["show"], staged).stdout.split("\n").includes("engines.claude.run-budget = 1000 tokens  (stage:building@project; the profile's 5000000)"),
  );
});
