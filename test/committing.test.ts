import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { factory, record, runDir, runIn } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";

const COMMIT = { path: "work.txt", content: "w\n" };

/** A custom role of kind builder, whose name isn't one of the plugin's builders. */
const IOS_BUILDER_ROLE =
  "---\nname: ios-builder\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou build one iOS task.\n";
const IOS_LINES = ["roles.ios-builder.model: opus", "roles.ios-builder.effort: high"];

/** Writes a live run record `id` of `role` (this process its runner), with `more` over it. */
function live(f: Factory, id: string, role: string, more: Partial<RunRecord> = {}): void {
  const dir = runDir(f, id);
  mkdirSync(dir, { recursive: true });
  writeStatus(dir, {
    id,
    role,
    model: "opus",
    effort: "high",
    base: "0".repeat(40),
    branch: `factory/${id}`,
    clone: "/nowhere",
    startedAt: new Date().toISOString(),
    pid: process.pid,
    state: "running",
    fetched: false,
    integrity: [],
    ...more,
  });
}

describe("committing runs", { skip: process.platform !== "darwin" }, () => {
  test("every new record says whether the run commits: a builder's true, a task reviewer's false", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const builder = await runIn(f, "builder");
    assert.equal(builder.code, 0, builder.stderr);
    assert.deepEqual([record(f, "r0001").kind, record(f, "r0001").commits], ["builder", true]);
    const reviewer = await runIn(f, "task-reviewer");
    assert.equal(reviewer.code, 0, reviewer.stderr);
    assert.deepEqual([record(f, "r0002").kind, record(f, "r0002").commits], ["reviewer", false]);
  });

  test("a role with commits: true and another kind is refused bad-role, and nothing is made", async (t) => {
    const f = factory(t, { commit: COMMIT }, { lines: ["roles.sneak.model: opus", "roles.sneak.effort: high"] });
    const sneak = "---\nname: sneak\nkind: reviewer\nclearance: open\ncommits: true\n---\n\nYou review.\n";
    writeFileSync(join(f.workspace, "roles/sneak.md"), sneak);
    const r = await runIn(f, "sneak");
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /bad-role: role file .*sneak\.md: commits: true needs kind: builder/);
    assert.equal(existsSync(join(f.workspace, "runs")), false);
  });

  test("pin: a custom role of kind builder counts under parallel.builders and gets the Fable rule", async (t) => {
    const f = factory(t, { commit: COMMIT }, { lines: ["parallel.builders: 1", ...IOS_LINES] });
    writeFileSync(join(f.workspace, "roles/ios-builder.md"), IOS_BUILDER_ROLE);
    const fable = await runIn(f, "ios-builder", ["--model", "fable"]);
    assert.equal(fable.code, 65, fable.stderr);
    assert.match(fable.stderr, /^factory-run: fable-implements: /m);

    live(f, "r0001", "ios-builder", { kind: "builder", commits: true });
    for (const role of ["builder", "ios-builder"]) {
      const r = await runIn(f, role);
      assert.equal(r.code, 75, `${role}: ${r.stderr}`);
      assert.match(r.stderr, /parallel-cap: 1 live run\(s\) under parallel\.builders/);
    }
    assert.deepEqual(readdirSync(join(f.workspace, "runs")), ["r0001"]);
  });

  test("pin: a live record without a kind counts by its role file today, under both caps when that can't be told", async (t) => {
    const f = factory(t, { commit: COMMIT }, { lines: ["parallel.builders: 1", "parallel.checks: 1", ...IOS_LINES] });
    writeFileSync(join(f.workspace, "roles/ios-builder.md"), IOS_BUILDER_ROLE);
    live(f, "r0001", "ios-builder");
    const builder = await runIn(f, "builder");
    assert.equal(builder.code, 75, builder.stderr);
    assert.match(builder.stderr, /under parallel\.builders/);
    const verifier = await runIn(f, "verifier");
    assert.equal(verifier.code, 0, verifier.stderr);

    live(f, "r0001", "gone-role");
    for (const [role, cap] of [["verifier", "checks"], ["builder", "builders"]] as const) {
      const r = await runIn(f, role);
      assert.equal(r.code, 75, `${role}: ${r.stderr}`);
      assert.match(r.stderr, new RegExp(`under parallel\\.${cap}`));
    }
  });
});
