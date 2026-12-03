import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistered } from "../config/repo-record.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { WORK_SLUG } from "../run/args.ts";
import { runnerLiveness } from "../run/status.ts";
import type { RunRecord } from "../run/status.ts";
import { approvedPlan, driftMessage } from "../work/approved.ts";
import { workContext } from "../work/context.ts";
import { taskStates, workState } from "../work/merged.ts";
import type { UnrecordedMerge } from "../work/merged.ts";
import { ownCommitsByRun, readRecords } from "../work/records.ts";
import { formatGraph, openGraph, plainGraph } from "./graph.ts";
import { outline, readPlan, taskText } from "./read.ts";
import { checkDependencies } from "./task-lines.ts";

export const USAGE =
  "usage: factory-plan check <plan> | task <plan> <n> --out <file> | task --work <slug> <n> --out <file> | graph <plan> | graph --work <slug>";

export type PlanArgs =
  | { command: "check"; plan: string }
  | { command: "graph"; plan: string }
  | { command: "task"; plan: string; n: number; out: string }
  | { command: "graph"; work: string }
  | { command: "task"; work: string; n: number; out: string };

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/**
 * `check <plan>`, `graph <plan>`, `task <plan> <n> --out <file>`, `graph --work <slug>` or
 * `task --work <slug> <n> --out <file>`, with `<n>` a number and `<slug>` one `WORK_SLUG` takes,
 * checked here before it reaches a path or git. No `--workspace` (R130): the `--work` forms run from
 * the workspace, as `task <plan>` does. Throws `usage` (exit 64) on anything else.
 */
export function parsePlanArgs(argv: string[]): PlanArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { out: { type: "string" }, work: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const { out, work } = parsed.values;
  const [command, ...args] = parsed.positionals;
  if (command !== "check" && command !== "graph" && command !== "task") {
    throw usage(command === undefined ? "no command" : `no command ${command}`);
  }
  if (work !== undefined) {
    if (command === "check") throw usage("check takes a plan, never --work");
    if (!WORK_SLUG.test(work)) throw usage(`not a piece of work's slug: ${JSON.stringify(work)}`);
  }
  const rest = work === undefined ? args.slice(1) : args;
  if (work === undefined) {
    const plan = args[0];
    if (plan === undefined || plan === "") throw usage("no plan");
    if (command === "check" || command === "graph") {
      if (rest.length > 0 || out !== undefined) throw usage(`${command} takes a plan and nothing else`);
      return command === "check" ? { command, plan } : { command, plan };
    }
  } else if (command === "graph") {
    if (rest.length > 0 || out !== undefined) throw usage("graph --work takes a slug and nothing else");
    return { command, work };
  }
  const [n, ...more] = rest;
  if (n === undefined || !/^\d+$/.test(n)) throw usage(n === undefined ? "no task number" : `not a task number: ${n}`);
  if (more.length > 0) throw usage(`unexpected argument: ${more[0] ?? ""}`);
  if (out === undefined || out === "") throw usage("task needs --out <file>");
  const plan = args[0] ?? "";
  return work === undefined ? { command: "task", plan, n: Number(n), out } : { command: "task", work, n: Number(n), out };
}

/** The folder of a factory workspace that `--out` writes into. */
const BRIEFS = "briefs";

function outside(why: string): FactoryError {
  return new FactoryError("out-outside", why, 65);
}

/**
 * The file `out` names, confined to the `briefs/` folder of the factory workspace the tool runs in
 * (rulings S6, S7): the current folder must hold `factory.md`, and be a workspace `factory-init`
 * made, as its real path resolves now (`checkRegistered`, `workspace-unregistered`, rulings S13,
 * S15), the real path of `out`'s folder must be its `briefs/` or inside it, and no part of the path,
 * as given or as resolved, may be `.git` or `.claude` in any case. Refuses `out-outside` (65)
 * otherwise, and `bad-file` (65) for a folder that isn't there. `writeOut` then refuses anything
 * there but a regular file with one link.
 */
export function confinedOut(out: string, env: NodeJS.ProcessEnv = process.env): string {
  const here = realpathSync.native(process.cwd());
  if (lstatSync(join(here, "factory.md"), { throwIfNoEntry: false })?.isFile() !== true) {
    throw outside("--out is written only in a factory workspace, in its briefs/ folder");
  }
  checkRegistered(here, layout(env));
  const target = resolve(out);
  let folder: string;
  try {
    folder = realpathSync.native(dirname(target));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unwritable";
    throw new FactoryError("bad-file", `can't write --out (${code})`, 65);
  }
  const file = join(folder, basename(target));
  const inBriefs = relative(join(here, BRIEFS), file);
  if (inBriefs === "" || inBriefs === ".." || inBriefs.startsWith(`..${sep}`) || isAbsolute(inBriefs)) {
    throw outside("--out must name a file in the workspace's briefs/ folder");
  }
  const parts = [...out.split(/[\\/]/), ...relative(here, file).split(sep)];
  if (parts.some((part) => /^\.(git|claude)$/i.test(part))) {
    throw outside("--out must not name a .git or .claude folder");
  }
  return file;
}

const NOT_A_FILE = "--out must name a new file or a regular file with one link";

/**
 * Writes `text` to `file`: a new file, or an existing regular file with one link, and anything else
 * there (a symlink, a folder, a pipe, a file with a second link) is refused (`out-outside`) before it
 * is opened, since opening a pipe for writing waits for a reader. The open then takes `O_NOFOLLOW`
 * and `O_NONBLOCK`, so a symlink or a pipe put there since is refused too, and the file is emptied
 * only once it is checked again.
 */
function writeOut(file: string, text: string): void {
  let there: Stats | undefined;
  try {
    there = lstatSync(file, { throwIfNoEntry: false });
  } catch (e) {
    throw new FactoryError("bad-file", `can't write --out (${(e as NodeJS.ErrnoException).code ?? "unwritable"})`, 65);
  }
  if (there?.isSymbolicLink()) throw outside("--out must not name a symlink");
  if (there !== undefined && (!there.isFile() || there.nlink !== 1)) throw outside(NOT_A_FILE);
  let fd: number;
  try {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    fd = openSync(file, flags, 0o644);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unwritable";
    if (code === "ELOOP") throw outside("--out must not name a symlink");
    // A pipe with no reader, opened without waiting.
    if (code === "ENXIO") throw outside(NOT_A_FILE);
    throw new FactoryError("bad-file", `can't write --out (${code})`, 65);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw outside(NOT_A_FILE);
    ftruncateSync(fd, 0);
    writeFileSync(fd, text);
  } catch (e) {
    if (e instanceof FactoryError) throw e;
    const code = (e as NodeJS.ErrnoException).code ?? "unwritable";
    throw new FactoryError("bad-file", `can't write --out (${code})`, 65);
  } finally {
    closeSync(fd);
  }
}

const short = (sha: string): string => sha.slice(0, 7);
const tn = (r: RunRecord): string => (r.task === undefined ? "-" : /^\d+$/.test(r.task) ? `T${r.task}` : r.task);

/** A run is live while its record says `running` and its runner isn't shown gone (`runnerLiveness`). */
const isLive = (r: RunRecord): boolean => r.state === "running" && runnerLiveness(r.pid, r.startedAt) !== "gone";

/**
 * `unrecorded-merge`'s message for the first commit the tool didn't make on `branch`, in the form
 * `factory-merge` and `factory-land` give it (spec 6.4), and how many more there are.
 */
function unrecordedMessage(
  first: UnrecordedMerge,
  more: number,
  records: readonly RunRecord[],
  own: Map<string, string>,
  branch: string,
): string {
  const by = first.run === undefined ? undefined : records.find((x) => x.id === first.run);
  const at = `${short(first.sha)} on ${branch}`;
  const what =
    by === undefined
      ? `${at} is a merge no run's record names; ask the owner`
      : own.get(first.sha) === by.id
        ? `${at} is an own commit of ${by.id} (${tn(by)}) with no record; ask the owner`
        : `${at} merged ${by.id}'s head (${tn(by)}) with no record; factory-merge ${by.id} adopts it if it passes, else ask the owner`;
  return more > 0 ? `${what} (and ${more} more)` : what;
}

interface InForce {
  /** The approved copy's text. */
  text: string;
  /** Its plan line: `plan proposals/<slug>/plan-v<n>.md, promoted <sha7>, the same on work/<slug>`. */
  planLine: string;
  /** The approved copy's tasks merged, in plan order (5.4: only a merge the tool made and recorded). */
  merged: number[];
  /** Its tasks dropped (5.4), in plan order. */
  dropped: number[];
  sharedFiles: string[];
}

/**
 * The plan in force for `slug`, and what the records and git say of its tasks (spec 6.4 `graph
 * --work` steps 1-4, S39), the checks `graph --work` and `task --work` share, run from the workspace
 * (`process.cwd()`, R130). In order: `slug` by `WORK_SLUG` (`usage`, 64) and the workspace's checks
 * and settings (`workContext`), both before any git; the last promote line and the approved copy
 * (`plan-unpromoted`), still before any git; the work's state from every record and git
 * (`workState`: `ancestry-unknown`, `bad-run-record`), whose reads come first so a git that can't
 * answer is `ancestry-unknown` as for `--tasks`; then the work branch's copy against the approved one
 * (`plan-drift`, naming the commit that last changed it); then a merge on the work branch the tool
 * didn't make and record (`unrecorded-merge`). Each refusal 65; `git-failed` 70. The merged and
 * dropped tasks are `taskStates`', by the same code as `factory-run --tasks`, never ancestry alone.
 */
function inForce(slug: string, env: NodeJS.ProcessEnv): InForce {
  if (!WORK_SLUG.test(slug)) throw usage(`not a piece of work's slug: ${JSON.stringify(slug)}`);
  const ctx = workContext(process.cwd(), env);
  const approved = approvedPlan(ctx.workspace, slug);
  const branch = `work/${slug}`;
  if (approved === undefined) {
    throw new FactoryError("plan-unpromoted", `proposals/${slug}/STATUS.md has no plan-v<n>: promoted <sha7> line`, 65);
  }
  const text = approved.text.toString("utf8");
  const records = readRecords(ctx.runsDir);
  const state = workState(ctx.g, ctx.repo, ctx.runsDir, slug, ctx.mainBranch, records);
  // By the branch's full ref, so no tag of the name is read; the message names it as the spec does.
  const ref = `refs/heads/${branch}`;
  const drift = driftMessage(ctx, slug, approved, ref);
  if (drift !== undefined) {
    throw new FactoryError("plan-drift", drift.startsWith(`${ref}:`) ? `${branch}${drift.slice(ref.length)}` : drift, 65);
  }
  const [first, ...others] = state.unrecorded;
  if (first !== undefined) {
    const own = ownCommitsByRun(ctx.g, ctx.repo, ctx.runsDir, records);
    throw new FactoryError("unrecorded-merge", unrecordedMessage(first, others.length, records, own, branch), 65);
  }
  const states = taskStates(records, state, isLive);
  const merged: number[] = [];
  const dropped: number[] = [];
  for (const m of readPlan(text).milestones) {
    for (const { n } of m.tasks) {
      const s = states.get(String(n));
      if (s === "merged") merged.push(n);
      if (s === "dropped") dropped.push(n);
    }
  }
  const planLine = `plan ${approved.path}, promoted ${approved.promoted}, the same on ${branch}`;
  return { text, planLine, merged, dropped, sharedFiles: ctx.sharedFiles };
}

/**
 * `factory-plan graph --work <slug>` (spec 6.4), run from the workspace: after `inForce`'s checks,
 * the plan line, `merged: …`, then the first open milestone's graph (`openGraph`, `formatGraph`):
 * its `dropped <n>` and `held …` lines, edges, barriers and waves, read from the approved copy with
 * `parallel.shared-files` from the settings. With no open milestone, only the `dropped` lines
 * follow. Refuses as `inForce` does, and as `readPlan`, `checkDependencies` and `graphMilestone`
 * do (`bad-config` for a shared-files entry). Writes nothing.
 */
export function graphWork(slug: string, env: NodeJS.ProcessEnv): string {
  const p = inForce(slug, env);
  const g = openGraph(p.text, new Set(p.merged), new Set(p.dropped), p.sharedFiles);
  const head = `${p.planLine}\n${["merged:", ...p.merged].join(" ")}\n`;
  return g === undefined ? `${head}${p.dropped.map((n) => `dropped ${n}\n`).join("")}` : `${head}${formatGraph(g)}`;
}

/**
 * `factory-plan task --work <slug> <n> --out <file>` (spec 6.4), run from the workspace: Task
 * `<n>`'s text from the approved copy, byte for byte as `taskText` gives it, written to `--out` and
 * reported as `task <n>: <lines> lines` on stdout. `--out` is confined as `task <plan>`'s is
 * (`confinedOut`, before anything is read and before any git), then `inForce`'s checks, so it refuses
 * as `graph --work` does, with nothing written.
 */
export function taskWork(slug: string, n: number, out: string, env: NodeJS.ProcessEnv): void {
  if (!WORK_SLUG.test(slug)) throw usage(`not a piece of work's slug: ${JSON.stringify(slug)}`);
  const file = confinedOut(out, env);
  const p = inForce(slug, env);
  const task = taskText(p.text, n);
  writeOut(file, task);
  process.stdout.write(`task ${n}: ${task.split("\n").length - 1} lines\n`);
}

/**
 * Runs one command and returns its exit code. `check` prints the plan's outline; `graph` prints
 * every milestone's edges, barriers and waves (`plainGraph`); `task` writes Task `<n>`'s text to
 * `--out`, a file in the workspace's `briefs/` (`confinedOut`), and prints `task <n>: <lines> lines`.
 * Each exits 0, 65 on a refusal (the plan's: R71's codes, and for `check` and `graph` the
 * `dependency-*` ones of `checkDependencies`; `out-outside`
 * for an `--out` anywhere else, checked before anything is read, or a symlink, pipe or linked file there,
 * `workspace-unregistered` for `task` run in a workspace `factory-init` didn't make, or `bad-file`
 * for a file that can't be read or written), 64 on a usage error.
 * `graph --work` and `task --work` do the same from the approved plan and the records
 * (`graphWork`, `taskWork`), refusing also `plan-unpromoted`, `plan-drift`, `unrecorded-merge`,
 * `ancestry-unknown`, `bad-run-record`, the workspace's refusals (65) and `git-failed` (70).
 * Nothing of the plan's text goes to stdout or stderr but the outline's titles, and `graph`'s task
 * numbers, paths, names and barrier spans.
 */
export function main(argv: string[]): number {
  let args: PlanArgs;
  try {
    args = parsePlanArgs(argv);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-plan: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    if ("work" in args) {
      if (args.command === "graph") process.stdout.write(graphWork(args.work, process.env));
      else taskWork(args.work, args.n, args.out, process.env);
      return 0;
    }
    const out = args.command === "task" ? confinedOut(args.out) : "";
    let text: string;
    try {
      text = readFileSync(resolve(args.plan), "utf8");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "unreadable";
      throw new FactoryError("bad-file", `can't read the plan (${code})`, 65);
    }
    if (args.command === "check") {
      const plan = readPlan(text);
      checkDependencies(plan, text);
      process.stdout.write(outline(plan));
      return 0;
    }
    if (args.command === "graph") {
      process.stdout.write(plainGraph(text));
      return 0;
    }
    const task = taskText(text, args.n);
    writeOut(out, task);
    process.stdout.write(`task ${args.n}: ${task.split("\n").length - 1} lines\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-plan: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
