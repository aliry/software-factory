import { randomUUID } from "node:crypto";
import type { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";
import { readWaivers, waivedSet, waiverFloor } from "../bar/waivers.ts";
import { checkRegistered, recordedProject, useRecordedRepo } from "../config/repo-record.ts";
import {
  ALLOWED_MODEL,
  EFFORTS,
  FABLE_FALLBACK_EFFORT,
  FABLE_FALLBACK_MODEL,
  FABLE_MODEL,
  fableImplements,
  fableUnavailable,
  floorOf,
  honouredCap,
  knownRoles,
  loadConfig,
  meetsFloor,
  modelRank,
  parallelMode,
  roleConfig,
  tableAdvice,
  validate,
} from "../config/resolve.ts";
import { roleBudget, roleStall, roleTimeout } from "../config/resolve.ts";
import type { Budget, CapKey, Effective, Effort, Floor } from "../config/resolve.ts";
import type { ClaudeAccountIo } from "../engines/claude.ts";
import { engineNamed, ENGINES, profileRules } from "../engines/index.ts";
import type { Engine, EngineRun } from "../engines/engine.ts";
import { baseText, withBase } from "../guard/scan.ts";
import { loadPatterns } from "../guard/patterns.ts";
import type { PatternSet } from "../guard/patterns.ts";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { pinnedGit } from "../lib/pinned-git.ts";
import { run, runOk } from "../lib/proc.ts";
import { checkUpgradeState } from "../upgrade/state.ts";
import { ownCommitsByRun, readRecords } from "../work/records.ts";
import type { RunArgs } from "./args.ts";
import {
  checkBaseTree,
  checkInputs,
  checkRepo,
  createClone,
  keepInputs,
  ownerGitEnv,
  runnerDir,
  stageInputs,
} from "./clone.ts";
import type { WorkerGone } from "./clone.ts";
import { whyRunMayLive } from "./control.ts";
import { workerPathOf, workerSpawnEnv } from "./env.ts";
import { runMarker, sandboxProfile } from "./profile.ts";
import { decide, READING_CAP_MS } from "./reserve.ts";
import type { PlanReserve, ReadingIo } from "./reserve.ts";
import type { SandboxPaths } from "./profile.ts";
import { snapshot, WORKER_CONFIG_LIMIT } from "./integrity.ts";
import type { Snapshot, WorkersFolder } from "./integrity.ts";
import { openInputs, preflight } from "./preflight.ts";
import { KINDS, builderRoles, committing, composePrompt, promptSources, resolveRole } from "./roles.ts";
import type { RoleKind, RolePrompt } from "./roles.ts";
import { allocateRunId, liveRuns } from "./status.ts";
import { steerableRun } from "./steer.ts";
import type { RunRecord } from "./status.ts";

/*
 * Steps 1-7 of a run: the settings, the role, the base, the brief and the inputs (`prepare`), and
 * the run's places (`checkPlaces`), all before anything is made; the dry run's plan; then the
 * run's id, its places and its clone.
 */

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/**
 * The run folder's files that hold the sandbox profiles, passed to `sandbox-exec -f`: the worker's,
 * and the steps' that bring its branch back. By file, the profile's paths stay off the process
 * listing's command lines; the run folder is in the workspace, which every profile denies, so no
 * sandboxed process can change one, and they stay there for a later look.
 */
export const PROFILE_FILE = "profile.sb";
export const STEPS_PROFILE_FILE = "steps.sb";
export const LOGIN_PROFILE_FILE = "login.sb";

/**
 * Writes `profile` to `name` in the run folder, as a new file (one already there is refused, a
 * link included), and returns its path: what follows `sandbox-exec -f`.
 */
export function writeProfile(runDir: string, name: string, profile: string): string {
  const file = join(runDir, name);
  writeFileSync(file, profile, { flag: "wx" });
  return file;
}

export interface RunIo {
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdout: Writable;
  stderr: Writable;
  /** How long a minute of the time cap lasts, in ms: 60,000 unless a test sets it (R65). */
  minuteMs?: number;
  /** The engines the run knows of (its settings check, its engine, its sandbox): `ENGINES` unless a test sets it (R98). */
  engines?: readonly Engine[];
  /** How long the engine's login step before the worker may take, in ms: 60,000 unless a test sets it. */
  loginTimeoutMs?: number;
  /** What starts the login step: `child_process.spawn` unless a test sets it. */
  loginSpawn?: typeof spawn;
  /** What shows no process carries a run's marker before `--close` scrubs its run temp: `markerGone` unless a test sets it. */
  markerGone?: (runId: string) => WorkerGone | undefined;
  /**
   * Called at points of a run, so a test can make a fault happen there (by throwing, or by changing
   * a file): `login-reaped`, once the login step's reap gave its proof, `worker-exited`, once the
   * worker has exited, before its reap, and `close-scrubbed`, once `--close`'s scrub has run, before
   * its last look. Nothing unless a test sets it.
   */
  faultAt?: (at: "login-reaped" | "worker-exited" | "close-scrubbed") => void;
  /** The reserve's clock, in ms since the epoch: `Date.now` unless a test sets it. */
  nowMs?: () => number;
  /** What the reserve's sharing check (`sharesCoordinator`) runs `claude auth status` with: `spawnSync`'s unless a test sets it. */
  accountIo?: ClaudeAccountIo;
  /** How long the reserve's reading run may take, in ms: `READING_CAP_MS` unless a test sets it. */
  readingCapMs?: number;
  /** How often a steerable run's relay looks in its steer folder, in ms: `STEER_LOOK_MS` unless a test sets it. */
  steerLookMs?: number;
  /** How long `--steer` waits for the runner's mark, in ms: `STEER_WAIT_MS` unless a test sets it. */
  steerWaitMs?: number;
}

/** Everything a run needs, settled before anything is made. */
export interface Plan {
  l: Layout;
  project: string;
  repo: string;
  workspace: string;
  runsDir: string;
  role: RolePrompt;
  /** The factory's name for the model sent (`opus`, say), after the Fable rule. */
  model: string;
  /** The effort sent, after the Fable rule. */
  effort: Effort;
  /** The worker's CLI: the role's engine. */
  engine: Engine;
  /** The engine's own id for `model` (`modelId`): what the worker gets. */
  engineModel: string;
  /** True when the Fable rule moved the run to Opus at `xhigh` (spec 7). */
  fableFallback: boolean;
  /** The worker's session id, made for this run. */
  sessionId: string;
  /** The run's time cap in minutes (`roleTimeout`, spec 5.1). */
  timeoutMinutes: number;
  /** The run's stall limit and its source (`roleStall`, spec 5.6.2); the record holds it only where `engine.stallMeaningful`. */
  stall: { minutes: number; from: string };
  /** The run's budget (`roleBudget`, spec 5.6.3), the meter stops the run at; undefined when none is set. */
  budget: Budget | undefined;
  /** The base commit's full id. */
  base: string;
  /** The run's milestone, work and task: as given, or, for a continue, the old run's (`continueFrom`). */
  milestone?: string;
  work?: string;
  task?: string;
  /** For a continue (`--continues`): the old run, and whether the base is its head or its base. */
  continues?: { from: string; took: "head" | "base" };
  brief: string;
  prompt: string;
  /** The guard's patterns an open role's brief was checked against, which its steers are too (spec 5.6.4); none for a hidden role. */
  set?: PatternSet;
  /** As given (absolute): staged under their basenames. */
  inputs: string[];
  /** Their real paths, as `preflight` checked them: what staging copies. */
  inputSources: string[];
  /**
   * Those of `inputs` an open role could have been handed (`openInputs`): the ones the run folder
   * keeps a copy of (R47, as amended). A hidden input isn't kept, so a report's quotes of it count.
   */
  keptInputs: string[];
  codeRoot: string;
  extraWritable: string[];
  extraDenyRead: string[];
  /**
   * The role's class under R20's caps (`parallel.builders` or `parallel.checks`), the cap the runner
   * honours (`capFor`), and, when the hold under `off` or the clamp under `auto` lowered it, why.
   */
  cap: { key: CapKey; max: number; why?: string };
  /** The engine's workers' folder, and what workers can write, for the integrity check; undefined when it has none. */
  workers: WorkersFolder | undefined;
  /** The main checkout and the workspace's control files, before anything is made (step 5). */
  before: Snapshot;
  /** The coordinator's reserve (spec 5.6.7), for a role on the engine sharing its subscription: its line, the move, what the claim writes. */
  reserve?: PlanReserve;
}

/**
 * R20, by the role file's `kind` and `commits` (`committing`): a committing role (the builder, the
 * stand-in builder, a project's own builder) counts under `parallel.builders`; every other role
 * under `parallel.checks`.
 */
const capKey = (role: { kind: RoleKind; commits: boolean }): CapKey =>
  committing(role) ? "parallel.builders" : "parallel.checks";

/**
 * The cap a run of `role` is held to (spec 6.1): `honouredCap`'s (under `auto`, clamped to the
 * owner's ceiling), and under `off` a committing run's is at most 1, whatever `parallel.builders`
 * says. `why`, for the refusal, only when the hold or the clamp lowered the number.
 */
function capFor(c: Effective, role: { kind: RoleKind; commits: boolean }): Plan["cap"] {
  const key = capKey(role);
  const honoured = honouredCap(c, key);
  // `validate` refused a cap that isn't 1 to 9 already; should one get here, no run starts under it.
  if (!Number.isInteger(honoured.value)) throw refuse("bad-config", `${key} is not 1 to 9`);
  const set = c.values.get(key)?.value ?? "";
  if (parallelMode(c) === "off" && key === "parallel.builders" && honoured.value > 1) {
    return { key, max: 1, why: "(parallel.mode is off)" };
  }
  if (honoured.clamped) {
    const to = honoured.source === "profile" ? "the owner's profile" : "the defaults";
    return { key, max: honoured.value, why: `(clamped from ${set} to ${to})` };
  }
  return { key, max: honoured.value };
}

/**
 * The caps a live run counts under: its recorded kind's and commits'; for a record without a kind
 * (an older run), the role file's today, unless the record says it commits; and when that can't be
 * told either, or the record holds a kind that isn't a role kind or a `commits` that isn't true or
 * false (hand-edited or corrupt), every cap, so the check fails closed.
 */
function capsOf(r: RunRecord, workspace: string, pluginRoot: string): CapKey[] {
  const both: CapKey[] = ["parallel.builders", "parallel.checks"];
  if ((r.kind !== undefined && !KINDS.includes(r.kind)) || (r.commits !== undefined && typeof r.commits !== "boolean")) return both;
  if (r.kind !== undefined) return [capKey({ kind: r.kind, commits: r.commits === true })];
  if (r.commits === true) return ["parallel.builders"];
  try {
    return [capKey(resolveRole(r.role, workspace, pluginRoot))];
  } catch {
    return both;
  }
}

/** A record's task as the coordinator names it: `T5`, `F1`, `suite`, or `no task`. */
const taskName = (task: string | undefined): string =>
  task === undefined ? "no task" : /^\d+$/.test(task) ? `T${task}` : task;

/**
 * `sibling-base` (65, spec 6.4, S31, call 19): a run of `task` whose base, the sha `--base`
 * resolved to, is the recorded `head`, or one of the own commits (`ownCommitsByRun`), of a run
 * whose record names another task: another `work`, another `task`, or none. By the sha, never the
 * spelling, so `factory/r0057~0`, `refs/heads/…`, an abbreviation and `~1` are all caught. Every
 * record is read and checked (`readRecords`) before any of it reaches git. The message names the
 * run and its task, never the base as given.
 */
function checkSiblingBase(
  args: RunArgs,
  task: string,
  runsDir: string,
  repo: string,
  env: NodeJS.ProcessEnv,
  sha: string,
): void {
  const records = readRecords(runsDir);
  const own = ownCommitsByRun(pinnedGit(repo, env), repo, runsDir, records);
  for (const r of records) {
    if (r.work === args.work && r.task === task) continue;
    const what = r.head === sha ? "the head" : own.get(sha) === r.id ? "an own commit" : undefined;
    if (what === undefined) continue;
    const whose = `${r.id} (${taskName(r.task)}${r.work === undefined ? "" : ` of ${r.work}`})`;
    const why = `the base ${sha.slice(0, 7)} is ${what} of ${whose}, another task's run: a run of ${taskName(task)} starts from its own task's runs or the work branch`;
    throw refuse("sibling-base", why);
  }
}

/** Where one run's things go. */
export interface Placed {
  id: string;
  runDir: string;
  clone: string;
  runTmp: string;
  branch: string;
  marker: string;
}

export function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

function setting(c: Effective, key: string): string {
  const value = c.values.get(key)?.value;
  if (value === undefined || value === "") throw refuse("bad-config", `${key} is not set`);
  return value;
}

function paths(c: Effective, key: string): string[] {
  return (c.values.get(key)?.value ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");
}

/** The first `CLAUDE.md` or `CLAUDE.local.md` in `folder` or a folder above it (R24). */
function ancestorClaudeMd(folder: string): string | undefined {
  for (let d = folder; ; d = dirname(d)) {
    for (const name of ["CLAUDE.md", "CLAUDE.local.md"]) if (existsSync(join(d, name))) return join(d, name);
    if (dirname(d) === d) return undefined;
  }
}

/** A file's text; a file that can't be read (a folder, say) is refused with `code` (65). */
function readText(path: string, code: string, what: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    throw refuse(code, `${what} can't be read (${(e as NodeJS.ErrnoException).code ?? "error"}): ${path}`);
  }
}

/**
 * The model and effort a run sends, by the Fable rule (spec 7). The asked model is `--model`, else
 * the role's resolved one: it must be of the floor (`model-below-floor`), and never Fable's on a
 * builder (`fable-implements`). When it is Fable's and the engine has no Fable
 * (`engines.<engine>.fable: none`), or no `--model` was given and the settings already moved the
 * role, the run is Opus at `xhigh`, `--effort` set aside, with a note on stderr. Else the effort is
 * `--effort`, else the role's.
 */
export function withFableRule(
  c: Effective,
  args: RunArgs,
  rc: { model: string; effort: Effort; fableFallback: boolean },
  engine: Engine,
  builders: readonly string[],
  io: RunIo,
): { model: string; effort: Effort; fableFallback: boolean } {
  const asked = args.model ?? rc.model;
  if (!ALLOWED_MODEL.test(asked)) throw refuse("model-below-floor", `model ${asked} is below the floor`);
  if (fableImplements(args.role, asked, builders)) {
    throw refuse("fable-implements", `model ${asked} on ${args.role}, a role of kind builder: Fable never implements`);
  }
  const noFable = fableUnavailable(c.values, engine.name, asked);
  if (!noFable && (args.model !== undefined || !rc.fableFallback)) {
    return { model: asked, effort: args.effort ?? rc.effort, fableFallback: false };
  }
  const aside = args.effort !== undefined ? `, --effort ${args.effort} set aside` : "";
  const to = `${FABLE_FALLBACK_MODEL} at ${FABLE_FALLBACK_EFFORT}`;
  io.stderr.write(`factory-run: fable is unavailable on ${engine.name}: ${to}${aside}\n`);
  return { model: noFable ? FABLE_FALLBACK_MODEL : asked, effort: FABLE_FALLBACK_EFFORT, fableFallback: true };
}

/**
 * Refuses `below-bar` (65) a library role's run whose model and effort, after the Fable rule, fall
 * below its floor (`floorOf`, the plugin's defaults' base lines), lowered only by the waivers of the
 * run's `--work`, read under the project the workspace records (`recordedProject`; none recorded or
 * no `--work`, none read). A custom role has no floor. The waivers' own refusals are `bad-waiver`
 * and `waiver-unreadable` (65).
 */
function checkBar(c: Effective, args: RunArgs, l: Layout, env: NodeJS.ProcessEnv, model: string, effort: Effort): void {
  const base = floorOf(c.layers.defaults, args.role);
  if (base === undefined) return;
  const project = args.work === undefined ? undefined : recordedProject(c.workspace, env);
  const events = project === undefined || args.work === undefined ? [] : readWaivers(l, project, args.work);
  const floor = waiverFloor(waivedSet(events), args.role, base);
  if (meetsFloor(model, effort, floor)) return;
  throw refuse("below-bar", `${args.role} at ${belowWhat(model, effort, floor)}; only the owner can lower it, for one work`);
}

/** What falls short of `floor`, and the floor it falls short of: the effort alone, the model alone, or the pair. */
function belowWhat(model: string, effort: Effort, floor: Floor): string {
  const rank = modelRank(model) ?? -1;
  const floorRank = modelRank(floor.model) ?? 0;
  const opusOnFable = FABLE_MODEL.test(floor.model) && rank === modelRank("opus");
  const modelLow = rank < floorRank && !opusOnFable;
  const effortLow = EFFORTS.indexOf(effort) < EFFORTS.indexOf(floor.effort);
  if (!modelLow && !opusOnFable) return `${effort} is below its floor, ${floor.effort}`;
  if (modelLow && !effortLow) return `${model} is below its floor, ${floor.model}`;
  return `${model} at ${effort} is below its floor, ${floor.model} at ${floor.effort}`;
}

/**
 * The engine's own id for `model` (`modelId`): none is `model-unmapped`, one outside the model's
 * floor is `model-below-floor`, and one whose verified efforts (`effortsFor`) lack `effort` is
 * `effort-unsupported`. A settings line's fault was reported first, as `bad-config` (`validate`);
 * these are `--model`'s and `--effort`'s.
 */
export function mappedModel(c: Effective, engine: Engine, model: string, effort: Effort): string {
  const id = engine.modelId(c, model);
  if (id === undefined) {
    const advice = tableAdvice(engine.name, model);
    throw refuse("model-unmapped", `${model} has no line in the ${engine.name} table: ${advice}`);
  }
  if (!engine.floorHolds(model, id)) throw refuse("model-below-floor", `${id} on ${engine.name} is below the floor for ${model}`);
  const efforts = engine.effortsFor(id);
  if (efforts !== undefined && !efforts.includes(effort)) {
    throw refuse("effort-unsupported", `${id} on ${engine.name} takes ${efforts.join("|")}, not ${effort}`);
  }
  return id;
}

/** What a continue takes from the old run's record (spec 5.6.5). */
export interface Continued {
  base: string;
  work?: string;
  milestone?: string;
  task?: string;
}

/**
 * Refuses `already-continued` (65) when a run in `records` already `continues` run `id`, so a chain
 * is continued from its newest run and no run's work is left behind.
 */
function notContinued(id: string, records: readonly RunRecord[]): void {
  const by = records.find((r) => r.continues === id);
  if (by !== undefined) {
    throw refuse("already-continued", `${by.id} already continues ${id}: continue the newest run of the chain`);
  }
}

/**
 * True when a continue of `old` starts from its head: its branch was brought back with a head, and
 * its record doesn't say it doesn't commit (a record before 0.4.0 has no `commits`; R124). Only a
 * committing run's branch is ever fetched, so `fetched` with a `head` already means it committed.
 */
const takesHead = (old: RunRecord): old is RunRecord & { head: string } =>
  old.commits !== false && old.fetched === true && old.head !== undefined;

/**
 * What a continue of `old` takes from its record (spec 5.6.5, S60): the base is `old`'s brought-back
 * head when its role commits and its branch came back (`fetched`), else `old`'s own base (it saved
 * nothing); the work, milestone and task are `old`'s. Refuses (65) `continue-mismatch`, naming the
 * field, for another role than `old`'s, or a `--work`, `--milestone` or `--task` given that isn't
 * `old`'s; and `already-continued` when a run in `records` continues `old` already.
 */
export function continueFrom(old: RunRecord, args: RunArgs, records: readonly RunRecord[]): Continued {
  if (args.role !== old.role) {
    throw refuse("continue-mismatch", `role: ${old.id} is a run of ${old.role}, not of ${args.role}`);
  }
  for (const field of ["work", "milestone", "task"] as const) {
    const given = args[field];
    if (given !== undefined && given !== old[field]) {
      throw refuse("continue-mismatch", `${field}: ${old.id}'s ${field} is ${old[field] ?? "none"}, not ${given}`);
    }
  }
  notContinued(old.id, records);
  return {
    base: takesHead(old) ? old.head : old.base,
    ...(old.work !== undefined ? { work: old.work } : {}),
    ...(old.milestone !== undefined ? { milestone: old.milestone } : {}),
    ...(old.task !== undefined ? { task: old.task } : {}),
  };
}

/**
 * `given` with what its continue takes from run `id`'s record (`continueFrom`), before the base is
 * resolved. Refuses (65) `unknown-run` (no such run folder), `bad-run-record` (its record, or any
 * run's, can't be read for any reason, a link's `record-unreadable` included, as `--close` maps
 * them: `readRecords`, since any of them may be one that continues it), `run-live`
 * (it may still live, so its branch could move after this read: `whyRunMayLive`), and
 * `continueFrom`'s refusals.
 */
function continuing(given: RunArgs, id: string, runsDir: string, project: string): { args: RunArgs; continues: NonNullable<Plan["continues"]> } {
  if (!existsSync(join(runsDir, id))) throw refuse("unknown-run", `no run ${id} in runs/`);
  let records: RunRecord[];
  try {
    records = readRecords(runsDir);
  } catch (e) {
    throw refuse("bad-run-record", toFactoryError(e).message);
  }
  const old = records.find((r) => r.id === id);
  if (old === undefined) throw refuse("bad-run-record", `runs/${id} holds no record`);
  const taken = continueFrom(old, given, records);
  const live = whyRunMayLive(old, project);
  if (live !== undefined) throw refuse("run-live", `${live}: stop it first (factory-run --stop)`);
  return { args: { ...given, ...taken }, continues: { from: id, took: takesHead(old) ? "head" : "base" } };
}

/**
 * Refuses `already-continued` (65) when a run already continues the one `plan` continues: called
 * under the runs' lock, with the id's claim and first record, so of two continues of one run started
 * together, one is refused.
 */
export function checkContinue(plan: Plan): void {
  if (plan.continues !== undefined) notContinued(plan.continues.from, readRecords(plan.runsDir));
}

/**
 * Steps 1-5: a workspace `factory-init` made (`checkRegistered`, S13), at the plugin's migrations
 * (`checkUpgradeState`, R57), the settings, the repo the workspace recorded (`useRecordedRepo`,
 * before any git runs in it, whose path every later step uses: S11, S12), the role, the repo and the
 * base, the folders above the clones, the brief and the inputs, and what an open role never gets
 * (`preflight`). Every refusal here comes before anything is made.
 */
export function prepare(given: RunArgs, io: RunIo): Plan {
  const l = layout(io.env);
  const loaded = loadConfig(given.workspace, l);
  checkRegistered(loaded.workspace, l);
  // Before the settings are checked: a newer workspace's may name what this plugin doesn't know.
  checkUpgradeState(loaded.workspace, l.pluginRoot);
  const engines = io.engines ?? ENGINES;
  const builders = builderRoles(loaded.workspace, l.pluginRoot);
  const problems = validate(loaded, knownRoles(loaded.workspace, l), builders, engines);
  if (problems.length > 0) {
    io.stderr.write(problems.map((p) => `factory-run: ${p}\n`).join(""));
    throw refuse("bad-config", `${problems.length} problem(s) in the settings; factory-config check lists them`);
  }
  const project = setting(loaded, "project");
  // Before any git runs in it: the repo the workspace recorded, never another, and from here on its
  // recorded path, never factory.md's string (rulings S11, S12).
  const { c, repo } = useRecordedRepo(loaded, setting(loaded, "repo"), io.env);
  const runsDir = join(c.workspace, "runs");
  // A continue's base, work, milestone and task, from the old run's record, before any of them is used.
  const continued = given.continues === undefined ? undefined : continuing(given, given.continues, runsDir, project);
  const args = continued?.args ?? given;

  const role = resolveRole(args.role, c.workspace, l.pluginRoot);
  // Before an id is claimed: a forgotten `--task` can never pass for a fix task (spec 6.4).
  if (committing(role) && args.milestone !== undefined && args.task === undefined) {
    throw new FactoryError("usage", `${args.role} commits: a run with --milestone must name its --task`, 64);
  }
  const rc = roleConfig(c, args.role);
  if (!rc.enabled) throw refuse("role-disabled", `roles.${args.role}.enabled is false in this factory`);
  const roleEngine = engineNamed(rc.engine, engines);
  const places = { repo, workspace: c.workspace, codeRoot: setting(c, "sandbox.code-root"), project };
  const readingIo = (): ReadingIo => readingIoFor(c, l, roleEngine, engines, io, places);
  const reserve = decide({ c, args, rc, engine: roleEngine, engines, builders, l, io, runsDir, readingIo });
  // Past the reserve, the run is the alternative's: its engine, model, effort and budget (spec 5.6.7).
  const engine = reserve?.move?.engine ?? roleEngine;
  const { model, effort, fableFallback } = withFableRule(c, args, rc, engine, builders, io);
  checkBar(c, args, l, ownerGitEnv(io.env), model, effort);
  const engineModel = mappedModel(c, engine, model, effort);
  if (engine.ready) {
    const state = engine.ready(l, { ...io.env, PATH: workerPathOf(l, io.env, engines) });
    if (state.state === "no-program") throw refuse("engine-missing", state.why);
    if (state.state !== "ok") throw refuse("engine-logged-out", state.why);
  }
  const timeoutMinutes = roleTimeout(c, args.role);
  const stall = roleStall(c, args.role);
  const budget = reserve?.move !== undefined ? reserve.move.budget : roleBudget(c, args.role);

  const env = ownerGitEnv(io.env);
  checkRepo(repo, env);
  const verify = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${args.base}^{commit}`];
  const base = run("git", ["-C", repo, ...verify], { env });
  if (base.status !== 0) throw refuse("bad-base", `not a commit in the repo: ${args.base}`);
  if (args.task !== undefined) checkSiblingBase(args, args.task, runsDir, repo, io.env, base.stdout.trim());

  const stray = ancestorClaudeMd(join(l.worktreesRoot, project));
  if (stray) {
    const why = "would be loaded by every worker, from a folder above its clone: move it";
    throw refuse("ancestor-claude-md", `${stray} ${why}`);
  }
  // Step 5: what the run must leave as it is (the integrity check compares it after the run). The
  // workers' instruction files must hold no link (`workers-config-link`) and fit the walk's cap.
  const extraWritable = paths(c, "sandbox.writable");
  const workers = engine.workersFolder(l);
  const before = snapshot(repo, c.workspace, io.env, workers);
  if (before.workerConfigCapped) {
    const why = `the workers' Claude folder holds over ${WORKER_CONFIG_LIMIT} instruction files and folders, more than the integrity check walks`;
    throw refuse("workers-config-too-large", why);
  }

  if (!existsSync(args.brief)) throw refuse("missing-brief", `no such brief: ${args.brief}`);
  const brief = readText(args.brief, "bad-brief", "the brief");
  const commonPath = join(l.pluginRoot, "roles/_common.md");
  const common = readText(commonPath, "bad-role", "the plugin's common role text");
  const prompt = composePrompt(common, role);
  checkInputs(args.inputs);
  checkBaseTree(repo, base.stdout.trim(), io.env);
  // What an open role never gets: patterns, letting through what the whole tracked tree at the
  // base already holds (design 4.9), for the brief, the prompt and the open inputs alike. A
  // hidden-clearance role is given its material, and needs none (nor well-formed scenarios). A dry
  // run makes nothing, so it writes no guard cache (it still reads one).
  const set =
    role.clearance === "open"
      ? withBase(
          loadPatterns(c.workspace, c, io.env, { writeCache: !args.dryRun }),
          baseText(repo, [base.stdout.trim()], io.env),
        )
      : undefined;
  const sources = promptSources(commonPath, common, role);
  const o = { role, briefText: brief, inputs: args.inputs, workspace: c.workspace, repo, pluginRoot: l.pluginRoot };
  const inputSources = preflight({ ...o, prompt: { text: prompt, sources }, l, ...(set ? { set } : {}) });
  const open = openInputs({ ...o, inputs: inputSources });
  const keptInputs = args.inputs.filter((_, i) => open[i] === true);
  if (args.run !== undefined && existsSync(join(runsDir, args.run))) {
    throw refuse("run-exists", `runs/${args.run} already exists`);
  }
  return {
    l,
    project,
    repo,
    workspace: c.workspace,
    runsDir,
    role,
    model,
    effort,
    engine,
    engineModel,
    fableFallback,
    sessionId: randomUUID(),
    timeoutMinutes,
    stall,
    budget,
    base: base.stdout.trim(),
    ...(args.milestone !== undefined ? { milestone: args.milestone } : {}),
    ...(args.work !== undefined ? { work: args.work } : {}),
    ...(args.task !== undefined ? { task: args.task } : {}),
    ...(continued !== undefined ? { continues: continued.continues } : {}),
    brief,
    prompt,
    ...(set ? { set } : {}),
    inputs: args.inputs,
    inputSources,
    keptInputs,
    codeRoot: setting(c, "sandbox.code-root"),
    extraWritable,
    extraDenyRead: paths(c, "sandbox.deny-read"),
    cap: capFor(c, role),
    workers,
    before,
    ...(reserve !== undefined ? { reserve } : {}),
  };
}

/**
 * The reserve's reading run's seam (spec 5.6.7): the workers' sandbox and environment, those of a
 * Claude worker on Sonnet at `low`, working in an empty folder of its own under the project's
 * worktrees folder, its profile written beside it, with a marker of its own.
 */
function readingIoFor(
  c: Effective,
  l: Layout,
  engine: Engine,
  engines: readonly Engine[],
  io: RunIo,
  at: { repo: string; workspace: string; codeRoot: string; project: string },
): ReadingIo {
  return {
    capMs: io.readingCapMs ?? READING_CAP_MS,
    parent: join(l.worktreesRoot, at.project),
    wrap(clone, runTmp, profileDir) {
      const r: EngineRun = { modelId: "sonnet", effort: "low", clone, runTmp, roleFile: join(clone, ".factory-input/role.md"), sessionId: randomUUID() };
      const marker = runMarker(at.project, `reading-${process.pid}`);
      const env = workerSpawnEnv(io.env, { runTmp, runId: marker, l, engines, control: engine.controlEnv(r, l) });
      const { home, pluginRoot, factoriesRoot, worktreesRoot } = l;
      const sp: SandboxPaths = {
        home,
        pluginRoot,
        factoriesRoot,
        worktreesRoot,
        clone,
        runTmp,
        repo: at.repo,
        workspace: at.workspace,
        codeRoot: at.codeRoot,
        extraWritable: paths(c, "sandbox.writable"),
        extraDenyRead: paths(c, "sandbox.deny-read"),
      };
      const places = { workspace: at.workspace, codeRoot: at.codeRoot };
      const profile = sandboxProfile(sp, profileRules(engine, r, l, engines, places), { cloneWritable: true });
      const file = writeProfile(profileDir, PROFILE_FILE, profile);
      const program = engine.program ? engine.program(env) : engine.command;
      if (program === undefined) throw refuse("engine-missing", `no executable ${engine.command} on the workers' PATH`);
      return { argv: [SANDBOX_EXEC, "-f", file, program], env, marker };
    },
  };
}

/**
 * Refuses (`parallel-cap`, 75) a run whose class is at its cap: as many live runs of that class
 * (`liveRuns`: `running`, with a live runner) as the cap allows. Called under the runs' lock, with
 * the id's claim and first record, so two runners starting at once can't both pass it.
 */
export function checkCap(plan: Plan): void {
  const live = liveRuns(plan.runsDir).filter((r) =>
    capsOf(r, plan.workspace, plan.l.pluginRoot).includes(plan.cap.key),
  ).length;
  if (live >= plan.cap.max) {
    const max = plan.cap.why === undefined ? `${plan.cap.max}` : `${plan.cap.max} ${plan.cap.why}`;
    const why = `${live} live run(s) under ${plan.cap.key}: ${max}; start it again once one ends`;
    throw new FactoryError("parallel-cap", why, 75);
  }
}

export function place(plan: Plan, args: RunArgs, id: string): Placed {
  const clone = join(plan.l.worktreesRoot, plan.project, id);
  return {
    id,
    runDir: join(plan.runsDir, id),
    clone,
    runTmp: `${clone}.tmp`,
    branch: `${args.spike ? "spike" : "factory"}/${id}`,
    marker: runMarker(plan.project, id),
  };
}

/** The sandbox's paths for a worker (or a step) working in `clone`, with `runTmp` as its temp folder. */
function sandboxPaths(plan: Plan, clone: string, runTmp: string): SandboxPaths {
  const { home, pluginRoot, factoriesRoot, worktreesRoot } = plan.l;
  return {
    home,
    pluginRoot,
    factoriesRoot,
    worktreesRoot,
    clone,
    runTmp,
    repo: plan.repo,
    workspace: plan.workspace,
    codeRoot: plan.codeRoot,
    extraWritable: plan.extraWritable,
    extraDenyRead: plan.extraDenyRead,
  };
}

/**
 * The profile and the environment for a process working in `clone`: the worker, or (`use`
 * `"steps"`) a step after it, whose environment carries none of the engine's secret variables
 * (`secretEnv`), or (`"login"`) the engine's step before the worker, whose profile is the
 * worker's with the clone not writable.
 */
export function sandboxFor(
  plan: Plan,
  io: RunIo,
  p: Placed,
  clone: string,
  runTmp: string,
  use: "worker" | "steps" | "login" = "worker",
): { profile: string; env: Record<string, string> } {
  const engines = io.engines ?? ENGINES;
  const r = engineRun(plan, p, clone, runTmp);
  const places = { workspace: plan.workspace, codeRoot: plan.codeRoot };
  const env = workerSpawnEnv(io.env, {
    runTmp,
    runId: p.marker,
    l: plan.l,
    engines,
    control: plan.engine.controlEnv(r, plan.l),
  });
  return {
    profile: sandboxProfile(sandboxPaths(plan, clone, runTmp), profileRules(plan.engine, r, plan.l, engines, places), {
      cloneWritable: use !== "login",
    }),
    env: use === "steps" ? withoutSecrets(plan.engine, env) : env,
  };
}

/** `env` without the engine's secret variables (`secretEnv`). */
export function withoutSecrets(engine: Engine, env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !engine.secretEnv.includes(key)));
}

/** The run placed at `p`, as its engine sees it, for a process working in `clone` with `runTmp` as its temp folder. */
export function engineRun(plan: Plan, p: Placed, clone = p.clone, runTmp = p.runTmp): EngineRun {
  return {
    modelId: plan.engineModel,
    effort: plan.effort,
    clone,
    runTmp,
    roleFile: join(clone, ".factory-input/role.md"),
    sessionId: plan.sessionId,
    ...(steerableRun(plan.role, plan.engine) ? { steered: true } : {}),
  };
}

/**
 * The worker's command line, its program first: the engine's `program` on `env`'s `PATH` (its
 * absolute path, so a relative `PATH` entry in the clone can't stand in for it), else its
 * `command`. `engine-missing` (65) when the engine has a `program` and `env` holds none.
 */
export function workerArgv(plan: Plan, p: Placed, env: NodeJS.ProcessEnv): string[] {
  const { engine } = plan;
  const program = engine.program ? engine.program(env) : engine.command;
  if (program === undefined) {
    throw new FactoryError("engine-missing", `no executable ${engine.command} on the workers' PATH`, 65);
  }
  return [program, ...engine.args(engineRun(plan, p))];
}

/**
 * The dry run: what the run placed at `p` would do, printed, with nothing made. The engine's
 * staged files are named, never shown; a secret variable's value is `(withheld)`; the login step
 * (`beforeWorker`) is never built, so nothing of the token is read.
 */
export function printPlan(plan: Plan, p: Placed, io: RunIo): number {
  const { profile, env } = sandboxFor(plan, io, p, p.clone, p.runTmp);
  const argv = [SANDBOX_EXEC, "-f", join(p.runDir, PROFILE_FILE), ...workerArgv(plan, p, env)];
  const lines = [
    `would run ${p.id} ${plan.role.name}`,
    `id: ${p.id}`,
    `role: ${plan.role.name}`,
    `model: ${plan.model}`,
    `effort: ${plan.effort}`,
    `engine: ${plan.engine.name}`,
    `engine model: ${plan.engineModel}`,
    ...(plan.fableFallback ? ["fable fallback: true"] : []),
    ...(plan.reserve !== undefined ? [plan.reserve.line] : []),
    ...plan.engine.stage(engineRun(plan, p), plan.prompt).map((f) => `staged: ${f.path}${f.readOnly ? " (read-only)" : ""}`),
    ...(plan.continues === undefined
      ? [`base: ${plan.base}`]
      : [
          `continues: ${plan.continues.from}`,
          `base: ${plan.base}  (${plan.continues.from}'s ${plan.continues.took})`,
          ...(["work", "milestone", "task"] as const).map((k) => `${k}: ${plan[k] ?? "none"}  (from ${plan.continues?.from ?? ""})`),
        ]),
    `clone: ${p.clone}`,
    `run temp: ${p.runTmp}`,
    `branch: ${plan.role.commits ? p.branch : `${p.branch} (made, never brought back: the role doesn't commit)`}`,
    plan.budget ? `budget: ${plan.budget.cap} ${plan.budget.unit}  (${plan.budget.from})` : "budget: none",
    plan.engine.stallMeaningful
      ? `stall: ${plan.stall.minutes} min  (${plan.stall.from})`
      : `stall: none  (${plan.engine.name}: silence isn't shown while it runs)`,
    ...plan.inputs.map((input) => `input: ${input}`),
    ...Object.entries(env).map(([key, value]) => `env: ${key}=${plan.engine.secretEnv.includes(key) ? "(withheld)" : value}`),
    `argv: ${JSON.stringify(argv)}`,
    "profile:",
  ];
  io.stdout.write(`${lines.join("\n")}\n${profile}`);
  return 0;
}

/** Step 6: claims the run's folder: the next free id, or the one asked for (`run-exists` when it is taken). */
export function claimRunId(runsDir: string, wanted: string | undefined): string {
  if (wanted === undefined) return allocateRunId(runsDir);
  mkdirSync(runsDir, { recursive: true });
  try {
    mkdirSync(join(runsDir, wanted));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw refuse("run-exists", `runs/${wanted} already exists`);
    throw e;
  }
  return wanted;
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function taken(path: string): FactoryError {
  const why = "an earlier run's, kept or still running, or left behind: remove it, or pass --run with a free id";
  return refuse("clone-exists", `${path} already exists (${why})`);
}

/**
 * Refuses (`branch-exists`, 65) a run whose branch the repo can't take: the repo has it, or a
 * branch it would sit under (`factory`), or one under it. Names are compared ignoring case, as the
 * macOS file system holds loose refs.
 */
function checkBranch(plan: Plan, p: Placed, io: RunIo): void {
  const ref = `refs/heads/${p.branch}`.toLowerCase();
  const list = ["-C", plan.repo, "for-each-ref", "--format=%(refname)", "refs/heads/"];
  const refs = runOk("git", list, { env: ownerGitEnv(io.env) }).stdout.split("\n").filter((r) => r !== "");
  const clash = refs.find((r) => {
    const other = r.toLowerCase();
    return other === ref || ref.startsWith(`${other}/`) || other.startsWith(`${ref}/`);
  });
  if (clash) throw refuse("branch-exists", `the repo's ${clash} leaves no room for ${p.branch}`);
}

/**
 * Refuses (65) a run whose places are taken: its clone, its temp folder or its runner-only folder
 * exists (`clone-exists`; `claimed` when the runner-only folder is this run's own), or the repo
 * can't take its branch (`branch-exists`, for a role that commits). Also builds its sandbox, so a
 * profile that can't be built is refused with its own code. Makes nothing.
 */
export function checkPlaces(plan: Plan, p: Placed, io: RunIo, claimed = false): void {
  sandboxFor(plan, io, p, p.clone, p.runTmp);
  for (const path of claimed ? [p.clone, p.runTmp] : [p.clone, p.runTmp, runnerDir(p.clone)]) {
    if (exists(path)) throw taken(path);
  }
  if (plan.role.commits) checkBranch(plan, p, io);
}

/**
 * Step 7's claim: makes the run's runner-only folder, the `mkdir` being the claim (`clone-exists`
 * when it is there), then checks the run's other places (`checkPlaces`). While a run holds it,
 * whatever is at its places is that run's. On a refusal, only the folder it made is removed.
 */
export function claimPlaces(plan: Plan, p: Placed, io: RunIo): void {
  const runner = runnerDir(p.clone);
  mkdirSync(dirname(p.clone), { recursive: true });
  try {
    mkdirSync(runner, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw taken(runner);
    throw e;
  }
  try {
    checkPlaces(plan, p, io, true);
  } catch (e) {
    rmdirSync(runner);
    throw e;
  }
}

/**
 * Step 7, once the places are claimed: the clone, at the base, with the run's temp folder and the
 * inputs staged, and a copy of those an open role could have been handed, as staged, kept in the
 * run folder (`input/`).
 */
export function makeClone(plan: Plan, p: Placed, io: RunIo): void {
  mkdirSync(p.runTmp, { mode: 0o700 });
  createClone({ repo: plan.repo, dir: p.clone, branch: p.branch, base: plan.base, env: io.env });
  stageInputs(p.clone, plan.prompt, plan.brief, plan.inputs, plan.inputSources);
  // The engine's own files (Copilot's settings): new files, the owner's only; a read-only one is
  // made so by the worker's profile, not its mode, so the runner can still remove it.
  for (const file of plan.engine.stage(engineRun(plan, p), plan.prompt)) {
    mkdirSync(dirname(file.path), { recursive: true, mode: 0o700 });
    writeFileSync(file.path, file.text, { flag: "wx", mode: 0o600 });
  }
  keepInputs(p.clone, p.runDir, plan.keptInputs);
}

/** The run's folders still in the worktrees: the clone, where it is (taken or not), and its temp folder. */
export function keptPaths(p: Placed): string[] {
  return [p.clone, join(runnerDir(p.clone), "clone"), p.runTmp].filter(exists);
}
