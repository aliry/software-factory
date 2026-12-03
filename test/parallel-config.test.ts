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
  configNotes,
  honouredCap,
  knownRoles,
  loadConfig,
  parallelMode,
  resolveLayers,
  sharedFiles,
  validate,
} from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { builderRoles } from "../src/run/roles.ts";
import { ENGINES } from "../src/engines/index.ts";
import { factory, runIn } from "./helpers/factory.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "bin/factory-config");
const defaultsFile = join(root, "defaults/factory.md");

const OUTSIDE =
  " — it is honoured only from the owner's profile, ~/.config/software-factory/profile.md, never a stage line: the owner adds it there";

function block(lines: string[]): string {
  return `# Settings\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`;
}

const VALID = ["project: demo", "repo: ~/code/demo", "stage: building", "shape: product"];

interface Setup {
  home: string;
  workspace: string;
  l: Layout;
}

/** A temp HOME whose profile holds `profile`, and a workspace whose factory block holds `project`. */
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

function problems(c: Effective): string[] {
  const l = layout({ HOME: c.workspace });
  return validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot), ENGINES);
}

function run(args: string[], s: Setup): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(cli, args, { cwd: s.workspace, env: { ...process.env, HOME: s.home }, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function showLine(s: Setup, key: string): string | undefined {
  return run(["show"], s)
    .stdout.split("\n")
    .find((line) => line.startsWith(`${key} = `));
}

test("parallel.mode: off by default, off from any layer, bad-value for anything but off or auto", (t) => {
  const none = load(t, VALID);
  assert.deepEqual(none.values.get("parallel.mode"), { value: "off", source: "defaults" });
  assert.equal(parallelMode(none), "off");
  assert.deepEqual(problems(none), []);

  for (const [project, profile, source] of [
    [[...VALID, "parallel.mode: off"], undefined, "project"],
    [[...VALID.filter((l) => !l.startsWith("stage:")), "stage: hardening", "stages.hardening.parallel.mode: off"], undefined, "stage:hardening@project"],
    [VALID, ["parallel.mode: off"], "profile"],
  ] as const) {
    const s = setup(t, [...project], profile && [...profile]);
    const c = loadConfig(s.workspace, s.l);
    assert.deepEqual(c.values.get("parallel.mode"), { value: "off", source });
    assert.deepEqual(problems(c), [], source);
    assert.equal(showLine(s, "parallel.mode"), `parallel.mode = off  (${source})`);
  }

  // From a shape, over the profile's auto: the shape narrows it to off, accepted.
  const defaults = parseFactoryBlock(readFileSync(defaultsFile, "utf8"), "defaults");
  defaults.entries.set("shapes.product.parallel.mode", "off");
  const shaped = resolveLayers(
    {
      defaults,
      profile: parseFactoryBlock(block(["parallel.mode: auto"]), "profile"),
      project: parseFactoryBlock(block(VALID), "project"),
    },
    tempDir(t),
    layout({ HOME: tempDir(t) }),
  );
  assert.deepEqual(shaped.values.get("parallel.mode"), { value: "off", source: "shape:product" });
  assert.equal(parallelMode(shaped), "off");
  assert.deepEqual(problems(shaped), []);

  const on = load(t, [...VALID, "parallel.mode: on"]);
  assert.deepEqual(problems(on), ["bad-value: parallel.mode = on  (project)"]);
});

test("auto counts only from the profile itself: anywhere else it is parallel-outside-profile, and every run bad-config (S30)", async (t) => {
  const own = load(t, VALID, ["parallel.mode: auto"]);
  assert.equal(parallelMode(own), "auto");
  assert.deepEqual(problems(own), []);

  const hardening = [...VALID.filter((l) => !l.startsWith("stage:")), "stage: hardening"];
  for (const [project, profile, source] of [
    [[...VALID, "parallel.mode: auto"], undefined, "project"],
    [[...hardening, "stages.hardening.parallel.mode: auto"], undefined, "stage:hardening@project"],
    [hardening, ["stages.hardening.parallel.mode: auto"], "stage:hardening@profile"],
    // The layer order can't sneak it in: the project's line wins, and it is the project's.
    [[...VALID, "parallel.mode: auto"], ["parallel.mode: auto"], "project"],
  ] as const) {
    const c = load(t, [...project], profile && [...profile]);
    assert.equal(parallelMode(c), "off", source);
    assert.deepEqual(problems(c), [`parallel-outside-profile: parallel.mode = auto  (${source})${OUTSIDE}`], source);
  }

  // From a shape: the defaults' shape line.
  const defaults = parseFactoryBlock(readFileSync(defaultsFile, "utf8"), "defaults");
  defaults.entries.set("shapes.product.parallel.mode", "auto");
  const l = layout({ HOME: tempDir(t) });
  const shaped = resolveLayers(
    { defaults, profile: undefined, project: parseFactoryBlock(block(VALID), "project") },
    tempDir(t),
    l,
  );
  assert.deepEqual(problems(shaped), [`parallel-outside-profile: parallel.mode = auto  (shape:product)${OUTSIDE}`]);

  // The profile's auto with the project's off is off, accepted.
  const narrowed = load(t, [...VALID, "parallel.mode: off"], ["parallel.mode: auto"]);
  assert.equal(parallelMode(narrowed), "off");
  assert.deepEqual(problems(narrowed), []);

  // check reports it, and a run of any role is bad-config.
  const s = setup(t, [...VALID, "parallel.mode: auto"]);
  const r = run(["check"], s);
  assert.equal(r.status, 1);
  assert.ok(r.stdout.includes(`parallel-outside-profile: parallel.mode = auto  (project)${OUTSIDE}\n`), r.stdout);
  for (const role of ["builder", "verifier"]) {
    const f = factory(t, {}, { lines: ["parallel.mode: auto"] });
    const ran = await runIn(f, role, ["--dry-run"]);
    assert.equal(ran.code, 65, ran.stderr);
    assert.ok(ran.stderr.includes(`factory-run: parallel-outside-profile: parallel.mode = auto  (project)${OUTSIDE}`), ran.stderr);
    assert.match(ran.stderr, /^factory-run: bad-config: /m);
  }
});

test("parallel.shared-files: the project's alone, shown as written, entries checked", (t) => {
  const line = "parallel.shared-files: docs/api/, test/helpers/fixtures.ts";
  const s = setup(t, [...VALID, line]);
  const c = loadConfig(s.workspace, s.l);
  assert.deepEqual(sharedFiles(c), ["docs/api/", "test/helpers/fixtures.ts"]);
  assert.deepEqual(problems(c), []);
  assert.equal(showLine(s, "parallel.shared-files"), "parallel.shared-files = docs/api/, test/helpers/fixtures.ts  (project)");
  assert.deepEqual(sharedFiles(load(t, VALID)), []);

  for (const bad of ["a,,b", "/abs", "~/x", "a/../b", "src/*.ts", "src/?.ts", "src/[ab].ts", "src/{a,b}.ts"]) {
    const p = problems(load(t, [...VALID, `parallel.shared-files: ${bad}`]));
    assert.deepEqual(p, [`bad-value: parallel.shared-files = ${bad}  (project)`], bad);
  }
  // What the graph refuses, check reports first (code M1): one rule for both.
  for (const bad of ["./package.json, src/gen/", "-x", "--all", ":(glob)src", ":/", "a//b", "a/./b", ".", "src/./"]) {
    const p = problems(load(t, [...VALID, `parallel.shared-files: ${bad}`]));
    assert.deepEqual(p, [`bad-value: parallel.shared-files = ${bad}  (project)`], bad);
  }
  const dotted = setup(t, [...VALID, "parallel.shared-files: ./x"]);
  const checked = run(["check"], dotted);
  assert.equal(checked.status, 1, checked.stderr);
  assert.ok(checked.stdout.includes("bad-value: parallel.shared-files = ./x  (project)\n"), checked.stdout);
  assert.deepEqual(problems(load(t, [...VALID, "parallel.shared-files: .github/workflows/, Makefile, .env, docs/api/"])), []);

  // Anywhere but the project's own lines: the load-time throw, for every command.
  for (const [project, profile] of [
    [VALID, [line]],
    [[...VALID, `stages.building.${line}`], undefined],
  ] as const) {
    const at = setup(t, [...project], profile && [...profile]);
    for (const args of [["show"], ["get", "parallel.mode"]]) {
      const r = run(args, at);
      assert.equal(r.status, 65, r.stderr);
      assert.match(r.stderr, /project-only-key: /);
    }
    const r = run(["check"], at);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^project-only-key: /);
  }
  const defaults = parseFactoryBlock(readFileSync(defaultsFile, "utf8"), "defaults");
  for (const key of ["parallel.shared-files", "shapes.product.parallel.shared-files"]) {
    const d = { source: "defaults", entries: new Map([...defaults.entries, [key, "docs/"]]) };
    const project = parseFactoryBlock(block(VALID), "project");
    assert.throws(
      () => resolveLayers({ defaults: d, profile: undefined, project }, tempDir(t), layout({ HOME: tempDir(t) })),
      { code: "project-only-key" },
      key,
    );
  }
  assert.doesNotMatch(readFileSync(defaultsFile, "utf8"), /^parallel\.shared-files:/m);
});

test("under auto, each cap is clamped to the profile's own line, else the defaults'; a profile stage line is no ceiling (S37)", (t) => {
  const profile = ["parallel.mode: auto", "parallel.builders: 2"];
  const s = setup(t, [...VALID, "parallel.builders: 9"], profile);
  const c = loadConfig(s.workspace, s.l);
  assert.deepEqual(honouredCap(c, "parallel.builders"), { value: 2, source: "profile", clamped: true });
  assert.equal(showLine(s, "parallel.builders"), "parallel.builders = 2  (profile, clamped)");
  assert.equal(run(["get", "parallel.builders"], s).stdout, "2\n");
  const r = run(["check"], s);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.stdout, "note parallel-clamped: parallel.builders = 9  (project), honoured 2  (profile)\n");

  // No profile line for the caps: the defaults' 1 and 3. A profile stage line is no ceiling.
  const hardening = [...VALID.filter((l) => !l.startsWith("stage:")), "stage: hardening", "parallel.builders: 4"];
  const d = load(t, hardening, ["parallel.mode: auto", "stages.hardening.parallel.checks: 5"]);
  assert.deepEqual(honouredCap(d, "parallel.builders"), { value: 1, source: "defaults", clamped: true });
  assert.deepEqual(honouredCap(d, "parallel.checks"), { value: 3, source: "defaults", clamped: true });
  assert.deepEqual(configNotes(d, ENGINES), [
    "note parallel-narrow: parallel.mode = auto  (profile)",
    "note parallel-clamped: parallel.builders = 4  (project), honoured 1  (defaults)",
    "note parallel-clamped: parallel.checks = 5  (stage:hardening@profile), honoured 3  (defaults)",
  ]);

  // A project line below the ceiling is honoured as it is, with no note.
  const below = setup(t, [...VALID, "parallel.builders: 2", "parallel.checks: 1"], [
    "parallel.mode: auto",
    "parallel.builders: 5",
  ]);
  const b = loadConfig(below.workspace, below.l);
  assert.deepEqual(honouredCap(b, "parallel.builders"), { value: 2, source: "project", clamped: false });
  assert.deepEqual(honouredCap(b, "parallel.checks"), { value: 1, source: "project", clamped: false });
  assert.deepEqual(configNotes(b, ENGINES), []);
  assert.equal(showLine(below, "parallel.builders"), "parallel.builders = 2  (project)");

  // A profile ceiling that isn't 1 to 9 is reported, though a project line overrides it.
  const bad = load(t, [...VALID, "parallel.builders: 2"], ["parallel.mode: auto", "parallel.builders: x"]);
  assert.deepEqual(problems(bad), ["bad-value: parallel.builders = x  (profile)"]);
  // honouredCap fails closed: a ceiling that isn't 1 to 9, or none at all, honours the defaults' value.
  assert.deepEqual(honouredCap(bad, "parallel.builders"), { value: 1, source: "defaults", clamped: true });
  const nan = load(t, [...VALID, "parallel.checks: 5"], ["parallel.mode: auto", "parallel.checks: 0"]);
  assert.deepEqual(honouredCap(nan, "parallel.checks"), { value: 3, source: "defaults", clamped: true });
  const missing = load(t, [...VALID, "parallel.builders: 4", "parallel.checks: 2"], ["parallel.mode: auto"]);
  missing.ceilings.clear();
  assert.deepEqual(honouredCap(missing, "parallel.builders"), { value: 1, source: "defaults", clamped: true });
  assert.deepEqual(honouredCap(missing, "parallel.checks"), { value: 2, source: "project", clamped: false });
  // Under off the ceiling counts for nothing, so an overridden one is ignored, as in 0.3.0.
  const off = load(t, [...VALID, "parallel.builders: 2"], ["parallel.builders: x"]);
  assert.deepEqual(problems(off), []);
});

test("defaults/factory.md's parallel prose gives the four keys' rules, the hold under off and the clamp under auto", () => {
  const text = readFileSync(defaultsFile, "utf8").replace(/\s+/g, " ");
  for (const sentence of [
    "`parallel.mode`: `off` or `auto`. With `off`, the default, the runner holds committing roles (kind `builder`, or a role file that says `commits: true`) to one live run at a time, whatever `parallel.builders` says, and `factory-config check` notes a builders cap above 1 (`parallel-off`).",
    "`off` counts from any layer, but `auto` counts only from the owner's profile itself, never from a project's `factory.md`, a shape or a stage line (`factory-config check` reports one there as `parallel-outside-profile`, and every run is refused)",
    "Under `auto`, each of the two caps is clamped to the owner's ceiling: the profile's own line for that key, never one of its stage lines, else these defaults' line.",
    "A project or shape line may narrow a cap, never widen it past the owner's: one above the ceiling is honoured as the ceiling, and one below it as it is;",
    "`factory-config show` and `get` print the cap that is honoured, and `check` notes each clamp (`parallel-clamped`).",
    "Under `off` the caps are as any layer sets them, and `show` prints them so: the checks cap is any layer's to set, as in 0.3.0, and the runner holds committing roles to one live run anyway.",
    "not starting with `-` or `:`, with no `.` or `..` part (so no leading `./`), no doubled `/`, no control character and no glob character (`*`, `?`, `[`, `]`, `{`, `}`), else `factory-config check` reports `bad-value`",
    "a line of it in the owner's profile, a shape or a stage line stops every `factory-config` command (`project-only-key`)",
  ]) {
    assert.ok(text.includes(sentence), sentence);
  }
  assert.match(readFileSync(defaultsFile, "utf8"), /^parallel\.mode: off$/m);
});

test("under off the caps are any layer's, unclamped, with parallel-off; auto with one builder is parallel-narrow", (t) => {
  const s = setup(t, [...VALID, "parallel.builders: 3", "parallel.checks: 5"], ["parallel.builders: 2"]);
  const c = loadConfig(s.workspace, s.l);
  assert.deepEqual(honouredCap(c, "parallel.builders"), { value: 3, source: "project", clamped: false });
  assert.deepEqual(honouredCap(c, "parallel.checks"), { value: 5, source: "project", clamped: false });
  assert.equal(showLine(s, "parallel.builders"), "parallel.builders = 3  (project)");
  assert.equal(run(["get", "parallel.checks"], s).stdout, "5\n");
  const r = run(["check"], s);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "note parallel-off: parallel.builders = 3  (project)\n");

  const narrow = setup(t, VALID, ["parallel.mode: auto", "parallel.builders: 1"]);
  const n = run(["check"], narrow);
  assert.equal(n.status, 0);
  assert.equal(n.stdout, "note parallel-narrow: parallel.mode = auto  (profile)\n");
  assert.equal(showLine(narrow, "parallel.mode"), "parallel.mode = auto  (profile)");

  assert.deepEqual(configNotes(load(t, VALID), ENGINES), []);
});
