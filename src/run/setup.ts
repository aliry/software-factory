import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";
import { ALLOWED_MODEL, knownRoles, loadConfig, roleConfig, validate } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { run } from "../lib/proc.ts";
import type { RunArgs } from "./args.ts";
import { claudeArgs } from "./claude.ts";
import { createClone, ownerGitEnv, stageInputs } from "./clone.ts";
import { workerSpawnEnv } from "./env.ts";
import { runMarker, sandboxProfile } from "./profile.ts";
import type { SandboxPaths } from "./profile.ts";
import { composePrompt, resolveRole } from "./roles.ts";
import type { RolePrompt } from "./roles.ts";
import { allocateRunId, nextRunId } from "./status.ts";

/*
 * Steps 1-7 of a run: the settings, the role, the base and the brief (`prepare`, before anything
 * is made), the dry run's plan, the run's id, and its clone.
 */

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export interface RunIo {
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdout: Writable;
  stderr: Writable;
}

/** Everything a run needs, settled before anything is made. */
export interface Plan {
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

/**
 * Steps 1-5: the settings, the role, the base, the folders above the clones, the brief. Every
 * refusal here comes before anything is made.
 */
export function prepare(args: RunArgs, io: RunIo): Plan {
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
export function sandboxFor(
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

export function workerArgv(plan: Plan, p: Placed): string[] {
  return claudeArgs({ model: plan.model, effort: plan.effort, promptFile: join(p.clone, ".factory-input/role.md") });
}

/** The dry run: what a run would do, printed, with nothing made. */
export function printPlan(plan: Plan, args: RunArgs, io: RunIo): number {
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

/** Step 7: the clone, at the base, with the run's temp folder and the inputs staged. */
export function makeClone(plan: Plan, p: Placed, io: RunIo): void {
  mkdirSync(dirname(p.clone), { recursive: true });
  createClone({ repo: plan.repo, dir: p.clone, branch: p.branch, base: plan.base, env: io.env });
  mkdirSync(p.runTmp, { mode: 0o700 });
  stageInputs(p.clone, plan.prompt, plan.brief, plan.inputs);
}
