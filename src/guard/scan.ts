import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { run, runOk } from "../lib/proc.ts";
import { ownerGitEnv } from "../run/clone.ts";
import { withoutShingles } from "./patterns.ts";
import type { PatternSet } from "./patterns.ts";
import { FINDING_ID, SCENARIO_ID, tokens } from "./text.ts";

/*
 * The scan (design §10, R17). Everything it reads from the product repo is a worker's and
 * untrusted: none of it reaches git's arguments (only shas, fixed flags and the coordinator's
 * range, after `--end-of-options`), and a hit names a kind and a place, never the text it matched.
 */

export type HitKind =
  | "workspace-path"
  | "phrase"
  | "scenario-id"
  | "guard-value"
  | "finding-id"
  | "scenario-text"
  | "report-text"
  | "factory-folder";

/**
 * One finding. `where` is `<sha7> <path>:<line>` for a file's added line, `<sha7> message` for the
 * commit's message (or its author lines), `<sha7> <path>` for the file's name itself, or `<label>:<line>`
 * from `scanText`. A path that itself hits, or holds a control or format character, is shown as
 * `file#<n>`: the n-th line of
 * `git diff-tree -r --root -M --diff-merges=first-parent --no-commit-id --name-only <sha>`.
 */
export interface Hit {
  kind: HitKind;
  where: string;
}

const KIND_ORDER: readonly HitKind[] = [
  "factory-folder",
  "workspace-path",
  "phrase",
  "scenario-id",
  "guard-value",
  "finding-id",
  "scenario-text",
  "report-text",
];

/** The staged inputs and outputs of a run (design §5.3): never part of the product. */
const RUN_FOLDERS = new Set([".factory-input", ".factory-output"]);
const SHINGLE = 10;

interface Line {
  text: string;
  line: number;
}

interface Found {
  kind: HitKind;
  line: number;
}

type SeqIndex = Map<string, { seq: string[]; kind: HitKind }[]>;
const indexes = new WeakMap<PatternSet, SeqIndex>();

/** The set's token sequences, by first token. */
function seqIndex(set: PatternSet): SeqIndex {
  const cached = indexes.get(set);
  if (cached) return cached;
  const index: SeqIndex = new Map();
  const lists: [string[][], HitKind][] = [
    [set.phrases, "phrase"],
    [set.scenarioIds, "scenario-id"],
    [set.guardValues, "guard-value"],
    [set.findingIds, "finding-id"],
  ];
  for (const [seqs, kind] of lists) {
    for (const seq of seqs) {
      const first = seq[0];
      if (first === undefined) continue;
      const entries = index.get(first) ?? [];
      entries.push({ seq, kind });
      index.set(first, entries);
    }
  }
  indexes.set(set, index);
  return index;
}

const ID_PATTERNS: readonly [RegExp, HitKind][] = [
  [new RegExp(SCENARIO_ID.source, "g"), "scenario-id"],
  [new RegExp(FINDING_ID.source, "g"), "finding-id"],
];

/**
 * What one block of consecutive lines holds. Tokens run on across the block's lines, so a phrase
 * or a 10-word run wrapped over two lines matches, at the line where it starts. A run of
 * overlapping matching shingles counts once.
 */
function scanBlock(lines: Line[], set: PatternSet): Found[] {
  const found: Found[] = [];
  for (const { text, line } of lines) {
    const lower = text.toLowerCase();
    if (set.paths.some((p) => lower.includes(p))) found.push({ kind: "workspace-path", line });
    const norm = text.normalize("NFKC");
    for (const [re, kind] of ID_PATTERNS) {
      for (const m of norm.matchAll(re)) {
        if (!set.allow.has(tokens(m[0]).join(" "))) found.push({ kind, line });
      }
    }
  }
  const toks = lines.flatMap(({ text, line }) => tokens(text).map((t) => ({ t, line })));
  const index = seqIndex(set);
  for (const [i, { t, line }] of toks.entries()) {
    for (const { seq, kind } of index.get(t) ?? []) {
      if (seq.every((s, j) => toks[i + j]?.t === s)) found.push({ kind, line });
    }
  }
  const last: Partial<Record<HitKind, number>> = {};
  for (let i = 0; i + SHINGLE <= toks.length; i++) {
    const key = toks
      .slice(i, i + SHINGLE)
      .map((x) => x.t)
      .join(" ");
    const line = toks[i]?.line ?? 0;
    for (const [shingleSet, kind] of [
      [set.scenarioShingles, "scenario-text"],
      [set.reportShingles, "report-text"],
    ] as const) {
      if (!shingleSet.has(key)) continue;
      if (last[kind] !== i - 1) found.push({ kind, line });
      last[kind] = i;
    }
  }
  return found;
}

/** Hits in order (by line, then kind), each kind and place once. */
class Hits {
  readonly list: Hit[] = [];
  private seen = new Set<string>();

  add(kind: HitKind, where: string): void {
    const key = `${kind}\0${where}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.list.push({ kind, where });
  }

  addFound(found: Found[], where: (line: number) => string): void {
    const rank = (f: Found): number => KIND_ORDER.indexOf(f.kind);
    const sorted = [...found].sort((a, b) => a.line - b.line || rank(a) - rank(b));
    for (const f of sorted) this.add(f.kind, where(f.line));
  }
}

function linesOf(text: string): Line[] {
  return text.split(/\r?\n/).map((t, i) => ({ text: t, line: i + 1 }));
}

/** The hits in `text` (a brief, say), as one block, each at `<where>:<line>`. */
export function scanText(text: string, where: string, set: PatternSet): Hit[] {
  const hits = new Hits();
  hits.addFound(scanBlock(linesOf(text), set), (line) => `${where}:${line}`);
  return hits.list;
}

type Git = (args: string[], o?: { input?: string }) => string;

/**
 * git in `repo` with the owner's environment less any GIT_* or XDG_* variable, never taking a lock,
 * reading pathspecs literally, and quoting odd paths in patches.
 */
function gitIn(repo: string, env: NodeJS.ProcessEnv): Git {
  const e = ownerGitEnv(env);
  const pre = ["--no-optional-locks", "--literal-pathspecs", "-c", "core.quotePath=true", "-C", repo];
  return (args, o = {}) => runOk("git", [...pre, ...args], { env: e, ...o }).stdout;
}

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

function badRange(range: string): FactoryError {
  return new FactoryError("bad-range", `not a range of commits in the repo: ${range}`, 64);
}

/**
 * The commits of `range` (oldest first), and its bases: the commits it excludes (`A` of `A..B`, the
 * merge base of `A...B`), none for a single revision. Throws `bad-range` (exit 64) when git can't
 * read it as revisions of the repo, or names none to include.
 */
export function resolveRange(
  repo: string,
  range: string,
  env: NodeJS.ProcessEnv = process.env,
): { commits: string[]; bases: string[] } {
  const e = ownerGitEnv(env);
  const pre = ["--no-optional-locks", "-C", repo];
  const parsed = run("git", [...pre, "rev-parse", "--revs-only", "--end-of-options", range], { env: e });
  if (parsed.status !== 0) throw badRange(range);
  const revs = parsed.stdout.split("\n").filter((l) => l !== "");
  if (revs.some((r) => !OID.test(r.replace(/^\^/, "")))) throw badRange(range);
  const include = revs.filter((r) => !r.startsWith("^"));
  const bases = revs.filter((r) => r.startsWith("^")).map((r) => r.slice(1));
  if (include.length === 0) throw badRange(range);
  const listed = run("git", [...pre, "rev-list", "--reverse", "--end-of-options", ...revs], { env: e });
  if (listed.status !== 0) throw badRange(range);
  return { commits: listed.stdout.split("\n").filter((l) => l !== ""), bases };
}

/**
 * The text of every file under the promotion folders (`promote.design-dir`, `promote.plan-dir`) at
 * each of `bases`, joined: what the guard and the runner's brief check take as already in the repo.
 * Links, submodules and files with a NUL byte are left out.
 */
export function baseDocsText(
  repo: string,
  bases: string[],
  c: Effective,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const git = gitIn(repo, env);
  const dirs = [
    c.values.get("promote.design-dir")?.value ?? "docs/design",
    c.values.get("promote.plan-dir")?.value ?? "docs/plans",
  ];
  const texts: string[] = [];
  for (const base of bases) {
    const listing = git(["ls-tree", "-r", "-z", "--full-tree", "--end-of-options", base, "--", ...dirs]);
    for (const entry of listing.split("\0")) {
      const tab = entry.indexOf("\t");
      const [mode, type, oid] = entry.slice(0, tab).split(" ");
      if (tab < 0 || type !== "blob" || mode === "120000" || oid === undefined || !OID.test(oid)) continue;
      const text = git(["cat-file", "blob", oid]);
      if (!text.includes("\0")) texts.push(text);
    }
  }
  return texts.join("\n\n");
}

const SIMPLE_ESCAPES: Readonly<Record<string, number>> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  "\\": 92,
};

/** A path as git writes it in a patch header: C-quoted (`"b/…\303\251"`) or plain. */
function unquote(s: string): string {
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
  const bytes: number[] = [];
  for (let i = 1; i < s.length - 1; i++) {
    const ch = s[i] ?? "";
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const next = s[i + 1] ?? "";
    const simple = SIMPLE_ESCAPES[next];
    if (simple !== undefined) {
      bytes.push(simple);
      i += 1;
    } else if (/^[0-7]{3}$/.test(s.slice(i + 1, i + 4))) {
      bytes.push(parseInt(s.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(92);
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

interface FileDiff {
  path: string;
  binary: boolean;
  /** Runs of consecutive added lines. */
  blocks: Line[][];
}

/** The added lines of a `-U0` patch, by file (its new path), in runs of consecutive lines. */
function parsePatch(patch: string): FileDiff[] {
  const files: FileDiff[] = [];
  let file: FileDiff | undefined;
  let header = false;
  let block: Line[] | undefined;
  let next = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = { path: "", binary: false, blocks: [] };
      files.push(file);
      header = true;
      block = undefined;
      continue;
    }
    if (!file) continue;
    if (line.startsWith("@@")) {
      header = false;
      block = undefined;
      next = Number(/^@@+ -\S+ \+(\d+)/.exec(line)?.[1] ?? "0");
      continue;
    }
    if (header) {
      if (line.startsWith("+++ ")) {
        const name = unquote(line.slice(4).replace(/\t$/, ""));
        file.path = name.startsWith("b/") ? name.slice(2) : "";
      } else if (line.startsWith("Binary files ")) {
        file.binary = true;
      }
      continue;
    }
    if (line.startsWith("+")) {
      if (!block) {
        block = [];
        file.blocks.push(block);
      }
      block.push({ text: line.slice(1), line: next });
      next += 1;
    } else if (line.startsWith(" ")) {
      block = undefined;
      next += 1;
    }
  }
  return files;
}

const DIFF_OPTS = ["-r", "--root", "-M", "--diff-merges=first-parent", "--no-commit-id"];
const PATCH_OPTS = [
  "-p",
  "-U0",
  "--inter-hunk-context=0",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

/** The paths a commit touches, in diff order (a rename's new path), each marked when it is deleted. */
function changedPaths(git: Git, sha: string): { path: string; deleted: boolean }[] {
  const fields = git(["diff-tree", ...DIFF_OPTS, "--name-status", "-z", "--end-of-options", sha]).split("\0");
  const out: { path: string; deleted: boolean }[] = [];
  for (let i = 0; i < fields.length; ) {
    const status = fields[i] ?? "";
    if (status === "") {
      i += 1;
      continue;
    }
    const two = status.startsWith("R") || status.startsWith("C");
    out.push({ path: fields[i + (two ? 2 : 1)] ?? "", deleted: status.startsWith("D") });
    i += two ? 3 : 2;
  }
  return out;
}

/** A commit object's author and committer lines, then its message (not its tree, parents or signature). */
function messageLines(object: string): Line[] {
  const split = object.indexOf("\n\n");
  const headers = (split < 0 ? object : object.slice(0, split)).split("\n");
  const people = headers.filter((h) => h.startsWith("author ") || h.startsWith("committer "));
  const message = split < 0 ? "" : object.slice(split + 2);
  return linesOf([...people, message].join("\n"));
}

const ODD_CHAR = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * The hits in `range` of `repo` (design §10): each commit's message, the names of the files it
 * adds or changes, and their added lines (a merge's against its first parent), in runs of
 * consecutive lines so a wrapped phrase still hits, at the line where a match starts. Binary files
 * are skipped by git's own test, with the repo's `.gitattributes` ignored (they come from workers
 * too). Shingles in the promotion folders at the range's bases are dropped first. Throws
 * `bad-range` (exit 64).
 */
export function scanRange(
  repo: string,
  range: string,
  set: PatternSet,
  c: Effective,
  env: NodeJS.ProcessEnv = process.env,
): Hit[] {
  const { commits, bases } = resolveRange(repo, range, env);
  const s = withoutShingles(set, baseDocsText(repo, bases, c, env));
  const git = gitIn(repo, env);
  const emptyTree = git(["hash-object", "-t", "tree", "--stdin"], { input: "" }).trim();
  const hits = new Hits();
  for (const sha of commits) {
    const short = sha.slice(0, 7);
    hits.addFound(scanBlock(messageLines(git(["cat-file", "commit", sha])), s), () => `${short} message`);
    const attrs = `--attr-source=${emptyTree}`;
    const patch = git([attrs, "diff-tree", ...DIFF_OPTS, ...PATCH_OPTS, "--end-of-options", sha]);
    const diffs = new Map(parsePatch(patch).map((d) => [d.path, d]));
    for (const [i, { path, deleted }] of changedPaths(git, sha).entries()) {
      if (deleted) continue;
      const nameHits = scanBlock([{ text: path, line: 0 }], s);
      const shown = nameHits.length > 0 || ODD_CHAR.test(path) ? `file#${i + 1}` : path;
      if (path.split("/").some((part) => RUN_FOLDERS.has(part.toLowerCase()))) {
        hits.add("factory-folder", `${short} ${shown}`);
      }
      hits.addFound(nameHits, () => `${short} ${shown}`);
      const diff = diffs.get(path);
      if (!diff || diff.binary) continue;
      for (const block of diff.blocks) hits.addFound(scanBlock(block, s), (line) => `${short} ${shown}:${line}`);
    }
  }
  return hits.list;
}
