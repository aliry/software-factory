import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { runOk } from "../src/lib/proc.ts";
import { WORKER_IDENTITY } from "../src/run/profile.ts";
import { layout } from "../src/lib/paths.ts";
import { loadConfig } from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { HIDDEN_PHRASES, parseScenarios, shingles, tokens } from "../src/guard/text.ts";
import { loadPatterns } from "../src/guard/patterns.ts";
import { scanRange, scanText } from "../src/guard/scan.ts";
import type { Hit } from "../src/guard/scan.ts";
import { parseGuardArgs } from "../src/guard/cli.ts";
import { parsePatch } from "../src/guard/patch.ts";
import { runBin } from "./helpers/cli.ts";
import { gitEnv, tempHome, tempRepo } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(root, "test/fixtures/scenarios/M1.md");

/** A synthetic security report holding finding SEC-M1-2, with a code block the guard must not shingle. */
const SECURITY_REPORT = [
  "# Security review, M1",
  "",
  "## SEC-M1-2 (minor): Unchecked note length",
  "",
  "The add command writes any length of note straight into the store file without a limit,",
  "so one huge note can fill the disk.",
  "",
  "```ts",
  "export function addNote(store: Store, text: string): void { store.append(text); }",
  "```",
  "",
].join("\n");

interface G {
  home: string;
  repo: string;
  workspace: string;
  env: NodeJS.ProcessEnv;
  git: (...args: string[]) => string;
  /** Writes `files` (path → content), commits them on the current branch with `message`, returns the sha. */
  commit: (files: Record<string, string | Buffer>, message?: string) => string;
  config: () => Effective;
  scan: (range?: string) => Hit[];
}

/**
 * A temp HOME, a product repo on main, a workspace at `~/factories/demo` holding the fixture's
 * scenarios and a security report, and a `work` branch checked out, made from main. `lines` go in
 * the factory block. `base` runs on main before the branch is made.
 */
function setup(t: TestContext, o: { lines?: string[]; base?: (g: G) => void } = {}): G {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const workspace = join(home, "factories/demo");
  mkdirSync(join(workspace, "scenarios"), { recursive: true });
  mkdirSync(join(workspace, "reviews/M1"), { recursive: true });
  const block = ["project: demo", `repo: ${repo}`, ...(o.lines ?? [])].join("\n");
  writeFileSync(join(workspace, "factory.md"), `# Demo\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
  copyFileSync(FIXTURE, join(workspace, "scenarios/M1.md"));
  writeFileSync(join(workspace, "reviews/M1/security.md"), SECURITY_REPORT);
  const env = gitEnv(home);
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env }).stdout.trim();
  const commit = (files: Record<string, string | Buffer>, message = "feat: a change"): string => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), content);
      git("add", "-f", "--", path);
    }
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const config = (): Effective => loadConfig(workspace, layout({ HOME: home }));
  const scan = (range = "main..work"): Hit[] => {
    const c = config();
    return scanRange(repo, range, loadPatterns(workspace, c, ""), c, env);
  };
  const g: G = { home, repo, workspace, env, git, commit, config, scan };
  o.base?.(g);
  git("checkout", "-q", "-b", "work");
  return g;
}

const sha7 = (sha: string): string => sha.slice(0, 7);

test("tokens normalizes case, punctuation, CRLF and full-width letters", () => {
  assert.deepEqual(tokens("Security-Reviewer, said:\r\nHOLD\tout!"), ["security", "reviewer", "said", "hold", "out"]);
  assert.deepEqual(tokens("ＳＣ－Ｍ１－０２ ｔｒｉａｇｅ"), ["sc", "m1", "02", "triage"]);
  assert.deepEqual(tokens("  ...  "), []);
  const s = shingles(tokens("one two three four five six seven eight nine ten eleven"));
  assert.deepEqual([...s], [
    "one two three four five six seven eight nine ten",
    "two three four five six seven eight nine ten eleven",
  ]);
  assert.equal(shingles(tokens("too short to make one")).size, 0);
  assert.ok(HIDDEN_PHRASES.includes("factory-guard"));
});

test("parseScenarios reads ids, Who/Does/Sees and guard values", () => {
  const scenarios = parseScenarios(readFileSync(FIXTURE, "utf8"));
  assert.equal(scenarios.length, 2);
  assert.deepEqual(scenarios[0], {
    id: "SC-M1-01",
    who: "someone who keeps a shopping list in the terminal",
    does: "adds a note, then lists their notes",
    sees: "the new note once at the very top of the list, with the time it was added beside it",
    guard: ["Quenby oat milk", "Varrow seventeen"],
  });
  assert.equal(scenarios[1]?.id, "SC-M1-02");
  assert.deepEqual(scenarios[1]?.guard, ["Pellam tin whistle"]);
  // CRLF, a wrapped field and a steps block whose lines look like fields.
  const crlf = [
    "## SC-X9-10: Wrapped",
    "Who: someone",
    "Sees: a first half",
    "  and a second half",
    "Guard: Zib; ; Zab",
    "```steps",
    "Who: not a field",
    "```",
  ].join("\r\n");
  assert.deepEqual(parseScenarios(crlf), [
    { id: "SC-X9-10", who: "someone", does: "", sees: "a first half and a second half", guard: ["Zib", "Zab"] },
  ]);
});

test("parsePatch gives runs of added lines with their new line numbers", () => {
  const patch = [
    "diff --git a/x b/x",
    "index 1111111..2222222 100644",
    "--- a/x",
    "+++ b/x",
    "@@ -1,0 +2,2 @@",
    "+two",
    "+three",
    "@@ -5 +7 @@",
    "-old",
    "+seven",
    "\\ No newline at end of file",
    "",
  ].join("\n");
  assert.deepEqual(parsePatch(patch), [
    {
      path: "x",
      binary: false,
      blocks: [
        [
          { text: "two", line: 2 },
          { text: "three", line: 3 },
        ],
        [{ text: "seven", line: 7 }],
      ],
    },
  ]);
});

test("clean commit → no hits", (t) => {
  const g = setup(t);
  g.commit(
    { "src/notes.ts": "export function listNotes(): string[] {\n  return [];\n}\n" },
    "feat: notes can be listed",
  );
  // As a worker commits it, under the workers' identity.
  const who = ["-c", `user.name=${WORKER_IDENTITY.name}`, "-c", `user.email=${WORKER_IDENTITY.email}`];
  g.git(...who, "commit", "-q", "--amend", "--no-edit", "--reset-author");
  assert.deepEqual(g.scan(), []);
});

test("the workspace path hits, in full and in ~/ form", (t) => {
  const g = setup(t);
  const sha = g.commit({ "notes.md": `see ${g.workspace}/ledger\nor ~/factories/demo/briefs\n` });
  assert.deepEqual(g.scan(), [
    { kind: "workspace-path", where: `${sha7(sha)} notes.md:1` },
    { kind: "workspace-path", where: `${sha7(sha)} notes.md:2` },
  ]);
});

test("a hidden phrase in a commit message hits", (t) => {
  const g = setup(t);
  const sha = g.commit({ "a.txt": "a\n" }, "fix: what the security reviewer asked for");
  assert.deepEqual(g.scan(), [{ kind: "phrase", where: `${sha7(sha)} message` }]);
});

test("a scenario id in a file hits", (t) => {
  const g = setup(t);
  const sha = g.commit({ "src/rm.ts": "// covers\n// SC-M1-02 here\n" });
  assert.deepEqual(g.scan(), [{ kind: "scenario-id", where: `${sha7(sha)} src/rm.ts:2` }]);
});

test("a path with a space or a non-ASCII letter is read back from the patch", (t) => {
  const g = setup(t);
  const sha = g.commit({ "docs/my notes é.md": "x\r\nSC-M1-01\r\n", "b.txt": "b\n" });
  assert.deepEqual(g.scan(), [{ kind: "scenario-id", where: `${sha7(sha)} docs/my notes é.md:2` }]);
});

test("a guard value in a test fixture hits", (t) => {
  const g = setup(t);
  const sha = g.commit({ "test/fixtures/notes.json": '{\n  "notes": ["pellam  TIN whistle"]\n}\n' });
  assert.deepEqual(g.scan(), [{ kind: "guard-value", where: `${sha7(sha)} test/fixtures/notes.json:2` }]);
});

test("ten words of a Sees: line hit", (t) => {
  const g = setup(t);
  const usage = "# Usage\n\nYou get a short message that the note was already gone, and the list.\n";
  const sha = g.commit({ "docs/usage.md": usage });
  assert.deepEqual(g.scan(), [{ kind: "scenario-text", where: `${sha7(sha)} docs/usage.md:3` }]);
});

test("ten words of a finding hit, but its code block doesn't", (t) => {
  const g = setup(t);
  const sha = g.commit({
    "src/store.ts": "// the add command writes any length of note straight into the store\n",
    "src/add.ts": "export function addNote(store: Store, text: string): void { store.append(text); }\n",
  });
  assert.deepEqual(g.scan(), [{ kind: "report-text", where: `${sha7(sha)} src/store.ts:1` }]);
});

test("a finding id in a comment hits", (t) => {
  const g = setup(t);
  const sha = g.commit({ "src/a.ts": "const a = 1; // fixes ARCH-M1-3\n" });
  assert.deepEqual(g.scan(), [{ kind: "finding-id", where: `${sha7(sha)} src/a.ts:1` }]);
});

test("removed lines never hit; binary files skipped", (t) => {
  const g = setup(t, {
    base: (b) => b.commit({ "old.md": "keep\nSC-M1-01 was here\n" }),
  });
  g.commit({
    "old.md": "keep\n",
    "img.bin": Buffer.concat([Buffer.from("\0PNG"), Buffer.from(" SC-M1-01 Quenby oat milk\n")]),
  });
  assert.deepEqual(g.scan(), []);
});

test("an in-tree .gitattributes can't make a text file binary to the guard", (t) => {
  const g = setup(t, {
    base: (b) => b.commit({ ".gitattributes": "*.md -diff\n" }),
  });
  const sha = g.commit({ "notes.md": "SC-M1-01\n" });
  assert.deepEqual(g.scan(), [{ kind: "scenario-id", where: `${sha7(sha)} notes.md:1` }]);
});

test("a phrase wrapped across two added lines still hits", (t) => {
  const g = setup(t);
  const sha = g.commit({ "notes.md": "intro\n\nas the security\nreviewer said\n" });
  assert.deepEqual(g.scan(), [{ kind: "phrase", where: `${sha7(sha)} notes.md:3` }]);
});

test("a scenario sentence that is in docs/design at the base → no hit", (t) => {
  const sentence = "a short message that the note was already gone, and the list left exactly as it was before";
  const g = setup(t, {
    base: (b) => b.commit({ "docs/design/notes.md": `# Notes\n\nRemoving a missing note shows ${sentence}.\n` }),
  });
  const sha = g.commit({
    "src/rm.ts": `// Shows ${sentence}.\n`,
    "docs/design/review.md": "Each release gets a security review and a design review.\n",
  });
  assert.deepEqual(g.scan(), []);
  // The whole history has no base, so the same sentence hits, in the doc and in the code.
  const hits = g.scan("work").filter((h) => h.kind === "scenario-text");
  assert.deepEqual(hits.at(-1), { kind: "scenario-text", where: `${sha7(sha)} src/rm.ts:1` });
  assert.equal(hits.length, 2);
});

test("guard.allow removes a phrase; guard.extra-phrases adds one", (t) => {
  const lines = ["guard.allow: triage; ARCH-M1-3", "guard.extra-phrases: nightly bake; ; quality gate"];
  const g = setup(t, { lines });
  const sha = g.commit({ "a.md": "Bug triage happens weekly.\nARCH-M1-3\nThe Nightly-Bake job runs.\n" });
  assert.deepEqual(g.scan(), [{ kind: "phrase", where: `${sha7(sha)} a.md:3` }]);
});

test("a path named .factory-input or .factory-output at any depth hits", (t) => {
  const g = setup(t);
  const sha = g.commit({ ".factory-input/brief.md": "do the task\n", "pkg/sub/.Factory-Output/report.md": "done\n" });
  assert.deepEqual(g.scan(), [
    { kind: "factory-folder", where: `${sha7(sha)} .factory-input/brief.md` },
    { kind: "factory-folder", where: `${sha7(sha)} pkg/sub/.Factory-Output/report.md` },
  ]);
});

test("a path that carries hidden text is never printed", (t) => {
  const g = setup(t, { base: (b) => b.commit({ "0-gone.txt": "gone\n" }) });
  g.git("rm", "-q", "0-gone.txt");
  const sha = g.commit({ "a.txt": "a\n", "test/quenby-oat-milk.txt": "x\nSC-M1-01\n" });
  assert.deepEqual(g.scan(), [
    { kind: "guard-value", where: `${sha7(sha)} file#3` },
    { kind: "scenario-id", where: `${sha7(sha)} file#3:2` },
  ]);
  // The documented way to find file #3.
  const list = ["diff-tree", "-r", "--root", "-M", "--diff-merges=first-parent", "--no-commit-id", "--name-only"];
  const names = g.git(...list, sha);
  assert.equal(names.split("\n")[2], "test/quenby-oat-milk.txt");
});

test("scanText names the line, and a merge's own changes are scanned", (t) => {
  const g = setup(t);
  const c = g.config();
  const set = loadPatterns(g.workspace, c, "");
  assert.deepEqual(scanText("Build the list.\nAsk the final\nreviewer.\n", "brief", set), [
    { kind: "phrase", where: "brief:2" },
  ]);
  g.commit({ "a.txt": "a\n" });
  g.git("checkout", "-q", "main");
  g.commit({ "b.txt": "b\n" });
  g.git("checkout", "-q", "work");
  g.git("merge", "-q", "--no-commit", "main");
  writeFileSync(join(g.repo, "b.txt"), "b\nholdout\n");
  g.git("add", "b.txt");
  g.git("commit", "-q", "-m", "merge main");
  const merge = g.git("rev-parse", "HEAD");
  assert.deepEqual(g.scan("main..work"), [{ kind: "phrase", where: `${sha7(merge)} b.txt:2` }]);
});

test("parseGuardArgs takes one range and an optional workspace", () => {
  assert.deepEqual(parseGuardArgs(["main..work", "--workspace", "/w"]), { range: "main..work", workspace: "/w" });
  assert.equal(parseGuardArgs(["main..work"]).workspace, resolve("."));
  for (const argv of [[], ["a", "b"], ["--nope", "x"], ["--workspace"]]) {
    assert.throws(() => parseGuardArgs(argv), { code: "usage", exitCode: 64 });
  }
});

test("CLI: exit 0 clean, exit 1 with hits and no matched text, exit 64 on a bad range", (t) => {
  const g = setup(t);
  g.commit({ "a.txt": "plain\n" }, "chore: plain");
  const o = { env: g.env, cwd: g.workspace };
  const clean = runBin("factory-guard", ["main..work"], o);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stdout, "guard: clean (1 commits)\n");

  const sha = g.commit({ "notes.md": "Quenby oat milk\n" }, "test: the scenario writer's SC-M1-01");
  const hit = runBin("factory-guard", ["main..work", "--workspace", g.workspace], { ...o, cwd: g.home });
  assert.equal(hit.status, 1, hit.stderr);
  const s = sha7(sha);
  assert.equal(hit.stdout, `phrase  ${s} message\nscenario-id  ${s} message\nguard-value  ${s} notes.md:1\n`);
  for (const secret of ["Quenby", "quenby", "SC-M1-01", "scenario writer"]) {
    assert.ok(!hit.stdout.includes(secret) && !hit.stderr.includes(secret), secret);
  }

  for (const range of ["nope..work", "--all", "main..work..x", "README.md"]) {
    const bad = runBin("factory-guard", [range], o);
    assert.equal(bad.status, 64, `${range}: ${bad.stderr}`);
  }
  assert.equal(runBin("factory-guard", [], o).status, 64);
  rmSync(join(g.workspace, "factory.md"));
  assert.equal(runBin("factory-guard", ["main..work"], o).status, 64);
});
