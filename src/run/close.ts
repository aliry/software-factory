import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../config/resolve.ts";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import type { CloseArgs } from "./args.ts";
import { runProcesses } from "./clone.ts";
import { withLock } from "./lock.ts";
import { runMarker } from "./profile.ts";
import type { RunIo } from "./setup.ts";
import { readRun, runnerLiveness, writeStatus } from "./status.ts";
import type { RunRecord } from "./status.ts";

/*
 * `factory-run --close`: the coordinator's record that a run which didn't end `done` is dealt
 * with, so the briefing stops listing it. The ledger keeps its own entry.
 */

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/**
 * Refuses (`run-live`) a run that may still live: a `running` record whose runner isn't shown
 * gone (`runnerLiveness`, the briefing's rule), or any record with a process that carries the
 * run's marker. A `ps` that fails refuses too: the run can't be shown gone.
 */
function checkGone(r: RunRecord, project: string): void {
  if (r.state === "running") {
    const liveness = runnerLiveness(r.pid, r.startedAt);
    if (liveness === "alive") throw refuse("run-live", `run ${r.id}'s runner, pid ${r.pid}, is alive`);
    if (liveness === "unverified") {
      throw refuse("run-live", `run ${r.id}'s pid ${r.pid} is alive and can't be shown to be another process`);
    }
  }
  let left: number[];
  try {
    left = runProcesses(runMarker(project, r.id));
  } catch (e) {
    throw refuse("run-live", `run ${r.id} can't be shown gone: ${toFactoryError(e).code}`);
  }
  if (left.length > 0) throw refuse("run-live", `${left.length} process(es) carry the run's marker`);
}

/**
 * Closes run `args.close`, under the runs' lock, and returns the exit code: 0 when it is closed (or
 * already closed the same way), and a refusal (65) otherwise:
 * - `unknown-run`: no such run folder, or no folder for the replacing run
 * - `bad-run-record`: its `run.json` can't be read, or names another run
 * - `run-done`: it ended `done`, and needs no closing
 * - `run-live`: it may still live (`checkGone`)
 * - `already-handled`: it was closed another way
 * A dead `running` record becomes `failed`, with reason `runner-gone`. Every closed record gets
 * `handled`: `replaced-by <run-id>` or `abandoned`.
 */
export function closeRun(args: CloseArgs, io: RunIo): number {
  const l = layout(io.env);
  const c = loadConfig(args.workspace, l);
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
    checkGone(r, project);
    const next: RunRecord = r.state === "running" ? { ...r, state: "failed", reason: "runner-gone" } : { ...r };
    next.handled = handled;
    writeStatus(runDir, next);
    return next;
  });
  io.stdout.write(`run ${closed.id}: ${closed.state} (${closed.reason ?? "-"}), handled: ${closed.handled ?? "-"}\n`);
  return 0;
}
