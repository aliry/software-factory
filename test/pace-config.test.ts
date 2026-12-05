import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { layout } from "../src/lib/paths.ts";
import type { Layout } from "../src/lib/paths.ts";
import { knownRoles, loadConfig, paceLines, paceSettings, validate } from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { builderRoles } from "../src/run/roles.ts";
import { ENGINES } from "../src/engines/index.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "bin/factory-config");

const VALID = ["project: demo", "repo: ~/code/demo", "stage: building", "shape: product"];

function block(lines: string[]): string {
  return `# Settings\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`;
}

type Setup = { home: string; workspace: string; l: Layout };

/** A temp HOME and workspace holding `project` as its factory block, and `profile` as the owner's profile if given. */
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

function load(s: Setup): Effective {
  return loadConfig(s.workspace, s.l);
}

function problemsOf(c: Effective, l: Layout): string[] {
  return validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot), ENGINES);
}

function run(args: string[], s: Setup): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(cli, args, { cwd: s.workspace, env: { ...process.env, HOME: s.home }, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function shownLine(s: Setup, key: string): string | undefined {
  return run(["show"], s)
    .stdout.split("\n")
    .find((line) => line.startsWith(`${key} = `));
}

test("a bad pace line is bad-value with its line's source, and counts as the strict value", (t) => {
  const cases: [string, string, string][] = [
    ["builders.truth-edits", "maybe", "refuse"],
    ["parallel.start", "serial", "wave"],
    ["security.review-docs-and-tests", "yes", "true"],
  ];
  for (const [key, bad, strict] of cases) {
    const s = setup(t, [...VALID, `${key}: ${bad}`]);
    const c = load(s);
    assert.deepEqual(problemsOf(c, s.l), [`bad-value: ${key} = ${bad}  (project)`], key);
    assert.equal(c.values.get(key)?.value, strict, key);

    const p = setup(t, VALID, [`stages.building.${key}: ${bad}`]);
    const cp = load(p);
    assert.ok(problemsOf(cp, p.l).includes(`bad-value: ${key} = ${bad}  (stage:building@profile)`), key);
    assert.equal(cp.values.get(key)?.value, strict, key);
  }
  const settings = paceSettings(load(setup(t, [...VALID, "builders.truth-edits: maybe", "parallel.start: serial"])));
  assert.equal(settings.truthEdits, "refuse");
  assert.equal(settings.start, "wave");
});

test("a bad security.prompt-files line is bad-value and requires every review", (t) => {
  for (const bad of ["/abs/*.md", "~/x", "a/../b", "a,,b", ""]) {
    const s = setup(t, [...VALID, `security.prompt-files: ${bad}`]);
    const c = load(s);
    assert.ok(problemsOf(c, s.l).includes(`bad-value: security.prompt-files = ${bad}  (project)`), bad);
    assert.equal(paceSettings(c).reviewDocsAndTests, true, bad);
    assert.equal(c.values.get("security.review-docs-and-tests")?.value, "true", bad);
  }
});

test("a security.prompt-files glob with a trailing / or [ ] { } matches nothing it seems to: bad-value, advising <folder>/**", (t) => {
  for (const bad of ["llm/", "llm/*.md,prompts/", "llm/[ab].md", "llm/{a,b}.md", "llm/{x}.md"]) {
    const s = setup(t, [...VALID, `security.prompt-files: ${bad}`]);
    const c = load(s);
    const line = problemsOf(c, s.l).find((p) => p.startsWith("bad-value: security.prompt-files = "));
    assert.equal(line, `bad-value: security.prompt-files = ${bad}  (project) — a folder is <folder>/**, and a glob takes no [ ] { }`, bad);
    assert.equal(paceSettings(c).reviewDocsAndTests, true, bad);
  }
  const good = setup(t, [...VALID, "security.prompt-files: llm/**,prompts/*.md"]);
  assert.deepEqual(problemsOf(load(good), good.l), []);
});

test("the strictest value among the lines wins, with every line in show", (t) => {
  const wave = setup(t, [...VALID, "parallel.start: eager"], ["parallel.start: wave"]);
  assert.deepEqual(load(wave).values.get("parallel.start"), { value: "wave", source: "profile" });
  assert.deepEqual(paceLines(load(wave), "parallel.start"), [
    { value: "eager", source: "project" },
    { value: "wave", source: "profile" },
    { value: "eager", source: "defaults" },
  ]);
  assert.equal(
    shownLine(wave, "parallel.start"),
    "parallel.start = wave  (profile; the strictest of project eager, profile wave, defaults eager)",
  );
  const get = run(["get", "parallel.start"], wave);
  assert.equal(get.status, 0);
  assert.equal(get.stdout, "wave\n");

  const refuse = setup(t, [...VALID, "builders.truth-edits: refuse"]);
  assert.equal(
    shownLine(refuse, "builders.truth-edits"),
    "builders.truth-edits = refuse  (project; the strictest of project refuse, defaults allow)",
  );
  assert.equal(paceSettings(load(refuse)).truthEdits, "refuse");
});

test("only the current stage's lines apply", (t) => {
  const profile = ["stages.building.security.review-docs-and-tests: true"];
  const building = load(setup(t, [...VALID, "security.review-docs-and-tests: false"], profile));
  assert.deepEqual(building.values.get("security.review-docs-and-tests"), {
    value: "true",
    source: "stage:building@profile",
  });
  assert.equal(paceSettings(building).reviewDocsAndTests, true);

  const hardening = VALID.map((line) => (line === "stage: building" ? "stage: hardening" : line));
  const c = load(setup(t, [...hardening, "security.review-docs-and-tests: false"], profile));
  assert.deepEqual(c.values.get("security.review-docs-and-tests"), { value: "false", source: "project" });
  assert.equal(paceSettings(c).reviewDocsAndTests, false);
});

test("security.prompt-files is every layer's globs together, deduped, in layer order", (t) => {
  const s = setup(t, [...VALID, "security.prompt-files: src/x.txt,llm/**"], ["security.prompt-files: llm/**"]);
  const c = load(s);
  assert.deepEqual(c.values.get("security.prompt-files"), { value: "llm/**,src/x.txt", source: "profile, project" });
  assert.deepEqual(paceSettings(c).promptFiles, ["llm/**", "src/x.txt"]);
  assert.equal(paceSettings(c).reviewDocsAndTests, false);
  assert.deepEqual(problemsOf(c, s.l), []);
  const get = run(["get", "security.prompt-files"], s);
  assert.equal(get.stdout, "llm/**,src/x.txt\n");

  const none = load(setup(t, [...VALID, "security.prompt-files: none"], ["security.prompt-files: none"]));
  assert.equal(none.values.get("security.prompt-files")?.value, "none");
  assert.deepEqual(paceSettings(none).promptFiles, []);
});

test("no pace key is ever standing-compromise: every fast value validates clean", (t) => {
  const fast = [
    "builders.truth-edits: allow",
    "parallel.start: eager",
    "security.review-docs-and-tests: false",
    "security.prompt-files: none",
  ];
  const strict = [
    "builders.truth-edits: refuse",
    "parallel.start: wave",
    "security.review-docs-and-tests: true",
    "security.prompt-files: llm/**",
  ];
  const stage = (lines: string[]): string[] => lines.map((l) => `stages.building.${l}`);
  for (const lines of [fast, strict]) {
    for (const [project, profile] of [
      [lines, undefined],
      [[], lines],
      [stage(lines), undefined],
      [[], stage(lines)],
      [stage(lines), lines],
    ] as const) {
      const s = setup(t, [...VALID, ...project], profile === undefined ? undefined : [...profile]);
      assert.deepEqual(problemsOf(load(s), s.l), [], JSON.stringify({ project, profile }));
    }
  }
});

test("factory-config show on the defaults alone prints the four pace lines", (t) => {
  const s = setup(t, VALID);
  const shown = run(["show"], s).stdout.split("\n");
  for (const line of [
    "builders.truth-edits = allow  (defaults)",
    "parallel.start = eager  (defaults)",
    "security.prompt-files = none  (defaults)",
    "security.review-docs-and-tests = false  (defaults)",
  ]) {
    assert.ok(shown.includes(line), line);
  }
  assert.deepEqual(paceSettings(load(s)), {
    truthEdits: "allow",
    start: "eager",
    reviewDocsAndTests: false,
    promptFiles: [],
  });
});
