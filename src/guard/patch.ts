/*
 * Readers of git's output for the guard: a blob pair's `-U0` patch, a commit's raw diff (`--raw
 * -z`), a commit object's headers, and a binary blob's printable strings. Pure functions: all git
 * runs are in repo.ts.
 */

/** One line of text, with its line number in its file (0 when it has none). */
export interface Line {
  text: string;
  line: number;
}

export function linesOf(text: string): Line[] {
  return text.split(/\r?\n/).map((t, i) => ({ text: t, line: i + 1 }));
}

/**
 * The added lines of one file's `-U0` patch, in runs of consecutive lines, each with its line
 * number in the new file. A context line (from a non-zero `diff.interHunkContext`, say) ends a run.
 */
export function parsePatch(patch: string): Line[][] {
  const blocks: Line[][] = [];
  let inHunk = false;
  let block: Line[] | undefined;
  let next = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      inHunk = true;
      block = undefined;
      next = Number(/^@@+ -\S+ \+(\d+)/.exec(line)?.[1] ?? "0");
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+")) {
      if (!block) {
        block = [];
        blocks.push(block);
      }
      block.push({ text: line.slice(1), line: next });
      next += 1;
    } else if (line.startsWith(" ")) {
      block = undefined;
      next += 1;
    }
  }
  return blocks;
}

export interface RawEntry {
  srcMode: string;
  dstMode: string;
  srcOid: string;
  dstOid: string;
  /** `A`, `M`, `D`, `T`, or `R`/`C` with a score. */
  status: string;
  /** The new path (a rename's or copy's destination). */
  path: string;
}

/** `git diff-tree --raw -z --no-abbrev` output: `:<mode> <mode> <oid> <oid> <status>\0<path>\0[<path>\0]`. */
export function parseRaw(z: string): RawEntry[] {
  const fields = z.split("\0");
  const out: RawEntry[] = [];
  for (let i = 0; i < fields.length; ) {
    const meta = fields[i] ?? "";
    if (!meta.startsWith(":")) {
      i += 1;
      continue;
    }
    const [srcMode = "", dstMode = "", srcOid = "", dstOid = "", status = ""] = meta.slice(1).split(" ");
    const two = status.startsWith("R") || status.startsWith("C");
    out.push({ srcMode, dstMode, srcOid, dstOid, status, path: fields[i + (two ? 2 : 1)] ?? "" });
    i += two ? 3 : 2;
  }
  return out;
}

/** The headers git writes in a commit object after its tree and parents; any other is a worker's own. */
const KNOWN_HEADERS = new Set(["author", "committer", "encoding", "gpgsig", "gpgsig-sha256", "mergetag"]);
/** The one header git writes more than once (an octopus merge of signed tags). */
const REPEATABLE = new Set(["mergetag"]);
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export interface CommitObject {
  /**
   * Every header line but the first `tree <oid>` and the `parent <oid>` lines right after it,
   * continuation lines included (their leading space dropped).
   */
  headerLines: Line[];
  /** True when the headers' bytes are valid UTF-8 and hold no NUL. */
  headersClean: boolean;
  /** Header lines git doesn't write: a key it doesn't know, or a tree or parent line out of place. */
  unknownHeaders: number;
  /** The `encoding` header's value, if any. */
  encoding?: string;
  /** The message's raw bytes. */
  body: Buffer;
}

export function isUtf8(bytes: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * A raw commit object (`git cat-file commit`): its headers and its message's bytes. Only the
 * first line, if it is `tree <oid>`, and the `parent <oid>` lines right after it are left out of
 * `headerLines`. Each of these counts as an unknown header, and is scanned like any other:
 * - a later tree or parent line, or one whose value isn't an object id
 * - a continuation line under the tree or a parent line, or under an unknown header
 * - a known header given twice (but `mergetag`); the first `encoding` is the one that counts
 */
export function parseCommitObject(raw: Buffer): CommitObject {
  const split = raw.indexOf("\n\n");
  const head = split < 0 ? raw : raw.subarray(0, split);
  const body = split < 0 ? Buffer.alloc(0) : raw.subarray(split + 2);
  const headerLines: Line[] = [];
  let unknownHeaders = 0;
  let encoding: string | undefined;
  let inTreeAndParents = true;
  // A continuation line belongs to the header above it: none yet, or a skipped tree or parent line.
  let known = false;
  const seen = new Set<string>();
  for (const [i, line] of head.toString("utf8").split("\n").entries()) {
    const [key = "", value = ""] = line.split(/ (.*)/s);
    const skipped = i === 0 ? key === "tree" && OID.test(value) : key === "parent" && OID.test(value);
    if (inTreeAndParents && skipped) continue;
    inTreeAndParents = false;
    if (line.startsWith(" ")) {
      if (!known) unknownHeaders += 1;
    } else {
      known = KNOWN_HEADERS.has(key) && (!seen.has(key) || REPEATABLE.has(key));
      seen.add(key);
      if (!known) unknownHeaders += 1;
      if (key === "encoding" && encoding === undefined) encoding = value.trim();
    }
    headerLines.push({ text: line.startsWith(" ") ? line.slice(1) : line, line: i + 1 });
  }
  const declared = encoding !== undefined ? { encoding } : {};
  return { headerLines, headersClean: isUtf8(head) && !head.includes(0), unknownHeaders, ...declared, body };
}

/** A run of at least this many printable characters is a string of a binary blob. */
const MIN_STRING = 6;
const PRINTABLE_RUN = new RegExp(`[^\\p{Cc}\\p{Cs}\\p{Cn}\\uFFFD]{${MIN_STRING},}`, "gu");

/**
 * The printable strings of a binary blob, as `strings(1)` finds them, read as UTF-8 and as UTF-16LE
 * at both byte alignments: each run of at least 6 printable characters (the shortest hidden
 * phrase, `triage`, is 6), one per line.
 */
export function printableStrings(bytes: Buffer): Line[] {
  const texts = [bytes.toString("utf8"), bytes.toString("utf16le"), bytes.subarray(1).toString("utf16le")];
  return texts.flatMap((t) => [...t.matchAll(PRINTABLE_RUN)].map((m) => ({ text: m[0], line: 0 })));
}
