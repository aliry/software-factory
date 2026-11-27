import { posix } from "node:path";
import type { Effective } from "../config/resolve.ts";
import { isUtf8, linesOf, parseCommitObject, parsePatch, parseRaw, printableStrings } from "./patch.ts";
import type { Line, RawEntry } from "./patch.ts";
import { RUN_FOLDERS, listSetting } from "./patterns.ts";
import type { PatternSet } from "./patterns.ts";
import { baseText, gitIn, resolveRange } from "./repo.ts";
import type { Git } from "./repo.ts";
import { BRIEF_PHRASES, FINDING_ID, HIDDEN_PHRASES, SCENARIO_ID, inflections, shingleFinder, tokens } from "./text.ts";

export { baseText, resolveRange } from "./repo.ts";

/*
 * The scan (design §10, R17). Everything it reads from the product repo is a worker's and
 * untrusted: repo.ts keeps it out of git's arguments, and a hit names a kind and a place, never
 * the text it matched.
 */

export type HitKind =
  | "factory-folder"
  | "workspace-path"
  | "phrase"
  | "scenario-id"
  | "guard-value"
  | "finding-id"
  | "scenario-text"
  | "report-text"
  | "role-text"
  | "unknown-header"
  | "bad-encoding"
  | "binary-too-large"
  | "scenario-in-base";

/**
 * One finding. `where` is one of:
 * - `<sha7> <path>:<line>`, a text file's added line
 * - `<sha7> <path>:binary`, a printable string of a binary file
 * - `<sha7> <path>`, the file's name, or the whole file (`binary-too-large`)
 * - `<sha7> header` or `<sha7> message`, the commit's headers (all but tree and parent) or message
 * - `<label>:<line>`, from `scanText`
 * - `scenarios/<file> <SC-id>`, a scenario whose id or guard value the range's base holds
 *   (`scenario-in-base`), which the writer revises
 *
 * A path that itself hits, holds a space or a control or format character, or is over 120
 * characters long, is shown as `file#<n>`: the n-th line of
 * `git diff-tree -r --root -M --diff-merges=first-parent --ignore-submodules=none --no-commit-id --name-only <sha>`.
 */
export interface Hit {
  kind: HitKind;
  where: string;
}

const KIND_ORDER: readonly HitKind[] = [
  "factory-folder",
  "unknown-header",
  "bad-encoding",
  "binary-too-large",
  "workspace-path",
  "phrase",
  "scenario-id",
  "guard-value",
  "finding-id",
  "scenario-text",
  "report-text",
  "role-text",
  "scenario-in-base",
];

const SHINGLE = 10;
/** git's own test for a binary file: a NUL in its first 8000 bytes. */
const BINARY_PROBE = 8000;
const LONG_PATH = 120;
const ODD_PATH = /[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

interface Found {
  kind: HitKind;
  line: number;
}

/** A token sequence to find; its last token matches any of `last` (a phrase's inflections). */
interface Seq {
  seq: string[];
  last: Set<string>;
  kind: HitKind;
}

type SeqIndex = Map<string, Seq[]>;
const indexes = new WeakMap<PatternSet, SeqIndex>();

/** The set's token sequences, by each form their first token can take. */
function seqIndex(set: PatternSet): SeqIndex {
  const cached = indexes.get(set);
  if (cached) return cached;
  const index = indexOf([
    [set.phrases, "phrase"],
    [set.scenarioIds, "scenario-id"],
    [set.guardValues, "guard-value"],
    [set.findingIds, "finding-id"],
  ]);
  indexes.set(set, index);
  return index;
}

/** `lists`' token sequences, by each form their first token can take; a phrase's last word inflected. */
function indexOf(lists: readonly [string[][], HitKind][]): SeqIndex {
  const index: SeqIndex = new Map();
  for (const [seqs, kind] of lists) {
    for (const seq of seqs) {
      const lastWord = seq.at(-1);
      const first = seq[0];
      if (lastWord === undefined || first === undefined) continue;
      const last = kind === "phrase" ? inflections(lastWord) : new Set([lastWord]);
      const entry: Seq = { seq, last, kind };
      for (const key of seq.length === 1 ? last : [first]) index.set(key, [...(index.get(key) ?? []), entry]);
    }
  }
  return index;
}

const ID_PATTERNS: readonly [RegExp, HitKind][] = [
  [new RegExp(SCENARIO_ID.source, "g"), "scenario-id"],
  [new RegExp(FINDING_ID.source, "g"), "finding-id"],
];

/**
 * Calls `found` with each match of the index's sequences in `words`: where it starts, and the
 * sequence. All but a sequence's last token must match as they are; its last may be any of `last`.
 */
function eachSeqMatch(words: readonly string[], index: SeqIndex, found: (at: number, s: Seq) => void): void {
  for (let i = 0; i < words.length; i++) {
    const candidates = index.get(words[i] ?? "");
    if (candidates === undefined) continue;
    for (const s of candidates) {
      const n = s.seq.length;
      let head = true;
      for (let j = 0; head && j < n - 1; j++) head = words[i + j] === s.seq[j];
      if (head && s.last.has(words[i + n - 1] ?? "")) found(i, s);
    }
  }
}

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
    if (set.folders.some((f) => lower.includes(f))) found.push({ kind: "factory-folder", line });
    const norm = text.normalize("NFKC");
    for (const [re, kind] of ID_PATTERNS) {
      for (const m of norm.matchAll(re)) {
        if (!set.allow.has(tokens(m[0]).join(" "))) found.push({ kind, line });
      }
    }
  }
  const toks = lines.flatMap(({ text, line }) => tokens(text).map((t) => ({ t, line })));
  eachSeqMatch(
    toks.map((x) => x.t),
    seqIndex(set),
    (at, { kind }) => found.push({ kind, line: toks[at]?.line ?? 0 }),
  );
  const shingleSets = [
    [set.scenarioShingles, "scenario-text"],
    [set.reportShingles, "report-text"],
    [set.roleShingles, "role-text"],
  ] as const;
  const lastAt: Partial<Record<HitKind, number>> = {};
  for (let i = 0; i + SHINGLE <= toks.length; i++) {
    const key = toks
      .slice(i, i + SHINGLE)
      .map((x) => x.t)
      .join(" ");
    for (const [shingles, kind] of shingleSets) {
      if (!shingles.has(key)) continue;
      if (lastAt[kind] !== i - 1) found.push({ kind, line: toks[i]?.line ?? 0 });
      lastAt[kind] = i;
    }
  }
  return found;
}

/**
 * `set`, letting through what `files` hold (design 4.9, step 2), as `guard.allow` lets things
 * through. Each file is matched on its own (R37), so a phrase or run that spans two files isn't
 * held:
 * - a scenario, report or role 10-word run found in a file is dropped
 * - a phrase of `set.phrases` or of `BRIEF_PHRASES`, found by the scan's own matcher (any case,
 *   camelCase joins, wrapped over lines, its last word inflected: R36), and a scenario id, guard
 *   value or finding id of `set`, found in a file, is dropped from its list, and its joined tokens
 *   are added to `allow`, which keeps a brief-only phrase out of `withBriefPhrases`
 * - every match of `SCENARIO_ID` and `FINDING_ID` in a file has its joined tokens added to `allow`
 * - each scenario whose id or guard value is let through has its `scenarioOf` place added to
 *   `inBase`, which keeps the places it is given
 *
 * The workspace's path and the staging folders' names are never let through.
 */
export function withBase(set: PatternSet, files: readonly string[]): PatternSet {
  const brief = BRIEF_PHRASES.map((p) => tokens(p)).filter((seq) => seq.length > 0);
  const index = seqIndex({ ...set, phrases: [...set.phrases, ...brief] });
  const runs = new Set([...set.scenarioShingles, ...set.reportShingles, ...set.roleShingles]);
  const findRuns = shingleFinder(runs, SHINGLE);
  const held = new Set<string>();
  const found = new Set<string>();
  for (const text of files) {
    const norm = text.normalize("NFKC");
    const words = tokens(norm);
    for (const run of findRuns(words)) held.add(run);
    eachSeqMatch(words, index, (_, { seq }) => found.add(seq.join(" ")));
    for (const [re] of ID_PATTERNS) for (const m of norm.matchAll(re)) found.add(tokens(m[0]).join(" "));
  }
  const keep = (list: string[][]): string[][] => list.filter((seq) => !found.has(seq.join(" ")));
  const drop = (runs: Set<string>): Set<string> => new Set([...runs].filter((run) => !held.has(run)));
  const inBase = new Set(set.inBase);
  for (const seq of [...set.scenarioIds, ...set.guardValues]) {
    const key = seq.join(" ");
    const where = found.has(key) ? set.scenarioOf.get(key) : undefined;
    if (where !== undefined) inBase.add(where);
  }
  return {
    ...set,
    phrases: keep(set.phrases),
    scenarioIds: keep(set.scenarioIds),
    guardValues: keep(set.guardValues),
    findingIds: keep(set.findingIds),
    scenarioShingles: drop(set.scenarioShingles),
    reportShingles: drop(set.reportShingles),
    roleShingles: drop(set.roleShingles),
    allow: new Set([...set.allow, ...found]),
    inBase: [...inBase].sort(),
  };
}

/**
 * What of the hidden words `files` (a base's text) hold, for `factory-guard --base-words` (design
 * 4.9, step 3), each file matched on its own and by the scan's own matcher, whatever `guard.allow`
 * says:
 * - `words`: the phrases of `HIDDEN_PHRASES`, `BRIEF_PHRASES` and `guard.extra-phrases`, in that
 *   order, each once, as written there
 * - `ids`: how many distinct `SCENARIO_ID` and `FINDING_ID` matches, by their tokens
 */
export function baseWords(files: readonly string[], c: Effective): { words: string[]; ids: number } {
  const phrases = new Map<string, string>();
  for (const p of [...HIDDEN_PHRASES, ...BRIEF_PHRASES, ...listSetting(c, "guard.extra-phrases")]) {
    const key = tokens(p).join(" ");
    if (key !== "" && !phrases.has(key)) phrases.set(key, p);
  }
  const index = indexOf([[[...phrases.keys()].map((k) => k.split(" ")), "phrase"]]);
  const found = new Set<string>();
  const ids = new Set<string>();
  for (const text of files) {
    const norm = text.normalize("NFKC");
    eachSeqMatch(tokens(norm), index, (_, { seq }) => found.add(seq.join(" ")));
    for (const [re] of ID_PATTERNS) for (const m of norm.matchAll(re)) ids.add(tokens(m[0]).join(" "));
  }
  return { words: [...phrases].filter(([key]) => found.has(key)).map(([, p]) => p), ids: ids.size };
}

/**
 * The phrases of `HIDDEN_PHRASES`, `BRIEF_PHRASES` and `guard.extra-phrases` that `text` (a draft,
 * say) holds, as `baseWords` finds them, less those `guard.allow` already lets through (R70).
 */
export function wordsIn(text: string, c: Effective): string[] {
  const allow = new Set(listSetting(c, "guard.allow").map((a) => tokens(a).join(" ")));
  return baseWords([text], c).words.filter((w) => !allow.has(tokens(w).join(" ")));
}

/**
 * The promotion folders, `promote.design-dir` and `promote.plan-dir`, as `baseText`'s `paths`,
 * for a caller that reads only them (R38). One that names the repo's top (`.`, `./`) is left out:
 * as a path it would read the whole tree, more than was asked for, and base text only lets
 * things through.
 */
export function promotionDirs(c: Effective): string[] {
  const dirs = [
    c.values.get("promote.design-dir")?.value ?? "docs/design",
    c.values.get("promote.plan-dir")?.value ?? "docs/plans",
  ];
  return dirs.filter((d) => d.trim() !== "" && posix.normalize(`${d}/`) !== "./");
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

/** The hits in `text` (a brief, say), as one block, each at `<where>:<line>`. */
export function scanText(text: string, where: string, set: PatternSet): Hit[] {
  const hits = new Hits();
  hits.addFound(scanBlock(linesOf(text), set), (line) => `${where}:${line}`);
  return hits.list;
}

const UTF8_NAMES = new Set(["utf-8", "utf8"]);
/**
 * Encodings that keep ASCII as ASCII, so a message in one reads the same to git, to a person and
 * to the guard. Any other declared encoding (UTF-7, UTF-16, EBCDIC…) is `bad-encoding`.
 */
const ASCII_SUPERSETS =
  /^(?:utf-?8|us-ascii|ascii|iso[-_ ]?8859[-_ ]?\d{1,2}|latin-?\d{1,2}|l\d|(?:windows|cp)-?125\d)$/i;

/**
 * A commit's headers (all but its tree and parents) and its message. The message is read three
 * ways: as git shows it, re-encoded to UTF-8 from its `encoding` header; as its raw bytes (which
 * hold any text git would hide after a NUL); and as their printable strings (UTF-16 text). It is
 * `bad-encoding` when it holds a NUL, isn't UTF-8 once git has re-encoded it, declares an encoding
 * that isn't an ASCII superset, or one git left unconverted; the headers are when they hold a NUL
 * or aren't UTF-8. A header git doesn't write is `unknown-header`.
 */
function scanCommit(git: Git, sha: string, s: PatternSet, hits: Hits): void {
  const short = sha.slice(0, 7);
  const obj = parseCommitObject(git.bytes(["cat-file", "commit", sha]));
  if (obj.unknownHeaders > 0) hits.add("unknown-header", `${short} header`);
  if (!obj.headersClean) hits.add("bad-encoding", `${short} header`);
  hits.addFound(scanBlock(obj.headerLines, s), () => `${short} header`);
  const shown = git.bytes([
    "-c",
    "log.showSignature=false",
    "log",
    "-1",
    "--no-notes",
    "--format=%B",
    "--encoding=UTF-8",
    "--end-of-options",
    sha,
  ]);
  const nonAscii = obj.body.some((b) => b >= 0x80);
  const declared = obj.encoding !== undefined && !UTF8_NAMES.has(obj.encoding.toLowerCase());
  const unconverted = declared && nonAscii && shown.subarray(0, obj.body.length).equals(obj.body);
  const oddEncoding = obj.encoding !== undefined && !ASCII_SUPERSETS.test(obj.encoding);
  const at = (): string => `${short} message`;
  if (obj.body.includes(0) || !isUtf8(shown) || unconverted || oddEncoding) hits.add("bad-encoding", at());
  hits.addFound(scanBlock(linesOf(shown.toString("utf8")), s), at);
  hits.addFound(scanBlock(linesOf(obj.body.toString("utf8")), s), at);
  hits.addFound(scanBlock(printableStrings(obj.body), s), at);
}

const RAW_OPTS = ["-r", "--root", "-M", "--diff-merges=first-parent", "--no-commit-id", "--ignore-submodules=none"];
const BLOB_DIFF_OPTS = [
  "-U0",
  "--inter-hunk-context=0",
  "--text",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--ignore-submodules=none",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];
const NO_BLOB = /^0+$/;

/** True when the entry has no old blob to diff against: added, or a submodule or nothing before. */
function isNew(e: RawEntry): boolean {
  return NO_BLOB.test(e.srcOid) || e.srcMode === "160000" || e.status.startsWith("A");
}

/**
 * One changed file: its name; then its content, unless it is a submodule or its content didn't
 * change (a pure rename). A text file's added lines are found by diffing its blobs as text, so
 * neither attributes nor a binary parent can hide them. A binary file (a NUL in its first 8000
 * bytes, git's test) is read whole and its printable strings scanned; one over `BLOB_CAP` is
 * `binary-too-large`. A text file that holds a NUL past git's probe, or isn't UTF-8, has its raw
 * bytes' printable strings scanned too (UTF-16 text after a late NUL, say).
 */
function scanFile(git: Git, short: string, n: number, e: RawEntry, s: PatternSet, hits: Hits): void {
  const nameHits = scanBlock([{ text: `/${e.path}`, line: 0 }], s);
  const nameLeaks = nameHits.some((f) => f.kind !== "factory-folder");
  const odd = nameLeaks || ODD_PATH.test(e.path) || e.path.length > LONG_PATH;
  const shown = `${short} ${odd ? `file#${n}` : e.path}`;
  if (e.path.split("/").some((part) => RUN_FOLDERS.includes(part.toLowerCase()))) hits.add("factory-folder", shown);
  hits.addFound(nameHits, () => shown);
  if (e.dstMode === "160000" || e.srcOid === e.dstOid) return;
  const blob = git.blob(e.dstOid);
  if (blob.bytes.subarray(0, BINARY_PROBE).includes(0)) {
    if (blob.whole) hits.addFound(scanBlock(printableStrings(blob.bytes), s), () => `${shown}:binary`);
    else hits.add("binary-too-large", shown);
    return;
  }
  const bytes = blob.whole ? blob.bytes : git.bytes(["cat-file", "blob", e.dstOid]);
  const blocks = isNew(e)
    ? [linesOf(bytes.toString("utf8"))]
    : parsePatch(git.text(["diff", ...BLOB_DIFF_OPTS, "--end-of-options", e.srcOid, e.dstOid]));
  for (const block of blocks) hits.addFound(scanBlock(block, s), (line) => `${shown}:${line}`);
  // Text with a NUL past git's probe, or that isn't UTF-8, may hide UTF-16 (or other) text that
  // its decoded lines don't show: its raw bytes' printable strings are scanned too.
  if (bytes.includes(0) || !isUtf8(bytes)) {
    hits.addFound(scanBlock(printableStrings(bytes), s), () => `${shown}:binary`);
  }
}

/**
 * The hits in `range` of `repo` (design §10): each commit's headers and message, and the files it
 * adds or changes: their names, and their added lines (a merge's against its first parent), in runs
 * of consecutive lines so a wrapped phrase still hits, at the line where a match starts. What the
 * whole tracked tree at the range's bases holds is let through first (`withBase`, `baseText`).
 * Then each scenario whose id or guard value that base holds is one `scenario-in-base` hit, at its
 * place in the workspace, on every run until the writer revises it.
 * Throws `bad-range` or `nothing-to-scan` (exit 64), or `scan-failed` (exit 70).
 */
export function scanRange(repo: string, range: string, set: PatternSet, env: NodeJS.ProcessEnv = process.env): Hit[] {
  const { commits, bases } = resolveRange(repo, range, env);
  const s = withBase(set, baseText(repo, bases, env));
  const git = gitIn(repo, env);
  const hits = new Hits();
  for (const sha of commits) {
    scanCommit(git, sha, s, hits);
    const raw = git.text(["diff-tree", ...RAW_OPTS, "--raw", "-z", "--no-abbrev", "--end-of-options", sha]);
    for (const [i, e] of parseRaw(raw).entries()) {
      if (!e.status.startsWith("D")) scanFile(git, sha.slice(0, 7), i + 1, e, s, hits);
    }
  }
  for (const where of s.inBase) hits.add("scenario-in-base", where);
  return hits.list;
}
