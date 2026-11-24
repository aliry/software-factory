import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { parseFactoryBlock } from "../src/config/parse.ts";
import { loadConfig } from "../src/config/resolve.ts";
import { loadPatterns } from "../src/guard/patterns.ts";
import type { PatternSet } from "../src/guard/patterns.ts";
import { scanText } from "../src/guard/scan.ts";
import { FINDING_ID, parseScenarios, readScenarios } from "../src/guard/text.ts";
import { layout } from "../src/lib/paths.ts";
import { briefPatterns } from "../src/run/preflight.ts";
import { composePrompt, parseRoleFile, promptSources, resolveRole } from "../src/run/roles.ts";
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
  return briefPatterns(loadPatterns(workspace, c, ""));
}

test("every role in the defaults has a role file; frontmatter valid; name matches the file; clearance per R22; commits per R22", () => {
  const all = defaultRoles();
  assert.deepEqual(all, Object.keys(R22).sort(), "the defaults' roles and R22's differ");
  assert.equal(all.length, 11);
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

  put(workspace, "builder", roleText("builder", "Project builder."));
  const overridden = resolveRole("stand-in-builder", workspace, plugin);
  assert.equal(overridden.path, join(plugin, "roles/stand-in-builder.md"));
  assert.equal(overridden.base?.path, join(workspace, "roles/builder.md"));
  assert.equal(composePrompt("Common.", overridden), "Common.\n\nProject builder.\n\nStand-in rules.\n");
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
    "> This plan is built task by task: each task is implemented test-first and reviewed before the next begins.";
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
  assert.equal(hidden.length, 6);
  for (const name of hidden) {
    const body = role(name).body;
    for (const other of hidden.filter((o) => o !== name)) {
      assert.doesNotMatch(body, spoken(other), `${name}.md names ${other}`);
    }
  }
});
