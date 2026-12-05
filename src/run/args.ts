import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { FactoryError } from "../lib/errors.ts";
import { EFFORTS } from "../config/resolve.ts";
import type { Effort } from "../config/resolve.ts";

export const USAGE = [
  "usage: factory-run <role> --brief <file> (--base <commit-ish> | --continues <run-id>) [--run rNNNN] [--input <path>]… [--model M --effort E]",
  "            [--milestone <id>] [--work <slug>] [--task <n>|F<n>|suite] [--workspace <dir>] [--keep] [--spike] [--dry-run] [--simulate-limit-after <s>]",
  "usage: factory-run --close <run-id> (--replaced-by <run-id> | --abandoned) [--workspace <dir>]",
  "usage: factory-run --stop <run-id> [--workspace <dir>]",
  "usage: factory-run --peek <run-id> [--workspace <dir>]",
  "usage: factory-run --steer <run-id> --message <file> [--workspace <dir>]",
  "usage: factory-run --leftovers [--workspace <dir>]",
  "usage: factory-run --tasks <slug> [--workspace <dir>]",
  "usage: factory-run --drop <run-id> [--workspace <dir>]",
].join("\n");

export interface RunArgs {
  role: string;
  /** Absolute. */
  brief: string;
  /** As given; empty with `--continues`, whose base `prepare` takes from the old run's record. */
  base: string;
  /** A neutral id the coordinator asks for (R8); otherwise the runner allocates one. */
  run?: string;
  /** Absolute, in the order given. */
  inputs: string[];
  model?: string;
  effort?: Effort;
  /** Absolute; the current folder when not given. */
  workspace: string;
  milestone?: string;
  /** The piece of work the run belongs to (`WORK_SLUG`), recorded in `run.json`. */
  work?: string;
  /** The run's task (`TASK_FORM`), recorded in `run.json`; given only with `--work` and `--milestone`. */
  task?: string;
  /** The stopped run this run continues (spec 5.6.5): its base, work, milestone and task come from that run's record. */
  continues?: string;
  keep: boolean;
  spike: boolean;
  dryRun: boolean;
  /** Seconds (R23, trials only). */
  simulateLimitAfter?: number;
}

/** `factory-run --close`: the coordinator closes a run that didn't end `done`. */
export interface CloseArgs {
  /** The run to close. */
  close: string;
  /** The run that takes over its work; absent with `abandoned`. */
  replacedBy?: string;
  abandoned: boolean;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

/** `factory-run --stop`: the one documented way to stop a live run. */
export interface StopArgs {
  /** The run to stop. */
  stop: string;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

/** `factory-run --peek`: a live run's last events, without their text (spec 5.6.2). */
export interface PeekArgs {
  /** The run to look at. */
  peek: string;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

/** `factory-run --steer`: a message for a live, steerable run (spec 5.6.4). */
export interface SteerArgs {
  /** The run to steer. */
  steer: string;
  /** The message's file, absolute. */
  message: string;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

/** `factory-run --leftovers`: lists what runs left behind, and removes nothing. */
export interface LeftoversArgs {
  leftovers: true;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

/** `factory-run --tasks <slug>`: the records' and git's account of a work's runs and tasks; writes nothing. */
export interface TasksArgs {
  /** The work's slug (`WORK_SLUG`). */
  tasks: string;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

/** `factory-run --drop <run-id>`: records that a task is given up, on its latest run only. */
export interface DropArgs {
  /** The task's latest run. */
  drop: string;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

/** R8: run ids are neutral, `r` and at least four digits. */
export const RUN_ID_FORM = /^r\d{4,}$/;
/** A role name, which names a file in `roles/`: never a path, and never a `_` file. */
export const ROLE_NAME = /^[a-z][a-z0-9-]*$/;
/**
 * A milestone id, which may name a folder (`reviews/<milestone>/`) and is part of the scenario
 * and finding ids (`SC-<m>-01`, `VER-<m>-1`): letters and digits only, 1 to 40 of them, as those
 * ids' patterns take it (so never `.`, `..` or an option-like `-x`). Never `design`, `final` or
 * `decisions`, in any case: `reviews/design/` and `reviews/final/` hold the reviews that have no
 * milestone, and `reviews/decisions/` the decision board's reports. Shared by `factory-run` and
 * `factory-metrics`.
 */
export const MILESTONE_ID = /^(?!(?:design|final|decisions)$)[A-Za-z0-9]{1,40}$/i;
/**
 * A milestone id's form alone, with no reserved name refused: what `factory-metrics` holds an older
 * run record's milestone to, since a record from before a name was reserved still counts.
 */
export const MILESTONE_FORM = /^[A-Za-z0-9]{1,40}$/;
/**
 * A piece of work's slug (R72), the intake's own rule: lowercase letters and digits only, 1 to 40
 * of them, since it names finding ids. Never `unrecorded`, the label `factory-metrics --all` gives
 * the runs that name no piece of work. Shared by `factory-run --work` and `factory-metrics --work`.
 */
export const WORK_SLUG = /^(?!unrecorded$)[a-z0-9]{1,40}$/;
/**
 * A run's task (R121): `<n>`, a task of the plan; `F<n>`, a fix task of the milestone; `suite`, a
 * suite run. Plan tasks start at 1, and four digits bound the field to a token.
 */
export const TASK_FORM = /^(?:[1-9]\d{0,3}|F[1-9]\d{0,3}|suite)$/;

function isEffort(s: string): s is Effort {
  return EFFORTS.some((e) => e === s);
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** Parses `factory-run`'s arguments, with paths made absolute against `cwd`. Throws `usage` (exit 64). */
export function parseRunArgs(argv: string[], cwd: string): RunArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        brief: { type: "string" },
        base: { type: "string" },
        run: { type: "string" },
        input: { type: "string", multiple: true },
        model: { type: "string" },
        effort: { type: "string" },
        milestone: { type: "string" },
        work: { type: "string" },
        task: { type: "string" },
        continues: { type: "string" },
        workspace: { type: "string" },
        keep: { type: "boolean" },
        spike: { type: "boolean" },
        "dry-run": { type: "boolean" },
        "simulate-limit-after": { type: "string" },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  const [role, ...rest] = parsed.positionals;
  if (role === undefined) throw usage("no role");
  if (rest.length > 0) throw usage(`unexpected argument: ${rest[0]}`);
  if (!ROLE_NAME.test(role)) throw usage(`not a role name: ${role}`);
  if (!v.brief) throw usage("--brief is required");
  if (v.continues !== undefined) {
    if (!RUN_ID_FORM.test(v.continues)) throw usage(`--continues must name a run, as r0001: ${v.continues}`);
    if (v.base !== undefined) throw usage("--base can't be given with --continues: the base is the old run's");
    if (v.spike) throw usage("--spike can't be given with --continues");
  } else if (!v.base) throw usage("--base is required");
  if (v.run !== undefined && !RUN_ID_FORM.test(v.run)) throw usage(`--run must look like r0001: ${v.run}`);
  if (v.milestone !== undefined && !MILESTONE_ID.test(v.milestone)) throw usage(`not a milestone id: ${v.milestone}`);
  if (v.work !== undefined && !WORK_SLUG.test(v.work)) throw usage(`not a piece of work's slug: ${v.work}`);
  if (v.task !== undefined && !TASK_FORM.test(v.task)) throw usage(`--task must be <n>, F<n> or suite: ${v.task}`);
  // A continue's work and milestone come from the old run's record (`continueFrom`).
  if (v.task !== undefined && v.continues === undefined && (v.work === undefined || v.milestone === undefined)) {
    throw usage("--task needs --work and --milestone");
  }
  const effort = v.effort;
  if (effort !== undefined && !isEffort(effort)) {
    throw usage(`--effort must be one of ${EFFORTS.join("|")}: ${effort}`);
  }
  let simulateLimitAfter: number | undefined;
  if (v["simulate-limit-after"] !== undefined) {
    const raw = v["simulate-limit-after"];
    simulateLimitAfter = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    if (!(simulateLimitAfter > 0)) throw usage(`--simulate-limit-after takes seconds: ${raw}`);
  }
  return {
    role,
    brief: resolve(cwd, v.brief),
    base: v.base ?? "",
    run: v.run,
    inputs: (v.input ?? []).map((p) => resolve(cwd, p)),
    model: v.model,
    effort,
    workspace: resolve(cwd, v.workspace ?? "."),
    milestone: v.milestone,
    work: v.work,
    task: v.task,
    ...(v.continues !== undefined ? { continues: v.continues } : {}),
    keep: v.keep ?? false,
    spike: v.spike ?? false,
    dryRun: v["dry-run"] ?? false,
    simulateLimitAfter,
  };
}

/**
 * Parses `factory-run --close <run-id> (--replaced-by <run-id> | --abandoned) [--workspace <dir>]`,
 * with the workspace made absolute against `cwd`. Throws `usage` (exit 64).
 */
export function parseCloseArgs(argv: string[], cwd: string): CloseArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        close: { type: "string" },
        "replaced-by": { type: "string" },
        abandoned: { type: "boolean" },
        workspace: { type: "string" },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0]}`);
  if (v.close === undefined || !RUN_ID_FORM.test(v.close)) throw usage(`--close must name a run, as r0001: ${v.close}`);
  const replacedBy = v["replaced-by"];
  const abandoned = v.abandoned ?? false;
  if ((replacedBy === undefined) === !abandoned) throw usage("--close takes exactly one of --replaced-by and --abandoned");
  if (replacedBy !== undefined && !RUN_ID_FORM.test(replacedBy)) {
    throw usage(`--replaced-by must name a run, as r0001: ${replacedBy}`);
  }
  if (replacedBy === v.close) throw usage(`a run can't replace itself: ${replacedBy}`);
  return {
    close: v.close,
    ...(replacedBy !== undefined ? { replacedBy } : {}),
    abandoned,
    workspace: resolve(cwd, v.workspace ?? "."),
  };
}

/**
 * Parses `factory-run --stop <run-id> [--workspace <dir>]`, with the workspace made absolute
 * against `cwd`. Throws `usage` (exit 64).
 */
export function parseStopArgs(argv: string[], cwd: string): StopArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { stop: { type: "string" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0]}`);
  if (v.stop === undefined || !RUN_ID_FORM.test(v.stop)) throw usage(`--stop must name a run, as r0001: ${v.stop}`);
  return { stop: v.stop, workspace: resolve(cwd, v.workspace ?? ".") };
}

/**
 * Parses `factory-run --peek <run-id> [--workspace <dir>]`, with the workspace made absolute
 * against `cwd`. Throws `usage` (exit 64).
 */
export function parsePeekArgs(argv: string[], cwd: string): PeekArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { peek: { type: "string" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0]}`);
  if (v.peek === undefined || !RUN_ID_FORM.test(v.peek)) throw usage(`--peek must name a run, as r0001: ${v.peek}`);
  return { peek: v.peek, workspace: resolve(cwd, v.workspace ?? ".") };
}

/**
 * Parses `factory-run --steer <run-id> --message <file> [--workspace <dir>]`, with the message and
 * the workspace made absolute against `cwd`. Throws `usage` (exit 64).
 */
export function parseSteerArgs(argv: string[], cwd: string): SteerArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { steer: { type: "string" }, message: { type: "string" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0]}`);
  if (v.steer === undefined || !RUN_ID_FORM.test(v.steer)) throw usage(`--steer must name a run, as r0001: ${v.steer}`);
  if (v.message === undefined || v.message === "") throw usage("--steer needs --message <file>");
  return { steer: v.steer, message: resolve(cwd, v.message), workspace: resolve(cwd, v.workspace ?? ".") };
}

/**
 * Parses `factory-run --leftovers [--workspace <dir>]`, with the workspace made absolute against
 * `cwd`. Throws `usage` (exit 64).
 */
export function parseLeftoversArgs(argv: string[], cwd: string): LeftoversArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { leftovers: { type: "boolean" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0]}`);
  if (parsed.values.leftovers !== true) throw usage("--leftovers is required");
  return { leftovers: true, workspace: resolve(cwd, parsed.values.workspace ?? ".") };
}

/**
 * Parses `factory-run --tasks <slug> [--workspace <dir>]`, with the workspace made absolute against
 * `cwd`. A slug `WORK_SLUG` refuses is `usage` (64), before it reaches a path or git.
 */
export function parseTasksArgs(argv: string[], cwd: string): TasksArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { tasks: { type: "string" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0]}`);
  const slug = parsed.values.tasks;
  if (slug === undefined || !WORK_SLUG.test(slug)) throw usage(`--tasks must name a piece of work's slug: ${slug}`);
  return { tasks: slug, workspace: resolve(cwd, parsed.values.workspace ?? ".") };
}

/**
 * Parses `factory-run --drop <run-id> [--workspace <dir>]`, with the workspace made absolute against
 * `cwd`. Throws `usage` (exit 64).
 */
export function parseDropArgs(argv: string[], cwd: string): DropArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { drop: { type: "string" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0]}`);
  const id = parsed.values.drop;
  if (id === undefined || !RUN_ID_FORM.test(id)) throw usage(`--drop must name a run, as r0001: ${id}`);
  return { drop: id, workspace: resolve(cwd, parsed.values.workspace ?? ".") };
}

/** True when `argv` holds the option `--<name>`, alone or as `--<name>=…`. */
const hasOption = (argv: string[], name: string): boolean =>
  argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));

/**
 * `factory-run`'s arguments: a close (`--close` given), a stop (`--stop`), a peek (`--peek`), a
 * steer (`--steer`), the leftovers (`--leftovers`), a work's tasks (`--tasks`), a drop (`--drop`)
 * or a run. Each of the first seven stands alone, with only `--workspace` (and a steer's
 * `--message`). Throws `usage` (exit 64).
 */
export function parseFactoryRunArgs(
  argv: string[],
  cwd: string,
): RunArgs | CloseArgs | StopArgs | PeekArgs | SteerArgs | LeftoversArgs | TasksArgs | DropArgs {
  if (hasOption(argv, "close")) return parseCloseArgs(argv, cwd);
  if (hasOption(argv, "stop")) return parseStopArgs(argv, cwd);
  if (hasOption(argv, "peek")) return parsePeekArgs(argv, cwd);
  if (hasOption(argv, "steer")) return parseSteerArgs(argv, cwd);
  if (hasOption(argv, "leftovers")) return parseLeftoversArgs(argv, cwd);
  if (hasOption(argv, "tasks")) return parseTasksArgs(argv, cwd);
  if (hasOption(argv, "drop")) return parseDropArgs(argv, cwd);
  return parseRunArgs(argv, cwd);
}
