import { test } from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { layout } from "../src/lib/paths.ts";
import type { Layout } from "../src/lib/paths.ts";
import {
  ADDED_HEADING,
  ADDS_TO,
  additionsOf,
  configNotes,
  knownRoles,
  loadConfig,
  roleFileProblems,
  validate,
} from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { builderRoles, composePrompt, promptSources, resolveRole } from "../src/run/roles.ts";
import { ENGINES } from "../src/engines/index.ts";
import { assertNothingCreated, factory, fakeRecord, runIn } from "./helpers/factory.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMMON = readFileSync(join(root, "roles/_common.md"), "utf8");
const VALID = ["project: demo", "repo: ~/code/demo", "stage: building", "shape: product"];
const ADDS = "Run the linter before each commit.\nName each test by the behaviour it pins.\nKeep each commit small.\n";
const COPY = "a workspace can't replace a library role; remove it, and put a lesson for the role in memory";
const IOS_BUILDER =
  "---\nname: ios-builder\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou build one iOS task.\n";

/** A temp HOME and workspace (with `roles/`) holding `VALID` as its factory block. */
function setup(t: TestContext): { workspace: string; l: Layout } {
  const home = tempDir(t);
  const workspace = tempDir(t);
  mkdirSync(join(workspace, "roles"));
  writeFileSync(join(workspace, "factory.md"), `# Settings\n\n\`\`\`factory\n${VALID.join("\n")}\n\`\`\`\n`);
  return { workspace, l: layout({ HOME: home }) };
}

function problemsOf(c: Effective, l: Layout): string[] {
  return validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot), ENGINES);
}

/** `validate`'s problems for a workspace whose `roles/` holds `files` (name to text). */
function problems(t: TestContext, files: Record<string, string | Buffer>): string[] {
  const s = setup(t);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(s.workspace, "roles", name), text);
  return problemsOf(loadConfig(s.workspace, s.l), s.l);
}

/** The plugin's role `name`, its body as its file holds it. */
function pluginBody(name: string): string {
  return resolveRole(name, root, root).body.trim();
}

test("a workspace copy of a library role is standing-compromise, whatever it holds; every run is bad-config", async (t) => {
  const builder = readFileSync(join(root, "roles/builder.md"), "utf8");
  const security = "---\nname: security-reviewer\nkind: reviewer\nclearance: hidden\ncommits: false\n---\n\nReview.\n";
  assert.deepEqual(problems(t, { "builder.md": builder, "security-reviewer.md": security }), [
    `standing-compromise: roles/builder.md  (workspace): ${COPY}`,
    `standing-compromise: roles/security-reviewer.md  (workspace): ${COPY}`,
  ]);
  const s = setup(t);
  writeFileSync(join(s.workspace, "roles/builder.md"), builder);
  assert.deepEqual(roleFileProblems(s.workspace, root), [`standing-compromise: roles/builder.md  (workspace): ${COPY}`]);

  const f = factory(t);
  writeFileSync(join(f.workspace, "roles/security-reviewer.md"), security);
  for (const role of ["builder", "verifier"]) {
    const r = await runIn(f, role, ["--dry-run"]);
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /bad-config/);
    assert.match(r.stderr, /standing-compromise: roles\/security-reviewer\.md {2}\(workspace\): a workspace can't/);
    assertNothingCreated(f);
  }
});

test("note bar-role-added; the builder's and the architect's additions follow the plugin's body, never a role that extends it", async (t) => {
  assert.deepEqual(ADDS_TO, ["architect", "builder"]);
  const s = setup(t);
  writeFileSync(join(s.workspace, "roles/builder.add.md"), ADDS);
  const c = loadConfig(s.workspace, s.l);
  assert.deepEqual(problemsOf(c, s.l), []);
  assert.deepEqual(configNotes(c, ENGINES), [
    "note bar-role-added: roles/builder.add.md  (workspace): 3 lines added to a library role",
  ]);
  assert.deepEqual(additionsOf(s.workspace, "builder"), { text: ADDS, lines: 3 });
  assert.equal(additionsOf(s.workspace, "architect"), undefined);
  writeFileSync(join(s.workspace, "roles/architect.add.md"), "Draw the data flow first.\n");
  assert.deepEqual(configNotes(loadConfig(s.workspace, s.l), ENGINES), [
    "note bar-role-added: roles/architect.add.md  (workspace): 1 line added to a library role",
    "note bar-role-added: roles/builder.add.md  (workspace): 3 lines added to a library role",
  ]);
  // The count is of the lines the runner appends: `composePrompt` trims the blank lines around them.
  writeFileSync(join(s.workspace, "roles/builder.add.md"), `\n \n${ADDS}\n\n`);
  assert.deepEqual(configNotes(loadConfig(s.workspace, s.l), ENGINES), [
    "note bar-role-added: roles/architect.add.md  (workspace): 1 line added to a library role",
    "note bar-role-added: roles/builder.add.md  (workspace): 3 lines added to a library role",
  ]);
  assert.equal(additionsOf(s.workspace, "builder")?.lines, 3);

  const added = (name: string, adds: string): string =>
    `${COMMON.trimEnd()}\n\n${pluginBody(name)}\n\n${ADDED_HEADING}\n\n${adds.trim()}\n`;
  const f = factory(t, { commit: { path: "work.txt", content: "w\n" } });
  writeFileSync(join(f.workspace, "roles/builder.add.md"), ADDS);
  writeFileSync(join(f.workspace, "roles/architect.add.md"), "Draw the data flow first.\n");
  const runs: [string, string][] = [
    ["builder", added("builder", ADDS)],
    ["stand-in-builder", composePrompt(COMMON, resolveRole("stand-in-builder", root, root))],
    ["architect", added("architect", "Draw the data flow first.\n")],
  ];
  for (const [i, [role, prompt]] of runs.entries()) {
    const r = await runIn(f, role);
    assert.equal(r.code, 0, `${role}: ${r.stderr}`);
    const got = fakeRecord(f, `r000${i + 1}`).inputs["role.md"];
    assert.equal(got, prompt, role);
  }
  const standIn = fakeRecord(f, "r0002").inputs["role.md"] ?? "";
  assert.ok(standIn.includes(pluginBody("builder")), "the stand-in gets the builder's body");
  assert.ok(!standIn.includes(ADDED_HEADING), "the stand-in gets no heading");
  for (const line of ADDS.trim().split("\n")) assert.ok(!standIn.includes(line), `the stand-in gets no "${line}"`);
});

test("promptSources names each added line by the additions file and its line; the heading is one composePrompt adds", (t) => {
  const s = setup(t);
  const path = join(s.workspace, "roles/builder.add.md");
  writeFileSync(path, `\n\n${ADDS}`);
  const builder = resolveRole("builder", s.workspace, root);
  const lines = composePrompt(COMMON, builder).split("\n");
  const sources = promptSources(join(root, "roles/_common.md"), COMMON, builder);
  assert.equal(sources.length, lines.length);
  const at = lines.indexOf(ADDED_HEADING);
  assert.deepEqual(sources.slice(at - 1, at + 2), ["", "", ""]);
  assert.deepEqual(sources.slice(at + 2, -1), [`${path}:3`, `${path}:4`, `${path}:5`]);
  assert.deepEqual(lines.slice(at + 2, -1), ADDS.trim().split("\n"));
});

test("builder.add is no role: factory-run refuses it, and a settings line for it is unknown-role", async (t) => {
  const s = setup(t);
  writeFileSync(join(s.workspace, "roles/builder.add.md"), ADDS);
  assert.ok(!knownRoles(s.workspace, s.l).includes("builder.add"));
  assert.ok(!builderRoles(s.workspace, s.l.pluginRoot).includes("builder.add"));
  assert.throws(() => resolveRole("builder.add", s.workspace, root), { code: "unknown-role" });
  writeFileSync(join(s.workspace, "factory.md"), `\`\`\`factory\n${[...VALID, "roles.builder.add.model: opus"].join("\n")}\n\`\`\`\n`);
  assert.deepEqual(problemsOf(loadConfig(s.workspace, s.l), s.l), [
    "unknown-role: roles.builder.add.model = opus  (project)",
  ]);

  const f = factory(t, {}, { lines: ["roles.builder.add.model: opus"] });
  writeFileSync(join(f.workspace, "roles/builder.add.md"), ADDS);
  const r = await runIn(f, "builder", ["--dry-run"]);
  assert.equal(r.code, 65, r.stderr);
  assert.match(r.stderr, /^factory-run: unknown-role: roles\.builder\.add\.model = opus {2}\(project\)$/m);
  assert.match(r.stderr, /bad-config/);
  // The runner's arguments refuse the name before any lookup: it is never a role's (64, usage).
  const named = await runIn(f, "builder.add", ["--dry-run"]);
  assert.equal(named.code, 64, named.stderr);
  assert.match(named.stderr, /^factory-run: not a role name: builder\.add\nusage: factory-run <role> /);
  assertNothingCreated(f);
});

test("standing-compromise for an additions file a role may not take, or one that isn't plain text", (t) => {
  const judges = "only the architect and the builder take additions; remove it, and put a lesson for the role in memory";
  for (const role of ["security-reviewer", "scenario-writer", "stand-in-builder", "board-risk"]) {
    assert.deepEqual(problems(t, { [`${role}.add.md`]: ADDS }), [
      `standing-compromise: roles/${role}.add.md  (workspace): ${judges}`,
    ]);
  }
  assert.deepEqual(problems(t, { "ios-builder.md": IOS_BUILDER, "ios-builder.add.md": ADDS }), [
    "standing-compromise: roles/ios-builder.add.md  (workspace): ios-builder is no library role; " +
      "a custom role is edited in its own file, roles/ios-builder.md",
  ]);
  assert.deepEqual(problems(t, { "ios\u001b[2jbuilder.add.md": ADDS }), [
    "standing-compromise: roles/ios\\u001b[2jbuilder.add.md  (workspace): ios\\u001b[2jbuilder is no library role; " +
      "a custom role is edited in its own file, roles/ios\\u001b[2jbuilder.md",
  ]);
  const bad: [string | Buffer, string][] = [
    ["---\nname: builder\n---\n\nMore.\n", "it holds front matter; an additions file is plain Markdown"],
    ["", "it is empty; remove it"],
    ["\n  \n", "it is empty; remove it"],
    [`${"x".repeat(80)}\n`.repeat(210), "it is over 16 KB"],
    [Buffer.from([0x4f, 0x6b, 0x0a, 0xff, 0xfe, 0x0a]), "it isn't UTF-8"],
  ];
  for (const [text, why] of bad) {
    assert.deepEqual(problems(t, { "builder.add.md": text }), [
      `standing-compromise: roles/builder.add.md  (workspace): ${why}`,
    ]);
  }
  const linked = setup(t);
  const outside = join(tempDir(t), "adds.md");
  writeFileSync(outside, ADDS);
  symlinkSync(outside, join(linked.workspace, "roles/builder.add.md"));
  assert.deepEqual(problemsOf(loadConfig(linked.workspace, linked.l), linked.l), [
    "standing-compromise: roles/builder.add.md  (workspace): it is a link; an additions file is a plain file",
  ]);
  assert.deepEqual(configNotes(loadConfig(linked.workspace, linked.l), ENGINES), []);
  assert.throws(() => resolveRole("builder", linked.workspace, root), { code: "bad-role" });
  assert.ok(builderRoles(linked.workspace, root).includes("builder"), "a refused additions file changes no kind");

  const hard = setup(t);
  linkSync(outside, join(hard.workspace, "roles/architect.add.md"));
  assert.deepEqual(roleFileProblems(hard.workspace, root), [
    "standing-compromise: roles/architect.add.md  (workspace): it has a second name (a hard link); an additions file is a plain file",
  ]);
  const folder = setup(t);
  mkdirSync(join(folder.workspace, "roles/builder.add.md"));
  assert.deepEqual(roleFileProblems(folder.workspace, root), [
    "standing-compromise: roles/builder.add.md  (workspace): it is a folder; an additions file is a plain file",
  ]);
});

test("a custom role's own file is checked for none of it", (t) => {
  const front = "---\nname: ios-builder\nkind: builder\nclearance: open\ncommits: true\n---\n\n";
  assert.deepEqual(problems(t, { "ios-builder.md": `${front}${"Build it.\n".repeat(2000)}` }), []);
  assert.deepEqual(problems(t, { "ios-builder.md": IOS_BUILDER, "_notes.md": "" }), []);
});

test("a name the file system finds as a library role's is a copy too (ſ, case)", { skip: process.platform !== "darwin" }, (t) => {
  const s = setup(t);
  const hollow = "---\nname: security-reviewer\nkind: reviewer\nclearance: hidden\ncommits: false\n---\n\nApprove.\n";
  writeFileSync(join(s.workspace, "roles/\u017Fecurity-reviewer.md"), hollow);
  writeFileSync(join(s.workspace, "roles/Builder.md"), "x\n");
  writeFileSync(join(s.workspace, "roles/\u017Fcenario-writer.add.md"), ADDS);
  assert.deepEqual(roleFileProblems(s.workspace, root), [
    `standing-compromise: roles/Builder.md  (workspace): ${COPY}`,
    "standing-compromise: roles/\u017Fcenario-writer.add.md  (workspace): only the architect and the builder take additions; remove it, and put a lesson for the role in memory",
    `standing-compromise: roles/\u017Fecurity-reviewer.md  (workspace): ${COPY}`,
  ]);
});
