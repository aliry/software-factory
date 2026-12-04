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
import { NOTE_LINE, noteLine } from "../memory/render.ts";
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

/**
 * A store's id in a line read as `noteForm` reads it, in any case: a store's prefix, `-` and digits,
 * as a word of its own, anywhere (so `[shared-2fa flow](…)` or `[shared-utils](…)` holds none); or
 * a store's prefix and `-` with any word after it, followed by a `·` (with any spaces between).
 */
const NOTE_ID = /(?<![\p{L}\p{N}_-])((?:mem|shared)-[0-9]+)(?![\p{L}\p{N}_])|(?<![A-Za-z0-9-])((?:mem|shared)-[A-Za-z0-9-]*)\s*·/giu;

/**
 * The tokens of a note's structure, whatever its id: an opening or closing bracket of any kind, a
 * `·`, and an owner's label (`the owner said`, `not confirmed`).
 */
const NOTE_PART = /[\p{Ps}\p{Pe}·]|the\s+owner\s+said|not\s+confirmed/giu;
/**
 * What may stand before a line's opening bracket: spaces, list, quote and table markers, emphasis,
 * an escape, a heading's `#`, quote marks, an ordered list's number and a task box (`[ ]`, `[x]`).
 */
const LEAD = /^(?:[\s\-*+>·_~`\\|#"'\p{Pi}\p{Pf}]|[0-9]+[.)]|\[[ xX]?\])*/u;
/** The breaks a `\r?\n` split leaves inside a line, after which a reader may see a line of its own. */
const BREAKS = /[\r\v\f\u0085\u2028\u2029]/u;
/** Format characters, default-ignorable code points and combining marks: dropped. */
const IGNORED = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}]/gu;
/** Every dash (`\p{Dash}`, with the minus signs and the hyphen bullet NFKC leaves), read as `-`. */
const DASHES = /[\p{Dash}\u02d7\u2043\u2796]/gu;
/** Every dot a note's `·` could be drawn with, read as `·`. */
const DOTS = /[\u0387\u16eb\u2022\u2027\u2219\u22c5\u2e31\u30fb\ua78f\uff65]/gu;

/**
 * Whether `read`, or any part of it after a break (`BREAKS`), holds a note's bracket with no id: a
 * bracket of any kind that opens it (after `LEAD`) and holds a `·` or an owner's label, as
 * `- [<id> · <label>]` does; or a bracket anywhere that holds both. A bracket within a sentence
 * holding only one of them (`(not confirmed)`, `[Notes · Export]`) is prose, not a note's form.
 */
function bracketedNote(read: string): boolean {
  for (const part of read.split(BREAKS)) {
    const lead = LEAD.exec(part)?.[0].length ?? 0;
    let depth = 0;
    let opens = false;
    let dot = false;
    let said = false;
    for (const m of part.matchAll(NOTE_PART)) {
      const token = m[0];
      if (/^\p{Ps}$/u.test(token)) {
        if (depth === 0) {
          opens = m.index === lead;
          dot = false;
          said = false;
        }
        depth += 1;
      } else if (/^\p{Pe}$/u.test(token)) depth = Math.max(0, depth - 1);
      else if (depth > 0) {
        if (token === "·") dot = true;
        else said = true;
        if (opens || (dot && said)) return true;
      }
    }
  }
  return false;
}

/**
 * Whether `line` is in a note's form, read after NFKD, with format characters, default-ignorable
 * code points and combining marks dropped, then NFKC, every dash read as `-` and every dot `DOTS`
 * lists as `·`: the first id it holds (`NOTE_ID`), lower-cased; `""` for a note's bracket with no
 * such id (`bracketedNote`); `undefined` when it is in neither. Lookalike letters in an id, with no
 * `·` and no note's bracket, are not read as one.
 */
function noteForm(line: string): string | undefined {
  const read = line.normalize("NFKD").replace(IGNORED, "").normalize("NFKC").replace(DASHES, "-").replace(DOTS, "·");
  const m = new RegExp(NOTE_ID.source, NOTE_ID.flags).exec(read);
  if (m !== null) return (m[1] ?? m[2] ?? "").toLowerCase();
  return bracketedNote(read) ? "" : undefined;
}

/** A line of the brief in a note's form that `editedLines` refuses. */
interface EditedLine {
  n: number;
  id: string;
  line: string;
  /** `edited`: a rendered note of an entry, changed; `made`: a line that is no entry's rendering. */
  kind: "edited" | "made";
}

/**
 * The lines of `briefText` in a note's form (`noteForm`), wherever they stand, that aren't byte for
 * byte what `noteLine` renders for the entry their `NOTE_LINE` id names (`edited`), or that name no
 * entry, as any other shape names none (`made`), each with its line number and id (spec 5.3.6,
 * call 10). An entry is compared whatever its state now (R169): a retired entry's line, or a stale
 * fact's, as rendered, passes. A store is read only for a line in the rendered shape that names one
 * of its ids (`mem-` the workspace's, `shared-` the owner's, from `l()`): `memory-unreadable`,
 * `bad-memory`.
 */
function editedLines(briefText: string, workspace: string, l: () => Pick<Layout, "configRoot">): EditedLine[] {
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
    const seen = noteForm(line);
    if (seen === undefined) continue;
    // Only the rendered shape, `- [<id> · `, can be a note as it stands; the id is the line's own.
    const id = NOTE_LINE.exec(line)?.[1];
    const prefix = id?.startsWith("shared-") ? "shared" : "mem";
    const entry = id !== undefined && MEMORY_ID.test(id) ? entriesOf(prefix).get(id) : undefined;
    const named = id ?? (MEMORY_ID.test(seen) ? seen : "no entry's id");
    if (entry === undefined) out.push({ n: i + 1, id: named, line, kind: "made" });
    else if (line !== noteLine(entry, prefix === "shared" ? "shared" : "local")) out.push({ n: i + 1, id: named, line, kind: "edited" });
  }
  return out;
}

/**
 * Each note-form line of `briefText` that isn't its entry's `noteLine`, or names no entry (R169):
 * the coordinator may drop a note line, never edit or write one (`editedLines`).
 */
export function memoryEdited(briefText: string, workspace: string, l: Pick<Layout, "configRoot">): string[] {
  return editedLines(briefText, workspace, () => l).map((e) => e.line);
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
 *   from the stores of `workspace` and of `l`, `layout()` when not given). The refusal names each
 *   line's number and id, never its text, and its remedy: an edited rendering is removed or rendered
 *   again (`factory-memory brief --append`), any other line is removed or reworded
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
  const edited = editedLines(o.briefText, o.workspace, () => o.l ?? layout());
  if (edited.length > 0) {
    const where = (es: EditedLine[]): string => es.map((e) => `line ${e.n} (${e.id})`).join(", ");
    const changed = edited.filter((e) => e.kind === "edited");
    const made = edited.filter((e) => e.kind === "made");
    const says: string[] = [];
    if (changed.length > 0) {
      const what = changed.length === 1 ? "note line at" : "note lines at";
      const why = changed.length === 1 ? "isn't what factory-memory renders for its entry" : "aren't what factory-memory renders for their entries";
      const it = changed.length === 1 ? "it" : "them";
      says.push(`the brief's ${what} ${where(changed)} ${why}: a note is dropped from a brief, never edited, so remove ${it} or render the section again with factory-memory brief --append`);
    }
    if (made.length > 0) {
      const why = made.length === 1 ? "holds a note's form but is no rendered note: remove or reword it" : "hold a note's form but are no rendered notes: remove or reword them";
      says.push(`the brief's ${where(made)} ${why}`);
    }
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
