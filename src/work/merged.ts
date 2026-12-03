import { isReservedMainBranch, reservedMainBranchMessage } from "../config/resolve.ts";
import { OID } from "../guard/repo.ts";
import { FactoryError } from "../lib/errors.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";
import { WORK_SLUG } from "../run/args.ts";
import type { RunRecord } from "../run/status.ts";
import { batchCheck, checkedRun, ownCommitsByRun } from "./records.ts";

/*
 * What is merged (spec 5.4, 6.4 "What counts as merged", "The work branch's merges", `in-work`;
 * calls 18, 20, 29). "Merged" comes only from a merge the tool made and recorded, never from
 * ancestry. Every record is checked (`checkedRun`) before any of it reaches git, and the git calls
 * are the spec's cost paragraph's: one `cat-file --batch-check`, one `rev-list --no-walk --parents
 * --stdin`, one `rev-list --first-parent --parents <tip> ^<below>`, one `rev-list <tip> ^<below>`
 * for `in-work`; then, for each unrecorded two-parent commit on the first-parent list (a bring-in or
 * not), one `merge-base --is-ancestor` and one `merge-tree --write-tree`, and per recorded merge off
 * the first-parent list one `merge-base --is-ancestor`. Besides those, `ownCommitsByRun` adds, for
 * records from before 0.4.0 with a head and no own-commits file, one `cat-file --batch-check` and
 * one `rev-list` per such record. Everything else is a comparison in memory.
 */

/** A run line's last field (6.4 `--tasks`): `-` for a run with no head. */
export type RunMerge = "merged" | "in-work" | "unmerged" | "missing" | "-";

/** A task line's state (5.4), in the order it is decided. */
export type TaskState = "merged" | "in-work" | "live" | "dropped" | "ended";

/** A commit on the work branch's first-parent line the tool didn't make: `unrecorded-merge <sha> <run>|-`. */
export interface UnrecordedMerge {
  sha: string;
  /** The run whose recorded head is its second parent, or whose own commit it is; else none. */
  run: string | undefined;
}

/** A commit's short form, as the tools print it. */
export const short = (sha: string): string => sha.slice(0, 7);

/** A run's task as the tools print it: `T5`, `F2`, `suite`, or `-` for none. */
export const tn = (r: RunRecord): string => (r.task === undefined ? "-" : /^\d+$/.test(r.task) ? `T${r.task}` : r.task);

/**
 * `unrecorded-merge`'s message for the first commit on `branch` the tool didn't make, and how many
 * more there are, worded once for `factory-merge`, `factory-land` and `factory-plan` (spec 6.4).
 */
export function unrecordedMessage(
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

export interface WorkState {
  /** Each run of the work's, by id: what git and the records say of its head and merge. */
  runs: Map<string, RunMerge>;
  unrecorded: UnrecordedMerge[];
  /** How many of the work's runs have a recorded head git no longer has. */
  headsMissing: number;
  /** `ownCommitsByRun`'s map, which `unrecordedMessage` takes. */
  own: Map<string, string>;
}

const badRecord = (message: string): FactoryError => new FactoryError("bad-run-record", message, 65);
const unknownAncestry = (message: string): FactoryError => new FactoryError("ancestry-unknown", message, 65);

/** A plain branch name, which `refs/heads/<name>` makes a ref and never a revision expression. */
const BRANCH_NAME = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)[A-Za-z0-9._/-]+(?<![./])$/;

const exitOf = (status: number | null): string => (status === null ? "signal" : String(status));

/** Each record through `checkedRun`, so no field reaches git unchecked; a `merged` needs a `head`. */
function checkedAll(records: readonly RunRecord[]): void {
  for (const r of records) {
    checkedRun(r, r.id);
    if (r.merged !== undefined && r.head === undefined) throw badRecord(`runs/${r.id}/run.json: merged with no head`);
  }
}

interface Listed {
  sha: string;
  parents: string[];
  tree: string;
}

/**
 * The commits `tip` adds over `below` on its first-parent line, each with its parents and tree:
 * one `git rev-list --first-parent --parents --format=%T`, which prints `commit <sha> <parents>`
 * then the tree, for each.
 */
function firstParentLine(g: PinnedGit, repo: string, tip: string, below: string): Listed[] {
  const r = g.read(repo, ["rev-list", "--first-parent", "--parents", "--format=%T", "--end-of-options", tip, `^${below}`]);
  if (r.status !== 0) throw unknownAncestry(`git rev-list of the work branch's first-parent line failed (exit ${exitOf(r.status)})`);
  const lines = r.stdout.split("\n").filter((l) => l !== "");
  if (lines.length % 2 !== 0) throw unknownAncestry("git rev-list of the work branch's first-parent line answered an odd count of lines");
  const listed: Listed[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const [word, sha, ...parents] = (lines[i] ?? "").split(" ");
    const tree = lines[i + 1] ?? "";
    if (word !== "commit" || sha === undefined || !OID.test(sha) || !parents.every((p) => OID.test(p)) || !OID.test(tree)) {
      throw unknownAncestry("git rev-list of the work branch's first-parent line printed a line that isn't a commit");
    }
    listed.push({ sha, parents, tree });
  }
  return listed;
}

/** `git merge-base --is-ancestor a b`: exit 0 yes, 1 no, anything else `ancestry-unknown`. */
function isAncestor(g: PinnedGit, repo: string, a: string, b: string): boolean {
  const r = g.read(repo, ["merge-base", "--is-ancestor", "--end-of-options", a, b]);
  if (r.status === 0 || r.status === 1) return r.status === 0;
  throw unknownAncestry(`git merge-base --is-ancestor of ${a.slice(0, 7)} failed (exit ${exitOf(r.status)})`);
}

/** The tree git's own merge of `a` and `b` gives, or `undefined` for a conflict (exit 1). */
function mergedTree(g: PinnedGit, repo: string, a: string, b: string): string | undefined {
  const r = g.read(repo, ["merge-tree", "--write-tree", "--end-of-options", a, b]);
  if (r.status === 1) return undefined;
  const tree = r.stdout.split("\n")[0] ?? "";
  if (r.status !== 0 || !OID.test(tree)) throw unknownAncestry(`git merge-tree of ${a.slice(0, 7)} failed (exit ${exitOf(r.status)})`);
  return tree;
}

/** The first run, in the records' order, whose recorded head is `sha`. */
const headOwner = (records: readonly RunRecord[], sha: string | undefined): string | undefined =>
  sha === undefined ? undefined : records.find((r) => r.head === sha)?.id;

/**
 * The check of the work branch's merges over an already-read first-parent line: each commit that
 * is a run's own (from `own`, whatever its parents, call 29) is unrecorded; each with two parents
 * or more must be a recorded merge (its parents the record's: two, the head second, else
 * `bad-run-record`) or a bring-in of `below` (two parents, the second an ancestor of `below`, the
 * tree `merge-tree`'s), else it is unrecorded, naming the run whose head is its second parent.
 */
function judgeLine(
  g: PinnedGit,
  repo: string,
  records: readonly RunRecord[],
  own: Map<string, string>,
  line: readonly Listed[],
  below: string,
): UnrecordedMerge[] {
  const unrecorded: UnrecordedMerge[] = [];
  for (const c of line) {
    const owner = own.get(c.sha);
    if (owner !== undefined) {
      unrecorded.push({ sha: c.sha, run: owner });
      continue;
    }
    if (c.parents.length < 2) continue;
    const recorded = records.filter((r) => r.merged === c.sha);
    if (recorded.length > 0) {
      for (const r of recorded) {
        if (c.parents.length !== 2 || c.parents[1] !== r.head) {
          throw badRecord(`runs/${r.id}/run.json: merged is not a merge of its head`);
        }
      }
      continue;
    }
    const [first, second] = c.parents;
    if (
      c.parents.length === 2 &&
      first !== undefined &&
      second !== undefined &&
      isAncestor(g, repo, second, below) &&
      mergedTree(g, repo, first, second) === c.tree
    ) {
      continue;
    }
    unrecorded.push({ sha: c.sha, run: headOwner(records, c.parents[1]) });
  }
  return unrecorded;
}

/**
 * The commits on `tip`'s first-parent line above `below` that the tool didn't make, in the line's
 * order (newest first): `factory-merge`, `graph --work` and `--tasks` pass the work branch and the
 * main branch's refs, `factory-land` the tip it scanned and the main branch's old sha. `own` is
 * `ownCommitsByRun`'s map; `records` every record read, each checked before anything reaches git.
 * A git failure is `ancestry-unknown`; a recorded merge on the line that isn't its run's head's
 * merge is `bad-run-record` (both 65).
 */
export function checkWorkMerges(
  g: PinnedGit,
  repo: string,
  records: readonly RunRecord[],
  own: Map<string, string>,
  tip: string,
  below: string,
): UnrecordedMerge[] {
  checkedAll(records);
  return judgeLine(g, repo, records, own, firstParentLine(g, repo, tip, below), below);
}

/**
 * Work `slug`'s state from its records and git (5.4, 6.4): every own-commits file read
 * (`ownCommitsByRun`, so a record with `commits`, a head and no file is `bad-run-record`, R125),
 * the check of the work branch's merges over `refs/heads/work/<slug> ^refs/heads/<mainBranch>`,
 * and for each run of the work its `RunMerge`. `records` is every record of the workspace (each
 * run's own commits count, whatever its work); the runs map holds the work's alone. `range`, when
 * given, is the range by sha instead (`factory-land`'s, the one its guard scanned). A `mainBranch`
 * that names a factory branch (`isReservedMainBranch`) is `bad-config` (65).
 */
export function workState(
  g: PinnedGit,
  repo: string,
  runsDir: string,
  slug: string,
  mainBranch: string,
  records: readonly RunRecord[],
  range?: { tip: string; below: string },
): WorkState {
  if (!WORK_SLUG.test(slug)) throw new FactoryError("usage", "not a piece of work's slug", 64);
  if (range === undefined && !BRANCH_NAME.test(mainBranch)) throw new FactoryError("bad-config", "main-branch is not a branch name", 65);
  if (isReservedMainBranch(mainBranch)) throw new FactoryError("bad-config", reservedMainBranchMessage(mainBranch), 65);
  checkedAll(records);
  const own = ownCommitsByRun(g, repo, runsDir, records);
  const tip = range?.tip ?? `refs/heads/work/${slug}`;
  const below = range?.below ?? `refs/heads/${mainBranch}`;
  const mine = records.filter((r) => r.work === slug);

  // Every recorded head and merge first, so no later call is given a sha git lacks (call 20).
  const looked = batchCheck(g, repo, mine.flatMap((r) => [r.head, r.merged].filter((s): s is string => s !== undefined)));
  const present = (sha: string): boolean => looked.get(sha) === "commit";

  const merges = [...new Set(mine.flatMap((r) => (r.merged !== undefined && present(r.merged) ? [r.merged] : [])))];
  const parentsOf = new Map<string, string[]>();
  if (merges.length > 0) {
    const r = g.read(repo, ["rev-list", "--no-walk", "--parents", "--stdin"], { input: merges.map((m) => `${m}\n`).join("") });
    if (r.status !== 0) throw unknownAncestry(`git rev-list --no-walk of the recorded merges failed (exit ${exitOf(r.status)})`);
    // `--no-walk` orders its output by commit date, not by its input: each line is read by its first field.
    for (const l of r.stdout.split("\n").filter((x) => x !== "")) {
      const [sha, ...parents] = l.split(" ");
      if (sha === undefined || !OID.test(sha) || !parents.every((p) => OID.test(p))) {
        throw unknownAncestry("git rev-list --no-walk printed a line that isn't a commit");
      }
      parentsOf.set(sha, parents);
    }
    if (!merges.every((m) => parentsOf.has(m))) throw unknownAncestry("git rev-list --no-walk left out a recorded merge");
  }
  for (const r of mine) {
    if (r.merged === undefined || !present(r.merged)) continue;
    const parents = parentsOf.get(r.merged) ?? [];
    if (parents.length !== 2 || parents[1] !== r.head) throw badRecord(`runs/${r.id}/run.json: merged is not a merge of its head`);
  }

  const line = firstParentLine(g, repo, tip, below);
  const unrecorded = judgeLine(g, repo, records, own, line, below);
  const onLine = new Set(line.map((c) => c.sha));

  const runs = new Map<string, RunMerge>();
  let headsMissing = 0;
  let inWork: Set<string> | undefined;
  for (const r of mine) {
    if (r.head === undefined) {
      runs.set(r.id, "-");
      continue;
    }
    if (!present(r.head)) {
      headsMissing += 1;
      runs.set(r.id, "missing");
      continue;
    }
    if (r.merged !== undefined) {
      if (!present(r.merged)) {
        runs.set(r.id, "missing");
        continue;
      }
      // A landed work's merges are on the main branch, below the first-parent list.
      if (onLine.has(r.merged) || isAncestor(g, repo, r.merged, tip)) {
        runs.set(r.id, "merged");
        continue;
      }
    }
    if (inWork === undefined) {
      const l = g.read(repo, ["rev-list", "--end-of-options", tip, `^${below}`]);
      if (l.status !== 0) throw unknownAncestry(`git rev-list of the work branch failed (exit ${exitOf(l.status)})`);
      const shas = l.stdout.split("\n").filter((x) => x !== "");
      if (!shas.every((s) => OID.test(s))) throw unknownAncestry("git rev-list of the work branch printed a line that isn't a sha");
      inWork = new Set(shas);
    }
    runs.set(r.id, inWork.has(r.head) ? "in-work" : "unmerged");
  }
  return { runs, unrecorded, headsMissing, own };
}

/** The latest run of work `work`'s task `task`, by id, of any role; `undefined` for none. */
export function latestRun(records: readonly RunRecord[], work: string, task: string): RunRecord | undefined {
  let latest: RunRecord | undefined;
  for (const r of records) {
    if (r.work !== work || r.task !== task) continue;
    if (latest === undefined || Number(r.id.slice(1)) > Number(latest.id.slice(1))) latest = r;
  }
  return latest;
}

/**
 * Each task of the work's runs (those `state.runs` holds, with a task), in the order its first run
 * appears: `merged` with a run merged, else `in-work` with a run `in-work`, else `live` with a run
 * `live` says is, else `dropped` when its latest run (by id, of any role) is `handled: dropped`,
 * else `ended` (5.4).
 */
export function taskStates(
  records: readonly RunRecord[],
  state: WorkState,
  live: (r: RunRecord) => boolean,
): Map<string, TaskState> {
  const byTask = new Map<string, RunRecord[]>();
  for (const r of records) {
    if (r.task === undefined || !state.runs.has(r.id)) continue;
    const runs = byTask.get(r.task) ?? [];
    runs.push(r);
    byTask.set(r.task, runs);
  }
  const states = new Map<string, TaskState>();
  for (const [task, runs] of byTask) {
    const merges = runs.map((r) => state.runs.get(r.id));
    const work = runs[0]?.work ?? "";
    if (merges.includes("merged")) states.set(task, "merged");
    else if (merges.includes("in-work")) states.set(task, "in-work");
    else if (runs.some(live)) states.set(task, "live");
    else if (latestRun(runs, work, task)?.handled === "dropped") states.set(task, "dropped");
    else states.set(task, "ended");
  }
  return states;
}
