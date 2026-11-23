import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Effective } from "../config/resolve.ts";
import { FINDING_ID, HIDDEN_PHRASES, SCENARIO_ID, parseScenarios, shingles, tokens } from "./text.ts";

/*
 * What the guard looks for (R17), loaded from the workspace. Everything here is hidden text: it is
 * matched against, and never printed.
 */

export interface PatternSet {
  /** The workspace's path, in full and in `~/` form, as given and realpathed, lowercased. */
  paths: string[];
  /** Each a token sequence (`tokens` of the source text). */
  phrases: string[][];
  scenarioIds: string[][];
  guardValues: string[][];
  findingIds: string[][];
  /** 10-word runs of the scenarios' stories (Who, Does, Sees). */
  scenarioShingles: Set<string>;
  /** 10-word runs of the reviews' prose, outside code. */
  reportShingles: Set<string>;
  /** `guard.allow`, as joined tokens: a phrase, value or id with these tokens is let through. */
  allow: Set<string>;
}

/** A `;`-separated setting's entries, trimmed, empty ones dropped. */
function listSetting(c: Effective, key: string): string[] {
  return (c.values.get(key)?.value ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v !== "");
}

/** The regular files under `dir` named `*.md`, sorted; `recursive` descends into folders. Links are skipped. */
function markdownFiles(dir: string, recursive: boolean): string[] {
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const st = lstatSync(path);
    if (st.isDirectory() && recursive) out.push(...markdownFiles(path, true));
    else if (st.isFile() && name.endsWith(".md")) out.push(path);
  }
  return out;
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
 * A report's prose, as the pieces between its code: fenced blocks and inline code spans split it,
 * since quoted code is the repo's own (or a fix a builder may be given), not report text.
 */
function prosePieces(text: string): string[] {
  const pieces: string[] = [];
  let fence: string | undefined;
  let current: string[] = [];
  const flush = (): void => {
    if (current.length > 0) pieces.push(current.join("\n"));
    current = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(```|~~~)/.exec(line)?.[1];
    if (marker !== undefined && (fence === undefined || marker === fence)) {
      flush();
      fence = fence === undefined ? marker : undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const parts = line.split(/`[^`]*`/);
    for (const [i, part] of parts.entries()) {
      if (i > 0) flush();
      current.push(part);
    }
  }
  flush();
  return pieces;
}

/** The workspace's path forms: as given and realpathed, each also as `~/…` when under the home folder. */
function pathForms(workspace: string, c: Effective): string[] {
  const full = new Set([resolve(workspace), realpathSync(workspace), c.workspace].map((p) => p.replace(/\/+$/, "")));
  const forms = new Set<string>();
  for (const p of full) {
    if (p === "") continue;
    forms.add(p.toLowerCase());
    if (p.startsWith(`${c.home}/`)) forms.add(`~/${p.slice(c.home.length + 1)}`.toLowerCase());
  }
  return [...forms];
}

/** `set` without the shingles that occur in `text` (the promoted design and plan, R17). */
export function withoutShingles(set: PatternSet, text: string): PatternSet {
  const known = shingles(tokens(text));
  const keep = (s: Set<string>): Set<string> => new Set([...s].filter((x) => !known.has(x)));
  return { ...set, scenarioShingles: keep(set.scenarioShingles), reportShingles: keep(set.reportShingles) };
}

/**
 * The patterns of `workspace` (R17): its path; the hidden phrases with `guard.extra-phrases`, less
 * `guard.allow`; the ids, guard values and story shingles of `scenarios/*.md`; the finding ids and
 * prose shingles of `reviews/**\/*.md`. Shingles found in `baseDocsText`, or in an allowed entry,
 * are dropped.
 */
export function loadPatterns(workspace: string, c: Effective, baseDocsText: string): PatternSet {
  const allowed = listSetting(c, "guard.allow");
  const allow = new Set(allowed.map((a) => tokens(a).join(" ")).filter((a) => a !== ""));
  const set: PatternSet = {
    paths: pathForms(workspace, c),
    phrases: [],
    scenarioIds: [],
    guardValues: [],
    findingIds: [],
    scenarioShingles: new Set(),
    reportShingles: new Set(),
    allow,
  };
  for (const p of [...HIDDEN_PHRASES, ...listSetting(c, "guard.extra-phrases")]) addSeq(set.phrases, tokens(p), allow);

  for (const file of markdownFiles(join(workspace, "scenarios"), false)) {
    const text = readFileSync(file, "utf8");
    for (const id of allMatches(SCENARIO_ID, text)) addSeq(set.scenarioIds, tokens(id), allow);
    for (const s of parseScenarios(text)) {
      addSeq(set.scenarioIds, tokens(s.id), allow);
      for (const v of s.guard) addSeq(set.guardValues, tokens(v), allow);
      for (const x of shingles(tokens(`${s.who}\n${s.does}\n${s.sees}`))) set.scenarioShingles.add(x);
    }
  }
  for (const file of markdownFiles(join(workspace, "reviews"), true)) {
    const text = readFileSync(file, "utf8");
    for (const id of allMatches(FINDING_ID, text)) addSeq(set.findingIds, tokens(id), allow);
    for (const piece of prosePieces(text)) for (const x of shingles(tokens(piece))) set.reportShingles.add(x);
  }
  let out = withoutShingles(set, baseDocsText);
  for (const a of allowed) out = withoutShingles(out, a);
  return out;
}
