import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { factory, record, runDir, runIn } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";

const COMMIT = { path: "work.txt", content: "w\n" };
const IOS_LINES = ["roles.ios-builder.model: opus", "roles.ios-builder.effort: high"];
/** A custom role of kind builder, whose name isn't one of the plugin's builders. */
const IOS_BUILDER_ROLE =
  "---\nname: ios-builder\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou build one task.\n";

/** Finished run `id` made live again (this process its runner): its record without its `kind`, `more` over it. */
function relive(f: Factory, id: string, more: Partial<RunRecord>): void {
  const rec: RunRecord = { ...record(f, id), state: "running", pid: process.pid };
  delete rec.kind;
  writeStatus(runDir(f, id), { ...rec, ...more });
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

    assert.equal((await runIn(f, "ios-builder")).code, 0);
    relive(f, "r0001", { kind: "builder", commits: true });
    for (const role of ["builder", "ios-builder"]) {
      const r = await runIn(f, role);
      assert.equal(r.code, 75, `${role}: ${r.stderr}`);
      assert.match(r.stderr, /parallel-cap: 1 live run\(s\) under parallel\.builders/);
    }
    assert.deepEqual(readdirSync(join(f.workspace, "runs")).filter((n) => n !== "reserve.json"), ["r0001"]);
  });

  test("a live record that says it commits counts under parallel.builders, whatever its kind or role file", async (t) => {
    const f = factory(t, { commit: COMMIT }, { lines: ["parallel.builders: 1", "parallel.checks: 1"] });
    assert.equal((await runIn(f, "task-reviewer")).code, 0);
    relive(f, "r0001", { kind: "reviewer", commits: true });
    const builder = await runIn(f, "builder");
    assert.equal(builder.code, 75, builder.stderr);
    assert.match(builder.stderr, /parallel-cap: 1 live run\(s\) under parallel\.builders/);
    const verifier = await runIn(f, "verifier");
    assert.equal(verifier.code, 0, verifier.stderr);

    relive(f, "r0001", { commits: true });
    const r = await runIn(f, "builder");
    assert.equal(r.code, 75, r.stderr);
    assert.match(r.stderr, /under parallel\.builders/);
  });
});
