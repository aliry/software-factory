import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { countedRun } from "../src/bar/required.ts";
import { claudeEngine } from "../src/engines/claude.ts";
import { copilotEngine } from "../src/engines/copilot.ts";
import type { Engine } from "../src/engines/engine.ts";
import { layout } from "../src/lib/paths.ts";
import { factoryRun } from "../src/run/main.ts";
import { alive, factory, fakeRecord, hasRef, record, runDir, runIn, sink, until } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import type { FakeBehavior } from "./helpers/fake-claude.ts";
import { tempDir } from "./helpers/tmp.ts";

const darwin = { skip: process.platform !== "darwin" };
const COMMIT = { path: "work.txt", content: "w\n" };

type Usage = { id: string; usage: Record<string, number>; parent_tool_use_id?: string };

/** One message's usage, all of it input tokens. */
const msg = (id: string, tokens: number, sub = false): Usage => ({
  id,
  usage: { input_tokens: tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
  ...(sub ? { parent_tool_use_id: "toolu_sub" } : {}),
});

/**
 * Claude whose stand-in writes `usage` (`STAND_IN_USAGE`) and sleeps `sleeps` (`STAND_IN_SLEEPS`),
 * both set as controls: the worker's environment passes nothing else.
 */
const claudeWith = (usage: Usage[], sleeps = "[0, 0, 0]"): Engine => ({
  ...claudeEngine,
  controlEnv: (r, l) => ({ ...claudeEngine.controlEnv(r, l), STAND_IN_USAGE: JSON.stringify(usage), STAND_IN_SLEEPS: sleeps }),
});

/** Writes the owner's profile under the factory's HOME, a factory block of `lines`. */
function profileOf(f: Factory, lines: string[]): void {
  const file = layout({ HOME: f.home }).profileFile;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `# Profile\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`);
}

/** A factory whose owner set the builder (or `role`) a 2000000-token budget. */
function budgeted(t: Parameters<typeof factory>[0], b: FakeBehavior, role = "builder", lines: string[] = []): Factory {
  const f = factory(t, b, { lines });
  profileOf(f, [`roles.${role}.run-budget: 2000000 tokens`]);
  return f;
}

/** Over the budget at the second message (2000184 in all), then one more message. */
const OVER = [msg("msg_1", 1_000_000), msg("msg_2", 1_000_184), msg("msg_3", 500_000)];

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The stand-in's `shell`, which it runs once it has committed and written its record: it writes
 * `usage` to the worker's log as the stand-in's own `assistant` lines would be, ignoring SIGTERM as
 * the stand-in does. The budget's SIGTERM goes to the worker's whole group, so a budget crossed
 * while the stand-in still commits would kill its `git add` or `git commit`, and the stand-in with
 * it (no commit, no record), whenever the runner reads that line late, while git runs.
 */
function usageAfterCommit(usage: Usage[]): string {
  const lines = usage.map((u) =>
    JSON.stringify({
      type: "assistant",
      message: { id: u.id, type: "message", role: "assistant", content: [{ type: "text", text: "Working." }], usage: u.usage },
      parent_tool_use_id: u.parent_tool_use_id ?? null,
      session_id: "fake-session-0001",
    }),
  );
  return `trap '' TERM; printf '%s\\n' ${lines.map(shQuote).join(" ")}`;
}

test("a worker past its budget is stopped: reason budget, exit 4, the stderr line, the branch back, budget and spent in the record", darwin, async (t) => {
  // The stand-in commits before the line that crosses the budget, and ignores SIGTERM: the branch comes back.
  const f = budgeted(t, { commit: COMMIT, ignoreTerm: true, shell: usageAfterCommit(OVER) });
  const r = await runIn(f, "builder", [], { engines: [claudeWith([]), copilotEngine] });
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /^factory-run: r0001: budget spent: 2000184 of 2000000 tokens$/m);
  const rec = record(f, "r0001");
  assert.deepEqual([rec.state, rec.reason, rec.exitCode], ["stopped", "budget", 4]);
  assert.deepEqual(rec.budget, { cap: 2000000, unit: "tokens", from: "roles.builder.run-budget@profile" });
  assert.deepEqual(rec.spent, { tokens: 2_500_184 });
  assert.ok(hasRef(f, "refs/heads/factory/r0001"));
  assert.equal(f.git("show", "factory/r0001:work.txt"), "w");
});

test("a total equal to the budget stops the run (final fix wave)", darwin, async (t) => {
  const f = budgeted(t, { commit: COMMIT, ignoreTerm: true, shell: usageAfterCommit([msg("msg_1", 2_000_000)]) });
  const r = await runIn(f, "builder", [], { engines: [claudeWith([]), copilotEngine] });
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /budget spent: 2000000 of 2000000 tokens/);
  assert.equal(record(f, "r0001").reason, "budget");
});

test("a meter that throws stops a budgeted run with reason budget, never leaving it unchecked (final fix wave)", darwin, async (t) => {
  const throwing: Engine = {
    ...claudeWith([]),
    meter: () => ({
      line() {
        throw new Error("a meter that fails");
      },
      total: () => ({}),
    }),
  };
  const f = budgeted(t, { commit: COMMIT, ignoreTerm: true, shell: usageAfterCommit([msg("msg_1", 10)]) });
  const r = await runIn(f, "builder", [], { engines: [throwing, copilotEngine] });
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /the meter failed on a line of the log: the run is stopped at its budget/);
  assert.deepEqual([record(f, "r0001").state, record(f, "r0001").reason], ["stopped", "budget"]);
});

test("a subagent's tokens push a run over its budget", darwin, async (t) => {
  const usage = [msg("msg_1", 1_500_000), msg("msg_sub", 600_000, true)];
  const f = budgeted(t, { commit: COMMIT, ignoreTerm: true, shell: usageAfterCommit(usage) });
  const r = await runIn(f, "builder", [], { engines: [claudeWith([]), copilotEngine] });
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /budget spent: 2100000 of 2000000 tokens/);
  assert.deepEqual([record(f, "r0001").reason, record(f, "r0001").spent], ["budget", { tokens: 2_100_000 }]);
});

test("a run under its budget ends as it would; its first record holds the budget", darwin, async (t) => {
  const f = budgeted(t, { commit: COMMIT });
  const r = await runIn(f, "builder", [], { engines: [claudeWith([msg("msg_1", 1_999_999)]), copilotEngine] });
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /budget spent/);
  const rec = record(f, "r0001");
  assert.equal(rec.state, "done");
  assert.equal(rec.budget?.cap, 2000000);
  assert.deepEqual(rec.spent, { tokens: 1_999_999 });
});

test("spent with no budget set; the larger of the meter's total and the final account", darwin, async (t) => {
  // The final account (the result's usage) holds more than the meter saw.
  const result = { usage: { input_tokens: 5_000_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } };
  const f = factory(t, { commit: COMMIT, result });
  const r = await runIn(f, "builder", [], { engines: [claudeWith([msg("msg_1", 1_000)]), copilotEngine] });
  assert.equal(r.code, 0, r.stderr);
  const rec = record(f, "r0001");
  assert.equal("budget" in rec, false);
  assert.deepEqual(rec.spent, { tokens: 5_000_000 });

  // And the meter's, where it is the larger.
  const g = factory(t, { commit: COMMIT, result: { usage: { input_tokens: 10 } } });
  const s = await runIn(g, "builder", [], { engines: [claudeWith([msg("msg_1", 7_000)]), copilotEngine] });
  assert.equal(s.code, 0, s.stderr);
  assert.deepEqual(record(g, "r0001").spent, { tokens: 7_000 });
});

test("a budget reached after a --stop leaves the reason SIGTERM", darwin, async (t) => {
  // The worker ignores SIGTERM (from before its first line) and writes its usage a second apart, after the stop.
  const f = budgeted(t, { commit: COMMIT, ignoreTerm: true });
  const running = runIn(f, "builder", [], { engines: [claudeWith(OVER, "[0, 1, 0]"), copilotEngine] });
  const log = join(runDir(f, "r0001"), "log.jsonl");
  await until(() => existsSync(log) && readFileSync(log, "utf8").includes('"init"'));
  const out = sink();
  const err = sink();
  const sent = await factoryRun(["--stop", "r0001"], { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream });
  assert.equal(sent, 0, err.text());
  const r = await running;
  assert.equal(r.code, 4, r.stderr);
  assert.doesNotMatch(r.stderr, /budget spent/);
  const rec = record(f, "r0001");
  assert.deepEqual([rec.state, rec.reason], ["stopped", "SIGTERM"]);
  assert.deepEqual(rec.spent, { tokens: 2_500_184 });
});

test("a time cap reached first leaves the reason timeout", darwin, async (t) => {
  const f = budgeted(t, { commit: COMMIT, ignoreTerm: true }, "builder", ["roles.builder.timeout-minutes: 1"]);
  const r = await runIn(f, "builder", [], { engines: [claudeWith(OVER, "[2, 0, 0]"), copilotEngine], minuteMs: 500 });
  assert.equal(r.code, 4, r.stderr);
  assert.doesNotMatch(r.stderr, /budget spent/);
  assert.deepEqual([record(f, "r0001").state, record(f, "r0001").reason], ["stopped", "timeout"]);
});

test("a worker that ignores the budget's SIGTERM is killed after the grace", { ...darwin, timeout: 60_000 }, async (t) => {
  const gateDir = tempDir(t);
  const gate = join(gateDir, "never");
  // A test that fails partway still lets its worker end.
  t.after(() => {
    mkdirSync(gateDir, { recursive: true });
    writeFileSync(gate, "");
  });
  // The stand-in has committed and written its record before the line that crosses the budget.
  const f = budgeted(t, { commit: COMMIT, ignoreTerm: true, waitFor: gate, shell: usageAfterCommit(OVER) });
  const started = Date.now();
  const r = await runIn(f, "builder", [], { engines: [claudeWith([]), copilotEngine] });
  assert.equal(r.code, 4, r.stderr);
  assert.ok(Date.now() - started < 30_000, `took ${Date.now() - started} ms`);
  assert.equal(record(f, "r0001").reason, "budget");
  assert.equal(alive(fakeRecord(f, "r0001").pid), false, "the worker is gone");
});

test("the dry run's budget line: the cap and its source, or none", darwin, async (t) => {
  const f = budgeted(t, {});
  const on = await runIn(f, "builder", ["--dry-run"]);
  assert.equal(on.code, 0, on.stderr);
  assert.match(on.stdout, /^budget: 2000000 tokens {2}\(roles\.builder\.run-budget@profile\)$/m);
  const g = factory(t);
  const off = await runIn(g, "builder", ["--dry-run"]);
  assert.equal(off.code, 0, off.stderr);
  assert.match(off.stdout, /^budget: none$/m);
});

test("a check run stopped at its budget isn't counted", darwin, async (t) => {
  const f = budgeted(t, { ignoreTerm: true }, "verifier");
  const r = await runIn(f, "verifier", [], { engines: [claudeWith(OVER), copilotEngine] });
  assert.equal(r.code, 4, r.stderr);
  const rec = record(f, "r0001");
  assert.equal(rec.reason, "budget");
  assert.deepEqual(countedRun(rec, "verifier", { model: "opus", effort: "medium" }), { counted: false, why: "stopped (budget)" });
});
