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

/** The headers git writes in a commit object; any other is a worker's own (`unknown-header`). */
const KNOWN_HEADERS = new Set([
  "tree",
  "parent",
  "author",
  "committer",
  "encoding",
  "gpgsig",
  "gpgsig-sha256",
  "mergetag",
]);

export interface CommitObject {
  /** Every header line but `tree` and `parent`, continuation lines included (their leading space dropped). */
  headerLines: Line[];
  /** True when every header's bytes are valid UTF-8. */
  headersUtf8: boolean;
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

/** A raw commit object (`git cat-file commit`): its headers and its message's bytes. */
export function parseCommitObject(raw: Buffer): CommitObject {
  const split = raw.indexOf("\n\n");
  const head = split < 0 ? raw : raw.subarray(0, split);
  const body = split < 0 ? Buffer.alloc(0) : raw.subarray(split + 2);
  const headerLines: Line[] = [];
  let unknownHeaders = 0;
  let encoding: string | undefined;
  let key = "";
  for (const [i, line] of head.toString("utf8").split("\n").entries()) {
    if (!line.startsWith(" ")) {
      key = line.split(" ", 1)[0] ?? "";
      if (!KNOWN_HEADERS.has(key)) unknownHeaders += 1;
      if (key === "encoding") encoding = line.slice("encoding ".length).trim();
    }
    if (key === "tree" || key === "parent") continue;
    headerLines.push({ text: line.startsWith(" ") ? line.slice(1) : line, line: i + 1 });
  }
  const declared = encoding !== undefined ? { encoding } : {};
  return { headerLines, headersUtf8: isUtf8(head), unknownHeaders, ...declared, body };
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
