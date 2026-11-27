import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistered, useRecordedRepo } from "../config/repo-record.ts";
import { loadConfig, PROJECT_NAME } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { loadPatterns } from "../guard/patterns.ts";
import { scanRange } from "../guard/scan.ts";
import { repoHooks } from "../init/permissions.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { run } from "../lib/proc.ts";
import type { RunResult } from "../lib/proc.ts";
import { WORK_SLUG } from "../run/args.ts";
import { ownerGitEnv } from "../run/clone.ts";
import { whyRunMayLive } from "../run/control.ts";
import { withLock } from "../run/lock.ts";
import { readRun, runFolders } from "../run/status.ts";
import type { RunRecord } from "../run/status.ts";
import { checkUpgradeState } from "../upgrade/state.ts";

/*
 * `factory-land <slug>`: fast-forwards the main branch to `work/<slug>` in the owner's main
 * checkout, after its own checks, as the one git command it builds itself. An allow rule on `git
 * merge --ff-only` can't hold that command to its one safe form, since git takes options anywhere
 * and negated (`--no-ff`, `--autostash`, any ref: rulings S1, S6); a rule on this tool can, since it
 * takes only a slug, checked against `WORK_SLUG`, and nothing else reaches git. It decides nothing
 * about the merge gate: the final review, the suite run and the owner's yes or a ruling come first
 * (final-and-merge.md); the tool only makes the landing itself narrow.
 */

export const USAGE = "usage: factory-land <slug> [--workspace <dir>]";

export interface LandArgs {
  /** The piece of work's slug (`WORK_SLUG`): the branch landed is `work/<slug>`. */
  slug: string;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/**
 * One slug, which `WORK_SLUG` takes, and `--workspace`, made absolute against `cwd`; any other
 * argument, an option git knows included, throws `usage` (exit 64), before anything else runs.
 */
export function parseLandArgs(argv: string[], cwd: string = process.cwd()): LandArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const [slug, ...more] = parsed.positionals;
  if (slug === undefined) throw usage("no slug");
  if (more.length > 0) throw usage(`unexpected argument: ${more[0] ?? ""}`);
  if (!WORK_SLUG.test(slug)) throw usage(`not a piece of work's slug: ${slug}`);
  const { workspace } = parsed.values;
  if (workspace === "") throw usage("--workspace is empty");
  return { slug, workspace: resolve(cwd, workspace ?? ".") };
}

function setting(c: Effective, key: string): string {
  const value = c.values.get(key)?.value;
  if (value === undefined || value === "") throw refuse("bad-config", `${key} is not set`);
  return value;
}

/** git in `dir`, its `-C`, with the product repo's hooks folder pinned and no fsmonitor, whatever a config says. */
function git(dir: string, hooks: string, args: string[], env: NodeJS.ProcessEnv): RunResult {
  const pins = ["-c", `core.hooksPath=${hooks}`, "-c", "core.fsmonitor=false"];
  return run("git", ["-C", dir, ...pins, ...args], { env });
}

/** `git-failed` (70), with git's first `error:` or `fatal:` line, else its last line. */
function gitFailed(what: string, r: RunResult): FactoryError {
  const lines = r.stderr.trim().split("\n");
  const said = lines.find((l) => /^(?:error|fatal): /.test(l)) ?? lines.at(-1) ?? "";
  return new FactoryError("git-failed", `${what}${said === "" ? "" : `: ${said}`}`, 70);
}

/**
 * Refuses `run-live` while any run may still live: a `running` record whose runner isn't shown
 * gone, or a process carrying a run's marker (`whyRunMayLive`, as `factory-upgrade` checks it). A
 * landing changes the main checkout, which a run going would record as `mainCheckout: changed`. A
 * folder whose record can't be read is passed over: under the runs' lock, which the landing holds,
 * every run that starts has its record.
 */
function refuseLiveRuns(workspace: string, project: string): void {
  const runsDir = join(workspace, "runs");
  for (const name of runFolders(runsDir)) {
    let r: RunRecord;
    try {
      r = readRun(join(runsDir, name));
    } catch {
      continue;
    }
    const why = whyRunMayLive(r, project);
    if (why !== undefined) throw refuse("run-live", `${why}: land once no run is live (factory-run --stop stops one)`);
  }
}

export interface LandOptions {
  /** How long to wait for a held `runs/.lock` (`withLock`'s default when not given). */
  lockWaitMs?: number;
}

/**
 * Fast-forwards the main branch to `work/<slug>` in the main checkout, with exactly `git -C <repo>
 * -c core.hooksPath=<hooks> -c core.fsmonitor=false merge --ff-only --no-edit --no-autostash
 * --no-overwrite-ignore --end-of-options refs/heads/work/<slug>`, where `<hooks>` is the product
 * repo's own hooks folder (`repoHooks`). Returns the line to print. Before any git runs, the
 * workspace must be one `factory-init` made, as `loadConfig` resolved it (`checkRegistered`, rulings
 * S13, S15), at the plugin's migrations (`checkUpgradeState`, R57), and the repo the one it
 * recorded, whose recorded path is the one git is run in (`useRecordedRepo`, S11, S12).
 *
 * Refuses (65) `workspace-unregistered`, `upgrade-pending`, `workspace-newer`, `repo-unrecorded`
 * and `repo-mismatch` as those do; `bad-config` for a project that isn't a project's name or a
 * `main-branch` that isn't a branch of the repo. Then, holding the runs' lock (`lock-busy`, 75, when
 * it stays held), so no run starts until the landing is done, and in this order: `run-live`;
 * `not-on-main` when the main checkout isn't on the main branch; `checkout-dirty` when it has
 * anything uncommitted, untracked files included; `no-branch` when `work/<slug>` is missing;
 * `not-fast-forward` when the main branch isn't an ancestor of it; `nothing-to-land` when they are
 * the same commit; and `guard-hit` when the guard's range scan of what would land finds anything
 * (the merge gate's own check), naming the count and the kinds of hits only. A refusal writes
 * nothing in the main checkout: every read there runs with `--no-optional-locks`. It never stashes
 * (`--no-autostash`), and an ignored file the landing would overwrite fails it
 * (`--no-overwrite-ignore`): uncommitted files in the main checkout are the owner's. A git failure,
 * or a main branch that lands anywhere but the commit scanned, is `git-failed` (70).
 */
export function land(args: LandArgs, env: NodeJS.ProcessEnv = process.env, o: LandOptions = {}): string {
  const l = layout(env);
  const loaded = loadConfig(args.workspace, l);
  checkRegistered(loaded.workspace, l);
  // It changes the repo: never from a workspace that needs an upgrade or is newer than this plugin (R57).
  checkUpgradeState(loaded.workspace, l.pluginRoot);
  const project = setting(loaded, "project");
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `not a project name: ${project}`);
  const main = setting(loaded, "main-branch");
  // From here on, the recorded repo's path, never factory.md's string (rulings S11, S12).
  const { c, repo } = useRecordedRepo(loaded, setting(loaded, "repo"), env);
  const gitEnv = ownerGitEnv(env);
  const hooks = repoHooks(repo, env);
  const read = (gitArgs: string[]): RunResult => git(repo, hooks, ["--no-optional-locks", ...gitArgs], gitEnv);
  const hasRef = (ref: string, what: string): boolean => {
    const r = read(["show-ref", "--verify", "--quiet", ref]);
    if (r.status === 0 || r.status === 1) return r.status === 0;
    throw gitFailed(`git can't read ${what}`, r);
  };
  const commitOf = (ref: string): string => {
    const r = read(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
    if (r.status !== 0) throw gitFailed(`git can't read ${ref}`, r);
    return r.stdout.trim();
  };
  const mainRef = `refs/heads/${main}`;
  if (!hasRef(mainRef, "the main branch")) {
    throw refuse("bad-config", `main-branch ${main} is not a branch of the repo`);
  }
  const branch = `work/${args.slug}`;
  const branchRef = `refs/heads/${branch}`;

  return withLock(
    join(c.workspace, "runs"),
    () => {
      refuseLiveRuns(c.workspace, project);
      const head = read(["symbolic-ref", "--quiet", "HEAD"]);
      if (head.status !== 0 && head.status !== 1) throw gitFailed("git can't read the main checkout's HEAD", head);
      if (head.status === 1 || head.stdout.trim() !== mainRef) {
        throw refuse("not-on-main", `the main checkout at ${repo} isn't on ${main}: the owner switches it back`);
      }
      const status = read(["status", "--porcelain", "--untracked-files=all"]);
      if (status.status !== 0) throw gitFailed("git status failed in the main checkout", status);
      if (status.stdout !== "") {
        const why = "has uncommitted changes: the owner commits or removes them";
        throw refuse("checkout-dirty", `the main checkout at ${repo} ${why}`);
      }
      if (!hasRef(branchRef, "the repo's branches")) throw refuse("no-branch", `${branch} is not a branch of the repo`);
      const old = commitOf(mainRef);
      const tip = commitOf(branchRef);
      const ancestor = read(["merge-base", "--is-ancestor", "--end-of-options", old, tip]);
      if (ancestor.status === 1) {
        throw refuse("not-fast-forward", `${main} has commits ${branch} doesn't hold: bring ${main} into it first`);
      }
      if (ancestor.status !== 0) throw gitFailed(`git can't compare ${main} with ${branch}`, ancestor);
      if (old === tip) throw refuse("nothing-to-land", `${branch} is at ${main}'s head, ${old.slice(0, 7)}`);

      // The merge gate's own check, on exactly what would land, with the workspace as loadConfig resolved it.
      const hits = scanRange(repo, `${old}..${tip}`, loadPatterns(c.workspace, c, env), env);
      if (hits.length > 0) {
        const kinds = [...new Set(hits.map((h) => h.kind))].sort().join(", ");
        throw refuse(
          "guard-hit",
          `${hits.length} hit(s) (${kinds}) in ${main}..${branch}: factory-guard ${main}..${branch} lists them`,
        );
      }

      const ff = ["merge", "--ff-only", "--no-edit", "--no-autostash", "--no-overwrite-ignore"];
      const merged = git(repo, hooks, [...ff, "--end-of-options", branchRef], gitEnv);
      if (merged.status !== 0) throw gitFailed(`git merge --ff-only could not land ${branch}`, merged);
      const now = commitOf(mainRef);
      if (now !== tip) {
        const why = `${main} is at ${now.slice(0, 7)}, not ${branch}'s scanned ${tip.slice(0, 7)}`;
        throw new FactoryError("git-failed", why, 70);
      }
      return `${branch}: landed on ${main}, ${old.slice(0, 7)}..${now.slice(0, 7)}`;
    },
    o.lockWaitMs,
  );
}

/** Exits 0 once the branch has landed; 64 on a usage error, 65 on a refusal, 70 on a git failure, 75 on a held lock. */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): number {
  let args: LandArgs;
  try {
    args = parseLandArgs(argv, cwd);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-land: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    process.stdout.write(`${land(args, env)}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-land: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
