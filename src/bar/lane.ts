import { join } from "node:path";
import { isRepoRelative, isReservedMainBranch, reservedMainBranchMessage } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { OID } from "../guard/repo.ts";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";
import { WORK_SLUG } from "../run/args.ts";
import type { RunRecord } from "../run/status.ts";
import { workState } from "../work/merged.ts";
import type { RunMerge } from "../work/merged.ts";
import { readRecords } from "../work/records.ts";
import { readStatus } from "../work/status-file.ts";

/*
 * The lane (spec 5.1.3, 5.1.6; S42; calls 2, 26, 50): derived from the work's evidence, never from
 * what the coordinator declares. The most demanding lane shown wins, in the order full, light,
 * survey, none. The evidence is `STATUS.md`'s lines, the work's run records, the recorded merges,
 * and whether the plan or the design file is present at any commit of `work/<slug>` not on the main
 * branch, or at its tip: a file added and then removed in the range still shows, since the
 * coordinator's git rules can't rewrite the range but at its tip (Known residual 8).
 */

export type Lane = "full" | "light" | "survey" | "none";

/** A survey's slug: `onboarding`, or `resurvey<yyyymmdd>` with an optional letter. */
export const SURVEY_SLUG = /^(onboarding|resurvey\d{8}[a-z]?)$/;

export type LaneEvidence = {
  /** `STATUS.md`'s lines, none when there is no file. */
  statusLines: string[];
  /** `<promote.plan-dir>/<slug>.md` at any commit of the range, or at the tip (`pathInRange`). */
  planInRange: boolean;
  /** `<promote.design-dir>/<slug>.md` likewise. */
  designInRange: boolean;
  /** The work's runs (their `work` is the slug). */
  runs: RunRecord[];
  /** Each run of the work's merge state (`workState`). */
  merged: Map<string, RunMerge>;
  slug: string;
  /** The commit of `work/<slug>` the range was read at (a full sha); none when there is no work branch. */
  tip?: string;
  /** The main branch's commit the range is bounded by (a full sha); none when there is no work branch. */
  below?: string;
};

/** The roles any run of which shows the full lane (the design reviewer's, a survey excepted, is apart). */
const FULL_ROLES = ["design-checker", "architecture-reviewer", "scenario-writer", "verifier", "final-reviewer"];

/** A promoted plan's line (`plan-v2: promoted 1a2b3c4`; spec 5.1.3 names it without the sha). */
const PROMOTED = /^plan-v[1-9]\d*: promoted(?:\s|$)/;
/** An approved change note's line (`change-v2: approved`). */
const APPROVED = /^change-v([1-9]\d*): approved(?:\s|$)/;

const unknownAncestry = (message: string): FactoryError => new FactoryError("ancestry-unknown", message, 65);
const badConfig = (message: string): FactoryError => new FactoryError("bad-config", message, 65);
const exitOf = (status: number | null): string => (status === null ? "signal" : String(status));

/**
 * The lane `e` shows, the most demanding first, with what showed it (`evidence`, `STATUS.md`'s
 * first, then the range's, then each run's in id order). A survey's slug shown to be light or full
 * takes that lane and `survey` true: it needs the survey review too. Pure.
 */
export function laneOf(e: LaneEvidence): { lane: Lane; survey: boolean; evidence: string[] } {
  const survey = SURVEY_SLUG.test(e.slug);
  const runs = e.runs.filter((r) => r.work === e.slug);
  const full: string[] = [];
  if (e.statusLines.some((l) => PROMOTED.test(l))) full.push("a promoted plan");
  if (e.planInRange) full.push(`a plan file on work/${e.slug}`);
  if (!survey && e.designInRange) full.push(`a design file on work/${e.slug}`);
  for (const r of runs) {
    if (r.milestone !== undefined) full.push(`${r.id} has milestone ${r.milestone}`);
    if (FULL_ROLES.includes(r.role) || (!survey && r.role === "design-reviewer")) full.push(`${r.role} run ${r.id}`);
  }
  if (full.length > 0) return { lane: "full", survey, evidence: full };

  const light: string[] = [];
  for (const l of e.statusLines) {
    const m = APPROVED.exec(l);
    if (m) light.push(`change-v${m[1] ?? ""} approved`);
  }
  for (const r of runs) {
    // A record from before kinds were recorded counts as a builder's: the more demanding reading.
    if (e.merged.get(r.id) === "merged" && (r.kind === undefined || r.kind === "builder")) light.push(`merged builder run ${r.id}`);
  }
  if (light.length > 0) return { lane: "light", survey, evidence: light };

  if (survey) return { lane: "survey", survey: true, evidence: ["a survey's slug"] };
  return { lane: "none", survey: false, evidence: [] };
}

/**
 * The lane as `factory-land`, `factory-bar show` and the messages print it, by its first evidence:
 * `light (change-v1 approved; no plan, no milestone)`, `full (a promoted plan)`; a survey's slug in
 * another lane adds `and its survey review`.
 */
export function describeLane(r: { lane: Lane; survey: boolean; evidence: readonly string[] }): string {
  const parts = [r.evidence[0] ?? "nothing shows a lane"];
  if (r.lane === "light") parts.push("no plan, no milestone");
  if (r.survey && r.lane !== "survey") parts.push("and its survey review");
  return `${r.lane} (${parts.join("; ")})`;
}

/** `main`, when it is a branch name `main-branch` may hold, as the settings' check takes it; else `bad-config`. */
function checkedMain(main: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(main) || main.includes("..") || /[/.]$/.test(main) || main.endsWith(".lock")) {
    throw badConfig(`main-branch is not a branch name: ${escapeControls(main)}`);
  }
  if (isReservedMainBranch(main)) throw badConfig(reservedMainBranchMessage(main));
  return main;
}

function checkedSlug(slug: string): string {
  if (!WORK_SLUG.test(slug)) throw new FactoryError("usage", "not a piece of work's slug", 64);
  return slug;
}

/** `work/<slug>`'s tip, or `undefined` when there is no such branch; a git failure is `ancestry-unknown`. */
function workTip(g: PinnedGit, repo: string, slug: string): string | undefined {
  const r = g.read(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `refs/heads/work/${checkedSlug(slug)}^{commit}`]);
  const sha = r.stdout.trim();
  if (r.status === 1 && sha === "") return undefined;
  if (r.status !== 0 || !OID.test(sha)) throw unknownAncestry(`git can't read work/${slug}'s tip (exit ${exitOf(r.status)})`);
  return sha;
}

/** `tip`, the commit of `work/<slug>` a caller read, when it is a full sha; else `ancestry-unknown`. */
function checkedTip(slug: string, tip: string): string {
  if (!OID.test(tip)) throw unknownAncestry(`work/${checkedSlug(slug)}'s tip to read is not a commit's full sha`);
  return tip;
}

/** The main branch's commit (`refs/heads/<main>`, read once); a git failure or no such branch is `ancestry-unknown`. */
function mainTip(g: PinnedGit, repo: string, main: string): string {
  const r = g.read(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `refs/heads/${checkedMain(main)}^{commit}`]);
  const sha = r.stdout.trim();
  if (r.status !== 0 || !OID.test(sha)) throw unknownAncestry(`git can't read ${main}'s head (exit ${exitOf(r.status)})`);
  return sha;
}

/** `below`, the main branch's commit a caller read, when it is a full sha; else `ancestry-unknown`. */
function checkedBelow(main: string, below: string): string {
  if (!OID.test(below)) throw unknownAncestry(`${checkedMain(main)}'s commit to read below is not a commit's full sha`);
  return below;
}

/**
 * Whether `path` (repo-relative, read literally) is present at any commit of `work/<slug>` not on
 * `main`, or at its tip: a commit of the range that touches it (`git log --full-history` over every
 * parent, so a file added and removed on a merged run's branch still shows), or the tip holding it
 * (`cat-file --batch-check`). The tip is `tip` when given (a full sha), never the branch by name;
 * else the branch is read; the range's bound is `below` when given (a full sha), never `main` by
 * name; else `main` is read once. False when there is no work branch. Every git call is a read through
 * `pinnedGit`, with literal pathspecs; a git failure is `ancestry-unknown` (65).
 */
export function pathInRange(g: PinnedGit, repo: string, main: string, slug: string, path: string, tip?: string, below?: string): boolean {
  checkedMain(main);
  if (path === "" || /[\u0000-\u001f\u007f]/.test(path)) throw badConfig(`not a path in the repo: ${escapeControls(path)}`);
  if (below !== undefined) checkedBelow(main, below);
  const commit = tip === undefined ? workTip(g, repo, slug) : checkedTip(slug, tip);
  if (commit === undefined) return false;
  const bound = below ?? mainTip(g, repo, main);
  const log = g.read(repo, [
    "--literal-pathspecs",
    "log",
    "--full-history",
    "--no-renames",
    "--format=%H",
    "--end-of-options",
    commit,
    `^${bound}`,
    "--",
    path,
  ]);
  if (log.status !== 0) throw unknownAncestry(`git log of work/${slug} for ${escapeControls(path)} failed (exit ${exitOf(log.status)})`);
  const shas = log.stdout.split("\n").filter((l) => l !== "");
  if (!shas.every((s) => OID.test(s))) throw unknownAncestry(`git log of work/${slug} printed a line that isn't a sha`);
  if (shas.length > 0) return true;
  const asked = `${commit}:${path}`;
  const at = g.read(repo, ["cat-file", "--batch-check"], { input: `${asked}\n` });
  if (at.status !== 0) throw unknownAncestry(`git cat-file --batch-check at work/${slug}'s tip failed (exit ${exitOf(at.status)})`);
  const line = at.stdout.replace(/\n$/, "");
  if (line === `${asked} missing`) return false;
  if (/^[0-9a-f]{40}(?:[0-9a-f]{24})? [a-z]+ \d+$/.test(line)) return true;
  throw unknownAncestry(`git cat-file --batch-check at work/${slug}'s tip answered a line it doesn't know`);
}

/** `key`, a repo-relative folder, in the form a path in a tree takes (`docs/plans`, or `""` for the top). */
export function folderOf(c: Effective, key: string): string {
  const dir = c.values.get(key)?.value;
  if (dir === undefined || dir === "") throw badConfig(`${key} is not set`);
  if (!isRepoRelative(dir) || /[\u0000-\u001f\u007f]/.test(dir)) {
    throw badConfig(`${key} is not a folder relative to the repo: ${escapeControls(dir)}`);
  }
  return dir
    .split("/")
    .filter((part) => part !== "" && part !== ".")
    .join("/");
}

const inFolder = (dir: string, name: string): string => (dir === "" ? name : `${dir}/${name}`);

/**
 * The evidence of work `slug` (5.1.3): `STATUS.md`'s lines (`readStatus`, a link or anything but a
 * regular file `record-unreadable`), every record (`readRecords`) and the work's own by `work`,
 * the merges (`workState`, when `work/<slug>` exists), and whether `<promote.plan-dir>/<slug>.md`
 * and `<promote.design-dir>/<slug>.md` are in the range (`pathInRange`), all at one commit of
 * `work/<slug>`, which the evidence's `tip` holds: `tip` when given (a full sha), never the branch
 * by name; else the branch read once, here. The range is bounded by one commit of the main branch,
 * which the evidence's `below` holds: `below` when given (a full sha), never `main` by name; else
 * `main` read once, here. The repo is the settings' `repo` (the recorded one,
 * `useRecordedRepo`). Refusals are 65: `bad-config`, `bad-run-record`, `record-unreadable`,
 * `ancestry-unknown`.
 */
export function gatherEvidence(o: {
  workspace: string;
  slug: string;
  c: Effective;
  g: PinnedGit;
  main: string;
  tip?: string;
  below?: string;
}): LaneEvidence {
  const slug = checkedSlug(o.slug);
  const main = checkedMain(o.main);
  if (o.below !== undefined) checkedBelow(main, o.below);
  const repo = o.c.values.get("repo")?.value;
  if (repo === undefined || repo === "") throw badConfig("repo is not set");
  const planDir = folderOf(o.c, "promote.plan-dir");
  const designDir = folderOf(o.c, "promote.design-dir");

  const status = readStatus(o.workspace, slug, "record-unreadable");
  const statusLines = status === undefined ? [] : status.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  const runsDir = join(o.workspace, "runs");
  const records = readRecords(runsDir);
  const runs = records.filter((r) => r.work === slug);

  const tip = o.tip === undefined ? workTip(o.g, repo, slug) : checkedTip(slug, o.tip);
  if (tip === undefined) {
    return { statusLines, planInRange: false, designInRange: false, runs, merged: new Map(), slug };
  }
  const below = o.below ?? mainTip(o.g, repo, main);
  const merged = workState(o.g, repo, runsDir, slug, main, records, { tip, below }).runs;
  const planInRange = pathInRange(o.g, repo, main, slug, inFolder(planDir, `${slug}.md`), tip, below);
  const designInRange = pathInRange(o.g, repo, main, slug, inFolder(designDir, `${slug}.md`), tip, below);
  return { statusLines, planInRange, designInRange, runs, merged, slug, tip, below };
}
