/* Reading git's patches: C-quoted paths, and the added lines of a `-U0` patch. */

/** One line of text, with its line number in its file (0 when it has none). */
export interface Line {
  text: string;
  line: number;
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
export function unquote(s: string): string {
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

export interface FileDiff {
  path: string;
  binary: boolean;
  /** Runs of consecutive added lines. */
  blocks: Line[][];
}

/** The added lines of a `-U0` patch, by file (its new path), in runs of consecutive lines. */
export function parsePatch(patch: string): FileDiff[] {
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
