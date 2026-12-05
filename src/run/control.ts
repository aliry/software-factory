import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { checkRegistered, useRecordedRepo } from "../config/repo-record.ts";
import { isReservedMainBranch, loadConfig, PROJECT_NAME, reservedMainBranchMessage } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { run, runOk } from "../lib/proc.ts";
import { ROLE_NAME } from "./args.ts";
import type { LeftoversArgs, PeekArgs, StopArgs } from "./args.ts";
import { ENGINES } from "../engines/index.ts";
import type { Engine } from "../engines/engine.ts";
import { ownerGitEnv, runProcesses } from "./clone.ts";
import { peekLines, readTail } from "./peek.ts";
import { runMarker } from "./profile.ts";
import { unscrubbed as leftInRunTemp } from "./runtemp.ts";
import type { RunIo } from "./setup.ts";
import { readRun, runFolders, runnerLiveness } from "./status.ts";
import type { RunRecord } from "./status.ts";

/*
 * What the coordinator does to runs that aren't its current one: the rule for a run that may
 * still live (`runMayLive`, shared by `--close` and `factory-upgrade`), `factory-run --stop`,
 * `factory-run --peek` and `factory-run --leftovers`.
 */

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/**
 * Why run `r` may still live, or undefined when it is shown gone: a `running` record whose runner
 * isn't shown gone (`runnerLiveness`, the briefing's rule), or any record with a process that
 * carries the run's marker. A `ps` that fails counts too: the run can't be shown gone.
 */
export function whyRunMayLive(r: RunRecord, project: string): string | undefined {
  if (r.state === "running") {
    const liveness = runnerLiveness(r.pid, r.startedAt);
    if (liveness === "alive") return `run ${r.id}'s runner, pid ${r.pid}, is alive`;
    if (liveness === "unverified") {
      return `run ${r.id}'s pid ${r.pid} is alive and can't be shown to be another process`;
    }
  }
  let left: number[];
  try {
    left = runProcesses(runMarker(project, r.id));
  } catch (e) {
    return `run ${r.id} can't be shown gone: ${toFactoryError(e).code}`;
  }
  if (left.length > 0) return `${left.length} process(es) carry the run's marker`;
  return undefined;
}

/**
 * Refuses `run-live` (65) while any run of `workspace` may still live (`whyRunMayLive`): what
 * `factory-upgrade`, `factory-land`, `factory-push` and `factory-deploy` check, under the runs' lock,
 * before they change the workspace or the main checkout. A folder whose record can't be read is passed over:
 * under that lock, every run that starts has its record. `verb` says what waits, as `land`.
 */
export function refuseLiveRuns(workspace: string, project: string, verb: string): void {
  const runsDir = join(workspace, "runs");
  for (const name of runFolders(runsDir)) {
    let r: RunRecord;
    try {
      r = readRun(join(runsDir, name));
    } catch {
      continue;
    }
    const why = whyRunMayLive(r, project);
    if (why !== undefined) throw refuse("run-live", `${why}: ${verb} once no run is live (factory-run --stop stops one)`);
  }
}

/** True unless run `r` is shown gone (`whyRunMayLive`). */
export function runMayLive(r: RunRecord, project: string): boolean {
  return whyRunMayLive(r, project) !== undefined;
}

/** A setting's value; one that isn't set is refused `bad-config`. */
function setting(c: Effective, key: string): string {
  const value = c.values.get(key)?.value;
  if (value === undefined || value === "") throw refuse("bad-config", `${key} is not set`);
  return value;
}

/**
 * Run `id`'s folder and record, when its runner is shown `alive` (`runnerLiveness`); else the
 * refusals `--stop` and `--peek` share (65): `workspace-unregistered`, `unknown-run`,
 * `bad-run-record` and `run-not-live`, whose `unverified` message ends with `byHand`. Shared with
 * `--steer` (steer.ts), which also takes the workspace's settings, `c`.
 */
export function liveRun(workspace: string, id: string, io: RunIo, byHand: string): { runDir: string; r: RunRecord; c: Effective } {
  const l = layout(io.env);
  const c = loadConfig(workspace, l);
  checkRegistered(c.workspace, l);
  const runDir = join(c.workspace, "runs", id);
  if (!existsSync(runDir)) throw refuse("unknown-run", `no run ${id} in runs/`);
  let r: RunRecord;
  try {
    r = readRun(runDir);
  } catch (e) {
    throw refuse("bad-run-record", toFactoryError(e).message);
  }
  if (r.id !== id) throw refuse("bad-run-record", `runs/${id}/run.json names another run`);
  if (r.state !== "running") throw refuse("run-not-live", `run ${r.id} is ${r.state}, not running`);
  const liveness = runnerLiveness(r.pid, r.startedAt);
  if (liveness === "gone") throw refuse("run-not-live", `run ${r.id}'s runner, pid ${r.pid}, is gone`);
  if (liveness === "unverified") {
    throw refuse("run-not-live", `run ${r.id}'s pid ${r.pid} is alive and can't be shown to be its runner: ${byHand}`);
  }
  return { runDir, r, c };
}

/**
 * Stops run `args.stop` (R66): sends its runner SIGTERM, which ends the run as `stopped` (exit 4)
 * with its branch brought back, as on any signal, and returns 0. Only a runner `runnerLiveness`
 * shows `alive` is signalled, so a pid that may be another process's never is. Refusals (65):
 * - `unknown-run`: no such run folder
 * - `bad-run-record`: its `run.json` can't be read, or names another run
 * - `run-not-live`: the record isn't `running`, or its runner is gone or can't be shown to be the
 *   run's (`unverified`), which the owner stops by hand
 * - `workspace-unregistered`: the workspace isn't one `factory-init` made, so its records aren't the
 *   runner's (ruling S13)
 */
export function stopRun(args: StopArgs, io: RunIo): number {
  const { r } = liveRun(args.workspace, args.stop, io, "stop it by hand");
  try {
    process.kill(r.pid, "SIGTERM");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "error";
    throw refuse("run-not-live", `run ${r.id}'s runner, pid ${r.pid}, can't be signalled (${code})`);
  }
  io.stdout.write(`run ${r.id}: stop sent\n`);
  return 0;
}

/**
 * Prints what a live run's log shows (spec 5.6.2, S56): `run <id> <role>: last line <n> min ago`,
 * then its last five events as `peekLines` gives them, from the log's last `PEEK_TAIL` bytes; `run
 * <id> <role>: no line yet` before its log exists. Never a byte of a worker's text, command, path
 * or output. Returns 0. Refuses (65) as `--stop` does: `workspace-unregistered`, `unknown-run`,
 * `bad-run-record`, `run-not-live`; and `bad-run-record` for a log that isn't a regular file.
 */
export function peekRun(args: PeekArgs, io: RunIo): number {
  const { runDir, r } = liveRun(args.workspace, args.peek, io, "the owner checks that process by hand, and its log is not read while the run may live");
  let read: ReturnType<typeof readTail>;
  try {
    read = readTail(join(runDir, "log.jsonl"));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "not a regular file";
    throw refuse("bad-run-record", `runs/${r.id}/log.jsonl can't be read (${code})`);
  }
  const role = ROLE_NAME.test(r.role) ? r.role : "?";
  const lines = read === undefined ? ["no line yet"] : peekLines(read.tail, Date.now(), read.mtimeMs);
  const [first, ...rest] = lines;
  io.stdout.write(`${[`run ${r.id} ${role}: ${first ?? ""}`, ...rest].join("\n")}\n`);
  return 0;
}

/**
 * `clone <id> <state>[ <handled>][ unscrubbed]` for a kept clone, from its run's record, or `clone
 * <id> no-record[ unscrubbed]`. `unscrubbed` says its engine scrubs (any engine, with no record)
 * and its run temp, `<dir>/<id>.tmp`, still holds something, or `<dir>/<id>.runner` a `scrub-*` or `remove-*`
 * entry, or either can't be looked at (`unscrubbed` in runtemp.ts): a run that ended without the
 * reap's proof, or whose scrub hit a problem, which `--close` scrubs.
 */
function cloneLine(runsDir: string, dir: string, id: string, io: RunIo): string {
  const engines = io.engines ?? ENGINES;
  const unscrubbed = (named: readonly Engine[]): string => {
    const runTmp = join(dir, `${id}.tmp`);
    const scrubs = named.some((e) => e.scrub({ runTmp }).length > 0);
    return scrubs && leftInRunTemp(runTmp, join(dir, id)) ? " unscrubbed" : "";
  };
  let r: RunRecord;
  try {
    r = readRun(join(runsDir, id));
  } catch {
    return `clone ${id} no-record${unscrubbed(engines)}`;
  }
  if (r.id !== id) return `clone ${id} no-record${unscrubbed(engines)}`;
  const name = r.engine ?? "claude";
  const own = engines.filter((e) => e.name === name);
  const handled = r.handled !== undefined ? ` ${r.handled}` : "";
  return `clone ${id} ${r.state}${handled}${unscrubbed(own.length > 0 ? own : engines)}`;
}

/** A run's place in the worktrees: its clone folder, `<id>`, its runner-only folder, `<id>.runner`, or `<id>.tmp`. */
const RUN_PLACE = /^(r\d{4,})(?:\.runner|\.tmp)?$/;

/** The runs with a place in `dir` (what a kept clone leaves), once each, by number; none when there is no `dir`. */
function keptClones(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const ids = new Set(names.flatMap((name) => RUN_PLACE.exec(name)?.[1] ?? []));
  return [...ids].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

/**
 * Prints what runs left behind (R67), one per line, and removes nothing: `clone <run-id>
 * <state>[ <handled>][ unscrubbed]` for each run with a folder in `~/.factory-worktrees/<project>/`
 * (`<id>`, `<id>.runner` or `<id>.tmp`; `no-record` when its run has no readable record;
 * `unscrubbed` when its run temp still holds what its engine scrubs), then `branch
 * <name> merged|unmerged` for each `factory/*` and `spike/*` branch, against `main-branch`;
 * `leftovers: none` when there are neither. Returns 0.
 * Refuses (65) `workspace-unregistered` for a workspace `factory-init` didn't make, `bad-config` for a
 * project or `main-branch` that isn't set, a `main-branch` naming a factory branch, or one the repo lacks, `bad-repo` for a repo
 * that isn't one, and `repo-unrecorded` or `repo-mismatch` for one that isn't the repo the workspace
 * recorded, before git runs in it.
 */
export function leftovers(args: LeftoversArgs, io: RunIo): number {
  const l = layout(io.env);
  const loaded = loadConfig(args.workspace, l);
  checkRegistered(loaded.workspace, l);
  const project = setting(loaded, "project");
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `not a project name: ${project}`);
  const main = setting(loaded, "main-branch");
  if (isReservedMainBranch(main)) throw refuse("bad-config", reservedMainBranchMessage(main));
  const env = ownerGitEnv(io.env);
  // The recorded repo's path, never factory.md's string (rulings S11, S12).
  const { c, repo } = useRecordedRepo(loaded, setting(loaded, "repo"), io.env);
  if (run("git", ["-C", repo, "rev-parse", "--git-dir"], { env }).status !== 0) {
    throw refuse("bad-repo", `not a git repository: ${repo}`);
  }
  const mainRef = `refs/heads/${main}`;
  if (run("git", ["-C", repo, "rev-parse", "--verify", "--quiet", mainRef], { env }).status !== 0) {
    throw refuse("bad-config", `main-branch ${main} is not a branch of the repo`);
  }

  const runsDir = join(c.workspace, "runs");
  const places = join(l.worktreesRoot, project);
  const lines = keptClones(places).map((id) => cloneLine(runsDir, places, id, io));
  const refs = (...filter: string[]): string[] => {
    const patterns = ["refs/heads/factory", "refs/heads/spike"];
    const listed = runOk("git", ["-C", repo, "for-each-ref", "--format=%(refname)", ...filter, ...patterns], { env });
    return listed.stdout.split("\n").filter((ref) => ref !== "");
  };
  const merged = new Set(refs(`--merged=${mainRef}`));
  for (const ref of refs()) {
    lines.push(`branch ${ref.slice("refs/heads/".length)} ${merged.has(ref) ? "merged" : "unmerged"}`);
  }
  io.stdout.write(lines.length === 0 ? "leftovers: none\n" : `${lines.join("\n")}\n`);
  return 0;
}
