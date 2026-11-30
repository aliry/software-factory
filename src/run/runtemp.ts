import { readdirSync, realpathSync, renameSync, rmdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { readBounded } from "../lib/bounded-read.ts";
import { FactoryError } from "../lib/errors.ts";
import { realpathLoose } from "../lib/paths.ts";
import { ensureRunnerDir, lstatOrNone, removeTree, runnerDir, unlock } from "./clone.ts";
import type { WorkerGone } from "./clone.ts";

/** The largest usage file read, in bytes: the recorded ones are a few KiB. */
export const USAGE_MAX_BYTES = 65_536;

/** What `readRunTemp` read and removed: the usage file's text, the run temp's entries it removed, and what went wrong (a code). */
export interface RunTempRead {
  usage?: string;
  scrubbed: string[];
  problem?: string;
}

/** `path` with the folders above it realpathed and its last part as given, or "" for a path that isn't absolute and normalized. */
function placed(path: string): string {
  return isAbsolute(path) && resolve(path) === path ? join(realpathLoose(dirname(path)), basename(path)) : "";
}

/**
 * After the reap (`gone`), the run temp's last use: reads the engine's usage file (`usageFile`,
 * a name in the run temp), then, when the engine names entries to scrub (`scrub`, its home and
 * cache: each must be an entry of the run temp itself), empties the whole run temp, those first.
 * What the worker or the login left there (a stored token, caches, the usage file) goes with it;
 * the run temp itself stays, empty.
 * - Nothing to read and nothing to scrub: nothing is done.
 * - `runTmp` must be under `worktreesRoot` and a real folder (not a link) whose realpath is itself:
 *   a run temp moved aside and replaced by a link is neither read nor scrubbed (`run-temp-replaced`).
 *   No run temp at all is nothing to do.
 * - The usage file is read with `readBounded` (no link, no FIFO, a regular file of at most
 *   `USAGE_MAX_BYTES`); one that can't be is not read (`usage-unread (<why>)`), and the scrub goes on.
 * - A `scrub` entry that isn't in the run temp scrubs nothing (`scrub-outside`).
 * - Each entry is renamed, never followed, into the clone's runner-only folder as
 *   `scrub-<pid>-<ms>-<i>`, and removed there; a failure stops the scrub (`scrub-failed (<code>)`).
 *   A runner-only folder made for it is removed again once empty.
 */
export function readRunTemp(
  _gone: WorkerGone,
  o: { runTmp: string; clone: string; worktreesRoot: string; usageFile?: string; scrub: string[] },
): RunTempRead {
  if (o.usageFile === undefined && o.scrub.length === 0) return { scrubbed: [] };
  const root = realpathLoose(o.worktreesRoot);
  const tmp = placed(o.runTmp);
  const clone = placed(o.clone);
  if (!tmp.startsWith(`${root}${sep}`) || !clone.startsWith(`${root}${sep}`)) {
    return { scrubbed: [], problem: "run-temp-replaced" };
  }
  const st = lstatOrNone(tmp);
  if (!st) return { scrubbed: [] };
  if (!st.isDirectory() || realpathSync(tmp) !== tmp) return { scrubbed: [], problem: "run-temp-replaced" };

  const out: RunTempRead = { scrubbed: [] };
  if (o.usageFile !== undefined) {
    const read = readBounded(join(tmp, o.usageFile), USAGE_MAX_BYTES);
    if ("text" in read) out.usage = read.text;
    else if (read.why !== "missing") out.problem = `usage-unread (${read.why})`;
  }
  if (o.scrub.length === 0) return out;
  if (o.scrub.some((path) => dirname(path) !== o.runTmp)) return { ...out, problem: "scrub-outside" };

  const named = o.scrub.map((path) => basename(path));
  const rest = readdirSync(tmp).filter((name) => !named.includes(name)).sort();
  const runner = runnerDir(clone);
  const made = !lstatOrNone(runner);
  const stamp = `${process.pid}-${Date.now()}`;
  try {
    [...named, ...rest].forEach((name, i) => {
      const path = join(tmp, name);
      if (!lstatOrNone(path)) return;
      ensureRunnerDir(clone);
      const aside = join(runner, `scrub-${stamp}-${i}`);
      unlock(path);
      renameSync(path, aside);
      removeTree(aside, runner);
      out.scrubbed.push(join(o.runTmp, name));
    });
  } catch (e) {
    const code = e instanceof FactoryError ? e.code : ((e as NodeJS.ErrnoException).code ?? "error");
    out.problem = `scrub-failed (${code})`;
  }
  if (made && lstatOrNone(runner)?.isDirectory() && readdirSync(runner).length === 0) rmdirSync(runner);
  return out;
}
