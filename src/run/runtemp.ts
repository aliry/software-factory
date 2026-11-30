import { readdirSync, realpathSync, renameSync, rmdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { readBounded } from "../lib/bounded-read.ts";
import { FactoryError } from "../lib/errors.ts";
import { realpathLoose } from "../lib/paths.ts";
import { runOk } from "../lib/proc.ts";
import { ensureRunnerDir, lstatOrNone, removeTree, runnerDir, unlock } from "./clone.ts";
import type { WorkerGone } from "./clone.ts";

/** The largest usage file read, in bytes: the recorded ones are a few KiB. */
export const USAGE_MAX_BYTES = 65_536;

/** How many times the scrub lists the run temp again while entries are left. */
const SCRUB_ROUNDS = 3;

/** The prefix of what the scrub moved into the runner-only folder, removed there. */
const SCRUB_ASIDE = "scrub-";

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

/** Clears the user immutable and append-only flags on an entry itself, never following it; a folder is also made 0700 (`unlock`). */
function unlockEntry(path: string): void {
  const st = lstatOrNone(path);
  if (!st) return;
  if (st.isDirectory()) unlock(path);
  else runOk("/usr/bin/chflags", ["-h", "nouchg,nouappnd", path], { env: { PATH: "/usr/bin:/bin" } });
}

/** The names of what an earlier scrub moved into the runner-only folder `runner` and left there; none when there is no such folder. */
function asideLeft(runner: string): string[] {
  const st = lstatOrNone(runner);
  if (!st?.isDirectory()) return [];
  return readdirSync(runner).filter((name) => name.startsWith(SCRUB_ASIDE));
}

/**
 * True when a run temp of an engine that scrubs still holds something: `runTmp` is there and is not
 * an empty real folder, or the clone's runner-only folder holds a `scrub-*` entry a scrub left. One
 * that can't be looked at (EACCES, ENOTDIR) counts too.
 */
export function unscrubbed(runTmp: string, clone: string): boolean {
  try {
    const st = lstatOrNone(runTmp);
    if (st && (!st.isDirectory() || readdirSync(runTmp).length > 0)) return true;
    return asideLeft(runnerDir(clone)).length > 0;
  } catch {
    return true;
  }
}

/**
 * After the reap (`gone`), the run temp's last use: reads the engine's usage file (`usageFile`,
 * a name in the run temp), then, when the engine names entries to scrub (`scrub`, its home and
 * cache: each must be an entry of the run temp itself), empties the whole run temp, those first.
 * What the worker or the login left there (a stored token, caches, the usage file) goes with it;
 * the run temp itself stays, empty. Every problem is returned, each once (`problems`).
 * - Nothing to read and nothing to scrub: nothing is done.
 * - `runTmp` must be under `worktreesRoot` and a real folder (not a link) whose realpath is itself:
 *   a run temp moved aside and replaced by a link is neither read nor scrubbed (`run-temp-replaced`).
 *   No run temp at all is nothing to do.
 * - The usage file is read with `readBounded` (no link, no FIFO, a regular file of at most
 *   `USAGE_MAX_BYTES`); one that can't be is not read (`usage-unread (<why>)`), and the scrub goes on.
 * - A `scrub` entry that isn't in the run temp scrubs nothing (`scrub-outside`).
 * - What an earlier scrub left in the clone's runner-only folder (`scrub-*`) is removed again.
 * - Each entry is unlocked (its own flags cleared, a folder made 0700), renamed, never followed,
 *   into the runner-only folder as `scrub-<pid>-<ms>-<i>`, and removed there. An entry that can't
 *   be is `scrub-failed (<code>)`, and the scrub goes on to the next; one that went meanwhile
 *   (ENOENT, or a flag change on a path that has gone) counts as removed. The run temp is listed
 *   again until it is empty, at most `SCRUB_ROUNDS` times; entries left with no failure said are
 *   `scrub-unfinished`. A runner-only folder made for it is removed again once empty.
 */
export function readRunTemp(
  _gone: WorkerGone,
  o: { runTmp: string; clone: string; worktreesRoot: string; usageFile?: string; scrub: string[] },
): RunTempRead {
  if (o.usageFile === undefined && o.scrub.length === 0) return { scrubbed: [], problems: [] };
  const root = realpathLoose(o.worktreesRoot);
  const tmp = placed(o.runTmp);
  const clone = placed(o.clone);
  if (!tmp.startsWith(`${root}${sep}`) || !clone.startsWith(`${root}${sep}`)) {
    return { scrubbed: [], problems: ["run-temp-replaced"] };
  }
  const st = lstatOrNone(tmp);
  if (!st) return { scrubbed: [], problems: [] };
  if (!st.isDirectory() || realpathSync(tmp) !== tmp) return { scrubbed: [], problems: ["run-temp-replaced"] };

  const out: RunTempRead = { scrubbed: [], problems: [] };
  const problems = new Set<string>();
  if (o.usageFile !== undefined) {
    const read = readBounded(join(tmp, o.usageFile), USAGE_MAX_BYTES);
    if ("text" in read) out.usage = read.text;
    else if (read.why !== "missing") problems.add(`usage-unread (${read.why})`);
  }
  const done = (): RunTempRead => ({ ...out, problems: [...problems] });
  if (o.scrub.length === 0) return done();
  if (o.scrub.some((path) => dirname(path) !== o.runTmp)) {
    problems.add("scrub-outside");
    return done();
  }

  const runner = runnerDir(clone);
  const made = !lstatOrNone(runner);
  for (const name of asideLeft(runner)) {
    try {
      removeTree(join(runner, name), runner);
    } catch (e) {
      problems.add(`scrub-failed (${codeOf(e)})`);
    }
  }
  const named = o.scrub.map((path) => basename(path));
  const stamp = `${process.pid}-${Date.now()}`;
  let i = 0;
  for (let round = 0; round < SCRUB_ROUNDS; round++) {
    const listed = readdirSync(tmp);
    if (listed.length === 0) break;
    const rest = listed.filter((name) => !named.includes(name)).sort();
    for (const name of [...named.filter((n) => listed.includes(n)), ...rest]) {
      const path = join(tmp, name);
      let moved = false;
      try {
        if (!lstatOrNone(path)) continue;
        ensureRunnerDir(clone);
        const aside = join(runner, `${SCRUB_ASIDE}${stamp}-${i++}`);
        unlockEntry(path);
        renameSync(path, aside);
        moved = true;
        removeTree(aside, runner);
        out.scrubbed.push(join(o.runTmp, name));
      } catch (e) {
        if (!moved && vanished(path)) continue;
        problems.add(`scrub-failed (${codeOf(e)})`);
      }
    }
  }
  if (readdirSync(tmp).length > 0 && ![...problems].some((p) => p.startsWith("scrub-failed"))) problems.add("scrub-unfinished");
  if (made && lstatOrNone(runner)?.isDirectory() && readdirSync(runner).length === 0) rmdirSync(runner);
  return done();
}
