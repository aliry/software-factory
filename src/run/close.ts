import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkRegistered } from "../config/repo-record.ts";
import { loadConfig } from "../config/resolve.ts";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { ENGINES } from "../engines/index.ts";
import type { CloseArgs } from "./args.ts";
import { markerGone } from "./clone.ts";
import { whyRunMayLive } from "./control.ts";
import { runMarker } from "./profile.ts";
import { leftIn, readRunTemp, unscrubbed } from "./runtemp.ts";
import type { RunTempRead } from "./runtemp.ts";
import { withLock } from "./lock.ts";
import type { RunIo } from "./setup.ts";
import { readRun, writeStatus } from "./status.ts";
import type { RunRecord } from "./status.ts";

/*
 * `factory-run --close`: the coordinator's record that a run which didn't end `done` is dealt
 * with, so the briefing stops listing it. The ledger keeps its own entry.
 */

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/** The entries run `r`'s engine (`engine` absent is `claude`) scrubs in its run temp; none for an engine that scrubs nothing, or one not known. */
function scrubPaths(r: RunRecord, io: RunIo): string[] {
  const name = r.engine ?? "claude";
  const engine = (io.engines ?? ENGINES).find((e) => e.name === name);
  return engine?.scrub({ runTmp: `${r.clone}.tmp` }) ?? [];
}

/** True when run `r`'s engine scrubs and its run temp still holds something (`unscrubbed`). */
function toScrub(r: RunRecord, io: RunIo): boolean {
  return scrubPaths(r, io).length > 0 && unscrubbed(`${r.clone}.tmp`, r.clone);
}

/**
 * Empties the run temp of `r`, when its engine scrubs and something is left there, once its marker
 * is shown gone (`run-live` otherwise). It prints `scrubbed <path>` for each entry its engine names,
 * and `scrubbed <n> other entries of <run temp>` for the rest, whose names the worker chose. It
 * refuses `scrub-incomplete` when the scrub said a problem or left something (in the run temp, or
 * aside in the runner-only folder: `leftIn`), naming where, and each entry whose lock no stock tool
 * clears by its path in the run temp, escaped, with a command for its owner that names only a
 * folder the runner made (`readRunTemp`).
 */
function scrub(r: RunRecord, project: string, worktreesRoot: string, io: RunIo): void {
  const paths = scrubPaths(r, io);
  const runTmp = `${r.clone}.tmp`;
  if (paths.length === 0 || !unscrubbed(runTmp, r.clone)) return;
  const gone = (io.markerGone ?? markerGone)(runMarker(project, r.id));
  if (!gone) throw refuse("run-live", `a process carries run ${r.id}'s marker`);
  let got: RunTempRead;
  try {
    got = readRunTemp(gone, { runTmp, clone: r.clone, worktreesRoot, scrub: paths });
  } catch (e) {
    got = { scrubbed: [], problems: [`scrub-failed (${toFactoryError(e).code})`] };
  }
  const named = got.scrubbed.filter((path) => paths.includes(path));
  for (const path of named) io.stdout.write(`scrubbed ${path}\n`);
  const others = got.scrubbed.length - named.length;
  if (others > 0) io.stdout.write(`scrubbed ${others} other ${others === 1 ? "entry" : "entries"} of ${runTmp}\n`);
  io.faultAt?.("close-scrubbed");
  const left = leftIn(runTmp, r.clone);
  if (got.problems.length > 0 || left.length > 0) {
    const why = got.problems.length > 0 ? got.problems.join(", ") : "entries are left";
    const where = left.length > 0 ? left.join(" and ") : runTmp;
    throw refuse(
      "scrub-incomplete",
      `run ${r.id}'s scrub could not remove what is left in ${where} (${why}): nothing was recorded; close the run again once that is dealt with`,
    );
  }
}

/**
 * Closes run `args.close`, under the runs' lock, and returns the exit code: 0 when it is closed (or
 * already closed the same way), and a refusal (65) otherwise:
 * - `unknown-run`: no such run folder, or no folder for the replacing run
 * - `bad-run-record`: its `run.json` can't be read, or names another run
 * - `run-done`: it ended `done`, and its run temp holds nothing to scrub
 * - `run-live`: it may still live (`runMayLive`), or a process carries its marker at the scrub
 * - `already-handled`: it was closed another way
 * - `scrub-incomplete`: its run temp still holds something after the scrub (`scrub`); nothing is recorded
 * - `workspace-unregistered`: the workspace isn't one `factory-init` made (ruling S13)
 * A dead `running` record becomes `failed`, with reason `runner-gone`. Every closed record gets
 * `handled`: `replaced-by <run-id>` or `abandoned`. Before that, the run temp of a run whose engine
 * scrubs and which still holds something (a run that ended without the reap's proof, a runner
 * killed during the login, say) is emptied (`scrub`) once no process carries the run's marker.
 * A run already closed the same way, or one that ended `done`, has its record left as it is, and
 * its run temp scrubbed the same way when something is left there.
 */
export function closeRun(args: CloseArgs, io: RunIo): number {
  const l = layout(io.env);
  const c = loadConfig(args.workspace, l);
  checkRegistered(c.workspace, l);
  const project = c.values.get("project")?.value ?? "";
  if (project === "") throw refuse("bad-config", "project is not set");
  const runsDir = join(c.workspace, "runs");
  const runDir = join(runsDir, args.close);
  if (!existsSync(runDir)) throw refuse("unknown-run", `no run ${args.close} in runs/`);
  if (args.replacedBy !== undefined && !existsSync(join(runsDir, args.replacedBy))) {
    throw refuse("unknown-run", `no run ${args.replacedBy} in runs/ to replace it`);
  }
  const handled = args.replacedBy !== undefined ? `replaced-by ${args.replacedBy}` : "abandoned";
  const closed = withLock(runsDir, () => {
    let r: RunRecord;
    try {
      r = readRun(runDir);
    } catch (e) {
      throw refuse("bad-run-record", toFactoryError(e).message);
    }
    if (r.id !== args.close) throw refuse("bad-run-record", `runs/${args.close}/run.json names another run`);
    const done = r.state === "done";
    if (done && !toScrub(r, io)) throw refuse("run-done", `run ${r.id} ended done: there is nothing to close`);
    if (!done && r.handled !== undefined && r.handled !== handled) {
      throw refuse("already-handled", `run ${r.id} is already closed as ${r.handled}`);
    }
    const settled = done || r.handled !== undefined;
    if (settled && !toScrub(r, io)) return r;
    const live = whyRunMayLive(r, project);
    if (live !== undefined) throw refuse("run-live", live);
    scrub(r, project, l.worktreesRoot, io);
    if (settled) return r;
    const next: RunRecord = r.state === "running" ? { ...r, state: "failed", reason: "runner-gone" } : { ...r };
    next.handled = handled;
    writeStatus(runDir, next);
    return next;
  });
  io.stdout.write(`run ${closed.id}: ${closed.state} (${closed.reason ?? "-"}), handled: ${closed.handled ?? "-"}\n`);
  return 0;
}
