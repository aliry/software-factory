import { createHash } from "node:crypto";
import { join } from "node:path";
import { recordedProject } from "../config/repo-record.ts";
import { EFFORTS, floorOf, meetsFloor, paceSettings, ROLES } from "../config/resolve.ts";
import type { Effective, Effort, Floor } from "../config/resolve.ts";
import { OID } from "../guard/repo.ts";
import { FactoryError } from "../lib/errors.ts";
import { escaped } from "../lib/escape.ts";
import type { Layout } from "../lib/paths.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";
import { readPlan } from "../plan/read.ts";
import type { RoleKind } from "../run/roles.ts";
import type { RunRecord } from "../run/status.ts";
import { approvedPlan } from "../work/approved.ts";
import { batchCheck, ownCommitsByRun, readOwnCommits, readRecords } from "../work/records.ts";
import { folderOf, gatherEvidence, laneOf, SURVEY_SLUG } from "./lane.ts";
import type { Lane, LaneEvidence } from "./lane.ts";
import { changedPaths, instructionLinks, linkedPath, pathClass, rawEntries } from "./paths.ts";
import { readWaivers, waivedSet, waiverFloor } from "./waivers.ts";
import type { WaiverEvent } from "./waivers.ts";

/*
 * What a work must have run before it lands (spec 5.1.3's requirements, 5.2; S42, S43; calls 2, 6,
 * 20, 21, 48): the lane's checks, each met by a counted run of the work or lifted by the work's
 * waiver (never the task review or the suite run). A counted run is of the library role required,
 * `done` with `DONE` or `DONE_WITH_CONCERNS`, not closed, with no integrity entry, and at or above
 * its floor as the work's waivers lower it. The light lane's security review and suite run must be
 * at a base that has every merged builder head as an ancestor (or is it): `merge-base
 * --is-ancestor` through `pinnedGit`, replace refs off (R192), every sha `OID`-checked and looked up
 * (`batchCheck`) first, so a head the repo lacks is missing, never a pass. A full-lane merged
 * builder run with no milestone counts only after a counted final review (else `earlyRuns`), and is
 * then covered by its own task review or a final review holding its head (only the task review under
 * a `final-review` waiver). The full lane's milestones are the plan's (`readPlan`): the promoted
 * plan (`approvedPlan`) when its `<sha7>` names a commit of `work/<slug>` holding it, else, with no
 * line `approvedPlan` parses, the copy at `work/<slug>`'s tip; a `<sha7>` naming no such commit, a
 * later version's line with no `<sha7>`, or no copy at all, is the `missing` entry `plan`, which no
 * waiver lifts, never the milestones read as none; and any a merged builder run names. The
 * coordinator's commits, the one-parent commits of the range no run claims (`ownCommitsByRun`), and
 * in the survey and None lanes the range's diff from the merge base, may touch only the promotion
 * paths, as regular files (`uncovered`; R192). Unless `security.review-docs-and-tests` is `true`, a
 * range's security review (the light work's, each milestone's) is lifted (`notRequired`) when its
 * merged builder runs changed only docs and tests (5.7 item 5; R185 to R192, R196), and the light
 * one's base needs only the heads of its runs that changed code (R191).
 */

/** A required check: its name, its milestone for a milestone's check, and the run a task review is of. */
export type Check = { name: string; milestone?: string; forRun?: string };

export type BarState = {
  /** The work's slug, which the message names. */
  slug: string;
  lane: Lane;
  /** A survey's slug: it needs the survey review in any lane (`laneOf`). */
  survey: boolean;
  /** What showed the lane (`laneOf`). */
  evidence: string[];
  /** Each check met, with the run that met it and how (`r0212 reviewed builder r0211 (3f4e5d6)`). */
  met: { check: Check; run: string; note: string }[];
  /**
   * Each check with no counted run (`none`, `none at 3f4e5d6`, `none at or after 9a8b7c6`, or
   * `r0211's head 3f4e5d6 is not in the repo` when a sha it must test isn't there). For an ancestry check,
   * `forRun` names the run whose head no counted run's base holds, or whose sha is gone. A full lane whose
   * plan can't be read has the entry `plan` first (`none: no plan copy at work/<slug>'s tip`, `none:
   * plan-v<n>'s <sha7> is not a commit of work/<slug> holding it`), which no waiver lifts.
   */
  missing: { check: Check; why: string }[];
  /** The work's runs of a required check's role (or of a custom role) that don't count, with why. */
  setAside: { run: string; role: string; why: string }[];
  /**
   * The coordinator's commits no check covers: `<sha7> "<path>"` (the first path outside the
   * promotion paths, or not a regular file's, through `escaped`, cut to 120 characters then `...`),
   * `<sha7> (no path)`, and in the survey and None lanes the range as `<merge-base7>..<head7> "<path>"`.
   */
  uncovered: string[];
  /** Full-lane merged builder runs with no milestone before any counted final review. */
  earlyRuns: string[];
  /** The work's waived items, each with the owner's words from the block that waived it. */
  waived: { item: string; said: string }[];
  /** Each check the lane requires that a waived item lifted, with its milestone, and the owner's words that lifted it. */
  waivedChecks: { check: Check; said: string }[];
  /**
   * Each security review the docs-and-tests rule lifted (spec 5.7 item 5; R190): `docs and tests only
   * (<n> paths)`, `n` the distinct paths over the range's merged builder runs.
   */
  notRequired: { check: Check; why: string }[];
};

/** Each check's library role, and the waiver item that lifts it (none for the task review and the suite run). */
const CHECKS: Record<string, { role: string; item?: string }> = {
  "task review": { role: "task-reviewer" },
  "security review": { role: "security-reviewer", item: "security-review" },
  "suite run": { role: "builder" },
  "design check": { role: "design-checker", item: "design-check" },
  "design review": { role: "design-reviewer", item: "design-review" },
  "design security review": { role: "security-reviewer", item: "design-security-review" },
  "architecture review": { role: "architecture-reviewer", item: "architecture-review" },
  "scenario writer": { role: "scenario-writer", item: "scenarios" },
  verifier: { role: "verifier", item: "scenarios" },
  "final review": { role: "final-reviewer", item: "final-review" },
  "survey review": { role: "design-reviewer", item: "design-review" },
};

/** A library role's kind, as the plugin's role files say; every other library role is a reviewer. */
const KIND_OF: Record<string, RoleKind> = {
  builder: "builder",
  "stand-in-builder": "builder",
  architect: "writer",
  "scenario-writer": "writer",
};

const ENDED_AS = new Set(["BLOCKED", "NEEDS_CONTEXT", "missing"]);
const isEffort = (e: string): e is Effort => (EFFORTS as readonly string[]).includes(e);
const sha7 = (sha: string): string => sha.slice(0, 7);
const idNumber = (id: string): number => Number(id.slice(1));
const unknownAncestry = (message: string): FactoryError => new FactoryError("ancestry-unknown", message, 65);
const badRecord = (message: string): FactoryError => new FactoryError("bad-run-record", message, 65);

/**
 * Whether `r` counts as a run of library role `role` at `floor` (5.1.3): of that role and its kind
 * (else `custom role` for a custom role, `another role` for another library role's record, `wrong
 * kind` for a record of another kind: none stands in for a library check); not stopped (`stopped (<reason>)`); `done` (else its state); `DONE` or
 * `DONE_WITH_CONCERNS` (else its `workerStatus`, `missing` when it has none or another); not closed
 * (`closed`); no integrity entry (`integrity`); its model and effort meeting `floor` (`below its
 * floor`). Pure.
 */
export function countedRun(r: RunRecord, role: string, floor: Floor): { counted: true } | { counted: false; why: string } {
  const no = (why: string): { counted: false; why: string } => ({ counted: false, why });
  if (!ROLES.includes(r.role) || !ROLES.includes(role)) return no("custom role");
  if (r.role !== role) return no("another role");
  if (r.kind !== undefined && r.kind !== (KIND_OF[role] ?? "reviewer")) return no("wrong kind");
  if (r.state === "stopped" || r.state === "stopped-limit") {
    // A record's reason reaches a message: only a word of the runner's form is quoted.
    const reason = r.reason !== undefined && /^[A-Za-z0-9_-]{1,40}$/.test(r.reason) ? r.reason : r.state;
    return no(`stopped (${reason})`);
  }
  if (r.state !== "done") return no(r.state);
  if (r.workerStatus !== "DONE" && r.workerStatus !== "DONE_WITH_CONCERNS") {
    return no(r.workerStatus !== undefined && ENDED_AS.has(r.workerStatus) ? r.workerStatus : "missing");
  }
  if (r.handled !== undefined) return no("closed");
  if (r.integrity.length > 0) return no("integrity");
  if (!isEffort(r.effort) || !meetsFloor(r.model, r.effort, floor)) return no("below its floor");
  return { counted: true };
}

/** One required check: which runs may meet it, and the heads its base must hold (an ancestry check). */
type Requirement = {
  check: Check;
  fits: (r: RunRecord) => boolean;
  /** For a task review, the head reviewed. */
  at?: { run: string; head: string };
  /** For an ancestry check, the merged builder runs whose heads its base must hold. */
  heads?: { run: string; head: string; merge?: string; present: boolean }[];
};

const noMilestone = (r: RunRecord): boolean => r.milestone === undefined;

/** `git merge-base --is-ancestor a b` through `pinnedGit` (replace refs off): exit 0 yes, 1 no, else `ancestry-unknown`. */
function isAncestor(g: PinnedGit, repo: string, a: string, b: string): boolean {
  if (!OID.test(a) || !OID.test(b)) throw badRecord("a sha to compare isn't one");
  if (a === b) return true;
  const r = g.read(repo, ["merge-base", "--is-ancestor", "--end-of-options", a, b]);
  if (r.status === 0 || r.status === 1) return r.status === 0;
  throw unknownAncestry(`git merge-base --is-ancestor of ${sha7(a)} and ${sha7(b)} failed (exit ${r.status ?? "signal"})`);
}

/**
 * The work's merged builder runs. One with a recorded merge whose head or merge the repo lacks still
 * needs its checks: its head is then a head no base can be shown to hold.
 */
function mergedBuilders(ev: LaneEvidence): RunRecord[] {
  const isBuilder = (r: RunRecord): boolean => r.kind === undefined || r.kind === "builder";
  return ev.runs.filter(
    (r) => isBuilder(r) && r.head !== undefined && (ev.merged.get(r.id) === "merged" || (r.merged !== undefined && ev.merged.get(r.id) === "missing")),
  );
}

/**
 * The required checks of `lane` (5.1.3's table), for the work's runs and merges; `planMilestones`
 * are the plan's (`M<n>`). The no-milestone runs' are `barState`'s.
 */
function requirements(lane: Lane, survey: boolean, ev: LaneEvidence, c: Effective, runsDir: string, planMilestones: string[]): Requirement[] {
  const reqs: Requirement[] = [];
  const merged = mergedBuilders(ev);
  const taskReview = (b: RunRecord): Requirement => {
    const head = b.head ?? "";
    return { check: { name: "task review", forRun: b.id }, fits: (r) => r.base === head, at: { run: b.id, head } };
  };
  const heads = merged.map((r) => ({ run: r.id, head: r.head ?? "", merge: r.merged, present: ev.merged.get(r.id) === "merged" }));

  if (lane === "light") {
    reqs.push(...merged.map(taskReview));
    if (merged.length > 0) reqs.push({ check: { name: "security review" }, fits: noMilestone, heads });
    const committedNothing = (r: RunRecord): boolean => (readOwnCommits(join(runsDir, r.id)) ?? []).length === 0;
    reqs.push({
      check: { name: "suite run" },
      fits: (r) => noMilestone(r) && r.head === undefined && r.branch.startsWith("factory/") && committedNothing(r),
      heads,
    });
  }
  if (lane === "full") {
    reqs.push({ check: { name: "design check" }, fits: noMilestone });
    reqs.push({ check: { name: "design review" }, fits: noMilestone });
    // Only the plugin's defaults may lift it: a project or profile line never lowers the bar (5.1.4).
    if (c.layers.defaults.entries.get("security.review-designs") !== "false") {
      reqs.push({ check: { name: "design security review" }, fits: noMilestone });
    }
    const milestones = [...new Set([...planMilestones, ...merged.flatMap((r) => (r.milestone === undefined ? [] : [r.milestone]))])];
    for (const m of milestones) {
      for (const name of ["architecture review", "security review", "scenario writer", "verifier"]) {
        reqs.push({ check: { name, milestone: m }, fits: (r) => r.milestone === m });
      }
    }
    reqs.push(...merged.filter((r) => r.milestone !== undefined).map(taskReview));
    reqs.push({ check: { name: "final review" }, fits: noMilestone });
  }
  if (lane === "survey" || survey) reqs.push({ check: { name: "survey review" }, fits: () => true });
  return reqs;
}

/** A line the lane reads as a promoted plan's (`laneOf`'s form, with or without the sha): its `<n>`. */
const LANE_PROMOTED = /^plan-v([1-9]\d*): promoted(?:\s|$)/;
/** A regular file's entry of `ls-tree -z --full-tree`: its blob's id. */
const FILE_ENTRY = /^(?:100644|100755) blob ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t/;

const inDir = (dir: string, name: string): string => (dir === "" ? name : `${dir}/${name}`);

/** git's id of a blob holding `bytes`, in `oid`'s hash (as `approved.ts` compares a plan's copy). */
function blobIdOf(bytes: Buffer, oid: string): string {
  const hash = createHash(oid.length === 64 ? "sha256" : "sha1");
  hash.update(`blob ${bytes.length}\0`);
  hash.update(bytes);
  return hash.digest("hex");
}

/** `path`'s blob at commit `rev` when it is a regular file there (`ls-tree`), else undefined; a git failure is `ancestry-unknown`. */
function fileAt(g: PinnedGit, repo: string, rev: string, path: string): string | undefined {
  const r = g.read(repo, ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", "--end-of-options", rev, "--", path]);
  if (r.status !== 0) throw unknownAncestry(`git ls-tree of ${sha7(rev)} failed (exit ${r.status ?? "signal"})`);
  const m = FILE_ENTRY.exec(r.stdout);
  return m !== null && r.stdout === `${m[0]}${path}\0` ? m[1] : undefined;
}

/**
 * The full lane's plan milestones (`M<n>`) (S42, R192; the controller's rulings on T11b). With a
 * `plan-v<n>: promoted <sha7>` line in `STATUS.md` (`approvedPlan`'s), the promoted plan, when its
 * `<sha7>` names a commit of `work/<slug>` whose `<promote.plan-dir>/<slug>.md` is byte for byte that
 * plan and no later line the lane reads as promoted names another version. With no line
 * `approvedPlan` parses (none, a bare one, or one with a trailing space), the copy at `work/<slug>`'s
 * tip (the evidence's `tip`, by sha), read through `pinnedGit`, never the working tree. A `<sha7>`
 * naming no such commit, a later version's line with no `<sha7>`, or no copy at the tip is no throw:
 * the milestones are none and `none` says why, for `barState`'s `plan` entry, which no waiver lifts,
 * so the milestones are never read as none at the landing. `readPlan`'s refusals, `approvedPlan`'s (a promoted plan file it
 * can't read) and a git failure (`ancestry-unknown`) are thrown (65).
 */
function planMilestones(o: { workspace: string; c: Effective; g: PinnedGit }, repo: string, ev: LaneEvidence): { milestones: string[]; none?: string } {
  const { g } = o;
  const milestones = (text: string): string[] => readPlan(text).milestones.map((m) => `M${m.n}`);
  const path = inDir(folderOf(o.c, "promote.plan-dir"), `${ev.slug}.md`);
  const tip = ev.tip;
  const plan = approvedPlan(o.workspace, ev.slug);
  if (plan !== undefined) {
    let last: string | undefined;
    for (const l of ev.statusLines) last = LANE_PROMOTED.exec(l)?.[1] ?? last;
    if (last !== String(plan.version)) {
      return { milestones: [], none: `none: plan-v${last ?? "?"}'s promoted line, after plan-v${plan.version}'s, names no <sha7>` };
    }
    const promoted = commitOf(g, repo, plan.promoted);
    const blob = promoted === undefined || tip === undefined || !isAncestor(g, repo, promoted, tip) ? undefined : fileAt(g, repo, promoted, path);
    if (blob === undefined || blobIdOf(plan.text, blob) !== blob) {
      return { milestones: [], none: `none: plan-v${plan.version}'s ${plan.promoted} is not a commit of work/${ev.slug} holding it` };
    }
    return { milestones: milestones(plan.text.toString("utf8")) };
  }
  const blob = tip === undefined ? undefined : fileAt(g, repo, tip, path);
  if (blob === undefined) return { milestones: [], none: `none: no plan copy at work/${ev.slug}'s tip` };
  const r = g.read(repo, ["cat-file", "blob", blob]);
  if (r.status !== 0) throw unknownAncestry(`git cat-file of work/${ev.slug}:${path} failed (exit ${r.status ?? "signal"})`);
  return { milestones: milestones(r.stdout) };
}

/** A side's mode a promotion path may have: a regular file's, or none (absent). */
const REGULAR = new Set(["100644", "100755", "000000"]);

/**
 * Whether `path` is one of `slug`'s promotion paths (5.1.3): `<promote.design-dir>/<slug>*.md`,
 * `<promote.plan-dir>/<slug>.md`, and for a survey's slug `<promote.design-dir>/current-system.md`
 * and the root `CLAUDE.md`. Compared literally.
 */
function promotionPath(c: Effective, slug: string): (path: string) => boolean {
  const design = folderOf(c, "promote.design-dir");
  const prefix = inDir(design, slug);
  const exact = new Set([inDir(folderOf(c, "promote.plan-dir"), `${slug}.md`)]);
  if (SURVEY_SLUG.test(slug)) {
    exact.add(inDir(design, "current-system.md"));
    exact.add("CLAUDE.md");
  }
  return (path) =>
    exact.has(path) || (path.startsWith(prefix) && path.endsWith(".md") && path.length >= prefix.length + 3 && !path.slice(prefix.length).includes("/"));
}

/** The most of a worker-chosen path a message shows. */
const PATH_SHOWN = 120;

/** `path` as a refusal quotes it: cut to `PATH_SHOWN` characters (then `...`), through `escaped`. */
const shownPath = (path: string): string => (path.length > PATH_SHOWN ? `${escaped(path.slice(0, PATH_SHOWN))}...` : escaped(path));

/** The first entry outside the promotion paths, or with a side whose mode isn't a regular file's (R192). */
function firstOutside(entries: readonly { path: string; modes: [string, string] }[], allowed: (path: string) => boolean): string | undefined {
  return entries.find((e) => !REGULAR.has(e.modes[0]) || !REGULAR.has(e.modes[1]) || !allowed(e.path))?.path;
}

/** `ref`'s commit, by `rev-parse --verify --quiet`; `undefined` when there is none; a git failure is `ancestry-unknown`. */
function commitOf(g: PinnedGit, repo: string, ref: string): string | undefined {
  const r = g.read(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  const sha = r.stdout.trim();
  if (r.status === 1 && sha === "") return undefined;
  if (r.status !== 0 || !OID.test(sha)) throw unknownAncestry(`git can't read ${ref} (exit ${r.status ?? "signal"})`);
  return sha;
}

/**
 * The coordinator's commits no check covers (5.1.3; R192), as `BarState.uncovered` holds them: each
 * commit of `work/<slug>` at `tip` (the evidence's, by sha) not on the main branch at `below` (the
 * evidence's, by sha) (`rev-list
 * --parents`, over every parent) with one parent (or none) that no run claims (`ownCommitsByRun`),
 * read by `diff-tree --raw --no-renames --ignore-submodules=none -z`, listing no path or a path
 * outside the promotion paths or not a regular file's; and, in the survey and None lanes, the
 * range's `diff --raw --no-renames --ignore-submodules=none -z <merge-base> <tip>` under the same
 * rule. None when there is no work branch (`tip` or `below` undefined). Every read is through `pinnedGit`
 * (replace refs off) and every sha `OID`-checked; a git failure is `ancestry-unknown`.
 */
function coordinatorCommits(
  o: { g: PinnedGit; c: Effective; slug: string; main: string },
  repo: string,
  runsDir: string,
  lane: Lane,
  tip: string | undefined,
  below: string | undefined,
): string[] {
  const { g } = o;
  if (tip === undefined || below === undefined) return [];
  const allowed = promotionPath(o.c, o.slug);
  const own = ownCommitsByRun(g, repo, runsDir, readRecords(runsDir));
  const uncovered: string[] = [];

  const list = g.read(repo, ["rev-list", "--parents", "--end-of-options", tip, `^${below}`]);
  if (list.status !== 0) throw unknownAncestry(`git rev-list --parents of work/${o.slug} failed (exit ${list.status ?? "signal"})`);
  for (const line of list.stdout.split("\n").filter((l) => l !== "")) {
    const [sha = "", ...parents] = line.split(" ");
    if (!OID.test(sha) || !parents.every((p) => OID.test(p))) {
      throw unknownAncestry(`git rev-list --parents of work/${o.slug} printed a line that isn't a commit`);
    }
    if (parents.length > 1 || own.has(sha)) continue;
    const args = ["diff-tree", "--no-commit-id", "-r", "--raw", "--no-renames", "--ignore-submodules=none", "-z"];
    // A commit with no parent is read against the empty tree, so its paths show.
    if (parents.length === 0) args.push("--root");
    const d = g.read(repo, [...args, "--end-of-options", sha]);
    if (d.status !== 0) throw unknownAncestry(`git diff-tree of ${sha7(sha)} failed (exit ${d.status ?? "signal"})`);
    const entries = rawEntries(d.stdout, `git diff-tree of ${sha7(sha)}`);
    if (entries.length === 0) {
      uncovered.push(`${sha7(sha)} (no path)`);
      continue;
    }
    const out = firstOutside(entries, allowed);
    if (out !== undefined) uncovered.push(`${sha7(sha)} ${shownPath(out)}`);
  }

  if (lane === "survey" || lane === "none") {
    const mb = g.read(repo, ["merge-base", "--end-of-options", below, tip]);
    const base = mb.stdout.trim();
    if (mb.status !== 0 || !OID.test(base)) throw unknownAncestry(`git merge-base of work/${o.slug} and ${o.main} failed (exit ${mb.status ?? "signal"})`);
    const d = g.read(repo, ["diff", "--raw", "--no-renames", "--ignore-submodules=none", "-z", "--end-of-options", base, tip]);
    if (d.status !== 0) throw unknownAncestry(`git diff of work/${o.slug} from its merge base failed (exit ${d.status ?? "signal"})`);
    const out = firstOutside(rawEntries(d.stdout, `git diff of work/${o.slug}`), allowed);
    if (out !== undefined) uncovered.push(`${sha7(base)}..${sha7(tip)} ${shownPath(out)}`);
  }
  return uncovered;
}

/** `docs and tests only (<n> paths)`. */
const docsAndTestsWhy = (n: number): string => `docs and tests only (${n} paths)`;

/**
 * The docs-and-tests rule (spec 5.7 item 5; R185 to R192, R196; amendment T42 e1) over `reqs`, for
 * each security review of a range (the light work's, each milestone's) holding a merged builder run;
 * a range with none keeps its review (R190). Each run's paths are `changedPaths` from its base to its
 * head; a run whose head, merge or base the repo lacks, or whose diff lists no path, changed code
 * (R192). When a run would count as docs and tests only, the trees at the range's two ends (its first
 * run's base, by id, and the evidence's tip of `work/<slug>`) give the instruction links' targets
 * (`instructionLinks`), and every run's paths are classed again, a path at or under a target
 * (`linkedPath`, matched as a literal path, never a glob) being code. With no run of code and no
 * link unfollowed, the review goes to `notRequired`; else the light review's base needs only the
 * heads of the runs that changed code (R191), or every merged head when a link is unfollowed. A
 * failed read is `ancestry-unknown`.
 */
function docsAndTests(
  o: { g: PinnedGit },
  repo: string,
  ev: LaneEvidence,
  reqs: readonly Requirement[],
  promptFiles: readonly string[],
): { reqs: Requirement[]; notRequired: BarState["notRequired"] } {
  const { g } = o;
  const merged = mergedBuilders(ev).sort((a, b) => idNumber(a.id) - idNumber(b.id));
  const runsOf = (q: Requirement): RunRecord[] =>
    q.check.name !== "security review" ? [] : merged.filter((r) => q.check.milestone === undefined || r.milestone === q.check.milestone);
  if (!reqs.some((q) => runsOf(q).length > 0)) return { reqs: [...reqs], notRequired: [] };

  const looked = batchCheck(g, repo, [...new Set(merged.flatMap((r) => [r.base, r.head ?? ""]))]);
  const has = (sha: string | undefined): sha is string => sha !== undefined && looked.get(sha) === "commit";
  const paths = new Map<string, { path: string; modes: string[] }[]>();
  for (const r of merged) {
    if (ev.merged.get(r.id) === "merged" && has(r.base) && has(r.head)) paths.set(r.id, changedPaths(g, repo, r.base, r.head));
  }
  const codeRun = (r: RunRecord, targets: readonly string[]): boolean => {
    const entries = paths.get(r.id) ?? [];
    return entries.length === 0 || entries.some((e) => pathClass(e.path, e.modes, promptFiles) === "code" || linkedPath([e.path], targets));
  };
  const trees = new Map<string, ReturnType<typeof instructionLinks>>();

  const notRequired: BarState["notRequired"] = [];
  const out: Requirement[] = [];
  for (const q of reqs) {
    const runs = runsOf(q);
    if (runs.length === 0 || runs.every((r) => codeRun(r, []))) {
      out.push(q);
      continue;
    }
    let unfollowed = false;
    const targets: string[] = [];
    // The first run's base as `batchCheck` found it; the tip the evidence was read at.
    for (const end of [has(runs[0]?.base) ? runs[0]?.base : undefined, ev.tip]) {
      if (end === undefined) {
        unfollowed = true;
        continue;
      }
      let links = trees.get(end);
      if (links === undefined) {
        links = instructionLinks(g, repo, end, promptFiles);
        trees.set(end, links);
      }
      if (links.unfollowed.length > 0) unfollowed = true;
      targets.push(...links.targets);
    }
    const code = new Set(runs.filter((r) => codeRun(r, targets)).map((r) => r.id));
    if (unfollowed) out.push(q);
    else if (code.size === 0) {
      notRequired.push({ check: q.check, why: docsAndTestsWhy(new Set(runs.flatMap((r) => (paths.get(r.id) ?? []).map((e) => e.path))).size) });
    } else out.push(q.heads === undefined ? q : { ...q, heads: q.heads.filter((h) => code.has(h.run)) });
  }
  return { reqs: out, notRequired };
}

/** The waived items, each with the words of the last `waive` block that waived it. */
export function waivedWithWords(events: readonly WaiverEvent[], items: ReadonlySet<string>): { item: string; said: string }[] {
  return [...items].map((item) => {
    let said = "";
    for (const ev of events) {
      if (ev.kind === "waive" && waivedSet([ev]).has(item)) said = ev.said ?? "";
    }
    return { item, said };
  });
}

/**
 * Work `slug`'s standing at the bar (5.1.3): its lane (`gatherEvidence`, `laneOf`), each required
 * check met, missing or waived, and the runs set aside. The waivers are read from the project the
 * workspace records (`recordedProject`; none recorded, none read). Refusals are 65: `bad-config`
 * (a library role with no floor in the plugin's defaults, and `gatherEvidence`'s), `bad-run-record`,
 * `record-unreadable`, `ancestry-unknown`, `bad-waiver`, `waiver-unreadable`, and for the full
 * lane's plan `readPlan`'s codes (`fence-unclosed`, `no-tasks`, …) and `approvedPlan`'s
 * `plan-unpromoted` (a promoted plan file it can't read). A plan it can't find is no refusal: it is
 * `missing`'s `plan` entry. Every read of `work/<slug>` is at one commit: `tip` when given (a full
 * sha, `factory-land`'s, the one its guard scanned), never the branch by name; else the branch read
 * once, at the start (`gatherEvidence`). Every `^<main>` bound is one commit of the main branch:
 * `below` when given (a full sha, `factory-land`'s `old`, the one its guard scanned from), never the
 * main branch by name; else the main branch read once, at the start (`gatherEvidence`).
 */
export function barState(o: {
  workspace: string;
  slug: string;
  c: Effective;
  g: PinnedGit;
  main: string;
  l: Layout;
  tip?: string;
  below?: string;
}): BarState {
  const ev = gatherEvidence(o);
  const { lane, survey, evidence } = laneOf(ev);
  const repo = o.c.values.get("repo")?.value ?? "";
  const runsDir = join(o.workspace, "runs");
  const project = recordedProject(o.workspace, o.g.env);
  const events = project === undefined ? [] : readWaivers(o.l, project, o.slug);
  const items = waivedSet(events);
  const runs = [...ev.runs].sort((a, b) => idNumber(a.id) - idNumber(b.id));

  const floors = new Map<string, Floor>();
  const floor = (role: string): Floor => {
    let f = floors.get(role);
    if (f === undefined) {
      const base = floorOf(o.c.layers.defaults, role);
      if (base === undefined) throw new FactoryError("bad-config", `the plugin's defaults hold no floor for ${role}`, 65);
      f = waiverFloor(items, role, base);
      floors.set(role, f);
    }
    return f;
  };
  const verdicts = new Map<string, ReturnType<typeof countedRun>>();
  const verdict = (r: RunRecord): ReturnType<typeof countedRun> => {
    let v = verdicts.get(r.id);
    if (v === undefined) {
      v = ROLES.includes(r.role) ? countedRun(r, r.role, floor(r.role)) : { counted: false, why: "custom role" };
      verdicts.set(r.id, v);
    }
    return v;
  };

  const plan = lane === "full" ? planMilestones(o, repo, ev) : { milestones: [] };
  const pace = paceSettings(o.c);
  const words = new Map(waivedWithWords(events, items).map((w) => [w.item, w.said]));
  const required: Requirement[] = [];
  const waivedChecks: BarState["waivedChecks"] = [];
  for (const q of requirements(lane, survey, ev, o.c, runsDir, plan.milestones)) {
    const item = CHECKS[q.check.name]?.item;
    if (item !== undefined && items.has(item)) waivedChecks.push({ check: q.check, said: words.get(item) ?? "" });
    else required.push(q);
  }
  // At `security.review-docs-and-tests: true` nothing is lifted and every merged head counts (S43).
  const { reqs, notRequired } = pace.reviewDocsAndTests
    ? { reqs: required, notRequired: [] }
    : docsAndTests(o, repo, ev, required, pace.promptFiles);

  // Every sha an ancestry check reads is looked up first, so git is never asked about one it lacks.
  const ancestral = reqs.filter((q) => q.heads !== undefined);
  const candidates = (q: Requirement): RunRecord[] =>
    runs.filter((r) => r.role === CHECKS[q.check.name]?.role && verdict(r).counted && q.fits(r));
  const looked = batchCheck(o.g, repo, [
    ...new Set(
      ancestral.flatMap((q) => [
        ...(q.heads ?? []).flatMap((h) => (h.present || h.merge === undefined ? [h.head] : [h.head, h.merge])),
        ...candidates(q).map((r) => r.base),
      ]),
    ),
  ]);

  const met: BarState["met"] = [];
  // Not a requirement: no waiver filters it out (it is no 5.2 item).
  const missing: BarState["missing"] = plan.none === undefined ? [] : [{ check: { name: "plan" }, why: plan.none }];
  for (const q of reqs) {
    const can = candidates(q);
    if (q.at !== undefined) {
      const by = can.at(-1);
      if (by === undefined) missing.push({ check: q.check, why: `none at ${sha7(q.at.head)}` });
      else met.push({ check: q.check, run: by.id, note: `${by.id} reviewed builder ${q.at.run} (${sha7(q.at.head)})` });
      continue;
    }
    if (q.heads !== undefined) {
      const gone = q.heads.find((h) => !h.present || looked.get(h.head) !== "commit");
      if (gone !== undefined) {
        // workState's `missing` is the head's or the merge's: the message names the one the repo lacks.
        const what = looked.get(gone.head) === "commit" && gone.merge !== undefined ? `merge ${sha7(gone.merge)}` : `head ${sha7(gone.head)}`;
        missing.push({ check: { ...q.check, forRun: gone.run }, why: `${gone.run}'s ${what} is not in the repo` });
        continue;
      }
      const holds = (r: RunRecord, h: { head: string }): boolean => looked.get(r.base) === "commit" && isAncestor(o.g, repo, h.head, r.base);
      const by = [...can].reverse().find((r) => q.heads?.every((h) => holds(r, h)));
      if (by !== undefined) {
        met.push({ check: q.check, run: by.id, note: `${by.id} at ${sha7(by.base)}` });
        continue;
      }
      // The latest head the latest counted run lacks; with none counted, the latest head.
      const last = can.at(-1);
      const lacking = [...q.heads].reverse().find((h) => last === undefined || !holds(last, h)) ?? q.heads.at(-1);
      if (lacking === undefined) {
        missing.push({ check: q.check, why: "none" });
        continue;
      }
      missing.push({ check: { ...q.check, forRun: lacking.run }, why: `none at or after ${sha7(lacking.head)}` });
      continue;
    }
    const by = can.at(-1);
    if (by === undefined) missing.push({ check: q.check, why: "none" });
    else met.push({ check: q.check, run: by.id, note: by.id });
  }

  // A full-lane merged builder run with no milestone: after a counted final review (one whose base is
  // an ancestor of the run's base), covered by its own task review or by a final review whose base
  // has its head; under a `final-review` waiver, by its own task review alone.
  const earlyRuns: string[] = [];
  const loose = lane === "full" ? mergedBuilders(ev).filter(noMilestone) : [];
  const finalWaived = items.has("final-review");
  if (loose.length > 0) {
    const finals = finalWaived ? [] : runs.filter((r) => r.role === "final-reviewer" && noMilestone(r) && verdict(r).counted);
    const reviews = runs.filter((r) => r.role === "task-reviewer" && verdict(r).counted);
    const seen = batchCheck(o.g, repo, [...new Set([...loose.flatMap((b) => [b.base, b.head ?? ""]), ...finals.map((r) => r.base)])]);
    const has = (sha: string): boolean => seen.get(sha) === "commit";
    for (const b of loose) {
      const head = b.head ?? "";
      const check: Check = { name: "task review", forRun: b.id };
      if (!finalWaived && !finals.some((r) => has(r.base) && has(b.base) && isAncestor(o.g, repo, r.base, b.base))) {
        earlyRuns.push(b.id);
        continue;
      }
      const review = reviews.filter((r) => r.base === head).at(-1);
      if (review !== undefined) {
        met.push({ check, run: review.id, note: `${review.id} reviewed builder ${b.id} (${sha7(head)})` });
        continue;
      }
      const final = has(head) ? [...finals].reverse().find((r) => has(r.base) && isAncestor(o.g, repo, head, r.base)) : undefined;
      if (final !== undefined) met.push({ check, run: final.id, note: `${final.id} at ${sha7(final.base)} holds builder ${b.id} (${sha7(head)})` });
      else missing.push({ check, why: `none at ${sha7(head)}` });
    }
  }

  const roles = new Set(reqs.map((q) => CHECKS[q.check.name]?.role));
  if (loose.length > 0) roles.add("task-reviewer");
  const setAside: BarState["setAside"] = [];
  for (const r of runs) {
    const custom = !ROLES.includes(r.role) && r.kind !== "builder";
    if (!custom && !roles.has(r.role)) continue;
    // A builder run is a check only as a suite run: one with no milestone that committed nothing.
    if (r.role === "builder" && (r.head !== undefined || r.milestone !== undefined)) continue;
    const v = verdict(r);
    if (!v.counted) setAside.push({ run: r.id, role: r.role, why: v.why });
  }

  const uncovered = coordinatorCommits(o, repo, runsDir, lane, ev.tip, ev.below);
  return { slug: o.slug, lane, survey, evidence, met, missing, setAside, uncovered, earlyRuns, waived: [...words].map(([item, said]) => ({ item, said })), waivedChecks, notRequired };
}

/** A check as the message names it: `security review`, `architecture review M2`, `task review of r0211`. */
function label(c: Check): string {
  if (c.name === "task review" && c.forRun !== undefined) return `task review of ${c.forRun}`;
  return c.milestone === undefined ? c.name : `${c.name} ${c.milestone}`;
}

/** A check the docs-and-tests rule lifted, as a line: `security review M2: not required: docs and tests only (3 paths)`. */
export function notRequiredLine(n: { check: Check; why: string }): string {
  return `${label(n.check)}: not required: ${n.why}`;
}

/** Why a check is missing, in the message's words, with the runs of its role set aside. */
function detail(s: BarState, m: { check: Check; why: string }): string {
  if (m.check.name === "plan") return `plan (${m.why})`;
  const role = CHECKS[m.check.name]?.role ?? "";
  const parts: string[] = [];
  if (/ is not in the repo$/.test(m.why)) {
    parts.push(m.why);
  } else {
    let what = `no counted ${role} run of this work`;
    if (m.check.milestone !== undefined) what += `, with milestone ${m.check.milestone}`;
    else if (m.check.name !== "task review" && m.check.name !== "survey review") what += ", with no milestone";
    const at = /^none at (?:or after )?([0-9a-f]{7})$/.exec(m.why);
    if (m.check.name === "task review" && at !== null) what += ` at ${m.check.forRun ?? "its run"}'s head ${at[1] ?? ""}`;
    else if (at !== null && m.check.forRun !== undefined) what += `, at or after ${m.check.forRun}'s head ${at[1] ?? ""}`;
    parts.push(what);
  }
  for (const a of s.setAside.filter((x) => x.role === role)) {
    parts.push(ENDED_AS.has(a.why) || a.why.startsWith("stopped (") ? `${a.run} ended ${a.why}` : `${a.run} set aside: ${a.why}`);
  }
  return `${label(m.check)} (${parts.join("; ")})`;
}

/** The most uncovered commits a message names (a worker can make many). */
const UNCOVERED_SHOWN = 10;

/**
 * 5.1.3's `bar-unmet` message for `s`, without its code (`notesexport (light lane: change-v1
 * approved) is missing: security review (…); run it: only the owner can waive a check`), or
 * undefined when the work meets the bar. It names no command that lowers the bar.
 */
export function barUnmet(s: BarState): string | undefined {
  const parts = [
    ...(s.missing.length === 0 ? [] : [`is missing: ${s.missing.map((m) => detail(s, m)).join(", ")}`]),
    ...s.earlyRuns.map((r) => `${r}: a merged builder run with no milestone before the final review`),
    ...s.uncovered.slice(0, UNCOVERED_SHOWN).map((u) => `a commit no check covers: ${u}`),
    ...(s.uncovered.length > UNCOVERED_SHOWN ? [`and ${s.uncovered.length - UNCOVERED_SHOWN} more commits no check covers`] : []),
  ];
  if (parts.length === 0) return undefined;
  const lane = `${s.lane} lane${s.evidence[0] === undefined ? "" : `: ${s.evidence[0]}`}`;
  const fix = s.missing.length > 1 ? "run them" : "run it";
  return `${s.slug} (${lane}) ${parts.join("; ")}; ${fix}: only the owner can waive a check`;
}
