import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { ALLOWED_MODEL, knownRoles, loadConfig, roleConfig, validate } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { run } from "../lib/proc.ts";
import { parseRunArgs, USAGE } from "./args.ts";
import type { RunArgs } from "./args.ts";
import { claudeArgs, classify } from "./claude.ts";
import { bringBranchBack, collectOutputs, createClone, noWorkerStarted, ownerGitEnv } from "./clone.ts";
import { removeClone, runProcesses, stageInputs, takeClone, workerGone } from "./clone.ts";
import type { TakenClone, WorkerGone } from "./clone.ts";
import { workerSpawnEnv } from "./env.ts";
import { sandboxProfile } from "./profile.ts";
import type { SandboxPaths } from "./profile.ts";
import { composePrompt, resolveRole } from "./roles.ts";
import type { RolePrompt } from "./roles.ts";
import { allocateRunId, nextRunId, workerStatusOf, writeStatus } from "./status.ts";
import type { RunRecord, RunState } from "./status.ts";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
/** How long the runner waits for a finished worker's leftover processes to go, after killing them. */
const REAP_MS = 10_000;
/** How long the runner then waits for the worker's output pipes to close. */
const DRAIN_MS = 5_000;
type EndState = Exclude<RunState, "running">;
const EXIT: Readonly<Record<EndState, number>> = {
  done: 0,
  failed: 1,
  "stopped-limit": 3,
  stopped: 4,
};

export interface RunIo {
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdout: Writable;
  stderr: Writable;
}

/**
 * The run's marker, `FACTORY_RUN=<project>.<id>` in every worker process. Run ids are numbered per
 * workspace, so the project goes in too: a runner kills the processes that carry its marker, and
 * must never reach another factory's run of the same number.
 */
export function runMarker(project: string, id: string): string {
  return `${project}.${id}`;
}

/** Everything a run needs, settled before anything is made. */
interface Plan {
  l: Layout;
  project: string;
  repo: string;
  workspace: string;
  runsDir: string;
  role: RolePrompt;
  model: string;
  effort: string;
  /** The base commit's full id. */
  base: string;
  brief: string;
  prompt: string;
  inputs: string[];
  codeRoot: string;
  extraWritable: string[];
  extraDenyRead: string[];
}

/** Where one run's things go. */
interface Placed {
  id: string;
  runDir: string;
  clone: string;
  runTmp: string;
  branch: string;
  marker: string;
}

function refuse(code: string, message: string): FactoryError {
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

/**
 * Steps 1-5: the settings, the role, the base, the folders above the clones, the brief. Every
 * refusal here comes before anything is made.
 */
function prepare(args: RunArgs, io: RunIo): Plan {
  const l = layout(io.env);
  const c = loadConfig(args.workspace, l);
  const problems = validate(c, knownRoles(c.workspace, l));
  if (problems.length > 0) {
    io.stderr.write(problems.map((p) => `factory-run: ${p}\n`).join(""));
    throw refuse("bad-config", `${problems.length} problem(s) in the settings; factory-config check lists them`);
  }
  const project = setting(c, "project");
  const repo = setting(c, "repo");

  const role = resolveRole(args.role, c.workspace, l.pluginRoot);
  const rc = roleConfig(c, args.role);
  if (!rc.enabled) throw refuse("role-disabled", `roles.${args.role}.enabled is false in this factory`);
  const model = args.model ?? rc.model;
  if (!ALLOWED_MODEL.test(model)) throw refuse("model-below-floor", `model ${model} is below the floor`);
  const effort = args.effort ?? rc.effort;

  const env = ownerGitEnv(io.env);
  if (run("git", ["-C", repo, "rev-parse", "--git-dir"], { env }).status !== 0) {
    throw refuse("bad-repo", `not a git repository: ${repo}`);
  }
  const verify = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${args.base}^{commit}`];
  const base = run("git", ["-C", repo, ...verify], { env });
  if (base.status !== 0) throw refuse("bad-base", `not a commit in the repo: ${args.base}`);

  const stray = ancestorClaudeMd(join(l.worktreesRoot, project));
  if (stray) {
    const why = "would be loaded by every worker, from a folder above its clone: move it";
    throw refuse("ancestor-claude-md", `${stray} ${why}`);
  }
  // Step 5, the integrity snapshot, comes with Task 8.

  if (!existsSync(args.brief)) throw refuse("missing-brief", `no such brief: ${args.brief}`);
  const brief = readFileSync(args.brief, "utf8");
  const prompt = composePrompt(readFileSync(join(l.pluginRoot, "roles/_common.md"), "utf8"), role);
  const runsDir = join(c.workspace, "runs");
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
    base: base.stdout.trim(),
    brief,
    prompt,
    inputs: args.inputs,
    codeRoot: setting(c, "sandbox.code-root"),
    extraWritable: paths(c, "sandbox.writable"),
    extraDenyRead: paths(c, "sandbox.deny-read"),
  };
}

function place(plan: Plan, args: RunArgs, id: string): Placed {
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
  const { home, pluginRoot, workerClaudeDir, factoriesRoot, worktreesRoot } = plan.l;
  return {
    home,
    pluginRoot,
    workerClaudeDir,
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

/** The profile and the environment for a process working in `clone` (the worker, or a step after it). */
function sandboxFor(
  plan: Plan,
  io: RunIo,
  p: Placed,
  clone: string,
  runTmp: string,
): { profile: string; env: Record<string, string> } {
  return {
    profile: sandboxProfile(sandboxPaths(plan, clone, runTmp)),
    env: workerSpawnEnv(io.env, { workerClaudeDir: plan.l.workerClaudeDir, runTmp, runId: p.marker }),
  };
}

function workerArgv(plan: Plan, p: Placed): string[] {
  return claudeArgs({ model: plan.model, effort: plan.effort, promptFile: join(p.clone, ".factory-input/role.md") });
}

function printPlan(plan: Plan, args: RunArgs, io: RunIo): number {
  const p = place(plan, args, args.run ?? nextRunId(plan.runsDir));
  const { profile, env } = sandboxFor(plan, io, p, p.clone, p.runTmp);
  const argv = [SANDBOX_EXEC, "-p", "<profile>", "claude", ...workerArgv(plan, p)];
  const lines = [
    `would run ${p.id} ${plan.role.name}`,
    `id: ${p.id}`,
    `role: ${plan.role.name}`,
    `model: ${plan.model}`,
    `effort: ${plan.effort}`,
    `base: ${plan.base}`,
    `clone: ${p.clone}`,
    `run temp: ${p.runTmp}`,
    `branch: ${plan.role.commits ? p.branch : `${p.branch} (made, never brought back: the role doesn't commit)`}`,
    ...plan.inputs.map((input) => `input: ${input}`),
    ...Object.entries(env).map(([key, value]) => `env: ${key}=${value}`),
    `argv: ${JSON.stringify(argv)}`,
    "profile:",
  ];
  io.stdout.write(`${lines.join("\n")}\n${profile}`);
  return 0;
}

/** Claims the run's folder: the next free id, or the one asked for (`run-exists` when it is taken). */
function claimRunId(runsDir: string, wanted: string | undefined): string {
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

function asFactoryError(e: unknown): FactoryError {
  if (e instanceof FactoryError) return e;
  return new FactoryError("internal-error", e instanceof Error ? e.message : String(e));
}

/** True when `p` settles within `ms`; false (and `p` left alone) otherwise. */
async function within(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  try {
    return await Promise.race([p.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

interface Worker {
  /** Undefined when it couldn't be started. */
  pid: number | undefined;
  code: number | null;
  /** Waits, at most `DRAIN_MS` once the run's processes are gone, for its output to reach the run folder. */
  drain: () => Promise<void>;
}

/**
 * Step 8: starts the worker in a process group of its own (detached, so its pid is the group's
 * id), with no stdin, and waits for it to exit. Its stdout and stderr come through pipes, which the
 * runner writes to `log.jsonl` and `stderr.log`: the run folder is in the workspace, which the
 * sandbox denies, and a worker can't even `fstat` a file there (Node aborts on that at start).
 */
async function runWorker(
  argv: string[],
  o: { profile: string; env: Record<string, string>; cwd: string; runDir: string },
): Promise<Worker> {
  const out = createWriteStream(join(o.runDir, "log.jsonl"), { flags: "wx" });
  const err = createWriteStream(join(o.runDir, "stderr.log"), { flags: "wx" });
  const child = spawn(SANDBOX_EXEC, ["-p", o.profile, "claude", ...argv], {
    cwd: o.cwd,
    env: o.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.pipe(out);
  child.stderr.pipe(err);
  const written = Promise.all([finished(out), finished(err)]).then(
    () => undefined,
    () => undefined,
  );
  const drain = async (): Promise<void> => {
    if (await within(written, DRAIN_MS)) return;
    // Something that outlived the run's processes (one the marker can't see) still holds a pipe.
    child.stdout.destroy();
    child.stderr.destroy();
    out.end();
    err.end();
    await written;
  };
  const code = await new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("exit", (exit) => resolve(exit));
  });
  return { pid: child.pid, code, drain };
}

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Gone already, or never ours.
  }
}

/**
 * Ends what is left of a finished worker: kills its process group and every process carrying
 * the run's marker, waits, and returns the proof that none is left. Throws `worker-alive` when
 * that takes longer than `REAP_MS`.
 */
async function reap(pgid: number, marker: string): Promise<WorkerGone> {
  const deadline = Date.now() + REAP_MS;
  for (;;) {
    kill(-pgid);
    for (const pid of runProcesses(marker)) kill(pid);
    try {
      return workerGone(pgid, marker);
    } catch (e) {
      if (!(e instanceof FactoryError) || e.code !== "worker-alive" || Date.now() >= deadline) throw e;
    }
    await sleep(100);
  }
}

/** Steps 6-11, from the claimed id on. Every way out writes a final status: no run stays `running`. */
async function start(plan: Plan, args: RunArgs, io: RunIo): Promise<number> {
  const p = place(plan, args, claimRunId(plan.runsDir, args.run));
  const { l } = plan;
  writeFileSync(join(p.runDir, "brief.md"), plan.brief);
  writeFileSync(join(p.runDir, "prompt.md"), plan.prompt);
  const started = new Date();
  let rec: RunRecord = {
    id: p.id,
    role: plan.role.name,
    model: plan.model,
    effort: plan.effort,
    ...(args.milestone !== undefined ? { milestone: args.milestone } : {}),
    base: plan.base,
    branch: p.branch,
    clone: p.clone,
    startedAt: started.toISOString(),
    pid: process.pid,
    state: "running",
    fetched: false,
    integrity: [],
  };
  writeStatus(p.runDir, rec);
  io.stdout.write(`run ${p.id} ${rec.role}\n`);

  const warn = (e: FactoryError): void => void io.stderr.write(`factory-run: ${p.id}: ${e.code}: ${e.message}\n`);
  const finish = (fields: Partial<RunRecord> & { state: EndState }, exitCode = EXIT[fields.state]): number => {
    const ended = new Date();
    rec = { workerStatus: "missing", ...rec, ...fields, endedAt: ended.toISOString() };
    rec.durationMs = ended.getTime() - started.getTime();
    rec.exitCode = exitCode;
    writeStatus(p.runDir, rec);
    return exitCode;
  };
  const summary = (exitCode: number): number => {
    const worker = rec.workerStatus ?? "missing";
    io.stdout.write(`run ${p.id}: ${rec.state}, worker ${worker}, report runs/${p.id}/report.md\n`);
    return exitCode;
  };
  const cleanUp = (gone: WorkerGone): void => {
    try {
      removeClone(gone, p.clone, p.runTmp, l.worktreesRoot);
    } catch (e) {
      warn(asFactoryError(e));
    }
  };

  try {
    // 7. The clone, at the base, with the inputs staged.
    try {
      mkdirSync(dirname(p.clone), { recursive: true });
      createClone({ repo: plan.repo, dir: p.clone, branch: p.branch, base: plan.base, env: io.env });
      mkdirSync(p.runTmp, { mode: 0o700 });
      stageInputs(p.clone, plan.prompt, plan.brief, plan.inputs);
    } catch (e) {
      const err = asFactoryError(e);
      warn(err);
      const code = finish({ state: "failed", reason: err.code }, err.exitCode === 65 ? 65 : 1);
      cleanUp(noWorkerStarted());
      return summary(code);
    }

    // 8. The worker, in the sandbox.
    let worker: Worker;
    try {
      const { profile, env } = sandboxFor(plan, io, p, p.clone, p.runTmp);
      worker = await runWorker(workerArgv(plan, p), { profile, env, cwd: p.clone, runDir: p.runDir });
    } catch (e) {
      warn(asFactoryError(e));
      const code = finish({ state: "failed", reason: "spawn-failed" });
      cleanUp(noWorkerStarted());
      return summary(code);
    }
    if (worker.pid === undefined) {
      await worker.drain();
      const code = finish({ state: "failed", reason: "spawn-failed" });
      cleanUp(noWorkerStarted());
      return summary(code);
    }
    let gone: WorkerGone;
    try {
      gone = await reap(worker.pid, p.marker);
    } catch (e) {
      const err = asFactoryError(e);
      warn(err);
      await worker.drain();
      io.stdout.write(`kept ${p.clone} and ${p.runTmp}: a process of the run may still be there\n`);
      return summary(finish({ state: "failed", reason: err.code }));
    }
    await worker.drain();

    // 9. The outcome, and the outputs.
    const log = readFileSync(join(p.runDir, "log.jsonl"), "utf8").split("\n");
    const outcome = classify(worker.code, log, readFileSync(join(p.runDir, "stderr.log"), "utf8"), new Date());
    let taken: TakenClone | undefined;
    let head: string | undefined;
    let failure: FactoryError | undefined;
    try {
      taken = takeClone(gone, p.clone, l.worktreesRoot);
      const { skipped } = collectOutputs(taken, p.runDir);
      if (skipped > 0) {
        const what = "links, special files or names never collected";
        io.stderr.write(`factory-run: ${p.id}: ${skipped} output entries left behind (${what})\n`);
      }
      // 10. The branch, for a role that commits.
      if (plan.role.commits) {
        const step = sandboxFor(plan, io, p, taken.path, taken.tmp);
        head = bringBranchBack(taken, {
          repo: plan.repo,
          branch: p.branch,
          base: plan.base,
          sandboxPrefix: [SANDBOX_EXEC, "-p", step.profile],
          env: step.env,
          repoEnv: io.env,
          runId: p.marker,
        })?.head;
      }
    } catch (e) {
      failure = asFactoryError(e);
      warn(failure);
    }
    const reportFile = join(p.runDir, "report.md");
    const workerStatus = workerStatusOf(existsSync(reportFile) ? readFileSync(reportFile, "utf8") : undefined);

    // 11. The final status, then the clone.
    const { state, reason, ...details } = outcome;
    const code = finish({
      ...details,
      state: failure ? "failed" : state,
      reason: failure ? failure.code : reason,
      workerStatus,
      ...(head !== undefined ? { head } : {}),
      fetched: head !== undefined,
    });
    if (args.keep || failure) {
      io.stdout.write(`kept ${taken?.path ?? p.clone} and ${p.runTmp}\n`);
    } else {
      cleanUp(gone);
    }
    return summary(code);
  } catch (e) {
    // Anything unforeseen still ends the run's status, and leaves the clone where it is.
    const err = asFactoryError(e);
    warn(err);
    return summary(rec.state === "running" ? finish({ state: "failed", reason: err.code }) : (rec.exitCode ?? 1));
  }
}

/**
 * `factory-run`: starts one worker in a private clone, inside the sandbox, and waits for it. Its
 * first stdout line is `run <id> <role>`, and its last `run <id>: <state>, worker <status>,
 * report runs/<id>/report.md`. Returns the exit code: 0 done, 1 failed, 3 stopped-limit, 64 a
 * usage error, 65 refused before start.
 */
export async function factoryRun(argv: string[], io: RunIo): Promise<number> {
  let args: RunArgs;
  try {
    args = parseRunArgs(argv, io.cwd);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    io.stderr.write(`factory-run: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  let plan: Plan;
  try {
    plan = prepare(args, io);
    if (args.dryRun) return printPlan(plan, args, io);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    io.stderr.write(`factory-run: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
  try {
    return await start(plan, args, io);
  } catch (e) {
    // Only a refusal can come before the run's status exists (`run-exists`).
    if (!(e instanceof FactoryError)) throw e;
    io.stderr.write(`factory-run: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}
