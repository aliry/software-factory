import { lstatSync } from "node:fs";
import { join } from "node:path";
import { OID } from "../guard/repo.ts";
import { FactoryError } from "../lib/errors.ts";
import { readNoFollow } from "../lib/no-link.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";
import { MILESTONE_FORM, ROLE_NAME, RUN_ID_FORM, TASK_FORM, WORK_SLUG } from "../run/args.ts";
import { RUN_STATES, runFolders, writeAtomic } from "../run/status.ts";
import type { RunRecord } from "../run/status.ts";

/*
 * The run records and own-commit files every records tool reads (spec 6.4, R112): each record
 * checked before any of it reaches git, each sha by `OID`, so nothing a record says can be read by
 * git as an option or a revision other than one commit's id.
 */

/** A run's own commits, `runs/<id>/own-commits`: one full sha a line, written by the runner before its fetch. */
export const OWN_COMMITS = "own-commits";

const badRecord = (message: string): FactoryError => new FactoryError("bad-run-record", message, 65);
const unknownAncestry = (message: string): FactoryError => new FactoryError("ancestry-unknown", message, 65);

/** True when `v` is absent, or a string `pattern` takes. */
const absentOr = (v: unknown, pattern: RegExp): boolean => v === undefined || (typeof v === "string" && pattern.test(v));
const isPid = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v > 0;
const errCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? "error";

/**
 * `r` as the record of run `id` (its folder's name), or `bad-run-record` (65): an `id` that is its
 * folder's name, of the run-id form; a role name; a pid and a state; `base`, and `head` and
 * `merged` when present, each a full sha (`OID`); `task`, `work` and `milestone`, when present, of
 * their forms (`TASK_FORM`, `WORK_SLUG`, `MILESTONE_FORM`); `commits`, when present, a boolean; and
 * `branch` its own id's, `factory/<id>` or `spike/<id>`. The message names the field, never its value.
 */
export function checkedRun(r: unknown, id: string): RunRecord {
  const where = RUN_ID_FORM.test(id) ? `runs/${id}/run.json` : "a run record";
  if (typeof r !== "object" || r === null || Array.isArray(r)) throw badRecord(`${where} is not a run record`);
  const v = r as Record<string, unknown>;
  const fault = ((): string | undefined => {
    if (!RUN_ID_FORM.test(id) || v.id !== id) return "id is not its folder's name";
    if (typeof v.role !== "string" || !ROLE_NAME.test(v.role)) return "role is not a role name";
    if (!isPid(v.pid)) return "pid is not a pid";
    if (!RUN_STATES.some((s) => s === v.state)) return "state is not a run state";
    if (typeof v.base !== "string" || !OID.test(v.base)) return "base is not a sha";
    if (!absentOr(v.head, OID)) return "head is not a sha";
    if (!absentOr(v.merged, OID)) return "merged is not a sha";
    if (!absentOr(v.task, TASK_FORM)) return "task is not <n>, F<n> or suite";
    if (!absentOr(v.work, WORK_SLUG)) return "work is not a slug";
    if (!absentOr(v.milestone, MILESTONE_FORM)) return "milestone is not a milestone id";
    if (v.commits !== undefined && typeof v.commits !== "boolean") return "commits is not true or false";
    if (v.branch !== `factory/${id}` && v.branch !== `spike/${id}`) return "branch is not its own run's";
    return undefined;
  })();
  if (fault !== undefined) throw badRecord(`${where}: ${fault}`);
  return r as RunRecord;
}

/** Whether a read failed because the file isn't there (`ENOENT`). */
const absent = (e: unknown): boolean => errCode(e) === "ENOENT";

/** `text`'s lines, less the newline that ends the last. */
const linesOf = (text: string): string[] => (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");

/**
 * Every run folder's record in `runsDir` (folders of the run-id form), in id order, each through
 * `checkedRun`; none when there is no `runsDir`. A folder with neither a record nor an own-commits
 * file is one a runner has just claimed, whose first record it writes under the lock: it is
 * skipped, as `liveRuns` skips it. A `runsDir` or run folder that is a link or not a folder, and a `run.json`
 * that is a link or not a regular file, is `record-unreadable` (65, R159), never read through
 * (`lstat`, then `readNoFollow`). Any other record that can't be read is `bad-run-record`.
 */
export function readRecords(runsDir: string): RunRecord[] {
  let root;
  try {
    root = lstatSync(runsDir, { throwIfNoEntry: false });
  } catch (e) {
    throw badRecord(`${runsDir} can't be read (${errCode(e)})`);
  }
  if (root === undefined) return [];
  if (!root.isDirectory()) {
    throw new FactoryError("record-unreadable", `runs is ${root.isSymbolicLink() ? "a link" : "not a folder"}; no record is read through it`, 65);
  }
  let folders: string[];
  try {
    folders = runFolders(runsDir);
  } catch (e) {
    if (absent(e)) return [];
    throw badRecord(`can't list ${runsDir} (${errCode(e)})`);
  }
  const records: RunRecord[] = [];
  for (const id of folders) {
    const dir = join(runsDir, id);
    let st;
    try {
      st = lstatSync(dir, { throwIfNoEntry: false });
    } catch (e) {
      throw badRecord(`runs/${id} can't be read (${errCode(e)})`);
    }
    if (st === undefined) continue;
    if (!st.isDirectory()) {
      throw new FactoryError("record-unreadable", `runs/${id} is ${st.isSymbolicLink() ? "a link" : "not a folder"}; no record is read through it`, 65);
    }
    let text: string | undefined;
    try {
      text = readNoFollow(join(dir, "run.json"), "record-unreadable");
    } catch (e) {
      if (e instanceof FactoryError) throw e;
      throw badRecord(`runs/${id}/run.json can't be read (${errCode(e)})`);
    }
    if (text === undefined) {
      if (readOwnCommits(dir) === undefined) continue;
      throw badRecord(`runs/${id}/run.json can't be read (ENOENT)`);
    }
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      throw badRecord(`runs/${id}/run.json is not JSON`);
    }
    records.push(checkedRun(v, id));
  }
  return records;
}

/**
 * Run folder `runDir`'s own commits, from its `own-commits` file: each line a full sha (`OID`),
 * else `bad-run-record`; `undefined` when there is no file. A file that is a link, a pipe or
 * anything but a regular file with one name is `record-unreadable` (65, S64), never read through
 * (`readNoFollow`).
 */
export function readOwnCommits(runDir: string): string[] | undefined {
  const text = readNoFollow(join(runDir, OWN_COMMITS), "record-unreadable");
  if (text === undefined) return undefined;
  if (text === "") return [];
  const lines = linesOf(text);
  if (!lines.every((line) => OID.test(line))) throw badRecord(`${join(runDir, OWN_COMMITS)} holds a line that isn't a sha`);
  return lines;
}

/** Writes `shas` to `runDir`'s `own-commits`, one a line, through a temp file and a rename (`writeAtomic`). */
export function writeOwnCommits(runDir: string, shas: readonly string[]): void {
  if (!shas.every((sha) => OID.test(sha))) throw badRecord(`an own commit for ${runDir} isn't a sha`);
  writeAtomic(join(runDir, OWN_COMMITS), shas.map((sha) => `${sha}\n`).join(""));
}

/**
 * Which of `shas` the repo holds as a commit, by one `git cat-file --batch-check` with the shas on
 * standard input, each checked against `OID` first (`bad-run-record`). git exiting non-zero (a
 * broken repo), or a line that isn't `<sha> commit <size>` or `<sha> missing` for the sha asked, is
 * `ancestry-unknown` (65).
 */
export function batchCheck(g: PinnedGit, repo: string, shas: readonly string[]): Map<string, "commit" | "missing"> {
  if (!shas.every((sha) => OID.test(sha))) throw badRecord("a sha to look up isn't one");
  const asked = [...new Set(shas)];
  const seen = new Map<string, "commit" | "missing">();
  if (asked.length === 0) return seen;
  const r = g.read(repo, ["cat-file", "--batch-check"], { input: asked.map((sha) => `${sha}\n`).join("") });
  if (r.status !== 0) throw unknownAncestry(`git cat-file --batch-check failed (exit ${r.status ?? "signal"})`);
  const lines = linesOf(r.stdout);
  if (lines.length !== asked.length) throw unknownAncestry("git cat-file --batch-check answered another count of lines");
  for (const [i, sha] of asked.entries()) {
    const line = lines[i] ?? "";
    if (line === `${sha} missing`) seen.set(sha, "missing");
    else if (new RegExp(`^${sha} commit \\d+$`).test(line)) seen.set(sha, "commit");
    else throw unknownAncestry(`git cat-file --batch-check: ${sha.slice(0, 7)} is not a commit`);
  }
  return seen;
}

/**
 * Every run's own commits, sha to run id: every `own-commits` file, whether its run has a head or
 * not. The runner writes the file before it fetches, so a record with a `commits` field (every
 * record since 0.4.0) and a `head` but no file is `bad-run-record` (R125): a deleted file must not
 * make its commits nobody's. A record with no `commits` field (from before 0.4.0, an upgraded
 * workspace's), a `head` and no file is read as `git rev-list <head> ^<base>`, which can only
 * count more as its own, skipped when that head is `missing` (`batchCheck`).
 * A sha two runs claim stays the first's: the files' in id order, then the fallback's.
 */
export function ownCommitsByRun(
  g: PinnedGit,
  repo: string,
  runsDir: string,
  records: readonly RunRecord[],
): Map<string, string> {
  const by = new Map<string, string>();
  const older: { id: string; head: string; base: string }[] = [];
  for (const r of records) {
    const own = readOwnCommits(join(runsDir, r.id));
    if (own !== undefined) {
      for (const sha of own) if (!by.has(sha)) by.set(sha, r.id);
    } else if (r.head !== undefined) {
      if (r.commits !== undefined) throw badRecord(`runs/${r.id}/run.json has a head and no ${OWN_COMMITS} file`);
      older.push({ id: r.id, head: r.head, base: r.base });
    }
  }
  if (older.length === 0) return by;
  const heads = batchCheck(g, repo, older.map((r) => r.head));
  for (const r of older) {
    if (heads.get(r.head) !== "commit") continue;
    if (!OID.test(r.base)) throw badRecord(`runs/${r.id}/run.json: base is not a sha`);
    const list = g.read(repo, ["rev-list", "--end-of-options", r.head, `^${r.base}`]);
    if (list.status !== 0) throw unknownAncestry(`git rev-list of ${r.id}'s own commits failed (exit ${list.status ?? "signal"})`);
    for (const sha of list.stdout.split("\n").filter((l) => l !== "")) {
      if (!OID.test(sha)) throw unknownAncestry(`git rev-list of ${r.id}'s own commits printed a line that isn't a sha`);
      if (!by.has(sha)) by.set(sha, r.id);
    }
  }
  return by;
}
