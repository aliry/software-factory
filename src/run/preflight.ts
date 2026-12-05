import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { foldName, layout } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { isUtf8, printableStrings } from "../guard/patch.ts";
import { prosePieces } from "../guard/patterns.ts";
import type { PatternSet } from "../guard/patterns.ts";
import { scanText } from "../guard/scan.ts";
import type { Hit } from "../guard/scan.ts";
import { BRIEF_PHRASES, shingles, tokens } from "../guard/text.ts";
import { noteLine } from "../memory/render.ts";
import { MEMORY_ID, readStore, sharedStore, workspaceStore } from "../memory/store.ts";
import type { Entry } from "../memory/store.ts";
import { RUN_ID_FORM } from "./args.ts";
import { parseRoleFile, resolveRole } from "./roles.ts";
import type { RolePrompt } from "./roles.ts";
import { readRun } from "./status.ts";

/*
 * What an open role never receives (design §5.3, §7.1): the runner's check of a run's brief and
 * inputs, before the run's id is claimed, so a refused run makes nothing. A refusal names a kind,
 * a line or the coordinator's own input path, never the text it matched.
 */

/**
 * The workspace's places an open role may be handed (design §5.3: everything else of the workspace
 * is the coordinator's alone), by their first part, folded: the proposals, and the folders of runs
 * whose role is open. A place a later task adds to the workspace stays closed until it is listed.
 */
const PROPOSALS = "proposals";
const RUNS = "runs";

/**
 * The patterns a brief, or an open role's input, is checked against: the guard's, less the
 * staging folders' names and the role prompts' text, which every worker is given anyway.
 */
export function briefPatterns(set: PatternSet): PatternSet {
  return { ...set, folders: [], roleShingles: new Set() };
}

/**
 * `set` with the brief-only phrases (`BRIEF_PHRASES`) added, less `guard.allow`: what an open
 * role's brief and prompt are checked against. Its inputs, and the repo, are not.
 */
export function withBriefPhrases(set: PatternSet): PatternSet {
  const known = new Set(set.phrases.map((p) => p.join(" ")));
  const extra = BRIEF_PHRASES.map((p) => tokens(p)).filter((seq) => {
    const key = seq.join(" ");
    return seq.length > 0 && !set.allow.has(key) && !known.has(key);
  });
  return { ...set, phrases: [...set.phrases, ...extra] };
}

/** The 10-word runs of a role file's prose, outside its code (`prosePieces`). */
function proseShingles(text: string): Set<string> {
  return new Set(prosePieces(text).flatMap((piece) => [...shingles(tokens(piece))]));
}

/**
 * The 10-word runs of the hidden-clearance role files' prose, the plugin's and the workspace's
 * (`roles/*.md`), less those anywhere in the plugin's other role files (its open roles and
 * `_common.md`), code included: every open worker is given that wording anyway. An open role's
 * prompt that holds one has copied a hidden role's text. A file is read for its clearance alone
 * (`RoleRead`), so one the commits rule refuses keeps its prose; a file that isn't a role file is
 * skipped; one that can't be read is refused (`bad-role`).
 */
export function hiddenRoleShingles(workspace: string, pluginRoot: string): Set<string> {
  const hidden = new Set<string>();
  const given = new Set<string>();
  for (const [dir, fromPlugin] of [
    [join(pluginRoot, "roles"), true],
    [join(workspace, "roles"), false],
  ] as const) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      // Links are followed, as `findRole` follows them: a linked hidden role file is a hidden role file.
      let st: Stats;
      try {
        st = statSync(path);
      } catch {
        continue; // A dangling link holds nothing.
      }
      if (!name.endsWith(".md") || !st.isFile()) continue;
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (e) {
        const why = (e as NodeJS.ErrnoException).code ?? "error";
        throw refuse("bad-role", `role file ${path} can't be read (${why})`);
      }
      let isHidden = false;
      try {
        isHidden = parseRoleFile(text, path, "clearance").clearance === "hidden";
      } catch {
        isHidden = false;
      }
      if (isHidden) for (const x of proseShingles(text)) hidden.add(x);
      else if (fromPlugin) for (const x of shingles(tokens(text))) given.add(x);
    }
  }
  return new Set([...hidden].filter((x) => !given.has(x)));
}

/** A store's id, in any case, also joined to other characters (`x-mem-3`, `_mem-3_`, `shared-2fa`). */
const STORE_ID = /(mem|shared)-(\p{Nd}+)/iu;
/** The owner's label, in any case, with any spaces between its words, or none (as when zero-width spaces between them are dropped). */
const OWNER_SAID = /the\s*owner\s*said/iu;
/** Every dash (`\p{Pd}`) and the minus sign, which a reader takes for an id's `-`. */
const DASHES = /[\p{Pd}\u2212]/gu;
/**
 * Format characters (`\p{Cf}`: zero-width spaces and joiners, the soft hyphen, bidi controls) and
 * the other default-ignorable code points (variation selectors, fillers), which a reader doesn't see.
 */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/**
 * The id a line in a note's form names, lower-cased, `""` for one that names none, `undefined`
 * for a line in no note's form (spec 5.3.6; the T18 ruling, revised). The line is read after NFKC
 * folding, every dash and the minus sign mapped to `-` (`DASHES`), and invisible characters dropped
 * (`INVISIBLE`). It is in a note's form when any `[` on it, wherever it stands, opens a head (the
 * text up to the first `·` or `]` after it, or the line's end) that holds a store's id
 * (`STORE_ID`), or a bracket (up to its `]`, or the line's end) that holds `the owner said`
 * (`OWNER_SAID`); the first such `[` names the line's id. A store's id outside brackets (`see
 * mem-3`, `(mem-3)`) is no note's form; one in brackets in prose (`the bug in [mem-3]`) is, and is
 * refused unless the line is that entry's rendering. A `[` inside a head, or a bracket, already
 * read opens only a part of it and is skipped, so each character is read once.
 */
function noteForm(line: string): string | undefined {
  const read = line.normalize("NFKC").replace(DASHES, "-").replace(INVISIBLE, "");
  let headEnd = -1;
  let bracketEnd = -1;
  for (let at = read.indexOf("["); at >= 0; at = read.indexOf("[", at + 1)) {
    if (at < headEnd) continue;
    headEnd = at + 1;
    while (headEnd < read.length && read[headEnd] !== "·" && read[headEnd] !== "]") headEnd++;
    const m = STORE_ID.exec(read.slice(at + 1, headEnd));
    if (m !== null) return `${(m[1] ?? "").toLowerCase()}-${m[2] ?? ""}`;
    if (at < bracketEnd) continue;
    const close = read.indexOf("]", at + 1);
    bracketEnd = close < 0 ? read.length : close;
    if (OWNER_SAID.test(read.slice(at + 1, bracketEnd))) return "";
  }
  return undefined;
}

/** A line of the brief in a note's form that `editedLines` refuses. */
interface EditedLine {
  n: number;
  id: string;
  line: string;
  /**
   * `edited`: a rendered note of an entry, changed; `made`: a line that is no entry's rendering;
   * `hidden`: a hidden entry's note, as rendered, in an open role's brief.
   */
  kind: "edited" | "made" | "hidden";
}

/**
 * The lines of `briefText` in a note's form (`noteForm`), wherever they stand, that aren't byte for
 * byte what `noteLine` renders for the entry their id names (`edited`), or whose id names no entry,
 * or that name none (`made`), each with its line number and id (spec 5.3.6, call 10; the T18
 * ruling). A line is what a `\r?\n` split gives, read whole: a lone `\r`, `\v`, `\f`, U+0085,
 * U+2028 or U+2029 in it neither ends a head nor starts a line (no note's body holds one). An
 * entry is compared whatever its state now (R169): a retired entry's line, or a stale fact's, as
 * rendered, passes; but for an `open` role, a hidden entry's line, as rendered, is `hidden`.
 * A store is read only for a line in a note's form that names one of its ids (`mem-` the
 * workspace's, `shared-` the owner's, from `l()`): `memory-unreadable`, `bad-memory`.
 */
function editedLines(briefText: string, workspace: string, l: () => Pick<Layout, "configRoot">, open: boolean): EditedLine[] {
  const stores = new Map<string, Map<string, Entry>>();
  const entriesOf = (prefix: "mem" | "shared"): Map<string, Entry> => {
    let entries = stores.get(prefix);
    if (entries === undefined) {
      const store = prefix === "mem" ? workspaceStore(realpathSync(workspace)) : sharedStore(l());
      entries = readStore(store.dir, store.label, store.root).entries;
      stores.set(prefix, entries);
    }
    return entries;
  };
  const out: EditedLine[] = [];
  for (const [i, line] of briefText.split(/\r?\n/).entries()) {
    const id = noteForm(line);
    if (id === undefined) continue;
    const shared = id.startsWith("shared-");
    const entry = MEMORY_ID.test(id) ? entriesOf(shared ? "shared" : "mem").get(id) : undefined;
    const named = MEMORY_ID.test(id) ? id : "no entry's id";
    if (entry === undefined) out.push({ n: i + 1, id: named, line, kind: "made" });
    else if (line !== noteLine(entry)) out.push({ n: i + 1, id: named, line, kind: "edited" });
    else if (open && entry.clearance === "hidden") out.push({ n: i + 1, id: named, line, kind: "hidden" });
  }
  return out;
}

/** How many of the lines it refuses `memory-edited` names. */
const SHOWN = 10;

/**
 * Each line of `briefText` in a note's form that isn't its entry's `noteLine`, or names no entry,
 * as it stands (R169): the coordinator may drop a note line, never edit or write one
 * (`editedLines`). A line is a `\r?\n` line, returned whole.
 */
export function memoryEdited(briefText: string, workspace: string, l: Pick<Layout, "configRoot">): string[] {
  return editedLines(briefText, workspace, () => l, false).map((e) => e.line);
}

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/** Each hit as `<kind> at line <n>` (from `scanText`'s `<label>:<line>`), or `<kind> in a binary string`. */
function said(hits: Hit[]): string {
  const at = (h: Hit): string => h.where.slice(h.where.lastIndexOf(":") + 1);
  return hits.map((h) => `${h.kind} ${at(h) === "binary" ? "in a binary string" : `at line ${at(h)}`}`).join(", ");
}

/**
 * Each hit in a composed prompt as `<kind> at line <n> of <file>`, by `sources` (`promptSources`),
 * or `<kind> at line <n> of the composed prompt` for a line no file holds.
 */
function saidOfPrompt(hits: Hit[], sources: readonly string[]): string {
  return hits
    .map((h) => {
      const n = Number(h.where.slice(h.where.lastIndexOf(":") + 1));
      const from = sources[n - 1] ?? "";
      const at = from.lastIndexOf(":");
      if (at < 0) return `${h.kind} at line ${n} of the composed prompt`;
      return `${h.kind} at line ${from.slice(at + 1)} of ${from.slice(0, at)}`;
    })
    .join(", ");
}

/** `fn`'s result; a file-system error is refused as `unreadable-input`, naming `path`. */
function reading<T>(path: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw refuse("unreadable-input", `input ${path} can't be read (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
}

/** `realpath(3)` of `path`, in its on-disk case; one that can't be resolved is refused (`missing-input`). */
function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (e) {
    const why = (e as NodeJS.ErrnoException).code ?? "error";
    throw refuse("missing-input", `input ${path} can't be resolved (${why})`);
  }
}

/** The parts of `path` below `folder` (both realpathed), or undefined when it isn't `folder` or inside it. */
function partsBelow(path: string, folder: string): string[] | undefined {
  if (path === folder) return [];
  const prefix = folder === "/" ? "/" : `${folder}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length).split("/") : undefined;
}

/**
 * Where an entry of an input lies, for an open role (design §5.3): `repo`, every worker's to read;
 * `open`, a workspace place an open role may be handed (`proposals/`, or the folder of a run whose
 * role is open); `closed`, any other place of the workspace; `linked`, a file in an open place with
 * another hard link, whose other name could be anywhere in the workspace; `outside`, neither.
 */
export type Place = "repo" | "open" | "closed" | "linked" | "outside";

/**
 * The place check that `preflight` refuses an open role's inputs by (`hidden-input`), and that
 * `openInputs` judges which inputs a run keeps a copy of by (R47, as amended by the Task 19
 * review): the place of an entry, by its realpath `at` and its stat `st`.
 */
export function placeCheck(o: {
  workspace: string;
  repo: string;
  pluginRoot: string;
}): (at: string, st: Stats) => Place {
  const workspace = realpathSync.native(o.workspace);
  const repo = realpathSync.native(o.repo);
  const runs = new Map<string, boolean>();
  /**
   * True when run folder `name` may be handed to an open role: its record (`readRun`) carries the
   * folder's own id, and neither the clearance it recorded at its start nor today's role file
   * (the workspace's, then the plugin's, read for its clearance alone: `RoleRead`) says hidden. A
   * record without a clearance is judged by today's role file alone; a folder that can't be told
   * is closed.
   */
  const openRun = (name: string): boolean => {
    const known = runs.get(name);
    if (known !== undefined) return known;
    let isOpen = false;
    if (RUN_ID_FORM.test(name)) {
      try {
        const rec = readRun(join(workspace, RUNS, name));
        const recorded: unknown = rec.clearance;
        let today: string | undefined;
        try {
          today = resolveRole(rec.role, workspace, o.pluginRoot, "clearance").clearance;
        } catch {
          today = undefined;
        }
        const recordedOk = recorded === undefined ? today === "open" : recorded === "open";
        isOpen = rec.id === name && recordedOk && today !== "hidden";
      } catch {
        isOpen = false;
      }
    }
    runs.set(name, isOpen);
    return isOpen;
  };
  /** True for the workspace's places an open role may be handed. */
  const openPlace = (parts: string[]): boolean => {
    const [top, run] = parts;
    if (top === undefined) return false;
    if (foldName(top) === PROPOSALS) return true;
    return foldName(top) === RUNS && run !== undefined && openRun(run);
  };
  return (at, st) => {
    if (partsBelow(at, repo) !== undefined) return "repo";
    const inWorkspace = partsBelow(at, workspace);
    if (inWorkspace === undefined) return "outside";
    if (!openPlace(inWorkspace)) return "closed";
    if (!st.isDirectory() && st.nlink > 1) return "linked";
    return "open";
  };
}

/**
 * Every entry of the input at `path`, following links as staging's copy does, each passed to
 * `visit` with its realpath and stat; a folder in `seen` is walked once. Returns the input's real
 * path. One that can't be resolved is refused (`missing-input`), one that can't be read
 * (`unreadable-input`).
 */
function walkInput(path: string, seen: Set<string>, visit: (at: string, st: Stats) => void): string {
  const at = real(path);
  const st = reading(at, () => statSync(at));
  visit(at, st);
  if (!st.isDirectory() || seen.has(at)) return at;
  seen.add(at);
  for (const name of reading(at, () => readdirSync(at)).sort()) walkInput(join(at, name), seen, visit);
  return at;
}

/**
 * For each of `inputs`, true when an open role could have been handed it: every entry of it, links
 * followed as staging follows them, is in the repo or an open place of the workspace (`placeCheck`).
 * Only those are kept in the run's folder (R47, as amended), so a report's quotes of a hidden input
 * (a scenario, an earlier report) stay in the guard's set. One that can't be walked is false.
 */
export function openInputs(o: { inputs: string[]; workspace: string; repo: string; pluginRoot: string }): boolean[] {
  const placeOf = placeCheck(o);
  return o.inputs.map((input) => {
    let open = true;
    try {
      walkInput(input, new Set(), (at, st) => {
        const where = placeOf(at, st);
        if (where !== "repo" && where !== "open") open = false;
      });
    } catch {
      return false;
    }
    return open;
  });
}

/**
 * Refuses (65) a prompt, a brief or inputs an open role must never get, before anything is made,
 * and returns each input's real path, which staging copies from:
 * - `memory-edited`, for every role, first: a line of the brief in a note's form that isn't what
 *   `factory-memory` renders for the entry it names, or that names no entry (`memoryEdited`, read
 *   from the stores of `workspace` and of `l`, `layout()` when not given). The refusal names the
 *   first `SHOWN` lines' numbers and ids, then how many more, never their text, and the remedy: an
 *   edited rendering is removed or rendered again (`factory-memory brief --append`), a hidden
 *   entry's line in an open role's brief is rendered again for the role (`factory-memory brief
 *   --role <role>`), any other line is removed or reworded; and last, that a bracketed note id must be a whole rendered note, an id
 *   in prose written without brackets
 * - `prompt-leak`: the role's composed prompt holds hidden material (`briefPatterns`, with the
 *   brief-only phrases, `withBriefPhrases`) or a hidden role file's prose (`hiddenRoleShingles`,
 *   found as `role-text`), for an open role, as when a role file of the workspace's is marked open
 *   but holds a hidden role's text. Of those 10-word runs, only the ones `set.roleShingles` still
 *   holds count (R39): the runs the base holds, or `guard.allow` holds, are let through, as in
 *   the brief and the inputs. The refusal names each hit's file and line, by `prompt.sources`
 *   (`promptSources`)
 * - `brief-leak`: the brief holds hidden material (`briefPatterns`, with the brief-only phrases), for an open role
 * - `input-outside`: an input, or anything in one (links followed, as staging copies them), leads
 *   outside both the workspace and the repo, for every role
 * - `hidden-input`, for an open role: an input, or anything in one, is in the workspace (and not in
 *   the repo) but not in `proposals/` or the folder of a run whose role is open (`placeCheck`); or is
 *   a workspace file with another hard link (whose other name could be anywhere); or, outside the
 *   repo, holds hidden material
 * A hidden-clearance role is given what it asks for, from the workspace or the repo, and needs no
 * `set`: an open role's check throws `internal-error` without one. `pluginRoot` is the layout's,
 * where a run's role file is looked for after the workspace's.
 */
export function preflight(o: {
  role: RolePrompt;
  prompt: { text: string; sources: readonly string[] };
  briefText: string;
  inputs: string[];
  workspace: string;
  repo: string;
  pluginRoot: string;
  set?: PatternSet;
  l?: Pick<Layout, "configRoot">;
}): string[] {
  const edited = editedLines(o.briefText, o.workspace, () => o.l ?? layout(), o.role.clearance === "open");
  if (edited.length > 0) {
    const where = (es: EditedLine[]): string => es.map((e) => `line ${e.n} (${e.id})`).join(", ");
    const shown = edited.slice(0, SHOWN);
    const changed = shown.filter((e) => e.kind === "edited");
    const made = shown.filter((e) => e.kind === "made");
    const says: string[] = [];
    if (changed.length > 0) {
      const what = changed.length === 1 ? "note line at" : "note lines at";
      const why = changed.length === 1 ? "isn't what factory-memory renders for its entry" : "aren't what factory-memory renders for their entries";
      const it = changed.length === 1 ? "it" : "them";
      says.push(`the brief's ${what} ${where(changed)} ${why}: a note is dropped from a brief, never edited, so remove ${it} or render the section again with factory-memory brief --append`);
    }
    const hidden = shown.filter((e) => e.kind === "hidden");
    if (hidden.length > 0) {
      const what = hidden.length === 1 ? "note line at" : "note lines at";
      const why = hidden.length === 1 ? "is a hidden entry's" : "are hidden entries'";
      says.push(`the brief's ${what} ${where(hidden)} ${why}, which an open role never gets: render the section with factory-memory brief --role ${o.role.name}`);
    }
    if (made.length > 0) {
      const why = made.length === 1 ? "holds a note's form but is no rendered note: remove or reword it" : "hold a note's form but are no rendered notes: remove or reword them";
      says.push(`the brief's ${where(made)} ${why}`);
    }
    if (edited.length > shown.length) says.push(`and ${edited.length - shown.length} more`);
    says.push("a bracketed note id must be a whole rendered note: to name an entry in prose, write its id without brackets");
    throw refuse("memory-edited", says.join("; "));
  }
  const open = o.role.clearance === "open";
  if (open && o.set === undefined) {
    throw new FactoryError("internal-error", "preflight has no pattern set for an open role");
  }
  const set = open && o.set ? briefPatterns(o.set) : undefined;
  if (set && o.set) {
    const briefSet = withBriefPhrases(set);
    // R39: the hidden role files' runs less those the guard's set no longer holds.
    const held = o.set.roleShingles;
    const roleShingles = new Set([...hiddenRoleShingles(o.workspace, o.pluginRoot)].filter((x) => held.has(x)));
    const promptSet = { ...briefSet, roleShingles };
    const inPrompt = scanText(o.prompt.text, "prompt", promptSet);
    if (inPrompt.length > 0) {
      const where = saidOfPrompt(inPrompt, o.prompt.sources);
      throw refuse("prompt-leak", `the role's prompt holds hidden material, which an open role never gets: ${where}`);
    }
    const hits = scanText(o.briefText, "brief", briefSet);
    if (hits.length > 0) {
      throw refuse("brief-leak", `the brief holds hidden material, which an open role never gets: ${said(hits)}`);
    }
  }
  const placeOf = placeCheck(o);

  /** Checks one entry of an input: its realpath `at`, and its stat `st`. */
  const check = (at: string, st: Stats): void => {
    const where = placeOf(at, st);
    // The repo is every worker's to read.
    if (where === "repo") return;
    if (where === "outside") {
      throw refuse("input-outside", `input ${at} is outside both the workspace and the repo`);
    }
    if (!set) return;
    if (where === "closed") {
      throw refuse("hidden-input", `input ${at} is in a place of the workspace no open role is given`);
    }
    if (where === "linked") {
      throw refuse("hidden-input", `input ${at} has another hard link, which could be anywhere in the workspace`);
    }
    if (!st.isFile()) return;
    const bytes = reading(at, () => readFileSync(at));
    const hits = scanText(bytes.toString("utf8"), "input", set);
    if (bytes.includes(0) || !isUtf8(bytes)) {
      const strings = printableStrings(bytes).map((l) => l.text);
      hits.push(...scanText(strings.join("\n"), "input", set).map((h) => ({ ...h, where: "input:binary" })));
    }
    if (hits.length > 0) {
      throw refuse("hidden-input", `input ${at} holds hidden material, which an open role never gets: ${said(hits)}`);
    }
  };

  // A folder seen once, in any input, is walked once.
  const seen = new Set<string>();
  return o.inputs.map((path) => walkInput(path, seen, check));
}
