import { realpathSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import type { Effective } from "../config/resolve.ts";
import { loadPatterns } from "../guard/patterns.ts";
import type { PatternSet } from "../guard/patterns.ts";
import { scanText } from "../guard/scan.ts";
import type { HitKind } from "../guard/scan.ts";
import { FINDING_ID } from "../guard/text.ts";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import { readRegular } from "../lib/no-link.ts";
import { foldName } from "../lib/paths.ts";
import { RUN_ID_FORM } from "../run/args.ts";
import { withBriefPhrases } from "../run/preflight.ts";
import { MEMORY_ID, VALUE_CONTROL } from "./store.ts";
import type { Entry } from "./store.ts";

/*
 * An entry's clearance (spec 5.3.5, S48, My call 9): it follows the sources the coordinator names
 * in `--from` (and a fact's `--worker` run), and no flag sets it. An open body is checked, before
 * the store's lock, against the set preflight checks an open brief against (`memory-leak`).
 */

export type FromItem = { kind: "run" | "path" | "entry"; ref: string };

/** What looks like an entry id or a run id, right or not: a `--from` item of these forms is an id, never a path. */
const ID_LIKE = /^(?:(?:mem|shared)-|r\d+$)/i;

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** A path relative to the workspace or the repo: not absolute, not `~`-based, no `..` part, no control character, no `,`. */
export function relPath(what: string, p: string): string {
  if (p === "" || p.startsWith("/") || p.startsWith("~") || p.startsWith("-") || p.split("/").includes("..") || VALUE_CONTROL.test(p) || p.includes(",")) {
    throw usage(`${what} is not a relative path: ${escapeControls(p)}`);
  }
  return p;
}

/**
 * `--from`'s list: `"none"` for `none`; else each item, unique, as a run id, an entry id or a path
 * relative to `workspace` (`./` and empty parts dropped). An item that looks like an id but isn't
 * one (in any case), a path that normalises to an id or to `none`, `none` as one item of a list, a
 * path that isn't relative, or an empty list is a usage error (64).
 */
export function parseFrom(list: string, workspace: string): FromItem[] | "none" {
  if (list.trim() === "none") return "none";
  const out: FromItem[] = [];
  for (const item of list.split(",").map((s) => s.trim())) {
    let next: FromItem;
    if (MEMORY_ID.test(item)) next = { kind: "entry", ref: item };
    else if (RUN_ID_FORM.test(item)) next = { kind: "run", ref: item };
    else if (ID_LIKE.test(item)) throw usage(`--from: not an entry id or a run id: ${escapeControls(item)}`);
    else {
      relPath("a --from item", item);
      const rel = posix.normalize(item).replace(/\/+$/, "");
      // Classed again as normalised and folded, so `r0007/`, `./mem-4` or `none, none` is never stored as an open path named like an id or none.
      const folded = foldName(rel);
      if (folded === "none") throw usage("--from: none is the whole list, never one of its items or a path");
      if (ID_LIKE.test(folded)) throw usage(`--from: an id is written as the id alone: ${escapeControls(item)}`);
      // `posix.normalize` of a path with no `..` part stays under the workspace; `.` names it all.
      if (relative(workspace, join(workspace, rel)).startsWith("..")) throw usage(`a --from item is not a relative path: ${escapeControls(item)}`);
      next = { kind: "path", ref: rel === "" ? "." : rel };
    }
    if (!out.some((o) => o.kind === next.kind && o.ref === next.ref)) out.push(next);
  }
  if (out.length === 0) throw usage("--from is empty: give its items, or none");
  return out;
}

/** Run `id`'s clearance as its record says; a record that is missing, unreadable or says none is `hidden`. */
function runClearance(workspace: string, id: string): "open" | "hidden" {
  let text: string | undefined;
  try {
    text = readRegular(join(workspace, "runs", id, "run.json"), workspace, "record-unreadable");
  } catch {
    return "hidden";
  }
  if (text === undefined) return "hidden";
  try {
    const r = JSON.parse(text) as { clearance?: unknown };
    return r !== null && typeof r === "object" && r.clearance === "open" ? "open" : "hidden";
  } catch {
    return "hidden";
  }
}

/**
 * A workspace path's clearance by its parts, folded as a case-insensitive file system folds them:
 * hidden for the whole workspace, `reviews/`, `scenarios/`, the store `memory/memory.md` (which
 * holds hidden bodies; the rest of `memory/`, such as an imported preferences file, is open), `runs/`
 * itself, and a run's folder whose record is hidden.
 */
function partsClearance(workspace: string, parts: string[]): "open" | "hidden" {
  const [first, second] = parts.map(foldName);
  if (first === undefined || first === "." || first === "") return "hidden";
  if (first === "reviews" || first === "scenarios") return "hidden";
  if (first === "memory" && (second === undefined || second === "memory.md")) return "hidden";
  if (first === "runs") {
    if (second === undefined || !RUN_ID_FORM.test(second)) return "hidden";
    return runClearance(workspace, second);
  }
  return "open";
}

/** A path's clearance as named and, when it exists in the workspace, as it resolves (a link into `reviews/` is hidden). */
function pathClearance(workspace: string, ref: string): "open" | "hidden" {
  if (partsClearance(workspace, ref.split("/")) === "hidden") return "hidden";
  let real: string;
  let root: string;
  try {
    root = realpathSync(workspace);
    real = realpathSync(join(workspace, ref));
  } catch {
    return "open";
  }
  const rel = relative(root, real);
  if (rel.startsWith("..") || rel.startsWith(sep)) return "open";
  return partsClearance(workspace, rel === "" ? ["."] : rel.split(sep));
}

/**
 * The clearance of an entry from `from`, its `body`, a fact's `worker` run and `openRewriteOf`:
 * `hidden` when `from` is `none`; any item is hidden (a run whose record's `clearance` isn't `open`,
 * a path under `reviews/`, `scenarios/`, the store `memory/memory.md` or a hidden run's folder, a hidden entry or one
 * not in `entries`); an item, or the body, holds a finding id; or the `worker` run is hidden. Else
 * `open`. `openRewriteOf` names a hidden entry (an open one is `memory-kind`, 64) and makes the
 * entry `open` whatever its `from`: the one way to an open entry from hidden material, whose body
 * `leakCheck` then checks.
 */
export function clearanceOf(o: {
  from: FromItem[] | "none";
  body: string;
  worker?: string;
  openRewriteOf?: string;
  workspace: string;
  entries: Map<string, Entry>;
}): "open" | "hidden" {
  if (o.openRewriteOf !== undefined) {
    const target = o.entries.get(o.openRewriteOf);
    if (target !== undefined && target.clearance === "open") {
      throw new FactoryError("memory-kind", `${o.openRewriteOf} is open: --open-rewrite-of names a hidden entry`, 64);
    }
    return "open";
  }
  if (o.from === "none") return "hidden";
  if (FINDING_ID.test(o.body.normalize("NFKC"))) return "hidden";
  if (o.worker !== undefined && runClearance(o.workspace, o.worker) === "hidden") return "hidden";
  for (const item of o.from) {
    if (FINDING_ID.test(item.ref.normalize("NFKC"))) return "hidden";
    if (item.kind === "run" && runClearance(o.workspace, item.ref) === "hidden") return "hidden";
    if (item.kind === "entry" && o.entries.get(item.ref)?.clearance !== "open") return "hidden";
    if (item.kind === "path" && pathClearance(o.workspace, item.ref) === "hidden") return "hidden";
  }
  return "open";
}

/** What each kind of hit is, in a refusal: never the text it matched. */
const KIND_SAID: Partial<Record<HitKind, string>> = {
  "factory-folder": "a staging folder's name",
  "workspace-path": "the workspace's path",
  phrase: "a phrase an open brief never holds",
  "scenario-id": "a scenario id",
  "guard-value": "a scenario's guard value",
  "finding-id": "a finding id",
  "scenario-text": "a scenario's wording",
  "report-text": "a hidden review's or hidden memory entry's wording",
  "role-text": "a role file's wording",
};

/**
 * The set `leakCheck` checks an open entry's body against: preflight's for an open brief (spec 5.3.5
 * point 3): the guard's (`loadPatterns`, no cache written), every role file's 10-word runs kept,
 * with `BRIEF_PHRASES` added, less `guard.allow`. `memory: false` leaves the store's hidden bodies
 * out, and `workspaceRoles` stands for the workspace's role files (`loadPatterns`): 0003's import,
 * and 0003 deriving its events again beside the store it wrote, judge as the import did.
 */
export function leakSet(
  workspace: string,
  c: Effective,
  env: NodeJS.ProcessEnv,
  o: { memory?: boolean; workspaceRoles?: { drop: string[]; add: string[] } } = {},
): PatternSet {
  const roles = o.workspaceRoles === undefined ? {} : { workspaceRoles: o.workspaceRoles };
  return withBriefPhrases(loadPatterns(workspace, c, env, { writeCache: false, memory: o.memory !== false, ...roles }));
}

/**
 * Refuses an open entry's `body` that holds what an open brief may not (`memory-leak`, 65), naming
 * each hit's kind and line, never its text, against `leakSet`'s set with the store's hidden bodies.
 */
export function leakCheck(body: string, workspace: string, c: Effective, env: NodeJS.ProcessEnv): void {
  leakCheckIn(body, leakSet(workspace, c, env));
}

/** `leakCheck` against a set built already (`leakSet`), so a caller checking many bodies builds it once. */
export function leakCheckIn(body: string, set: PatternSet): void {
  const hits = scanText(body, "memory", set);
  if (hits.length === 0) return;
  const said = hits.map((h) => `${KIND_SAID[h.kind] ?? h.kind} at line ${h.where.slice(h.where.lastIndexOf(":") + 1)}`).join(", ");
  throw new FactoryError(
    "memory-leak",
    `an open entry's body holds ${said}, which an open role never gets: write it without that, or name the hidden source in --from`,
    65,
  );
}
