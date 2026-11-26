import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { RUN_ID_FORM } from "../run/args.ts";
import {
  FINDING_ID,
  HIDDEN_PHRASES,
  SCENARIO_ID,
  parseScenarios,
  readScenarios,
  shingleFinder,
  shingles,
  tokens,
} from "./text.ts";

/*
 * What the guard looks for (R17), loaded from the workspace and the plugin's role prompts.
 * Everything here is hidden text: it is matched against, and never printed.
 */

export interface PatternSet {
  /** The workspace's path, in full, `~/`, `$HOME/` and `${HOME}/` forms, as given and realpathed, lowercased. */
  paths: string[];
  /** The staging folders' names (design §5.3), lowercased: matched as text, like `paths`. */
  folders: string[];
  /** Each a token sequence (`tokens` of the source text). A phrase's last word also matches inflected. */
  phrases: string[][];
  scenarioIds: string[][];
  guardValues: string[][];
  findingIds: string[][];
  /** 10-word runs of the scenarios' stories (Who, Does, Sees). */
  scenarioShingles: Set<string>;
  /** 10-word runs of the reviews' prose, outside code blocks. */
  reportShingles: Set<string>;
  /** 10-word runs of the role prompts' prose (the plugin's and the workspace's), outside code blocks. */
  roleShingles: Set<string>;
  /** `guard.allow`, as joined tokens: a phrase, value or id with these tokens is let through. */
  allow: Set<string>;
  /**
   * Each scenario's id and guard values, as joined tokens, mapped to `scenarios/<file> <SC-id>`:
   * where a writer revises it. A value two scenarios share maps to the first.
   */
  scenarioOf: Map<string, string>;
  /**
   * Sorted and unique: the `scenarios/<file> <SC-id>` of each scenario whose id or guard value
   * `withBase` let through. It protects nothing, so the guard reports it (`scenario-in-base`).
   */
  inBase: string[];
}

/** The staging folders of a run (design §5.3): never part of the product. */
export const RUN_FOLDERS: readonly string[] = [".factory-input", ".factory-output"];

/** The plugin's own role prompts. */
const PLUGIN_ROLES = join(dirname(fileURLToPath(import.meta.url)), "../../roles");

/**
 * A report's run, from its file name's start (R48): a run id as `RUN_ID_FORM` has it, then `-`, as
 * `r0003-design-reviewer.md`. Built from `RUN_ID_FORM`'s source, so the run-id form is defined once.
 */
export const REPORT_RUN = new RegExp(`^(${RUN_ID_FORM.source.replace(/^\^/, "").replace(/\$$/, "")})-`);

/** An inline code span longer than this splits a report's prose; a shorter one is read as words. */
const LONG_SPAN = 40;

/** A `;`-separated setting's entries, trimmed, empty ones dropped. */
export function listSetting(c: Effective, key: string): string[] {
  return (c.values.get(key)?.value ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v !== "");
}

/** `stat` of `path`, following links; undefined when nothing is there (a dangling link, say). */
function statOrNone(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw e;
  }
}

/**
 * The files under `dir` named `*.md`, sorted; `recursive` descends into folders. Links are
 * followed, as `findRole` follows a role file's link (`stat`), so a linked scenario, report or
 * role file counts as the file it leads to; a dangling link is skipped, and a folder already
 * walked (by its real path) isn't walked again, so a loop of links ends.
 */
function markdownFiles(dir: string, recursive: boolean, seen = new Set<string>()): string[] {
  if (!statOrNone(dir)?.isDirectory()) return [];
  const real = realpathSync(dir);
  if (seen.has(real)) return [];
  seen.add(real);
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const st = statOrNone(path);
    if (st?.isDirectory() && recursive) out.push(...markdownFiles(path, true, seen));
    else if (st?.isFile() && name.endsWith(".md")) out.push(path);
  }
  return out;
}

/**
 * The regular files under `path`, at any depth, sorted, `path` included. Links aren't followed,
 * `path` itself included: a link, anywhere, is left out.
 */
function regularFiles(path: string): string[] {
  let st: Stats;
  try {
    st = lstatSync(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw e;
  }
  if (st.isFile()) return [path];
  if (!st.isDirectory()) return [];
  return readdirSync(path).sort().flatMap((name) => regularFiles(join(path, name)));
}

/**
 * The members of `runs` (a report's own 10-word runs) found in its run's copy of its open inputs
 * (R47, R48): `runs/<id>/input/`, when the report's file name starts with a run id (`REPORT_RUN`) and
 * that folder exists. Each regular file under it is read on its own, as `tokens` of its text.
 */
function heldByItsInputs(workspace: string, report: string, runs: ReadonlySet<string>): Set<string> {
  const held = new Set<string>();
  const id = REPORT_RUN.exec(basename(report))?.[1];
  if (id === undefined || runs.size === 0) return held;
  const files = regularFiles(join(workspace, "runs", id, "input"));
  if (files.length === 0) return held;
  const find = shingleFinder(runs);
  for (const file of files) for (const run of find(tokens(readFileSync(file, "utf8")))) held.add(run);
  return held;
}

/** Adds `seq` to `list` unless it is empty, allowed, or there already. */
function addSeq(list: string[][], seq: string[], allow: Set<string>): void {
  const key = seq.join(" ");
  if (seq.length === 0 || allow.has(key) || list.some((s) => s.join(" ") === key)) return;
  list.push(seq);
}

function allMatches(re: RegExp, text: string): string[] {
  return [...text.normalize("NFKC").matchAll(new RegExp(re.source, "g"))].map((m) => m[0]);
}

/**
 * A prompt's or report's prose, as the pieces between its code: fenced blocks, and inline code
 * spans over 40 characters, split it, since quoted code is the repo's own (or a fix a builder may
 * be given), not hidden text. A shorter span's words stay in the sentence around it. Fences are
 * read as CommonMark reads them, and fail closed: a line opens a fence only with three or more of
 * one character (a backtick fence's info string holding no backtick); only a fence of the same
 * character, at least as long, with nothing after it, closes it, so a longer fence can hold a
 * shorter one; and a fence still open at the end opens nothing: its lines are prose.
 */
export function prosePieces(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const fences = lines.map((line) => /^\s*(`{3,}|~{3,})(.*)$/.exec(line));
  // Scanning backwards, the longest closer of each character after each line: an opener with no
  // closer of its character at least as long after it never closes, so it opens nothing. One pass,
  // so a report of many unclosed openers costs no more than its length.
  const closes = new Array<boolean>(lines.length).fill(false);
  const longest: Record<string, number> = { "`": 0, "~": 0 };
  for (let i = lines.length - 1; i >= 0; i--) {
    const marker = fences[i]?.[1];
    if (marker === undefined) continue;
    const char = marker[0] ?? "`";
    closes[i] = (longest[char] ?? 0) >= marker.length;
    if ((fences[i]?.[2] ?? "").trim() === "") longest[char] = Math.max(longest[char] ?? 0, marker.length);
  }
  const pieces: string[] = [];
  let fence: string | undefined;
  let current: string[] = [];
  const flush = (): void => {
    if (current.length > 0) pieces.push(current.join("\n"));
    current = [];
  };
  for (const [i, line] of lines.entries()) {
    const marker = fences[i]?.[1];
    const rest = fences[i]?.[2] ?? "";
    if (fence !== undefined) {
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length && rest.trim() === "") {
        fence = undefined;
      }
      continue;
    }
    if (marker !== undefined && closes[i] && !(marker[0] === "`" && rest.includes("`"))) {
      flush();
      fence = marker;
      continue;
    }
    let left = line;
    for (const span of line.matchAll(/`([^`]*)`/g)) {
      if ((span[1] ?? "").length <= LONG_SPAN) continue;
      const at = left.indexOf(span[0]);
      current.push(left.slice(0, at));
      flush();
      left = left.slice(at + span[0].length);
    }
    current.push(left);
  }
  flush();
  return pieces;
}

/**
 * The workspace's path forms, lowercased: as given and realpathed, each also as `~/…`, `$HOME/…`
 * and `${HOME}/…` when under the home folder.
 */
function pathForms(workspace: string, c: Effective): string[] {
  const full = new Set([resolve(workspace), realpathSync(workspace), c.workspace].map((p) => p.replace(/\/+$/, "")));
  const forms = new Set<string>();
  for (const p of full) {
    if (p === "") continue;
    forms.add(p.toLowerCase());
    if (!p.startsWith(`${c.home}/`)) continue;
    const rest = p.slice(c.home.length + 1);
    for (const home of ["~", "$HOME", "${HOME}"]) forms.add(`${home}/${rest}`.toLowerCase());
  }
  return [...forms];
}

/**
 * Refuses a scenario file the parser can't fully read (R16): one with no `## SC-…` section (its
 * ids in another form, say), a `##` to `####` heading that isn't a scenario's, a field line outside
 * every section, a section without Who, Does, Sees or a Guard value, or a guard value that gives
 * no tokens (`tokens`: no ASCII letter or digit, even after NFKC, as `Щука Ёжик`). Otherwise its
 * guard values and story text would drop out of the guard without a word. The message names the
 * file and counts, never the text.
 */
function checkScenarioFormat(file: string, text: string): void {
  const { scenarios, stray, otherHeadings } = readScenarios(text);
  const name = `scenarios/${basename(file)}`;
  if (scenarios.length === 0) {
    throw new FactoryError("scenario-format", `${name} has no "## SC-…" section`, 65);
  }
  if (otherHeadings > 0) {
    const what = `${otherHeadings} heading(s) that aren't "## SC-…"`;
    throw new FactoryError("scenario-format", `${name}: ${what}`, 65);
  }
  if (stray > 0) {
    throw new FactoryError("scenario-format", `${name}: ${stray} field line(s) outside a "## SC-…" section`, 65);
  }
  const short = scenarios.filter((s) => s.who === "" || s.does === "" || s.sees === "" || s.guard.length === 0);
  if (short.length > 0) {
    const what = `${short.length} of ${scenarios.length} scenario(s) lack Who, Does, Sees or a Guard value`;
    throw new FactoryError("scenario-format", `${name}: ${what}`, 65);
  }
  const blank = scenarios.flatMap((s) => s.guard).filter((v) => tokens(v).length === 0).length;
  if (blank > 0) {
    const what = `${blank} guard value(s) that give no pattern: no ASCII letter or digit to match`;
    throw new FactoryError("scenario-format", `${name}: ${what}`, 65);
  }
}

/** `set` without the shingles that occur in `text` (an allowed entry). */
export function withoutShingles(set: PatternSet, text: string): PatternSet {
  const known = shingles(tokens(text));
  const keep = (s: Set<string>): Set<string> => new Set([...s].filter((x) => !known.has(x)));
  return {
    ...set,
    scenarioShingles: keep(set.scenarioShingles),
    reportShingles: keep(set.reportShingles),
    roleShingles: keep(set.roleShingles),
  };
}

/**
 * The patterns of `workspace` (R17, and the controller's rulings on the guard's first review):
 * - its path, and the staging folders' names
 * - the hidden phrases with `guard.extra-phrases`, less `guard.allow`
 * - the ids, guard values and story shingles of `scenarios/*.md`, each of which must parse
 *   (`scenario-format`, exit 65)
 * - the finding ids and prose shingles of `reviews/**\/*.md`. A report filed as `<run-id>-<role>.md`
 *   whose run kept a copy of its inputs (`runs/<id>/input/`) adds only the shingles that copy
 *   doesn't hold, since what its reviewer was handed isn't its own (R48). The copy holds only the
 *   inputs an open role could have been handed (R47, as amended), so a quote of a scenario or an
 *   earlier report still counts. They are dropped per report, before its shingles join the set, so
 *   a report that holds the same words itself still adds them. Finding ids are unchanged: every
 *   report adds all of its own.
 * - the prose shingles of the role prompts: the plugin's `roles/` and the workspace's
 *
 * Shingles found in an allowed entry are dropped. What a base holds is let through by `withBase`.
 */
export function loadPatterns(workspace: string, c: Effective): PatternSet {
  const allowed = listSetting(c, "guard.allow");
  const allow = new Set(allowed.map((a) => tokens(a).join(" ")).filter((a) => a !== ""));
  const set: PatternSet = {
    paths: pathForms(workspace, c),
    folders: [...RUN_FOLDERS],
    phrases: [],
    scenarioIds: [],
    guardValues: [],
    findingIds: [],
    scenarioShingles: new Set(),
    reportShingles: new Set(),
    roleShingles: new Set(),
    allow,
    scenarioOf: new Map(),
    inBase: [],
  };
  for (const p of [...HIDDEN_PHRASES, ...listSetting(c, "guard.extra-phrases")]) addSeq(set.phrases, tokens(p), allow);

  for (const file of markdownFiles(join(workspace, "scenarios"), false)) {
    const text = readFileSync(file, "utf8");
    checkScenarioFormat(file, text);
    for (const id of allMatches(SCENARIO_ID, text)) addSeq(set.scenarioIds, tokens(id), allow);
    for (const s of parseScenarios(text)) {
      const where = `scenarios/${basename(file)} ${s.id}`;
      for (const key of [s.id, ...s.guard].map((v) => tokens(v).join(" "))) {
        if (!set.scenarioOf.has(key)) set.scenarioOf.set(key, where);
      }
      addSeq(set.scenarioIds, tokens(s.id), allow);
      for (const v of s.guard) addSeq(set.guardValues, tokens(v), allow);
      for (const x of shingles(tokens(`${s.who}\n${s.does}\n${s.sees}`))) set.scenarioShingles.add(x);
    }
  }
  for (const file of markdownFiles(join(workspace, "reviews"), true)) {
    const text = readFileSync(file, "utf8");
    for (const id of allMatches(FINDING_ID, text)) addSeq(set.findingIds, tokens(id), allow);
    const own = new Set<string>();
    for (const piece of prosePieces(text)) for (const x of shingles(tokens(piece))) own.add(x);
    const given = heldByItsInputs(workspace, file, own);
    for (const x of own) if (!given.has(x)) set.reportShingles.add(x);
  }
  for (const file of [...markdownFiles(PLUGIN_ROLES, true), ...markdownFiles(join(workspace, "roles"), true)]) {
    const text = readFileSync(file, "utf8");
    for (const piece of prosePieces(text)) for (const x of shingles(tokens(piece))) set.roleShingles.add(x);
  }
  let out = set;
  for (const a of allowed) out = withoutShingles(out, a);
  return out;
}
