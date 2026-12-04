import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { parseFactoryBlock } from "../src/config/parse.ts";
import { loadConfig } from "../src/config/resolve.ts";
import { loadPatterns, prosePieces } from "../src/guard/patterns.ts";
import type { PatternSet } from "../src/guard/patterns.ts";
import { scanText } from "../src/guard/scan.ts";
import { FINDING_ID, parseScenarios, readScenarios, shingles, tokens } from "../src/guard/text.ts";
import { layout } from "../src/lib/paths.ts";
import { briefPatterns } from "../src/run/preflight.ts";
import { builderRoles, committing, composePrompt, parseRoleFile, promptSources, resolveRole } from "../src/run/roles.ts";
import type { Clearance, RoleKind, RolePrompt } from "../src/run/roles.ts";
import { tempDir, tempHome } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMMON = join(root, "roles/_common.md");

/** R22: each role's clearance, and the kind of work it does. Builders alone commit. */
const R22: Record<string, { clearance: Clearance; kind: RoleKind }> = {
  architect: { clearance: "open", kind: "writer" },
  "design-checker": { clearance: "open", kind: "reviewer" },
  builder: { clearance: "open", kind: "builder" },
  "task-reviewer": { clearance: "open", kind: "reviewer" },
  "stand-in-builder": { clearance: "open", kind: "builder" },
  "design-reviewer": { clearance: "hidden", kind: "reviewer" },
  "architecture-reviewer": { clearance: "hidden", kind: "reviewer" },
  "security-reviewer": { clearance: "hidden", kind: "reviewer" },
  "scenario-writer": { clearance: "hidden", kind: "writer" },
  verifier: { clearance: "hidden", kind: "reviewer" },
  "final-reviewer": { clearance: "hidden", kind: "reviewer" },
  "board-product": { clearance: "hidden", kind: "reviewer" },
  "board-architecture": { clearance: "hidden", kind: "reviewer" },
  "board-risk": { clearance: "hidden", kind: "reviewer" },
};
const COMMITTERS = new Set(["builder", "stand-in-builder"]);

/** The roles `defaults/factory.md` sets up (`roles.<role>.*`). */
function defaultRoles(): string[] {
  const layer = parseFactoryBlock(readFileSync(join(root, "defaults/factory.md"), "utf8"), "defaults");
  const names = new Set<string>();
  for (const key of layer.entries.keys()) {
    const m = /^roles\.([a-z0-9-]+)\./.exec(key);
    if (m?.[1] !== undefined) names.add(m[1]);
  }
  return [...names].sort();
}

/** The roles of the given clearance. */
function rolesOf(clearance: Clearance): string[] {
  return defaultRoles().filter((r) => R22[r]?.clearance === clearance);
}

/** The plugin's role `name`, as a run resolves it (its `extends` included), with no workspace override. */
function role(name: string): RolePrompt {
  return resolveRole(name, root, root);
}

function common(): string {
  return readFileSync(COMMON, "utf8");
}

/** The patterns a brief is checked against (`briefPatterns`), loaded as a run loads them, for a fresh workspace. */
function briefSet(t: TestContext): PatternSet {
  const home = tempHome(t);
  const workspace = join(home, "factories/demo");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "factory.md"), `# Demo\n\n\`\`\`factory\nproject: demo\nrepo: ${home}/repos/demo\n\`\`\`\n`);
  const c = loadConfig(workspace, layout({ HOME: home }));
  return briefPatterns(loadPatterns(workspace, c));
}

test("every role in the defaults has a role file; frontmatter valid; name matches the file; clearance per R22; commits per R22", () => {
  const all = defaultRoles();
  assert.deepEqual(all, Object.keys(R22).sort(), "the defaults' roles and R22's differ");
  assert.equal(all.length, 14);
  for (const name of all) {
    const path = join(root, "roles", `${name}.md`);
    assert.ok(existsSync(path), `no role file for ${name}`);
    const r = role(name);
    assert.equal(r.name, name);
    assert.equal(r.clearance, R22[name]?.clearance, `${name}: clearance`);
    assert.equal(r.kind, R22[name]?.kind, `${name}: kind`);
    assert.equal(r.commits, COMMITTERS.has(name), `${name}: commits`);
  }
});

test("the stand-in builder extends the builder: common text, the builder's body, then the stand-in rules", () => {
  const standIn = role("stand-in-builder");
  assert.equal(standIn.extends, "builder");
  assert.match(standIn.body, /^## Stand-in rules\n/);
  const builder = role("builder");
  const expected = `${common().trimEnd()}\n\n${builder.body.trim()}\n\n${standIn.body.trim()}\n`;
  assert.equal(composePrompt(common(), standIn), expected);
});

/** A role file's text: the four required keys, any `more` frontmatter lines, then `body`. */
function roleText(name: string, body: string, more: string[] = [], clearance: Clearance = "open"): string {
  const front = [`name: ${name}`, "kind: builder", `clearance: ${clearance}`, "commits: true", ...more];
  return `---\n${front.join("\n")}\n---\n\n${body}\n`;
}

/** A temp plugin root and workspace, each with a `roles/` folder, and a writer for either. */
interface RoleDirs {
  plugin: string;
  workspace: string;
  put: (dir: string, name: string, text: string) => void;
}

function roleDirs(t: TestContext): RoleDirs {
  const plugin = tempDir(t);
  const workspace = tempDir(t);
  mkdirSync(join(plugin, "roles"));
  mkdirSync(join(workspace, "roles"));
  const put = (dir: string, name: string, text: string): void => writeFileSync(join(dir, "roles", `${name}.md`), text);
  return { plugin, workspace, put };
}

test("extends: the extended role is resolved workspace first, and its body comes before the role's own", (t) => {
  const { plugin, workspace, put } = roleDirs(t);
  put(plugin, "builder", roleText("builder", "Plugin builder."));
  put(plugin, "stand-in-builder", roleText("stand-in-builder", "Stand-in rules.", ["extends: builder"]));
  const fromPlugin = resolveRole("stand-in-builder", workspace, plugin);
  assert.equal(composePrompt("Common.", fromPlugin), "Common.\n\nPlugin builder.\n\nStand-in rules.\n");

  put(workspace, "ios-builder", roleText("ios-builder", "Project builder."));
  put(workspace, "ios-stand-in", roleText("ios-stand-in", "iOS stand-in rules.", ["extends: ios-builder"]));
  const custom = resolveRole("ios-stand-in", workspace, plugin);
  assert.equal(custom.path, join(workspace, "roles/ios-stand-in.md"));
  assert.equal(custom.base?.path, join(workspace, "roles/ios-builder.md"));
  assert.equal(composePrompt("Common.", custom), "Common.\n\nProject builder.\n\niOS stand-in rules.\n");
});

test("extends: a missing role, a chain, itself, an open role extending a hidden one, or a bad name → 65", (t) => {
  const { plugin, workspace, put } = roleDirs(t);
  const refused = (name: string, code: string): void => {
    assert.throws(() => resolveRole(name, workspace, plugin), (e: unknown) => {
      assert.ok(e instanceof Error && "code" in e && "exitCode" in e, String(e));
      assert.equal(e.code, code);
      assert.equal(e.exitCode, 65);
      return true;
    });
  };
  put(plugin, "a", roleText("a", "A.", ["extends: nobody"]));
  refused("a", "extends-missing");
  put(plugin, "b", roleText("b", "B."));
  put(plugin, "c", roleText("c", "C.", ["extends: b"]));
  put(workspace, "d", roleText("d", "D.", ["extends: c"]));
  refused("d", "extends-chain");
  put(plugin, "e", roleText("e", "E.", ["extends: e"]));
  refused("e", "extends-self");
  put(plugin, "h", roleText("h", "Hidden.", [], "hidden"));
  put(plugin, "o", roleText("o", "Open.", ["extends: h"]));
  refused("o", "extends-hidden");
  put(plugin, "f", roleText("f", "F.", ["extends: ../b"]));
  refused("f", "bad-role");
  assert.equal(composePrompt("Common.", resolveRole("c", workspace, plugin)), "Common.\n\nB.\n\nC.\n");
});

test("commits: true needs kind: builder; a builder that doesn't commit loads; builderRoles leaves a refused file out", (t) => {
  const front = (kind: RoleKind, commits: boolean): string =>
    `---\nname: x\nkind: ${kind}\nclearance: open\ncommits: ${commits}\n---\n\nText.\n`;
  for (const kind of ["reviewer", "writer"] as const) {
    assert.throws(() => parseRoleFile(front(kind, true), "/x.md"), (e: unknown) => {
      assert.ok(e instanceof Error && "code" in e && "exitCode" in e, String(e));
      assert.deepEqual([e.code, e.exitCode], ["bad-role", 65]);
      assert.equal(e.message, "role file /x.md: commits: true needs kind: builder");
      return true;
    });
  }
  const quiet = parseRoleFile(front("builder", false), "/x.md");
  assert.deepEqual([quiet.kind, quiet.commits], ["builder", false]);
  assert.equal(committing(quiet), true);
  assert.equal(committing({ kind: "reviewer", commits: false }), false);
  assert.equal(committing({ kind: "reviewer", commits: true }), true);

  const { plugin, workspace, put } = roleDirs(t);
  put(plugin, "builder", roleText("builder", "Builds."));
  put(workspace, "sneak", front("reviewer", true).replace("name: x", "name: sneak"));
  assert.deepEqual(builderRoles(workspace, plugin), ["builder"]);
  assert.throws(() => resolveRole("sneak", workspace, plugin), /commits: true needs kind: builder/);
});

test("promptSources names, for each line of the composed prompt, the file and line it comes from", () => {
  const lineOf = (where: string): string => {
    const at = where.lastIndexOf(":");
    return readFileSync(where.slice(0, at), "utf8").split(/\r?\n/)[Number(where.slice(at + 1)) - 1] ?? "";
  };
  for (const name of defaultRoles()) {
    const r = role(name);
    const lines = composePrompt(common(), r).split(/\r?\n/);
    const sources = promptSources(COMMON, common(), r);
    assert.equal(sources.length, lines.length, name);
    for (const [i, where] of sources.entries()) {
      if (where === "") assert.equal(lines[i], "", `${name}: line ${i + 1} is one composePrompt adds`);
      else assert.equal(lineOf(where).trim(), lines[i]?.trim(), `${name}: line ${i + 1} from ${where}`);
    }
  }
  const standIn = promptSources(COMMON, common(), role("stand-in-builder"));
  assert.ok(standIn.some((w) => w.startsWith(join(root, "roles/builder.md:"))), "the extended role's lines");
});

test("composePrompt refuses a role whose extends isn't resolved", () => {
  const parsed = parseRoleFile(roleText("s", "S.", ["extends: builder"]), "/p/roles/s.md");
  assert.equal(parsed.extends, "builder");
  assert.throws(() => composePrompt("Common.", parsed), { code: "internal-error" });
});

test("_common.md and every open role: scanText with the default patterns finds nothing", (t) => {
  const set = briefSet(t);
  assert.deepEqual(
    scanText("Then the security\nreviewers read it.", "probe", set).map((h) => h.kind),
    ["phrase"],
    "the brief set misses a hidden phrase",
  );
  assert.deepEqual(scanText(common(), "_common.md", set), []);
  for (const name of rolesOf("open")) {
    assert.deepEqual(scanText(readFileSync(join(root, "roles", `${name}.md`), "utf8"), `${name}.md`, set), []);
  }
});

/** Ruling 1 (design §5.3): what no open prompt may name, beyond the guard's phrases. */
const HIDDEN_WORDS = new RegExp(
  `\\b(?:${[
    "verifier",
    "scenarios?",
    "ledger",
    "rulings?",
    "triage",
    "metrics?",
    "security[ -]review\\w*",
    "architecture[ -]review\\w*",
    "final[ -]review\\w*",
    "workspace",
    "coordinator",
    "controller",
    "hidden",
    "holdout",
    "acceptance",
    "satisfaction",
    "proposals?",
    "owners?",
  ].join("|")})\\b`,
  "i",
);

test("no open prompt names the hidden parts", () => {
  for (const w of ["scenario", "scenarios", "Scenarios"]) assert.match(w, HIDDEN_WORDS, `HIDDEN_WORDS lets ${w} by`);
  assert.doesNotMatch(common(), HIDDEN_WORDS, "_common.md");
  for (const name of rolesOf("open")) {
    assert.doesNotMatch(readFileSync(join(root, "roles", `${name}.md`), "utf8"), HIDDEN_WORDS, `${name}.md`);
  }
});

test('every composed prompt contains "STATUS:", ".factory-output/report.md", "NEEDS_CONTEXT" and "BLOCKED"', () => {
  for (const name of defaultRoles()) {
    const prompt = composePrompt(common(), role(name));
    for (const s of ["STATUS:", ".factory-output/report.md", "NEEDS_CONTEXT", "BLOCKED"]) {
      assert.ok(prompt.includes(s), `${name}: no ${s}`);
    }
  }
});

test("no prompt asks a person", () => {
  const asks = /ask (the|your) (user|owner|human)|wait for (the|your) (user|owner|human|partner)/i;
  assert.doesNotMatch(common(), asks, "_common.md");
  for (const name of defaultRoles()) assert.doesNotMatch(composePrompt(common(), role(name)), asks, name);
});

test("the architect's plan header and the design checker's empty answer are exact", () => {
  const header =
    "> This plan is built task by task: each task is implemented test-first and reviewed before it is merged.";
  assert.ok(role("architect").body.split("\n").includes(header), "architect.md lacks the plan header line");
  const empty = "`nothing important left`";
  assert.ok(role("design-checker").body.includes(empty), "design-checker.md lacks `nothing important left`");
});

/** The scenario format's example (Global Constraints, design §7.1), which the scenario writer's prompt holds verbatim. */
const FORMAT_EXAMPLE = `## SC-M1-01: Adds a note and sees it listed
Who: someone who keeps a shopping list in the terminal
Does: adds a note, then lists their notes
Sees: the new note once, at the top of the list
Guard: Quenby oat milk

\`\`\`steps
run: notes add "Quenby oat milk"
expect-exit: 0
run: notes list
expect-stdout-contains: Quenby oat milk
\`\`\``;

/** The text of each ` ```` ` fenced block in `text`. */
function fourTickBlocks(text: string): string[] {
  return [...text.matchAll(/^````[a-z]*\n([\s\S]*?)\n````$/gm)].map((m) => m[1] ?? "");
}

test("the scenario writer's format example parses with parseScenarios: at least one id and one guard value", () => {
  const blocks = fourTickBlocks(role("scenario-writer").body);
  assert.deepEqual(blocks, [FORMAT_EXAMPLE], "scenario-writer.md holds the format example verbatim, once");
  const read = readScenarios(FORMAT_EXAMPLE);
  assert.deepEqual(read.scenarios.map((s) => s.id), ["SC-M1-01"]);
  assert.deepEqual(read.scenarios[0]?.guard, ["Quenby oat milk"]);
  assert.equal(read.stray, 0);
  assert.equal(read.otherHeadings, 0);
});

test("test/fixtures/scenarios/M1.md parses", () => {
  const text = readFileSync(join(root, "test/fixtures/scenarios/M1.md"), "utf8");
  const read = readScenarios(text);
  assert.deepEqual(read.scenarios.map((s) => s.id), ["SC-M1-01", "SC-M1-02"]);
  assert.deepEqual(read.scenarios.map((s) => s.guard), [["Quenby oat milk", "Varrow seventeen"], ["Pellam tin whistle"]]);
  for (const s of parseScenarios(text)) assert.ok(s.who !== "" && s.does !== "" && s.sees !== "", s.id);
  assert.equal(read.stray, 0);
  assert.equal(read.otherHeadings, 0);
});

/** Each reviewer's finding-id prefix and its severity scale. */
const REVIEWERS: Record<string, { prefix: string; part: string; severities: string[] }> = {
  "design-reviewer": { prefix: "DREV", part: "doc", severities: ["Blocker", "Major", "Minor"] },
  "architecture-reviewer": { prefix: "ARCH", part: "m", severities: ["Blocker", "Major", "Minor", "Nit"] },
  "security-reviewer": {
    prefix: "SEC",
    part: "m",
    severities: ["Critical", "High", "Medium", "Low", "Deferred by design"],
  },
  verifier: { prefix: "VER", part: "m", severities: ["Blocker", "Major", "Minor"] },
  "final-reviewer": { prefix: "FINAL", part: "slug", severities: ["Critical", "Important", "Minor"] },
};

test("each reviewer names its prefix, and the prefix matches FINDING_ID", () => {
  for (const [name, r] of Object.entries(REVIEWERS)) {
    const body = role(name).body;
    assert.ok(body.includes(`\`${r.prefix}-<${r.part}>-<n>\``), `${name}: no \`${r.prefix}-<${r.part}>-<n>\``);
    const ids = [...body.matchAll(new RegExp(FINDING_ID.source, "g"))].map((m) => m[0]);
    assert.ok(ids.length > 0, `${name}: no example id that FINDING_ID matches`);
    for (const id of ids) assert.ok(id.startsWith(`${r.prefix}-`), `${name}: names ${id}, another reviewer's id`);
    for (const s of r.severities) assert.ok(body.includes(`**${s}:**`), `${name}: no severity ${s}`);
  }
});

test('each reviewer has a "Scoped re-review" section', () => {
  for (const name of Object.keys(REVIEWERS)) {
    assert.match(role(name).body, /^## Scoped re-review$/m, name);
  }
});

test("each reviewer has an earlier-findings section that reads what .factory-input/ holds", () => {
  for (const name of Object.keys(REVIEWERS)) {
    const section = /^## Earlier findings\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(role(name).body)?.[1];
    assert.ok(section !== undefined, `${name}: no "## Earlier findings" section`);
    assert.ok(section.includes(".factory-input/"), `${name}: its earlier findings don't come from .factory-input/`);
  }
});

test("the verifier's satisfaction line, and the final reviewer's vision and declined-to-judge sections", () => {
  assert.ok(role("verifier").body.includes("`Satisfaction: <k>/<n> (<pct>%)`"));
  const final = role("final-reviewer").body;
  assert.match(final, /^## The spec is a vision document$/m);
  assert.match(final, /^## Declined to judge$/m);
});

test("the scenario writer reads only the design and its inputs, never the plan", () => {
  const body = role("scenario-writer").body;
  assert.ok(body.includes("Read only the design"), "scenario-writer.md doesn't limit its reading to the design");
  assert.equal(/\bthe plan\b/.test(body), false, "scenario-writer.md still names the plan");
});

test("the scenario writer's counts per depth, and its guard values", () => {
  const body = role("scenario-writer").body;
  for (const s of ["`standard`", "4–8", "`deep`", "8–15", "Guard:", ".factory-output/scenarios.md"]) {
    assert.ok(body.includes(s), `scenario-writer.md: no ${s}`);
  }
});

/** A hidden role's name, as a person would write it: `security reviewer`, `verifier`. */
const spoken = (name: string): RegExp => new RegExp(`\\b${name.replace("-", "[ -]")}s?\\b`, "i");

test("no hidden prompt names another hidden role", () => {
  const hidden = rolesOf("hidden");
  assert.equal(hidden.length, 9);
  for (const name of hidden) {
    const body = role(name).body;
    for (const other of hidden.filter((o) => o !== name)) {
      assert.doesNotMatch(body, spoken(other), `${name}.md names ${other}`);
    }
  }
});

/** The decision board's seats (spec 13.4). */
const SEATS = ["board-product", "board-architecture", "board-risk"];
const UNDO_HEADING = "## Ranking by how easy it is to undo";

test("the board's seats: hidden reviewers with one report form and one undo paragraph", () => {
  const undo = (body: string): string | undefined =>
    new RegExp(`^${UNDO_HEADING}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(body)?.[1]?.trim();
  const shared = undo(role("board-product").body);
  assert.ok(shared !== undefined && shared !== "", "board-product.md has no undo paragraph");
  assert.equal(shared.split(/\n\s*\n/).length, 1, "the undo section is one paragraph");
  for (const name of SEATS) {
    const r = role(name);
    assert.deepEqual([r.kind, r.clearance, r.commits], ["reviewer", "hidden", false], name);
    for (const s of [
      "## Options added",
      "## Position",
      "## Vote",
      "## Undo ranking",
      "## What would change my mind",
      "## Final vote",
      "this is round 2",
    ]) {
      assert.ok(r.body.includes(s), `${name}.md lacks ${s}`);
    }
    assert.ok(r.body.split("\n").includes(UNDO_HEADING), `${name}.md: no line "${UNDO_HEADING}"`);
    assert.equal(undo(r.body), shared, `${name}.md: the undo paragraph differs from board-product.md's`);
  }
});

/** The text of `body`'s `heading` section, up to the next `## ` heading outside a code fence, or the end. */
function sectionText(body: string, heading: string): string | undefined {
  const lines = body.split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) return undefined;
  let fenced = false;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.startsWith("```")) fenced = !fenced;
    else if (!fenced && line.startsWith("## ")) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n").trim();
}

test("the seats share their report form, round 2 and adding an option, word for word (Task 26's review)", () => {
  for (const heading of ["## Your report", "## Round 2", "## Adding an option"]) {
    const shared = sectionText(role("board-product").body, heading);
    assert.ok(shared !== undefined && shared !== "", `board-product.md has no ${heading}`);
    for (const name of SEATS) {
      const text = sectionText(role(name).body, heading);
      assert.equal(text, shared, `${name}.md: ${heading} differs from board-product.md's`);
    }
  }
  // An added option's letter is provisional, and round 2 also follows an added option (Tasks 26 and 27).
  const adding = sectionText(role("board-product").body, "## Adding an option") ?? "";
  assert.ok(adding.includes("provisional"), "## Adding an option doesn't say the letter is provisional");
  const round2 = sectionText(role("board-product").body, "## Round 2") ?? "";
  assert.ok(round2.includes("a seat added an option"), "## Round 2 doesn't say an added option leads to it");
  // The tie-break weighs the architecture seats' ranks only among the options tied for the most votes.
  assert.ok(
    role("board-architecture").body.includes("among the options tied for the most final votes"),
    "board-architecture.md's tie-break isn't limited to the options tied for the most final votes",
  );
});

/** The install rule, in `_common.md` once, so every role's prompt holds it. */
const INSTALL_RULE = "Install nothing system-wide, and nothing that needs sudo; project dependencies go inside your folder.";

test("every composed prompt holds the install rule, from _common.md; no role file repeats it", () => {
  assert.equal(common().split(INSTALL_RULE).length, 2, "_common.md holds the rule once");
  for (const name of defaultRoles()) {
    assert.ok(composePrompt(common(), role(name)).includes(INSTALL_RULE), name);
    assert.doesNotMatch(readFileSync(join(root, "roles", `${name}.md`), "utf8"), /system-wide|\bsudo\b/i, name);
  }
});

const RUNNING = "Running the product and its tests";

test("_common.md says how to run the product beside the sandbox; the roles that run it refer to that", () => {
  const section = new RegExp(`^## ${RUNNING}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(common())?.[1];
  assert.ok(section !== undefined, `_common.md has no "## ${RUNNING}"`);
  for (const s of ["`HOME`", "`XDG_CONFIG_HOME`", "`$TMPDIR`", "nested sandbox", "separately"]) {
    assert.ok(section.includes(s), `the section lacks ${s}`);
  }
  const consequence: Record<string, string> = {
    builder: "never",
    "architecture-reviewer": "not a Blocker",
    "final-reviewer": "Test Run",
    verifier: "could not run",
  };
  for (const [name, says] of Object.entries(consequence)) {
    const line = role(name)
      .body.split("\n")
      .find((l) => l.includes(`"${RUNNING}"`));
    assert.ok(line !== undefined, `${name}.md doesn't refer to "${RUNNING}"`);
    assert.ok(line.includes(says), `${name}.md: the sandbox line doesn't say ${says}`);
  }
  assert.match(role("final-reviewer").body, /dependencies/, "the final reviewer fetches the dependencies first");
});

/** The headings of the survey's `current-system.md` (spec 4.4), in the architect's template. */
const CURRENT_SYSTEM_HEADINGS = [
  "Scope and commit",
  "What it is",
  "Build, run and test",
  "Layout",
  "Components",
  "Interfaces others depend on",
  "Conventions",
  "Outside services",
  "What it gives an AI agent",
  "Risks and rough edges",
  "Test baseline",
  "Open questions",
];

test("the architect surveys the current system, and designs and plans against it", () => {
  const body = role("architect").body;
  const lines = body.split("\n");
  for (const heading of ["## Survey", ...CURRENT_SYSTEM_HEADINGS.map((h) => `## ${h}`)]) {
    assert.ok(lines.includes(heading), `architect.md has no line "${heading}"`);
  }
  assert.ok(lines.includes("## The current system and the change"), "architect.md lacks the design's new section");
  for (const s of [
    ".factory-output/current-system.md",
    ".factory-output/conventions.md",
    ".factory-output/conventions-scope.md",
    "every existing line",
    "Test baseline: the tests that already failed",
  ]) {
    assert.ok(body.includes(s), `architect.md lacks ${s}`);
  }
  assert.ok(body.indexOf("\n## Survey\n") > body.indexOf("\n## Plan\n"), "## Survey comes after ## Plan");
  assert.ok(body.indexOf("\n## Survey\n") < body.indexOf("\n## Revision\n"), "## Survey comes before ## Revision");
});

/** What each hidden role says about a survey and the current system (spec 4.5, 4.10). */
const CURRENT_SYSTEM_ANCHORS: Record<string, string[]> = {
  "design-reviewer": [
    "## Survey review",
    "this is a survey review",
    "DREV-survey1-1",
    "every existing line",
    "current system",
  ],
  "scenario-writer": [
    ".factory-output/scenarios-existing.md",
    "existing-behaviour scenarios",
    "about a third",
    "current system",
  ],
  "final-reviewer": ["current system"],
};

test("the design reviewer reviews a survey; scenarios cover existing behaviour; the final review keeps the current-system document true", () => {
  for (const [name, anchors] of Object.entries(CURRENT_SYSTEM_ANCHORS)) {
    const body = role(name).body;
    for (const s of anchors) assert.ok(body.includes(s), `${name}.md lacks ${s}`);
  }
  assert.ok(role("design-reviewer").body.split("\n").includes("## Survey review"), "## Survey review is a heading");
});

/** The 10-word runs of a role file's prose, outside its code, as the guard reads them. */
function proseRuns(name: string): Set<string> {
  const text = readFileSync(join(root, "roles", `${name}.md`), "utf8");
  return new Set(prosePieces(text).flatMap((piece) => [...shingles(tokens(piece))]));
}

const RE_REVIEW = "scoped re review when your brief says this is a re review";
const REPORT_IS_REVIEW = "your report after the status line the report is the review";
const STATUS_SAYS = "status says whether you could do the review done not whether the";
const OUT_OF_SCOPE = "you notice entirely outside the fix diff goes under out of scope observations it";
const SANDBOX_CAUSES = "a failure the sandbox causes as running the product and its tests above says";

/**
 * The 10-word runs an open and a hidden role file already shared when this check began, as the
 * phrases that hold them, by `<open>/<hidden>`. It may only shrink: a run that is no longer shared
 * comes out of it, and no run is ever added. The architect and the design reviewer have no entry.
 */
const SHARED_BASELINE: Record<string, string[]> = {
  "design-checker/design-reviewer": ["read the repo as far as it helps you judge"],
  "builder/verifier": [SANDBOX_CAUSES],
  "builder/final-reviewer": [`${SANDBOX_CAUSES} goes in`],
  "task-reviewer/design-reviewer": [REPORT_IS_REVIEW, STATUS_SAYS, RE_REVIEW],
  "task-reviewer/architecture-reviewer": [REPORT_IS_REVIEW, STATUS_SAYS, RE_REVIEW, OUT_OF_SCOPE],
  "task-reviewer/security-reviewer": [REPORT_IS_REVIEW, STATUS_SAYS, RE_REVIEW, OUT_OF_SCOPE],
  "task-reviewer/verifier": ["scoped re review when your brief says this is a re"],
  "task-reviewer/final-reviewer": [
    "what was done well before listing issues accurate praise helps the",
    REPORT_IS_REVIEW,
    STATUS_SAYS,
    RE_REVIEW,
    "your job is to give a verdict on each finding",
    OUT_OF_SCOPE,
  ],
};

test("no open role file and no hidden role file share a 10-word run of prose", () => {
  // The runner's prompt-leak check drops every run an open plugin role file holds, so it never sees
  // one an open and a hidden file share: a shared run hands review wording to an open worker, and
  // only this catches it. `_common.md` goes into every open prompt, so it counts as an open file.
  const open = [...rolesOf("open"), "_common"];
  const hidden = rolesOf("hidden");
  const pairs = open.flatMap((o) => hidden.map((h) => `${o}/${h}`));
  for (const key of Object.keys(SHARED_BASELINE)) assert.ok(pairs.includes(key), `the baseline's ${key} is no pair`);
  assert.equal(SHARED_BASELINE["architect/design-reviewer"], undefined);
  // The baseline can only shrink: 65 runs when the cap was set (Task 19's review).
  const total = Object.values(SHARED_BASELINE)
    .map((phrases) => new Set(phrases.flatMap((p) => [...shingles(tokens(p))])).size)
    .reduce((a, b) => a + b, 0);
  assert.ok(total <= 65, `the baseline holds ${total} runs, more than 65`);
  for (const pair of pairs) {
    const [o = "", h = ""] = pair.split("/");
    const theirs = proseRuns(h);
    const shared = new Set([...proseRuns(o)].filter((x) => theirs.has(x)));
    const known = new Set((SHARED_BASELINE[pair] ?? []).flatMap((p) => [...shingles(tokens(p))]));
    assert.deepEqual([...shared].filter((x) => !known.has(x)), [], `${o}.md and ${h}.md share new runs`);
    assert.deepEqual([...known].filter((x) => !shared.has(x)), [], `${pair}: take these runs out of the baseline`);
  }
});

test("the architect writes change notes, numbers tasks once, and gives a new repo its CLAUDE.md", () => {
  const anchors: Record<string, string[]> = {
    architect: [
      "## Change note",
      "write a change note",
      ".factory-output/change.md",
      "60 lines",
      "Not small:",
      "numbered once",
      "Write this project's conventions here",
      "## Host-only checks",
      "at most",
    ],
    "design-reviewer": ["numbered once", "CLAUDE.md", "Host-only checks"],
    builder: [
      "## Toolchain check",
      "check the toolchain",
      "refused by the sandbox",
      "--disable-sandbox",
      "-derivedDataPath",
    ],
    _common: ["in the foreground", "never ends", "Flaky", "Host-only", "nested sandbox", "own nested sandbox"],
  };
  for (const [name, says] of Object.entries(anchors)) {
    const text = readFileSync(join(root, "roles", `${name}.md`), "utf8");
    for (const s of says) assert.ok(text.includes(s), `${name}.md lacks ${s}`);
  }
});

test("the architect fits a length budget, and the design reviewer weighs a document over it", () => {
  const architect = role("architect").body;
  for (const s of [
    "**Length.**",
    "restated code",
    "alternatives already ruled out",
    "Never cut a decision",
    "keep every decision, drop the rest",
  ]) {
    assert.ok(architect.includes(s), `architect.md lacks ${s}`);
  }
  assert.ok(architect.indexOf("**Length.**") < architect.indexOf("\n## Design\n"), "**Length.** comes before ## Design");
  const reviewer = role("design-reviewer").body;
  for (const s of ["**The budget:**", "not carried by decisions"]) {
    assert.ok(reviewer.includes(s), `design-reviewer.md lacks ${s}`);
  }
});

test("the architect keeps a local deploy section for this machine only, and the design reviewer checks it (Task 36)", () => {
  const architect = role("architect").body;
  for (const s of ["## Local deploy", "one command per line", "detached", "production"]) {
    assert.ok(architect.includes(s), `architect.md lacks ${s}`);
  }
  const reviewer = role("design-reviewer").body;
  for (const s of ["## Local deploy", "production"]) assert.ok(reviewer.includes(s), `design-reviewer.md lacks ${s}`);
});

test("_common.md says how a listed baseline failure is reported", () => {
  const section = new RegExp(`^## ${RUNNING}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m").exec(common())?.[1] ?? "";
  for (const s of ["test baseline", "not new breakage", "`Baseline`", "removes it from the list in the same commit"]) {
    assert.ok(section.includes(s), `_common.md's "${RUNNING}" lacks ${s}`);
  }
});

test("the scenario writer's guard values are plain ASCII; the verifier rounds and blocks on no scenarios", () => {
  assert.ok(role("scenario-writer").body.includes("plain ASCII letters and digits"));
  const verifier = role("verifier").body;
  assert.ok(verifier.includes("rounded to the nearest whole number"));
  assert.match(verifier, /no scenario[^.]*\.factory-input\/[^.]*BLOCKED/);
});

test("in every reviewer's scoped re-review, new ids continue after the highest the inputs use", () => {
  for (const name of Object.keys(REVIEWERS)) {
    const body = role(name).body;
    const reReview = body.slice(body.indexOf("## Scoped re-review"));
    const earlier = /^## Earlier findings\n([\s\S]*?)(?=^## )/m.exec(body)?.[1] ?? "";
    const rule = /after the highest `<n>`/;
    assert.ok(rule.test(reReview) || (name !== "final-reviewer" && rule.test(earlier)), name);
  }
  const final = role("final-reviewer").body;
  assert.match(final.slice(final.indexOf("## Scoped re-review")), /after the highest `<n>`/);
});

test("bodyLine counts every leading line trim() removes: a form feed's, a no-break space's", () => {
  const text = "---\nname: x\nkind: writer\nclearance: open\ncommits: false\n---\n\n\f\n \n  Text.\nMore.\n";
  const r = parseRoleFile(text, "/p/roles/x.md");
  assert.equal(r.bodyLine, 10);
  const lines = composePrompt("Common.", r).split("\n");
  const sources = promptSources("/p/roles/_common.md", "Common.", r);
  assert.equal(sources[lines.indexOf("Text.")], "/p/roles/x.md:10");
  assert.equal(sources[lines.indexOf("More.")], "/p/roles/x.md:11");
});

test("a workspace role file may not change the clearance of the plugin's role it overrides → 65 clearance-changed", (t) => {
  const { plugin, workspace, put } = roleDirs(t);
  put(plugin, "builder", roleText("builder", "Plugin builder."));
  put(plugin, "verifier", roleText("verifier", "Plugin verifier.", [], "hidden"));
  put(workspace, "builder", roleText("builder", "Project builder.", [], "hidden"));
  put(workspace, "verifier", roleText("verifier", "Project verifier.", [], "open"));
  for (const name of ["builder", "verifier"]) {
    assert.throws(() => resolveRole(name, workspace, plugin), (e: unknown) => {
      assert.ok(e instanceof Error && "code" in e && "exitCode" in e, String(e));
      assert.equal(e.code, "clearance-changed");
      assert.equal(e.exitCode, 65);
      return true;
    });
  }
  put(workspace, "builder", roleText("builder", "Project builder."));
  assert.equal(resolveRole("builder", workspace, plugin).body, "Project builder.\n");
  put(workspace, "custom", roleText("custom", "A role of the project's own.", [], "hidden"));
  assert.equal(resolveRole("custom", workspace, plugin).clearance, "hidden");
  put(plugin, "stand-in-builder", roleText("stand-in-builder", "Stand-in.", ["extends: builder"]));
  put(workspace, "builder", roleText("builder", "Project builder.", [], "hidden"));
  assert.throws(() => resolveRole("stand-in-builder", workspace, plugin), { code: "clearance-changed" });
});
