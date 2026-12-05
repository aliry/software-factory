import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { describeLane } from "../bar/lane.ts";
import { barState, barUnmet, notRequiredLine } from "../bar/required.ts";
import { checkRegistered, useRecordedRepo } from "../config/repo-record.ts";
import { isReservedMainBranch, loadConfig, PROJECT_NAME, reservedMainBranchMessage } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { loadPatterns } from "../guard/patterns.ts";
import { scanRange } from "../guard/scan.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { gitFailed, pinnedGit } from "../lib/pinned-git.ts";
import type { RunResult } from "../lib/proc.ts";
import { WORK_SLUG } from "../run/args.ts";
import { refuseLiveRuns } from "../run/control.ts";
import { withLock } from "../run/lock.ts";
import type { RunRecord } from "../run/status.ts";
import { checkUpgradeState } from "../upgrade/state.ts";
import { latestRun, short, taskStates, tn, unrecordedMessage, workState } from "../work/merged.ts";
import type { WorkState } from "../work/merged.ts";
import { readRecords } from "../work/records.ts";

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



/**
 * The first run, in the records' order, that holds an `in-work` task of work `slug` up: the task's
 * latest run (`latestRun`, of any role) when it reads `in-work`, else, for a task whose state is
 * `in-work` (`taskStates`: no run of it merged), its first run that reads so. None when no task is.
 */
function inWorkRun(records: readonly RunRecord[], ws: WorkState, slug: string): RunRecord | undefined {
  const states = taskStates(records, ws, () => false);
  for (const r of records) {
    if (r.work !== slug || r.task === undefined || ws.runs.get(r.id) !== "in-work") continue;
    if (latestRun(records, slug, r.task)?.id === r.id || states.get(r.task) === "in-work") return r;
  }
  return undefined;
}

export interface LandOptions {
  /** How long to wait for a held `runs/.lock` (`withLock`'s default when not given). */
  lockWaitMs?: number;
}

/**
 * Fast-forwards the main branch to `work/<slug>` in the main checkout, with exactly `git -C <repo>
 * -c core.hooksPath=<hooks> -c core.fsmonitor=false -c core.useReplaceRefs=false merge --ff-only
 * --no-edit --no-autostash --no-overwrite-ignore --end-of-options <sha>`, where `<sha>` is the
 * commit of `work/<slug>` that
 * the guard scanned, never the branch by name, which the coordinator's own git could move between
 * the scan and the merge, and `<hooks>` is the product repo's own hooks folder (`repoHooks`), with
 * the pins of `pinnedGit`. Returns the lines to print: each security review the docs-and-tests rule
 * didn't require (`security review[ M<n>]: not required: <why>`, 5.7 item 5), the lane (`lane:
 * <describeLane>`), then the landing's line. Before any git runs, the workspace must be one
 * `factory-init` made, as `loadConfig` resolved it (`checkRegistered`, rulings S13, S15), at the
 * plugin's migrations (`checkUpgradeState`, R57), and the repo the one it recorded, whose recorded
 * path is the one git is run in (`useRecordedRepo`, S11, S12).
 *
 * Refuses (65) `workspace-unregistered`, `upgrade-pending`, `workspace-newer`, `repo-unrecorded`
 * and `repo-mismatch` as those do; `bad-config` for a project that isn't a project's name, a
 * `main-branch` that names a factory branch (`isReservedMainBranch`, before any git runs) or one
 * that isn't a branch of the repo. Then, holding the runs' lock (`lock-busy`, 75, when
 * it stays held), so no run starts until the landing is done, and in this order: `run-live`;
 * `not-on-main` when the main checkout isn't on the main branch; `checkout-dirty` when it has
 * anything uncommitted, untracked files included; `no-branch` when `work/<slug>` is missing;
 * `not-fast-forward` when the main branch isn't an ancestor of it; `nothing-to-land` when they are
 * the same commit; `bar-unmet` when the work, over the range scanned and landed (`<tip> ^<old>`,
 * which `barState` reads by sha, never `work/<slug>` or the main branch by name), doesn't meet its lane's bar (`barState`,
 * `barUnmet`; spec 5.1.3, S42), naming what is missing (a full lane's plan it can't find is its
 * `plan` entry), and the bar's own refusals as `barState` throws them (65: `record-unreadable`,
 * `bad-waiver`, `waiver-unreadable`, `bad-run-record`, `ancestry-unknown`, `bad-config`,
 * `plan-unpromoted` for a promoted plan file it can't read, and `readPlan`'s `fence-unclosed`,
 * `task-outside-milestone`, `task-duplicate` and `no-tasks`; 70: `git-failed` for a workspace git
 * config it can't read the recorded project from), with `git-failed` (70) when `work/<slug>` is at
 * another commit after the bar than before it (a move and a move back between the two reads isn't
 * seen, and changes nothing the bar judged);
 * and `guard-hit` when the guard's range scan of what would land finds anything
 * (the merge gate's own check), naming the count and the kinds of hits only; then the check of the
 * work branch's merges over the range scanned, `<tip> ^<old>` (`workState`, spec 6.4, S31):
 * `unrecorded-merge` for a merge on its first-parent line that `factory-merge` didn't make and
 * record, or a run's own commit a fast-forward put there, and `bad-run-record` for a run record or
 * own-commits file it can't read, never skipped; then `in-work` for a task whose latest run, or,
 * with no run of it merged, any run of it, has its head in the range with no merge of its own
 * (`inWorkRun`): it came in by ancestry alone. A refusal makes no ref, index or worktree change in the main checkout (every
 * read there runs with `--no-optional-locks`), though a `merge-tree` of the check may leave loose
 * objects nothing names. It never stashes
 * (`--no-autostash`), and an ignored file the landing would overwrite fails it
 * (`--no-overwrite-ignore`): uncommitted files in the main checkout are the owner's. A git failure,
 * the check's included, or a main branch that lands anywhere but the commit scanned, is `git-failed` (70).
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
  // The coordinator can edit main-branch: one naming a run's branch would put that run's commits below it (S31).
  if (isReservedMainBranch(main)) throw refuse("bad-config", reservedMainBranchMessage(main));
  // From here on, the recorded repo's path, never factory.md's string (rulings S11, S12).
  const { c, repo } = useRecordedRepo(loaded, setting(loaded, "repo"), env);
  const g = pinnedGit(repo, env);
  const read = (gitArgs: string[]): RunResult => g.read(repo, gitArgs);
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
      // A landing changes the main checkout, which a run going would record as `mainCheckout: changed`.
      refuseLiveRuns(c.workspace, project, "land");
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

      // The bar (5.1.3, S42), in the same lock and before the guard's scan, through the same pinned git,
      // judging `tip ^old` by sha: the range scanned and landed, whatever git does to either branch meanwhile.
      const bar = barState({ workspace: c.workspace, slug: args.slug, c, g, main, l, tip, below: old });
      const unmet = barUnmet(bar);
      if (unmet !== undefined) throw refuse("bar-unmet", unmet);
      // A defence: work/<slug> at another commit after the bar than before it lands nothing. The bar read
      // `tip` by sha, so a move and a move back between these reads isn't seen here, and changes nothing it judged.
      const after = commitOf(branchRef);
      if (after !== tip) {
        throw new FactoryError("git-failed", `${branch} moved from ${tip.slice(0, 7)} to ${after.slice(0, 7)} while the bar was read`, 70);
      }
      const said = [...bar.notRequired.map(notRequiredLine), `lane: ${describeLane(bar)}`];

      // The merge gate's own check, on exactly what would land, with the workspace as loadConfig resolved it.
      const hits = scanRange(repo, `${old}..${tip}`, loadPatterns(c.workspace, c, env), env);
      if (hits.length > 0) {
        const kinds = [...new Set(hits.map((h) => h.kind))].sort().join(", ");
        throw refuse(
          "guard-hit",
          `${hits.length} hit(s) (${kinds}) in ${main}..${branch}: factory-guard ${main}..${branch} lists them`,
        );
      }

      // The work branch's merges (6.4, S31), over exactly the range scanned: a merge or a fast-forward
      // the tool didn't make and record lands nothing, and no record is skipped (`refuseLiveRuns` skips one).
      const runsDir = join(c.workspace, "runs");
      const records = readRecords(runsDir);
      let ws: WorkState;
      try {
        ws = workState(g, repo, runsDir, args.slug, main, records, { tip, below: old });
      } catch (e) {
        // At landing a git answer that is neither yes nor no is a git failure (6.4).
        if (e instanceof FactoryError && e.code === "ancestry-unknown") throw new FactoryError("git-failed", e.message, 70);
        throw e;
      }
      const [first, ...others] = ws.unrecorded;
      if (first !== undefined) {
        throw refuse("unrecorded-merge", unrecordedMessage(first, others.length, records, ws.own, branch));
      }
      // A run's head in the work with no merge of its own came in by ancestry alone, past its own review.
      const stuck = inWorkRun(records, ws, args.slug);
      if (stuck !== undefined) {
        const why = `${stuck.id} (${tn(stuck)})'s head ${short(stuck.head ?? "")} is in ${branch} with no merge of its own`;
        throw refuse("in-work", `${why}: it stops the work as an unrecorded-merge does; ask the owner`);
      }

      // The commit scanned, by its sha, never the branch by name, which may have moved since.
      const ff = ["merge", "--ff-only", "--no-edit", "--no-autostash", "--no-overwrite-ignore"];
      const merged = g.run(repo, [...ff, "--end-of-options", tip]);
      if (merged.status !== 0) throw gitFailed(`git merge --ff-only could not land ${branch}`, merged);
      // A defence: the main branch must now be that commit, whatever ran meanwhile.
      const now = commitOf(mainRef);
      if (now !== tip) {
        const why = `${main} is at ${now.slice(0, 7)}, not ${branch}'s scanned ${tip.slice(0, 7)}`;
        throw new FactoryError("git-failed", why, 70);
      }
      return [...said, `${branch}: landed on ${main}, ${old.slice(0, 7)}..${now.slice(0, 7)}`].join("\n");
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
