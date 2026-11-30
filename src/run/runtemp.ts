import { opendirSync, readdirSync, realpathSync, renameSync, rmdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { readBounded } from "../lib/bounded-read.ts";
import { FactoryError } from "../lib/errors.ts";
import { realpathLoose } from "../lib/paths.ts";
import { clearFlagsAndAcl, ensureRunnerDir, lstatOrNone, removeTree, runnerDir, unlock } from "./clone.ts";
import type { WorkerGone } from "./clone.ts";

/** The largest usage file read, in bytes: the recorded ones are a few KiB. */
export const USAGE_MAX_BYTES = 65_536;

/** How many times the scrub lists the run temp again while entries are left. */
const SCRUB_ROUNDS = 3;

/** The most entries one scrub moves out (or removes from the runner-only folder) before it stops, `scrub-unfinished`. */
export const SCRUB_MAX_ENTRIES = 20_000;

/** The longest one scrub goes on, in ms, before it stops, `scrub-unfinished`: `--close` holds the runs' lock meanwhile. */
export const SCRUB_MAX_MS = 15_000;

/** The prefix of what the scrub moved into the runner-only folder, removed there. */
const SCRUB_ASIDE = "scrub-";

/** The prefixes of what a scrub (`scrub-`) or `removeClone` (`remove-`) moved into the runner-only folder to remove there. */
const ASIDE_PREFIXES = [SCRUB_ASIDE, "remove-"];

/** How far one scrub goes: `SCRUB_MAX_ENTRIES` and `SCRUB_MAX_MS` by the clock `now` (`Date.now`) unless a test sets them; `onEntry` is called before each entry of the run temp is moved. */
export interface ScrubBounds {
  entries?: number;
  ms?: number;
  now?: () => number;
  onEntry?: (name: string) => void;
}

/** What `readRunTemp` read and removed: the usage file's text, the run temp's entries it removed, and what went wrong (codes, each once). */
export interface RunTempRead {
  usage?: string;
  scrubbed: string[];
  problems: string[];
}

/** `path` with the folders above it realpathed and its last part as given, or "" for a path that isn't absolute and normalized. */
function placed(path: string): string {
  return isAbsolute(path) && resolve(path) === path ? join(realpathLoose(dirname(path)), basename(path)) : "";
}

/** The error's code: a FactoryError's, an errno, or `error`. */
function codeOf(e: unknown): string {
  return e instanceof FactoryError ? e.code : ((e as NodeJS.ErrnoException).code ?? "error");
}

/** True when nothing is at `path` (an lstat that fails otherwise is not that). */
function vanished(path: string): boolean {
  try {
    return lstatOrNone(path) === undefined;
  } catch {
    return false;
  }
}

/** Clears an entry's own flags and ACL, never following it; a folder is also made 0700 (`unlock`). */
function unlockEntry(path: string): void {
  const st = lstatOrNone(path);
  if (!st) return;
  if (st.isDirectory()) unlock(path);
  else clearFlagsAndAcl(path);
}

/** True for what a flag (EPERM) or an ACL or a mode (EACCES) may have stopped. */
function locked(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "EACCES";
}

/** `lstatOrNone`, and again once the entry's own flags and ACL are cleared, never following it, when an ACL refuses it (`deny readattr`, `deny readsecurity`). */
function lstatUnlocked(path: string): ReturnType<typeof lstatOrNone> {
  try {
    return lstatOrNone(path);
  } catch (e) {
    if (!locked(e)) throw e;
    clearFlagsAndAcl(path);
    return lstatOrNone(path);
  }
}

/** True for the error `removeTree` stops with at its deadline. */
function stoppedAtDeadline(e: unknown): boolean {
  return e instanceof FactoryError && e.code === "remove-unfinished";
}

/** True when the folder `dir` has no entry; reads one entry at most. */
function isEmpty(dir: string): boolean {
  const d = opendirSync(dir);
  try {
    return d.readSync() === null;
  } finally {
    d.closeSync();
  }
}

/** At most `max` names in the folder `dir`, leaving out `skip`, read one by one (never the whole folder at once). */
function listSome(dir: string, max: number, skip: string[]): string[] {
  const names: string[] = [];
  if (max <= 0) return names;
  const d = opendirSync(dir);
  try {
    for (let e = d.readSync(); e !== null; e = d.readSync()) {
      if (skip.includes(e.name)) continue;
      names.push(e.name);
      if (names.length >= max) break;
    }
  } finally {
    d.closeSync();
  }
  return names;
}

/** The names of what an earlier scrub or `removeClone` moved into the runner-only folder `runner` and left there; none when there is no such folder. */
function asideLeft(runner: string): string[] {
  const st = lstatOrNone(runner);
  if (!st?.isDirectory()) return [];
  return readdirSync(runner).filter((name) => ASIDE_PREFIXES.some((prefix) => name.startsWith(prefix)));
}

/**
 * Where a run temp of an engine that scrubs still holds something: `runTmp`, when it is there and
 * is not an empty real folder, and the clone's runner-only folder, when it holds a `scrub-*` or a
 * `remove-*` entry a scrub or `removeClone` left. One that can't be looked at (EACCES, ENOTDIR) counts too.
 */
export function leftIn(runTmp: string, clone: string): string[] {
  const out: string[] = [];
  try {
    const st = lstatOrNone(runTmp);
    if (st && (!st.isDirectory() || !isEmpty(runTmp))) out.push(runTmp);
  } catch {
    out.push(runTmp);
  }
  const runner = runnerDir(clone);
  try {
    if (asideLeft(runner).length > 0) out.push(runner);
  } catch {
    out.push(runner);
  }
  return out;
}

/** True when `leftIn` names somewhere. */
export function unscrubbed(runTmp: string, clone: string): boolean {
  return leftIn(runTmp, clone).length > 0;
}

/**
 * After the reap (`gone`), the run temp's last use: reads the engine's usage file (`usageFile`,
 * a name in the run temp), then, when the engine names entries to scrub (`scrub`, its home and
 * cache: each must be an entry of the run temp itself), empties the whole run temp, those first.
 * What the worker or the login left there (a stored token, caches, the usage file) goes with it;
 * the run temp itself stays, empty. Every problem is returned, each once (`problems`).
 * - Nothing to read and nothing to scrub: nothing is done.
 * - `runTmp` and `clone` must be under `worktreesRoot` (`run-temp-replaced` otherwise).
 * - When the engine scrubs, what an earlier scrub or `removeClone` moved into the clone's
 *   runner-only folder and left there (`scrub-*`, `remove-*`) is removed again first, even when the
 *   run temp is gone; then, when the clone is gone too, an empty runner-only folder goes as well.
 * - No run temp at all is nothing more to do. Otherwise it must be a real folder (not a link) whose
 *   realpath is itself: a run temp moved aside and replaced by a link is neither read nor scrubbed
 *   (`run-temp-replaced`).
 * - The usage file is read with `readBounded` (no link, no FIFO, a regular file of at most
 *   `USAGE_MAX_BYTES`); one that can't be is not read (`usage-unread (<why>)`), and the scrub goes on.
 * - A `scrub` entry that isn't in the run temp scrubs nothing (`scrub-outside`).
 * - Each entry is renamed, never followed, into the runner-only folder as `scrub-<pid>-<ms>-<i>`,
 *   and removed there (`removeTree`, which clears flags and ACLs below it when it must, never
 *   following a link). An entry whose lstat an ACL refuses (`deny readattr`) has its own flags and
 *   ACL cleared first. A rename refused (EPERM, EACCES) is tried again once the entry's own flags
 *   and ACL are cleared (a folder made 0700), and, once per call, the run temp's own flags and ACL. An entry that can't be moved
 *   or removed is `scrub-failed (<code>)`, and the scrub goes on to the next; one that went
 *   meanwhile (ENOENT, or a change on a path that has gone) counts as removed. The run temp is
 *   listed again (a batch at a time, never more than is left of the bound) until it is empty, at
 *   most `SCRUB_ROUNDS` times; entries left with no failure said are `scrub-unfinished`.
 * - The scrub stops after `SCRUB_MAX_ENTRIES` entries or `SCRUB_MAX_MS` (`bounds`), whatever is
 *   left, even within one entry's removal (what is left of it stays aside); something left then is
 *   `scrub-unfinished`. A runner-only folder made for it is removed
 *   again once empty.
 */
export function readRunTemp(
  _gone: WorkerGone,
  o: { runTmp: string; clone: string; worktreesRoot: string; usageFile?: string; scrub: string[]; bounds?: ScrubBounds },
): RunTempRead {
  if (o.usageFile === undefined && o.scrub.length === 0) return { scrubbed: [], problems: [] };
  const root = realpathLoose(o.worktreesRoot);
  const tmp = placed(o.runTmp);
  const clone = placed(o.clone);
  if (!tmp.startsWith(`${root}${sep}`) || !clone.startsWith(`${root}${sep}`)) {
    return { scrubbed: [], problems: ["run-temp-replaced"] };
  }

  const out: RunTempRead = { scrubbed: [], problems: [] };
  const problems = new Set<string>();
  const done = (): RunTempRead => ({ ...out, problems: [...problems] });
  const scrubs = o.scrub.length > 0 && o.scrub.every((path) => dirname(path) === o.runTmp);
  const now = o.bounds?.now ?? Date.now;
  const maxEntries = o.bounds?.entries ?? SCRUB_MAX_ENTRIES;
  const maxMs = o.bounds?.ms ?? SCRUB_MAX_MS;
  const start = now();
  let count = 0;
  let cut = false;
  /** True once the scrub has gone as far as it may: it stops there, `scrub-unfinished`. */
  const spent = (): boolean => (cut ||= count >= maxEntries || now() - start >= maxMs);
  /** True once the scrub's time is up: one removal (`removeTree`) stops there, its aside left. */
  const late = (): boolean => (cut ||= now() - start >= maxMs);

  const runner = runnerDir(clone);
  const made = !lstatOrNone(runner);
  // What an earlier scrub, or a removal, moved aside and left: first, even with no run temp left.
  if (scrubs) {
    for (const name of asideLeft(runner)) {
      if (spent()) break;
      count++;
      try {
        removeTree(join(runner, name), late);
      } catch (e) {
        if (stoppedAtDeadline(e)) break;
        problems.add(`scrub-failed (${codeOf(e)})`);
      }
    }
  }
  const st = lstatOrNone(tmp);
  if (!st) {
    if (cut) problems.add("scrub-unfinished");
    // Nothing of the run is left but an empty runner-only folder: it goes too.
    if (scrubs && !lstatOrNone(clone) && lstatOrNone(runner)?.isDirectory() && isEmpty(runner)) rmdirSync(runner);
    return done();
  }
  if (!st.isDirectory() || realpathSync(tmp) !== tmp) {
    problems.add("run-temp-replaced");
    return done();
  }

  if (o.usageFile !== undefined) {
    const read = readBounded(join(tmp, o.usageFile), USAGE_MAX_BYTES);
    if ("text" in read) out.usage = read.text;
    else if (read.why !== "missing") problems.add(`usage-unread (${read.why})`);
  }
  if (o.scrub.length === 0) return done();
  if (!scrubs) {
    problems.add("scrub-outside");
    return done();
  }

  const named = o.scrub.map((path) => basename(path));
  const stamp = `${process.pid}-${Date.now()}`;
  let i = 0;
  let runnerReady = false;
  let tmpUnlocked = false;
  /** Renames `path` to `aside`, never following it; a flag, an ACL or a mode in the way is cleared (once for the run temp itself) and the rename tried again. */
  const moveAside = (path: string, aside: string): void => {
    try {
      renameSync(path, aside);
    } catch (e) {
      if (!locked(e)) throw e;
      unlockEntry(path);
      if (!tmpUnlocked) {
        tmpUnlocked = true;
        clearFlagsAndAcl(tmp);
      }
      renameSync(path, aside);
    }
  };
  for (let round = 0; round < SCRUB_ROUNDS && !spent(); round++) {
    const present = named.filter((name) => lstatUnlocked(join(tmp, name)));
    const rest = listSome(tmp, maxEntries - count - present.length, named).sort();
    const batch = [...present, ...rest];
    if (batch.length === 0) break;
    for (const name of batch) {
      if (spent()) break;
      count++;
      const path = join(tmp, name);
      let moved = false;
      try {
        o.bounds?.onEntry?.(name);
        if (!lstatUnlocked(path)) continue;
        if (!runnerReady) {
          ensureRunnerDir(clone);
          runnerReady = true;
        }
        const aside = join(runner, `${SCRUB_ASIDE}${stamp}-${i++}`);
        moveAside(path, aside);
        moved = true;
        removeTree(aside, late);
        out.scrubbed.push(join(o.runTmp, name));
      } catch (e) {
        if (stoppedAtDeadline(e)) break;
        if (!moved && vanished(path)) continue;
        problems.add(`scrub-failed (${codeOf(e)})`);
      }
    }
  }
  const left = !isEmpty(tmp);
  const failed = [...problems].some((p) => p.startsWith("scrub-failed"));
  if ((cut && (left || asideLeft(runner).length > 0)) || (left && !failed)) problems.add("scrub-unfinished");
  if (made && lstatOrNone(runner)?.isDirectory() && isEmpty(runner)) rmdirSync(runner);
  return done();
}
