import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { symlinkSync } from "node:fs";
import { unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { runOk } from "../src/lib/proc.ts";
import { preflight } from "../src/run/preflight.ts";
import { composePrompt, promptSources, resolveRole } from "../src/run/roles.ts";
import { WORKER_IDENTITY } from "../src/run/profile.ts";
import { layout } from "../src/lib/paths.ts";
import { loadConfig } from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { FINDING_ID, HIDDEN_PHRASES, heldShingles, parseScenarios, shingles, tokens } from "../src/guard/text.ts";
import { CACHE_DIR, REPORT_RUN, loadPatterns, prosePieces } from "../src/guard/patterns.ts";
import { promotionDirs, scanRange, scanText, withBase } from "../src/guard/scan.ts";
import type { Hit } from "../src/guard/scan.ts";
import { parseGuardArgs } from "../src/guard/cli.ts";
import { parsePatch } from "../src/guard/patch.ts";
import { BASE_TEXT_CAP, BLOB_CAP, baseText } from "../src/guard/repo.ts";
import { runBin } from "./helpers/cli.ts";
import { plantRepo, recordWorkspaceRepo, registerWorkspace, writeCurrentVersion } from "./helpers/factory.ts";
import { eventBlock } from "./helpers/memory-blocks.ts";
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
  "The `add` command writes any size of text straight into the `store` file and never checks a limit first.",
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
 * A temp HOME, a product repo on main, a workspace at `~/factories/demo` holding a current
 * `factory-version`, the fixture's scenarios and a security report, and a `work` branch checked
 * out, made from main. `lines` go in
 * the factory block. `base` runs on main before the branch is made.
 */
function setup(t: TestContext, o: { lines?: string[]; base?: (g: G) => void; scenarios?: string } = {}): G {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const workspace = join(home, "factories/demo");
  mkdirSync(join(workspace, "scenarios"), { recursive: true });
  mkdirSync(join(workspace, "reviews/M1"), { recursive: true });
  const block = ["project: demo", `repo: ${repo}`, ...(o.lines ?? [])].join("\n");
  writeFileSync(join(workspace, "factory.md"), `# Demo\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
  writeCurrentVersion(workspace);
  recordWorkspaceRepo(workspace, repo, gitEnv(home));
  registerWorkspace(workspace, home);
  if (o.scenarios === undefined) copyFileSync(FIXTURE, join(workspace, "scenarios/M1.md"));
  else writeFileSync(join(workspace, "scenarios/M1.md"), o.scenarios);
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
    return scanRange(repo, range, loadPatterns(workspace, config(), env), env);
  };
  const g: G = { home, repo, workspace, env, git, commit, config, scan };
  o.base?.(g);
  git("checkout", "-q", "-b", "work");
  return g;
}

const sha7 = (sha: string): string => sha.slice(0, 7);

/**
 * Writes a commit object by hand on top of main, with main's tree, the `headers` after tree and
 * parent (author and committer by default), and `body` as its message; points `work` at it.
 */
function rawCommit(
  g: G,
  body: Buffer | string,
  headers?: string[],
  lead = (tree: string, parent: string): string[] => [`tree ${tree}`, `parent ${parent}`],
): string {
  const people = ["author A <a@example.invalid> 1700000000 +0000", "committer A <a@example.invalid> 1700000000 +0000"];
  const head = [...lead(g.git("rev-parse", "main^{tree}"), g.git("rev-parse", "main")), ...(headers ?? people)];
  const input = Buffer.concat([Buffer.from(`${head.join("\n")}\n\n`), Buffer.from(body)]);
  const args = ["-C", g.repo, "hash-object", "-t", "commit", "-w", "--literally", "--stdin"];
  const oid = execFileSync("git", args, { env: g.env, input }).toString().trim();
  g.git("update-ref", "refs/heads/work", oid);
  return oid;
}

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

test("prosePieces: a fence closes only on one of its own character, at least as long, with nothing after it", () => {
  const nested = [
    "intro prose one two three",
    "````markdown",
    "template prose inside outer fence",
    "```ts",
    "inner code content here",
    "```",
    "more template prose",
    "````",
    "after prose",
  ].join("\n");
  assert.deepEqual(prosePieces(nested), ["intro prose one two three", "after prose"]);
  const mixed = ["a", "~~~", "```", "still code", "~~~~", "b", "```js", "x", "```js", "y", "```", "c"].join("\n");
  assert.deepEqual(prosePieces(mixed), ["a", "b", "c"]);
});

test("prosePieces fails closed: an unclosed fence's lines are prose, and a backtick line whose info string holds a backtick opens nothing", (t) => {
  const hidden = "the export writes the list with a mode every other account can read";
  assert.deepEqual(prosePieces(`p\n\`\`\`\n${hidden}`), [`p\n\`\`\`\n${hidden}`]);
  // A closed fence after an unclosed one's opener: the opener is prose, the rest pairs as usual.
  assert.deepEqual(prosePieces("a\n````\nb\n```\ncode\n```\nc"), ["a\n````\nb", "c"]);
  // Here the bare line after it opens a fence that is never closed, so all of it is prose.
  const odd = `a\n\`\`\`js \`x\`\n${hidden}\n\`\`\`\nz`;
  assert.deepEqual(prosePieces(odd), [odd]);
  assert.deepEqual(prosePieces(`a\n\`\`\`js \`x\`\n${hidden}\n\`\`\`\nz\n\`\`\``), [`a\n\`\`\`js \`x\`\n${hidden}`]);
  // Many thousand unclosed openers parse in one pass: a worker writes the reports.
  const many = Array.from({ length: 20_000 }, (_, i) => (i % 2 === 0 ? "```ts" : "~~~~ x")).join("\n");
  const started = Date.now();
  assert.deepEqual(prosePieces(many), [many]);
  assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms for 20,000 unclosed openers`);
  // A tilde fence's info string may hold a backtick.
  assert.deepEqual(prosePieces("a\n~~~ `x`\ncode\n~~~\nb"), ["a", "b"]);
  // So a report's prose after a malformed fence still counts.
  const g = setup(t);
  writeFileSync(join(g.workspace, "reviews/M1/unclosed.md"), `# Review\n\n\`\`\`\n${hidden}\n`);
  const set = loadPatterns(g.workspace, g.config());
  assert.deepEqual(scanText(`Note: ${hidden}.`, "brief", set).map((h) => h.kind), ["report-text"]);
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
    [
      { text: "two", line: 2 },
      { text: "three", line: 3 },
    ],
    [{ text: "seven", line: 7 }],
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

test("a non-ASCII name prints as itself; one with a space, or over 120 characters, as file#<n>", (t) => {
  const g = setup(t);
  const long = `docs/${"n".repeat(116)}.md`;
  const sha = g.commit({
    "b.txt": "b\n",
    "café/naïve.md": "SC-M1-01\n",
    "docs/my notes.md": "x\r\nSC-M1-01\r\n",
    [long]: "SC-M1-01\n",
  });
  assert.deepEqual(g.scan(), [
    { kind: "scenario-id", where: `${sha7(sha)} café/naïve.md:1` },
    { kind: "scenario-id", where: `${sha7(sha)} file#3:2` },
    { kind: "scenario-id", where: `${sha7(sha)} file#4:1` },
  ]);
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

test("a text file with a NUL past its first 8000 bytes also has its printable strings scanned", (t) => {
  const g = setup(t);
  const late = Buffer.concat([Buffer.alloc(9000, "x"), Buffer.from("\n\0"), Buffer.from("holdout notes\n", "utf16le")]);
  const sha = g.commit({ "late.dat": late });
  assert.deepEqual(g.scan(), [{ kind: "phrase", where: `${sha7(sha)} late.dat:binary` }]);
});

test("a text file that isn't UTF-8 has its raw bytes' printable strings scanned", (t) => {
  const g = setup(t);
  const sha = g.commit({ "wide.txt": Buffer.from("ＨＯＬＤＯＵＴ", "utf16le") });
  assert.deepEqual(g.scan(), [{ kind: "phrase", where: `${sha7(sha)} wide.txt:binary` }]);
});

test("removed lines never hit", (t) => {
  const g = setup(t, {
    base: (b) => b.commit({ "old.md": "keep\nSC-M1-01 was here\n" }),
  });
  g.commit({ "old.md": "keep\n" });
  // The removed line gives no hit; the base still holding the id is the scenario's to revise.
  assert.deepEqual(g.scan(), [{ kind: "scenario-in-base", where: "scenarios/M1.md SC-M1-01" }]);
});

test("a binary file's printable strings are scanned, as UTF-8 and UTF-16; one over the cap hits", (t) => {
  const g = setup(t);
  const sha = g.commit({
    "img.bin": Buffer.concat([Buffer.from("\0PNG\x01\x02"), Buffer.from(" SC-M1-01 \0Quenby oat milk\n")]),
    "notes.txt": Buffer.from("\ufeffholdout notes\n", "utf16le"),
    "zeros.bin": Buffer.from([0, 1, 2, 3, 0, 9]),
  });
  const s = sha7(sha);
  assert.deepEqual(g.scan(), [
    { kind: "scenario-id", where: `${s} img.bin:binary` },
    { kind: "guard-value", where: `${s} img.bin:binary` },
    { kind: "phrase", where: `${s} notes.txt:binary` },
  ]);
  const big = g.commit({ "big.dat": Buffer.alloc(9 * 1024 * 1024) });
  assert.deepEqual(g.scan(`${sha}..work`), [{ kind: "binary-too-large", where: `${sha7(big)} big.dat` }]);
});

test("a text file whose parent was binary, or that the owner's attributes call binary, is read as text", (t) => {
  const g = setup(t, { base: (b) => b.commit({ "deps.lock": "a\n" }) });
  writeFileSync(join(g.repo, ".git/info/attributes"), "* -diff\n");
  g.commit({ "notes.md": Buffer.from("\ufeffplain words\n", "utf16le") });
  const sha = g.commit({ "notes.md": "SC-M1-01 holdout\n", "deps.lock": "a\nQuenby oat milk\n" });
  const s = sha7(sha);
  assert.deepEqual(g.scan(), [
    { kind: "guard-value", where: `${s} deps.lock:2` },
    { kind: "phrase", where: `${s} notes.md:1` },
    { kind: "scenario-id", where: `${s} notes.md:1` },
  ]);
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

test("plurals, inflections and camelCase joins of a hidden phrase hit; a security review doesn't", (t) => {
  const g = setup(t);
  const text = [
    "Make it pass the hidden scenarios.",
    "The security reviewers met.",
    "We triaged it.",
    "Triaging continues.",
    "two holdouts",
    "const securityReviewer = 1;",
    "class HiddenScenario {}",
    "Each release gets a security review, and security reviews are kept.",
    "reviewing the design",
  ].join("\n");
  const sha = g.commit({ "a.md": `${text}\n` });
  const s = sha7(sha);
  assert.deepEqual(
    g.scan(),
    [1, 2, 3, 4, 5, 6, 7].map((line) => ({ kind: "phrase", where: `${s} a.md:${line}` })),
  );
});

test("role prompts count as hidden text, and so do the staging folders' names", (t) => {
  const g = setup(t);
  mkdirSync(join(g.workspace, "roles"));
  const custom = "You check that every screen of the product reads well aloud to someone who cannot see it.";
  writeFileSync(join(g.workspace, "roles/narrator.md"), `---\nname: narrator\n---\n\n${custom}\n`);
  const common = readFileSync(join(root, "roles/_common.md"), "utf8");
  const files = { "docs/guide.md": common, "docs/a11y.md": `${custom}\n`, "a.sh": "cat .factory-input/brief.md\n" };
  const sha = g.commit(files);
  const s = sha7(sha);
  const hits = g.scan();
  assert.deepEqual(hits.filter((h) => !h.where.startsWith(`${s} docs/guide.md:`)), [
    { kind: "factory-folder", where: `${s} a.sh:1` },
    { kind: "role-text", where: `${s} docs/a11y.md:1` },
  ]);
  assert.ok(hits.some((h) => h.kind === "role-text" && h.where.startsWith(`${s} docs/guide.md:`)));
});

test("report sentences hit with their short code spans, with or without the backticks", (t) => {
  const g = setup(t);
  const line =
    "The `add` command writes any size of text straight into the `store` file and never checks a limit first.";
  const sha = g.commit({ "a.md": `${line}\n${line.replaceAll("`", "")}\n` });
  assert.deepEqual(g.scan(), [
    { kind: "report-text", where: `${sha7(sha)} a.md:1` },
    { kind: "report-text", where: `${sha7(sha)} a.md:2` },
  ]);
});

test("the workspace path hits as $HOME and ${HOME}, and as a tree path", (t) => {
  const g = setup(t);
  const sha = g.commit({
    "a.sh": 'cat "$HOME/factories/demo/briefs/b1.md"\ncat "${HOME}/factories/demo/x"\n',
    [`${g.workspace.slice(1)}/runs/r0001/report.md`]: "plain\n",
  });
  const s = sha7(sha);
  assert.deepEqual(g.scan(), [
    { kind: "workspace-path", where: `${s} a.sh:1` },
    { kind: "workspace-path", where: `${s} a.sh:2` },
    { kind: "workspace-path", where: `${s} file#2` },
  ]);
});

test("every commit header but tree and parent is scanned; an unknown header hits", (t) => {
  const g = setup(t);
  const people = ["author Hidden Scenario <a@example.invalid> 1 +0000", "committer A <a@example.invalid> 1 +0000"];
  const a = rawCommit(g, "plain\n", people);
  assert.deepEqual(g.scan(), [{ kind: "phrase", where: `${sha7(a)} header` }]);
  const plain = ["author A <a@example.invalid> 1 +0000", "committer A <a@example.invalid> 1 +0000"];
  const b = rawCommit(g, "plain\n", [...plain, "x-note Quenby oat milk"]);
  assert.deepEqual(g.scan(), [
    { kind: "unknown-header", where: `${sha7(b)} header` },
    { kind: "guard-value", where: `${sha7(b)} header` },
  ]);
});

test("only the first tree line and the parent lines right after it are skipped", (t) => {
  const g = setup(t);
  const plain = ["author A <a@example.invalid> 1 +0000", "committer A <a@example.invalid> 1 +0000"];
  const main = g.git("rev-parse", "main");
  for (const extra of [[`parent ${main}`, "tree holdout"], [`parent ${main}`, " holdout"], ["tree 1234 holdout"]]) {
    const c = rawCommit(g, "plain\n", [...plain, ...extra]);
    assert.deepEqual(g.scan(), [
      { kind: "unknown-header", where: `${sha7(c)} header` },
      { kind: "phrase", where: `${sha7(c)} header` },
    ], extra.join(" | "));
  }
  // A continuation line under the skipped tree line, or under a leading parent line.
  const leads = [
    (tree: string, parent: string): string[] => [`tree ${tree}`, " holdout", `parent ${parent}`],
    (tree: string, parent: string): string[] => [`tree ${tree}`, `parent ${parent}`, " holdout"],
  ];
  for (const lead of leads) {
    const c = rawCommit(g, "plain\n", plain, lead);
    const hits = g.scan(c);
    assert.deepEqual(hits.slice(0, 2), [
      { kind: "unknown-header", where: `${sha7(c)} header` },
      { kind: "phrase", where: `${sha7(c)} header` },
    ]);
  }
});

test("a known header given twice is unknown, but mergetags may repeat", (t) => {
  const g = setup(t);
  const plain = ["author A <a@example.invalid> 1 +0000", "committer A <a@example.invalid> 1 +0000"];
  const twice = rawCommit(g, "fix +AGgAbwBsAGQAbwB1AHQ-\n", [...plain, "encoding UTF-7", "encoding UTF-8"]);
  assert.deepEqual(g.scan(), [
    { kind: "unknown-header", where: `${sha7(twice)} header` },
    { kind: "bad-encoding", where: `${sha7(twice)} message` },
  ]);
  const tag = ["mergetag object 0000000000000000000000000000000000000000", " type commit", " tag v1"];
  rawCommit(g, "plain\n", [...plain, ...tag, ...tag]);
  assert.deepEqual(g.scan(), []);
});

test("a NUL in a message or the headers is bad-encoding, and a message's UTF-16 strings are scanned", (t) => {
  const g = setup(t);
  const people = ["author A <a@example.invalid> 1 +0000", "committer A <a@example.invalid> 1 +0000"];
  const u16 = rawCommit(g, Buffer.from("fix\n\nholdout SC-M1-01\n", "utf16le"));
  assert.deepEqual(g.scan(), [
    { kind: "bad-encoding", where: `${sha7(u16)} message` },
    { kind: "phrase", where: `${sha7(u16)} message` },
    { kind: "scenario-id", where: `${sha7(u16)} message` },
  ]);
  const nul = rawCommit(g, Buffer.from("fix\0 notes\n"));
  assert.deepEqual(g.scan(), [{ kind: "bad-encoding", where: `${sha7(nul)} message` }]);
  const head = rawCommit(g, "plain\n", ["author A\0 <a@example.invalid> 1 +0000", ...people.slice(1)]);
  assert.deepEqual(g.scan(), [{ kind: "bad-encoding", where: `${sha7(head)} header` }]);
});

test("an encoding outside the ASCII supersets is bad-encoding, whatever the message holds", (t) => {
  const g = setup(t);
  const people = ["author A <a@example.invalid> 1 +0000", "committer A <a@example.invalid> 1 +0000"];
  for (const encoding of ["UTF-7", "UTF-16LE", "EBCDIC-US"]) {
    const c = rawCommit(g, "plain words\n", [...people, `encoding ${encoding}`]);
    assert.deepEqual(g.scan(), [{ kind: "bad-encoding", where: `${sha7(c)} message` }], encoding);
  }
  for (const encoding of ["UTF-8", "us-ascii", "ISO-8859-15", "latin1", "windows-1252", "cp1252"]) {
    rawCommit(g, "plain words\n", [...people, `encoding ${encoding}`]);
    assert.deepEqual(g.scan(), [], encoding);
  }
});

test("a message is read as git re-encodes it; bytes that aren't UTF-8, or an encoding git can't convert, hit", (t) => {
  const g = setup(t);
  const people = ["author A <a@example.invalid> 1 +0000", "committer A <a@example.invalid> 1 +0000"];
  const latin = rawCommit(g, Buffer.from("caf\xe9 holdout\n", "latin1"), [...people, "encoding ISO-8859-1"]);
  assert.deepEqual(g.scan(), [{ kind: "phrase", where: `${sha7(latin)} message` }]);
  const raw = rawCommit(g, Buffer.from("caf\xe9 notes\n", "latin1"));
  assert.deepEqual(g.scan(), [{ kind: "bad-encoding", where: `${sha7(raw)} message` }]);
  // Valid UTF-8 either way, but git can't convert from an encoding it doesn't know, and leaves it.
  const nope = rawCommit(g, Buffer.from("café notes\n", "utf8"), [...people, "encoding X-NO-SUCH"]);
  assert.deepEqual(g.scan(), [{ kind: "bad-encoding", where: `${sha7(nope)} message` }]);
});

test("a scenario file that drifts from the format: labels read as bold, bulleted, indented or lower-case", (t) => {
  const fixture = readFileSync(FIXTURE, "utf8");
  const forms = [
    fixture.replace(/^(Who|Does|Sees|Guard):/gm, "**$1:**"),
    fixture.replace(/^(Who|Does|Sees|Guard):/gm, "**$1**:"),
    fixture.replace(/^(Who|Does|Sees|Guard):/gm, "- $1:"),
    fixture.replace(/^(Who|Does|Sees|Guard):/gm, "  $1:"),
    fixture.replace(/^(Who|Does|Sees|Guard):/gm, (m) => m.toLowerCase()),
    fixture.replace(/^## SC/gm, "### SC"),
  ];
  for (const scenarios of forms) {
    const g = setup(t, { scenarios });
    const text = "Pellam tin whistle\nYou see the new note once at the very top of the list, with the time.\n";
    const sha = g.commit({ "a.md": text });
    assert.deepEqual(g.scan(), [
      { kind: "guard-value", where: `${sha7(sha)} a.md:1` },
      { kind: "scenario-text", where: `${sha7(sha)} a.md:2` },
    ]);
  }
});

test("a scenario file the guard can't fully read is refused, by counts", (t) => {
  const fixture = readFileSync(FIXTURE, "utf8");
  const forms: [string, RegExp][] = [
    [fixture.replace(/^Guard: Pellam.*$/m, ""), /1 of 2 scenario\(s\) lack/],
    [fixture.replace(/^Sees: the new.*$/m, "Seen: the new note"), /1 of 2 scenario\(s\) lack/],
    [fixture.replace(/^## SC-/gm, "## Scenario SC-"), /no "## SC-…" section/],
    [fixture.replace(/SC-M1-0(\d)/g, "SC-M1-$1"), /no "## SC-…" section/],
    [fixture.replace(/SC-M1-/g, "SC-"), /no "## SC-…" section/],
    [fixture.replace(/^## SC-M1-0(\d)/gm, "## Scenario $1"), /no "## SC-…" section/],
    [fixture.replace(/SC-M1/g, "sc-m1"), /no "## SC-…" section/],
    [fixture.replace("## SC-M1-02", "## Scenario 2"), /1 heading\(s\) that aren't "## SC-…"/],
    [
      fixture
        .replace("## SC-M1-02", "## Scenario 2")
        .replace("Who: someone tidying", "Who - someone tidying")
        .replace("Does: removes", "Does - removes")
        .replace("Sees: a short", "Sees - a short")
        .replace("Guard: Pellam", "Guard - Pellam"),
      /1 heading\(s\) that aren't "## SC-…"/,
    ],
    [fixture.replace("```steps", "### Steps\n\n```steps"), /1 heading\(s\) that aren't "## SC-…"/],
    [fixture.replace("# M1 scenarios\n", "# M1 scenarios\n\nWho: someone stray\n"), /1 field line\(s\) outside/],
    ["# M1\n\nNo scenarios yet.\n", /no "## SC-…" section/],
    [fixture.replace("Guard: Pellam tin whistle", "Guard: Щука Ёжик"), /1 guard value\(s\) that give no pattern/],
  ];
  for (const [scenarios, message] of forms) {
    const g = setup(t, { scenarios });
    assert.throws(() => loadPatterns(g.workspace, g.config()), { code: "scenario-format", exitCode: 65, message });
    g.commit({ "a.txt": "a\n" });
    const r = runBin("factory-guard", ["main..work"], { env: g.env, cwd: g.workspace });
    assert.equal(r.status, 65);
    assert.equal(r.stdout, "");
    assert.ok(!r.stderr.includes("Pellam") && !r.stderr.includes("the new note"), r.stderr);
    assert.ok(!r.stderr.includes("Щука") && !r.stderr.includes("Ёжик"), r.stderr);
  }
});

test("replace refs are ignored: the guard reads the commits a fetch would", (t) => {
  const g = setup(t);
  const tip = g.commit({ "a.md": "holdout\n" });
  g.git("checkout", "-q", "-b", "clean", "main");
  const clean = g.commit({ "a.md": "plain\n" });
  g.git("replace", tip, clean);
  assert.deepEqual(g.scan(), [{ kind: "phrase", where: `${sha7(tip)} a.md:1` }]);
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

/**
 * A repo made as `setup` makes one, whose main gets one commit per entry of `bases`: the base
 * commits, in order. The first drops the README `tempRepo` makes, so each base holds only what
 * the test gives it (and `extra` stages, for links and gitlinks).
 */
function baseRepo(
  t: TestContext,
  bases: Record<string, string | Buffer>[],
  extra?: (g: G) => void,
): { g: G; shas: string[] } {
  const shas: string[] = [];
  const g = setup(t, {
    base: (b) => {
      b.git("rm", "-q", "README.md");
      extra?.(b);
      for (const files of bases) shas.push(b.commit(files, "chore: a base"));
    },
  });
  return { g, shas };
}

const TREE = { "b.txt": "two", "a.txt": "one", "docs/c.md": "three", "copy.txt": "one" };

test("baseText reads every tracked text file at a base, once per blob, in git's path order", (t) => {
  const { g, shas } = baseRepo(t, [TREE, { "d.txt": "four" }]);
  const [first, second] = shas as [string, string];
  assert.deepEqual(baseText(g.repo, [first], g.env), ["one", "two", "three"]);
  assert.deepEqual(baseText(g.repo, [first, second], g.env), ["one", "two", "three", "four"]);
});

test("baseText leaves out links, submodules, files holding a NUL, and blobs over BLOB_CAP", (t) => {
  const bin = Buffer.alloc(20000, 0x61);
  bin[10000] = 0;
  const { g, shas } = baseRepo(t, [{ "a.txt": "one", "bin.dat": bin, "big.txt": "a".repeat(BLOB_CAP + 1) }], (b) => {
    symlinkSync("a.txt", join(b.repo, "link"));
    b.git("add", "link");
    b.git("update-index", "--add", "--cacheinfo", `160000,${b.git("rev-parse", "HEAD")},vendor/lib`);
  });
  const base = shas[0] as string;
  assert.equal(g.git("ls-tree", "-r", "--name-only", base), "a.txt\nbig.txt\nbin.dat\nlink\nvendor/lib");
  assert.deepEqual(baseText(g.repo, [base], g.env), ["one"]);
});

test("baseText with paths reads only those folders", (t) => {
  const { g, shas } = baseRepo(t, [TREE]);
  assert.deepEqual(baseText(g.repo, shas, g.env, { paths: ["docs"] }), ["three"]);
});

test("baseText stops before the file that would pass the cap, and reads none after it", (t) => {
  const a = "a".repeat(10);
  const { g, shas } = baseRepo(t, [{ "a.txt": a, "b.txt": "b".repeat(30), "c.txt": "c".repeat(5) }]);
  assert.deepEqual(baseText(g.repo, shas, g.env, { cap: 20 }), [a]);
  assert.equal(BASE_TEXT_CAP, 128 * 1024 * 1024);
});

test("a base that isn't a commit of the repo is scan-failed, exit 70", (t) => {
  const { g, shas } = baseRepo(t, [TREE]);
  for (const base of ["0".repeat(40), "nope"]) {
    assert.throws(() => baseText(g.repo, [base], g.env), { code: "scan-failed", exitCode: 70 });
  }
  // git exits 0 on a blob it can't find: `ls-tree -l` sizes it "BAD", `cat-file --batch` says "missing".
  const oid = g.git("rev-parse", "main:b.txt");
  unlinkSync(join(g.repo, ".git/objects", oid.slice(0, 2), oid.slice(2)));
  assert.throws(() => baseText(g.repo, shas, g.env), { code: "scan-failed", exitCode: 70 });
});

test("heldShingles finds the wanted runs a token list holds, and only those", () => {
  const words = Array.from({ length: 30 }, (_, i) => `w${i}`);
  const toks = tokens(words.join(" "));
  const run = (at: number): string => words.slice(at, at + 10).join(" ");
  const held = [run(0), run(7), run(20)];
  const oneOff = [...words.slice(3, 12), "nope"].join(" ");
  const absent = words.slice(0, 10).reverse().join(" ");
  assert.deepEqual([...heldShingles(toks, new Set([...held, oneOff, absent]))].sort(), held.sort());
  assert.deepEqual([...heldShingles(toks.slice(0, 9), new Set(held))], []);
});

/** The first sentence of SECURITY_REPORT's finding. */
const FINDING_SENTENCE = SECURITY_REPORT.split("\n").slice(4, 6).join("\n");

test("what the base holds passes the guard; each still hits when the base lacks it", (t) => {
  const work = (g: G): void => {
    g.commit({ "src/sort.ts": "// Triaged first: triageQueue()\n", "notes.md": `See SEC-2024-01.\n${FINDING_SENTENCE}\n` });
  };
  const base = {
    "src/queue.ts": "// triage the queue\n",
    "CHANGELOG.md": "Fixed SEC-2024-01.\n",
    "docs/notes.md": `# Notes\n\n${FINDING_SENTENCE}\n`,
  };
  const based = setup(t, { base: (b) => b.commit(base) });
  work(based);
  assert.deepEqual(based.scan(), []);
  const bare = setup(t);
  work(bare);
  assert.deepEqual([...new Set(bare.scan().map((h) => h.kind))].sort(), ["finding-id", "phrase", "report-text"]);
});

test("a phrase the base holds only inflected, in camelCase or wrapped over CRLF lines is let through", (t) => {
  for (const [held, line] of [
    ["const reTriaged = 1;\r\n", "triage"],
    ["satisfaction\r\nscore", "Satisfaction Score"],
  ] as const) {
    const based = setup(t, { base: (b) => b.commit({ "src/a.ts": held }) });
    based.commit({ "b.md": `${line}\n` });
    assert.deepEqual(based.scan(), [], line);
    const bare = setup(t);
    const sha = bare.commit({ "b.md": `${line}\n` });
    assert.deepEqual(bare.scan(), [{ kind: "phrase", where: `${sha7(sha)} b.md:1` }], line);
  }
});

test("withBase lets the brief-only phrases the base holds through, and never the workspace path or the staging folders", (t) => {
  const g = setup(t);
  const set = loadPatterns(g.workspace, g.config());
  const out = withBase(set, ["the Verifier module\n"]);
  assert.ok(out.allow.has("verifier"));
  assert.ok(!out.allow.has("scenario"));
  assert.deepEqual(out.paths, set.paths);
  assert.deepEqual(out.folders, set.folders);
  const inBase = withBase(set, [`${g.workspace}/notes.md and .factory-input/brief.md\n`]);
  assert.deepEqual(inBase.paths, set.paths);
  assert.deepEqual(inBase.folders, set.folders);
  assert.deepEqual(scanText(`${g.workspace}\n.factory-input\n`, "t", inBase).map((h) => h.kind), [
    "workspace-path",
    "factory-folder",
  ]);
});

test("past the cap, the rest of the base is unread, so its words still hit", (t) => {
  const { g } = baseRepo(t, [{ "a.txt": "filler words\n".repeat(160), "z.txt": "triage\n" }]);
  const set = loadPatterns(g.workspace, g.config());
  const kinds = (o: { cap?: number }): string[] =>
    scanText("triage", "t", withBase(set, baseText(g.repo, ["main"], g.env, o))).map((h) => h.kind);
  assert.deepEqual(kinds({ cap: 1024 }), ["phrase"]);
  assert.deepEqual(kinds({}), []);
});

test("promotionDirs leaves out a promotion folder that names the repo's top, which as a path reads the whole tree", (t) => {
  assert.deepEqual(promotionDirs(setup(t).config()), ["docs/design", "docs/plans"]);
  const top = setup(t, { lines: ["promote.design-dir: .", "promote.plan-dir: ./"] });
  top.commit({ "a.md": "triage\n" });
  assert.deepEqual(baseText(top.repo, ["work"], top.env, { paths: ["."] }), ["# test repo\n", "triage\n"]);
  assert.deepEqual(promotionDirs(top.config()), []);
  assert.deepEqual(baseText(top.repo, ["work"], top.env, { paths: promotionDirs(top.config()) }), []);
  const one = setup(t, { lines: ["promote.design-dir: ./docs/design/", "promote.plan-dir: ."] });
  assert.deepEqual(promotionDirs(one.config()), ["./docs/design/"]);
});

/** A seeded generator of 32-bit numbers (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return (x ^ (x >>> 14)) >>> 0;
  };
}

test("a base of 10,000 files and 100 MB of text is let through in time that grows linearly with its size", (t) => {
  const g = setup(t);
  const next = seeded(42);
  const syllables = ["ka", "lo", "mi", "ren", "tas", "vo", "pel", "dun", "ri", "sa", "bek", "nu", "zo", "fi", "gar"];
  const vocab = Array.from({ length: 2000 }, () =>
    Array.from({ length: 1 + (next() % 3) }, () => syllables[next() % syllables.length]).join(""),
  );
  /** 10,000 bytes of words, `lead` first. */
  const file = (lead: string[]): string => {
    const words = [...lead];
    for (let length = 0; length < 10_000; ) {
      const w = vocab[next() % vocab.length] ?? "ka";
      words.push(w);
      length += w.length + 1;
    }
    return `${words.join(" ").slice(0, 9_999)}\n`;
  };
  /** A commit on `ref` of `count` such files, the last one `holdout` first. */
  const commit = (ref: string, count: number): string[] => {
    const parts = [`commit refs/heads/${ref}\ncommitter T <t@example.invalid> 1700000000 +0000\ndata 4\nbig\n`];
    for (let i = 0; i < count; i++) {
      const last = i === count - 1;
      const path = last ? `zz/${i}.txt` : `${String(Math.floor(i / 100)).padStart(2, "0")}/${i}.txt`;
      const text = file(last ? ["holdout"] : []);
      parts.push(`M 100644 inline ${path}\ndata ${text.length}\n${text}\n`);
    }
    return parts;
  };
  const input = [...commit("big", 10_000), ...commit("small", 1_000)].join("");
  execFileSync("git", ["-C", g.repo, "fast-import", "--quiet"], { env: g.env, input });
  const base = g.git("rev-parse", "big");
  const listed = g.git("ls-tree", "-r", "-l", base).split("\n");
  assert.equal(listed.length, 10_000);
  assert.ok(listed.every((l) => / 10000\t/.test(l)));
  assert.match(listed.at(-1) ?? "", /\tzz\/9999\.txt$/);
  const c = g.config();
  const timed = (ref: string): { cpu: number; wall: number; out: ReturnType<typeof withBase> } => {
    const cpu = process.cpuUsage();
    const started = performance.now();
    const out = withBase(loadPatterns(g.workspace, c), baseText(g.repo, [g.git("rev-parse", ref)], g.env));
    const used = process.cpuUsage(cpu);
    return { cpu: used.user + used.system, wall: performance.now() - started, out };
  };
  // Guards against a quadratic regression in the base scan (each file's text checked against all
  // the text before it, say). A fixed budget failed on a loaded machine, so the budget is set by a
  // baseline measured here, under the same load: a base a tenth the size (1,000 files). Linear
  // work takes 8 to 10 times the baseline; quadratic work about 100 times, far past 15. Each
  // budget also has a floor (5 s of CPU, 15 s of wall time, the old fixed budgets): a fast machine
  // passes on those alone, as before.
  timed("small");
  const small = timed("small");
  const { cpu, wall, out } = timed("big");
  t.diagnostic(`${cpu} µs of CPU, ${Math.round(wall)} ms; a tenth the size: ${small.cpu} µs, ${Math.round(small.wall)} ms`);
  assert.ok(small.out.allow.has("holdout"));
  assert.ok(cpu <= Math.max(5_000_000, 15 * small.cpu), `${cpu} µs of CPU, against ${small.cpu} µs for a tenth`);
  assert.ok(wall <= Math.max(15_000, 15 * small.wall), `${Math.round(wall)} ms, against ${Math.round(small.wall)} ms for a tenth`);
  assert.ok(out.allow.has("holdout"));
  assert.ok(!out.phrases.some((p) => p.join(" ") === "holdout"));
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
  const list = ["diff-tree", "-r", "--root", "-M", "--diff-merges=first-parent", "--ignore-submodules=none"];
  list.push("--no-commit-id", "--name-only");
  const names = g.git(...list, sha);
  assert.equal(names.split("\n")[2], "test/quenby-oat-milk.txt");
});

test("scanText names the line, and a merge's own changes are scanned", (t) => {
  const g = setup(t);
  const c = g.config();
  const set = loadPatterns(g.workspace, c);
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

test("CLI: a git that can't start exits 70", (t) => {
  const g = setup(t);
  g.commit({ "a.md": "plain\n" });
  const cli = join(root, "src/guard/cli.ts");
  const env = { ...g.env, PATH: "/nonexistent" };
  const r = spawnSync(process.execPath, [cli, "main..work", "--workspace", g.workspace], { env, encoding: "utf8" });
  assert.equal(r.status, 70, r.stderr);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^factory-guard: git-failed: /);
});

test("CLI: a git failure exits 70, never 0 or 1", (t) => {
  const g = setup(t);
  g.commit({ "a.md": "a lone synthetic line\n" });
  const oid = g.git("rev-parse", "work:a.md");
  unlinkSync(join(g.repo, ".git/objects", oid.slice(0, 2), oid.slice(2)));
  const r = runBin("factory-guard", ["main..work"], { env: g.env, cwd: g.workspace });
  assert.equal(r.status, 70);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^factory-guard: scan-failed: git cat-file [^\n]*\n$/);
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

  g.git("tag", "-a", "-m", "a tag", "v1", "main");
  assert.equal(runBin("factory-guard", ["v1..work"], o).status, 1);
  const bad = ["nope..work", "--all", "main..work..x", "README.md", "work^{tree}", "work:notes.md", "work..work"];
  for (const range of bad) {
    const r = runBin("factory-guard", [range], o);
    assert.equal(r.status, 64, `${range}: ${r.stderr}`);
  }
  assert.equal(runBin("factory-guard", [], o).status, 64);
  rmSync(join(g.workspace, "factory.md"));
  assert.equal(runBin("factory-guard", ["main..work"], o).status, 64);
});

test("CLI: a workspace factory-init didn't make is workspace-unregistered, even one recording its own planted repo (ruling S13)", (t) => {
  const g = setup(t);
  // A whole workspace a worker could build in its clone, with a .git/config that records a repo
  // planted beside it, so the record check alone passes.
  const fake = join(g.home, ".factory-worktrees/demo/r0001");
  mkdirSync(fake, { recursive: true });
  const plant = join(fake, "plant");
  const marker = join(g.home, "fsmonitor-ran");
  plantRepo(plant, g.repo, marker, g.env)();
  writeFileSync(join(fake, "factory.md"), `# Demo\n\n\`\`\`factory\nproject: demo\nrepo: ${plant}\n\`\`\`\n`);
  writeCurrentVersion(fake);
  recordWorkspaceRepo(fake, plant, g.env);
  const o = { env: g.env, cwd: g.workspace };
  for (const args of [[":a"], ["main..work"], ["--base-words", "main"]]) {
    const r = runBin("factory-guard", [...args, "--workspace", fake], o);
    assert.equal(r.status, 65, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-guard: workspace-unregistered: /, args.join(" "));
  }
  assert.equal(existsSync(marker), false, "git ran in the planted repo");
  // The control: listed as a workspace factory-init made, `:a` reads the planted repo's index.
  registerWorkspace(fake, g.home);
  runBin("factory-guard", [":a", "--workspace", fake], o);
  assert.equal(existsSync(marker), true, "the reproduction no longer reaches the planted repo");
});

test("CLI: a repo that isn't the one the workspace recorded is repo-mismatch, and no git runs in it (ruling S11)", (t) => {
  const g = setup(t);
  // A bare repo's files the coordinator could plant in its workspace, then name in factory.md.
  const plant = join(g.workspace, "notes");
  const marker = join(g.home, "fsmonitor-ran");
  plantRepo(plant, g.repo, marker, g.env)();
  const factoryMd = join(g.workspace, "factory.md");
  const own = readFileSync(factoryMd, "utf8");
  writeFileSync(factoryMd, own.replace(`repo: ${g.repo}\n`, `repo: ${plant}\n`));
  const o = { env: g.env, cwd: g.workspace };
  // `:a` reads the index, which runs the planted fsmonitor (the reproduced route), when git runs.
  for (const args of [["main..work"], [":a"], ["--base-words", "main"]]) {
    const r = runBin("factory-guard", args, o);
    assert.equal(r.status, 65, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-guard: repo-mismatch: /, args.join(" "));
  }
  assert.equal(existsSync(marker), false, "git ran in the planted repo");
  // --words reads a file and runs no git, so it still works.
  assert.equal(runBin("factory-guard", ["--words", factoryMd], o).status, 0);

  // A workspace that records no repo (one an older plugin made) is refused, naming the upgrade.
  writeFileSync(factoryMd, own);
  runOk("git", ["-C", g.workspace, "config", "--unset", "factory.repo"], { env: g.env });
  for (const args of [["main..work"], ["--base-words", "main"]]) {
    const r = runBin("factory-guard", args, o);
    assert.equal(r.status, 65, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-guard: repo-unrecorded: .*factory-upgrade.*git config/, args.join(" "));
  }
});

test("a workspace upgraded by a newer plugin: a range scan refuses workspace-newer, and --base-words and --words still work", (t) => {
  const g = setup(t);
  g.commit({ "a.txt": "plain\n" });
  appendFileSync(join(g.workspace, "factory-version"), "migration: 9999-future\n");
  const o = { env: g.env, cwd: g.workspace };
  for (const range of ["main..x", "main..work"]) {
    const r = runBin("factory-guard", [range], o);
    assert.equal(r.status, 65, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^factory-guard: workspace-newer: this workspace was upgraded by \d+\.\d+\.\d+, newer/);
  }
  const base = runBin("factory-guard", ["--base-words", "main"], o);
  assert.equal(base.status, 0, base.stderr);
  assert.match(base.stdout, /^base-ids \d+\n$/m);
  writeFileSync(join(g.home, "draft.md"), "plain words\n");
  const words = runBin("factory-guard", ["--words", join(g.home, "draft.md")], o);
  assert.equal(words.status, 0, words.stderr);
});

test("a guard value or scenario id the base holds is scenario-in-base, on every guard run", (t) => {
  const g = setup(t, { base: (b) => b.commit({ "notes.txt": "Pellam tin whistle\n" }) });
  g.commit({ "a.txt": "plain\n" });
  assert.deepEqual(g.scan(), [{ kind: "scenario-in-base", where: "scenarios/M1.md SC-M1-02" }]);
  const r = runBin("factory-guard", ["main..work"], { env: g.env, cwd: g.workspace });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, "scenario-in-base  scenarios/M1.md SC-M1-02\n");
  for (const secret of ["Pellam", "pellam", "whistle"]) {
    assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), secret);
  }
  const id = setup(t, { base: (b) => b.commit({ "CHANGELOG.md": "See SC-M1-01.\n" }) });
  id.commit({ "a.txt": "plain\n" });
  assert.deepEqual(id.scan(), [{ kind: "scenario-in-base", where: "scenarios/M1.md SC-M1-01" }]);
});

test("--base-words lists the phrases the base holds, and counts its id-shaped strings", (t) => {
  const lines = ["guard.extra-phrases: nightly bake", "guard.allow: triage"];
  const files = {
    "src/queue.ts": "// triaged\n",
    "src/check.ts": "export class Verifier {}\n",
    "ci.yml": "name: Nightly-Bake\n",
    "CHANGELOG.md": "Fixed SEC-2024-01.\nSee SEC-2024-01 again.\n",
    "docs/ids.md": "SC-X-01\n",
  };
  const g = setup(t, { lines, base: (b) => b.commit(files) });
  const o = { env: g.env, cwd: g.workspace };
  const r = runBin("factory-guard", ["--base-words", "main"], o);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "base-word triage\nbase-word verifier\nbase-word nightly bake\nbase-ids 2\n");
  const bare = setup(t, { lines });
  const none = runBin("factory-guard", ["--base-words", "main", "--workspace", bare.workspace], {
    env: bare.env,
    cwd: bare.home,
  });
  assert.equal(none.status, 0, none.stderr);
  assert.equal(none.stdout, "base-ids 0\n");
});

test("--base-words refuses what isn't a commit, exit 64, and a git failure exits 70", (t) => {
  const g = setup(t);
  g.git("tag", "-a", "-m", "a tag", "v1", "main");
  const o = { env: g.env, cwd: g.workspace };
  assert.equal(runBin("factory-guard", ["--base-words", "v1"], o).status, 0);
  for (const rev of ["nope", "main^{tree}", "main:README.md", "main..work", "--all", "0".repeat(40)]) {
    const r = runBin("factory-guard", [`--base-words=${rev}`], o);
    assert.equal(r.status, 64, `${rev}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-guard: bad-commit: /, rev);
  }
  const cli = join(root, "src/guard/cli.ts");
  const env = { ...g.env, PATH: "/nonexistent" };
  const r = spawnSync(process.execPath, [cli, "--base-words", "main"], { env, cwd: g.workspace, encoding: "utf8" });
  assert.equal(r.status, 70, r.stderr);
  assert.equal(r.stdout, "");
});

test("--words lists the hidden and brief-only phrases a file holds, less guard.allow", (t) => {
  const g = setup(t, { lines: ["guard.extra-phrases: nightly bake", "guard.allow: triage"] });
  const draft = join(g.home, "draft.md");
  writeFileSync(draft, "We triage the queue.\nThe Verifier checks it.\nCI runs Nightly-Bake.\n");
  const o = { env: g.env, cwd: g.workspace };
  const r = runBin("factory-guard", ["--words", draft], o);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "word verifier\nword nightly bake\n");
  const plain = join(g.home, "plain.md");
  writeFileSync(plain, "Add the list command.\n");
  const none = runBin("factory-guard", ["--words", plain], o);
  assert.equal(none.status, 0, none.stderr);
  assert.equal(none.stdout, "");
  // A file that can't be read is refused, exit 65, and nothing is listed.
  for (const bad of [join(g.home, "missing.md"), g.home]) {
    const r2 = runBin("factory-guard", ["--words", bad], o);
    assert.equal(r2.status, 65, r2.stderr);
    assert.match(r2.stderr, /^factory-guard: bad-file: /);
    assert.equal(r2.stdout, "");
  }
});

test("parseGuardArgs takes --words <file>, alone", () => {
  assert.deepEqual(parseGuardArgs(["--words", "f"]), { words: "f", workspace: resolve(".") });
  assert.deepEqual(parseGuardArgs(["--words", "f", "--workspace", "/w"]), { words: "f", workspace: "/w" });
  for (const argv of [["main..x", "--words", "f"], ["--words", "f", "--base-words", "HEAD"], ["--words", ""], ["--words"]]) {
    assert.throws(() => parseGuardArgs(argv), { code: "usage", exitCode: 64 });
  }
});

test("parseGuardArgs takes a range or --base-words, never both", () => {
  assert.deepEqual(parseGuardArgs(["--base-words", "HEAD"]), { baseWords: "HEAD", workspace: resolve(".") });
  const given = parseGuardArgs(["--base-words", "HEAD", "--workspace", "/w"]);
  assert.deepEqual(given, { baseWords: "HEAD", workspace: "/w" });
  for (const argv of [["main..x", "--base-words", "HEAD"], ["--base-words", ""], ["--base-words"]]) {
    assert.throws(() => parseGuardArgs(argv), { code: "usage", exitCode: 64 });
  }
});

/** A sentence of a design a reviewer was handed, which its report quotes (Task 19). */
const QUOTED = "the export command writes each note as one line of plain text, oldest first";
/** A sentence of the reviewer's own. */
const OWN = "a reader with thousands of notes waits on one unbuffered write for every line";
/** A design report holding both, in its prose. */
const QUOTING_REPORT = `# Design review\n\nThe design says that ${QUOTED}.\n\nThe problem: ${OWN}.\n`;

/** Files `report` as `reviews/design/<name>`, and each of `copy`'s files as `runs/<id>/input/<path>`. */
function fileReport(g: G, name: string, report: string, copy?: { id: string; files: Record<string, string> }): void {
  mkdirSync(join(g.workspace, "reviews/design"), { recursive: true });
  writeFileSync(join(g.workspace, "reviews/design", name), report);
  for (const [path, text] of Object.entries(copy?.files ?? {})) {
    const to = join(g.workspace, "runs", copy?.id ?? "", "input", path);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
  }
}

test("REPORT_RUN is a run id, as RUN_ID_FORM has it, at the start of a file name", () => {
  assert.equal(REPORT_RUN.source, /^(r\d{4,})-/.source);
  assert.equal(REPORT_RUN.exec("r0003-design-reviewer.md")?.[1], "r0003");
  assert.equal(REPORT_RUN.exec("r12345-x.md")?.[1], "r12345");
  for (const name of ["r003-design-reviewer.md", "notes.md", "xr0003-a.md", "r0003.md"]) {
    assert.equal(REPORT_RUN.exec(name), null, name);
  }
});

test("a report's quote of its own run's input passes; its own words still hit", (t) => {
  const g = setup(t);
  const copy = { id: "r0003", files: { "design-v1.md": `# Design\n\n${QUOTED}.\n` } };
  fileReport(g, "r0003-design-reviewer.md", QUOTING_REPORT, copy);
  g.commit({ "docs/design/notes.md": `# Notes\n\n${QUOTED}.\n` });
  assert.deepEqual(g.scan(), []);
  const sha = g.commit({ "src/a.ts": `// ${OWN}\n` });
  assert.deepEqual(g.scan(), [{ kind: "report-text", where: `${sha7(sha)} src/a.ts:1` }]);
});

test("a report whose run kept no copy, or whose name names no run, hits on its quotes as before", (t) => {
  for (const name of ["r0004-design-reviewer.md", "notes.md"]) {
    const g = setup(t);
    // r0003's copy holds the words, but neither report is r0003's.
    fileReport(g, name, QUOTING_REPORT, { id: "r0003", files: { "design-v1.md": `${QUOTED}.\n` } });
    const sha = g.commit({ "docs/design/notes.md": `# Notes\n\n${QUOTED}.\n` });
    assert.deepEqual(g.scan(), [{ kind: "report-text", where: `${sha7(sha)} docs/design/notes.md:3` }], name);
  }
});

test("a report quoting an earlier report it was given still hits on that report's own words", (t) => {
  const g = setup(t);
  fileReport(g, "r0003-design-reviewer.md", QUOTING_REPORT, { id: "r0003", files: { "design-v1.md": `${QUOTED}.\n` } });
  fileReport(g, "r0005-design-reviewer.md", `# Re-review\n\nStill open: ${OWN}.\n`, {
    id: "r0005",
    files: { "r0003-design-reviewer.md": QUOTING_REPORT },
  });
  const sha = g.commit({ "src/a.ts": `// ${OWN}\n` });
  assert.deepEqual(g.scan(), [{ kind: "report-text", where: `${sha7(sha)} src/a.ts:1` }]);
  // r0005's own copy lets its quote through: without r0003's report, nothing holds the words.
  rmSync(join(g.workspace, "reviews/design/r0003-design-reviewer.md"));
  assert.deepEqual(g.scan(), []);
});

test("a run's copy is read at any depth, and a link in it isn't followed", (t) => {
  const g = setup(t);
  const elsewhere = join(g.home, "elsewhere.md");
  writeFileSync(elsewhere, `${QUOTED}.\n`);
  fileReport(g, "r0003-design-reviewer.md", QUOTING_REPORT);
  mkdirSync(join(g.workspace, "runs/r0003/input"), { recursive: true });
  symlinkSync(elsewhere, join(g.workspace, "runs/r0003/input/linked.md"));
  const sha = g.commit({ "docs/design/notes.md": `# Notes\n\n${QUOTED}.\n` });
  const hit = [{ kind: "report-text", where: `${sha7(sha)} docs/design/notes.md:3` }];
  assert.deepEqual(g.scan(), hit);
  // Nor is an input/ that is itself a link.
  const folder = join(g.home, "elsewhere");
  mkdirSync(folder);
  writeFileSync(join(folder, "q.md"), `${QUOTED}.\n`);
  rmSync(join(g.workspace, "runs/r0003/input"), { recursive: true });
  symlinkSync(folder, join(g.workspace, "runs/r0003/input"));
  assert.deepEqual(g.scan(), hit);
  rmSync(join(g.workspace, "runs/r0003/input"));
  const deep = { id: "r0003", files: { "pack/deep/q.md": `${QUOTED}.\n` } };
  fileReport(g, "r0003-design-reviewer.md", QUOTING_REPORT, deep);
  assert.deepEqual(g.scan(), []);
});

/**
 * `setup`'s repo with its `work` branch renamed `work/x`, a design commit on it holding `QUOTED`,
 * and `runs/<id>/run.json` naming that commit as its run's base (R68). Returns the design commit.
 */
function designAtBase(g: G, id = "r0002"): string {
  g.git("branch", "-q", "-m", "work", "work/x");
  const design = g.commit({ "docs/design/x.md": `# Design\n\n${QUOTED}.\n` }, "docs: a design");
  mkdirSync(join(g.workspace, "runs", id), { recursive: true });
  const rec = { id, role: "design-reviewer", base: design, state: "done", pid: 1 };
  writeFileSync(join(g.workspace, "runs", id, "run.json"), `${JSON.stringify(rec, null, 2)}\n`);
  return design;
}

test("a report that restates a design sentence at its run's base passes main..work/x", (t) => {
  const g = setup(t);
  designAtBase(g);
  fileReport(g, "r0002-design-reviewer.md", QUOTING_REPORT);
  assert.deepEqual(g.scan("main..work/x"), []);
  // The reviewer's own words still hit.
  const sha = g.commit({ "src/a.ts": `// ${OWN}\n` });
  assert.deepEqual(g.scan("main..work/x"), [{ kind: "report-text", where: `${sha7(sha)} src/a.ts:1` }]);
});

test("the same sentence in a scenario still hits", (t) => {
  const scenarios = [
    "# M1 scenarios",
    "",
    "## SC-M1-01: Export",
    "Who: someone moving their list to another program",
    "Does: runs the export",
    `Sees: that ${QUOTED}`,
    "Guard: Quenby oat milk",
    "",
  ].join("\n");
  const g = setup(t, { scenarios });
  const design = designAtBase(g);
  fileReport(g, "r0002-design-reviewer.md", QUOTING_REPORT);
  assert.deepEqual(g.scan("main..work/x"), [{ kind: "scenario-text", where: `${sha7(design)} docs/design/x.md:3` }]);
});

test("a report filed by hand, or whose run has no record, hits as before", (t) => {
  for (const name of ["notes.md", "r0003-design-reviewer.md"]) {
    const g = setup(t);
    const design = designAtBase(g);
    fileReport(g, name, QUOTING_REPORT);
    const hit = [{ kind: "report-text", where: `${sha7(design)} docs/design/x.md:3` }];
    assert.deepEqual(g.scan("main..work/x"), hit, name);
  }
  // A record whose base isn't an object id, or names nothing git can read, keeps them too.
  for (const base of ["work/x", "0".repeat(40)]) {
    const g = setup(t);
    const design = designAtBase(g);
    const rec = { id: "r0002", role: "design-reviewer", base, state: "done", pid: 1 };
    writeFileSync(join(g.workspace, "runs/r0002/run.json"), JSON.stringify(rec));
    fileReport(g, "r0002-design-reviewer.md", QUOTING_REPORT);
    const hit = [{ kind: "report-text", where: `${sha7(design)} docs/design/x.md:3` }];
    assert.deepEqual(g.scan("main..work/x"), hit, base);
    assert.equal(existsSync(join(g.workspace, CACHE_DIR)), false, base);
  }
});

test("the base is read once per report: the next guard run reads the cache", (t) => {
  const g = setup(t);
  const design = designAtBase(g);
  fileReport(g, "r0002-design-reviewer.md", QUOTING_REPORT);
  // The folder is versioned, so a release that reads entries differently never reads old ones.
  assert.equal(CACHE_DIR, ".cache/guard/v1");
  const cacheDir = join(g.workspace, CACHE_DIR);
  assert.deepEqual(g.scan("main..work/x"), []);
  const files = readdirSync(cacheDir);
  assert.equal(files.length, 1);
  assert.match(files[0] ?? "", new RegExp(`^[0-9a-f]{64}-${design}\\.json$`));
  const hit = [{ kind: "report-text", where: `${sha7(design)} docs/design/x.md:3` }];
  writeFileSync(join(cacheDir, files[0] ?? ""), "[]\n");
  assert.deepEqual(g.scan("main..work/x"), hit);

  // A dry run (writeCache: false) makes no cache, but still reads one that is there.
  rmSync(join(g.workspace, ".cache"), { recursive: true });
  const dry = (): Hit[] =>
    scanRange(g.repo, "main..work/x", loadPatterns(g.workspace, g.config(), g.env, { writeCache: false }), g.env);
  assert.deepEqual(dry(), []);
  assert.equal(existsSync(join(g.workspace, ".cache")), false);
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(join(cacheDir, files[0] ?? ""), "[]\n");
  assert.deepEqual(dry(), hit);
  assert.deepEqual(readdirSync(cacheDir), files);
});

// ---------------------------------------------------------------------------------------------
// The memory's hidden bodies (spec 5.3.5 point 2; S50): read as a review's prose is.

/** An add block as the tool writes it, a lesson of `clearance`, for every role. */
function lessonBlock(id: string, clearance: "open" | "hidden", body: string): string {
  const fields = { kind: "lesson", roles: "all", tags: "none", source: "coordinator (inferred from r0001)", from: "r0001", clearance, measure: "m", baseline: "b", replaces: "none" };
  return eventBlock(id, "add", "2026-12-01", fields, body);
}

const HIDDEN_ACTIVE = "When the exporter writes a notes archive it must refuse any path that climbs out through parent segments, as SEC-notesexport-1 showed.";
const HIDDEN_RETIRED = "Every quokka lantern in the brass meridian ledger is weighed twice before the importer trusts its counted rows, per VER-M2-4.";
const OPEN_BODY = "A design that adds sign in states how long a session lives and where its token is kept between visits, unlike ARCH-open-9.";

/** Writes the workspace's store: a hidden lesson, a hidden one retired, and an open one. */
function writeMemory(g: G): void {
  mkdirSync(join(g.workspace, "memory"), { recursive: true });
  const retire = "\n## mem-2 · retire · 2026-12-02\n- why: superseded\n";
  const text = `# Memory\n${lessonBlock("mem-1", "hidden", HIDDEN_ACTIVE)}${lessonBlock("mem-2", "hidden", HIDDEN_RETIRED)}${retire}${lessonBlock("mem-3", "open", OPEN_BODY)}`;
  writeFileSync(join(g.workspace, "memory/memory.md"), text);
}

test("FINDING_ID matches a finding id whose middle part is a work's slug", () => {
  assert.equal(FINDING_ID.exec("See SEC-notesexport-1 now.")?.[0], "SEC-notesexport-1");
});

test("loadPatterns holds every hidden entry's ten-word runs and finding ids, active and retired, and none of an open entry's", (t) => {
  const g = setup(t);
  const before = loadPatterns(g.workspace, g.config(), g.env);
  writeMemory(g);
  const set = loadPatterns(g.workspace, g.config(), g.env);
  const ids = set.findingIds.map((s) => s.join(" "));
  for (const body of [HIDDEN_ACTIVE, HIDDEN_RETIRED]) {
    const runs = [...shingles(tokens(body))];
    assert.ok(runs.length > 0);
    for (const x of runs) assert.ok(set.reportShingles.has(x), x);
  }
  assert.ok(ids.includes(tokens("SEC-notesexport-1").join(" ")));
  assert.ok(ids.includes(tokens("VER-M2-4").join(" ")));
  for (const x of shingles(tokens(OPEN_BODY))) assert.ok(!set.reportShingles.has(x), x);
  assert.ok(!ids.includes(tokens("ARCH-open-9").join(" ")));
  // Only the store's hidden bodies were added: nothing else changed.
  assert.deepEqual(set.roleShingles, before.roleShingles);
  assert.deepEqual(set.scenarioShingles, before.scenarioShingles);
});

test("a store loadPatterns can't read is refused, as a review it can't read", (t) => {
  const g = setup(t);
  mkdirSync(join(g.workspace, "memory"));
  writeFileSync(join(g.workspace, "memory/memory.md"), "# Notes\n");
  assert.throws(() => loadPatterns(g.workspace, g.config(), g.env), (e: unknown) => e instanceof FactoryError && e.code === "bad-memory" && e.exitCode === 65);
  unlinkSync(join(g.workspace, "memory/memory.md"));
  writeFileSync(join(g.home, "elsewhere.md"), "# Memory\n");
  symlinkSync(join(g.home, "elsewhere.md"), join(g.workspace, "memory/memory.md"));
  assert.throws(() => loadPatterns(g.workspace, g.config(), g.env), (e: unknown) => e instanceof FactoryError && e.code === "memory-unreadable" && e.exitCode === 65);
});

test("an open role's brief with eleven words of a hidden entry's body in a row is brief-leak; with them in guard.allow it isn't", (t) => {
  const eleven = "it must refuse any path that climbs out through parent segments";
  assert.equal(tokens(eleven).length, 11);
  assert.ok(HIDDEN_ACTIVE.includes(eleven));
  const brief = `# Task 2\n\nThe exporter: ${eleven}.\n`;
  const check = (g: G): void => {
    const l = layout({ HOME: g.home });
    const role = resolveRole("builder", g.workspace, l.pluginRoot);
    assert.equal(role.clearance, "open");
    const commonPath = join(l.pluginRoot, "roles/_common.md");
    const common = readFileSync(commonPath, "utf8");
    const prompt = { text: composePrompt(common, role), sources: promptSources(commonPath, common, role) };
    const set = loadPatterns(g.workspace, g.config(), g.env);
    preflight({ role, prompt, briefText: brief, inputs: [], workspace: g.workspace, repo: g.repo, pluginRoot: l.pluginRoot, set, l });
  };
  const g = setup(t);
  check(g);
  writeMemory(g);
  assert.throws(
    () => check(g),
    (e: unknown) => e instanceof FactoryError && e.code === "brief-leak" && e.message.includes("report-text at line 3") && !e.message.includes("climbs"),
  );
  const allowed = setup(t, { lines: [`guard.allow: ${eleven}`] });
  writeMemory(allowed);
  check(allowed);
});
