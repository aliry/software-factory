import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { factoryRun } from "../src/run/main.ts";
import { parseFactoryRunArgs } from "../src/run/args.ts";
import { PEEK_TAIL, peekLines } from "../src/run/peek.ts";
import { alive, factory, sink } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";

/*
 * `factory-run --peek` (spec 5.6.2, S56): a live run's last five events, as their type, subtype
 * and a tool call's tool name, and never a byte of their text, command, path or output.
 */

const PROMPT = "Please add the synthetic greeting module now";
const COMMAND = "rm -rf ./synthetic-scratch && echo done";
const PATH_SEEN = "/samples/project/src/greeting.ts";
const SECRET = "github_pat_" + "7".repeat(40);
const OUTPUT = "synthetic tool output: 42 passing";
const THOUGHT = "I will now write the greeting file";

const line = (v: unknown): string => `${JSON.stringify(v)}\n`;
const assistant = (content: unknown[], parent?: string): string =>
  line({ type: "assistant", message: { id: "msg_1", role: "assistant", content }, parent_tool_use_id: parent ?? null });
const user = (content: unknown[] | string, parent?: string): string =>
  line({ type: "user", message: { role: "user", content }, parent_tool_use_id: parent ?? null });
const toolUse = (id: string, name: string, input: unknown): unknown => ({ type: "tool_use", id, name, input });
const toolResult = (id: string, content: string): unknown => ({ type: "tool_result", tool_use_id: id, content });
const result = (index: number): string =>
  line({
    type: "result",
    subtype: "success",
    is_error: false,
    result: `${THOUGHT} ${PATH_SEEN}`,
    result_index: index,
    usage: { input_tokens: 10, output_tokens: 5 },
    model_usage_since_last_result: { "claude-synthetic": { inputTokens: 10, outputTokens: 5 } },
  });

/** The recorded event kinds (the Milestone 3 re-plan), holding a prompt, a command, a path, a secret and an output. */
const FIXTURE = [
  line({ type: "system", subtype: "init", cwd: PATH_SEEN, session_id: "s-1", tools: ["Bash", "Read"] }),
  user(PROMPT),
  assistant([{ type: "text", text: `${THOUGHT} ${SECRET}` }]),
  assistant([toolUse("tu_1", "Bash", { command: COMMAND })]),
  user([toolResult("tu_1", `${OUTPUT} ${SECRET}`)]),
  line({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1 } }),
  assistant([toolUse("tu_2", "Read", { file_path: PATH_SEEN })], "tu_task"),
  user([toolResult("tu_2", OUTPUT)], "tu_task"),
  result(0),
  assistant([toolUse("tu_3", "Bash", { command: `${COMMAND} ${SECRET}` })]),
  result(1),
].join("");

/** Copilot's recorded shapes (`test/fixtures/copilot/success.jsonl`, C21), holding the same texts. */
const copilotLine = (type: string, data: unknown): string => line({ type, timestamp: "2026-12-04T11:40:00.000Z", data });
const copilotCall = (...idsAndNames: string[]): string => {
  const toolRequests = [];
  for (let i = 0; i + 1 < idsAndNames.length; i += 2) {
    toolRequests.push({ toolCallId: idsAndNames[i], name: idsAndNames[i + 1], arguments: { command: `${COMMAND} ${SECRET}` } });
  }
  return copilotLine("assistant.message", { messageId: "msg_1", content: `${THOUGHT} ${SECRET}`, toolRequests, turnId: "0" });
};
const COPILOT = [
  copilotLine("session.start", { sessionId: "s-1", cwd: PATH_SEEN }),
  copilotLine("user.message", { content: PROMPT }),
  copilotLine("assistant.turn_start", { turnId: "0" }),
  copilotLine("model.call_start", {}),
  copilotLine("model.call_finished", {}),
  copilotCall("tu_c1", "bash"),
  copilotLine("model.call_final_result", {}),
  copilotLine("tool.execution_complete", { toolCallId: "tu_c1", success: true, result: { content: `${OUTPUT} ${SECRET} ${PATH_SEEN}` } }),
  copilotLine("assistant.turn_end", { turnId: "0" }),
].join("");

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const AGO_17 = NOW - 17 * 60_000 - 5_000;

function peekOf(log: string | Buffer): string[] {
  return peekLines(Buffer.from(log), NOW, AGO_17);
}

function assertNoText(out: string): void {
  for (const s of [PROMPT, COMMAND, PATH_SEEN, SECRET, OUTPUT, THOUGHT, "synthetic", "greeting", "rm -rf", "tu_", "msg_1"]) {
    assert.equal(out.includes(s), false, `printed ${JSON.stringify(s)}`);
  }
}

describe("peekLines", () => {
  test("the age, then the last five events' type, subtype and tool name, newest first, and no byte of their text", () => {
    const lines = peekOf(FIXTURE);
    assert.deepEqual(lines, [
      "last line 17 min ago",
      "  result     success              index 1",
      "  assistant  tool_use Bash        (no result yet)",
      "  result     success              index 0",
      "  user       tool_result",
      "  assistant  tool_use Read",
    ]);
    assertNoText(lines.join("\n"));
  });

  test("a tool call with its result, and one without", () => {
    const withResult = peekOf(assistant([toolUse("a", "Bash", { command: COMMAND })]) + user([toolResult("a", OUTPUT)]));
    assert.deepEqual(withResult.slice(1), ["  user       tool_result", "  assistant  tool_use Bash"]);
    const without = peekOf(assistant([toolUse("a", "Bash", { command: COMMAND })]) + user([toolResult("b", OUTPUT)]));
    assert.deepEqual(without.slice(1), ["  user       tool_result", "  assistant  tool_use Bash        (no result yet)"]);
  });

  test("the system, rate-limit, text and prompt events print their kinds only", () => {
    const lines = peekOf(FIXTURE.split("\n").slice(0, 6).join("\n") + "\n");
    assert.deepEqual(lines.slice(1), [
      "  rate_limit_event",
      "  user       tool_result",
      "  assistant  tool_use Bash",
      "  assistant  text",
      "  user       text",
    ]);
    assertNoText(lines.join("\n"));
  });

  test("a half-written last line is skipped", () => {
    const half = assistant([toolUse("z", "Write", { file_path: PATH_SEEN })]).slice(0, 40);
    const lines = peekOf(FIXTURE + half);
    assert.equal(lines.some((l) => l.includes("Write")), false);
    assert.equal(lines[1], "  result     success              index 1");
  });

  test("an engine word that isn't a plain token prints as ?, never as itself", () => {
    const lines = peekOf(
      line({ type: `assistant ${SECRET}`, subtype: OUTPUT }) +
        line({ type: "system", subtype: PROMPT }) +
        assistant([toolUse("q", `mcp__${COMMAND}`, {})]) +
        line({ type: "result", subtype: "success", result_index: "1; rm -rf /" }),
    );
    assert.deepEqual(lines.slice(1), [
      "  result     success",
      "  assistant  tool_use ?           (no result yet)",
      "  system     ?",
      "  ?          ?",
    ]);
    assertNoText(lines.join("\n"));
  });

  test("a Copilot shell call with no tool.execution_complete prints its tool name and (no result yet), and no Copilot text", () => {
    const lines = peekOf(COPILOT + copilotLine("assistant.turn_start", { turnId: "1" }) + copilotCall("tu_c2", "bash"));
    assert.deepEqual(lines.slice(1), [
      "  assistant.message tool_use bash        (no result yet)",
      "  assistant.turn_start",
      "  assistant.turn_end",
      "  tool.execution_complete",
      "  model.call_final_result",
    ]);
    assertNoText(lines.join("\n"));
  });

  test("a Copilot shell call with its tool.execution_complete prints no marker, and no Copilot text", () => {
    const lines = peekOf(COPILOT);
    assert.deepEqual(lines.slice(1), [
      "  assistant.turn_end",
      "  tool.execution_complete",
      "  model.call_final_result",
      "  assistant.message tool_use bash",
      "  model.call_finished",
    ]);
    assertNoText(lines.join("\n"));
  });

  test("a Copilot message with several requests shows the first one with no result yet", () => {
    const lines = peekOf(
      copilotCall("a", "view", "b", "bash") + copilotLine("tool.execution_complete", { toolCallId: "a", success: true }),
    );
    assert.deepEqual(lines.slice(1), ["  tool.execution_complete", "  assistant.message tool_use bash        (no result yet)"]);
    const all = peekOf(
      copilotCall("a", "view", "b", "bash") +
        copilotLine("tool.execution_complete", { toolCallId: "b", success: true }) +
        copilotLine("tool.execution_complete", { toolCallId: "a", success: true }),
    );
    assert.equal(all[3], "  assistant.message tool_use view");
  });

  test("a log with no whole line prints only the age", () => {
    assert.deepEqual(peekOf(""), ["last line 17 min ago"]);
    assert.deepEqual(peekLines(Buffer.from(""), NOW, NOW + 60_000), ["last line 0 min ago"]);
  });
});

/** A live run's record and log: `pid` the runner's, `log` its log (none when undefined). */
function plantRun(f: Factory, id: string, o: { pid?: number; state?: string; log?: string | Buffer; json?: string } = {}): string {
  const dir = join(f.workspace, "runs", id);
  mkdirSync(dir, { recursive: true });
  const rec = { id, role: "builder", pid: o.pid ?? process.pid, state: o.state ?? "running", startedAt: new Date().toISOString() };
  writeFileSync(join(dir, "run.json"), o.json ?? JSON.stringify(rec));
  if (o.log !== undefined) {
    const log = join(dir, "log.jsonl");
    writeFileSync(log, o.log);
    const ago = new Date(Date.now() - 17 * 60_000 - 5_000);
    utimesSync(log, ago, ago);
  }
  return dir;
}

async function peek(f: Factory, argv: string[]): Promise<Ran> {
  const out = sink();
  const err = sink();
  const code = await factoryRun(argv, { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream });
  return { code, stdout: out.text(), stderr: err.text() };
}

function deadPid(): number {
  const pid = spawnSync("/usr/bin/true").pid;
  assert.ok(pid !== undefined && pid > 1 && !alive(pid));
  return pid;
}

describe("factory-run --peek", { skip: process.platform !== "darwin" }, () => {
  test("prints the run's age line and its last five events, and no byte of any text, command, path or output", async (t: TestContext) => {
    const f = factory(t);
    plantRun(f, "r0001", { log: FIXTURE });
    const r = await peek(f, ["--peek", "r0001"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, "");
    assert.deepEqual(r.stdout.split("\n"), [
      "run r0001 builder: last line 17 min ago",
      "  result     success              index 1",
      "  assistant  tool_use Bash        (no result yet)",
      "  result     success              index 0",
      "  user       tool_result",
      "  assistant  tool_use Read",
      "",
    ]);
    assertNoText(r.stdout);
  });

  test("a 1 MiB log is read from its last 256 KiB only: an event before that never appears", async (t: TestContext) => {
    const f = factory(t);
    const early = assistant([toolUse("e", "EarlyTool", {})]) + user([toolResult("e", OUTPUT)]);
    const late = assistant([toolUse("l", "LateTool", {})]);
    const filler = user([toolResult("f", "x".repeat(1024 * 1024 - early.length - late.length - 200))]);
    const log = early + filler + late;
    assert.ok(log.length >= 1024 * 1024 - 300 && log.length > PEEK_TAIL * 3);
    plantRun(f, "r0001", { log });
    const r = await peek(f, ["--peek", "r0001"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n"), [
      "run r0001 builder: last line 17 min ago",
      "  assistant  tool_use LateTool    (no result yet)",
      "",
    ]);
  });

  test("a run with no log yet says so", async (t: TestContext) => {
    const f = factory(t);
    plantRun(f, "r0001");
    const r = await peek(f, ["--peek", "r0001"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "run r0001 builder: no line yet\n");
  });

  test("refuses unknown-run, bad-run-record and run-not-live (a done run, a gone runner), as --stop does", async (t: TestContext) => {
    const f = factory(t);
    const unknown = await peek(f, ["--peek", "r0099"]);
    assert.equal(unknown.code, 65, unknown.stderr);
    assert.match(unknown.stderr, /^factory-run: unknown-run: /);
    plantRun(f, "r0001", { json: "{not json", log: FIXTURE });
    const bad = await peek(f, ["--peek", "r0001"]);
    assert.equal(bad.code, 65, bad.stderr);
    assert.match(bad.stderr, /^factory-run: bad-run-record: /);
    plantRun(f, "r0002", { json: JSON.stringify({ id: "r0003", role: "builder", pid: process.pid, state: "running" }) });
    const other = await peek(f, ["--peek", "r0002"]);
    assert.equal(other.code, 65, other.stderr);
    assert.match(other.stderr, /^factory-run: bad-run-record: /);
    plantRun(f, "r0004", { state: "done", log: FIXTURE });
    const done = await peek(f, ["--peek", "r0004"]);
    assert.equal(done.code, 65, done.stderr);
    assert.match(done.stderr, /^factory-run: run-not-live: run r0004 is done/);
    plantRun(f, "r0005", { pid: deadPid(), log: FIXTURE });
    const gone = await peek(f, ["--peek", "r0005"]);
    assert.equal(gone.code, 65, gone.stderr);
    assert.match(gone.stderr, /^factory-run: run-not-live: run r0005's runner, pid \d+, is gone/);
    for (const r of [unknown, bad, other, done, gone]) assert.equal(r.stdout, "");
  });

  test("an unverified runner refuses run-not-live, and the refusal never points at the log", async (t: TestContext) => {
    const f = factory(t);
    const rec = { id: "r0001", role: "builder", pid: process.pid, state: "running", startedAt: "not a time" };
    plantRun(f, "r0001", { json: JSON.stringify(rec), log: FIXTURE });
    const r = await peek(f, ["--peek", "r0001"]);
    assert.equal(r.code, 65, r.stderr);
    assert.equal(
      r.stderr,
      `factory-run: run-not-live: run r0001's pid ${process.pid} is alive and can't be shown to be its runner: the owner checks that process by hand, and its log is not read while the run may live\n`,
    );
    assert.equal(r.stdout, "");
  });

  test("a usage error names the usage line", async (t: TestContext) => {
    const f = factory(t);
    for (const argv of [["--peek", "x1"], ["--peek", "r0001", "--abandoned"], ["--peek", "r0001", "extra"]]) {
      const r = await peek(f, argv);
      assert.equal(r.code, 64, r.stderr);
      assert.match(r.stderr, /usage: factory-run --peek <run-id> \[--workspace <dir>\]/);
    }
  });
});

describe("parsePeekArgs", () => {
  test("--peek with --workspace, made absolute", () => {
    assert.deepEqual(parseFactoryRunArgs(["--peek", "r0007", "--workspace", "ws"], "/samples"), {
      peek: "r0007",
      workspace: "/samples/ws",
    });
  });
});

describe("the --steer pin (R161, until Task 28)", () => {
  test("factory-run --steer r0001 --message m.md is a usage error (64) naming --steer", async (t: TestContext) => {
    const f = factory(t);
    const r = await peek(f, ["--steer", "r0001", "--message", "m.md"]);
    assert.equal(r.code, 64, r.stderr);
    assert.match(r.stderr, /^factory-run: .*--steer/);
    assert.equal(r.stdout, "");
  });
});
