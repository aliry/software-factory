import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FactoryError } from "../lib/errors.ts";
import { isUtf8, printableStrings } from "../guard/patch.ts";
import type { PatternSet } from "../guard/patterns.ts";
import { scanText } from "../guard/scan.ts";
import type { Hit } from "../guard/scan.ts";
import { RUN_ID_FORM } from "./args.ts";
import { resolveRole } from "./roles.ts";
import type { RolePrompt } from "./roles.ts";
import { readRun } from "./status.ts";

/*
 * What an open role never receives (design §5.3, §7.1): the runner's check of a run's brief and
 * inputs, before the run's id is claimed, so a refused run makes nothing. A refusal names a kind,
 * a line or the coordinator's own input path, never the text it matched.
 */

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * The workspace's hidden places, by their first part, folded: what no open role is given (design
 * §5.1's coordinator-only column, less the proposals, briefs and open runs' folders a worker may
 * be handed). `runs/` is judged per run.
 */
const HIDDEN_TOP: ReadonlySet<string> = new Set([
  "scenarios",
  "reviews",
  "ledger",
  "roles",
  ".claude",
  ".git",
  "claude.md",
  "claude.local.md",
  "factory.md",
  "metrics.md",
  "preferences.md",
  "factory-changes.md",
]);

/** A name as the macOS file system compares it, a look-alike folded onto the name it imitates. */
const fold = (name: string): string => name.normalize("NFKC").toUpperCase().toLowerCase();

/**
 * The patterns a brief, or an open role's input, is checked against: the guard's, less the
 * staging folders' names and the role prompts' text, which every worker is given anyway.
 */
export function briefPatterns(set: PatternSet): PatternSet {
  return { ...set, folders: [], roleShingles: new Set() };
}

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/** Each hit as `<kind> at line <n>` (from `scanText`'s `<label>:<line>`), or `<kind> in a binary string`. */
function said(hits: Hit[]): string {
  const at = (h: Hit): string => h.where.slice(h.where.lastIndexOf(":") + 1);
  return hits.map((h) => `${h.kind} ${at(h) === "binary" ? "in a binary string" : `at line ${at(h)}`}`).join(", ");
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
 * Refuses (65) a brief or inputs an open role must never get, before anything is made:
 * - `brief-leak`: the brief holds hidden material (`briefPatterns`), for an open role
 * - `hidden-input`: an input, or a file or folder in one (links followed, as staging copies them),
 *   is in one of the workspace's hidden places (its scenarios, reviews, ledger, roles, control
 *   files, `runs/` itself, a run of a hidden-clearance role or one whose record can't be read, or
 *   the workspace itself), or, outside the repo, holds hidden material; for an open role
 * - `input-outside`: an input, or anything in one, leads outside both the workspace and the repo,
 *   for every role
 * A hidden-clearance role is given what it asks for, from the workspace or the repo.
 */
export function preflight(o: {
  role: RolePrompt;
  briefText: string;
  inputs: string[];
  workspace: string;
  repo: string;
  set: PatternSet;
}): void {
  const open = o.role.clearance === "open";
  const set = briefPatterns(o.set);
  if (open) {
    const hits = scanText(o.briefText, "brief", set);
    if (hits.length > 0) {
      throw refuse("brief-leak", `the brief holds hidden material, which an open role never gets: ${said(hits)}`);
    }
  }
  const workspace = realpathSync.native(o.workspace);
  const repo = realpathSync.native(o.repo);
  const runs = new Map<string, boolean>();
  /** True when run folder `name` is a hidden-clearance role's, or can't be told (fails closed). */
  const hiddenRun = (name: string): boolean => {
    const known = runs.get(name);
    if (known !== undefined) return known;
    let hidden = true;
    if (RUN_ID_FORM.test(name)) {
      try {
        const rec = readRun(join(workspace, "runs", name));
        hidden = resolveRole(rec.role, workspace, PLUGIN_ROOT).clearance !== "open";
      } catch {
        hidden = true;
      }
    }
    runs.set(name, hidden);
    return hidden;
  };
  const hiddenPlace = (parts: string[]): boolean => {
    const [top, second] = parts.map(fold);
    if (top === undefined) return true;
    if (HIDDEN_TOP.has(top)) return true;
    if (top !== "runs") return false;
    return second === undefined || hiddenRun(parts[1] ?? "");
  };

  /** Checks one entry of an input: its realpath `at`, and its stat `st`. */
  const check = (at: string, st: Stats): void => {
    const inWorkspace = partsBelow(at, workspace);
    if (inWorkspace === undefined && partsBelow(at, repo) === undefined) {
      throw refuse("input-outside", `input ${at} is outside both the workspace and the repo`);
    }
    if (!open) return;
    if (inWorkspace !== undefined && hiddenPlace(inWorkspace)) {
      throw refuse("hidden-input", `input ${at} is in a hidden place of the workspace, which an open role never gets`);
    }
    // The repo is every worker's to read; what else is handed over is read for hidden material.
    if (partsBelow(at, repo) !== undefined || !st.isFile()) return;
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

  const seen = new Set<string>();
  /** Every entry of an input, following links as staging's copy does; a folder seen once is walked once. */
  const walk = (path: string): void => {
    const at = real(path);
    const st = reading(at, () => statSync(at));
    check(at, st);
    if (!st.isDirectory() || seen.has(at)) return;
    seen.add(at);
    for (const name of reading(at, () => readdirSync(at)).sort()) walk(join(at, name));
  };
  for (const input of o.inputs) walk(input);
}
