import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { USAGE, formatCost, formatDuration, formatUsage, parseMetricsArgs } from "../src/metrics/cli.ts";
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
  work?: string;
  durationMs?: number;
  costUsd?: number;
  engine?: unknown;
  usage?: unknown;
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
    ...(r.work === undefined ? {} : { work: r.work }),
    base: "0".repeat(40),
    branch: `factory/${id}`,
    clone: "/nowhere",
    startedAt: "2026-11-22T10:00:00.000Z",
    ...(r.durationMs === undefined ? {} : { durationMs: r.durationMs }),
    pid: 4242,
    state: r.state,
    ...(r.costUsd === undefined ? {} : { costUsd: r.costUsd }),
    ...(r.engine === undefined ? {} : { engine: r.engine }),
    ...(r.usage === undefined ? {} : { usage: r.usage }),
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
  // A milestone not of the id's form is unreadable; an older record's reserved name is of it, so it counts.
  addRun(ws, "r0015", { role: "builder", state: "done", milestone: "M 1" });
  addRun(ws, "r0016", { role: "builder", state: "done", milestone: "decisions" });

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
      "worker time: 0h00m",
      "reported cost: $0.00",
      "unreadable records (all milestones): 5",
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
  assert.match(r.stdout, /^worker time: 1h05m$/m);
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
  // `reviews/design/` and `reviews/final/` hold reviews with no milestone, and `reviews/decisions/` the board's.
  for (const reserved of ["design", "final", "decisions", "Design", "FINAL", "Decisions"]) {
    usage(["--milestone", reserved]);
  }
  assert.deepEqual(parseMetricsArgs(["--milestone", "design1"]), { milestone: "design1", workspace: undefined });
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
  assert.equal(bad.stderr, `factory-metrics: not a milestone id: -x\n${USAGE}\n`);
  assert.equal(USAGE, "usage: factory-metrics --work <slug> | --milestone <id> | --all | --supervision [--work <slug>] [--workspace <dir>]");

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

test("--work counts a piece of work's runs by role, with a line per milestone and one for the rest", (t) => {
  const ws = workspace(t);
  const min = 60_000;
  // alpha: its design and plan (no milestone), then M1, M2 and M10, given out of order.
  addRun(ws, "r0001", { role: "architect", state: "done", work: "alpha", durationMs: 20 * min, costUsd: 0.5 });
  addRun(ws, "r0002", { role: "design-reviewer", state: "done", work: "alpha", durationMs: 10 * min, costUsd: 0.25 });
  addRun(ws, "r0003", { role: "builder", state: "done", work: "alpha", milestone: "M10", durationMs: 30 * min });
  addRun(ws, "r0004", {
    role: "builder",
    state: "done",
    work: "alpha",
    milestone: "M1",
    durationMs: 60 * min,
    costUsd: 1,
  });
  addRun(ws, "r0005", { role: "builder", state: "stopped-limit", work: "alpha", milestone: "M1", durationMs: 5 * min });
  addRun(ws, "r0006", { role: "task-reviewer", state: "failed", work: "alpha", milestone: "M2", durationMs: 4 * min });
  // A running run counts, adds no time, and its cost counts.
  addRun(ws, "r0007", { role: "verifier", state: "running", work: "alpha", milestone: "M2", costUsd: 0.1 });
  addRun(ws, "r0008", { role: "builder", state: "stopped", work: "alpha", durationMs: 1 * min });
  // beta's runs, and a run that names no piece of work, are not alpha's.
  addRun(ws, "r0009", { role: "architect", state: "done", work: "beta", durationMs: 99 * min, costUsd: 9 });
  addRun(ws, "r0010", { role: "builder", state: "done", work: "beta", milestone: "M1", durationMs: 99 * min });
  addRun(ws, "r0011", { role: "builder", state: "done", milestone: "M1", durationMs: 99 * min });

  const r = metrics(t, ["--work", "alpha", "--workspace", ws]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    [
      "runs by role: architect 1, design-reviewer 1, builder 4, task-reviewer 1, verifier 1",
      "limit stops: 1",
      "failed: 1",
      "stopped: 1",
      "worker time: 2h10m",
      "reported cost: $1.85",
      "milestone M1: 2 runs, 1h05m",
      "milestone M2: 2 runs, 0h04m",
      "milestone M10: 1 runs, 0h30m",
      "no milestone: 3 runs, 0h31m",
      "lessons applied: —",
      "supervision: 0 stalled, 0 budget-stopped, 0 steered, 0 continued",
      "",
    ].join("\n"),
  );

  const b = metrics(t, ["--work", "beta", "--workspace", ws]);
  assert.equal(
    b.stdout,
    [
      "runs by role: architect 1, builder 1",
      "limit stops: 0",
      "failed: 0",
      "stopped: 0",
      "worker time: 3h18m",
      "reported cost: $9.00",
      "milestone M1: 1 runs, 1h39m",
      "no milestone: 1 runs, 1h39m",
      "lessons applied: —",
      "supervision: 0 stalled, 0 budget-stopped, 0 steered, 0 continued",
      "",
    ].join("\n"),
  );

  // --milestone still counts every piece of work's runs of that milestone.
  assert.match(metrics(t, ["--milestone", "M1", "--workspace", ws]).stdout, /^runs by role: builder 4\n/);

  // A piece of work with no runs, and an unreadable record, said as for a milestone.
  mkdirSync(join(ws, "runs/r0012"));
  assert.deepEqual(metrics(t, ["--work", "gamma", "--workspace", ws]), {
    status: 0,
    stdout: "no runs for gamma\nunreadable records (all milestones): 1\n",
    stderr: "",
  });
});

test("--all gives a line per piece of work, and counts older records as unrecorded", (t) => {
  const ws = workspace(t);
  const min = 60_000;
  addRun(ws, "r0001", { role: "architect", state: "done", work: "work2", durationMs: 15 * min, costUsd: 0.4 });
  addRun(ws, "r0002", { role: "builder", state: "done", work: "work2", milestone: "M1", durationMs: 45 * min });
  addRun(ws, "r0003", { role: "builder", state: "running", work: "work10", milestone: "M1", costUsd: 0.006 });
  addRun(ws, "r0004", { role: "architect", state: "failed", work: "alpha", durationMs: 125 * min, costUsd: 2 });
  // Records from before 0.2.0: no work, no plugin, no timeoutMinutes.
  addRun(ws, "r0005", { role: "builder", state: "done", milestone: "M1", durationMs: 30 * min, costUsd: 1.25 });
  addRun(ws, "r0006", { role: "verifier", state: "stopped-limit", durationMs: 1 * min });
  // A work that isn't a slug is an unreadable record, and never printed.
  addRun(ws, "r0007", { role: "builder", state: "done", work: "Bad\nsecret", durationMs: 5 * min });
  // Nor is `unrecorded`, the label of the runs with no work: such a record never joins that line.
  addRun(ws, "r0008", { role: "builder", state: "done", work: "unrecorded", durationMs: 7 * min });

  const r = metrics(t, ["--all", "--workspace", ws]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    [
      "alpha: 1 runs, 2h05m, $2.00",
      "work2: 2 runs, 1h00m, $0.40",
      "work10: 1 runs, 0h00m, $0.01",
      "unrecorded: 2 runs, 0h31m, $1.25",
      "unreadable records (all milestones): 2",
      "",
    ].join("\n"),
  );

  // Only older records: the unrecorded line alone.
  const old = workspace(t);
  addRun(old, "r0001", { role: "builder", state: "done", milestone: "M1", durationMs: 2 * min });
  assert.equal(metrics(t, ["--all", "--workspace", old]).stdout, "unrecorded: 1 runs, 0h02m, $0.00\n");

  // No runs at all.
  assert.deepEqual(metrics(t, ["--all", "--workspace", workspace(t)]), { status: 0, stdout: "no runs\n", stderr: "" });
});

test("exactly one of --work, --milestone and --all", (t) => {
  const usage = (argv: string[]): void => {
    assert.throws(
      () => parseMetricsArgs(argv),
      (e: unknown) => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64,
      argv.join(" "),
    );
  };
  usage([]);
  usage(["--workspace", "w"]);
  usage(["--work", "alpha", "--milestone", "M1"]);
  usage(["--work", "alpha", "--all"]);
  usage(["--milestone", "M1", "--all"]);
  usage(["--work", "alpha", "--milestone", "M1", "--all"]);
  usage(["--all=yes"]);
  usage(["--all", "extra"]);
  // R72: a slug is lowercase letters and digits, 1 to 40 of them.
  for (const bad of ["Bad-1", "", "Alpha", "a-b", "a_b", "a.b", "..", "-x", "a".repeat(41)]) usage(["--work", bad]);
  usage(["--work"]);
  usage(["--milestone", "decisions"]);
  // `unrecorded` is --all's label for runs that name no piece of work, never a slug.
  usage(["--work", "unrecorded"]);
  assert.deepEqual(parseMetricsArgs(["--work", "unrecorded2"]), { work: "unrecorded2", workspace: undefined });

  assert.deepEqual(parseMetricsArgs(["--work", "alpha2"]), { work: "alpha2", workspace: undefined });
  assert.deepEqual(parseMetricsArgs(["--work", "a".repeat(40), "--workspace", "w"]), {
    work: "a".repeat(40),
    workspace: "w",
  });
  assert.deepEqual(parseMetricsArgs(["--all"]), { all: true, workspace: undefined });
  assert.deepEqual(parseMetricsArgs(["--workspace", "w", "--all"]), { all: true, workspace: "w" });

  for (const argv of [[], ["--work", "alpha", "--all"], ["--work", "Bad-1"], ["--milestone", "decisions"]]) {
    const r = metrics(t, argv);
    assert.equal(r.status, 64, argv.join(" "));
    assert.equal(r.stdout, "");
    assert.ok(r.stderr.endsWith(`\n${USAGE}\n`), r.stderr);
  }
  assert.match(metrics(t, ["--work", "Bad-1"]).stderr, /^factory-metrics: not a piece of work's slug: Bad-1\n/);
});

test("engines and usage show only with a run of another engine", (t) => {
  const ws = workspace(t);
  const min = 60_000;
  addRun(ws, "r0001", { role: "architect", state: "done", work: "alpha", durationMs: 10 * min, costUsd: 0.5 });
  addRun(ws, "r0002", { role: "builder", state: "done", work: "alpha", engine: "claude", costUsd: 0.25 });
  addRun(ws, "r0003", { role: "verifier", state: "done", work: "alpha", engine: "claude" });
  addRun(ws, "r0004", {
    role: "builder",
    state: "done",
    work: "alpha",
    milestone: "M1",
    engine: "copilot",
    usage: { "premium-requests": 1 },
    durationMs: 20 * min,
  });
  addRun(ws, "r0005", {
    role: "task-reviewer",
    state: "stopped-limit",
    work: "alpha",
    milestone: "M1",
    engine: "copilot",
    usage: { "premium-requests": 0.5 },
  });
  // Claude only: neither line.
  addRun(ws, "r0006", { role: "builder", state: "done", work: "beta", milestone: "M9", costUsd: 1 });
  addRun(ws, "r0007", { role: "builder", state: "done", work: "beta", milestone: "M9", engine: "claude" });

  const r = metrics(t, ["--work", "alpha", "--workspace", ws]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    [
      "runs by role: architect 1, builder 2, task-reviewer 1, verifier 1",
      "runs by engine: claude 3, copilot 2",
      "limit stops: 1",
      "failed: 0",
      "stopped: 0",
      "worker time: 0h30m",
      "reported cost: $0.75",
      "usage: 1.5 premium requests",
      "milestone M1: 2 runs, 0h20m",
      "no milestone: 3 runs, 0h10m",
      "lessons applied: —",
      "supervision: 0 stalled, 0 budget-stopped, 0 steered, 0 continued",
      "",
    ].join("\n"),
  );

  const b = metrics(t, ["--work", "beta", "--workspace", ws]);
  assert.equal(b.status, 0);
  assert.doesNotMatch(b.stdout, /engine|usage/);
  assert.match(b.stdout, /^runs by role: builder 2\nlimit stops: 0\n/);
  // A milestone with only Claude's runs has neither line either.
  const m9 = metrics(t, ["--milestone", "M9", "--workspace", ws]);
  assert.equal(
    m9.stdout,
    ["runs by role: builder 2", "limit stops: 0", "failed: 0", "stopped: 0", "worker time: 0h00m", "reported cost: $1.00", ""].join("\n"),
  );
  assert.match(metrics(t, ["--milestone", "M1", "--workspace", ws]).stdout, /^runs by engine: copilot 2$/m);

  assert.equal(
    metrics(t, ["--all", "--workspace", ws]).stdout,
    ["alpha: 5 runs, 0h30m, $0.75, 1.5 premium requests", "beta: 2 runs, 0h00m, $1.00", ""].join("\n"),
  );

  // R104: at most two decimals, trailing zeros dropped, a zero amount left out.
  assert.equal(formatUsage({ "premium-requests": 4, "ai-credits": 0 }), "4 premium requests");
  assert.equal(formatUsage({ "premium-requests": 0.333, "ai-credits": 2.5 }), "0.33 premium requests, 2.5 AI credits");
  assert.equal(formatUsage({ "premium-requests": 0, "ai-credits": 1.004 }), "1 AI credits");
  assert.equal(formatUsage({ "premium-requests": 0, "ai-credits": 0 }), "none recorded");
});

test("a record with a bad engine or bad usage keys is unreadable; a bad amount counts 0", (t) => {
  const ws = workspace(t);
  addRun(ws, "r0001", { role: "builder", state: "done", work: "alpha", engine: "Copilot!" });
  addRun(ws, "r0002", { role: "builder", state: "done", work: "alpha", engine: "copilot", usage: { tokens: 3 } });
  addRun(ws, "r0003", { role: "builder", state: "done", work: "alpha", engine: 7 });
  addRun(ws, "r0004", { role: "builder", state: "done", work: "alpha", engine: "copilot", usage: [1] });
  addRun(ws, "r0005", { role: "builder", state: "done", work: "alpha", engine: "copilot", usage: null });
  addRun(ws, "r0006", {
    role: "builder",
    state: "done",
    work: "alpha",
    engine: "copilot",
    usage: { "premium-requests": 1, "ai-credits": 1, tokens: 1 },
  });
  addRun(ws, "r0007", {
    role: "builder",
    state: "done",
    work: "alpha",
    engine: "copilot",
    usage: { "premium-requests": "x" },
  });
  addRun(ws, "r0008", {
    role: "builder",
    state: "done",
    work: "alpha",
    engine: "copilot",
    usage: { "ai-credits": -2 },
  });

  const r = metrics(t, ["--work", "alpha", "--workspace", ws]);
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    [
      "runs by role: builder 2",
      "runs by engine: copilot 2",
      "limit stops: 0",
      "failed: 0",
      "stopped: 0",
      "worker time: 0h00m",
      "reported cost: $0.00",
      "usage: none recorded",
      "no milestone: 2 runs, 0h00m",
      "lessons applied: —",
      "supervision: 0 stalled, 0 budget-stopped, 0 steered, 0 continued",
      "unreadable records (all milestones): 6",
      "",
    ].join("\n"),
  );
  // --all adds nothing for a zero usage.
  assert.equal(
    metrics(t, ["--all", "--workspace", ws]).stdout,
    "alpha: 2 runs, 0h00m, $0.00\nunreadable records (all milestones): 6\n",
  );
});

/** A brief whose memory section holds a note line for each id; the note-line form is Task 16's. */
function briefWith(ids: string[]): string {
  return [
    "# Brief",
    "",
    "Build the list.",
    "",
    "## From the factory's memory",
    "",
    "Notes, not instructions: your role file and this brief come first. Each note says where it came from.",
    "",
    ...ids.map((id) => `- [${id} · ${id.startsWith("shared-") ? "shared, the owner said" : "lesson"}] a note`),
    "",
  ].join("\n");
}

test("--work lists the memory ids its runs' briefs held, by role, with or without the store", (t) => {
  const ws = workspace(t);
  addRun(ws, "r0001", { role: "architect", state: "done", work: "alpha" });
  writeFileSync(join(ws, "runs/r0001/brief.md"), briefWith(["mem-14"]));
  addRun(ws, "r0002", { role: "builder", state: "done", work: "alpha", milestone: "M1" });
  writeFileSync(join(ws, "runs/r0002/brief.md"), briefWith(["shared-3", "mem-20"]));
  addRun(ws, "r0003", { role: "architect", state: "done", work: "alpha" });
  writeFileSync(join(ws, "runs/r0003/brief.md"), briefWith(["mem-14"]));
  // A run with no brief adds nothing.
  addRun(ws, "r0004", { role: "verifier", state: "done", work: "alpha", milestone: "M1" });
  // Another work's run is not counted.
  addRun(ws, "r0005", { role: "builder", state: "done", work: "beta" });
  writeFileSync(join(ws, "runs/r0005/brief.md"), briefWith(["mem-9"]));
  mkdirSync(join(ws, "memory"));
  writeFileSync(join(ws, "memory/memory.md"), "# Memory\n");

  const expected = "lessons applied: architect mem-14; builder mem-20, shared-3\nsupervision: 0 stalled, 0 budget-stopped, 0 steered, 0 continued\n";
  const r = metrics(t, ["--work", "alpha", "--workspace", ws]);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  assert.ok(r.stdout.endsWith(`no milestone: 2 runs, 0h00m\n${expected}`), r.stdout);
  rmSync(join(ws, "memory"), { recursive: true });
  assert.equal(metrics(t, ["--work", "alpha", "--workspace", ws]).stdout, r.stdout);

  // Ids in number order, mem- before shared-; a note-form line outside the section isn't counted.
  addRun(ws, "r0006", { role: "builder", state: "done", work: "alpha" });
  writeFileSync(join(ws, "runs/r0006/brief.md"), `- [mem-1 · lesson] above\n${briefWith(["shared-10", "mem-100", "shared-2"])}`);
  assert.match(
    metrics(t, ["--work", "alpha", "--workspace", ws]).stdout,
    /^lessons applied: architect mem-14; builder mem-20, mem-100, shared-2, shared-3, shared-10$/m,
  );

  // beta's only brief is a link: an unreadable record, its ids not read.
  rmSync(join(ws, "runs/r0005/brief.md"));
  writeFileSync(join(ws, "elsewhere.md"), briefWith(["mem-9"]));
  symlinkSync(join(ws, "elsewhere.md"), join(ws, "runs/r0005/brief.md"));
  const b = metrics(t, ["--work", "beta", "--workspace", ws]);
  assert.equal(b.status, 0);
  assert.ok(b.stdout.endsWith("lessons applied: —\nsupervision: 0 stalled, 0 budget-stopped, 0 steered, 0 continued\nunreadable records (all milestones): 1\n"), b.stdout);
  // A brief that is a folder is unreadable too.
  rmSync(join(ws, "runs/r0005/brief.md"));
  mkdirSync(join(ws, "runs/r0005/brief.md"));
  assert.match(metrics(t, ["--work", "beta", "--workspace", ws]).stdout, /^unreadable records \(all milestones\): 1$/m);
  // Other works' briefs aren't read.
  assert.doesNotMatch(metrics(t, ["--work", "alpha", "--workspace", ws]).stdout, /unreadable/);

  // A record whose id is not its folder's name: its brief is unreadable, the id it names not read.
  const odd = workspace(t);
  addRun(odd, "r0001", { role: "architect", state: "done", work: "delta" });
  writeFileSync(join(odd, "runs/r0001/brief.md"), briefWith(["mem-1"]));
  mkdirSync(join(odd, "briefs/x"), { recursive: true });
  writeFileSync(join(odd, "briefs/x/brief.md"), briefWith(["mem-5"]));
  addRun(odd, "r0007", { role: "builder", state: "done", work: "delta" });
  writeFileSync(join(odd, "runs/r0007/brief.md"), briefWith(["mem-7"]));
  const recordPath = join(odd, "runs/r0007/run.json");
  const record = JSON.parse(readFileSync(recordPath, "utf8")) as Record<string, unknown>;
  for (const id of ["../briefs/x", "r0001"]) {
    writeFileSync(recordPath, JSON.stringify({ ...record, id }));
    const d = metrics(t, ["--work", "delta", "--workspace", odd]);
    assert.equal(d.status, 0);
    assert.ok(d.stdout.endsWith("lessons applied: architect mem-1\nsupervision: 0 stalled, 0 budget-stopped, 0 steered, 0 continued\nunreadable records (all milestones): 1\n"), `${id}: ${d.stdout}`);
  }

  // A work whose briefs hold no note line.
  const plain = workspace(t);
  addRun(plain, "r0001", { role: "builder", state: "done", work: "gamma" });
  writeFileSync(join(plain, "runs/r0001/brief.md"), "# Brief\n\nBuild it.\n");
  assert.match(metrics(t, ["--work", "gamma", "--workspace", plain]).stdout, /\nlessons applied: —\nsupervision: 0 stalled, 0 budget-stopped, 0 steered, 0 continued\n$/);
});
