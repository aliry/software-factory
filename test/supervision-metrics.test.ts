import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { parseMetricsArgs } from "../src/metrics/cli.ts";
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

/** Writes `runs/<id>/run.json`, the runner's required fields with `fields` over them, and a `log.jsonl`. */
function addRun(ws: string, id: string, fields: Record<string, unknown>): void {
  const dir = join(ws, "runs", id);
  mkdirSync(dir, { recursive: true });
  const record = {
    id,
    role: "builder",
    model: "opus",
    effort: "high",
    base: "0".repeat(40),
    branch: `factory/${id}`,
    clone: "/nowhere",
    startedAt: "2026-11-22T10:00:00.000Z",
    pid: 4242,
    state: "done",
    fetched: true,
    integrity: [],
    ...fields,
  };
  writeFileSync(join(dir, "run.json"), `${JSON.stringify(record, null, 2)}\n`);
  writeFileSync(join(dir, "log.jsonl"), '{"type":"assistant"}\n');
}

function env(t: TestContext): NodeJS.ProcessEnv {
  return { PATH: `${installFakeClaude(t, {})}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: tempDir(t) };
}

function metrics(t: TestContext, args: string[]) {
  return runBin("factory-metrics", args, { cwd: tempDir(t), env: env(t) });
}

const HEADER = [
  "role",
  "engine",
  "runs",
  "cap",
  "budget",
  "signal",
  "stalled",
  "steered",
  "steers sent",
  "steers late",
  "steers refused",
  "continued",
  "moved",
  "done tokens median",
  "done tokens max",
  "done premium-requests median",
  "done premium-requests max",
  "done silence s median",
  "done silence s max",
];

/** The table's rows, split into cells on runs of two or more spaces. */
function table(stdout: string): string[][] {
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split(/ {2,}/));
}

/** A fixture: alpha's runs, a beta run that continues one of them, and a run of no work. */
function fixture(t: TestContext): string {
  const ws = workspace(t);
  // Stalled: 900 s at a 15-minute limit; not stalled: 899 s; no stallMinutes: never stalled.
  addRun(ws, "r0001", { work: "alpha", stallMinutes: 15, longestSilenceS: 900, spent: { tokens: 1000 } });
  addRun(ws, "r0002", { work: "alpha", stallMinutes: 15, longestSilenceS: 899, spent: { tokens: 4000 } });
  addRun(ws, "r0003", { work: "alpha", longestSilenceS: 5000, spent: { tokens: 2000 } });
  // Each stop reason, and one the table doesn't name.
  addRun(ws, "r0004", { work: "alpha", state: "stopped", reason: "timeout", stallMinutes: 1, longestSilenceS: 61 });
  addRun(ws, "r0005", { work: "alpha", state: "stopped", reason: "budget", budget: { cap: 10, unit: "tokens", from: "x" }, spent: { tokens: 99999 } });
  addRun(ws, "r0006", { work: "alpha", state: "stopped", reason: "SIGTERM" });
  addRun(ws, "r0007", { work: "alpha", state: "stopped", reason: "SIGINT" });
  addRun(ws, "r0008", { work: "alpha", state: "failed", reason: "no-result" });
  addRun(ws, "r0009", { work: "alpha", state: "stopped-limit", reason: "simulated-limit" });
  // r0004 is continued by r0010; r0005 by a run of another work (a continue keeps the work, but only the link counts).
  addRun(ws, "r0010", { work: "alpha", continues: "r0004" });
  addRun(ws, "r0011", { work: "beta", continues: "r0005" });
  // A reviewer with no done run: every median and max is a dash.
  addRun(ws, "r0012", { work: "alpha", role: "task-reviewer", state: "failed" });
  // A Copilot builder: its own row, premium requests spent.
  addRun(ws, "r0013", { work: "alpha", engine: "copilot", spent: { "premium-requests": 3 }, longestSilenceS: 10 });
  addRun(ws, "r0014", { work: "alpha", engine: "copilot", spent: { "premium-requests": 6 }, longestSilenceS: 20 });
  // A run of no work counts only without --work.
  addRun(ws, "r0015", { role: "architect", stallMinutes: 5, longestSilenceS: 300 });
  return ws;
}

test("--supervision --work: a row per role and engine, counted from the records", (t) => {
  const ws = fixture(t);
  const r = metrics(t, ["--supervision", "--work", "alpha", "--workspace", ws]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.deepEqual(table(r.stdout), [
    HEADER,
    // r0001..r0010; stalled r0001 and r0004; continued r0004 and r0005; tokens over done r0001, r0002, r0003, r0010.
    ["builder", "claude", "10", "1", "1", "2", "2", "0", "0", "0", "0", "2", "0", "2000", "4000", "—", "—", "900", "5000"],
    ["builder", "copilot", "2", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "—", "—", "4.5", "6", "15", "20"],
    ["task-reviewer", "claude", "1", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "—", "—", "—", "—", "—", "—"],
  ]);
  // The columns line up: every row is as wide as the header at each cell's start.
  const lines = r.stdout.split("\n").filter((l) => l !== "");
  const starts = (line: string): number[] => [...line.matchAll(/(?:^| {2,})(\S)/g)].map((m) => (m.index ?? 0) + m[0].length - 1);
  for (const line of lines) assert.deepEqual(starts(line), starts(lines[0] ?? ""), line);
});

test("--supervision without --work counts every run; no runs prints no runs", (t) => {
  const ws = fixture(t);
  const rows = table(metrics(t, ["--supervision", "--workspace", ws]).stdout);
  assert.deepEqual(rows[0], HEADER);
  assert.deepEqual(
    rows.map((row) => row.slice(0, 13)),
    [
      HEADER.slice(0, 13),
      ["architect", "claude", "1", "0", "0", "0", "1", "0", "0", "0", "0", "0", "0"],
      ["builder", "claude", "11", "1", "1", "2", "2", "0", "0", "0", "0", "2", "0"],
      ["builder", "copilot", "2", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0"],
      ["task-reviewer", "claude", "1", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0"],
    ],
  );
  const empty = workspace(t);
  assert.equal(metrics(t, ["--supervision", "--workspace", empty]).stdout, "no runs\n");
  assert.equal(metrics(t, ["--supervision", "--work", "gamma", "--workspace", ws]).stdout, "no runs for gamma\n");
});

test("--supervision reads only the records: the same output with every log.jsonl deleted", (t) => {
  const ws = fixture(t);
  const before = metrics(t, ["--supervision", "--workspace", ws]);
  const work = metrics(t, ["--work", "alpha", "--workspace", ws]);
  for (let n = 1; n <= 15; n++) rmSync(join(ws, "runs", `r${String(n).padStart(4, "0")}`, "log.jsonl"));
  assert.deepEqual(metrics(t, ["--supervision", "--workspace", ws]), before);
  assert.deepEqual(metrics(t, ["--work", "alpha", "--workspace", ws]), work);
});

/** A record's `reserve`: moved off Claude past its reserve. */
const MOVED = { from: "claude", reason: "five-hour", windows: { fiveHour: 84, sevenDay: 31 }, readAt: "2026-11-22T09:54:00.000Z" };

test("--supervision counts the runs moved off the reserve per role, under the engine they ran on", (t) => {
  const ws = workspace(t);
  addRun(ws, "r0001", { work: "alpha", engine: "copilot", reserve: MOVED });
  addRun(ws, "r0002", { work: "alpha", engine: "copilot", state: "stopped-limit", reserve: { ...MOVED, reason: "unknown", windows: {} } });
  addRun(ws, "r0003", { work: "alpha", engine: "copilot" });
  addRun(ws, "r0004", { work: "alpha" });
  addRun(ws, "r0005", { work: "alpha", role: "task-reviewer", engine: "copilot", reserve: { ...MOVED, reason: "weekly" } });
  addRun(ws, "r0006", { work: "alpha", role: "architect" });
  // The reserve's own file is never read for the count.
  writeFileSync(join(ws, "runs/reserve.json"), '{"line": 80}\n');
  const moved = (out: string): string[][] => table(out).map((row) => row.slice(0, 3).concat(row[12] ?? ""));
  const expected = [
    ["role", "engine", "runs", "moved"],
    ["architect", "claude", "1", "0"],
    ["builder", "claude", "1", "0"],
    ["builder", "copilot", "3", "2"],
    ["task-reviewer", "copilot", "1", "1"],
  ];
  const before = metrics(t, ["--supervision", "--workspace", ws]);
  assert.equal(before.stderr, "");
  assert.deepEqual(moved(before.stdout), expected);
  assert.deepEqual(moved(metrics(t, ["--supervision", "--work", "alpha", "--workspace", ws]).stdout), expected);
  // The same with every log.jsonl and runs/reserve.json deleted: the records alone.
  for (let n = 1; n <= 6; n++) rmSync(join(ws, "runs", `r000${n}`, "log.jsonl"));
  rmSync(join(ws, "runs/reserve.json"));
  assert.deepEqual(metrics(t, ["--supervision", "--workspace", ws]), before);
});

test("--supervision: an unreadable record is still reported, a bad figure counts as none", (t) => {
  const ws = workspace(t);
  addRun(ws, "r0001", { stallMinutes: "15", continues: 7, longestSilenceS: 900, spent: { tokens: -5 } });
  addRun(ws, "r0002", { stallMinutes: 15, longestSilenceS: 1000, spent: { tokens: "9" } });
  mkdirSync(join(ws, "runs/r0003"));
  const r = metrics(t, ["--supervision", "--workspace", ws]);
  const lines = r.stdout.split("\n");
  assert.deepEqual(table(lines.slice(0, 2).join("\n")), [
    HEADER,
    ["builder", "claude", "2", "0", "0", "0", "1", "0", "0", "0", "0", "0", "0", "—", "—", "—", "—", "950", "1000"],
  ]);
  assert.equal(lines.slice(2).join("\n"), "unreadable records (all milestones): 1\n");
});

test("--supervision counts the runs steered and their steers sent, late and refused; --work the runs steered", (t) => {
  const ws = workspace(t);
  const steer = (n: number, outcome: string, code?: string): object => ({
    n,
    at: "2026-11-22T10:05:00.000Z",
    bytes: 120,
    sha256: "a".repeat(64),
    outcome,
    ...(code === undefined ? {} : { code }),
  });
  addRun(ws, "r0001", { work: "alpha", steerable: true, steers: [steer(1, "sent"), steer(2, "refused", "steer-leak"), steer(3, "sent")] });
  addRun(ws, "r0002", { work: "alpha", steerable: true, steers: [steer(1, "late")] });
  addRun(ws, "r0003", { work: "alpha", steerable: true, steers: [steer(1, "unsent")] });
  addRun(ws, "r0004", { work: "alpha", role: "architect", steerable: true, steers: [steer(1, "sent")] });
  // A bad `steers` counts as none.
  addRun(ws, "r0005", { work: "alpha", steerable: true, steers: "sent" });
  addRun(ws, "r0006", { work: "alpha", steerable: true, steers: [null, 7, "sent"] });
  const rows = table(metrics(t, ["--supervision", "--work", "alpha", "--workspace", ws]).stdout).map((row) => row.slice(0, 11));
  assert.deepEqual(rows, [
    HEADER.slice(0, 11),
    ["architect", "claude", "1", "0", "0", "0", "0", "1", "1", "0", "0"],
    ["builder", "claude", "5", "0", "0", "0", "0", "1", "2", "1", "1"],
  ]);
  const work = metrics(t, ["--work", "alpha", "--workspace", ws]);
  assert.ok(work.stdout.endsWith("\nsupervision: 0 stalled, 0 budget-stopped, 2 steered, 0 continued\n"), work.stdout);
});

test("--work adds the supervision: line after lessons applied", (t) => {
  const ws = fixture(t);
  const r = metrics(t, ["--work", "alpha", "--workspace", ws]);
  assert.equal(r.status, 0);
  assert.ok(r.stdout.endsWith("lessons applied: —\nsupervision: 2 stalled, 1 budget-stopped, 0 steered, 2 continued\n"), r.stdout);
  const b = metrics(t, ["--work", "beta", "--workspace", ws]);
  assert.ok(b.stdout.endsWith("\nsupervision: 0 stalled, 0 budget-stopped, 0 steered, 0 continued\n"), b.stdout);
  // --milestone and --all don't print it.
  assert.doesNotMatch(metrics(t, ["--all", "--workspace", ws]).stdout, /supervision/);
});

test("--supervision takes --work and --workspace only", () => {
  assert.deepEqual(parseMetricsArgs(["--supervision"]), { supervision: true, work: undefined, workspace: undefined });
  assert.deepEqual(parseMetricsArgs(["--supervision", "--work", "alpha", "--workspace", "w"]), {
    supervision: true,
    work: "alpha",
    workspace: "w",
  });
  for (const argv of [
    ["--supervision", "--all"],
    ["--supervision", "--milestone", "M1"],
    ["--supervision", "--work", "Bad-1"],
    ["--supervision", "extra"],
  ]) {
    assert.throws(
      () => parseMetricsArgs(argv),
      (e: unknown) => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64,
      argv.join(" "),
    );
  }
});
