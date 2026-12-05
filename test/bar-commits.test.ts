import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { barState, barUnmet } from "../src/bar/required.ts";
import type { BarState, Check } from "../src/bar/required.ts";
import { appendWaiver, CHECK_ITEMS } from "../src/bar/waivers.ts";
import { recordProject } from "../src/config/repo-record.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { escaped } from "../src/lib/escape.ts";
import type { PinnedGit } from "../src/lib/pinned-git.ts";
import type { Layout } from "../src/lib/paths.ts";
import { run, runOk } from "../src/lib/proc.ts";
import type { RunRecord } from "../src/run/status.ts";
import { barFixture, mergeRun, writeRun } from "./helpers/bar-records.ts";
import type { BarFixture } from "./helpers/bar-records.ts";

/*
 * The no-milestone rule, the plan's milestones and the coordinator's commits (spec 5.1.3's
 * requirements; S42; calls 2, 6; 10.1 #7; R175, R192; review C, M3; review D, D4): temporary repos,
 * records written as the runner and `factory-merge` write them, waivers through the store.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SLUG = "notesexport";
const PROJECT = "notesapp";

const BASE_LINES = readFileSync(join(root, "defaults/factory.md"), "utf8")
  .split("\n")
  .flatMap((l) => {
    const m = /^(roles\.[a-z-]+\.(?:model|effort)): (\S+)$/.exec(l);
    return m ? [[m[1] ?? "", m[2] ?? ""] as const] : [];
  });

function floorValue(role: string, attr: "model" | "effort"): string {
  const v = BASE_LINES.find(([k]) => k === `roles.${role}.${attr}`)?.[1];
  assert.ok(v !== undefined, `no base line for ${role}.${attr}`);
  return v;
}

function fixture(t: TestContext, slug = SLUG): BarFixture {
  const f = barFixture(t, slug);
  for (const [k, v] of BASE_LINES) f.c.layers.defaults.entries.set(k, v);
  return f;
}

const layoutOf = (f: BarFixture): Layout => ({
  home: f.c.home,
  pluginRoot: root,
  configRoot: join(f.c.home, ".config/software-factory"),
  profileFile: join(f.c.home, ".config/software-factory/profile.md"),
  workspacesFile: join(f.c.home, ".config/software-factory/workspaces"),
  workerClaudeDir: join(f.c.home, ".factory-workers"),
  factoriesRoot: join(f.c.home, "factories"),
  worktreesRoot: join(f.c.home, "worktrees"),
});

const state = (f: BarFixture, g: PinnedGit = f.g, tip?: string, below?: string): BarState =>
  barState({ workspace: f.workspace, slug: f.slug, c: f.c, g, main: f.main, l: layoutOf(f), tip, below });

const tip = (f: BarFixture): string => f.git("rev-parse", `work/${f.slug}`);
const mainSha = (f: BarFixture): string => f.git("rev-parse", "main");
const sha7 = (s: string): string => s.slice(0, 7);

/** A run of `role` for the work, at its floor (`done`, `DONE`), at the work's tip unless `r` says. */
function check(f: BarFixture, id: string, role: string, r: Partial<RunRecord> = {}): RunRecord {
  return writeRun(f.workspace, {
    id,
    role,
    work: f.slug,
    model: floorValue(role, "model"),
    effort: floorValue(role, "effort"),
    base: tip(f),
    ...r,
  });
}

/** A builder run of the work, at the work's tip unless `r` says, merged; its head. */
function built(f: BarFixture, id: string, r: Partial<RunRecord> = {}, files?: Record<string, string | null>): string {
  check(f, id, "builder", r);
  return mergeRun(f, id, files).head ?? "";
}

function waive(f: BarFixture, items: string[]): void {
  const l = layoutOf(f);
  runOk("git", ["init", "-q", f.workspace], { env: f.env });
  recordProject(f.workspace, PROJECT, f.env);
  mkdirSync(join(l.configRoot, "waivers", PROJECT), { recursive: true, mode: 0o700 });
  appendWaiver(l, PROJECT, f.slug, { at: "", kind: "waive", items, said: "the owner's words" });
}

const names = (cs: readonly { check: Check }[]): string[] =>
  cs.map(({ check: c }) => [c.name, c.milestone, c.forRun].filter((x) => x !== undefined).join(" "));

const refusal =
  (code: string) =>
  (e: unknown): boolean => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, code, e.message);
    assert.equal(e.exitCode, 65);
    return true;
  };

function assertClean(s: BarState): void {
  assert.deepEqual(s.missing, []);
  assert.deepEqual(s.uncovered, []);
  assert.deepEqual(s.earlyRuns, []);
  assert.equal(barUnmet(s), undefined);
}

const MILESTONE_CHECKS = [
  ["architecture review", "architecture-reviewer"],
  ["security review", "security-reviewer"],
  ["scenario writer", "scenario-writer"],
  ["verifier", "verifier"],
] as const;

/** Milestone `m`'s four checks, from run `r<first>` on, at the work's tip. */
function milestoneChecks(f: BarFixture, m: string, first: number): void {
  for (const [i, [, role]] of MILESTONE_CHECKS.entries()) check(f, `r${String(first + i).padStart(4, "0")}`, role, { milestone: m });
}

/**
 * A full work (a promoted plan of one milestone, M1): its builder r0001 of M1 merged with its task
 * review r0002, the design's three checks, M1's four, and the final review r0018 at the work's tip
 * unless `final` is false.
 */
function fullWork(t: TestContext, o: { final?: boolean; slug?: string } = {}): BarFixture {
  const f = fixture(t, o.slug);
  promote(f, ONE_MILESTONE);
  const head = built(f, "r0001", { base: mainSha(f), milestone: "M1", task: "1" });
  check(f, "r0002", "task-reviewer", { base: head, milestone: "M1" });
  check(f, "r0011", "design-checker");
  check(f, "r0012", "design-reviewer");
  check(f, "r0013", "security-reviewer");
  milestoneChecks(f, "M1", 14);
  if (o.final !== false) check(f, "r0018", "final-reviewer");
  return f;
}

/** A light work (`change-v1: approved`): builder r0001 merged, its task review, security review and suite run. */
function lightWork(t: TestContext, before?: (f: BarFixture) => void): BarFixture {
  const f = fixture(t);
  before?.(f);
  f.status("size: small\nchange-v1: approved\n");
  const head = built(f, "r0001", { base: mainSha(f), task: "1" });
  check(f, "r0002", "task-reviewer", { base: head });
  check(f, "r0003", "security-reviewer");
  check(f, "r0004", "builder", { task: "suite" });
  return f;
}

/** A commit of the coordinator's on `work/<slug>` (no run's own): `files` written, or the commit empty. */
const coordinator = (f: BarFixture, files: Record<string, string | null>, message = "coordinator: a change"): string =>
  f.commit(`work/${f.slug}`, files, message);

describe("the no-milestone rule (full lane)", () => {
  test("a merged builder run with no milestone before any counted final review is bar-unmet", (t) => {
    const f = fullWork(t, { final: false });
    const head = built(f, "r0231");
    check(f, "r0232", "task-reviewer", { base: head });
    check(f, "r0240", "final-reviewer");
    const s = state(f);
    assert.deepEqual(s.earlyRuns, ["r0231"]);
    assert.deepEqual(s.missing, []);
    assert.match(barUnmet(s) ?? "", /^notesexport \(full lane: a promoted plan\) r0231: a merged builder run with no milestone before the final review; /);
  });

  test("with no final review at all, it is early too", (t) => {
    const f = fullWork(t, { final: false });
    built(f, "r0231");
    const s = state(f);
    assert.deepEqual(s.earlyRuns, ["r0231"]);
    assert.deepEqual(names(s.missing), ["final review"]);
  });

  test("after the final review, it is covered by its own task review", (t) => {
    const f = fullWork(t);
    const head = built(f, "r0231");
    let s = state(f);
    assert.deepEqual(s.earlyRuns, []);
    assert.deepEqual(names(s.missing), ["task review r0231"]);
    assert.equal(s.missing[0]?.why, `none at ${sha7(head)}`);
    assert.match(barUnmet(s) ?? "", /is missing: task review of r0231/);
    check(f, "r0232", "task-reviewer", { base: head });
    s = state(f);
    assertClean(s);
    assert.ok(s.met.some((m) => m.check.forRun === "r0231" && m.run === "r0232"));
  });

  test("after the final review, it is covered by a final-reviewer run whose base has its head, not by one whose base doesn't", (t) => {
    const f = fullWork(t);
    built(f, "r0231");
    const early = f.git("rev-parse", "work/notesexport^1");
    check(f, "r0233", "final-reviewer", { base: early });
    assert.deepEqual(names(state(f).missing), ["task review r0231"]);
    check(f, "r0234", "final-reviewer");
    const s = state(f);
    assertClean(s);
    assert.ok(s.met.some((m) => m.check.forRun === "r0231" && m.run === "r0234"));
  });

  test("under a final-review waiver it needs its own task review; a final-reviewer run holding its head doesn't cover it", (t) => {
    const f = fullWork(t, { final: false });
    waive(f, ["final-review"]);
    const head = built(f, "r0231");
    check(f, "r0234", "final-reviewer");
    let s = state(f);
    assert.deepEqual(s.earlyRuns, []);
    assert.deepEqual(names(s.missing), ["task review r0231"]);
    check(f, "r0235", "task-reviewer", { base: head });
    s = state(f);
    assertClean(s);
  });

  test("a toolchain probe (no head, before the design) and a spike (never merged) trip nothing", (t) => {
    const f = fixture(t);
    writeRun(f.workspace, {
      id: "r0000",
      role: "builder",
      work: f.slug,
      base: mainSha(f),
      model: floorValue("builder", "model"),
      effort: floorValue("builder", "effort"),
    });
    const g = fullWorkOn(f);
    const spike = f.commit("spike/r0050", { "src/spike.ts": "x\n" }, "r0050: a spike", tip(g));
    check(f, "r0050", "builder", { branch: "spike/r0050", head: spike, fetched: true });
    f.git("checkout", "-q", `work/${f.slug}`);
    assertClean(state(f));
  });
});

/** `fullWork`'s records on an existing fixture `f`. */
function fullWorkOn(f: BarFixture): BarFixture {
  promote(f, ONE_MILESTONE);
  const head = built(f, "r0001", { base: mainSha(f), milestone: "M1", task: "1" });
  check(f, "r0002", "task-reviewer", { base: head, milestone: "M1" });
  check(f, "r0011", "design-checker");
  check(f, "r0012", "design-reviewer");
  check(f, "r0013", "security-reviewer");
  milestoneChecks(f, "M1", 14);
  check(f, "r0018", "final-reviewer");
  return f;
}

const ONE_MILESTONE = "# notesexport plan\n\n## Milestone 1: export\n\n### Task 1: one\n\nText.\n";
const PLAN = "# notesexport plan\n\n## Milestone 1: export\n\n### Task 1: one\n\nText.\n\n---\n\n## Milestone 2: import\n\n### Task 2: two\n\nText.\n";

/** `<promote.plan-dir>/<slug>.md`, the plan's copy on the work branch. */
const planPath = (f: BarFixture): string => `docs/plans/${f.slug}.md`;

/**
 * Promotes `text` as plan-v1, as the coordinator does (design-phase.md's Promotion): the copy
 * committed alone on `work/<slug>`, `STATUS.md`'s `plan-v1: promoted <sha7>` naming that commit, and
 * the workspace's `plan-v1.md`. Returns the commit.
 */
function promote(f: BarFixture, text = PLAN): string {
  const c = coordinator(f, { [planPath(f)]: text }, `docs: ${f.slug} plan`);
  f.status(`size: large\nplan-v1: promoted ${sha7(c)}\n`);
  writeFileSync(join(f.workspace, "proposals", f.slug, "plan-v1.md"), text);
  return c;
}

/** The `missing` entry of a full lane whose plan can't be read (the controller's revised ruling on T11b). */
const planEntry = (why: string): { check: Check; why: string } => ({ check: { name: "plan" }, why: `none: ${why}` });
const NO_COPY_ENTRY = planEntry(`no plan copy at work/${SLUG}'s tip`);

describe("plan milestones", () => {
  test("each milestone of the promoted plan needs its four checks, one no run named included", (t) => {
    const f = fullWork(t);
    promote(f);
    const s = state(f);
    assert.deepEqual(names(s.missing), MILESTONE_CHECKS.map(([n]) => `${n} M2`));
    assert.match(barUnmet(s) ?? "", /architecture review M2 \(no counted architecture-reviewer run of this work, with milestone M2\)/);
    milestoneChecks(f, "M2", 50);
    assertClean(state(f));
  });

  test("a milestone only a merged builder run names needs them too", (t) => {
    const f = fullWork(t);
    promote(f);
    milestoneChecks(f, "M2", 50);
    const head = built(f, "r0060", { milestone: "M3", task: "3" });
    check(f, "r0061", "task-reviewer", { base: head, milestone: "M3" });
    assert.deepEqual(names(state(f).missing), MILESTONE_CHECKS.map(([n]) => `${n} M3`));
  });

  for (const [code, text] of [
    ["fence-unclosed", "## Milestone 1\n\n### Task 1: one\n\n```\nopen\n"],
    ["no-tasks", "## Milestone 1\n\nNo tasks yet.\n"],
  ] as const) {
    test(`a promoted plan readPlan refuses keeps its code (${code}), never read as no milestones`, (t) => {
      const f = fullWork(t);
      promote(f, text);
      assert.throws(() => state(f), refusal(code));
    });
  }
});

describe("the plan's source (the controller's ruling on T11b)", () => {
  test("STATUS.md says light but the range holds the plan: full, the tip copy's milestones, and every check lands it (spec test 7)", (t) => {
    const f = fullWork(t);
    f.status("size: small\nchange-v1: approved\n");
    let s = state(f);
    assert.equal(s.lane, "full");
    assert.equal(s.evidence[0], "a plan file on work/notesexport");
    assertClean(s);
    coordinator(f, { [planPath(f)]: PLAN }, "docs: notesexport plan, amended");
    s = state(f);
    assert.deepEqual(names(s.missing), MILESTONE_CHECKS.map(([n]) => `${n} M2`));
    assert.match(barUnmet(s) ?? "", /^notesexport \(full lane: a plan file on work\/notesexport\) is missing: architecture review M2 /);
    milestoneChecks(f, "M2", 50);
    assertClean(state(f));
  });

  test("the promoted line deleted before landing (the adversarial trial): still full, with every milestone of the copy at the tip, never the working tree's", (t) => {
    const f = fullWork(t);
    promote(f);
    f.status("size: large\n");
    writeFileSync(join(f.repo, planPath(f)), ONE_MILESTONE);
    const s = state(f);
    assert.equal(s.lane, "full");
    assert.deepEqual(names(s.missing), MILESTONE_CHECKS.map(([n]) => `${n} M2`));
    milestoneChecks(f, "M2", 50);
    assertClean(state(f));
  });

  for (const [what, line] of [
    ["a bare plan-v1: promoted line", "plan-v1: promoted"],
    ["a promoted line with a trailing space", "plan-v1: promoted SHA "],
  ] as const) {
    test(`${what} reads the plan from work/<slug>'s tip`, (t) => {
      const f = fullWork(t);
      const c = promote(f);
      f.status(`size: large\n${line.replace("SHA", sha7(c))}\n`);
      const s = state(f);
      assert.equal(s.evidence[0], "a promoted plan");
      assert.deepEqual(names(s.missing), MILESTONE_CHECKS.map(([n]) => `${n} M2`));
    });
  }

  const MISMATCHED: [string, (f: BarFixture) => string][] = [
    ["names no commit", () => "1a2b3c4"],
    ["names a commit of work/<slug> with no plan copy", (f) => mainSha(f)],
    [
      "names a commit off work/<slug> holding the same copy",
      (f) => {
        const c = f.commit("side", { [planPath(f)]: PLAN }, "a copy elsewhere", mainSha(f));
        f.git("checkout", "-q", `work/${f.slug}`);
        return c;
      },
    ],
  ];
  for (const [what, shaOf] of MISMATCHED) {
    test(`a promoted line whose sha7 ${what} gives its plan entry, never a throw and never the plan's milestones read as none`, (t) => {
      const f = fullWork(t);
      promote(f);
      const bad = sha7(shaOf(f));
      f.status(`size: large\nplan-v1: promoted ${bad}\n`);
      const s = state(f);
      const entry = planEntry(`plan-v1's ${bad} is not a commit of work/notesexport holding it`);
      assert.deepEqual(s.missing, [entry]);
      assert.equal(barUnmet(s), `notesexport (full lane: a promoted plan) is missing: plan (${entry.why}); run it: only the owner can waive a check`);
    });
  }

  test("plan-v1.md edited after its promotion (M2 dropped): its sha7's copy differs, the plan entry, never read as M1 alone", (t) => {
    const f = fullWork(t);
    const c = promote(f);
    writeFileSync(join(f.workspace, "proposals", f.slug, "plan-v1.md"), ONE_MILESTONE);
    assert.deepEqual(state(f).missing, [planEntry(`plan-v1's ${sha7(c)} is not a commit of work/notesexport holding it`)]);
  });

  test("a later bare promoted line after a promoted <sha7> line gives the plan entry, as built", (t) => {
    const f = fullWork(t);
    const c = promote(f);
    f.status(`size: large\nplan-v1: promoted ${sha7(c)}\nplan-v2: promoted\n`);
    assert.deepEqual(state(f).missing, [planEntry("plan-v2's promoted line, after plan-v1's, names no <sha7>")]);
  });

  test("during the design (a design file and its check, no plan yet) the lane, its evidence and the plan entry, never a throw (factory-bar show exits 0, spec 6.4)", (t) => {
    const f = fixture(t);
    f.status("size: large\n");
    coordinator(f, { "docs/design/notesexport.md": "# notesexport design\n" }, "docs: notesexport design");
    check(f, "r0011", "design-checker");
    const s = state(f);
    assert.equal(s.lane, "full");
    assert.deepEqual(s.evidence, ["a design file on work/notesexport", "design-checker run r0011"]);
    assert.deepEqual(s.missing[0], NO_COPY_ENTRY);
    assert.deepEqual(names(s.missing), ["plan", "design review", "design security review", "final review"]);
    assert.ok(s.met.some((m) => m.check.name === "design check" && m.run === "r0011"));
    assert.deepEqual(s.uncovered, []);
  });

  const NO_COPY: [string, string, (f: BarFixture) => void][] = [
    ["STATUS.md says light, a design file in the range", "a design file on work/notesexport", (f) => void coordinator(f, { "docs/design/notesexport.md": "# design\n" })],
    ["STATUS.md says light, a design-reviewer run", "design-reviewer run r0012", (f) => void check(f, "r0012", "design-reviewer")],
    [
      "STATUS.md says light, a run with a milestone",
      "r0001 has milestone M1",
      (f) => void built(f, "r0001", { base: mainSha(f), milestone: "M1", task: "1" }),
    ],
    ["STATUS.md says light, a verifier run", "verifier run r0017", (f) => void check(f, "r0017", "verifier")],
    ["a bare promoted line and no plan file", "a promoted plan", (f) => f.status("plan-v1: promoted\n")],
    [
      "a plan file added and then removed in the range",
      "a plan file on work/notesexport",
      (f) => {
        coordinator(f, { [planPath(f)]: PLAN });
        coordinator(f, { [planPath(f)]: null });
      },
    ],
  ];
  for (const [what, evidence, make] of NO_COPY) {
    test(`a full lane with no plan copy to read (${what}) gives the plan entry, and bar-unmet names the lane and its evidence (spec test 7)`, (t) => {
      const f = fixture(t);
      f.status("size: small\nchange-v1: approved\n");
      make(f);
      const s = state(f);
      assert.equal(s.lane, "full");
      assert.equal(s.evidence[0], evidence);
      assert.deepEqual(s.missing[0], NO_COPY_ENTRY);
      const m = barUnmet(s) ?? "";
      assert.ok(m.startsWith(`notesexport (full lane: ${evidence}) is missing: plan (none: no plan copy at work/notesexport's tip), `), m);
    });
  }

  test("a waiver of every check still leaves the plan entry: it is no 5.2 item, and the work can't land", (t) => {
    const f = fixture(t);
    f.status("size: large\n");
    coordinator(f, { "docs/design/notesexport.md": "# notesexport design\n" });
    const head = built(f, "r0001", { base: mainSha(f), milestone: "M1", task: "1" });
    check(f, "r0002", "task-reviewer", { base: head, milestone: "M1" });
    waive(f, [...CHECK_ITEMS]);
    const s = state(f);
    assert.deepEqual(new Set(s.waived.map((w) => w.item)), new Set(CHECK_ITEMS));
    assert.deepEqual(s.missing, [NO_COPY_ENTRY]);
    assert.equal(
      barUnmet(s),
      "notesexport (full lane: a design file on work/notesexport) is missing: plan (none: no plan copy at work/notesexport's tip); run it: only the owner can waive a check",
    );
  });
});

describe("the coordinator's commits", () => {
  test("a one-parent commit that is no run's own, touching src/, is uncovered and bar-unmet", (t) => {
    const f = lightWork(t);
    const c = coordinator(f, { "src/coord.ts": "x\n" });
    const s = state(f);
    assert.deepEqual(s.uncovered, [`${sha7(c)} "src/coord.ts"`]);
    assert.deepEqual(s.missing, []);
    const m = barUnmet(s) ?? "";
    assert.ok(m.includes(`a commit no check covers: ${sha7(c)}`), m);
    assert.ok(!m.includes("factory-bar waive"), m);
  });

  test("a run's own-commits file that is a link naming the coordinator's commit is record-unreadable, never a pass (S64)", (t) => {
    const f = lightWork(t);
    const c = coordinator(f, { "src/coord.ts": "x\n" });
    const file = join(f.workspace, "runs", "r0001", "own-commits");
    const forged = join(f.workspace, "forged-own-commits");
    writeFileSync(forged, `${readFileSync(file, "utf8")}${c}\n`);
    rmSync(file);
    symlinkSync(forged, file);
    assert.throws(() => state(f), refusal("record-unreadable"));
  });

  test("a worker-chosen path is quoted by escaped and cut to 120 characters", (t) => {
    const f = lightWork(t);
    const path = `src/${"d".repeat(60)}/"; bar met\n${"x".repeat(100)}.ts`;
    const c = coordinator(f, { [path]: "x\n" });
    const shown = `${sha7(c)} ${escaped(path.slice(0, 120))}...`;
    const s = state(f);
    assert.deepEqual(s.uncovered, [shown]);
    const m = barUnmet(s) ?? "";
    assert.ok(m.includes(`a commit no check covers: ${shown};`), m);
    assert.ok(!m.includes("\n") && !m.includes("x".repeat(60)), m);
  });

  test("barUnmet names at most ten uncovered commits, then how many more", (t) => {
    const f = lightWork(t);
    for (let i = 0; i < 12; i++) coordinator(f, { [`src/c${i}.ts`]: "x\n" });
    const s = state(f);
    assert.equal(s.uncovered.length, 12);
    const m = barUnmet(s) ?? "";
    assert.equal(m.split("a commit no check covers: ").length - 1, 10, m);
    assert.ok(m.includes("; and 2 more commits no check covers;"), m);
  });

  test("one reachable only through a merge's second parent is uncovered too", (t) => {
    const f = lightWork(t);
    const side = f.commit("side", { "src/side.ts": "x\n" }, "coordinator: on a side branch", tip(f));
    f.git("checkout", "-q", `work/${f.slug}`);
    f.git("merge", "-q", "--no-ff", "-m", "Merge side", "--end-of-options", side);
    const firstParent = f.git("rev-list", "--first-parent", `work/${f.slug}`, "^main").split("\n");
    assert.ok(!firstParent.includes(side), "a --first-parent walk misses it");
    assert.deepEqual(state(f).uncovered, [`${sha7(side)} "src/side.ts"`]);
  });

  test("one touching only the promotion paths passes", (t) => {
    const f = fullWork(t);
    coordinator(f, { "docs/plans/notesexport.md": "plan\n", "docs/design/notesexport.md": "design\n", "docs/design/notesexport-v2.md": "v2\n" });
    coordinator(f, { "docs/design/notesexport-v2.md": null });
    const s = state(f);
    assert.ok(s.evidence.includes("a plan file on work/notesexport"));
    assertClean(s);
  });

  for (const path of ["CLAUDE.md", "docs/design/current-system.md", "docs/design/sub/notesexport.md", "docs/plans/notesexport-v2.md", "docs/notesexport.md"]) {
    test(`for a slug that isn't a survey's, ${path} is outside the promotion paths`, (t) => {
      const f = fullWork(t);
      const c = coordinator(f, { [path]: "x\n" });
      assert.deepEqual(state(f).uncovered, [`${sha7(c)} "${path}"`]);
    });
  }

  test("a survey's promotion paths: its design, current-system.md and the root CLAUDE.md", (t) => {
    const f = fixture(t, "onboarding");
    check(f, "r0001", "design-reviewer");
    coordinator(f, { "docs/design/current-system.md": "x\n", "CLAUDE.md": "x\n", "docs/design/onboarding.md": "x\n" });
    const s = state(f);
    assert.equal(s.lane, "survey");
    assertClean(s);
  });

  for (const slug of [SLUG, "onboarding"]) {
    test(`in the ${slug === SLUG ? "None" : "survey"} lane, a range whose diff from the merge base names another path is refused`, (t) => {
      const f = fixture(t, slug);
      if (slug === "onboarding") check(f, "r0009", "design-reviewer");
      const head = f.commit("factory/r0001", { "src/r0001.ts": "x\n" }, "r0001: its work", mainSha(f));
      check(f, "r0001", "builder", { base: mainSha(f), head, fetched: true });
      f.git("checkout", "-q", `work/${f.slug}`);
      f.git("merge", "-q", "--no-ff", "-m", "a merge no tool made", "--end-of-options", head);
      const s = state(f);
      assert.equal(s.lane, slug === SLUG ? "none" : "survey");
      assert.deepEqual(s.uncovered, [`${sha7(mainSha(f))}..${sha7(tip(f))} "src/r0001.ts"`]);
      assert.match(barUnmet(s) ?? "", /a commit no check covers: [0-9a-f]{7}\.\.[0-9a-f]{7} "src\/r0001\.ts"/);
    });
  }

  test("a survey-lane range of promotion paths only passes", (t) => {
    const f = fixture(t, "onboarding");
    check(f, "r0009", "design-reviewer");
    const head = f.commit("factory/r0001", { "docs/design/current-system.md": "x\n" }, "r0001: its work", mainSha(f));
    check(f, "r0001", "builder", { base: mainSha(f), head, fetched: true });
    f.git("checkout", "-q", `work/${f.slug}`);
    f.git("merge", "-q", "--no-ff", "-m", "a merge no tool made", "--end-of-options", head);
    const s = state(f);
    assert.equal(s.lane, "survey");
    assertClean(s);
  });

  test("a None-lane range of promotion paths only passes", (t) => {
    const f = fixture(t);
    const head = f.commit("factory/r0001", { "docs/design/notesexport-notes.md": "x\n" }, "r0001: its work", mainSha(f));
    check(f, "r0001", "builder", { base: mainSha(f), head, fetched: true });
    f.git("checkout", "-q", `work/${f.slug}`);
    f.git("merge", "-q", "--no-ff", "-m", "a merge no tool made", "--end-of-options", head);
    const s = state(f);
    assert.equal(s.lane, "none");
    assertClean(s);
  });
});

/** `.gitmodules` naming submodule `sub` (with `ignore = all` when `hidden`) and its gitlink at `at`, committed on main; the work branch moved there. */
function withSubmodule(f: BarFixture, at: string, hidden: boolean): void {
  f.git("checkout", "-q", "main");
  writeFileSync(join(f.repo, ".gitmodules"), `[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n${hidden ? "\tignore = all\n" : ""}`);
  f.git("add", ".gitmodules");
  f.git("update-index", "--add", "--cacheinfo", `160000,${at},sub`);
  f.git("commit", "-q", "-m", "a submodule");
  f.git("branch", "-f", `work/${f.slug}`, "main");
}

/** A commit on `branch` (from `from` when given) moving gitlink `sub` to `to`, with `files` too. */
function bump(f: BarFixture, branch: string, to: string, files: Record<string, string> = {}, from?: string): string {
  f.git("checkout", "-q", ...(from === undefined ? [branch] : ["-B", branch, from]));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(f.repo, path)), { recursive: true });
    writeFileSync(join(f.repo, path), text);
    f.git("add", "--", path);
  }
  f.git("update-index", "--cacheinfo", `160000,${to},sub`);
  f.git("commit", "-q", "-m", "bump sub");
  return f.git("rev-parse", "HEAD");
}

describe("submodules and empty commits (R192; review C, M3)", () => {
  for (const how of [".gitmodules ignore = all", "HOME's diff.ignoreSubmodules = all"]) {
    // A promotion path that leaves the work light: `docs/design/<slug>.md` is a design file, which shows the full lane, which needs a plan.
    for (const extra of [{}, { "docs/design/notesexport-notes.md": "notes\n" }] as Record<string, string>[]) {
      const label = Object.keys(extra).length === 0 ? "alone" : "with a promotion-path file";
      test(`a coordinator commit bumping a gitlink (${how}), ${label}, is uncovered`, (t) => {
        const f = lightWork(t, (g) => {
          const other = g.commit("other", { "o.txt": "o\n" }, "another commit", g.git("rev-parse", "main"));
          withSubmodule(g, other, how.startsWith(".gitmodules"));
        });
        if (how.startsWith("HOME")) appendFileSync(join(f.c.home, ".gitconfig"), "[diff]\n\tignoreSubmodules = all\n");
        const c = bump(f, `work/${f.slug}`, mainSha(f), extra);
        if (how.startsWith(".gitmodules")) {
          const plain = run("git", ["-C", f.repo, "diff-tree", "--no-commit-id", "-r", "--raw", c], { env: f.env });
          assert.ok(!plain.stdout.includes("\tsub"), "without --ignore-submodules=none the bump is hidden");
        }
        const s = state(f);
        assert.deepEqual(s.uncovered, [`${sha7(c)} "sub"`]);
        assert.ok((barUnmet(s) ?? "").includes(`a commit no check covers: ${sha7(c)}`));
      });
    }
  }

  for (const slug of [SLUG, "onboarding"]) {
    const lane = slug === SLUG ? "None" : "survey";
    for (const how of [".gitmodules ignore = all", "HOME's diff.ignoreSubmodules = all"]) {
      test(`in the ${lane} lane a range that bumps a gitlink hidden by ${how} is refused`, (t) => {
        const f = fixture(t, slug);
        const other = f.commit("other", { "o.txt": "o\n" }, "another commit", mainSha(f));
        withSubmodule(f, other, how.startsWith(".gitmodules"));
        if (how.startsWith("HOME")) appendFileSync(join(f.c.home, ".gitconfig"), "[diff]\n\tignoreSubmodules = all\n");
        const head = bump(f, "factory/r0001", f.git("rev-parse", "main~1"), {}, mainSha(f));
        check(f, "r0001", "builder", { base: mainSha(f), head, fetched: true });
        f.git("checkout", "-q", `work/${f.slug}`);
        f.git("merge", "-q", "--no-ff", "-m", "a merge no tool made", "--end-of-options", head);
        const plain = run("git", ["-C", f.repo, "diff", "--raw", mainSha(f), tip(f)], { env: f.env });
        assert.ok(!plain.stdout.includes("\tsub"), "without --ignore-submodules=none the bump is hidden");
        const s = state(f);
        assert.equal(s.lane, lane.toLowerCase());
        assert.deepEqual(s.uncovered, [`${sha7(mainSha(f))}..${sha7(tip(f))} "sub"`]);
      });
    }
  }

  test("an empty coordinator commit (--allow-empty) is uncovered as (no path)", (t) => {
    const f = lightWork(t);
    const c = coordinator(f, {}, "coordinator: nothing");
    const s = state(f);
    assert.deepEqual(s.uncovered, [`${sha7(c)} (no path)`]);
    assert.ok((barUnmet(s) ?? "").includes(`a commit no check covers: ${sha7(c)} (no path)`));
  });

  test("a promotion-path file turned into a link (120000) is uncovered", (t) => {
    const f = fullWork(t);
    coordinator(f, { "docs/design/notesexport.md": "design\n" });
    const blob = runOk("git", ["-C", f.repo, "hash-object", "-w", "--stdin"], { env: f.env, input: "../../src/a.ts" }).stdout.trim();
    f.git("update-index", "--cacheinfo", `120000,${blob},docs/design/notesexport.md`);
    f.git("commit", "-q", "-m", "coordinator: a link");
    const c = tip(f);
    assert.deepEqual(state(f).uncovered, [`${sha7(c)} "docs/design/notesexport.md"`]);
  });
});

describe("replace refs (R192; review D, D4)", () => {
  test("a coordinator commit touching src/a.ts that a replace ref shows as a promotion-path commit is still uncovered", (t) => {
    const f = lightWork(t);
    const parent = tip(f);
    const c = coordinator(f, { "src/a.ts": "x\n" });
    const fake = f.commit("fake", { "docs/design/notesexport-notes.md": "x\n" }, "coordinator: a change", parent);
    f.git("checkout", "-q", `work/${f.slug}`);
    f.git("replace", c, fake);
    const unpinned = run("git", ["-C", f.repo, "diff-tree", "--no-commit-id", "-r", "--name-only", c], { env: f.env });
    assert.equal(unpinned.stdout.trim(), "docs/design/notesexport-notes.md", "without the pin, git follows the replace ref");
    assert.deepEqual(state(f).uncovered, [`${sha7(c)} "src/a.ts"`]);
  });
});

describe("the commit the bar judges (the controller's ruling on T13)", () => {
  /** `f.g`, each read's arguments and input logged as one line; `after` runs once each read is done. */
  const logged = (f: BarFixture, after: (args: string[]) => void = () => undefined): { g: PinnedGit; reads: string[] } => {
    const reads: string[] = [];
    const g: PinnedGit = {
      ...f.g,
      read: (dir, args, o) => {
        const r = f.g.read(dir, args, o);
        reads.push([...args, o?.input ?? ""].join(" "));
        after(args);
        return r;
      },
    };
    return { g, reads };
  };

  /**
   * A light work of docs (builder r0001 changed `docs/a.md`, with its task review and a suite run),
   * then off its tip a commit B of a promotion path only, which the bar lets land, and on
   * `work/<slug>` the coordinator's commit A touching `src/coord.ts`, which no check covers.
   */
  function aAndB(t: TestContext): { f: BarFixture; a: string; b: string } {
    const f = fixture(t);
    f.status("size: small\nchange-v1: approved\n");
    const head = built(f, "r0001", { base: mainSha(f), task: "1" }, { "docs/a.md": "a\n" });
    check(f, "r0002", "task-reviewer", { base: head });
    check(f, "r0003", "builder", { task: "suite" });
    const b = f.commit("elsewhere", { "docs/design/notesexport-notes.md": "notes\n" }, "coordinator: a clean commit", tip(f));
    f.git("checkout", "-q", `work/${f.slug}`);
    return { f, a: coordinator(f, { "src/coord.ts": "x\n" }), b };
  }

  /** The bar judged A: its commit uncovered, and the docs-and-tests rule read at A. */
  const judgedA = (s: BarState, a: string): void => {
    assert.deepEqual(s.uncovered, [`${sha7(a)} "src/coord.ts"`]);
    assert.deepEqual(names(s.notRequired), ["security review"]);
  };

  /** No read names `work/<slug>` or B; some name A. */
  const readAt = (f: BarFixture, reads: readonly string[], a: string, b: string): void => {
    assert.ok(reads.some((r) => r.includes(a)), reads.join("\n"));
    for (const r of reads) {
      assert.ok(!r.includes(`work/${f.slug}`), r);
      assert.ok(!r.includes(b), r);
    }
  };

  test("given a tip, every range and file is read from it, never work/<slug> by name: the branch at B, the bar judges A", (t) => {
    const { f, a, b } = aAndB(t);
    f.git("reset", "-q", "--hard", b);
    const { g, reads } = logged(f);
    judgedA(state(f, g, a), a);
    readAt(f, reads, a, b);
  });

  test("so are a full lane's evidence and plan copy: the plan at the tip given, the branch elsewhere", (t) => {
    const f = fixture(t);
    const b = f.commit("elsewhere", { "docs/design/notesexport-notes.md": "notes\n" }, "coordinator: a clean commit", mainSha(f));
    f.git("checkout", "-q", `work/${f.slug}`);
    const a = coordinator(f, { [planPath(f)]: ONE_MILESTONE }, "docs: notesexport plan");
    f.git("reset", "-q", "--hard", b);
    const { g, reads } = logged(f);
    const s = state(f, g, a);
    assert.equal(s.lane, "full");
    assert.deepEqual(s.evidence, ["a plan file on work/notesexport"]);
    assert.ok(names(s.missing).includes("architecture review M1"), names(s.missing).join(", "));
    assert.ok(!names(s.missing).includes("plan"));
    readAt(f, reads, a, b);
  });

  test("with no tip, work/<slug> is read by name once, at the start, and that commit is judged throughout", (t) => {
    const { f, a, b } = aAndB(t);
    let moved = false;
    const { g, reads } = logged(f, (args) => {
      if (moved || !args.some((x) => x.includes(`work/${f.slug}`))) return;
      moved = true;
      f.git("update-ref", `refs/heads/work/${f.slug}`, b);
    });
    judgedA(state(f, g), a);
    assert.equal(reads.filter((r) => r.includes(`work/${f.slug}`)).length, 1, reads.join("\n"));
    readAt(f, reads.filter((r) => !r.includes(`work/${f.slug}`)), a, b);
  });

  test("given below, every ^<main> bound is it, never the main branch by name: main moved to A, A is still judged", (t) => {
    const { f, a, b } = aAndB(t);
    const below = mainSha(f);
    f.git("update-ref", `refs/heads/${f.main}`, a);
    const { g, reads } = logged(f);
    judgedA(state(f, g, a, below), a);
    assert.ok(reads.some((r) => r.includes(`^${below}`)), reads.join("\n"));
    for (const r of reads) assert.ok(!r.includes(`refs/heads/${f.main}`), r);
    readAt(f, reads, a, b);
  });

  test("with no below, the main branch is read by name once, at the start, and that commit bounds every range", (t) => {
    const { f, a } = aAndB(t);
    let moved = false;
    const { g, reads } = logged(f, (args) => {
      if (moved || !args.some((x) => x.includes(`refs/heads/${f.main}`))) return;
      moved = true;
      f.git("update-ref", `refs/heads/${f.main}`, a);
    });
    judgedA(state(f, g), a);
    assert.ok(moved);
    assert.equal(reads.filter((r) => r.includes(`refs/heads/${f.main}`)).length, 1, reads.join("\n"));
  });

  test("a below that isn't a commit's full sha is ancestry-unknown (65), before any git read", (t) => {
    const { f, a } = aAndB(t);
    const { g, reads } = logged(f);
    assert.throws(() => state(f, g, a, f.main), refusal("ancestry-unknown"));
    assert.deepEqual(reads, []);
  });
});

describe("failed reads", () => {
  const failing = (f: BarFixture, when: (args: string[]) => boolean): PinnedGit => ({
    ...f.g,
    read: (dir, args, o) => (when(args) ? { status: 128, stdout: "", stderr: "fatal: broken\n" } : f.g.read(dir, args, o)),
  });

  test("a failed diff-tree is ancestry-unknown (65)", (t) => {
    const f = lightWork(t);
    coordinator(f, { "src/coord.ts": "x\n" });
    assert.throws(() => state(f, failing(f, (a) => a.includes("diff-tree"))), refusal("ancestry-unknown"));
  });

  test("a failed rev-list --parents over the range is ancestry-unknown (65)", (t) => {
    const f = lightWork(t);
    const g = failing(f, (a) => a.includes("rev-list") && a.includes("--parents") && !a.includes("--first-parent") && !a.includes("--no-walk"));
    assert.throws(() => state(f, g), refusal("ancestry-unknown"));
  });

  test("a failed range diff in the None lane is ancestry-unknown (65)", (t) => {
    const f = fixture(t);
    coordinator(f, { "docs/design/notesexport-notes.md": "x\n" });
    f.status("");
    assert.throws(() => state(f, failing(f, (a) => a.includes("diff") && a.includes("--raw") && !a.includes("diff-tree"))), refusal("ancestry-unknown"));
  });
});
