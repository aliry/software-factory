import { OID } from "../guard/repo.ts";
import { FactoryError } from "../lib/errors.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";

/*
 * The path classes of spec 5.7 item 5 (S68; R185, R186, R192, R196; review D; amendment T42): code,
 * not a glob engine. `pathClass` reads a path lowercased, save where a step reads its own case, in
 * R185's order: (1) a character outside printable ASCII, or a side that isn't a plain file, is code;
 * (2) instruction files are code; (3) R186's build and pip files are code; (4) docs, by type; (5)
 * tests, by type and place; (6) anything else is code. `changedPaths` reads a run's paths from git's
 * diff and `instructionLinks` the links an instruction file is, both through `pinnedGit` (replace
 * refs off); a failed read is `ancestry-unknown`, never a pass.
 */

export type PathClass = "doc" | "test" | "code";

/** The source types a test may have (R185 (5); Global Constraints' list). */
export const TEST_TYPES: readonly string[] = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".scala",
  ".cs",
  ".swift",
  ".php",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".ex",
  ".exs",
];

const INSTRUCTION_FOLDERS = new Set([
  "skills",
  "roles",
  "templates",
  "prompts",
  "agents",
  "commands",
  "rules",
  "hooks",
  "output-styles",
  "plugins",
  "defaults",
]);
const INSTRUCTION_NAMES = new Set(["agents.md", "claude.md", "claude.local.md", "gemini.md", "factory.md"]);
const DOC_TYPES = [".md", ".markdown", ".rst", ".adoc"];
const DOC_IMAGES = [".png", ".jpg", ".jpeg", ".gif", ".webp"];
const DOC_NAMES = new Set(["readme", "changelog", "license", "licence", "copying", "notice"]);
const TEST_FOLDERS = new Set(["test", "tests", "spec"]);
/** A side's mode a doc or a test may have: a plain file's, or none (absent). */
const PLAIN_MODES = new Set(["100644", "000000"]);

/** Whether `s` holds only printable ASCII (U+0020 to U+007E). */
const printable = (s: string): boolean => /^[\x20-\x7e]*$/.test(s);

const unknownAncestry = (message: string): FactoryError => new FactoryError("ancestry-unknown", message, 65);
const sha7 = (sha: string): string => sha.slice(0, 7);

/** One glob part against one path part: `*` any run of characters, `?` one. */
function partMatch(glob: string, part: string): boolean {
  let source = "^";
  for (const ch of glob) {
    if (ch === "*") source += ".*";
    else if (ch === "?") source += ".";
    else source += ch.replace(/[\\^$.|+()[\]{}]/g, "\\$&");
  }
  return new RegExp(`${source}$`, "s").test(part);
}

/**
 * Whether `path` matches `glob` (R185): `*` and `?` within a part, `**` as a whole part any number of
 * parts (none included), both sides lowercased. Empty parts and `.` parts of either are dropped.
 */
export function globMatch(glob: string, path: string): boolean {
  const parts = (s: string): string[] =>
    s
      .toLowerCase()
      .split("/")
      .filter((p) => p !== "" && p !== ".");
  const g = parts(glob);
  const p = parts(path);
  const at = (i: number, j: number): boolean => {
    if (i === g.length) return j === p.length;
    if (g[i] === "**") {
      for (let k = j; k <= p.length; k += 1) if (at(i + 1, k)) return true;
      return false;
    }
    return j < p.length && partMatch(g[i] ?? "", p[j] ?? "") && at(i + 1, j + 1);
  };
  return at(0, 0);
}

/**
 * Whether `path` is an instruction file (R185 (2)): a part starting `.`; a folder part (any but the
 * last) named for instructions; a last part `agents.md`, `claude.md`, `claude.local.md`, `gemini.md`
 * or `factory.md`; or a `security.prompt-files` glob of `promptFiles`. Lowercased.
 */
export function instructionPath(path: string, promptFiles: readonly string[]): boolean {
  const parts = path.toLowerCase().split("/");
  const last = parts.at(-1) ?? "";
  if (parts.some((p) => p.startsWith("."))) return true;
  if (parts.slice(0, -1).some((p) => INSTRUCTION_FOLDERS.has(p))) return true;
  if (INSTRUCTION_NAMES.has(last)) return true;
  return promptFiles.some((g) => globMatch(g, path));
}

/** R185 (5)(b)'s test runner's names, `last` the last part in its own case. */
function runnerName(last: string): boolean {
  const lower = last.toLowerCase();
  if (lower.includes(".test.") || lower.includes(".spec.") || lower.includes("_test.") || lower.includes("_spec.")) return true;
  if (lower.startsWith("test_") && lower.slice(5).includes(".")) return true;
  return /Tests?\./.test(last);
}

/**
 * `path`'s class (R185, R186), `modes` the diff's two sides (`000000` for an absent one) and
 * `promptFiles` the `security.prompt-files` globs. A link's target is classed by `instructionLinks`
 * and `linkedPath` (R196), not through these globs. A doc or a test needs every side plain
 * (`100644` or absent) and at least one present.
 */
export function pathClass(path: string, modes: readonly string[], promptFiles: readonly string[]): PathClass {
  // (1) Outside printable ASCII (U+FFFD for a name that isn't UTF-8), or a side that isn't a plain file.
  if (!printable(path) || path === "") return "code";
  if (!modes.every((m) => PLAIN_MODES.has(m)) || !modes.includes("100644")) return "code";
  // (2) Instruction files.
  if (instructionPath(path, promptFiles)) return "code";
  const own = path.split("/");
  const parts = path.toLowerCase().split("/");
  const last = parts.at(-1) ?? "";
  const ownLast = own.at(-1) ?? "";
  const folders = parts.slice(0, -1);
  const first = parts[0] ?? "";
  // (3) R186: build and pip files named as text.
  if (last === "cmakelists.txt") return "code";
  if (last.endsWith(".txt") && parts.some((p) => p.includes("requirements") || p.includes("constraints"))) return "code";
  // (4) Docs, by type.
  if (DOC_TYPES.some((t) => last.endsWith(t))) return "doc";
  if (last.endsWith(".txt") && (parts.length === 1 || first === "docs")) return "doc";
  if (parts.length === 1 && !last.includes(".")) {
    if (DOC_NAMES.has(last)) return "doc";
    if (/^licen[cs]e-[A-Z0-9]+$/.test(`${ownLast.slice(0, 8).toLowerCase()}${ownLast.slice(8)}`)) return "doc";
  }
  if (first === "docs" && parts.length > 1 && DOC_IMAGES.some((t) => last.endsWith(t))) return "doc";
  // (5) Tests, by type and place.
  const type = TEST_TYPES.find((t) => last.endsWith(t));
  if (type !== undefined) {
    if (folders.length > 0 && TEST_FOLDERS.has(first)) return "test";
    if (folders.length > 1 && first === "src" && parts[1] === "test") return "test";
    if (folders.includes("__tests__")) return "test";
    if (last.endsWith(`.test${type}`) || last.endsWith("_test.go")) return "test";
    let lastTest = -1;
    for (const [i, p] of folders.entries()) if (TEST_FOLDERS.has(p)) lastTest = i;
    if (lastTest >= 1 && !folders.slice(0, lastTest).includes("main") && runnerName(ownLast)) return "test";
  }
  // (6) Anything else.
  return "code";
}

/** A `--raw` line with `--no-renames`: `:<mode> <mode> <oid> <oid> <status>`. */
const RAW_META = /^:([0-7]{6}) ([0-7]{6}) [0-9a-f]+(?:\.\.\.)? [0-9a-f]+(?:\.\.\.)? [A-Z]\d*$/;

/** `--raw --no-renames -z` output's entries, each a path and its two modes; anything else is `ancestry-unknown`. */
export function rawEntries(z: string, what: string): { path: string; modes: [string, string] }[] {
  const fields = z.split("\0");
  if (fields.at(-1) === "") fields.pop();
  if (fields.length % 2 !== 0) throw unknownAncestry(`${what} printed an odd count of fields`);
  const out: { path: string; modes: [string, string] }[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const m = RAW_META.exec(fields[i] ?? "");
    const path = fields[i + 1] ?? "";
    if (m === null || path === "") throw unknownAncestry(`${what} printed a line it doesn't know`);
    out.push({ path, modes: [m[1] ?? "", m[2] ?? ""] });
  }
  return out;
}

/**
 * The paths changed from `base` to `head`, each with its two modes (R192): `diff --raw --no-renames
 * --no-ext-diff --ignore-submodules=none -z`, through `g` (replace refs off), so a rename lists both
 * its paths and no submodule-ignore setting hides a gitlink. Both shas are `OID`-checked first; one
 * that isn't, or a failed read, is `ancestry-unknown` (65).
 */
export function changedPaths(g: PinnedGit, dir: string, base: string, head: string): { path: string; modes: string[] }[] {
  if (!OID.test(base) || !OID.test(head)) throw unknownAncestry("a sha to diff isn't one");
  const args = ["diff", "--raw", "--no-renames", "--no-ext-diff", "--ignore-submodules=none", "-z", "--end-of-options", base, head];
  const r = g.read(dir, args);
  if (r.status !== 0) throw unknownAncestry(`git diff of ${sha7(base)}..${sha7(head)} failed (exit ${r.status ?? "signal"})`);
  return rawEntries(r.stdout, `git diff of ${sha7(base)}..${sha7(head)}`);
}

/** An entry of `ls-tree -r -z --full-tree`. */
const TREE_ENTRY = /^([0-7]{6}) (blob|tree|commit) ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t(.+)$/s;

/**
 * The links among `sha`'s instruction files (R196; amendment T42 e2, e3 and the controller's rulings
 * after round 1), by one `ls-tree -r -z --full-tree` and one `cat-file --batch` through `g`: each
 * `120000` entry whose path is an instruction path (`instructionPath`), or matches a proper prefix of
 * one at any depth (`instructionPrefix`), or whose own path holds a character outside printable
 * ASCII, resolved from the link's folder (empty and `.` parts dropped, `..` popping a part). A link
 * is `unfollowed` (its path) when its own path or its target holds a character outside printable
 * ASCII, or its target is empty, absolute, at or above the top, walks through (on the way, before
 * any later `..`) a `120000` or `160000` entry of the tree, or holds one at or under it (matched
 * lowercased); else its resolved target is in `targets`. A sha that isn't an `OID`, or a failed
 * read, is `ancestry-unknown` (65).
 */
export function instructionLinks(
  g: PinnedGit,
  dir: string,
  sha: string,
  promptFiles: readonly string[],
): { targets: string[]; unfollowed: string[] } {
  if (!OID.test(sha)) throw unknownAncestry("a sha whose tree to read isn't one");
  const tree = g.read(dir, ["ls-tree", "-r", "-z", "--full-tree", "--end-of-options", sha]);
  if (tree.status !== 0) throw unknownAncestry(`git ls-tree of ${sha7(sha)} failed (exit ${tree.status ?? "signal"})`);
  const fields = tree.stdout.split("\0");
  if (fields.at(-1) === "") fields.pop();
  const opaque = new Set<string>();
  const links: { path: string; oid: string }[] = [];
  for (const f of fields) {
    const m = TREE_ENTRY.exec(f);
    if (m === null) throw unknownAncestry(`git ls-tree of ${sha7(sha)} printed a line it doesn't know`);
    const [, mode = "", , oid = "", path = ""] = m;
    if (mode === "120000" || mode === "160000") opaque.add(path.toLowerCase());
    if (mode === "120000") links.push({ path, oid });
  }
  const taken = links.filter((l) => !printable(l.path) || instructionPath(l.path, promptFiles) || instructionPrefix(l.path, promptFiles));
  const targets: string[] = [];
  const unfollowed: string[] = [];
  if (taken.length === 0) return { targets, unfollowed };

  const oids = [...new Set(taken.map((l) => l.oid))];
  const cat = g.read(dir, ["cat-file", "--batch"], { input: oids.map((o) => `${o}\n`).join("") });
  if (cat.status !== 0) throw unknownAncestry(`git cat-file --batch of ${sha7(sha)}'s links failed (exit ${cat.status ?? "signal"})`);
  const text = new Map<string, string | undefined>();
  // A byte that isn't UTF-8 came back as U+FFFD, so the sizes no longer count the output: every
  // link is unfollowed (some target holds a character outside printable ASCII).
  if (!cat.stdout.includes("\uFFFD")) {
    const out = Buffer.from(cat.stdout, "utf8");
    let at = 0;
    for (const oid of oids) {
      const nl = out.indexOf(0x0a, at);
      const header = nl < 0 ? "" : out.subarray(at, nl).toString("utf8");
      const m = new RegExp(`^${oid} blob (\\d+)$`).exec(header);
      if (m === null) throw unknownAncestry(`git cat-file --batch: ${sha7(oid)} is not a blob`);
      const size = Number(m[1]);
      const end = nl + 1 + size;
      if (out[end] !== 0x0a) throw unknownAncestry(`git cat-file --batch: ${sha7(oid)}'s size doesn't match`);
      text.set(oid, out.subarray(nl + 1, end).toString("utf8"));
      at = end + 1;
    }
    if (at !== out.length) throw unknownAncestry("git cat-file --batch printed more than it was asked");
  }

  for (const l of taken) {
    const target = text.get(l.oid);
    const resolved = target === undefined || !printable(l.path) ? undefined : resolve(l.path, target, opaque);
    if (resolved === undefined || linkedPath([...opaque], [resolved])) unfollowed.push(l.path);
    else if (!targets.includes(resolved)) targets.push(resolved);
  }
  return { targets, unfollowed };
}

/**
 * Whether any of `paths` is at or under any of `targets` (R196's link targets), each matched as a
 * literal path, never a glob: equal, or below it after a `/`, both sides lowercased.
 */
export function linkedPath(paths: readonly string[], targets: readonly string[]): boolean {
  const lower = targets.map((t) => t.toLowerCase());
  return paths.some((p) => {
    const lp = p.toLowerCase();
    return lower.some((t) => lp === t || lp.startsWith(`${t}/`));
  });
}

/**
 * A link's target from its folder (`linkPath`'s): undefined when empty, absolute, outside printable
 * ASCII, at or above the top, or when any path walked on the way (checked as each part is taken, so
 * before a later `..` pops it) is an `opaque` entry (lowercased), as the OS resolves a link part first.
 */
function resolve(linkPath: string, target: string, opaque: ReadonlySet<string>): string | undefined {
  if (target === "" || target.startsWith("/") || !printable(target)) return undefined;
  const parts = linkPath.split("/").slice(0, -1);
  for (const p of target.split("/")) {
    if (p === "" || p === ".") continue;
    if (p === "..") {
      if (parts.length === 0) return undefined;
      parts.pop();
    } else {
      parts.push(p);
      if (opaque.has(parts.join("/").toLowerCase())) return undefined;
    }
  }
  return parts.length === 0 ? undefined : parts.join("/");
}

/**
 * Whether a link at `path` matches a proper prefix of an instruction path, at any depth (the
 * controller's rulings on T42 after round 1, replacing e2's one more part): a part of it starts `.`
 * or is named for instructions (its last part included), or it matches a `security.prompt-files`
 * glob cut to any shorter count of its parts.
 */
function instructionPrefix(path: string, promptFiles: readonly string[]): boolean {
  if (path.toLowerCase().split("/").some((p) => p.startsWith(".") || INSTRUCTION_FOLDERS.has(p))) return true;
  return promptFiles.some((glob) => {
    const parts = glob.split("/").filter((p) => p !== "" && p !== ".");
    for (let n = 1; n < parts.length; n += 1) if (globMatch(parts.slice(0, n).join("/"), path)) return true;
    return false;
  });
}
