import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { claudeEngine, parseLine } from "../src/engines/claude.ts";
import { copilotEngine } from "../src/engines/copilot.ts";
import { LINE_MAX, runWorker } from "../src/run/worker.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import type { FakeBehavior } from "./helpers/fake-claude.ts";
import { tempDir } from "./helpers/tmp.ts";

/** Q30's four keys, in Claude's words. */
function usage(input: number, cacheWrite: number, cacheRead: number, output: number): Record<string, number> {
  return { input_tokens: input, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead, output_tokens: output };
}

/** An `assistant` event as Q30 recorded it: one content block, the whole message's usage. */
function assistant(id: string, u: Record<string, number>, block: object = { type: "text", text: "x" }, parent: string | null = null): string {
  return JSON.stringify({
    type: "assistant",
    message: { id, type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [block], usage: u },
    parent_tool_use_id: parent,
    session_id: "s",
  });
}

/** The Claude meter's total over `lines`, each parsed as the runner parses it. */
function metered(lines: string[]): number | undefined {
  const m = claudeEngine.meter();
  for (const line of lines) m.line(parseLine(line));
  return m.total().tokens;
}

test("Claude's meter: one message across three content-block events counts once, at its largest", () => {
  const lines = [
    assistant("msg_1", usage(10, 100, 1000, 1), { type: "thinking", thinking: "" }),
    assistant("msg_1", usage(10, 100, 1000, 5), { type: "text", text: "x" }),
    assistant("msg_1", usage(10, 100, 1000, 40), { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }),
  ];
  assert.equal(metered(lines), 10 + 100 + 1000 + 40);
  // Each key at its largest, whichever event carried it.
  assert.equal(metered([assistant("msg_1", usage(10, 0, 0, 40)), assistant("msg_1", usage(0, 7, 0, 1))]), 10 + 7 + 40);
});

test("Claude's meter: two ids add, even with equal figures; cache reads count in full", () => {
  assert.equal(metered([assistant("msg_1", usage(1, 2, 3, 4)), assistant("msg_2", usage(1, 2, 3, 4))]), 20);
  assert.equal(metered([assistant("msg_1", usage(0, 0, 50000, 0))]), 50000);
});

test("Claude's meter: a subagent's assistant event counts; a missing key counts the keys there are", () => {
  assert.equal(metered([assistant("msg_1", usage(1, 0, 0, 1)), assistant("msg_sub", usage(100, 0, 0, 10), undefined, "toolu_1")]), 112);
  assert.equal(metered([assistant("msg_1", { input_tokens: 5, output_tokens: 7 })]), 12);
});

test("Claude's meter: usage-shaped text in a tool result, a non-object line and a result count nothing", () => {
  const inner = assistant("msg_9", usage(1000, 1000, 1000, 1000));
  const toolResult = JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: inner }] },
    tool_use_result: { stdout: inner, usage: usage(5, 5, 5, 5) },
    parent_tool_use_id: null,
    session_id: "s",
  });
  const results = [0, 1].map((i) =>
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result_index: i,
      usage: usage(100, 100, 100, 100),
      modelUsage: { "claude-sonnet-5-5": { inputTokens: 100, outputTokens: 100, cacheReadInputTokens: 100, cacheCreationInputTokens: 100 } },
      model_usage_since_last_result: { "claude-sonnet-5-5": { inputTokens: 100, outputTokens: 100, cacheReadInputTokens: 100, cacheCreationInputTokens: 100 } },
    }),
  );
  assert.equal(metered([toolResult, "not json", "[1, 2]", "42", inner.slice(0, 40), ...results]), 0);
  const m = claudeEngine.meter();
  for (const v of [null, undefined, 7, "x", [assistant("a", usage(1, 1, 1, 1))], { type: "assistant", message: "x" }]) m.line(v);
  assert.deepEqual(m.total(), { tokens: 0 });
  // Text figures, and figures that are no count, add nothing.
  const odd = { input_tokens: "50", cache_creation_input_tokens: -3, cache_read_input_tokens: Number.NaN, output_tokens: 2 };
  assert.equal(metered([JSON.stringify({ type: "assistant", message: { id: "m", usage: odd } })]), 2);
});

test("Claude's meter takes a line's text too, parsed as parseLine parses it", () => {
  const m = claudeEngine.meter();
  m.line(assistant("msg_1", usage(1, 2, 3, 4)));
  m.line("not json");
  assert.deepEqual(m.total(), { tokens: 10 });
});

test("Claude's final account: the results' usage summed, or the last modelUsage when larger (Q30's record)", () => {
  const model = (n: number): object => ({ "claude-sonnet-5-5": { inputTokens: n, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 9 } });
  const result = (i: number, u: object, total: object, part: object): string =>
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result_index: i, usage: u, modelUsage: total, model_usage_since_last_result: part });
  // Two results: each one's usage covers the main thread since the one before, so they add.
  const two = [assistant("m", usage(1, 1, 1, 1)), result(0, usage(10, 20, 30, 40), model(100), model(100)), result(1, usage(1, 2, 3, 4), model(110), model(10))];
  assert.deepEqual(claudeEngine.finalAccount({ log: two }), { tokens: 110 });
  // modelUsage holds the subagents too: the last result's, summed over its models, when it is the larger.
  const subs = { a: { inputTokens: 300, outputTokens: 10 }, b: { cacheReadInputTokens: 90, cacheCreationInputTokens: 0 } };
  assert.deepEqual(claudeEngine.finalAccount({ log: [result(0, usage(1, 1, 1, 1), subs, subs)] }), { tokens: 400 });
  // The parts since each result, summed, when they are the larger.
  assert.deepEqual(claudeEngine.finalAccount({ log: [result(0, usage(1, 0, 0, 0), model(5), model(50)), result(1, usage(1, 0, 0, 0), model(5), model(60))] }), { tokens: 110 });
  // A 0.4.0-shaped result (no result_index, no parts) still counts.
  assert.deepEqual(claudeEngine.finalAccount({ log: [JSON.stringify({ type: "result", usage: usage(1, 2, 3, 4) })] }), { tokens: 10 });
  // No result, or only lines that aren't one: no account.
  assert.deepEqual(claudeEngine.finalAccount({ log: [] }), {});
  assert.deepEqual(claudeEngine.finalAccount({ log: ["not json", assistant("m", usage(5, 5, 5, 5))] }), {});
});

test("Copilot's meter counts nothing (C21's meter FAIL); its final account is its usage file (C7)", () => {
  const m = copilotEngine.meter();
  for (const v of [{ type: "session.usage_checkpoint", data: { premiumRequests: 3, tokens: 99 } }, { type: "model.call_finished", data: { inputTokens: 5 } }]) m.line(v);
  assert.deepEqual(m.total(), {});
  const file = readFileSync(new URL("fixtures/copilot/usage.json", import.meta.url), "utf8");
  assert.deepEqual(copilotEngine.finalAccount({ log: [], usage: file }), { tokens: 1200 + 300 + 100 + 80, "premium-requests": 1 });
  for (const bad of [undefined, "", "not json", "[]", '{"totalPremiumRequestCost": -1}', '{"tokenDetails": {"input": {"tokenCount": "5"}}}']) {
    assert.deepEqual(copilotEngine.finalAccount({ log: [], usage: bad }), {}, String(bad));
  }
});

// ---------------------------------------------------------------------------------------------
// The line reader beside carry's copy

interface Passed {
  lines: string[];
  at: number[];
  log: string;
  code: number | null;
}

/** Runs the stand-in `claude` through `runWorker`, with `extra` in its environment, collecting what `onLine` is given. */
async function work(t: TestContext, b: FakeBehavior, extra: Record<string, string> = {}): Promise<Passed> {
  const dir = tempDir(t);
  const bin = installFakeClaude(t, b);
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: tempDir(t), ...extra };
  const profileFile = join(tempDir(t), "profile.sb");
  writeFileSync(profileFile, "(version 1)\n(allow default)\n");
  const lines: string[] = [];
  const at: number[] = [];
  const w = await runWorker(["claude", "-p", "--model", "sonnet"], {
    profileFile,
    env,
    cwd: tempDir(t),
    runDir: dir,
    onLine: (line, atMs) => {
      lines.push(line);
      at.push(atMs);
    },
  });
  assert.equal(await w.drain(), 0);
  return { lines, at, log: readFileSync(join(dir, "log.jsonl"), "utf8"), code: w.code };
}

test("the line reader passes each whole line in order, and a line over LINE_MAX is copied, not passed", { timeout: 60_000 }, async (t) => {
  assert.equal(LINE_MAX, 1024 * 1024);
  const big = Math.floor(1.5 * 1024 * 1024);
  const shell = `printf 'one\\ntwo\\n'; head -c ${big} /dev/zero | tr '\\0' x; printf '\\nthree\\nfour\\n'`;
  const r = await work(t, { result: null, shell });
  assert.equal(r.code, 0);
  const all = r.log.split("\n");
  assert.equal(all.length, 7, "six lines and the empty text after the last newline");
  assert.equal(JSON.parse(all[0] ?? "").type, "system");
  assert.equal(r.log.slice((all[0] ?? "").length + 1), `one\ntwo\n${"x".repeat(big)}\nthree\nfour\n`, "log.jsonl holds every byte");
  assert.deepEqual(r.lines, [all[0], "one", "two", "three", "four"]);
  for (const [i, ms] of r.at.entries()) assert.ok(i === 0 || ms >= (r.at[i - 1] ?? 0), "in order of arrival");
});

test("the line reader: a line of LINE_MAX bytes passes, one byte more doesn't; a last line with no newline passes at the end", { timeout: 60_000 }, async (t) => {
  const shell = `head -c ${LINE_MAX} /dev/zero | tr '\\0' a; printf '\\n'; head -c ${LINE_MAX + 1} /dev/zero | tr '\\0' b; printf '\\nlast'`;
  const r = await work(t, { result: null, shell });
  assert.equal(r.lines.length, 3);
  assert.equal(r.lines[1], "a".repeat(LINE_MAX));
  assert.equal(r.lines[2], "last");
  assert.ok(r.log.endsWith(`${"b".repeat(LINE_MAX + 1)}\nlast`));
});

test("the stand-in's usage, results and sleeps reach onLine as Q30 recorded their shapes", { timeout: 60_000 }, async (t) => {
  const stand = [
    { id: "msg_1", usage: usage(10, 20, 30, 1) },
    { id: "msg_1", usage: usage(10, 20, 30, 9) },
    { id: "msg_sub", usage: usage(100, 0, 0, 5), parent_tool_use_id: "toolu_1" },
    { id: "msg_2", usage: usage(1, 1, 1, 1) },
  ];
  const r = await work(t, {}, { STAND_IN_USAGE: JSON.stringify(stand), STAND_IN_RESULTS: "2", STAND_IN_SLEEPS: "[0.4, 0.3, 0.2]" });
  const events = r.lines.map((line) => parseLine(line));
  assert.deepEqual(
    events.map((e) => e?.type),
    ["system", "assistant", "assistant", "assistant", "assistant", "result", "result"],
  );
  assert.equal(events[3]?.parent_tool_use_id, "toolu_1");
  const results = events.filter((e) => e?.type === "result");
  assert.deepEqual(results.map((e) => e?.result_index), [0, 1]);
  for (const e of results) assert.ok(typeof e?.model_usage_since_last_result === "object" && e.model_usage_since_last_result !== null);
  const m = claudeEngine.meter();
  for (const e of events) m.line(e);
  // msg_1 at its largest (69), the subagent's (105), msg_2 (4).
  assert.deepEqual(m.total(), { tokens: 69 + 105 + 4 });
  // The results' usage is the main thread's, summed across both; modelUsage holds the subagent too.
  assert.deepEqual(claudeEngine.finalAccount({ log: r.lines }), { tokens: 69 + 105 + 4 });
  const usageSum = results.reduce((a, e) => {
    const u = e?.usage as Record<string, number | undefined>;
    return a + (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
  }, 0);
  assert.equal(usageSum, 69 + 4);
  // Sleeps between lines: each line at least 0.3 s after the one before (less a little for the clock).
  for (let i = 1; i < r.at.length; i++) assert.ok((r.at[i] ?? 0) - (r.at[i - 1] ?? 0) >= 250, `gap before line ${i}`);
});

test("without STAND_IN_RESULTS the stand-in writes one result, as before", { timeout: 30_000 }, async (t) => {
  const r = await work(t, {});
  const results = r.lines.map((line) => parseLine(line)).filter((e) => e?.type === "result");
  assert.equal(results.length, 1);
  assert.equal("result_index" in (results[0] ?? {}), false);
});
