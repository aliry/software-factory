import { accessSync, constants, mkdirSync, opendirSync, readdirSync, realpathSync, rmdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readBounded } from "../lib/bounded-read.ts";
import { FactoryError } from "../lib/errors.ts";
import { realpathLoose } from "../lib/paths.ts";
import { ensureRunnerDir, kindAt, lstatOrNone, moveIntoRunner, removeTree, runnerDir, shellQuoted, StuckError, unlock } from "./clone.ts";
import type { EntryKind, WorkerGone } from "./clone.ts";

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

/** How far one scrub goes: `SCRUB_MAX_ENTRIES` and `SCRUB_MAX_MS` by the clock `now` (`Date.now`) unless a test sets them; `onEntry` is called before each entry of the run temp is removed. */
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

/** True for what a flag (EPERM) or an ACL or a mode (EACCES) may have stopped. */
function locked(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "EACCES";
}

/** True for the error `removeTree` stops with at its deadline. */
function stoppedAtDeadline(e: unknown): boolean {
  return e instanceof FactoryError && e.code === "remove-unfinished";
}

/** True when something is at `path`, or an ACL refuses its lstat. */
function present(path: string): boolean {
  try {
    return lstatOrNone(path) !== undefined;
  } catch {
    return true;
  }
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
function listSome(dir: string, max: number, skip: Set<string>): string[] {
  const names: string[] = [];
  if (max <= 0) return names;
  const d = opendirSync(dir);
  try {
    for (let e = d.readSync(); e !== null; e = d.readSync()) {
      if (skip.has(e.name)) continue;
      names.push(e.name);
      if (names.length >= max) break;
    }
  } finally {
    d.closeSync();
  }
  return names;
}

/** `s` quoted, every character but printable ASCII escaped (`\n`, `\u202e`): a name the worker chose is never printed raw. */
function escaped(s: string): string {
  return JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** The name of an aside the runner made in its runner-only folder: `scrub-<pid>-<ms>-<n>`, or `remove-…` (`removeClone`). */
const ASIDE_NAME = /^(scrub|remove)-\d+-\d+-\d+$/;

/**
 * The scrub's problem for an entry at `path` it can't remove (`StuckError`), in `unit`: the aside
 * the runner made in its runner-only folder `runner` and moved it into, or the run temp `tmp` it
 * can't move (`path` is `unit` then). No printed command carries a name the worker chose: the entry
 * is shown only as data (its path relative to `unit`, escaped, said to be a name to read), and the
 * command names `unit` alone, single-quoted (`shellQuoted`); none is printed for a `unit` the
 * runner didn't make, or whose path is not plain printable text.
 * - The run temp itself, a folder or a file: its ACL cleared as the owner (`/bin/chmod -N`, whose
 *   path form the scrub never runs outside the runner-only folder).
 * - Anything else (a link with an ACL of its own, which no stock tool clears, or an entry whose ACL
 *   the path form left): the scrub, as the owner, has run every stock tool it may on it, there, so
 *   the whole of `unit` needs removing as root (`/usr/bin/sudo /bin/rm -rf`, which follows no link).
 */
function stuckProblem(code: string, path: string, kind: EntryKind, unit: string, runner: string, tmp: string): string {
  const made = unit === tmp || (dirname(unit) === runner && ASIDE_NAME.test(basename(unit)));
  const asOwner = unit === tmp && (kind === "folder" || kind === "file");
  const quoted = made ? shellQuoted(unit) : undefined;
  const fix =
    quoted === undefined
      ? `no command printed: the path of that folder, ${escaped(unit)}, ${made ? "is not plain printable text" : "is not one the runner made"}; ${asOwner ? "its ACL needs clearing as the owner" : "it needs removing as root"}`
      : asOwner
        ? `needs: /bin/chmod -N ${quoted} as the owner`
        : `needs: /usr/bin/sudo /bin/rm -rf ${quoted}`;
  if (path === unit) return `scrub-failed (${code}): "." is stuck (${fix})`;
  const name = escaped(relative(unit, path));
  return `scrub-failed (${code}): the entry named ${name} (a name to read, never to run) is stuck in the folder it was moved aside into (${fix})`;
}

/** True when this process may write in the folder `dir`. */
function writable(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** What is at `path` (`kindAt`), taken for a folder when even that can't be told. */
function kindOr(path: string): EntryKind {
  try {
    return kindAt(path) ?? "folder";
  } catch {
    return "folder";
  }
}

/** How many stuck entries the scrub names; the rest it counts. */
const STUCK_SHOWN = 3;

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
 * - The run temp itself, whatever is there by then, is renamed, never followed, into the
 *   runner-only folder as `scrub-<pid>-<ms>-<round>` (`moveIntoRunner`: a flag, an ACL or a mode
 *   in the way is cleared on it alone, never through a link), and made again, empty, mode 0700.
 *   Only there, where no process of the worker's can write, are its entries unlocked and removed,
 *   one at a time, the named ones first (`removeTree`, which may then run a command that follows a
 *   link): a surviving process can swap an entry of the run temp for a link at any instant, but not
 *   one of the runner-only folder. A run temp that can't be moved is `scrub-failed (<code>)`; an
 *   entry that can't be removed is `scrub-failed (<code>)` too, and one whose lock no stock tool
 *   clears (a `StuckError`) is named, by its path relative to the run temp, escaped, as a name to
 *   read, with a command for its owner that names only the aside it is in, never a name the worker
 *   chose (`stuckProblem`): the first `STUCK_SHOWN` of them; the rest are counted. The scrub goes on to the
 *   next entry; what is left stays aside. The run temp is moved again while something came in,
 *   at most `SCRUB_ROUNDS` times; something left then with no failure said is `scrub-unfinished`.
 * - The scrub stops after `SCRUB_MAX_ENTRIES` entries or `SCRUB_MAX_MS` (`bounds`), whatever is
 *   left, even within one entry's removal or one of its steps (what is left of it stays aside);
 *   something left then is `scrub-unfinished`. A runner-only folder made for it is removed again
 *   once empty.
 *
 * The worker could read the token while it ran, and copy it anywhere it may write (S23's accepted
 * residual): the scrub can't take that back. Its job is the runner's own copy, the engine's home
 * (`config.json`, its token) and caches, and whatever else the run temp holds.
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
  let stuck = 0;
  /** The scrub's time left, in ms: one removal (`removeTree`), and each of its steps, stops there, its aside left. */
  const left = (): number => {
    const ms = maxMs - (now() - start);
    if (ms <= 0) cut = true;
    return ms;
  };
  /** True once the scrub has gone as far as it may: it stops there, `scrub-unfinished`. */
  const spent = (): boolean => (cut ||= count >= maxEntries || left() <= 0);

  const runner = runnerDir(clone);
  const made = !lstatOrNone(runner);
  /** Removes `path`, in the runner-only folder, once a run temp's (`base`): true once it is gone; what stopped it is a problem. */
  const remove = (path: string, base: string): boolean => {
    try {
      removeTree(path, runner, left);
      return true;
    } catch (e) {
      if (stoppedAtDeadline(e)) cut = true;
      else if (!(e instanceof StuckError)) problems.add(`scrub-failed (${codeOf(e)})`);
      else if (stuck++ < STUCK_SHOWN) problems.add(stuckProblem(e.code, e.path, e.kind, base, runner, tmp));
      return false;
    }
  };
  // What an earlier scrub, or a removal, moved aside and left: first, even with no run temp left.
  if (scrubs) {
    for (const name of asideLeft(runner)) {
      if (spent()) break;
      count++;
      remove(join(runner, name), join(runner, name));
    }
  }
  const st = lstatOrNone(tmp);
  if (!st) {
    if (cut) problems.add("scrub-unfinished");
    if (stuck > STUCK_SHOWN) problems.add(`scrub-failed (stuck): ${stuck - STUCK_SHOWN} more stuck entries`);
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
  /**
   * Removes the entries of `aside`, a run temp moved into the runner-only folder: the named ones
   * first, then the rest, a batch at a time, never more than is left of the bound.
   */
  const emptyAside = (aside: string): void => {
    let real = false;
    try {
      unlock(aside, runner);
      real = lstatOrNone(aside)?.isDirectory() === true;
    } catch {
      // A lock that stays on it: removed whole below, which says why.
    }
    if (!real) {
      // What was put in the run temp's place (a link, a file), or a folder that can't be opened: removed itself, never followed.
      count++;
      remove(aside, aside);
      return;
    }
    const seen = new Set<string>();
    const take = (name: string): void => {
      seen.add(name);
      count++;
      o.bounds?.onEntry?.(name);
      if (remove(join(aside, name), aside)) out.scrubbed.push(join(o.runTmp, name));
    };
    for (const name of named) {
      if (spent()) return;
      if (present(join(aside, name))) take(name);
      else seen.add(name);
    }
    while (!spent()) {
      const batch = listSome(aside, maxEntries - count, seen).sort();
      if (batch.length === 0) break;
      for (const name of batch) {
        if (spent()) return;
        take(name);
      }
    }
    if (!spent() && isEmpty(aside)) rmdirSync(aside);
  };
  /** True while the run temp holds something, or can't be listed. */
  const holds = (): boolean => {
    try {
      return !isEmpty(tmp);
    } catch {
      return true;
    }
  };
  const stamp = `${process.pid}-${Date.now()}`;
  for (let round = 0; round < SCRUB_ROUNDS && !spent() && holds(); round++) {
    const aside = join(runner, `${SCRUB_ASIDE}${stamp}-${round}`);
    try {
      ensureRunnerDir(clone);
    } catch (e) {
      problems.add(`scrub-failed (${codeOf(e)})`);
      break;
    }
    try {
      moveIntoRunner(tmp, aside);
    } catch (e) {
      // A lock on the run temp itself that no `-h` tool clears (`deny list` with `deny delete`), its
      // folder writable: named, with its remedy.
      problems.add(locked(e) && writable(dirname(tmp)) ? stuckProblem(codeOf(e), tmp, kindOr(tmp), tmp, runner, tmp) : `scrub-failed (${codeOf(e)})`);
      break;
    }
    try {
      mkdirSync(tmp, { mode: 0o700 });
    } catch (e) {
      // Something came in its place meanwhile: the next round moves it.
      problems.add(`scrub-failed (${codeOf(e)})`);
    }
    emptyAside(aside);
  }
  if (stuck > STUCK_SHOWN) problems.add(`scrub-failed (stuck): ${stuck - STUCK_SHOWN} more stuck entries`);
  const tmpLeft = present(tmp) && holds();
  const failed = [...problems].some((p) => p.startsWith("scrub-failed"));
  if ((cut && (tmpLeft || asideLeft(runner).length > 0)) || (tmpLeft && !failed)) problems.add("scrub-unfinished");
  if (made && lstatOrNone(runner)?.isDirectory() && isEmpty(runner)) rmdirSync(runner);
  return done();
}
