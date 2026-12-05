import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeLane, gatherEvidence, laneOf, pathInRange, SURVEY_SLUG } from "../src/bar/lane.ts";
import type { LaneEvidence } from "../src/bar/lane.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { readRecords } from "../src/work/records.ts";
import { barFixture, mergeRun, writeRun } from "./helpers/bar-records.ts";
import type { BarFixture } from "./helpers/bar-records.ts";

/*
 * The lane (spec 5.1.3's lanes, 5.1.6; S42, S64; calls 2, 26, 50; 10.1 #7's lane, #6's records):
 * derived from the work's evidence in temporary repos, with records written as the runner and
 * `factory-merge` write them.
 */

const lane = (f: BarFixture): ReturnType<typeof laneOf> =>
  laneOf(gatherEvidence({ workspace: f.workspace, slug: f.slug, c: f.c, g: f.g, main: f.main }));

const mainSha = (f: BarFixture): string => f.git("rev-parse", "main");

const isCode =
  (code: string) =>
  (e: unknown): boolean =>
    e instanceof FactoryError && e.code === code && e.exitCode === 65;

/** A light work: `change-v1: approved` and one merged builder run. */
function lightWork(t: TestContext, slug = "notesexport"): BarFixture {
  const f = barFixture(t, slug);
  f.status("size: small\nchange-v1: approved\n");
  writeRun(f.workspace, { id: "r0001", role: "builder", work: slug, task: "1", base: mainSha(f) });
  mergeRun(f, "r0001");
  return f;
}

describe("the light lane", () => {
  test("change-v1: approved in STATUS.md is light", (t) => {
    const f = barFixture(t, "notesexport");
    f.status("size: small\nchange-v1: superseded by v2\nchange-v2: approved\n");
    const r = lane(f);
    assert.deepEqual(r, { lane: "light", survey: false, evidence: ["change-v2 approved"] });
    assert.equal(describeLane(r), "light (change-v2 approved; no plan, no milestone)");
  });

  test("a merged builder run alone is light; one not merged shows nothing", (t) => {
    const f = barFixture(t, "notesexport");
    writeRun(f.workspace, { id: "r0001", role: "builder", work: "notesexport", task: "1", base: mainSha(f) });
    assert.equal(lane(f).lane, "none");
    mergeRun(f, "r0001");
    assert.deepEqual(lane(f), { lane: "light", survey: false, evidence: ["merged builder run r0001"] });
  });

  test("describeLane prints the global constraints' light line", (t) => {
    const f = lightWork(t);
    const r = lane(f);
    assert.deepEqual(r.evidence, ["change-v1 approved", "merged builder run r0001"]);
    assert.equal(describeLane(r), "light (change-v1 approved; no plan, no milestone)");
  });

  test("another work's runs show nothing for this one", (t) => {
    const f = barFixture(t, "notesexport");
    writeRun(f.workspace, { id: "r0001", role: "verifier", work: "other", milestone: "M1", base: mainSha(f) });
    assert.equal(lane(f).lane, "none");
  });
});

describe("the full lane, over a light STATUS.md", () => {
  test("a plan-v<n>: promoted line is full: a promoted plan", (t) => {
    const f = lightWork(t);
    f.status("change-v1: approved\nplan-v2: promoted 1a2b3c4\n");
    const r = lane(f);
    assert.equal(r.lane, "full");
    assert.deepEqual(r.evidence, ["a promoted plan"]);
    assert.equal(describeLane(r), "full (a promoted plan)");
  });

  test("<promote.plan-dir>/<slug>.md on the work branch is full", (t) => {
    const f = lightWork(t);
    f.commit("work/notesexport", { "docs/plans/notesexport.md": "# plan\n" }, "promote the plan");
    const r = lane(f);
    assert.equal(r.lane, "full");
    assert.deepEqual(r.evidence, ["a plan file on work/notesexport"]);
  });

  test("<promote.design-dir>/<slug>.md on the work branch is full, under the settings' folders", (t) => {
    const f = barFixture(t, "notesexport", { designDir: "./design//docs/", planDir: "plans" });
    f.status("change-v1: approved\n");
    f.commit("work/notesexport", { "design/docs/notesexport.md": "# design\n" }, "promote the design");
    assert.deepEqual(lane(f), { lane: "full", survey: false, evidence: ["a design file on work/notesexport"] });
  });

  test("another work's plan, or a plan only on the main branch's side, shows nothing", (t) => {
    const f = lightWork(t);
    f.commit("work/notesexport", { "docs/plans/other.md": "# plan\n", "docs/plans/notesexport.md.bak": "x\n" }, "other files");
    f.commit("main", { "docs/plans/notesexport.md": "# old plan\n" }, "an old plan on main, then gone");
    f.commit("main", { "docs/plans/notesexport.md": null }, "removed on main");
    assert.equal(lane(f).lane, "light");
  });

  test("a plan file added then removed in the range still shows it", (t) => {
    const f = lightWork(t);
    f.commit("work/notesexport", { "docs/plans/notesexport.md": "# plan\n" }, "promote the plan");
    f.commit("work/notesexport", { "docs/plans/notesexport.md": null }, "and take it away");
    assert.equal(lane(f).lane, "full");
    assert.equal(pathInRange(f.g, f.repo, "main", "notesexport", "docs/plans/notesexport.md"), true);
  });

  test("a plan added and removed inside a merged run's branch still shows it (every parent walked)", (t) => {
    const f = barFixture(t, "notesexport");
    f.status("change-v1: approved\n");
    const base = mainSha(f);
    writeRun(f.workspace, { id: "r0001", role: "builder", work: "notesexport", task: "1", base });
    f.commit("factory/r0001", { "docs/plans/notesexport.md": "# plan\n" }, "add the plan", base);
    mergeRun(f, "r0001", { "docs/plans/notesexport.md": null, "src/a.txt": "a\n" });
    const tip = f.git("rev-parse", "work/notesexport");
    assert.equal(f.git("cat-file", "-t", `${tip}^2`), "commit");
    assert.equal(lane(f).lane, "full");
  });

  test("a plan file at the tip that came from the main branch shows it", (t) => {
    const f = lightWork(t);
    f.commit("main", { "docs/plans/notesexport.md": "# plan\n" }, "a plan on main");
    f.git("checkout", "-q", "work/notesexport");
    f.git("merge", "-q", "--no-ff", "--no-edit", "main");
    assert.equal(lane(f).lane, "full");
  });

  for (const [what, run, said] of [
    ["a design-reviewer run", { role: "design-reviewer" }, "design-reviewer run r0002"],
    ["a run with a milestone", { role: "task-reviewer", milestone: "M1" }, "r0002 has milestone M1"],
    ["a verifier run", { role: "verifier" }, "verifier run r0002"],
    ["a design-checker run", { role: "design-checker" }, "design-checker run r0002"],
    ["an architecture-reviewer run", { role: "architecture-reviewer" }, "architecture-reviewer run r0002"],
    ["a scenario-writer run", { role: "scenario-writer" }, "scenario-writer run r0002"],
    ["a final-reviewer run", { role: "final-reviewer" }, "final-reviewer run r0002"],
  ] as const) {
    test(`${what}, in any state, is full and named`, (t) => {
      const f = lightWork(t);
      writeRun(f.workspace, { id: "r0002", work: "notesexport", base: mainSha(f), state: "failed", workerStatus: "BLOCKED", ...run });
      const r = lane(f);
      assert.equal(r.lane, "full");
      assert.deepEqual(r.evidence, [said]);
      assert.equal(describeLane(r), `full (${said})`);
    });
  }

  test("every piece of full evidence is named, STATUS.md's first", (t) => {
    const f = lightWork(t);
    f.status("plan-v1: promoted 1a2b3c4\n");
    f.commit("work/notesexport", { "docs/plans/notesexport.md": "p\n", "docs/design/notesexport.md": "d\n" }, "promote");
    writeRun(f.workspace, { id: "r0002", role: "verifier", work: "notesexport", milestone: "M1", base: mainSha(f) });
    assert.deepEqual(lane(f).evidence, [
      "a promoted plan",
      "a plan file on work/notesexport",
      "a design file on work/notesexport",
      "r0002 has milestone M1",
      "verifier run r0002",
    ]);
  });
});

describe("surveys", () => {
  test("SURVEY_SLUG takes onboarding and resurvey<yyyymmdd>[letter] only", () => {
    for (const s of ["onboarding", "resurvey20261203", "resurvey20261203b"]) assert.equal(SURVEY_SLUG.test(s), true, s);
    for (const s of ["resurvey2026", "resurvey20261203bc", "onboarding2", "xonboarding", "resurvey202612031"]) {
      assert.equal(SURVEY_SLUG.test(s), false, s);
    }
  });

  test("onboarding's current-system.md, its design file and a design-reviewer run leave it a survey", (t) => {
    const f = barFixture(t, "onboarding");
    f.commit("work/onboarding", { "docs/design/current-system.md": "# now\n", "docs/design/onboarding.md": "# d\n" }, "survey");
    writeRun(f.workspace, { id: "r0001", role: "design-reviewer", work: "onboarding", base: mainSha(f) });
    const r = lane(f);
    assert.deepEqual(r, { lane: "survey", survey: true, evidence: ["a survey's slug"] });
    assert.equal(describeLane(r), "survey (a survey's slug)");
  });

  test("resurvey20261203b is a survey; resurvey2026 with the same evidence is full", (t) => {
    const a = barFixture(t, "resurvey20261203b");
    writeRun(a.workspace, { id: "r0001", role: "design-reviewer", work: "resurvey20261203b", base: mainSha(a) });
    assert.equal(lane(a).lane, "survey");
    const b = barFixture(t, "resurvey2026");
    writeRun(b.workspace, { id: "r0001", role: "design-reviewer", work: "resurvey2026", base: mainSha(b) });
    assert.equal(lane(b).lane, "full");
  });

  test("a survey slug with a merged builder run is light, and survey; with a milestone run, full, and survey", (t) => {
    const f = barFixture(t, "onboarding");
    writeRun(f.workspace, { id: "r0001", role: "design-reviewer", work: "onboarding", base: mainSha(f) });
    writeRun(f.workspace, { id: "r0002", role: "builder", work: "onboarding", task: "1", base: mainSha(f) });
    mergeRun(f, "r0002");
    const light = lane(f);
    assert.deepEqual(light, { lane: "light", survey: true, evidence: ["merged builder run r0002"] });
    assert.equal(describeLane(light), "light (merged builder run r0002; no plan, no milestone; and its survey review)");
    writeRun(f.workspace, { id: "r0003", role: "architecture-reviewer", work: "onboarding", milestone: "M1", base: mainSha(f) });
    const full = lane(f);
    assert.equal(full.lane, "full");
    assert.equal(full.survey, true);
    assert.deepEqual(full.evidence, ["r0003 has milestone M1", "architecture-reviewer run r0003"]);
  });
});

describe("the none lane", () => {
  test("a work with nothing is none", (t) => {
    const f = barFixture(t, "notesexport");
    const r = lane(f);
    assert.deepEqual(r, { lane: "none", survey: false, evidence: [] });
    assert.equal(describeLane(r), "none (nothing shows a lane)");
  });

  test("a work with no work branch and no STATUS.md is none", (t) => {
    const f = barFixture(t, "notesexport");
    f.git("branch", "-D", "work/notesexport");
    assert.equal(lane(f).lane, "none");
  });
});

describe("laneOf is pure", () => {
  test("the most demanding lane shown wins", () => {
    const e: LaneEvidence = {
      statusLines: ["change-v1: approved", "plan-v1: promoted"],
      planInRange: false,
      designInRange: false,
      runs: [],
      merged: new Map(),
      slug: "notesexport",
    };
    assert.deepEqual(laneOf(e), { lane: "full", survey: false, evidence: ["a promoted plan"] });
    assert.equal(laneOf({ ...e, statusLines: ["plan-v1: promoted-ish", " change-v1: approved"] }).lane, "none");
    assert.equal(laneOf({ ...e, statusLines: [], designInRange: true, slug: "onboarding" }).lane, "survey");
    assert.equal(laneOf({ ...e, statusLines: [], planInRange: true, slug: "onboarding" }).lane, "full");
  });
});

describe("pathInRange and gatherEvidence's refusals", () => {
  test("a git failure is ancestry-unknown, never a path absent", (t) => {
    const f = barFixture(t, "notesexport");
    assert.throws(() => pathInRange(f.g, f.repo, "nosuchbranch", "notesexport", "docs/plans/notesexport.md"), isCode("ancestry-unknown"));
  });

  test("a tip given that isn't a commit's full sha is ancestry-unknown, before git reads it", (t) => {
    const f = barFixture(t, "notesexport");
    for (const tip of ["main", "abc1234", `${"a".repeat(40)}^`]) {
      assert.throws(() => pathInRange(f.g, f.repo, "main", "notesexport", "docs/plans/notesexport.md", tip), isCode("ancestry-unknown"), tip);
    }
  });

  test("a path with a pathspec's magic is read as a path", (t) => {
    const f = barFixture(t, "notesexport");
    f.commit("work/notesexport", { "docs/plans/notesexport.md": "p\n" }, "promote");
    assert.equal(pathInRange(f.g, f.repo, "main", "notesexport", "docs/plans/*.md"), false);
    assert.equal(pathInRange(f.g, f.repo, "main", "notesexport", ":(glob)docs/**"), false);
  });

  test("a STATUS.md that is a link is refused, never read as none", (t) => {
    const f = barFixture(t, "notesexport");
    const elsewhere = join(f.workspace, "elsewhere.md");
    writeFileSync(elsewhere, "plan-v1: promoted 1a2b3c4\n");
    symlinkSync(elsewhere, join(f.workspace, "proposals", "notesexport", "STATUS.md"));
    assert.throws(() => lane(f), isCode("record-unreadable"));
  });
});

describe("readRecords' records (R159, R160)", () => {
  test("a run folder that is a link is record-unreadable", (t) => {
    const f = barFixture(t, "notesexport");
    writeRun(f.workspace, { id: "r0001", role: "verifier", work: "notesexport", base: mainSha(f) });
    const runs = join(f.workspace, "runs");
    renameSync(join(runs, "r0001"), join(f.workspace, "real-r0001"));
    symlinkSync(join(f.workspace, "real-r0001"), join(runs, "r0001"));
    assert.throws(() => readRecords(runs), isCode("record-unreadable"));
    assert.throws(() => lane(f), isCode("record-unreadable"));
  });

  test("a runs folder that is a link, or not a folder, is record-unreadable", (t) => {
    const f = barFixture(t, "notesexport");
    writeRun(f.workspace, { id: "r0001", role: "verifier", work: "notesexport", base: mainSha(f) });
    const runs = join(f.workspace, "runs");
    renameSync(runs, join(f.workspace, "real-runs"));
    symlinkSync(join(f.workspace, "real-runs"), runs);
    assert.throws(() => readRecords(runs), isCode("record-unreadable"));
    assert.throws(() => lane(f), isCode("record-unreadable"));
    const g = barFixture(t, "notesexport");
    const gRuns = join(g.workspace, "runs");
    rmSync(gRuns, { recursive: true, force: true });
    writeFileSync(gRuns, "{}\n");
    assert.throws(() => readRecords(gRuns), isCode("record-unreadable"));
  });

  test("a run.json that is a link is record-unreadable", (t) => {
    const f = barFixture(t, "notesexport");
    writeRun(f.workspace, { id: "r0001", role: "verifier", work: "notesexport", base: mainSha(f) });
    const dir = join(f.workspace, "runs", "r0001");
    renameSync(join(dir, "run.json"), join(f.workspace, "run.json"));
    symlinkSync(join(f.workspace, "run.json"), join(dir, "run.json"));
    assert.throws(() => readRecords(join(f.workspace, "runs")), isCode("record-unreadable"));
  });

  test("a run folder that is a file, or a run.json that is a folder, is record-unreadable", (t) => {
    const f = barFixture(t, "notesexport");
    const runs = join(f.workspace, "runs");
    writeFileSync(join(runs, "r0001"), "{}\n");
    assert.throws(() => readRecords(runs), isCode("record-unreadable"));
    const g = barFixture(t, "notesexport");
    mkdirSync(join(g.workspace, "runs", "r0001", "run.json"), { recursive: true });
    assert.throws(() => readRecords(join(g.workspace, "runs")), isCode("record-unreadable"));
  });

  test("a record that doesn't parse stays bad-run-record, never skipped; a claimed folder is still skipped", (t) => {
    const f = barFixture(t, "notesexport");
    const runs = join(f.workspace, "runs");
    mkdirSync(join(runs, "r0002"));
    assert.deepEqual(readRecords(runs), []);
    mkdirSync(join(runs, "r0001"));
    writeFileSync(join(runs, "r0001", "run.json"), "{ not json");
    assert.throws(() => readRecords(runs), isCode("bad-run-record"));
    assert.throws(() => lane(f), isCode("bad-run-record"));
  });
});
