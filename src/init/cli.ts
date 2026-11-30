import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PROJECT_NAME, isRepoRelative } from "../config/resolve.ts";
import { FactoryError, toFactoryError } from "../lib/errors.ts";
import { isWithin, layout } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { InitFailed, applyInit } from "./apply.ts";
import { ENGINES } from "../engines/index.ts";
import { workerPathOf } from "../run/env.ts";
import { superpowersInstalled, toolChecks } from "./checks.ts";
import { checkPreviewWidth, initSettings, inspectRepo, planInit, targets } from "./plan.ts";
import { previewFolder, previewLines } from "./preview.ts";

export const USAGE = [
  "usage: factory-init <project> --repo <path> [--workspace <dir>] [--scope <folder>] [--git-init [--accept-flagged]] [--dry-run]",
  "       factory-init --check-login",
  "       factory-init --git-preview <folder>",
].join("\n");

export interface InitArgs {
  project: string;
  /** Absolute. */
  repo: string;
  /** Absolute; `~/factories/<project>` when undefined. */
  workspace: string | undefined;
  dryRun: boolean;
  /** Make the repo folder, which holds code but no git, a repo in place first. */
  gitInit: boolean;
  /** With `gitInit`: commit the flagged paths too. */
  acceptFlagged: boolean;
  /** A folder of the repo, relative to its top, that the new `factory.md` names as its `scope` (spec 7.3). */
  scope?: string;
}

/** `--check-login`: only the workers' login check, with no project. */
export interface CheckLoginArgs {
  checkLogin: true;
}

/** `--git-preview <folder>`: a preview of a first commit of a folder that isn't a repo yet, with no project. */
export interface GitPreviewArgs {
  /** Absolute. */
  gitPreview: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** A path `factory.md` can hold on one line: no control characters, no space at either end. */
function checkPath(flag: string, p: string): string {
  if (p === "" || /[\u0000-\u001f\u007f]/.test(p) || p !== p.trim()) throw usage(`--${flag} is not a usable path`);
  return resolve(p);
}

/** A `--scope`: repo-relative (`isRepoRelative`), and a value `factory.md` can hold on one line. */
function checkScope(s: string): string {
  if (/[\u0000-\u001f\u007f]/.test(s) || s !== s.trim() || !isRepoRelative(s)) {
    throw usage("--scope is a folder of the repo, relative to its top, with no ..");
  }
  return s;
}

/**
 * One project name (lowercase letters, digits, hyphens) and `--repo`, `--accept-flagged` only with
 * `--git-init`, `--scope` repo-relative (`checkScope`); or `--check-login` alone; or `--git-preview
 * <folder>` alone. Throws `usage` (exit 64).
 */
export function parseInitArgs(argv: string[]): InitArgs | CheckLoginArgs | GitPreviewArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        repo: { type: "string" },
        workspace: { type: "string" },
        scope: { type: "string" },
        "dry-run": { type: "boolean" },
        "git-init": { type: "boolean" },
        "accept-flagged": { type: "boolean" },
        "check-login": { type: "boolean" },
        "git-preview": { type: "string" },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const { "check-login": checkLogin, "git-preview": gitPreview, ...others } = parsed.values;
  if (checkLogin === true) {
    const alone = parsed.positionals.length === 0 && Object.keys(others).length === 0 && gitPreview === undefined;
    if (!alone) throw usage("--check-login takes nothing else");
    return { checkLogin: true };
  }
  if (gitPreview !== undefined) {
    const alone = parsed.positionals.length === 0 && Object.keys(others).length === 0;
    if (!alone) throw usage("--git-preview takes one folder and nothing else");
    return { gitPreview: checkPath("git-preview", gitPreview) };
  }
  const [project, ...rest] = parsed.positionals;
  if (project === undefined) throw usage("no project name");
  if (rest.length > 0) throw usage("one project name only");
  if (!PROJECT_NAME.test(project)) throw usage("the project name is lowercase letters, digits and hyphens");
  if (parsed.values.repo === undefined) throw usage("no --repo");
  const gitInit = parsed.values["git-init"] === true;
  const acceptFlagged = parsed.values["accept-flagged"] === true;
  if (acceptFlagged && !gitInit) throw usage("--accept-flagged goes with --git-init");
  const ws = parsed.values.workspace;
  const scope = parsed.values.scope;
  return {
    project,
    repo: checkPath("repo", parsed.values.repo),
    workspace: ws === undefined ? undefined : checkPath("workspace", ws),
    dryRun: parsed.values["dry-run"] === true,
    gitInit,
    acceptFlagged,
    ...(scope === undefined ? {} : { scope: checkScope(scope) }),
  };
}

/** `env` with a worker's `PATH` (`workerPathOf`): what an engine's setup lines check against. */
function withWorkerPath(l: Layout, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const PATH = workerPathOf(l, env, ENGINES);
  return PATH === undefined ? { ...env } : { ...env, PATH };
}

/** Every engine's setup lines (its login check), Claude's first, against the workers' `PATH`. */
function setupLines(l: Layout, env: NodeJS.ProcessEnv): string[] {
  const workerEnv = withWorkerPath(l, env);
  return ENGINES.flatMap((engine) => engine.setupLines(l, env, workerEnv));
}

/**
 * Sets up a project (design §9, R28) and returns the exit code. It prints each action, then
 * `profile:`, `repo:` and the `check` lines, the toolchain's last (`toolChecks`, spec 8.3); a check
 * only reports. After the `repo:` line come `repo: holds work` for an adopted repo with work, and
 * `repo: uncommitted: <n> changed, <m> untracked` for one with uncommitted changes: counts only,
 * never a name (spec 4.1, 4.3). With `--git-init`, the folder is made a repo first and then
 * adopted (spec 4.2). With `--scope`, the new `factory.md` names that folder as its scope (spec 7.3).
 * 64 on a usage error, 65 on a refusal (nothing is changed then), 1 when an action fails (what it
 * made is removed then, and a `left behind:` line names whatever couldn't be), 130 or 143 when
 * SIGINT or SIGTERM stopped it (cleaned up the same way). With `--check-login` it runs only the
 * login check (`checkLoginOnly`), and with `--git-preview` only the preview (`gitPreviewOnly`).
 */
export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let parsed: InitArgs | CheckLoginArgs | GitPreviewArgs;
  try {
    parsed = parseInitArgs(argv);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-init: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  if ("checkLogin" in parsed) return checkLoginOnly(env);
  if ("gitPreview" in parsed) return gitPreviewOnly(parsed.gitPreview, env);
  const args = parsed;
  try {
    const l = layout(env);
    const actions = planInit(args, l, env);
    const { repo } = targets(args, l);
    // Before any action, so a repo this run creates reads as the new repo it was.
    const info = inspectRepo(repo, env, { gitInit: args.gitInit, project: args.project });
    const codeRoot = initSettings(args, l, env, info).values.get("sandbox.code-root")?.value;
    const profileCreated = actions.some((a) => a.kind === "write" && a.path === l.profileFile);
    const repoCreated = actions.some((a) => a.kind === "git-init" && a.path === repo);
    const out: string[] = actions.map((a) => `${a.kind} ${a.path}`);
    if (args.dryRun) out.push("dry run: nothing was changed");
    else await applyInit(actions, env);

    out.push(profileCreated ? `profile: created ${l.profileFile}` : "profile: kept");
    const claudeMd = repoCreated || existsSync(join(repo, "CLAUDE.md"));
    out.push(`repo: ${repoCreated ? "created" : "adopted"}${claudeMd ? "" : ", no CLAUDE.md"}`);
    if (info.work) out.push("repo: holds work");
    const u = info.uncommitted;
    if (u !== undefined && u.changed + u.untracked > 0) {
      out.push(`repo: uncommitted: ${u.changed} changed, ${u.untracked} untracked`);
    }
    out.push(`check superpowers: ${superpowersInstalled(l) ? "installed" : "missing"}`);
    out.push(...setupLines(l, env));
    if (codeRoot !== undefined && isWithin(repo, codeRoot)) out.push("check code-root: ok");
    else {
      out.push(`check code-root: outside ${codeRoot ?? "(unset)"}`);
      out.push(`  set sandbox.code-root in ${l.profileFile} to the folder that holds the owner's repos`);
    }
    out.push(...toolChecks(env, undefined, l));
    process.stdout.write(out.map((line) => `${line}\n`).join(""));
    return 0;
  } catch (e) {
    const err = toFactoryError(e);
    process.stderr.write(`factory-init: ${err.code}: ${err.message}\n`);
    if (e instanceof InitFailed && e.leftBehind.length > 0) {
      process.stderr.write(`factory-init: left behind: ${e.leftBehind.join(", ")}\n`);
    }
    return err.exitCode;
  }
}

/**
 * `--check-login`: the workers' login checks of a full run (every engine's `setupLines`, Claude's
 * first, in the workers' environment, against the real workers' folder and token), and nothing
 * else. Exits 0 whatever it finds; 65 only when HOME is unusable.
 */
function checkLoginOnly(env: NodeJS.ProcessEnv): number {
  try {
    const l = layout(env);
    const lines = setupLines(l, env);
    process.stdout.write(lines.map((line) => `${line}\n`).join(""));
    return 0;
  } catch (e) {
    const err = toFactoryError(e);
    process.stderr.write(`factory-init: ${err.code}: ${err.message}\n`);
    return err.exitCode;
  }
}

/**
 * `--git-preview <folder>`: prints `previewLines` (names, sizes and counts only) and exits 0; 65
 * on a refusal, a folder too wide (`checkPreviewWidth`) refused before anything in it is listed; 1
 * when git fails. Nothing is changed.
 */
function gitPreviewOnly(folder: string, env: NodeJS.ProcessEnv): number {
  try {
    checkPreviewWidth(folder, layout(env));
    process.stdout.write(previewLines(previewFolder(folder, env)).map((line) => `${line}\n`).join(""));
    return 0;
  } catch (e) {
    const err = toFactoryError(e);
    process.stderr.write(`factory-init: ${err.code}: ${err.message}\n`);
    return err.exitCode;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
