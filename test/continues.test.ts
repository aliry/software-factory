import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../src/lib/errors.ts";
import { USAGE, parseRunArgs } from "../src/run/args.ts";
import { factoryRun } from "../src/run/main.ts";
import { continueFrom } from "../src/run/setup.ts";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { writeOwnCommits } from "../src/work/records.ts";
import { factory, record, sink } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";

/*
 * `--continues <old-id>` (spec 5.6.5, 6.4; S60; call 40): the continue takes its base, work,
 * milestone and task from the stopped run's record, is the same role's run, and is refused when the
 * old run may still live or another run already continues it.
 */

const COMMIT = { path: "work.txt", content: "w\n" };

/** A commit on `parent` with `parent`'s tree, made without touching the main checkout. */
function commitOn(f: Factory, parent: string, message: string): string {
  return f.git("commit-tree", `${parent}^{tree}`, "-p", parent, "-m", message);
}

/** A run record as the runner writes one: run `id`, a T5 builder run of unitconv's M2, ended. */
function rec(id: string, base: string, extra: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    role: "builder",
    kind: "builder",
    commits: true,
    model: "sonnet",
    effort: "high",
    milestone: "M2",
    work: "unitconv",
    task: "5",
    base,
    branch: `factory/${id}`,
    clone: `/nonexistent/${id}`,
    startedAt: "2026-12-01T10:00:00.000Z",
    pid: 99999,
    state: "stopped",
    reason: "budget",
    fetched: true,
    integrity: [],
    ...extra,
  };
}

function writeRun(f: Factory, r: RunRecord, own?: string[]): void {
  const dir = join(f.workspace, "runs", r.id);
  mkdirSync(dir, { recursive: true });
  writeStatus(dir, r);
  if (own !== undefined) writeOwnCommits(dir, own);
}

/**
 * A factory whose runs/ holds r0214, a stopped T5 builder run of unitconv's M2: its branch
 * `factory/r0214` was brought back with two commits of its own beyond main.
 */
function withR0214(t: TestContext, extra: Partial<RunRecord> = {}): { f: Factory; main: string; head: string } {
  const f = factory(t, { commit: COMMIT });
  const main = f.git("rev-parse", "main");
  const c1 = commitOn(f, main, "one");
  const head = commitOn(f, c1, "two");
  f.git("update-ref", "refs/heads/factory/r0214", head);
  writeRun(f, rec("r0214", main, { head, ...extra }), [c1, head]);
  return { f, main, head };
}

/** `factory-run <role> --brief <brief> …extra` from the workspace, with no `--base`. */
async function run(f: Factory, role: string, extra: string[]): Promise<Ran> {
  const out = sink();
  const err = sink();
  const code = await factoryRun([role, "--brief", f.brief, ...extra], {
    env: f.env,
    cwd: f.workspace,
    stdout: out.stream,
    stderr: err.stream,
  });
  return { code, stdout: out.text(), stderr: err.text() };
}

const runsOf = (f: Factory): string[] => readdirSync(join(f.workspace, "runs")).filter((n) => /^r\d+$/.test(n)).sort();

describe("--continues: the arguments", () => {
  test("--continues takes a run id, and no --base is needed", () => {
    const a = parseRunArgs(["builder", "--brief", "b.md", "--continues", "r0214"], "/w");
    assert.equal(a.continues, "r0214");
  });

  test("the run line gives --base or --continues, never both", () => {
    const line = USAGE.split("\n").slice(0, 2).join("\n");
    assert.match(line, /^usage: factory-run <role> --brief <file> \(--base <commit-ish> \| --continues <run-id>\) \[--run rNNNN\]/);
    assert.equal(line.match(/--continues/g)?.length, 1);
  });

  test("--base or --spike with --continues is a usage error (64); a bad id too", () => {
    const cases = [
      ["--continues", "r0214", "--base", "main"],
      ["--continues", "r0214", "--spike"],
      ["--continues", "214"],
    ];
    for (const extra of cases) {
      assert.throws(
        () => parseRunArgs(["builder", "--brief", "b.md", ...extra], "/w"),
        (e: unknown) => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64,
        extra.join(" "),
      );
    }
  });

  test("--task alone may be given with --continues: the record has the work and the milestone", () => {
    const a = parseRunArgs(["builder", "--brief", "b.md", "--continues", "r0214", "--task", "5"], "/w");
    assert.equal(a.task, "5");
  });
});

describe("continueFrom", () => {
  const SHA = "a".repeat(40);
  const HEAD = "b".repeat(40);
  const args = parseRunArgs(["builder", "--brief", "b.md", "--continues", "r0214"], "/w");

  test("a committing run brought back gives its head; one never fetched, or a role that doesn't commit, its base", () => {
    assert.deepEqual(continueFrom(rec("r0214", SHA, { head: HEAD }), args, []), {
      base: HEAD,
      work: "unitconv",
      milestone: "M2",
      task: "5",
    });
    assert.equal(continueFrom(rec("r0214", SHA, { fetched: false }), args, []).base, SHA);
    const reviewer = parseRunArgs(["task-reviewer", "--brief", "b.md", "--continues", "r0214"], "/w");
    const old = rec("r0214", SHA, { role: "task-reviewer", kind: "reviewer", commits: false, head: HEAD });
    assert.equal(continueFrom(old, reviewer, []).base, SHA);
  });

  test("a record from before 0.4.0 (no commits, no kind) brought back with a head gives its head", () => {
    const { commits: _c, kind: _k, ...older } = rec("r0214", SHA, { head: HEAD });
    assert.equal(continueFrom(older, args, []).base, HEAD);
  });

  test("a field left out of the old record stays out", () => {
    const { work: _w, milestone: _m, task: _t, ...bare } = rec("r0214", SHA);
    assert.deepEqual(continueFrom(bare, args, []), { base: SHA });
  });
});

describe("--continues", { skip: process.platform !== "darwin" }, () => {
  test("a milestone builder's continue takes r0214's head, work, milestone and task, and records continues", async (t) => {
    const { f, head } = withR0214(t);
    const r = await run(f, "builder", ["--continues", "r0214"]);
    assert.equal(r.code, 0, r.stderr);
    const next = record(f, "r0215");
    assert.equal(next.base, head);
    assert.deepEqual([next.work, next.milestone, next.task, next.continues], ["unitconv", "M2", "5", "r0214"]);
    assert.equal(record(f, "r0214").continues, undefined);
  });

  test("the same values given are accepted", async (t) => {
    const { f, head } = withR0214(t);
    const extra = ["--continues", "r0214", "--work", "unitconv", "--milestone", "M2", "--task", "5"];
    const r = await run(f, "builder", extra);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0215").base, head);
  });

  test("a branch never fetched takes the old base", async (t) => {
    const { f, main } = withR0214(t, { fetched: false, head: undefined });
    const r = await run(f, "builder", ["--continues", "r0214"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0215").base, main);
    assert.equal(record(f, "r0215").continues, "r0214");
  });

  test("a role that doesn't commit takes the old base, even with a fetched head", async (t) => {
    const f = factory(t);
    const main = f.git("rev-parse", "main");
    const other = commitOn(f, main, "elsewhere");
    f.git("update-ref", "refs/heads/elsewhere", other);
    const head = commitOn(f, other, "its head");
    f.git("update-ref", "refs/heads/factory/r0214", head);
    writeRun(f, rec("r0214", other, { role: "verifier", kind: "reviewer", commits: false, fetched: true, head }), [head]);
    const r = await run(f, "verifier", ["--continues", "r0214"]);
    assert.equal(r.code, 0, r.stderr);
    const next = record(f, "r0215");
    assert.deepEqual([next.base, next.role, next.continues], [other, "verifier", "r0214"]);
  });

  test("a differing --work, --milestone or --task, or another role, is continue-mismatch naming it", async (t) => {
    const { f } = withR0214(t);
    const cases: [string, string[], string][] = [
      ["builder", ["--work", "other", "--milestone", "M2", "--task", "5"], "work"],
      ["builder", ["--work", "unitconv", "--milestone", "M3", "--task", "5"], "milestone"],
      ["builder", ["--task", "6"], "task"],
      ["verifier", [], "role"],
    ];
    for (const [role, extra, field] of cases) {
      const r = await run(f, role, ["--continues", "r0214", ...extra]);
      assert.equal(r.code, 65, `${field}: ${r.stderr}`);
      assert.match(r.stderr, new RegExp(`^factory-run: continue-mismatch: .*\\b${field}\\b`, "m"), field);
    }
    assert.deepEqual(runsOf(f), ["r0214"]);
  });

  test("a --task given to a continue of a run with no task is continue-mismatch", async (t) => {
    const f = factory(t);
    const main = f.git("rev-parse", "main");
    const { task: _t, ...bare } = rec("r0214", main, { fetched: false });
    writeRun(f, bare);
    const r = await run(f, "builder", ["--continues", "r0214", "--task", "5"]);
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /^factory-run: continue-mismatch: .*\btask\b/m);
    assert.doesNotMatch(r.stderr, /continue-mismatch: .*\b(work|milestone)\b/);
    assert.deepEqual(runsOf(f), ["r0214"]);
  });

  test("--base or --spike with it is 64, and nothing is made", async (t) => {
    const { f } = withR0214(t);
    for (const extra of [["--base", "main"], ["--spike"]]) {
      const r = await run(f, "builder", ["--continues", "r0214", ...extra]);
      assert.equal(r.code, 64, r.stderr);
    }
    assert.deepEqual(runsOf(f), ["r0214"]);
  });

  test("unknown-run and bad-run-record", async (t) => {
    const { f } = withR0214(t);
    const unknown = await run(f, "builder", ["--continues", "r0300"]);
    assert.equal(unknown.code, 65, unknown.stderr);
    assert.match(unknown.stderr, /^factory-run: unknown-run: /m);
    const dir = join(f.workspace, "runs/r0214");
    writeFileSync(join(dir, "run.json"), JSON.stringify({ ...rec("r0214", "main") }));
    const bad = await run(f, "builder", ["--continues", "r0214"]);
    assert.equal(bad.code, 65, bad.stderr);
    assert.match(bad.stderr, /^factory-run: bad-run-record: /m);
    writeFileSync(join(dir, "run.json"), "{");
    const broken = await run(f, "builder", ["--continues", "r0214"]);
    assert.equal(broken.code, 65, broken.stderr);
    assert.match(broken.stderr, /^factory-run: bad-run-record: /m);
    rmSync(join(dir, "run.json"));
    symlinkSync(join(f.workspace, "elsewhere.json"), join(dir, "run.json"));
    const linked = await run(f, "builder", ["--continues", "r0214"]);
    assert.equal(linked.code, 65, linked.stderr);
    assert.match(linked.stderr, /^factory-run: bad-run-record: /m);
    assert.deepEqual(runsOf(f), ["r0214"]);
  });

  test("run-live: a running record whose runner lives", async (t) => {
    const { f } = withR0214(t, { state: "running", pid: process.pid, startedAt: new Date().toISOString() });
    const r = await run(f, "builder", ["--continues", "r0214"]);
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /^factory-run: run-live: /m);
    assert.deepEqual(runsOf(f), ["r0214"]);
  });

  test("already-continued: another run continues it", async (t) => {
    const { f, head } = withR0214(t);
    writeRun(f, rec("r0215", head, { state: "done", fetched: false, continues: "r0214" }));
    const r = await run(f, "builder", ["--continues", "r0214"]);
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /^factory-run: already-continued: .*r0215/m);
    assert.deepEqual(runsOf(f), ["r0214", "r0215"]);
  });

  test("two continues of one run started together: one runs, the other is refused under the runs' lock", async (t) => {
    const { f } = withR0214(t);
    const both = await Promise.all([run(f, "builder", ["--continues", "r0214"]), run(f, "builder", ["--continues", "r0214"])]);
    const codes = both.map((r) => r.code).sort();
    assert.deepEqual(codes, [0, 65], both.map((r) => r.stderr).join("\n"));
    const refused = both.find((r) => r.code === 65);
    assert.match(refused?.stderr ?? "", /^factory-run: already-continued: /m);
    const continuing = runsOf(f).filter((id) => record(f, id).continues === "r0214");
    assert.equal(continuing.length, 1);
  });

  test("the dry run prints what it took from the old run, and makes nothing", async (t) => {
    const { f, head } = withR0214(t);
    const r = await run(f, "builder", ["--continues", "r0214", "--dry-run"]);
    assert.equal(r.code, 0, r.stderr);
    const lines = r.stdout.split("\n");
    for (const line of [
      "continues: r0214",
      `base: ${head}  (r0214's head)`,
      "work: unitconv  (from r0214)",
      "milestone: M2  (from r0214)",
      "task: 5  (from r0214)",
    ]) {
      assert.ok(lines.includes(line), `no line ${line}:\n${r.stdout}`);
    }
    assert.deepEqual(runsOf(f), ["r0214"]);
  });

  test("the dry run of a continue that takes the old base says so", async (t) => {
    const { f, main } = withR0214(t, { fetched: false, head: undefined });
    const r = await run(f, "builder", ["--continues", "r0214", "--dry-run"]);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.split("\n").includes(`base: ${main}  (r0214's base)`), r.stdout);
  });
});
