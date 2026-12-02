import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { USAGE } from "../src/run/args.ts";
import { assertNothingCreated, factory, record, runIn } from "./helpers/factory.ts";

const COMMIT = { path: "work.txt", content: "w\n" };
const PLACE = ["--work", "unitconv", "--milestone", "M2"];

describe("--task", { skip: process.platform !== "darwin" }, () => {
  test("a task, a fix task and a suite run are recorded as task, beside milestone and work", async (t) => {
    const f = factory(t, { commit: COMMIT });
    for (const [i, task] of ["5", "F1", "suite"].entries()) {
      const r = await runIn(f, "builder", [...PLACE, "--task", task]);
      assert.equal(r.code, 0, r.stderr);
      const rec = record(f, `r000${i + 1}`);
      assert.deepEqual([rec.task, rec.milestone, rec.work], [task, "M2", "unitconv"]);
    }
  });

  test("a task of another form is a usage error, and nothing is made", async (t) => {
    const f = factory(t, { commit: COMMIT });
    for (const task of ["0", "T5", "f1", "5x", ""]) {
      const r = await runIn(f, "builder", [...PLACE, "--task", task]);
      assert.equal(r.code, 64, `${task}: ${r.stderr}`);
      assert.match(r.stderr, /^factory-run: --task must be <n>, F<n> or suite: /m);
    }
    assertNothingCreated(f);
  });

  test("--task without --work or without --milestone is a usage error, and nothing is made", async (t) => {
    const f = factory(t, { commit: COMMIT });
    for (const extra of [["--milestone", "M2"], ["--work", "unitconv"]]) {
      const r = await runIn(f, "builder", [...extra, "--task", "5"]);
      assert.equal(r.code, 64, r.stderr);
      assert.match(r.stderr, /--task needs --work and --milestone/);
    }
    assertNothingCreated(f);
  });

  test("a committing run with --milestone and no --task is a usage error, with the usage line, and nothing is made", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const r = await runIn(f, "builder", PLACE);
    assert.equal(r.code, 64, r.stderr);
    assert.match(r.stderr, /^factory-run: builder commits: a run with --milestone must name its --task$/m);
    assert.ok(r.stderr.endsWith(`${USAGE}\n`), r.stderr);
    assertNothingCreated(f);
  });

  test("a task reviewer with --milestone needs no --task, and records one given; a run with neither records none", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const plain = await runIn(f, "task-reviewer", PLACE);
    assert.equal(plain.code, 0, plain.stderr);
    assert.equal("task" in record(f, "r0001"), false);
    const named = await runIn(f, "task-reviewer", [...PLACE, "--task", "5"]);
    assert.equal(named.code, 0, named.stderr);
    assert.equal(record(f, "r0002").task, "5");
    const neither = await runIn(f, "builder");
    assert.equal(neither.code, 0, neither.stderr);
    assert.equal("task" in record(f, "r0003"), false);
  });
});
