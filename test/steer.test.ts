import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { CHECK_ROLES } from "../src/config/resolve.ts";
import { BRIEF_PROMPT } from "../src/engines/engine.ts";
import { claudeEngine } from "../src/engines/claude.ts";
import { copilotEngine } from "../src/engines/copilot.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { withLock } from "../src/run/lock.ts";
import { factoryRun } from "../src/run/main.ts";
import type { RunIo } from "../src/run/main.ts";
import { BRIEF_LINE, checkSteer, framed, inputLine, relay, STEER_CAP, STEER_FRAME, STEER_MAX, steerableRun } from "../src/run/steer.ts";
import type { Relay } from "../src/run/steer.ts";
import { HEAD_BYTES, LINE_MAX } from "../src/run/worker.ts";
import { alive, factory, record, runDir, runIn, sink, until } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import type { FakeRecord } from "./helpers/fake-claude.ts";
import type { StandInClaude } from "./helpers/stand-in-claude.ts";
import { tempDir } from "./helpers/tmp.ts";

/* Steering (spec 5.6.4; S58, S59; calls 33–36, 46; 10.1 #17; R149, R160, R161; Review Focus 1). */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMMIT = { path: "work.txt", content: "w\n" };
const MESSAGE = "M2-T1, merged before your base, renamed exportNotes to writeExport.\n";
const LEAK = "The security reviewer found a gap in the export.\n";
const WRITER_ROLE = "---\nname: notes-writer\nkind: writer\nclearance: open\ncommits: false\n---\n\nYou write the notes.\n";
const HIDDEN_WRITER_ROLE = "---\nname: secret-writer\nkind: writer\nclearance: hidden\ncommits: false\n---\n\nYou write.\n";
const LIBRARY_KINDS: Record<string, string> = {
  "design-checker": "reviewer",
  "design-reviewer": "reviewer",
  "task-reviewer": "reviewer",
  "architecture-reviewer": "reviewer",
  "security-reviewer": "reviewer",
  "scenario-writer": "writer",
  verifier: "reviewer",
  "stand-in-builder": "builder",
  "final-reviewer": "reviewer",
};

/** A live run's record, this process its runner: a steerable builder's unless `more` says otherwise. */
function plantRun(f: Factory, id: string, more: Record<string, unknown> = {}, json?: string): string {
  const dir = runDir(f, id);
  mkdirSync(dir, { recursive: true });
  const rec = {
    id,
    role: "builder",
    kind: "builder",
    clearance: "open",
    steerable: true,
    base: f.git("rev-parse", "main").trim(),
    pid: process.pid,
    state: "running",
    startedAt: new Date().toISOString(),
    ...more,
  };
  writeFileSync(join(dir, "run.json"), json ?? JSON.stringify(rec));
  return dir;
}

/** `factory-run <argv>` in this process, from the workspace; the tool waits `waitMs` for a mark. */
async function steer(f: Factory, argv: string[], io: Partial<RunIo> = {}): Promise<Ran> {
  const out = sink();
  const err = sink();
  const code = await factoryRun(argv, { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream, steerWaitMs: 100, ...io });
  return { code, stdout: out.text(), stderr: err.text() };
}

function message(f: Factory, text: string | Buffer, name = "steer.md"): string {
  const file = join(f.workspace, "briefs", name);
  writeFileSync(file, text);
  return file;
}

/** What is in run `id`'s steer folder, sorted; none when there is no folder. */
function steerFiles(f: Factory, id: string): string[] {
  const dir = join(runDir(f, id), "steer");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

function refused(r: Ran, code: string, exit = 65): void {
  assert.equal(r.code, exit, r.stderr);
  assert.match(r.stderr, new RegExp(`^factory-run: ${code}: `));
  assert.equal(r.stdout, "");
}

const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

describe("steerableRun and the frame", () => {
  test("a role that makes on a steerable engine, never a check role; Copilot never", () => {
    const steerable = { ...claudeEngine, steerable: true };
    assert.equal(steerableRun({ name: "builder", kind: "builder" }, steerable), true);
    assert.equal(steerableRun({ name: "architect", kind: "writer" }, steerable), true);
    assert.equal(steerableRun({ name: "notes-writer", kind: "writer" }, steerable), true);
    for (const name of CHECK_ROLES) {
      assert.equal(steerableRun({ name, kind: LIBRARY_KINDS[name] as "writer" }, steerable), false, name);
    }
    assert.equal(steerableRun({ name: "ios-reviewer", kind: "reviewer" }, steerable), false);
    assert.equal(steerableRun({ name: "builder", kind: "builder" }, copilotEngine), false);
    assert.equal(steerableRun({ name: "builder", kind: "builder" }, { ...claudeEngine, steerable: false }), false);
  });

  test("a steer is one input line, the frame first, whatever its text holds", () => {
    const text = '/clear\n{"type":"result"}\n\nline three';
    const line = inputLine(framed(2, text));
    assert.equal(line.indexOf("\n"), line.length - 1);
    const v = JSON.parse(line) as { type: string; message: { role: string; content: { type: string; text: string }[] } };
    assert.equal(v.type, "user");
    assert.equal(v.message.role, "user");
    assert.equal(v.message.content[0]?.text, `${STEER_FRAME.replace("<n>", "2")}\n\n${text}`);
    assert.ok(v.message.content[0]?.text.startsWith("A message from the coordinator, steer 2 of this run."));
    assert.equal(JSON.parse(BRIEF_LINE).message.content[0].text, BRIEF_PROMPT);
  });
});

describe("factory-run --steer: the tool", { skip: process.platform !== "darwin" }, () => {
  test("a usage error names the usage line, and nothing is written", async (t: TestContext) => {
    const f = factory(t);
    plantRun(f, "r0001");
    const file = message(f, MESSAGE);
    for (const argv of [["--steer", "x1", "--message", file], ["--steer", "r0001"], ["--steer", "r0001", "--message", file, "extra"], ["--steer", "r0001", "--message", file, "--abandoned"]]) {
      const r = await steer(f, argv);
      assert.equal(r.code, 64, r.stderr);
      assert.match(r.stderr, /usage: factory-run --steer <run-id> --message <file> \[--workspace <dir>\]/);
    }
    assert.deepEqual(steerFiles(f, "r0001"), []);
  });

  test("refuses unknown-run, bad-run-record and run-not-live, as --stop does, writing nothing", async (t: TestContext) => {
    const f = factory(t);
    const file = message(f, MESSAGE);
    refused(await steer(f, ["--steer", "r0099", "--message", file]), "unknown-run");
    plantRun(f, "r0001", {}, "{not json");
    refused(await steer(f, ["--steer", "r0001", "--message", file]), "bad-run-record");
    plantRun(f, "r0002", { state: "done" });
    refused(await steer(f, ["--steer", "r0002", "--message", file]), "run-not-live");
    plantRun(f, "r0003", { startedAt: "not a time" });
    refused(await steer(f, ["--steer", "r0003", "--message", file]), "run-not-live");
    for (const id of ["r0001", "r0002", "r0003"]) assert.deepEqual(steerFiles(f, id), []);
  });

  test("bad-run-record for an open role's base that is not a commit id, before any git call", async (t: TestContext) => {
    const f = factory(t);
    const file = message(f, MESSAGE);
    for (const [id, base] of [["r0001", "main"], ["r0002", "--output=x"], ["r0003", 7]] as const) {
      plantRun(f, id, { base });
      const r = await steer(f, ["--steer", id, "--message", file]);
      refused(r, "bad-run-record");
      assert.match(r.stderr, /base/);
      assert.deepEqual(steerFiles(f, id), []);
    }
    plantRun(f, "r0004", { base: undefined });
    assert.equal((await steer(f, ["--steer", "r0004", "--message", file])).code, 0);
  });

  test("steer-role for every check role, live and on a steerable engine; none for the builder, the architect and a custom writer", async (t: TestContext) => {
    const f = factory(t);
    const file = message(f, MESSAGE);
    let n = 0;
    for (const role of CHECK_ROLES) {
      const id = `r${String(++n).padStart(4, "0")}`;
      plantRun(f, id, { role, kind: LIBRARY_KINDS[role], clearance: "open" });
      refused(await steer(f, ["--steer", id, "--message", file]), "steer-role");
      assert.deepEqual(steerFiles(f, id), [], role);
    }
    for (const [role, kind] of [["builder", "builder"], ["architect", "writer"], ["notes-writer", "writer"]]) {
      const id = `r${String(++n).padStart(4, "0")}`;
      plantRun(f, id, { role, kind });
      const r = await steer(f, ["--steer", id, "--message", file]);
      assert.equal(r.code, 0, `${role}: ${r.stderr}`);
      assert.equal(r.stdout, `run ${id}: steer 1 waiting\n`);
      assert.deepEqual(steerFiles(f, id), ["1.md"]);
    }
  });

  test("steer-engine for a run not started steerable", async (t: TestContext) => {
    const f = factory(t);
    plantRun(f, "r0001", { steerable: undefined });
    refused(await steer(f, ["--steer", "r0001", "--message", message(f, MESSAGE)]), "steer-engine");
    assert.deepEqual(steerFiles(f, "r0001"), []);
  });

  test("bad-steer for a link, a folder, a file that isn't UTF-8 and an empty one; a steer folder that is a link (R160)", async (t: TestContext) => {
    const f = factory(t);
    plantRun(f, "r0001");
    const real = message(f, MESSAGE, "real.md");
    const link = join(f.workspace, "briefs/link.md");
    symlinkSync(real, link);
    const folder = join(f.workspace, "briefs/folder.md");
    mkdirSync(folder);
    for (const file of [link, folder, message(f, Buffer.from([0x66, 0xff, 0xfe, 0x0a]), "latin.md"), message(f, "", "empty.md")]) {
      refused(await steer(f, ["--steer", "r0001", "--message", file]), "bad-steer");
    }
    assert.deepEqual(steerFiles(f, "r0001"), []);
    const elsewhere = tempDir(t);
    plantRun(f, "r0002");
    symlinkSync(elsewhere, join(runDir(f, "r0002"), "steer"));
    refused(await steer(f, ["--steer", "r0002", "--message", real]), "bad-steer");
    assert.deepEqual(readdirSync(elsewhere), []);
  });

  test("steer-too-long at 4,001 bytes and not at 4,000", async (t: TestContext) => {
    const f = factory(t);
    plantRun(f, "r0001");
    refused(await steer(f, ["--steer", "r0001", "--message", message(f, "x".repeat(STEER_MAX + 1))]), "steer-too-long");
    assert.deepEqual(steerFiles(f, "r0001"), []);
    const ok = await steer(f, ["--steer", "r0001", "--message", message(f, "x".repeat(STEER_MAX))]);
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(readFileSync(join(runDir(f, "r0001"), "steer/1.md"), "utf8"), "x".repeat(STEER_MAX));
  });

  test("steer-too-long reads no more than 4,001 bytes, a cut character no bad-steer (final fix wave)", (t: TestContext) => {
    const dir = tempDir(t);
    const huge = join(dir, "huge.md");
    writeFileSync(huge, "x");
    truncateSync(huge, 3 * 1024 ** 3);
    assert.throws(() => checkSteer({ file: huge, open: false, set: undefined, had: 0 }), (e: unknown) => e instanceof FactoryError && e.code === "steer-too-long");
    const cut = join(dir, "cut.md");
    writeFileSync(cut, `${"x".repeat(STEER_MAX)}\u00e9`);
    assert.throws(() => checkSteer({ file: cut, open: false, set: undefined, had: 0 }), (e: unknown) => e instanceof FactoryError && e.code === "steer-too-long");
  });

  test("steer-leak for an open role, and not for a hidden one", async (t: TestContext) => {
    const f = factory(t);
    plantRun(f, "r0001");
    const file = message(f, LEAK);
    const r = await steer(f, ["--steer", "r0001", "--message", file]);
    refused(r, "steer-leak");
    assert.match(r.stderr, /phrase at line 1/);
    assert.equal(r.stderr.includes("security reviewer"), false);
    assert.deepEqual(steerFiles(f, "r0001"), []);
    plantRun(f, "r0002", { role: "secret-writer", kind: "writer", clearance: "hidden" });
    const hidden = await steer(f, ["--steer", "r0002", "--message", file]);
    assert.equal(hidden.code, 0, hidden.stderr);
    assert.deepEqual(steerFiles(f, "r0002"), ["1.md"]);
  });

  test("steer-cap at the fourth, a refused steer counted; run.json never written", async (t: TestContext) => {
    const f = factory(t);
    const dir = plantRun(f, "r0001");
    const before = readFileSync(join(dir, "run.json"));
    const mtime = statSync(join(dir, "run.json")).mtimeMs;
    for (let n = 1; n <= STEER_CAP; n++) {
      const r = await steer(f, ["--steer", "r0001", "--message", message(f, `${n}: ${MESSAGE}`)]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, `run r0001: steer ${n} waiting\n`);
      if (n === 2) writeFileSync(join(dir, "steer/2.refused"), "steer-leak\n");
    }
    refused(await steer(f, ["--steer", "r0001", "--message", message(f, MESSAGE)]), "steer-cap");
    assert.deepEqual(steerFiles(f, "r0001"), ["1.md", "2.md", "2.refused", "3.md"]);
    assert.deepEqual(readFileSync(join(dir, "run.json")), before);
    assert.equal(statSync(join(dir, "run.json")).mtimeMs, mtime);
  });

  test("the file is written under the runs' lock: a lock held past the wait is lock-busy, and nothing is written", async (t: TestContext) => {
    const f = factory(t);
    plantRun(f, "r0001");
    const file = message(f, MESSAGE);
    const runs = join(f.workspace, "runs");
    const r = await new Promise<Ran>((done, fail) => {
      withLock(runs, () => {
        // The tool runs to its lock synchronously, then gives up there.
        steer(f, ["--steer", "r0001", "--message", file], { lockWaitMs: 200 }).then(done, fail);
      });
    });
    refused(r, "lock-busy", 75);
    assert.deepEqual(steerFiles(f, "r0001"), []);
  });

  test("two steers at once never take one number, each file whole", async (t: TestContext) => {
    const f = factory(t);
    const dir = plantRun(f, "r0001");
    const a = message(f, `A ${"a".repeat(3000)}\n`, "a.md");
    const b = message(f, `B ${"b".repeat(3000)}\n`, "b.md");
    const tool = (file: string): Promise<{ code: number | null; stdout: string }> =>
      new Promise((done) => {
        const child = spawn(join(root, "bin/factory-run"), ["--steer", "r0001", "--message", file], { cwd: f.workspace, env: f.env, stdio: "pipe" });
        let stdout = "";
        child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
        child.once("close", (code) => done({ code, stdout }));
      });
    const both = Promise.all([tool(a), tool(b)]);
    await until(() => existsSync(join(dir, "steer/1.md")) && existsSync(join(dir, "steer/2.md")));
    writeFileSync(join(dir, "steer/1.sent"), "");
    writeFileSync(join(dir, "steer/2.sent"), "");
    const [ra, rb] = await both;
    assert.deepEqual([ra.code, rb.code], [0, 0]);
    assert.deepEqual([ra.stdout, rb.stdout].sort(), ["run r0001: steer 1 sent\n", "run r0001: steer 2 sent\n"]);
    const texts = [readFileSync(join(dir, "steer/1.md"), "utf8"), readFileSync(join(dir, "steer/2.md"), "utf8")].sort();
    assert.deepEqual(texts, [readFileSync(a, "utf8"), readFileSync(b, "utf8")]);
    assert.deepEqual(steerFiles(f, "r0001"), ["1.md", "1.sent", "2.md", "2.sent"]);
  });

  test("the wait's outcomes from the runner's marks: sent, late, refused with its code, none; the runs' lock free while it waits", async (t: TestContext) => {
    const f = factory(t);
    const dir = plantRun(f, "r0001");
    const runs = join(f.workspace, "runs");
    const outcome = async (n: number, mark: string | undefined): Promise<Ran> => {
      const going = steer(f, ["--steer", "r0001", "--message", message(f, `${n} ${MESSAGE}`)], { steerWaitMs: mark === undefined ? 200 : 10_000 });
      await until(() => existsSync(join(dir, `steer/${n}.md`)));
      // The wait holds no lock: another taker gets it at once.
      assert.equal(withLock(runs, () => "taken", 0), "taken");
      if (mark !== undefined) writeFileSync(join(dir, `steer/${n}.${mark}`), mark === "refused" ? "steer-leak\n" : "");
      return going;
    };
    const sent = await outcome(1, "sent");
    assert.equal(sent.code, 0, sent.stderr);
    assert.equal(sent.stdout, "run r0001: steer 1 sent\n");
    refused(await outcome(2, "late"), "steer-late");
    refused(await outcome(3, "refused"), "steer-leak");
    const dir2 = plantRun(f, "r0002");
    const none = await steer(f, ["--steer", "r0002", "--message", message(f, MESSAGE)], { steerWaitMs: 200 });
    assert.equal(none.code, 0, none.stderr);
    assert.equal(none.stdout, "run r0002: steer 1 waiting\n");
    assert.deepEqual(readdirSync(join(dir2, "steer")), ["1.md"]);
  });
});

/** A builder factory whose stand-in records its input; `go` lets it end, `after` lets it exit once its input has ended. */
function steered(t: TestContext, b: StandInClaude = {}, o: { afterInput?: boolean } = {}): { f: Factory; go: string; after: string } {
  const gate = tempDir(t);
  const go = join(gate, "go");
  const after = join(gate, "after");
  t.after(() => {
    mkdirSync(gate, { recursive: true });
    writeFileSync(go, "");
    writeFileSync(after, "");
  });
  const behavior: StandInClaude = { commit: COMMIT, recordStdin: true, waitFor: go, ...(o.afterInput === true ? { afterInput: after } : {}), ...b };
  const f = factory(t, behavior);
  return { f, go, after };
}

interface Stdin {
  kind: string;
  lines: string[];
}

const stdinOf = (f: Factory, id: string): Stdin => JSON.parse(readFileSync(join(runDir(f, id), "output/stdin.json"), "utf8")) as Stdin;
const argvOf = (f: Factory, id: string): string[] =>
  (JSON.parse(readFileSync(join(runDir(f, id), "output/fake-record.json"), "utf8")) as FakeRecord).argv;

async function started(f: Factory, id: string): Promise<void> {
  await until(() => existsSync(join(f.clone(id), ".factory-output/fake-record.json")));
}

/** A real result line's start (Claude Code 2.1.3xx): `type` comes thousands of bytes in. */
const LATE_TYPE_RESULT = JSON.stringify({
  duration_api_ms: 24040,
  stop_reason: "end_turn",
  session_id: "0f4e-stand-in",
  total_cost_usd: 0.5,
  result: "Done. ".repeat(600),
  subtype: "success",
  is_error: false,
  type: "result",
  duration_ms: 25000,
});

/** A relay on a pipe that nothing reads, with no timer look before the test's own lines. */
function quietRelay(t: TestContext): { r: Relay; stdin: PassThrough; dir: string; written: () => string } {
  const runDir = tempDir(t);
  const dir = join(runDir, "steer");
  mkdirSync(dir);
  const stdin = new PassThrough();
  const chunks: Buffer[] = [];
  stdin.on("data", (c: Buffer) => chunks.push(c));
  const r = relay({ runDir, id: "r0001", stdin, open: false, set: undefined, note: () => undefined, everyMs: 3_600_000 });
  t.after(() => r.close());
  return { r, stdin, dir, written: () => Buffer.concat(chunks).toString("utf8") };
}

const headOf = (line: string): string => Buffer.from(line).subarray(0, HEAD_BYTES).toString("utf8");
const nextTick = (): Promise<void> => new Promise((done) => setImmediate(done));

describe("the relay's result check", () => {
  test("a whole result line whose type comes past the head ends the input when no steer waits", async (t: TestContext) => {
    assert.ok(LATE_TYPE_RESULT.indexOf('"type":"result"') > HEAD_BYTES);
    const { r, stdin } = quietRelay(t);
    r.line(LATE_TYPE_RESULT, headOf(LATE_TYPE_RESULT));
    await nextTick();
    assert.equal(stdin.writableEnded, true);
  });

  test("the same line with a steer already waiting sends it, marks it sent and keeps the input open", async (t: TestContext) => {
    const { r, stdin, dir, written } = quietRelay(t);
    writeFileSync(join(dir, "1.md"), "Use writeExport.\n");
    r.line(LATE_TYPE_RESULT, headOf(LATE_TYPE_RESULT));
    await nextTick();
    assert.equal(stdin.writableEnded, false);
    assert.equal(written(), BRIEF_LINE + inputLine(framed(1, "Use writeExport.\n")));
    assert.ok(existsSync(join(dir, "1.sent")));
    assert.deepEqual(r.steers().map((s) => [s.n, s.outcome]), [[1, "sent"]]);
  });

  test("a type of result only nested in an object or a string never ends the input", async (t: TestContext) => {
    const { r, stdin } = quietRelay(t);
    const nested = [
      JSON.stringify({ duration_api_ms: 1, payload: { type: "result" }, type: "assistant" }),
      JSON.stringify({ note: '"type":"result"', type: "user" }),
      JSON.stringify([{ type: "result" }]),
      '{"type":"result"',
    ];
    for (const line of nested) r.line(line, headOf(line));
    await nextTick();
    assert.equal(stdin.writableEnded, false);
  });

  test("a line too long to read whole is judged by its head: a result only when it starts with its type", async (t: TestContext) => {
    const late = quietRelay(t);
    late.r.line(undefined, headOf(LATE_TYPE_RESULT));
    await nextTick();
    assert.equal(late.stdin.writableEnded, false, "a long result line in another order falls back to the time cap");
    const first = quietRelay(t);
    first.r.line(undefined, '{"type":"result","subtype":"success","is_error":false,"result":"xx');
    await nextTick();
    assert.equal(first.stdin.writableEnded, true);
  });
});

describe("the runner's relay", { skip: process.platform !== "darwin" }, () => {
  test("a builder takes its prompt on its input: --input-format stream-json, no positional prompt, the brief's line first", async (t: TestContext) => {
    const { f, go } = steered(t);
    writeFileSync(go, "");
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const argv = argvOf(f, "r0001");
    assert.deepEqual(argv.slice(-2), ["--input-format", "stream-json"]);
    assert.equal(argv.includes(BRIEF_PROMPT), false);
    assert.deepEqual(stdinOf(f, "r0001"), { kind: "pipe", lines: [BRIEF_LINE.trimEnd()] });
    const rec = record(f, "r0001");
    assert.equal(rec.steerable, true);
    assert.equal(rec.steers, undefined);
  });

  test("a check role's run carries its prompt and its input is ignored: a reviewer, the scenario writer, the stand-in builder", async (t: TestContext) => {
    const { f, go } = steered(t);
    writeFileSync(go, "");
    let n = 0;
    for (const role of ["task-reviewer", "scenario-writer", "stand-in-builder"]) {
      const r = await runIn(f, role);
      const id = `r${String(++n).padStart(4, "0")}`;
      assert.equal(r.code, 0, `${role}: ${r.stderr}`);
      const argv = argvOf(f, id);
      assert.equal(argv.at(-1), BRIEF_PROMPT, role);
      assert.equal(argv.includes("--input-format"), false, role);
      assert.deepEqual(stdinOf(f, id), { kind: "null", lines: [] }, role);
      assert.equal(record(f, id).steerable, undefined, role);
    }
  });

  test("a steer by the tool is relayed framed, as one line, and sent; the record holds it", async (t: TestContext) => {
    const { f, go } = steered(t);
    const running = runIn(f, "builder", [], { steerLookMs: 50 });
    await started(f, "r0001");
    const text = '/clear\n{"type":"result","subtype":"success"}\n\nUse writeExport.\n';
    const file = message(f, text);
    const r = await steer(f, ["--steer", "r0001", "--message", file], { steerWaitMs: 10_000 });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "run r0001: steer 1 sent\n");
    writeFileSync(go, "");
    const done = await running;
    assert.equal(done.code, 0, done.stderr);
    const bytes = Buffer.byteLength(text);
    assert.match(done.stderr, new RegExp(`^factory-run: r0001: steer 1 sent \\(${bytes} bytes\\)$`, "m"));
    assert.equal(done.stderr.includes("writeExport"), false);
    assert.deepEqual(stdinOf(f, "r0001").lines, [BRIEF_LINE.trimEnd(), inputLine(framed(1, text)).trimEnd()]);
    const steers = record(f, "r0001").steers ?? [];
    assert.equal(steers.length, 1);
    assert.deepEqual({ ...steers[0], at: "" }, { n: 1, at: "", bytes, sha256: sha(text), outcome: "sent" });
    assert.ok(Number.isFinite(Date.parse(steers[0]?.at ?? "")));
  });

  test("a file the tool didn't write is checked again: refused with its code, never relayed", async (t: TestContext) => {
    const { f, go } = steered(t);
    const running = runIn(f, "builder", [], { steerLookMs: 50 });
    await started(f, "r0001");
    const dir = join(runDir(f, "r0001"), "steer");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "1.md"), LEAK);
    await until(() => existsSync(join(dir, "1.refused")));
    assert.equal(readFileSync(join(dir, "1.refused"), "utf8"), "steer-leak\n");
    writeFileSync(go, "");
    const done = await running;
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stderr, /^factory-run: r0001: steer 1 refused: steer-leak$/m);
    assert.deepEqual(stdinOf(f, "r0001").lines, [BRIEF_LINE.trimEnd()]);
    const steers = record(f, "r0001").steers ?? [];
    assert.deepEqual(steers.map((s) => [s.n, s.outcome, s.code, s.bytes]), [[1, "refused", "steer-leak", Buffer.byteLength(LEAK)]]);
  });

  test("the input ends at a result with nothing waiting; a steer after it is late", async (t: TestContext) => {
    const { f, go, after } = steered(t, { inputEnded: true }, { afterInput: true });
    writeFileSync(go, "");
    const running = runIn(f, "builder", [], { steerLookMs: 50 });
    await until(() => existsSync(join(f.clone("r0001"), ".factory-output/input-ended")));
    const r = await steer(f, ["--steer", "r0001", "--message", message(f, MESSAGE)], { steerWaitMs: 10_000 });
    refused(r, "steer-late");
    writeFileSync(after, "");
    const done = await running;
    assert.equal(done.code, 0, done.stderr);
    assert.deepEqual(stdinOf(f, "r0001").lines, [BRIEF_LINE.trimEnd()]);
    assert.deepEqual((record(f, "r0001").steers ?? []).map((s) => [s.n, s.outcome]), [[1, "late"]]);
  });

  test("a builder whose result line puts its type past the head ends by itself, done", { timeout: 60_000 }, async (t: TestContext) => {
    const { f, go } = steered(t, { resultTypeLast: true });
    writeFileSync(go, "");
    const r = await runIn(f, "builder", [], { steerLookMs: 50 });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").state, "done");
    const last = readFileSync(join(runDir(f, "r0001"), "log.jsonl"), "utf8").trimEnd().split("\n").at(-1) ?? "";
    assert.ok(last.indexOf('"type":"result"') > HEAD_BYTES, "the stand-in's result line puts its type past the head");
  });

  test("a result line over 1 MiB still ends the input", async (t: TestContext) => {
    const { f, go } = steered(t, { result: { result: "x".repeat(LINE_MAX + 10) } });
    writeFileSync(go, "");
    const r = await runIn(f, "builder", [], { steerLookMs: 50 });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(stdinOf(f, "r0001").lines, [BRIEF_LINE.trimEnd()]);
  });

  test("a steer the relay never reached is unsent in the record", async (t: TestContext) => {
    const { f, go } = steered(t, { result: null });
    const running = runIn(f, "builder", [], { steerLookMs: 600_000 });
    await started(f, "r0001");
    const dir = join(runDir(f, "r0001"), "steer");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "1.md"), MESSAGE);
    writeFileSync(go, "");
    await running;
    assert.deepEqual(
      (record(f, "r0001").steers ?? []).map((s) => [s.n, s.outcome, s.bytes, s.sha256]),
      [[1, "unsent", Buffer.byteLength(MESSAGE), sha(MESSAGE)]],
    );
    assert.deepEqual(readdirSync(dir), ["1.md"]);
  });

  test("a --stop during the tool's wait and the relay's look ends the run within its grace (Review Focus 1)", async (t: TestContext) => {
    const { f } = steered(t);
    const child = spawn(join(root, "bin/factory-run"), ["builder", "--brief", f.brief, "--base", "main"], { cwd: f.workspace, env: f.env, stdio: "pipe" });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const exited = new Promise<number | null>((done) => child.once("close", (code) => done(code)));
    await started(f, "r0001");
    const worker = JSON.parse(readFileSync(join(f.clone("r0001"), ".factory-output/fake-record.json"), "utf8")) as FakeRecord;
    t.after(() => {
      try {
        process.kill(-worker.pid, "SIGKILL");
      } catch {}
    });
    const going = steer(f, ["--steer", "r0001", "--message", message(f, MESSAGE)], { steerWaitMs: 6_000 });
    await until(() => existsSync(join(runDir(f, "r0001"), "steer/1.md")));
    assert.equal(withLock(join(f.workspace, "runs"), () => "taken", 0), "taken");
    const stopAt = Date.now();
    const stop = await steer(f, ["--stop", "r0001"]);
    assert.equal(stop.code, 0, stop.stderr);
    assert.equal(await exited, 4, stderr);
    assert.ok(Date.now() - stopAt < 12_000, `the run ended ${Date.now() - stopAt} ms after the stop`);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason], ["stopped", "SIGTERM"]);
    assert.equal(alive(worker.pid), false);
    const r = await going;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^run r0001: steer 1 (sent|waiting)\n$/);
  });
});
