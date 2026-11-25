import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { formatCost, formatDuration, parseMetricsArgs } from "../src/metrics/cli.ts";
import { runBin } from "./helpers/cli.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import { tempDir } from "./helpers/tmp.ts";

/** A temp workspace: a factory.md and an empty runs/. */
function workspace(t: TestContext): string {
  const ws = tempDir(t);
  writeFileSync(join(ws, "factory.md"), "# Settings\n");
  mkdirSync(join(ws, "runs"));
  return ws;
}

interface Run {
  role: string;
  state: string;
  milestone?: string;
  durationMs?: number;
  costUsd?: number;
}

/** Writes `runs/<id>/run.json`: a synthetic record with the runner's required fields. */
function addRun(ws: string, id: string, r: Run): void {
  const dir = join(ws, "runs", id);
  mkdirSync(dir, { recursive: true });
  const record = {
    id,
    role: r.role,
    model: "opus",
    effort: "high",
    ...(r.milestone === undefined ? {} : { milestone: r.milestone }),
    base: "0".repeat(40),
    branch: `factory/${id}`,
    clone: "/nowhere",
    startedAt: "2026-11-22T10:00:00.000Z",
    ...(r.durationMs === undefined ? {} : { durationMs: r.durationMs }),
    pid: 4242,
    state: r.state,
    ...(r.costUsd === undefined ? {} : { costUsd: r.costUsd }),
    fetched: true,
    integrity: [],
  };
  writeFileSync(join(dir, "run.json"), `${JSON.stringify(record, null, 2)}\n`);
}

/** A temp HOME, and a PATH with the fake `claude` first (factory-metrics never runs it), then Node's folder. */
function env(t: TestContext, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const path = `${installFakeClaude(t, {})}:${dirname(process.execPath)}:/usr/bin:/bin`;
  return { PATH: path, HOME: tempDir(t), ...extra };
}

function metrics(t: TestContext, args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  return runBin("factory-metrics", args, { cwd: o.cwd ?? tempDir(t), env: o.env ?? env(t) });
}

test("counts only the milestone's runs", (t) => {
  const ws = workspace(t);
  addRun(ws, "r0001", { role: "task-reviewer", state: "done", milestone: "M1" });
  addRun(ws, "r0002", { role: "builder", state: "done", milestone: "M1" });
  addRun(ws, "r0003", { role: "builder", state: "stopped-limit", milestone: "M1" });
  addRun(ws, "r0004", { role: "zeta-helper", state: "failed", milestone: "M1" });
  addRun(ws, "r0005", { role: "architect", state: "stopped", milestone: "M1" });
  addRun(ws, "r0006", { role: "alpha-helper", state: "running", milestone: "M1" });
  addRun(ws, "r0007", { role: "builder", state: "stopped-limit", milestone: "M1" });
  // Other milestones' runs, and runs with no milestone, are not counted.
  addRun(ws, "r0008", { role: "verifier", state: "failed", milestone: "M2" });
  addRun(ws, "r0009", { role: "builder", state: "done" });
  addRun(ws, "r0010", { role: "builder", state: "done", milestone: "m1" });
  // Folders that are not run ids are not read, even when they hold a record.
  addRun(ws, "r12", { role: "builder", state: "done", milestone: "M1" });
  addRun(ws, "notes", { role: "builder", state: "done", milestone: "M1" });
  // Unreadable records: not JSON, not a run record, a role that is not a role name, and no run.json.
  mkdirSync(join(ws, "runs/r0011"));
  writeFileSync(join(ws, "runs/r0011/run.json"), "{ not json");
  mkdirSync(join(ws, "runs/r0012"));
  writeFileSync(join(ws, "runs/r0012/run.json"), '{"id":"r0012","milestone":"M1"}\n');
  addRun(ws, "r0013", { role: "Builder\nsecret", state: "done", milestone: "M1" });
  mkdirSync(join(ws, "runs/r0014"));

  const r = metrics(t, ["--milestone", "M1", "--workspace", ws]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    [
      "runs by role: architect 1, builder 3, task-reviewer 1, alpha-helper 1, zeta-helper 1",
      "limit stops: 2",
      "failed: 1",
      "stopped: 1",
      "total duration: 0h00m",
      "reported cost: $0.00",
      "unreadable records (all milestones): 4",
      "",
    ].join("\n"),
  );

  // With every record readable, there is no unreadable line.
  const clean = workspace(t);
  addRun(clean, "r0001", { role: "builder", state: "done", milestone: "M2" });
  const c = metrics(t, ["--milestone", "M2", "--workspace", clean]);
  assert.equal(c.status, 0);
  assert.doesNotMatch(c.stdout, /unreadable/);
  assert.match(c.stdout, /^runs by role: builder 1\n/);
});

test("durations and costs sum and format", (t) => {
  const ws = workspace(t);
  addRun(ws, "r0001", { role: "builder", state: "done", milestone: "M1", durationMs: 3_600_000, costUsd: 1.104 });
  addRun(ws, "r0002", { role: "builder", state: "failed", milestone: "M1", durationMs: 240_000, costUsd: 0.2 });
  addRun(ws, "r0003", { role: "verifier", state: "stopped-limit", milestone: "M1", durationMs: 59_000 });
  // A running run adds no duration (and a record that says otherwise is not believed), but its cost counts.
  addRun(ws, "r0004", { role: "builder", state: "running", milestone: "M1", durationMs: 9_000_000, costUsd: 0.003 });
  // Another milestone's time and cost are not counted.
  addRun(ws, "r0005", { role: "builder", state: "done", milestone: "M2", durationMs: 7_200_000, costUsd: 5 });

  const r = metrics(t, ["--milestone", "M1", "--workspace", ws]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^total duration: 1h05m$/m);
  assert.match(r.stdout, /^reported cost: \$1\.31$/m);

  assert.equal(formatDuration(0), "0h00m");
  assert.equal(formatDuration(29_999), "0h00m");
  assert.equal(formatDuration(30_000), "0h01m");
  assert.equal(formatDuration(3_599_999), "1h00m");
  assert.equal(formatDuration(26 * 3_600_000 + 9 * 60_000), "26h09m");
  assert.equal(formatCost(0), "$0.00");
  assert.equal(formatCost(0.1 + 0.2), "$0.30");
  assert.equal(formatCost(0.004 + 0.004), "$0.01");
  assert.equal(formatCost(12.345), "$12.35");
});

test("no runs → message, exit 0", (t) => {
  const ws = workspace(t);
  addRun(ws, "r0001", { role: "builder", state: "done", milestone: "M1" });
  const r = metrics(t, ["--milestone", "M9", "--workspace", ws]);
  assert.deepEqual(r, { status: 0, stdout: "no runs for M9\n", stderr: "" });

  // A workspace with no runs/ folder yet.
  const empty = tempDir(t);
  writeFileSync(join(empty, "factory.md"), "# Settings\n");
  assert.deepEqual(metrics(t, ["--milestone", "M1", "--workspace", empty]), {
    status: 0,
    stdout: "no runs for M1\n",
    stderr: "",
  });

  // An unreadable record is still reported.
  mkdirSync(join(ws, "runs/r0002"));
  const u = metrics(t, ["--milestone", "M9", "--workspace", ws]);
  assert.equal(u.stdout, "no runs for M9\nunreadable records (all milestones): 1\n");
});

test("usage errors exit 64, and so does a folder with no factory.md", (t) => {
  const usage = (argv: string[]): void => {
    assert.throws(
      () => parseMetricsArgs(argv),
      (e: unknown) => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64,
      argv.join(" "),
    );
  };
  usage([]);
  usage(["--milestone"]);
  usage(["--milestone", ""]);
  usage(["--milestone", "M1/../x"]);
  usage(["--milestone", "M 1"]);
  usage(["--milestone", "M1.1"]);
  usage(["--milestone", "M_3"]);
  usage(["--milestone", ".."]);
  usage(["--milestone", "."]);
  usage(["--milestone=-x"]);
  usage(["--milestone", "a".repeat(41)]);
  usage(["--milestone", "M1", "extra"]);
  usage(["--milestone", "M1", "--verbose"]);
  usage(["--milestone", "M1", "--workspace", ""]);
  // `reviews/design/` and `reviews/final/` hold reviews with no milestone.
  for (const reserved of ["design", "final", "Design", "FINAL"]) usage(["--milestone", reserved]);
  assert.equal(parseMetricsArgs(["--milestone", "design1"]).milestone, "design1");
  assert.deepEqual(parseMetricsArgs(["--milestone", "v12rc"]), { milestone: "v12rc", workspace: undefined });
  assert.deepEqual(parseMetricsArgs(["--milestone", "M1"]), { milestone: "M1", workspace: undefined });
  usage(["--milestone", "v1.2-rc"]);
  assert.deepEqual(parseMetricsArgs(["--milestone", "a".repeat(40), "--workspace", "w"]), {
    milestone: "a".repeat(40),
    workspace: "w",
  });

  const bad = metrics(t, ["--milestone=-x"]);
  assert.equal(bad.status, 64);
  assert.equal(bad.stdout, "");
  assert.match(bad.stderr, /^factory-metrics: not a milestone id: -x\nusage: factory-metrics --milestone <id>/);

  const nowhere = tempDir(t);
  const r = metrics(t, ["--milestone", "M1", "--workspace", nowhere]);
  assert.equal(r.status, 64);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^factory-metrics: no-factory-md: /);
});

test("the workspace is --workspace, else $CLAUDE_PROJECT_DIR, else the current folder", (t) => {
  const a = workspace(t);
  const b = workspace(t);
  addRun(a, "r0001", { role: "builder", state: "done", milestone: "M1" });
  addRun(b, "r0001", { role: "verifier", state: "done", milestone: "M1" });

  const fromEnv = metrics(t, ["--milestone", "M1"], { cwd: a, env: env(t, { CLAUDE_PROJECT_DIR: b }) });
  assert.match(fromEnv.stdout, /^runs by role: verifier 1\n/);
  const fromFlag = metrics(t, ["--milestone", "M1", "--workspace", a], {
    cwd: b,
    env: env(t, { CLAUDE_PROJECT_DIR: b }),
  });
  assert.match(fromFlag.stdout, /^runs by role: builder 1\n/);
  const fromCwd = metrics(t, ["--milestone", "M1"], { cwd: a, env: env(t, { CLAUDE_PROJECT_DIR: "" }) });
  assert.match(fromCwd.stdout, /^runs by role: builder 1\n/);
  // A relative --workspace is read against the current folder.
  const relative = metrics(t, ["--milestone", "M1", "--workspace", "."], { cwd: b });
  assert.match(relative.stdout, /^runs by role: verifier 1\n/);
});
