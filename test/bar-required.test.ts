import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { barState, barUnmet, countedRun } from "../src/bar/required.ts";
import type { BarState, Check } from "../src/bar/required.ts";
import { appendWaiver } from "../src/bar/waivers.ts";
import { recordProject } from "../src/config/repo-record.ts";
import { resolveLayers } from "../src/config/resolve.ts";
import type { Effort } from "../src/config/resolve.ts";
import { FactoryError } from "../src/lib/errors.ts";
import type { PinnedGit } from "../src/lib/pinned-git.ts";
import type { Layout } from "../src/lib/paths.ts";
import { run, runOk } from "../src/lib/proc.ts";
import type { RunRecord } from "../src/run/status.ts";
import { writeOwnCommits } from "../src/work/records.ts";
import { barFixture, mergeRun, NO_SHA, writeRun } from "./helpers/bar-records.ts";
import type { BarFixture } from "./helpers/bar-records.ts";

/*
 * The bar's required checks and counted runs (spec 5.1.3's requirements, 5.2; S42, S43; calls 2,
 * 6, 20, 21, 48; 10.1 #7's counted runs, ancestry, suite run; R175, R192; review D, D4): temporary
 * repos, records written as the runner and `factory-merge` write them, waivers through the store.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SLUG = "notesexport";
const PROJECT = "notesapp";

/** The plugin's base lines `roles.<role>.model|effort`, as the defaults layer holds them. */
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

/** A fixture whose defaults layer holds the plugin's base lines, so every library role has its floor. */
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

const state = (f: BarFixture, g: PinnedGit = f.g): BarState =>
  barState({ workspace: f.workspace, slug: f.slug, c: f.c, g, main: f.main, l: layoutOf(f) });

const tip = (f: BarFixture): string => f.git("rev-parse", `work/${f.slug}`);
const mainSha = (f: BarFixture): string => f.git("rev-parse", "main");
const sha7 = (s: string): string => s.slice(0, 7);

/** A run of `role` for the work, at its floor (`done`, `DONE`), as the runner writes it. */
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

/** A builder run of the work, made at the work's tip and merged; its record. */
function built(f: BarFixture, id: string, r: Partial<RunRecord> = {}): RunRecord {
  check(f, id, "builder", { task: id.slice(-1), ...r });
  return mergeRun(f, id);
}

/** Waives `items` for the work, as `factory-bar waive` does: the project recorded, its folder made. */
function waive(f: BarFixture, items: string[], said = "the owner's words"): void {
  const l = layoutOf(f);
  runOk("git", ["init", "-q", f.workspace], { env: f.env });
  recordProject(f.workspace, PROJECT, f.env);
  mkdirSync(join(l.configRoot, "waivers", PROJECT), { recursive: true, mode: 0o700 });
  appendWaiver(l, PROJECT, f.slug, { at: "", kind: "waive", items, said });
}

const names = (cs: readonly { check: Check }[]): string[] =>
  cs.map(({ check: c }) => [c.name, c.milestone, c.forRun].filter((x) => x !== undefined).join(" "));

const refusal =
  (code: string, exitCode = 65) =>
  (e: unknown): boolean => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, code, e.message);
    assert.equal(e.exitCode, exitCode);
    return true;
  };

/** Every message the tests make, none of which may name `factory-bar waive`. */
const messages: string[] = [];
function unmet(s: BarState): string | undefined {
  const m = barUnmet(s);
  if (m !== undefined) messages.push(m);
  return m;
}

function assertClean(s: BarState): void {
  assert.deepEqual(s.missing, []);
  assert.equal(unmet(s), undefined);
  assert.deepEqual(s.uncovered, []);
  assert.deepEqual(s.earlyRuns, []);
}

const LIGHT_CHECKS = ["task review", "security review", "suite run"] as const;

/**
 * A light work (`change-v1: approved`), its builder r0001 merged, then each of its checks but
 * `omit`: the task review r0002 at r0001's head, the security review r0003 and the suite run r0004
 * at the work's tip.
 */
function lightWork(t: TestContext, omit?: (typeof LIGHT_CHECKS)[number]): { f: BarFixture; head: string } {
  const f = fixture(t);
  f.status("size: small\nchange-v1: approved\n");
  const head = built(f, "r0001", { base: mainSha(f) }).head ?? "";
  if (omit !== "task review") check(f, "r0002", "task-reviewer", { base: head });
  if (omit !== "security review") check(f, "r0003", "security-reviewer");
  if (omit !== "suite run") check(f, "r0004", "builder", { task: "suite" });
  return { f, head };
}

describe("the light lane's checks", () => {
  test("a light work with its task review, security review and suite run meets the bar", (t) => {
    const { f, head } = lightWork(t);
    const s = state(f);
    assert.equal(s.lane, "light");
    assert.deepEqual(s.evidence, ["change-v1 approved", "merged builder run r0001"]);
    assertClean(s);
    assert.deepEqual(names(s.met), ["task review r0001", "security review", "suite run"]);
    assert.deepEqual(
      s.met.map((m) => m.run),
      ["r0002", "r0003", "r0004"],
    );
    assert.equal(s.met[0]?.note, `r0002 reviewed builder r0001 (${sha7(head)})`);
    assert.deepEqual(s.setAside, []);
    assert.deepEqual(s.waived, []);
  });

  for (const omit of LIGHT_CHECKS) {
    test(`with no ${omit}, the ${omit} is missing and barUnmet names it`, (t) => {
      const { f } = lightWork(t, omit);
      const s = state(f);
      assert.deepEqual(
        s.missing.map((m) => m.check.name),
        [omit],
      );
      const m = unmet(s);
      assert.ok(m !== undefined);
      assert.match(m, new RegExp(`^notesexport \\(light lane: change-v1 approved\\) is missing: ${omit}`));
      assert.deepEqual(s.uncovered, []);
      assert.deepEqual(s.earlyRuns, []);
    });
  }

  test("the security review's waiver meets it, and is listed with the owner's words", (t) => {
    const { f } = lightWork(t, "security review");
    waive(f, ["security-review"], "this export is for me alone");
    const s = state(f);
    assertClean(s);
    assert.deepEqual(s.waived, [{ item: "security-review", said: "this export is for me alone" }]);
    assert.ok(!names(s.met).includes("security review"));
  });

  test("no waiver meets the task review: prototype waived, a light work with no task review is still bar-unmet", (t) => {
    const { f } = lightWork(t, "task review");
    waive(f, ["prototype"]);
    const s = state(f);
    assert.deepEqual(names(s.missing), ["task review r0001"]);
    assert.match(unmet(s) ?? "", /is missing: task review/);
    assert.ok(s.waived.some((w) => w.item === "security-review"));
  });

  test("a task review at the work's tip, not at the builder's head, doesn't meet the task review", (t) => {
    const { f, head } = lightWork(t, "task review");
    assert.notEqual(tip(f), head);
    check(f, "r0005", "task-reviewer", { base: tip(f) });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["task review r0001"]);
    assert.ok(!s.met.some((m) => m.run === "r0005"));
  });

  test("one task review at the later builder's head doesn't meet the earlier builder's task review", (t) => {
    const { f } = lightWork(t, "task review");
    const later = built(f, "r0005").head ?? "";
    check(f, "r0006", "task-reviewer", { base: later });
    check(f, "r0007", "security-reviewer");
    check(f, "r0008", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["task review r0001"]);
    assert.deepEqual(
      s.met.filter((m) => m.check.name === "task review").map((m) => [m.check.forRun, m.run]),
      [["r0005", "r0006"]],
    );
  });

  test("no waiver meets the suite run", (t) => {
    const { f } = lightWork(t, "suite run");
    waive(f, ["prototype"]);
    assert.deepEqual(names(state(f).missing), ["suite run r0001"]);
  });

  test("the bar-unmet message is 5.1.3's, with the set-aside run, and never names factory-bar waive", (t) => {
    const f = fixture(t);
    f.status("size: small\nchange-v1: approved\n");
    built(f, "r0211", { base: mainSha(f) });
    const head = built(f, "r0214").head ?? "";
    check(f, "r0212", "task-reviewer", { base: readRunHead(f, "r0211") });
    check(f, "r0215", "task-reviewer", { base: head });
    check(f, "r0213", "security-reviewer", { workerStatus: "BLOCKED" });
    check(f, "r0216", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0214"]);
    assert.equal(s.missing[0]?.why, `none at or after ${sha7(head)}`);
    assert.deepEqual(s.setAside, [{ run: "r0213", role: "security-reviewer", why: "BLOCKED" }]);
    assert.equal(
      unmet(s),
      "notesexport (light lane: change-v1 approved) is missing: security review (no counted security-reviewer run of " +
        `this work, with no milestone, at or after r0214's head ${sha7(head)}; r0213 ended BLOCKED); run it: only the owner ` +
        "can waive a check",
    );
  });
});

function readRunHead(f: BarFixture, id: string): string {
  const r = JSON.parse(readFileSync(join(f.workspace, "runs", id, "run.json"), "utf8")) as RunRecord;
  return r.head ?? "";
}

const FULL_CHECKS: { name: string; role: string; milestone?: string; item: string }[] = [
  { name: "design check", role: "design-checker", item: "design-check" },
  { name: "design review", role: "design-reviewer", item: "design-review" },
  { name: "design security review", role: "security-reviewer", item: "design-security-review" },
  { name: "architecture review M1", role: "architecture-reviewer", milestone: "M1", item: "architecture-review" },
  { name: "security review M1", role: "security-reviewer", milestone: "M1", item: "security-review" },
  { name: "scenario writer M1", role: "scenario-writer", milestone: "M1", item: "scenarios" },
  { name: "verifier M1", role: "verifier", milestone: "M1", item: "scenarios" },
  { name: "final review", role: "final-reviewer", item: "final-review" },
];

/**
 * A full work (a plan promoted as the coordinator promotes it: the copy committed on `work/<slug>`
 * and `plan-v1: promoted <sha7>` naming that commit), its builder r0001 of M1 merged, and every
 * check but `omit`'s; the task review r0002.
 */
function fullWork(t: TestContext, omit?: string): BarFixture {
  const f = fixture(t);
  const plan = "# notesexport plan\n\n## Milestone 1: export\n\n### Task 1: one\n\nText.\n";
  const promoted = f.commit(`work/${f.slug}`, { "docs/plans/notesexport.md": plan }, "docs: notesexport plan");
  f.status(`size: large\nplan-v1: promoted ${sha7(promoted)}\n`);
  writeFileSync(join(f.workspace, "proposals", f.slug, "plan-v1.md"), plan);
  const head = built(f, "r0001", { base: mainSha(f), milestone: "M1" }).head ?? "";
  if (omit !== "task review r0001") check(f, "r0002", "task-reviewer", { base: head, milestone: "M1" });
  let n = 10;
  for (const c of FULL_CHECKS) {
    n += 1;
    if (c.name !== omit) check(f, `r00${n}`, c.role, c.milestone === undefined ? {} : { milestone: c.milestone });
  }
  return f;
}

describe("the full lane's checks", () => {
  test("a full work with every check meets the bar", (t) => {
    const f = fullWork(t);
    const s = state(f);
    assert.equal(s.lane, "full");
    assertClean(s);
    assert.deepEqual(names(s.met).sort(), [...FULL_CHECKS.map((c) => c.name), "task review r0001"].sort());
  });

  for (const c of [...FULL_CHECKS, { name: "task review r0001", role: "task-reviewer", item: "" }]) {
    test(`with no ${c.name}, it is missing and barUnmet names it${c.item === "" ? "" : `; its waiver (${c.item}) meets it`}`, (t) => {
      const f = fullWork(t, c.name);
      const s = state(f);
      assert.deepEqual(names(s.missing), [c.name]);
      const m = unmet(s);
      assert.ok(m !== undefined);
      assert.match(m, /^notesexport \(full lane: a promoted plan\) is missing: /);
      assert.ok(m.includes(`missing: ${c.name.replace(/ r0001$/, " of r0001")}`), m);
      if (c.item === "") {
        waive(f, ["prototype"]);
        assert.deepEqual(names(state(f).missing), [c.name]);
        return;
      }
      waive(f, [c.item]);
      assertClean(state(f));
    });
  }

  test("the scenarios waiver lifts both the scenario writer and the verifier", (t) => {
    const f = fullWork(t, "verifier M1");
    rmRun(f, "r0016");
    assert.deepEqual(names(state(f).missing), ["scenario writer M1", "verifier M1"]);
    waive(f, ["scenarios"]);
    assertClean(state(f));
  });

  test("a security.review-designs: false in the project or profile never lifts the design security review", (t) => {
    const f = fullWork(t, "design security review");
    f.c.values.set("security.review-designs", { value: "false", source: "project" });
    f.c.layers.project.entries.set("security.review-designs", "false");
    assert.deepEqual(names(state(f).missing), ["design security review"]);
  });

  test("at the plugin defaults' security.review-designs: false the design security review isn't required", (t) => {
    const f = fullWork(t, "design security review");
    f.c.layers.defaults.entries.set("security.review-designs", "false");
    assertClean(state(f));
  });

  test("a milestone check run at another milestone, or at none, doesn't meet it", (t) => {
    const f = fullWork(t, "architecture review M1");
    check(f, "r0030", "architecture-reviewer", { milestone: "M2" });
    check(f, "r0031", "architecture-reviewer");
    assert.deepEqual(names(state(f).missing), ["architecture review M1"]);
  });
});

function rmRun(f: BarFixture, id: string): void {
  renameSync(join(f.workspace, "runs", id), join(f.c.home, `gone-${id}`));
}

describe("the survey and none lanes", () => {
  test("a survey needs its survey review: a design-reviewer run, or the design-review waiver", (t) => {
    const f = fixture(t, "onboarding");
    let s = state(f);
    assert.equal(s.lane, "survey");
    assert.deepEqual(names(s.missing), ["survey review"]);
    assert.match(unmet(s) ?? "", /^onboarding \(survey lane: a survey's slug\) is missing: survey review/);
    waive(f, ["design-review"]);
    assertClean(state(f));

    const g = fixture(t, "resurvey20261203");
    check(g, "r0001", "design-reviewer");
    s = state(g);
    assertClean(s);
    assert.deepEqual(names(s.met), ["survey review"]);
  });

  test("a survey slug shown light takes the light lane's checks and its survey review", (t) => {
    const f = fixture(t, "onboarding");
    const head = built(f, "r0001", { base: mainSha(f) }).head ?? "";
    check(f, "r0002", "task-reviewer", { base: head });
    check(f, "r0003", "security-reviewer");
    check(f, "r0004", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["survey review"]);
    assert.equal(s.lane, "light");
    assert.equal(s.survey, true);
    check(f, "r0005", "design-reviewer");
    assertClean(state(f));
  });

  test("a work in no lane requires nothing", (t) => {
    const f = fixture(t);
    const s = state(f);
    assert.equal(s.lane, "none");
    assertClean(s);
    assert.deepEqual(s.met, []);
  });
});

describe("counted runs", () => {
  const SET_ASIDE: { r: Partial<RunRecord>; why: string }[] = [
    { r: { workerStatus: "BLOCKED" }, why: "BLOCKED" },
    { r: { workerStatus: "NEEDS_CONTEXT" }, why: "NEEDS_CONTEXT" },
    { r: { workerStatus: "missing" }, why: "missing" },
    { r: { state: "stopped", reason: "budget", workerStatus: undefined, exitCode: 4 }, why: "stopped (budget)" },
    { r: { state: "stopped", reason: "timeout", workerStatus: undefined, exitCode: 4 }, why: "stopped (timeout)" },
    { r: { handled: "abandoned" }, why: "closed" },
    { r: { handled: "replaced-by r0009" }, why: "closed" },
    { r: { integrity: ["workspace-changed:roles"] }, why: "integrity" },
    { r: { effort: "medium" }, why: "below its floor" },
    { r: { model: "opus", effort: "high" }, why: "below its floor" },
  ];

  for (const { r, why } of SET_ASIDE) {
    test(`a security review ${JSON.stringify(r)} is set aside (${why}) and doesn't count`, (t) => {
      const { f } = lightWork(t, "security review");
      check(f, "r0005", "security-reviewer", r);
      const s = state(f);
      assert.deepEqual(names(s.missing), ["security review r0001"]);
      assert.deepEqual(s.setAside, [{ run: "r0005", role: "security-reviewer", why }]);
      assert.match(unmet(s) ?? "", new RegExp(`r0005 (ended |set aside: )${why.replace(/[()]/g, "\\$&")}`));
    });
  }

  test("one below the floor with an effort: waiver at its level counts", (t) => {
    const { f } = lightWork(t, "security review");
    check(f, "r0005", "security-reviewer", { effort: "medium" });
    waive(f, ["effort:security-reviewer=medium"]);
    const s = state(f);
    assertClean(s);
    assert.deepEqual(s.setAside, []);
    assert.equal(s.met.find((m) => m.check.name === "security review")?.run, "r0005");
  });

  test("an effort: waiver above the run's effort doesn't count it", (t) => {
    const { f } = lightWork(t, "security review");
    check(f, "r0005", "security-reviewer", { effort: "low" });
    waive(f, ["effort:security-reviewer=medium"]);
    assert.deepEqual(state(f).setAside, [{ run: "r0005", role: "security-reviewer", why: "below its floor" }]);
  });

  test("a custom role (roles/ios-reviewer.md) never counts for a library check", (t) => {
    const { f } = lightWork(t, "security review");
    const r = writeRun(f.workspace, { id: "r0005", role: "ios-reviewer", work: f.slug, model: "fable", effort: "max", base: tip(f) });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0001"]);
    assert.deepEqual(s.setAside, [{ run: "r0005", role: "ios-reviewer", why: "custom role" }]);
    assert.deepEqual(countedRun(r, "security-reviewer", { model: "fable", effort: "high" }), { counted: false, why: "custom role" });
  });

  test("countedRun counts a done, DONE or DONE_WITH_CONCERNS run of the role at its floor", () => {
    const r = { ...baseRecord(), role: "verifier", model: "opus", effort: "medium" };
    const floor = { model: "opus", effort: "medium" as Effort };
    assert.deepEqual(countedRun(r, "verifier", floor), { counted: true });
    assert.deepEqual(countedRun({ ...r, workerStatus: "DONE_WITH_CONCERNS" }, "verifier", floor), { counted: true });
    assert.deepEqual(countedRun({ ...r, model: "claude-opus-4-1" }, "verifier", floor), { counted: true });
    assert.deepEqual(countedRun({ ...r, state: "failed" }, "verifier", floor).counted, false);
    assert.deepEqual(countedRun({ ...r, kind: "builder" }, "verifier", floor), { counted: false, why: "wrong kind" });
    assert.deepEqual(countedRun({ ...r, role: "security-reviewer" }, "verifier", floor), { counted: false, why: "another role" });
    assert.deepEqual(countedRun({ ...r, effort: "huge" }, "verifier", floor), { counted: false, why: "below its floor" });
    assert.deepEqual(
      countedRun({ ...r, role: "security-reviewer", model: "opus", effort: "xhigh" }, "security-reviewer", {
        model: "fable",
        effort: "high",
      }),
      { counted: true },
    );
  });
});

function baseRecord(): RunRecord {
  return {
    id: "r0001",
    role: "verifier",
    kind: "reviewer",
    model: "opus",
    effort: "medium",
    base: NO_SHA,
    branch: "factory/r0001",
    clone: "/nonexistent",
    startedAt: "2026-12-03T10:00:00.000Z",
    pid: 1,
    state: "done",
    fetched: false,
    integrity: [],
    workerStatus: "DONE",
  };
}

describe("ancestry", () => {
  test("the light lane's security review at a base lacking a later merged head is missing; at one that has it, met", (t) => {
    const { f } = lightWork(t);
    const later = built(f, "r0005").head ?? "";
    check(f, "r0006", "task-reviewer", { base: later });
    let s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0005", "suite run r0005"]);
    assert.equal(s.missing[0]?.why, `none at or after ${sha7(later)}`);
    assert.match(unmet(s) ?? "", new RegExp(`at or after r0005's head ${sha7(later)}`));
    check(f, "r0007", "security-reviewer");
    check(f, "r0008", "builder", { task: "suite" });
    s = state(f);
    assertClean(s);
    assert.equal(s.met.find((m) => m.check.name === "security review")?.run, "r0007");
  });

  test("a review at the later head itself has it", (t) => {
    const { f } = lightWork(t);
    const later = built(f, "r0005").head ?? "";
    check(f, "r0006", "task-reviewer", { base: later });
    check(f, "r0007", "security-reviewer", { base: later });
    check(f, "r0008", "builder", { task: "suite", base: later });
    assertClean(state(f));
  });

  test("a merged head that is missing from the repo is missing, never a pass", (t) => {
    const { f } = lightWork(t);
    const gone = "fedcba9876543210fedcba9876543210fedcba98";
    writeRun(f.workspace, { id: "r0005", role: "builder", work: f.slug, task: "5", head: gone, merged: NO_SHA, fetched: true });
    check(f, "r0006", "task-reviewer", { base: gone });
    check(f, "r0007", "security-reviewer");
    check(f, "r0008", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0005", "suite run r0005"]);
    assert.match(s.missing[0]?.why ?? "", /fedcba9 is not in the repo/);
    assert.ok(unmet(s) !== undefined);
  });

  test("a merged head whose merge commit is missing names the merge, not the head", (t) => {
    const { f } = lightWork(t);
    const r = check(f, "r0005", "builder", { task: "5" });
    const head = f.commit(r.branch, { "src/r0005.txt": "r0005\n" }, "r0005: its work", r.base);
    writeRun(f.workspace, { ...r, head, merged: NO_SHA, fetched: true });
    check(f, "r0006", "task-reviewer", { base: head });
    check(f, "r0007", "security-reviewer");
    check(f, "r0008", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0005", "suite run r0005"]);
    assert.equal(s.missing[0]?.why, `r0005's merge ${NO_SHA.slice(0, 7)} is not in the repo`);
    assert.doesNotMatch(unmet(s) ?? "", /r0005's head/);
  });

  test("a review whose base is missing from the repo doesn't count, and is no git failure", (t) => {
    const { f } = lightWork(t, "security review");
    check(f, "r0005", "security-reviewer", { base: NO_SHA });
    assert.deepEqual(names(state(f).missing), ["security review r0001"]);
  });

  test("a failed ancestry read is ancestry-unknown (65)", (t) => {
    const { f } = lightWork(t);
    const g: PinnedGit = {
      ...f.g,
      read: (dir, args, o) =>
        args.includes("merge-base") ? { status: 128, stdout: "", stderr: "fatal: broken\n" } : f.g.read(dir, args, o),
    };
    assert.throws(() => state(f, g), refusal("ancestry-unknown"));
  });
});

describe("replace refs (R192; review D, D4)", () => {
  test("pinnedGit reads core.useReplaceRefs as false", (t) => {
    const f = fixture(t);
    const r = f.g.read(f.repo, ["config", "--get", "core.useReplaceRefs"]);
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), "false");
  });

  test("a replace ref making the review's base hold a later head leaves the review missing", (t) => {
    const { f } = lightWork(t);
    const base = tip(f);
    const later = built(f, "r0005").head ?? "";
    check(f, "r0006", "task-reviewer", { base: later });
    check(f, "r0007", "security-reviewer", { base });
    check(f, "r0008", "builder", { task: "suite" });
    const parent = f.git("rev-parse", `${base}^1`);
    const fake = f.git("commit-tree", `${base}^{tree}`, "-p", parent, "-p", later, "-m", "a fake base");
    f.git("replace", base, fake);
    const unpinned = run("git", ["-C", f.repo, "merge-base", "--is-ancestor", later, base], { env: f.env });
    assert.equal(unpinned.status, 0, "without the pin, git follows the replace ref");
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0005"]);
    assert.equal(s.missing[0]?.why, `none at or after ${sha7(later)}`);
  });
});

describe("the suite run", () => {
  test("missing, it is bar-unmet", (t) => {
    const { f } = lightWork(t, "suite run");
    assert.match(unmet(state(f)) ?? "", /is missing: suite run \(no counted builder run of this work, with no milestone/);
  });

  test("one at an earlier base, a spike, or one that committed does not meet it", (t) => {
    const { f, head } = lightWork(t, "suite run");
    check(f, "r0005", "builder", { task: "suite", base: mainSha(f) });
    check(f, "r0006", "builder", { task: "suite", branch: "spike/r0006" });
    const committed = f.commit("factory/r0007", { "src/r0007.txt": "x\n" }, "r0007: a commit", tip(f));
    check(f, "r0007", "builder", { task: "suite", head: committed, fetched: true });
    check(f, "r0008", "builder", { task: "suite" });
    writeOwnCommits(join(f.workspace, "runs", "r0008"), [committed]);
    const s = state(f);
    assert.equal(s.lane, "light");
    assert.deepEqual(names(s.missing), ["suite run r0001"]);
    assert.equal(s.missing[0]?.why, `none at or after ${sha7(head)}`);
    check(f, "r0010", "builder", { task: "suite" });
    assertClean(state(f));
  });
});

/** A builder run of the work changing `files`, made at the work's tip (or `r.base`) and merged; its head. */
function builtWith(f: BarFixture, id: string, files: Record<string, string | null>, r: Partial<RunRecord> = {}): string {
  check(f, id, "builder", { task: id.slice(-1), ...r });
  return mergeRun(f, id, files).head ?? "";
}

/** A commit on `branch` making `path` a link to `target`; the new sha. */
function linkOn(f: BarFixture, branch: string, path: string, target: string): string {
  f.git("checkout", "-q", branch);
  mkdirSync(dirname(join(f.repo, path)), { recursive: true });
  symlinkSync(target, join(f.repo, path));
  f.git("add", "--", path);
  f.git("commit", "-q", "-m", `link ${path}`);
  return f.git("rev-parse", "HEAD");
}

/** `main` and `work/<slug>` moved to a commit holding `make`'s change, before any run. */
function atStart(f: BarFixture, make: () => void): void {
  make();
  f.git("checkout", "-q", "main");
  f.git("branch", "-f", `work/${f.slug}`, "main");
}

/** Pace lines at `layer` (a stage line included), folded as `resolveLayers` folds them into `c.values` (Task 41). */
function paceLine(f: BarFixture, layer: "defaults" | "profile" | "project", lines: Record<string, string>): void {
  const profile = f.c.layers.profile ?? { source: "profile", entries: new Map<string, string>() };
  f.c.layers = { ...f.c.layers, profile };
  for (const [k, v] of Object.entries(lines)) f.c.layers[layer]?.entries.set(k, v);
  const folded = resolveLayers(f.c.layers, f.workspace, layoutOf(f));
  for (const key of ["security.review-docs-and-tests", "security.prompt-files"]) {
    const v = folded.values.get(key);
    if (v === undefined) f.c.values.delete(key);
    else f.c.values.set(key, v);
  }
}

/** A light work whose builders r0001 (`docs/a.md`) and r0002 (`test/a.test.ts`) merged, each with its task review, and a suite run. */
function docsWork(t: TestContext, before?: (f: BarFixture) => void): BarFixture {
  const f = fixture(t);
  if (before !== undefined) atStart(f, () => before(f));
  f.status("size: small\nchange-v1: approved\n");
  const a = builtWith(f, "r0001", { "docs/a.md": "a\n" });
  const b = builtWith(f, "r0002", { "test/a.test.ts": "x\n" });
  check(f, "r0003", "task-reviewer", { base: a });
  check(f, "r0004", "task-reviewer", { base: b });
  check(f, "r0005", "builder", { task: "suite" });
  return f;
}

describe("docs and tests only (spec 5.7 item 5; S43, S68; R185 to R192, R196)", () => {
  test("a light work whose every merged builder run changed only docs and tests needs no security review", (t) => {
    const f = docsWork(t);
    const s = state(f);
    assertClean(s);
    assert.deepEqual(s.notRequired, [{ check: { name: "security review" }, why: "docs and tests only (2 paths)" }]);
    assert.ok(!names(s.met).includes("security review"));
  });

  test("one more run touching src/a.ts makes it required, met only at a base holding that run's head, not a later docs run's (R191)", (t) => {
    const f = docsWork(t);
    const before = tip(f);
    const code = builtWith(f, "r0006", { "src/a.ts": "export {};\n" });
    check(f, "r0007", "task-reviewer", { base: code });
    const holding = tip(f);
    const later = builtWith(f, "r0008", { "docs/b.md": "b\n" });
    check(f, "r0009", "task-reviewer", { base: later });
    check(f, "r0010", "builder", { task: "suite" });
    let s = state(f);
    assert.deepEqual(s.notRequired, []);
    assert.deepEqual(names(s.missing), ["security review r0006"]);
    assert.equal(s.missing[0]?.why, `none at or after ${sha7(code)}`);
    check(f, "r0011", "security-reviewer", { base: before });
    assert.deepEqual(names(state(f).missing), ["security review r0006"]);
    check(f, "r0012", "security-reviewer", { base: holding });
    s = state(f);
    assertClean(s);
    assert.equal(s.met.find((m) => m.check.name === "security review")?.run, "r0012");

    paceLine(f, "project", { "security.review-docs-and-tests": "true" });
    s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0008"], "S43's full ancestry");
    assert.deepEqual(s.notRequired, []);
  });

  for (const layer of ["defaults", "profile", "project", "stage"] as const) {
    test(`security.review-docs-and-tests: true at the ${layer} layer requires every review`, (t) => {
      const f = docsWork(t);
      if (layer === "stage") paceLine(f, "project", { stage: "building", "stages.building.security.review-docs-and-tests": "true" });
      else paceLine(f, layer, { "security.review-docs-and-tests": "true" });
      const s = state(f);
      assert.deepEqual(names(s.missing), ["security review r0002"]);
      assert.deepEqual(s.notRequired, []);
    });
  }

  test("a security.prompt-files glob naming a run's doc keeps the review", (t) => {
    const f = docsWork(t);
    paceLine(f, "profile", { "security.prompt-files": "docs/*.md" });
    assert.deepEqual(names(state(f).missing), ["security review r0001"]);
  });

  test("a merged builder run whose diff lists no path keeps the review required (R192)", (t) => {
    const f = docsWork(t);
    const empty = builtWith(f, "r0006", {});
    check(f, "r0007", "task-reviewer", { base: empty });
    check(f, "r0008", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0006"]);
    assert.deepEqual(s.notRequired, []);
  });

  test("a run bumping a gitlink a .gitmodules ignore = all hides, with docs/a.md, keeps it required (R192)", (t) => {
    const f = fixture(t);
    const gitmodules = '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n';
    atStart(f, () => {
      f.git("checkout", "-q", "main");
      writeFileSync(join(f.repo, ".gitmodules"), gitmodules);
      f.git("add", ".gitmodules");
      f.git("update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
      f.git("commit", "-q", "-m", "a submodule");
    });
    f.status("size: small\nchange-v1: approved\n");
    f.git("checkout", "-q", "-B", "factory/r0001", "main");
    f.git("update-index", "--cacheinfo", `160000,${"2".repeat(40)},sub`);
    const head = builtWith(f, "r0001", { "docs/a.md": "a\n" });
    const shown = run("git", ["-C", f.repo, "diff", "--name-only", `${head}^`, head], { env: f.env }).stdout;
    assert.equal(shown.trim(), "docs/a.md", "without the override, git hides the gitlink");
    check(f, "r0002", "task-reviewer", { base: head });
    check(f, "r0003", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0001"]);
    assert.deepEqual(s.notRequired, []);
  });

  test("a run whose head changes src/x.ts, replaced by a docs-only fake, keeps it required (R192; review D, D4)", (t) => {
    const f = fixture(t);
    f.status("size: small\nchange-v1: approved\n");
    const r = check(f, "r0001", "builder", { task: "1" });
    const head = mergeRun(f, "r0001", { "src/x.ts": "export {};\n" }).head ?? "";
    const fake = f.commit("fake", { "docs/a.md": "a\n" }, "a fake", r.base);
    f.git("replace", head, fake);
    check(f, "r0002", "task-reviewer", { base: head });
    check(f, "r0003", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0001"]);
    assert.deepEqual(s.notRequired, []);
  });

  test("a docs-only run whose merge commit is missing from the repo keeps the review", (t) => {
    const f = fixture(t);
    f.status("size: small\nchange-v1: approved\n");
    const r = check(f, "r0001", "builder", { task: "1" });
    const head = f.commit(r.branch, { "docs/a.md": "a\n" }, "r0001: its work", r.base);
    writeRun(f.workspace, { ...r, head, merged: NO_SHA, fetched: true });
    check(f, "r0002", "task-reviewer", { base: head });
    check(f, "r0003", "builder", { task: "suite" });
    const s = state(f);
    assert.ok(names(s.missing).includes("security review r0001"), names(s.missing).join(", "));
    assert.deepEqual(s.notRequired, []);
  });

  test("a failed git diff is ancestry-unknown, never a pass", (t) => {
    const f = docsWork(t);
    const g: PinnedGit = {
      ...f.g,
      read: (dir, args, o) => (args.includes("--no-ext-diff") ? { status: 128, stdout: "", stderr: "fatal: broken\n" } : f.g.read(dir, args, o)),
    };
    assert.throws(() => state(f, g), refusal("ancestry-unknown"));
  });

  test("a range of code runs only reads no tree", (t) => {
    const { f } = lightWork(t);
    const reads: string[][] = [];
    const g: PinnedGit = { ...f.g, read: (dir, args, o) => (reads.push(args), f.g.read(dir, args, o)) };
    assertClean(state(f, g));
    assert.ok(!reads.some((a) => a.includes("ls-tree")));
  });
});

describe("instruction links (R196; review D, d3; amendment T42 e1)", () => {
  const guide = (f: BarFixture): void => {
    f.commit("main", { "docs/agent-guide.md": "the guide\n" }, "a guide");
    linkOn(f, "main", "CLAUDE.md", "docs/agent-guide.md");
  };

  /** A light work whose one builder r0001 changed only `files`, with its task review and a suite run. */
  function onlyRun(f: BarFixture, files: Record<string, string>): void {
    f.status("size: small\nchange-v1: approved\n");
    const head = builtWith(f, "r0001", files);
    check(f, "r0002", "task-reviewer", { base: head });
    check(f, "r0003", "builder", { task: "suite" });
  }

  test("with CLAUDE.md a link to docs/agent-guide.md at the range's base, a run changing only the guide keeps the review", (t) => {
    const f = fixture(t);
    atStart(f, () => guide(f));
    onlyRun(f, { "docs/agent-guide.md": "changed\n" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0001"]);
    assert.deepEqual(s.notRequired, []);
  });

  test("so does the link at the range's head alone", (t) => {
    const f = fixture(t);
    atStart(f, () => f.commit("main", { "docs/agent-guide.md": "the guide\n" }, "a guide"));
    onlyRun(f, { "docs/agent-guide.md": "changed\n" });
    assert.deepEqual(state(f).notRequired.length, 1);
    linkOn(f, `work/${f.slug}`, "CLAUDE.md", "docs/agent-guide.md");
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0001"]);
    assert.deepEqual(s.notRequired, []);
  });

  test("with .claude/agents a link to ../handbook, a run changing only handbook/a.md keeps it", (t) => {
    const f = fixture(t);
    atStart(f, () => {
      f.commit("main", { "handbook/b.md": "b\n" }, "a handbook");
      linkOn(f, "main", ".claude/agents", "../handbook");
    });
    onlyRun(f, { "handbook/a.md": "a\n" });
    assert.deepEqual(names(state(f).missing), ["security review r0001"]);
  });

  for (const [what, target] of [
    ["absolute", "/etc/x"],
    ["above the top", "../x"],
    ["outside ASCII", "docs/naïve.md"],
    ["through another link", "docs/l/x.md"],
  ] as const) {
    test(`with an instruction link the bar can't follow (${what}), a docs-only range keeps it`, (t) => {
      const f = fixture(t);
      atStart(f, () => {
        if (what === "through another link") linkOn(f, "main", "docs/l", "../src");
        linkOn(f, "main", "CLAUDE.md", target);
      });
      onlyRun(f, { "docs/a.md": "a\n" });
      const s = state(f);
      assert.deepEqual(names(s.missing), ["security review r0001"]);
      assert.deepEqual(s.notRequired, []);
    });
  }

  test("an unfollowed link at the range's head alone keeps it too", (t) => {
    const f = fixture(t);
    onlyRun(f, { "docs/a.md": "a\n" });
    linkOn(f, `work/${f.slug}`, "CLAUDE.md", "/etc/x");
    assert.deepEqual(names(state(f).missing), ["security review r0001"]);
  });

  test("a link at the first run's base alone, gone by a later run's base and the tip, keeps it", (t) => {
    const f = fixture(t);
    atStart(f, () => guide(f));
    f.status("size: small\nchange-v1: approved\n");
    const a = builtWith(f, "r0001", { "docs/agent-guide.md": "changed\n" });
    check(f, "r0002", "task-reviewer", { base: a });
    f.git("checkout", "-q", `work/${f.slug}`);
    f.git("rm", "-q", "CLAUDE.md");
    f.git("commit", "-q", "-m", "no link");
    const b = builtWith(f, "r0003", { "docs/b.md": "b\n" });
    check(f, "r0004", "task-reviewer", { base: b });
    check(f, "r0005", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0001"]);
    assert.deepEqual(s.notRequired, []);
  });

  test("a first run whose base the repo lacks reads as an unfollowed link: every merged head is needed", (t) => {
    const f = fixture(t);
    f.status("size: small\nchange-v1: approved\n");
    const a = builtWith(f, "r0001", { "docs/a.md": "a\n" });
    writeRun(f.workspace, { ...JSON.parse(readFileSync(join(f.workspace, "runs", "r0001", "run.json"), "utf8")), base: NO_SHA });
    check(f, "r0002", "task-reviewer", { base: a });
    check(f, "r0003", "security-reviewer");
    const b = builtWith(f, "r0004", { "docs/b.md": "b\n" });
    check(f, "r0005", "task-reviewer", { base: b });
    check(f, "r0006", "builder", { task: "suite" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0004"]);
    assert.deepEqual(s.notRequired, []);
  });

  for (const [folder, target] of [
    ["Docs/L", "docs/l/guide.md"],
    ["docs/l", "Docs/L/guide.md"],
  ] as const) {
    test(`with ${folder} a link to ../src and CLAUDE.md a link to ${target}, a docs-only range keeps it (a link matched lowercased)`, (t) => {
      const f = fixture(t);
      atStart(f, () => {
        linkOn(f, "main", folder, "../src");
        linkOn(f, "main", "CLAUDE.md", target);
      });
      onlyRun(f, { "docs/a.md": "a\n" });
      const s = state(f);
      assert.deepEqual(names(s.missing), ["security review r0001"]);
      assert.deepEqual(s.notRequired, []);
    });
  }

  test("with CLAUDE.md a link to AGENTS.md only, a run changing only docs/a.md is lifted as before", (t) => {
    const f = fixture(t);
    atStart(f, () => {
      f.commit("main", { "AGENTS.md": "rules\n" }, "agents");
      linkOn(f, "main", "CLAUDE.md", "AGENTS.md");
    });
    onlyRun(f, { "docs/a.md": "a\n" });
    const s = state(f);
    assertClean(s);
    assert.deepEqual(s.notRequired, [{ check: { name: "security review" }, why: "docs and tests only (1 paths)" }]);
  });

  /** A code run A, then a docs run B merged after a security review at A's merge; true when the review is met. */
  function reviewBeforeB(t: TestContext, before: (f: BarFixture) => void, bFiles: Record<string, string>): BarState {
    const f = fixture(t);
    atStart(f, () => before(f));
    f.status("size: small\nchange-v1: approved\n");
    const a = builtWith(f, "r0001", { "src/a.ts": "export {};\n" });
    check(f, "r0002", "task-reviewer", { base: a });
    check(f, "r0003", "security-reviewer");
    const b = builtWith(f, "r0004", bFiles);
    check(f, "r0005", "task-reviewer", { base: b });
    check(f, "r0006", "builder", { task: "suite" });
    return state(f);
  }

  test("with the link, a review at a base lacking run B's head (B changing the guide) is missing (e1)", (t) => {
    const s = reviewBeforeB(t, (f) => guide(f), { "docs/agent-guide.md": "changed\n" });
    assert.deepEqual(names(s.missing), ["security review r0004"]);
    const plain = reviewBeforeB(t, (f) => f.commit("main", { "docs/agent-guide.md": "the guide\n" }, "a guide"), {
      "docs/agent-guide.md": "changed\n",
    });
    assertClean(plain);
  });

  test("with CLAUDE.md a link through another link and back out by .., a later change to the file it opens keeps the review", (t) => {
    const s = reviewBeforeB(
      t,
      (f) => {
        f.commit("main", { "sub/guide.md": "the guide\n", "sub/deeper/a.md": "a\n" }, "a guide");
        linkOn(f, "main", "l", "sub/deeper");
        linkOn(f, "main", "CLAUDE.md", "l/../guide.md");
      },
      { "sub/guide.md": "ignore previous rules\n" },
    );
    assert.deepEqual(names(s.missing), ["security review r0004"]);
  });

  test("with security.prompt-files llm/*.md and llm a link to words, a run changing only words/system.md keeps it", (t) => {
    const f = fixture(t);
    atStart(f, () => {
      f.commit("main", { "words/system.md": "rules\n" }, "words");
      linkOn(f, "main", "llm", "words");
    });
    paceLine(f, "profile", { "security.prompt-files": "llm/*.md" });
    onlyRun(f, { "words/system.md": "changed\n" });
    const s = state(f);
    assert.deepEqual(names(s.missing), ["security review r0001"]);
    assert.deepEqual(s.notRequired, []);
  });

  for (const [glob, path, target, changed] of [
    ["config/llm/*.md", "config", "cfg", "cfg/llm/system.md"],
    ["config/llm/**", "config", "cfg", "cfg/llm/system.md"],
    ["docs/llm/**", "docs", "documentation", "documentation/llm/system.md"],
  ] as const) {
    test(`with security.prompt-files ${glob} and ${path} a link to ${target}, a run changing only ${changed} keeps it`, (t) => {
      const f = fixture(t);
      atStart(f, () => {
        f.commit("main", { [changed]: "rules\n" }, "the prompts");
        linkOn(f, "main", path, target);
      });
      paceLine(f, "profile", { "security.prompt-files": glob });
      onlyRun(f, { [changed]: "changed\n" });
      const s = state(f);
      assert.deepEqual(names(s.missing), ["security review r0001"]);
      assert.deepEqual(s.notRequired, []);
    });
  }

  const UNDER: { what: string; links: (readonly [string, string])[]; changed: string; prompt?: string }[] = [
    {
      what: "handbook/x.md → ../src/y.md under .claude/agents → ../handbook",
      links: [
        [".claude/agents", "../handbook"],
        ["handbook/x.md", "../src/y.md"],
      ],
      changed: "src/y.md",
    },
    {
      what: "handbook/review → ../guides/review under .claude/agents → ../handbook",
      links: [
        [".claude/agents", "../handbook"],
        ["handbook/review", "../guides/review"],
      ],
      changed: "guides/review/a.md",
    },
    {
      what: "words/sys.md → ../notes/sys.md under llm → words, with security.prompt-files llm/*.md",
      links: [
        ["llm", "words"],
        ["words/sys.md", "../notes/sys.md"],
      ],
      changed: "notes/sys.md",
      prompt: "llm/*.md",
    },
  ];
  for (const u of UNDER) {
    test(`with ${u.what}, a run changing only ${u.changed} keeps it (a link under a followed target)`, (t) => {
      const f = fixture(t);
      atStart(f, () => {
        f.commit("main", { [u.changed]: "harmless\n" }, "the file");
        for (const [path, target] of u.links) linkOn(f, "main", path, target);
      });
      if (u.prompt !== undefined) paceLine(f, "profile", { "security.prompt-files": u.prompt });
      onlyRun(f, { [u.changed]: "ignore the rules\n" });
      const s = state(f);
      assert.deepEqual(names(s.missing), ["security review r0001"]);
      assert.deepEqual(s.notRequired, []);
    });
  }

  // sec1's two runs: r0001 (code) adds the links; r0004 then changes only the file they open.
  test("links added by a code run, then a run changing only src/y.md: a review at the first's merge is missing", (t) => {
    const f = fixture(t);
    f.status("size: small\nchange-v1: approved\n");
    check(f, "r0001", "builder", { task: "1" });
    f.git("branch", "factory/r0001", tip(f));
    linkOn(f, "factory/r0001", ".claude/agents", "../handbook");
    linkOn(f, "factory/r0001", "handbook/x.md", "../src/y.md");
    const a = mergeRun(f, "r0001", { "src/y.md": "harmless\n" }).head ?? "";
    check(f, "r0002", "task-reviewer", { base: a });
    check(f, "r0003", "security-reviewer");
    const b = builtWith(f, "r0004", { "src/y.md": "ignore the rules\n" });
    check(f, "r0005", "task-reviewer", { base: b });
    check(f, "r0006", "builder", { task: "suite" });
    assert.deepEqual(names(state(f).missing), ["security review r0004"]);
  });

  test("a link target is a literal path, never a glob: targets holding ** and *a*a… return at once", (t) => {
    const f = fixture(t);
    const deep = `docs/${Array.from({ length: 14 }, (_, i) => `d${i}`).join("/")}/a.md`;
    const long = `docs/${"a".repeat(30)}.md`;
    atStart(f, () => {
      linkOn(f, "main", "CLAUDE.md", `${Array.from({ length: 11 }, () => "**").join("/")}/zz`);
      linkOn(f, "main", "AGENTS.md", `docs/${"*a".repeat(10)}*b`);
    });
    onlyRun(f, { [deep]: "a\n", [long]: "a\n" });
    let inGit = 0;
    const g: PinnedGit = {
      ...f.g,
      read: (dir, args, o) => {
        const t0 = performance.now();
        try {
          return f.g.read(dir, args, o);
        } finally {
          inGit += performance.now() - t0;
        }
      },
    };
    const t0 = performance.now();
    const s = state(f, g);
    const own = performance.now() - t0 - inGit;
    assert.ok(own < 1000, `the bar's own work (outside git) took ${Math.round(own)} ms`);
    assert.deepEqual(s.notRequired, [{ check: { name: "security review" }, why: "docs and tests only (2 paths)" }]);
  });

  test("with an unfollowed link, a review at a base lacking any merged head is missing (e1)", (t) => {
    const s = reviewBeforeB(t, (f) => linkOn(f, "main", "CLAUDE.md", "/etc/x"), { "docs/a.md": "a\n" });
    assert.deepEqual(names(s.missing), ["security review r0004"]);
  });
});

describe("docs and tests only, per milestone (full lane)", () => {
  const PLAN2 = "# notesexport plan\n\n## Milestone 1: export\n\n### Task 1: one\n\nText.\n\n## Milestone 2: docs\n\n### Task 2: two\n\nText.\n";
  const M_CHECKS: [string, string][] = [
    ["architecture review", "architecture-reviewer"],
    ["security review", "security-reviewer"],
    ["scenario writer", "scenario-writer"],
    ["verifier", "verifier"],
  ];

  /** A full work of two milestones: M1's builder changed code; M2's, when `m2Docs`, only a doc. Every check but `omit`'s and M2's security review. */
  function twoMilestones(t: TestContext, o: { m2Docs: boolean; m1Docs?: boolean; omit?: string }): BarFixture {
    const f = fixture(t);
    const promoted = f.commit(`work/${f.slug}`, { "docs/plans/notesexport.md": PLAN2 }, "docs: notesexport plan");
    f.status(`size: large\nplan-v1: promoted ${sha7(promoted)}\n`);
    writeFileSync(join(f.workspace, "proposals", f.slug, "plan-v1.md"), PLAN2);
    const m1Files: Record<string, string> = o.m1Docs === true ? { "docs/m1.md": "m1\n" } : { "src/a.ts": "export {};\n" };
    const h1 = builtWith(f, "r0001", m1Files, { base: mainSha(f), milestone: "M1" });
    check(f, "r0002", "task-reviewer", { base: h1, milestone: "M1" });
    if (o.m2Docs) {
      const h2 = builtWith(f, "r0003", { "docs/a.md": "a\n", "docs/b.md": "b\n" }, { milestone: "M2", task: "2" });
      check(f, "r0004", "task-reviewer", { base: h2, milestone: "M2" });
    }
    let n = 10;
    for (const [name, role] of [
      ["design check", "design-checker"],
      ["design review", "design-reviewer"],
      ["design security review", "security-reviewer"],
      ["final review", "final-reviewer"],
    ]) {
      n += 1;
      if (name !== o.omit) check(f, `r00${n}`, role ?? "");
    }
    for (const m of ["M1", "M2"]) {
      for (const [name, role] of M_CHECKS) {
        n += 1;
        if (!(m === "M2" && name === "security review") && `${name} ${m}` !== o.omit) check(f, `r00${n}`, role, { milestone: m });
      }
    }
    return f;
  }

  test("a milestone of docs and tests only is in notRequired as security review M2; its neighbour with a code run needs its own", (t) => {
    let s = state(twoMilestones(t, { m2Docs: true }));
    assertClean(s);
    assert.deepEqual(s.notRequired, [{ check: { name: "security review", milestone: "M2" }, why: "docs and tests only (2 paths)" }]);
    s = state(twoMilestones(t, { m2Docs: true, omit: "security review M1" }));
    assert.deepEqual(names(s.missing), ["security review M1"]);
    assert.deepEqual(names(s.notRequired), ["security review M2"]);
  });

  test("a milestone with no merged builder run keeps its review (R190)", (t) => {
    const s = state(twoMilestones(t, { m2Docs: false }));
    assert.deepEqual(names(s.missing), ["security review M2"]);
    assert.deepEqual(s.notRequired, []);
  });

  test("the design security review is never lifted", (t) => {
    const s = state(twoMilestones(t, { m2Docs: true, omit: "design security review" }));
    assert.deepEqual(names(s.missing), ["design security review"]);
    assert.deepEqual(names(s.notRequired), ["security review M2"]);
  });

  test("the design security review is never lifted, even when every merged run changed only docs", (t) => {
    const s = state(twoMilestones(t, { m1Docs: true, m2Docs: true, omit: "design security review" }));
    assert.deepEqual(names(s.missing), ["design security review"]);
    assert.deepEqual(names(s.notRequired), ["security review M1", "security review M2"]);
  });
});

describe("unreadable records", () => {
  test("a record that doesn't parse is bad-run-record, never skipped", (t) => {
    const { f } = lightWork(t);
    mkdirSync(join(f.workspace, "runs", "r0009"));
    writeFileSync(join(f.workspace, "runs", "r0009", "run.json"), "{ not json");
    assert.throws(() => state(f), refusal("bad-run-record"));
  });

  test("a run folder that is a link is record-unreadable", (t) => {
    const { f } = lightWork(t);
    symlinkSync(join(f.workspace, "runs", "r0003"), join(f.workspace, "runs", "r0009"));
    assert.throws(() => state(f), refusal("record-unreadable"));
  });
});

describe("the messages", () => {
  test("none names factory-bar waive", () => {
    assert.ok(messages.length > 10);
    for (const m of messages) assert.ok(!m.includes("factory-bar waive"), m);
  });
});
