import { join } from "node:path";
import { recordedProject } from "../config/repo-record.ts";
import { EFFORTS, floorOf, meetsFloor, ROLES } from "../config/resolve.ts";
import type { Effective, Effort, Floor } from "../config/resolve.ts";
import { OID } from "../guard/repo.ts";
import { FactoryError } from "../lib/errors.ts";
import type { Layout } from "../lib/paths.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";
import type { RoleKind } from "../run/roles.ts";
import type { RunRecord } from "../run/status.ts";
import { batchCheck, readOwnCommits } from "../work/records.ts";
import { gatherEvidence, laneOf } from "./lane.ts";
import type { Lane, LaneEvidence } from "./lane.ts";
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
 * (`batchCheck`) first, so a head the repo lacks is missing, never a pass. Task 11b adds the
 * no-milestone rule, the plan's milestones and the coordinator's commits.
 */

/** A required check: its name, its milestone for a milestone's check, and the run a task review is of. */
export type Check = { name: string; milestone?: string; forRun?: string };

export type BarState = {
  /** The work's slug, which the message names. */
  slug: string;
  lane: Lane;
  /** What showed the lane (`laneOf`). */
  evidence: string[];
  /** Each check met, with the run that met it and how (`r0212 reviewed builder r0211 (3f4e5d6)`). */
  met: { check: Check; run: string; note: string }[];
  /**
   * Each check with no counted run (`none`, `none at 3f4e5d6`, `none at or after 9a8b7c6`). For an
   * ancestry check, `forRun` names the run whose head no counted run's base holds.
   */
  missing: { check: Check; why: string }[];
  /** The work's runs of a required check's role (or of a custom role) that don't count, with why. */
  setAside: { run: string; role: string; why: string }[];
  /** Task 11b's: the coordinator's commits no check covers. */
  uncovered: string[];
  /** Task 11b's: merged builder runs with no milestone before the final review. */
  earlyRuns: string[];
  /** The work's waived items, each with the owner's words from the block that waived it. */
  waived: { item: string; said: string }[];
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

/** The required checks of `lane` (5.1.3's table), for the work's runs and merges. */
function requirements(lane: Lane, survey: boolean, ev: LaneEvidence, c: Effective, runsDir: string): Requirement[] {
  const reqs: Requirement[] = [];
  const isBuilder = (r: RunRecord): boolean => r.kind === undefined || r.kind === "builder";
  // A builder run with a recorded merge whose head or merge the repo lacks still needs its checks:
  // its head is then a head no base can be shown to hold.
  const merged = ev.runs.filter(
    (r) => isBuilder(r) && r.head !== undefined && (ev.merged.get(r.id) === "merged" || (r.merged !== undefined && ev.merged.get(r.id) === "missing")),
  );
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
    const milestones = [...new Set(merged.flatMap((r) => (r.milestone === undefined ? [] : [r.milestone])))];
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

/** The waived items, each with the words of the last `waive` block that waived it. */
function waivedWithWords(events: readonly WaiverEvent[], items: ReadonlySet<string>): { item: string; said: string }[] {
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
 * `record-unreadable`, `ancestry-unknown`, `bad-waiver`, `waiver-unreadable`.
 */
export function barState(o: { workspace: string; slug: string; c: Effective; g: PinnedGit; main: string; l: Layout }): BarState {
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

  const reqs = requirements(lane, survey, ev, o.c, runsDir).filter((q) => {
    const item = CHECKS[q.check.name]?.item;
    return item === undefined || !items.has(item);
  });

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
  const missing: BarState["missing"] = [];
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

  const roles = new Set(reqs.map((q) => CHECKS[q.check.name]?.role));
  const setAside: BarState["setAside"] = [];
  for (const r of runs) {
    const custom = !ROLES.includes(r.role) && r.kind !== "builder";
    if (!custom && !roles.has(r.role)) continue;
    // A builder run is a check only as a suite run: one with no milestone that committed nothing.
    if (r.role === "builder" && (r.head !== undefined || r.milestone !== undefined)) continue;
    const v = verdict(r);
    if (!v.counted) setAside.push({ run: r.id, role: r.role, why: v.why });
  }

  return { slug: o.slug, lane, evidence, met, missing, setAside, uncovered: [], earlyRuns: [], waived: waivedWithWords(events, items) };
}

/** A check as the message names it: `security review`, `architecture review M2`, `task review of r0211`. */
function label(c: Check): string {
  if (c.name === "task review" && c.forRun !== undefined) return `task review of ${c.forRun}`;
  return c.milestone === undefined ? c.name : `${c.name} ${c.milestone}`;
}

/** Why a check is missing, in the message's words, with the runs of its role set aside. */
function detail(s: BarState, m: { check: Check; why: string }): string {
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

/**
 * 5.1.3's `bar-unmet` message for `s`, without its code (`notesexport (light lane: change-v1
 * approved) is missing: security review (…); run it: only the owner can waive a check`), or
 * undefined when the work meets the bar. It names no command that lowers the bar.
 */
export function barUnmet(s: BarState): string | undefined {
  const parts = [
    ...(s.missing.length === 0 ? [] : [`is missing: ${s.missing.map((m) => detail(s, m)).join(", ")}`]),
    ...s.earlyRuns.map((r) => `${r}: a merged builder run with no milestone before the final review`),
    ...s.uncovered.map((u) => `a commit no check covers: ${u}`),
  ];
  if (parts.length === 0) return undefined;
  const lane = `${s.lane} lane${s.evidence[0] === undefined ? "" : `: ${s.evidence[0]}`}`;
  const fix = s.missing.length > 1 ? "run them" : "run it";
  return `${s.slug} (${lane}) ${parts.join("; ")}; ${fix}: only the owner can waive a check`;
}
