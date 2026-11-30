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
import { readRunTemp } from "./runtemp.ts";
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

/** Empties the run temp of `r`, when its engine scrubs and it is there, once its marker is shown gone. */
function scrub(r: RunRecord, project: string, worktreesRoot: string, io: RunIo): void {
  const name = r.engine ?? "claude";
  const engine = (io.engines ?? ENGINES).find((e) => e.name === name);
  const runTmp = `${r.clone}.tmp`;
  const paths = engine?.scrub({ runTmp }) ?? [];
  if (paths.length === 0 || !existsSync(runTmp)) return;
  const gone = markerGone(runMarker(project, r.id));
  if (!gone) throw refuse("run-live", `a process carries run ${r.id}'s marker`);
  const got = readRunTemp(gone, { runTmp, clone: r.clone, worktreesRoot, scrub: paths });
  for (const path of got.scrubbed) io.stdout.write(`scrubbed ${path}\n`);
  if (got.problem !== undefined) io.stderr.write(`factory-run: ${r.id}: ${got.problem}\n`);
}

/**
 * Closes run `args.close`, under the runs' lock, and returns the exit code: 0 when it is closed (or
 * already closed the same way), and a refusal (65) otherwise:
 * - `unknown-run`: no such run folder, or no folder for the replacing run
 * - `bad-run-record`: its `run.json` can't be read, or names another run
 * - `run-done`: it ended `done`, and needs no closing
 * - `run-live`: it may still live (`runMayLive`)
 * - `already-handled`: it was closed another way
 * - `workspace-unregistered`: the workspace isn't one `factory-init` made (ruling S13)
 * A dead `running` record becomes `failed`, with reason `runner-gone`. Every closed record gets
 * `handled`: `replaced-by <run-id>` or `abandoned`. Before that, the run temp of a run whose engine
 * scrubs, kept because the run ended without the reap's proof (a runner killed during the login,
 * say), is emptied (`readRunTemp`) once no process carries the run's marker, and each entry
 * removed is printed as `scrubbed <path>`.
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
    if (r.state === "done") throw refuse("run-done", `run ${r.id} ended done: there is nothing to close`);
    if (r.handled !== undefined) {
      if (r.handled === handled) return r;
      throw refuse("already-handled", `run ${r.id} is already closed as ${r.handled}`);
    }
    const live = whyRunMayLive(r, project);
    if (live !== undefined) throw refuse("run-live", live);
    scrub(r, project, l.worktreesRoot, io);
    const next: RunRecord = r.state === "running" ? { ...r, state: "failed", reason: "runner-gone" } : { ...r };
    next.handled = handled;
    writeStatus(runDir, next);
    return next;
  });
  io.stdout.write(`run ${closed.id}: ${closed.state} (${closed.reason ?? "-"}), handled: ${closed.handled ?? "-"}\n`);
  return 0;
}
