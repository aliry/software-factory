import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { RateLimitReading } from "../src/engines/claude.ts";
import { layout } from "../src/lib/paths.ts";
import { factoryRun } from "../src/run/main.ts";
import {
  atRunEnd,
  exclusionFrom,
  needsReading,
  pastLine,
  readReserve,
  READING_ARGS,
  WorkerReadings,
  writeReserve,
} from "../src/run/reserve.ts";
import type { Exclusion, ReserveFile } from "../src/run/reserve.ts";
import { RUN_ID_FORM } from "../src/run/args.ts";
import type { RunRecord } from "../src/run/status.ts";
import { factory, record, runIn, sink, until, writeToken } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import type { CopilotBehavior, StandInRecord } from "./helpers/stand-in.ts";
import type { StandInAccount, StandInClaude } from "./helpers/stand-in-claude.ts";
import { tempDir } from "./helpers/tmp.ts";

/* Spec 5.6.7's move, reading and exclusions; 6.4; 10.1 #21; R176, R182, R189; Review Focus 7, 9, 10, 11. */

const MIN = 60_000;
const COMMIT = { path: "work.txt", content: "w\n" };
const C5_TABLE = ["engines.copilot.models.sonnet: claude-sonnet-5.5", "engines.copilot.models.opus: claude-opus-5.5"];
const OWNER: StandInAccount = { email: "owner@example.invalid", orgId: "org-owner-0001", token: "sk-ant-oat-owner-secret" };

/** A reading: the five-hour and weekly windows' utilization, resets two hours and a day ahead. */
function reading(five: number, seven = 0.1, o: { status?: string; fiveStatus?: string; resetsAt?: number } = {}): RateLimitReading {
  const reset = o.resetsAt ?? Math.floor(Date.now() / 1000) + 2 * 3600;
  return {
    status: o.status ?? "allowed",
    fiveHour: { utilization: five, resetsAt: reset, status: o.fiveStatus ?? "allowed" },
    sevenDay: { utilization: seven, resetsAt: reset + 86_400, status: "allowed" },
  };
}

/** The `rate_limit_info` a stand-in prints for `r`. */
function info(r: RateLimitReading): object {
  const w = (x: RateLimitReading["fiveHour"]): object => ({ utilization: x.utilization, resetsAt: x.resetsAt, status: x.status });
  return { status: r.status, unifiedWindows: { five_hour: w(r.fiveHour), seven_day: w(r.sevenDay) } };
}

const ago = (minutes: number): string => new Date(Date.now() - minutes * MIN).toISOString();
const ahead = (ms: number): string => new Date(Date.now() + ms).toISOString();
const hhmm = (iso: string): string => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

type World = { f: Factory; runs: string; workersDir: string; calls: string };

/**
 * A factory whose builder is on Claude: the owner's profile (C5's table and `profile`), the
 * workers' Copilot token (unless `token` is false), the stand-in Claude (`claude`) and Copilot
 * (`copilot`) on a narrow `PATH`, and, with `workersDir`, the workers' Claude folder.
 */
function world(
  t: TestContext,
  o: {
    claude?: StandInClaude;
    copilot?: CopilotBehavior;
    profile?: string[];
    table?: string[];
    token?: boolean;
    workersDir?: boolean;
    noCommit?: boolean;
    /** Lines of the project's `factory.md`. */
    lines?: string[];
  } = {},
): World {
  const f = factory(t, { ...(o.noCommit === true ? {} : { commit: COMMIT }), ...o.claude }, { ...(o.lines ? { lines: o.lines } : {}) });
  f.env.PATH = `${f.bin}:/usr/bin:/bin`;
  const file = layout({ HOME: f.home }).profileFile;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `# Profile\n\n\`\`\`factory\n${[...(o.table ?? C5_TABLE), ...(o.profile ?? [])].join("\n")}\n\`\`\`\n`);
  if (o.token !== false) writeToken(f.home);
  installStandIn(t, "copilot", { commit: COMMIT, ...o.copilot }, f.bin);
  const workersDir = layout({ HOME: f.home }).workerClaudeDir;
  if (o.workersDir === true) mkdirSync(workersDir, { recursive: true });
  return { f, runs: join(f.workspace, "runs"), workersDir, calls: join(tempDir(t), "calls.jsonl") };
}

/** Writes `runs/reserve.json`: an empty shared file at 80%, with `over`. */
function seed(w: World, over: Partial<ReserveFile>): void {
  mkdirSync(w.runs, { recursive: true });
  const f: ReserveFile = { line: 80, sharing: "shared", loggedIn: [], exclusions: {}, roles: {}, ...over };
  writeFileSync(join(w.runs, "reserve.json"), `${JSON.stringify(f)}\n`);
}

/** Adds `b` to the stand-in `claude`'s behaviour, as installed. */
function behave(w: World, b: StandInClaude): void {
  const file = join(w.f.bin, "claude.behavior.json");
  const had = JSON.parse(readFileSync(file, "utf8")) as StandInClaude;
  writeFileSync(file, `${JSON.stringify({ ...had, ...b })}\n`);
}

const fileOf = (w: World): ReserveFile | undefined =>
  existsSync(join(w.runs, "reserve.json")) ? (JSON.parse(readFileSync(join(w.runs, "reserve.json"), "utf8")) as ReserveFile) : undefined;

/** The dry run's `reserve:` line. */
async function dryLine(w: World, extra: string[] = [], role = "builder"): Promise<{ line: string; r: Ran }> {
  const before = existsSync(join(w.runs, "reserve.json")) ? readFileSync(join(w.runs, "reserve.json"), "utf8") : undefined;
  const listing = existsSync(w.runs) ? readdirSync(w.runs).sort() : [];
  const r = await runIn(w.f, role, ["--dry-run", ...extra]);
  assert.equal(r.code, 0, r.stderr);
  const after = existsSync(join(w.runs, "reserve.json")) ? readFileSync(join(w.runs, "reserve.json"), "utf8") : undefined;
  assert.equal(after, before, "a dry run wrote runs/reserve.json");
  assert.deepEqual(existsSync(w.runs) ? readdirSync(w.runs).sort() : [], listing, "a dry run changed runs/");
  const line = r.stdout.split("\n").find((l) => l.startsWith("reserve: ")) ?? "";
  return { line, r };
}

const MOVE = "factory-run: r0001: the coordinator's Claude subscription is past its reserve";

describe("the line and the windows", () => {
  test("pastLine: 80% of either window moves, 79% stays, rejected moves whatever the use, unknown moves", () => {
    const now = Date.now();
    assert.equal(pastLine(reading(0.8), 80, now), "five-hour");
    assert.equal(pastLine(reading(0.1, 0.8), 80, now), "weekly");
    assert.equal(pastLine(reading(0.79, 0.79), 80, now), undefined);
    // At the line in whole hundredths, as the briefing reads it: 0.57 * 100 is 56.99… in floating point.
    assert.equal(pastLine(reading(0.57), 57, now), "five-hour");
    assert.equal(pastLine(reading(0.1, 0.58), 58, now), "weekly");
    assert.equal(pastLine(reading(0.5699, 0.5699), 57, now), undefined);
    // The briefing floors digit by digit: 0.56995 and 0.569999999999 are 56, under 57; 0.57001 is past.
    assert.equal(pastLine(reading(0.56995, 0.56995), 57, now), undefined);
    assert.equal(pastLine(reading(0.569999999999, 0.569999999999), 57, now), undefined);
    assert.equal(pastLine(reading(0.1, 0.57001), 57, now), "weekly");
    assert.equal(pastLine(reading(1, 0.1), 100, now), "five-hour");
    assert.equal(pastLine(reading(0.99999, 0.1), 100, now), undefined);
    assert.equal(pastLine(reading(1e-7, 1e-7), 1, now), undefined);
    assert.equal(pastLine(reading(0.1, 0.1, { status: "rejected" }), 80, now), "rejected");
    assert.equal(pastLine(reading(0.1, 0.1, { fiveStatus: "rejected" }), 80, now), "rejected");
    assert.equal(pastLine(reading(0.35, 0.1, { status: "allowed_warning" }), 80, now), undefined);
    assert.equal(pastLine("unknown", 80, now), "unknown");
    assert.equal(pastLine(undefined, 80, now), "unknown");
  });

  test("a role on Claude moves to Copilot at five-hour 80%: record, stderr and runs/reserve.json", async (t) => {
    const w = world(t);
    const readAt = ago(1);
    seed(w, { reading: reading(0.8, 0.31), readAt, readFrom: "r0007" });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const rec = record(w.f, "r0001");
    assert.equal(rec.engine, "copilot");
    assert.equal(rec.model, "sonnet");
    assert.equal(rec.effort, "high");
    assert.deepEqual(rec.reserve, { from: "claude", reason: "five-hour", windows: { fiveHour: 80, sevenDay: 31 }, readAt });
    assert.ok(r.stderr.includes(`${MOVE} (five-hour 80%, at 80%): builder runs on copilot (sonnet at high)\n`), r.stderr);
    const file = fileOf(w);
    assert.deepEqual(file?.roles.builder, { engine: "copilot" });
    assert.deepEqual(file?.loggedIn, ["copilot"]);
    assert.equal(file?.readAt, readAt, "a fresh reading on file is kept");
  });

  test("the dry run's lines: past by either window or rejected, under at 79% or allowed_warning, unknown", async (t) => {
    const w = world(t);
    const cases: [RateLimitReading | "unknown", string][] = [
      [reading(0.84, 0.31), "reserve: past (five-hour 84%, weekly 31%, at 80%; read 1 min ago): from claude to copilot (sonnet at high)"],
      [reading(0.1, 0.8), "reserve: past (five-hour 10%, weekly 80%, at 80%; read 1 min ago): from claude to copilot (sonnet at high)"],
      [reading(0.79, 0.31), "reserve: under (five-hour 79%, weekly 31%, at 80%; read 1 min ago): alternative copilot"],
      [
        reading(0.1, 0.1, { status: "rejected" }),
        "reserve: past (rejected, five-hour 10%, weekly 10%, at 80%; read 1 min ago): from claude to copilot (sonnet at high)",
      ],
      [
        reading(0.35, 0.1, { status: "allowed_warning" }),
        "reserve: under (five-hour 35%, weekly 10%, at 80%; read 1 min ago): alternative copilot",
      ],
      ["unknown", "reserve: unknown (reading failed 1 min ago): from claude to copilot"],
    ];
    for (const [got, want] of cases) {
      seed(w, { reading: got, readAt: ago(1.2) });
      const { line, r } = await dryLine(w);
      assert.equal(line, want);
      const moved = !want.includes("under");
      assert.ok(r.stdout.includes(`\nengine: ${moved ? "copilot" : "claude"}\n`), r.stdout);
    }
  });

  test("the dry run says stale for an old reading, off at off, not shared at separate", async (t) => {
    const w = world(t);
    seed(w, { reading: reading(0.64, 0.31), readAt: ago(14.5) });
    assert.equal((await dryLine(w)).line, "reserve: stale (a start would take a reading; five-hour 64% read 14 min ago)");
    const gone = Math.floor(Date.now() / 1000) - 60;
    seed(w, { reading: reading(0.64, 0.31, { resetsAt: gone }), readAt: ago(2) });
    assert.ok((await dryLine(w)).line.startsWith("reserve: stale (a start would take a reading;"));

    const off = world(t, { profile: ["reserve.at: off"] });
    assert.equal((await dryLine(off)).line, "reserve: off");
    const separate = world(t, { profile: ["engines.claude.account: separate"] });
    assert.equal((await dryLine(separate)).line, "reserve: not shared");
  });
});

describe("no alternative", () => {
  test("each engine's first failed test, in the dry run and the role's verdict on file", async (t) => {
    const fresh = { reading: reading(0.9), readAt: ago(1) };
    const past = "reserve: past (five-hour 90%, weekly 10%, at 80%; read 1 min ago): no alternative";

    const noToken = world(t, { token: false });
    seed(noToken, fresh);
    assert.equal((await dryLine(noToken)).line, `${past} (copilot: no login)`);
    const r = await runIn(noToken.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(noToken.f, "r0001").engine, "claude");
    assert.equal(record(noToken.f, "r0001").reserve, undefined);
    assert.deepEqual(fileOf(noToken)?.roles.builder, { failed: { copilot: { test: "login" } } });

    const unmapped = world(t, { table: [] });
    seed(unmapped, fresh);
    assert.equal((await dryLine(unmapped)).line, `${past} (copilot: roles.builder.model (defaults) isn't in its table)`);
    assert.equal((await runIn(unmapped.f, "builder")).code, 0);
    assert.deepEqual(fileOf(unmapped)?.roles.builder, {
      failed: { copilot: { test: "model", key: "roles.builder.model", source: "defaults" } },
    });

    const budget = world(t, { profile: ["roles.builder.run-budget: 4000000 tokens"] });
    seed(budget, fresh);
    assert.equal(
      (await dryLine(budget)).line,
      `${past} (copilot: roles.builder.run-budget = 4000000 tokens (profile) isn't metered there)`,
    );

    const only = world(t, { profile: ["reserve.engines: claude"] });
    seed(only, fresh);
    assert.equal((await dryLine(only)).line, `${past} (reserve.engines names no other engine)`);

    const under = world(t, { token: false });
    seed(under, { reading: reading(0.2), readAt: ago(1) });
    assert.equal(
      (await dryLine(under)).line,
      "reserve: under (five-hour 20%, weekly 10%, at 80%; read 1 min ago): no alternative (copilot: no login)",
    );
  });

  test("a budget only from engines.claude.run-budget doesn't follow the move: budget: none on copilot", async (t) => {
    const w = world(t, { profile: ["engines.claude.run-budget: 5000000 tokens"] });
    seed(w, { reading: reading(0.9), readAt: ago(1) });
    assert.equal(
      (await dryLine(w)).line,
      "reserve: past (five-hour 90%, weekly 10%, at 80%; read 1 min ago): from claude to copilot (sonnet at high; budget: none on copilot)",
    );
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stderr.includes(`${MOVE} (five-hour 90%, at 80%): builder runs on copilot (sonnet at high); budget: none on copilot\n`), r.stderr);
    assert.equal(record(w.f, "r0001").budget, undefined);
  });
});

describe("test 4: the exclusions", () => {
  test("an exclusion on file holds the run on Claude until it ends, as said", async (t) => {
    const w = world(t);
    const fresh = { reading: reading(0.9), readAt: ago(1) };
    const past = "reserve: past (five-hour 90%, weekly 10%, at 80%; read 1 min ago): no alternative";
    const until = ahead(2 * 3600_000);
    for (const [code, said] of [["limit", "limit until"], ["login", "login refused until"], ["login-failed", "login failed until"]] as const) {
      seed(w, { ...fresh, exclusions: { copilot: { code, endedAt: ago(5), until } } });
      assert.equal((await dryLine(w)).line, `${past} (copilot: ${said} ${hhmm(until)})`);
    }
    seed(w, { ...fresh, exclusions: { copilot: { code: "limit", endedAt: ago(120), until: ago(1) } } });
    assert.ok((await dryLine(w)).line.endsWith("from claude to copilot (sonnet at high)"));
  });

  test("exclusionFrom: limit, login and login-failed, the later one kept, ran clears, other ends leave it", () => {
    const end = Date.now();
    const base: RunRecord = {
      id: "r0001",
      role: "builder",
      model: "sonnet",
      effort: "high",
      engine: "copilot",
      base: "0".repeat(40),
      branch: "factory/r0001",
      clone: "/nowhere",
      startedAt: new Date(end - 10 * MIN).toISOString(),
      endedAt: new Date(end).toISOString(),
      pid: 1,
      state: "failed",
      fetched: false,
      integrity: [],
    };
    const endedAt = new Date(end).toISOString();
    const at = (ms: number): string => new Date(end + ms).toISOString();
    const limit = (resetsAt?: string): RunRecord => ({ ...base, state: "stopped-limit", reason: "usage-limit", ...(resetsAt ? { resetsAt } : {}) });
    assert.deepEqual(exclusionFrom(limit(at(2 * 3600_000)), undefined), { code: "limit", endedAt, until: at(2 * 3600_000) });
    assert.deepEqual(exclusionFrom(limit(at(30_000)), undefined), { code: "limit", endedAt, until: at(60 * MIN) });
    assert.deepEqual(exclusionFrom(limit(), undefined), { code: "limit", endedAt, until: at(60 * MIN) });
    for (const reason of ["not-logged-in", "engine-logged-out"]) {
      assert.deepEqual(exclusionFrom({ ...base, reason }, undefined), { code: "login", endedAt, until: at(60 * MIN) });
    }
    assert.deepEqual(exclusionFrom({ ...base, reason: "engine-login-failed" }, undefined), { code: "login-failed", endedAt, until: at(10 * MIN) });
    const longer: Exclusion = { code: "limit", endedAt: at(-30 * MIN), until: at(3 * 3600_000) };
    assert.equal(exclusionFrom({ ...base, reason: "not-logged-in" }, longer), undefined, "a sooner one leaves the one on file");
    const done: RunRecord = { ...base, state: "done", reason: "success" };
    assert.deepEqual(exclusionFrom(done, { ...longer, endedAt: at(-20 * MIN) }), { code: "ran", endedAt });
    assert.equal(exclusionFrom(done, { ...longer, endedAt: at(-1 * MIN) }), undefined, "a done that started before leaves it");
    for (const reason of ["killed", "timeout", "no-result", "model-unavailable"]) {
      assert.equal(exclusionFrom({ ...base, reason }, longer), undefined, reason);
    }
    assert.equal(exclusionFrom({ ...base, state: "stopped", reason: "timeout" }, longer), undefined);
  });

  test("a moved run that ends spent: its record has reserve and stopped-limit; the next start stays on Claude", async (t) => {
    const w = world(t, { copilot: { events: "rate-limit" } });
    seed(w, { reading: reading(0.9), readAt: ago(1) });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 3, r.stderr);
    const rec = record(w.f, "r0001");
    assert.equal(rec.state, "stopped-limit");
    assert.equal(rec.engine, "copilot");
    assert.equal(rec.reserve?.reason, "five-hour");
    const ex = fileOf(w)?.exclusions.copilot;
    assert.equal(ex?.code, "limit");
    assert.ok(ex?.until !== undefined && Date.parse(ex.until) >= Date.parse(rec.endedAt ?? "") + 60 * MIN);
    const { line } = await dryLine(w);
    assert.ok(line.endsWith(`no alternative (copilot: limit until ${hhmm(ex.until)})`), line);
    const next = await runIn(w.f, "builder");
    assert.equal(next.code, 0, next.stderr);
    assert.equal(record(w.f, "r0002").engine, "claude");
  });

  test("a moved run whose login failed excludes Copilot for 10 minutes", async (t) => {
    const w = world(t, { copilot: { login: { exit: 1 } } });
    seed(w, { reading: reading(0.9), readAt: ago(1) });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 1, r.stderr);
    const rec = record(w.f, "r0001");
    assert.equal(rec.reason, "engine-login-failed");
    assert.deepEqual(fileOf(w)?.exclusions.copilot, {
      code: "login-failed",
      endedAt: rec.endedAt,
      until: new Date(Date.parse(rec.endedAt ?? "") + 10 * MIN).toISOString(),
    });
  });
});

describe("the model", () => {
  test("a Fable role resolved to Opus by engines.claude.fable: none stays Opus at xhigh when moved, with the note", async (t) => {
    const w = world(t, { profile: ["engines.claude.fable: none"] });
    seed(w, { reading: reading(0.9), readAt: ago(1) });
    const { line, r } = await dryLine(w, [], "security-reviewer");
    assert.ok(line.endsWith("from claude to copilot (opus at xhigh)"), line);
    assert.ok(r.stdout.includes("\nmodel: opus\neffort: xhigh\nengine: copilot\n"), r.stdout);
    assert.ok(r.stderr.includes("factory-run: fable is unavailable on copilot: opus at xhigh"), r.stderr);
  });

  test("usage-reserved: a --model Copilot doesn't map, while the role's own is mapped, is refused, nothing claimed", async (t) => {
    const w = world(t, { table: ["engines.copilot.models.sonnet: claude-sonnet-5.5"] });
    seed(w, { reading: reading(0.9), readAt: ago(1) });
    const r = await runIn(w.f, "builder", ["--model", "opus"]);
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /factory-run: usage-reserved: .*five-hour 90%/);
    assert.equal(existsSync(join(w.runs, "r0001")), false);
  });
});

describe("the reading", () => {
  test("no reading on file takes one: its argv, an empty folder of its own removed after, the workers' environment", async (t) => {
    const copy = 'cp .factory-output/fake-record.json "$CLAUDE_CONFIG_DIR/reading-$$.json"';
    const w = world(t, {
      claude: { rateLimit: { info: info(reading(0.85, 0.2)) }, shell: copy },
      profile: ["engines.claude.account: shared"],
      workersDir: true,
      noCommit: true,
    });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const rec = record(w.f, "r0001");
    assert.equal(rec.engine, "copilot");
    assert.equal(rec.reserve?.reason, "five-hour");
    assert.deepEqual(rec.reserve?.windows, { fiveHour: 85, sevenDay: 20 });
    const file = fileOf(w);
    assert.equal(file?.readFrom, "reading");
    assert.ok(file?.reading !== undefined && file.reading !== "unknown" && file.reading.fiveHour.utilization === 0.85);
    const copies = readdirSync(w.workersDir).filter((n) => n.startsWith("reading-"));
    assert.equal(copies.length, 1);
    const got = JSON.parse(readFileSync(join(w.workersDir, copies[0] ?? ""), "utf8")) as StandInRecord;
    assert.deepEqual(got.argv, READING_ARGS);
    assert.equal(existsSync(got.cwd), false, "the reading's folder is removed");
    assert.equal(got.env.CLAUDE_CONFIG_DIR, w.workersDir);
    assert.equal(got.env.SECRET_TOKEN, undefined, "the owner's variables don't reach the reading run");
    assert.ok(got.env.FACTORY_RUN !== undefined, "the reading run carries a marker");
    const [, markId] = /^[a-z0-9-]+\.(.+)$/.exec(got.env.FACTORY_RUN) ?? [];
    assert.equal(markId, `reading-${process.pid}`, "the reading run's marker is outside the run ids' form (final fix wave)");
    assert.equal(RUN_ID_FORM.test(markId ?? ""), false);

    // Under 10 minutes later, the reading on file stands: no reading run.
    const again = await runIn(w.f, "builder");
    assert.equal(again.code, 0, again.stderr);
    assert.equal(readdirSync(w.workersDir).filter((n) => n.startsWith("reading-")).length, 1);
    assert.equal(record(w.f, "r0002").engine, "copilot");
  });

  test("a reading run that never answers is killed at its cap: unknown, with its time, and the run moves", async (t) => {
    const w = world(t, { claude: { silent: true }, profile: ["engines.claude.account: shared"] });
    const started = Date.now();
    const r = await runIn(w.f, "builder", [], { readingCapMs: 1_000 });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(Date.now() - started < 60_000);
    const rec = record(w.f, "r0001");
    assert.equal(rec.engine, "copilot");
    assert.equal(rec.reserve?.reason, "unknown");
    assert.deepEqual(rec.reserve?.windows, {});
    const file = fileOf(w);
    assert.equal(file?.reading, "unknown");
    assert.ok(file?.readAt !== undefined && Date.parse(file.readAt) >= started - 1000);
    assert.ok(r.stderr.includes(`${MOVE} (usage unknown, at 80%): builder runs on copilot (sonnet at high)\n`), r.stderr);
    assert.match((await dryLine(w)).line, /^reserve: unknown \(reading failed 0 min ago\): from claude to copilot$/);
  });

  test("with no alternative, a start takes no reading: the run is on Claude whatever the use", async (t) => {
    const copy = 'cp .factory-output/fake-record.json "$CLAUDE_CONFIG_DIR/run-$$.json"';
    const w = world(t, { token: false, claude: { shell: copy }, profile: ["engines.claude.account: shared"], workersDir: true });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(w.f, "r0001").engine, "claude");
    const runs = readdirSync(w.workersDir).filter((n) => n.startsWith("run-"));
    assert.equal(runs.length, 1, "one claude -p: the worker's own");
    const file = fileOf(w);
    assert.equal(file?.reading, undefined);
    assert.deepEqual(file?.roles.builder, { failed: { copilot: { test: "login" } } });
  });

  test("a Claude worker's top-level rate_limit_event is written, newer only, from its run", async (t) => {
    const w = world(t, { token: false, claude: { rateLimit: { info: info(reading(0.5, 0.2)), toolResult: true } } });
    seed(w, { reading: reading(0.1), readAt: ago(1) });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(w.f, "r0001").engine, "claude");
    const file = fileOf(w);
    assert.equal(file?.readFrom, "r0001");
    assert.ok(file?.reading !== undefined && file.reading !== "unknown" && file.reading.fiveHour.utilization === 0.5);
  });
});

describe("the file", () => {
  test("readReserve: a regular file parsed strictly; a link, extra keys, bad JSON or a large file are none", (t) => {
    const runs = tempDir(t);
    const good: ReserveFile = { reading: reading(0.3), readAt: ago(1), line: 80, sharing: "shared", loggedIn: ["copilot"], exclusions: {}, roles: { builder: { engine: "copilot" } } };
    writeReserve(runs, () => good);
    assert.deepEqual(readReserve(runs), good);
    assert.deepEqual(readdirSync(runs).filter((n) => n !== "reserve.json" && !n.startsWith(".lock")), [], "no temp file left");
    writeFileSync(join(runs, "reserve.json"), JSON.stringify({ ...good, email: OWNER.email }));
    assert.equal(readReserve(runs), undefined);
    writeFileSync(join(runs, "reserve.json"), "{");
    assert.equal(readReserve(runs), undefined);
    writeFileSync(join(runs, "reserve.json"), JSON.stringify({ ...good, readFrom: "x".repeat(400_000) }));
    assert.equal(readReserve(runs), undefined);
    const elsewhere = join(tempDir(t), "real.json");
    writeFileSync(elsewhere, JSON.stringify(good));
    const linked = tempDir(t);
    symlinkSync(elsewhere, join(linked, "reserve.json"));
    assert.equal(readReserve(linked), undefined, "a link is refused");
    writeReserve(linked, (f) => ({ ...(f ?? good), line: 70 }));
    assert.equal(lstatSync(join(linked, "reserve.json")).isFile(), true, "the write replaces the link, never writes through it");
    assert.deepEqual(JSON.parse(readFileSync(elsewhere, "utf8")), good);
  });

  test("needsReading: none, 10 minutes old or a window reset take one; a fresh unknown takes none", () => {
    const now = Date.now();
    const f = (over: Partial<ReserveFile>): ReserveFile => ({ line: 80, sharing: "shared", loggedIn: [], exclusions: {}, roles: {}, ...over });
    assert.equal(needsReading(undefined, 80, now), true);
    assert.equal(needsReading(f({ reading: reading(0.3), readAt: ago(5) }), 80, now), false);
    assert.equal(needsReading(f({ reading: reading(0.3), readAt: ago(11) }), 80, now), true);
    assert.equal(needsReading(f({ reading: reading(0.9, 0.1, { resetsAt: Math.floor(now / 1000) - 1 }), readAt: ago(2) }), 80, now), true);
    assert.equal(needsReading(f({ reading: "unknown", readAt: ago(3) }), 80, now), false);
    assert.equal(needsReading(f({ reading: "unknown", readAt: ago(12) }), 80, now), true);
  });

  test("off writes only off; separate writes the verdict and no reading", async (t) => {
    const off = world(t, { profile: ["reserve.at: off"] });
    assert.equal((await runIn(off.f, "builder")).code, 0);
    assert.deepEqual(fileOf(off), { line: "off", sharing: "shared", loggedIn: [], exclusions: {}, roles: {} });
    const separate = world(t, { profile: ["engines.claude.account: separate"] });
    assert.equal((await runIn(separate.f, "builder")).code, 0);
    const file = fileOf(separate);
    assert.equal(file?.sharing, "separate");
    assert.equal(file?.reading, undefined);
    assert.equal(record(separate.f, "r0001").engine, "claude");
  });
});

describe("R182 and R189", () => {
  test("a role on Copilot runs no claude and leaves runs/reserve.json as it was", async (t) => {
    const w = world(t, { profile: ["roles.builder.engine: copilot"], workersDir: true });
    const calls = w.calls;
    behave(w, { accounts: { folders: { default: { account: OWNER }, [w.workersDir]: { account: OWNER } }, record: calls } });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(existsSync(calls), false, "claude ran");
    assert.equal(fileOf(w), undefined);
  });

  test("under auto, the verdict on file stands 10 minutes; after, the compare runs again; nothing holds the account", async (t) => {
    const w = world(t, { token: false, workersDir: true });
    behave(w, { accounts: { folders: { default: { account: OWNER }, [w.workersDir]: { account: OWNER } }, record: w.calls } });
    const count = (): number => (existsSync(w.calls) ? readFileSync(w.calls, "utf8").trim().split("\n").length : 0);
    assert.equal((await runIn(w.f, "builder")).code, 0);
    assert.equal(count(), 2, "the compare's two auth status calls");
    const first = fileOf(w)?.account;
    assert.equal(first?.verdict, "shared");
    assert.equal((await runIn(w.f, "builder")).code, 0);
    assert.equal(count(), 2, "the verdict on file stood");
    await dryLine(w);
    assert.equal(count(), 2, "the dry run made no call");
    const later = Date.now() + 11 * MIN;
    assert.equal((await runIn(w.f, "builder", [], { nowMs: () => later })).code, 0);
    assert.equal(count(), 4, "after 10 minutes, the compare runs again");
    assert.equal(fileOf(w)?.account?.at, new Date(later).toISOString());

    const shared = world(t, { token: false, workersDir: true, profile: ["engines.claude.account: shared"] });
    behave(shared, { accounts: { folders: { default: { account: OWNER } }, record: shared.calls } });
    assert.equal((await runIn(shared.f, "builder")).code, 0);
    assert.equal(existsSync(shared.calls), false, "the owner's key compares nothing");
    assert.equal(fileOf(shared)?.account, undefined);

    for (const dir of [w.f.workspace, w.f.worktreesRoot]) {
      for (const text of [OWNER.email, OWNER.orgId]) {
        const found = run(dir, text ?? "");
        assert.deepEqual(found, [], `${text} in ${found.join(", ")}`);
      }
    }
  });
});

/** The files under `dir` (links not followed) whose text holds `text`. */
function run(dir: string, text: string): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = lstatSync(path);
    if (st.isDirectory()) found.push(...run(path, text));
    else if (st.isFile() && readFileSync(path).includes(text)) found.push(path);
  }
  return found;
}

/** `cmd`, run by the stand-in only in a reading run (its folder is `.reading-*`). */
const inReading = (cmd: string): string => `case "$PWD" in */.reading-*) ${cmd} ;; esac`;
/** Each reading run leaves a `reading-<pid>` file in the workers' Claude folder. */
const MARK = inReading(': > "$CLAUDE_CONFIG_DIR/reading-$$"');
const readingRuns = (w: World): number => readdirSync(w.workersDir).filter((n) => n.startsWith("reading-")).length;

/** A minimal final record of `engine`'s run. */
function ended(engine: string, over: Partial<RunRecord> = {}): RunRecord {
  const now = Date.now();
  return {
    id: "r0001",
    role: "builder",
    model: "sonnet",
    effort: "high",
    engine,
    base: "0".repeat(40),
    branch: "factory/r0001",
    clone: "/nowhere",
    startedAt: new Date(now - 10 * MIN).toISOString(),
    endedAt: new Date(now).toISOString(),
    pid: 1,
    state: "done",
    reason: "success",
    fetched: false,
    integrity: [],
    ...over,
  };
}

/** A top-level `rate_limit_event` line for `r`. */
const eventLine = (r: RateLimitReading): string =>
  JSON.stringify({ type: "rate_limit_event", rate_limit_info: info(r), uuid: "rl-0001", session_id: "s" });

describe("a worker's readings (fix 1)", () => {
  test("written only if newer, at most once a minute, and the last at the run's end", async (t) => {
    const t0 = Date.now() - 5 * MIN;
    const newer = tempDir(t);
    const later = new Date(t0 + 10 * MIN).toISOString();
    writeReserve(newer, () => ({ reading: reading(0.2), readAt: later, readFrom: "r0009", line: 80, sharing: "shared", loggedIn: [], exclusions: {}, roles: {} }));
    const kept = new WorkerReadings(newer, "r0001", 80);
    kept.line(eventLine(reading(0.5)), t0 + 1000);
    kept.flush();
    assert.equal(readReserve(newer)?.readAt, later, "a newer reading on file is never written over");
    assert.equal(readReserve(newer)?.readFrom, "r0009");

    const runs = tempDir(t);
    writeReserve(runs, () => ({ reading: reading(0.1), readAt: new Date(t0 - MIN).toISOString(), line: 80, sharing: "shared", loggedIn: [], exclusions: {}, roles: {} }));
    const r = new WorkerReadings(runs, "r0001", 80);
    const five = (): number | undefined => {
      const got = readReserve(runs)?.reading;
      return got === undefined || got === "unknown" ? undefined : got.fiveHour.utilization;
    };
    r.line(eventLine(reading(0.5)), t0 + 1000);
    assert.equal(five(), 0.5);
    r.line(eventLine(reading(0.6)), t0 + 11_000);
    assert.equal(five(), 0.5, "a second event within the minute writes nothing");
    r.line(eventLine(reading(0.7)), t0 + 61_000);
    assert.equal(five(), 0.7, "a minute later it is written");
    r.line(eventLine(reading(0.8)), t0 + 70_000);
    assert.equal(five(), 0.7);
    await atRunEnd(runs, ended("claude"), r);
    assert.equal(five(), 0.8, "the last reading is written at the run's end");
    assert.equal(readReserve(runs)?.readAt, new Date(t0 + 70_000).toISOString());
  });

  test("a reading in a tool result, a user event or an assistant's text writes nothing", (t) => {
    const runs = tempDir(t);
    const t0 = Date.now() - 10 * MIN;
    const event = JSON.parse(eventLine(reading(0.99))) as object;
    const forged = JSON.stringify(event);
    const lines = [
      JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: forged }] } }),
      JSON.stringify({ type: "user", message: { role: "user", content: forged } }),
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: forged }] } }),
    ];
    const r = new WorkerReadings(runs, "r0001", 80);
    lines.forEach((l, i) => r.line(l, t0 + i * 61_000));
    r.flush();
    assert.equal(existsSync(join(runs, "reserve.json")), false, "a forged reading was written");
    r.line(eventLine(reading(0.5)), t0 + 200_000);
    lines.forEach((l, i) => r.line(l, t0 + 300_000 + i * 61_000));
    r.flush();
    const file = readReserve(runs);
    assert.ok(file?.reading !== undefined && file.reading !== "unknown" && file.reading.fiveHour.utilization === 0.5);
    assert.equal(file.readAt, new Date(t0 + 200_000).toISOString());
  });

  test("a reading takes the event the runner parsed, so a line is parsed once (final fix wave)", (t) => {
    const runs = tempDir(t);
    const r = new WorkerReadings(runs, "r0001", 80);
    const parse = JSON.parse;
    let parsed = 0;
    JSON.parse = (...a: Parameters<typeof JSON.parse>): unknown => (parsed++, parse(...a));
    try {
      r.line(parse(eventLine(reading(0.5))) as unknown, Date.now());
    } finally {
      JSON.parse = parse;
    }
    assert.equal(parsed, 0, "the reading parsed the line again");
    assert.equal((readReserve(runs)?.reading as RateLimitReading).fiveHour.utilization, 0.5);
  });

  test("a write that fails leaves the reading unwritten, so the run's end writes it (final fix wave)", (t) => {
    const runs = tempDir(t);
    mkdirSync(join(runs, "reserve.json", "in-the-way"), { recursive: true });
    const r = new WorkerReadings(runs, "r0001", 80);
    r.line(eventLine(reading(0.5)), Date.now());
    rmSync(join(runs, "reserve.json"), { recursive: true });
    r.flush();
    assert.equal(readReserve(runs)?.readFrom, "r0001", "the failed write's reading was taken as written");
  });

  test("a busy runs' lock never holds up the worker's line: the reading waits for the next write", (t) => {
    const runs = tempDir(t);
    writeFileSync(join(runs, ".lock"), `${process.pid}\n`);
    const r = new WorkerReadings(runs, "r0001", 80);
    const started = Date.now();
    r.line(eventLine(reading(0.5)), Date.now());
    assert.ok(Date.now() - started < 2_000, `the line waited ${Date.now() - started} ms for the lock`);
    assert.equal(existsSync(join(runs, "reserve.json")), false);
    rmSync(join(runs, ".lock"));
    r.flush();
    assert.equal(readReserve(runs)?.readFrom, "r0001");
  });

  test("a busy runs' lock never holds up a run's end: a stop gives up at once, else the write waits off the thread (fix 2)", async (t) => {
    const runs = tempDir(t);
    const seeded = (): void =>
      writeReserve(runs, () => ({ reading: reading(0.1), readAt: new Date(Date.now() - MIN).toISOString(), line: 80, sharing: "shared", loggedIn: [], exclusions: {}, roles: {} }));
    seeded();
    writeFileSync(join(runs, ".lock"), `${process.pid}\n`);
    t.after(() => rmSync(join(runs, ".lock"), { force: true }));
    const r = new WorkerReadings(runs, "r0001", 80);
    r.line(eventLine(reading(0.5)), Date.now());
    const started = Date.now();
    await atRunEnd(runs, ended("claude"), r, () => true);
    assert.ok(Date.now() - started < 1_000, `a stopped run's end waited ${Date.now() - started} ms for the lock`);
    assert.equal((readReserve(runs)?.reading as RateLimitReading).fiveHour.utilization, 0.1, "nothing written while the lock is held");

    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    t.after(() => clearInterval(timer));
    setTimeout(() => rmSync(join(runs, ".lock"), { force: true }), 300);
    await atRunEnd(runs, ended("claude"), r);
    assert.ok(ticks >= 10, `the event loop turned ${ticks} times while the end waited: it waited off the thread`);
    assert.equal(readReserve(runs)?.readFrom, "r0001", "once the lock is let go, the end writes its reading");
  });

  test("a Claude worker: the forged copies and its words naming a limit or a login change nothing", async (t) => {
    const w = world(t, { token: false, claude: { rateLimit: { info: info(reading(0.5, 0.2)), forged: info(reading(0.99, 0.99)) } } });
    seed(w, { reading: reading(0.1), readAt: ago(1) });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(w.f, "r0001").state, "done");
    const file = fileOf(w);
    assert.equal(file?.readFrom, "r0001");
    assert.ok(file?.reading !== undefined && file.reading !== "unknown" && file.reading.fiveHour.utilization === 0.5);
    assert.deepEqual(file.exclusions, {});
  });
});

describe("the four tests and usage-reserved (fix 1)", () => {
  test("an unmapped --model is no refusal when the role's own model has no alternative either: the run starts on Claude", async (t) => {
    const table = ["engines.copilot.models.sonnet: claude-sonnet-5.5"];
    const spent = world(t, { table });
    seed(spent, { reading: reading(0.9), readAt: ago(1), exclusions: { copilot: { code: "limit", endedAt: ago(5), until: ahead(3600_000) } } });
    const r = await runIn(spent.f, "builder", ["--model", "opus"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(spent.f, "r0001").engine, "claude");

    const budget = world(t, { table, profile: ["roles.builder.run-budget: 5000000 tokens"], lines: ["roles.builder.run-budget: 4000000 tokens"] });
    seed(budget, { reading: reading(0.9), readAt: ago(1) });
    const b = await runIn(budget.f, "builder", ["--model", "opus"]);
    assert.equal(b.code, 0, b.stderr);
    assert.equal(record(budget.f, "r0001").engine, "claude");
  });

  // `engines.copilot.run-budget` in another unit can't be set: Copilot meters none, so it is `bad-config`.
  test("a project's roles.<role>.run-budget in a unit Copilot doesn't meter: no alternative, the key and source, never the value", async (t) => {
    const project = world(t, { profile: ["roles.builder.run-budget: 5000000 tokens"], lines: ["roles.builder.run-budget: 4000000 tokens"] });
    seed(project, { reading: reading(0.9), readAt: ago(1) });
    const { line } = await dryLine(project);
    assert.match(line, /no alternative \(copilot: roles\.builder\.run-budget = 4000000 tokens \(project\) isn't metered there\)$/);
    assert.equal((await runIn(project.f, "builder")).code, 0);
    assert.equal(record(project.f, "r0001").engine, "claude");
    const failed = fileOf(project)?.roles.builder;
    assert.ok(failed !== undefined && "failed" in failed && failed.failed.copilot?.key === "roles.builder.run-budget", JSON.stringify(failed));
    assert.equal(JSON.stringify(fileOf(project)).includes("4000000"), false, "the value is never on file");
  });

  test("a stage line's budget in a unit Copilot doesn't meter is named with its stage and its layer", async (t) => {
    const staged = world(t, { profile: ["stages.building.roles.builder.run-budget: 4000000 tokens"], lines: ["stage: building"] });
    seed(staged, { reading: reading(0.9), readAt: ago(1) });
    const { line } = await dryLine(staged);
    assert.match(line, /no alternative \(copilot: roles\.builder\.run-budget = 4000000 tokens \(stage:building@profile\) isn't metered there\)$/);
  });

  test("Known residual 20's project lines leave the role no alternative, named by key and source", async (t) => {
    const fullName = world(t, { lines: ["roles.builder.model: claude-sonnet-4-5"] });
    seed(fullName, { reading: reading(0.9), readAt: ago(1) });
    assert.match((await dryLine(fullName)).line, /no alternative \(copilot: roles\.builder\.model \(.+\) isn't in its table\)$/);
    const fable = world(t, { lines: ["engines.copilot.fable: available"] });
    seed(fable, { reading: reading(0.9), readAt: ago(1) });
    assert.match((await dryLine(fable, [], "security-reviewer")).line, /no alternative \(copilot: engines\.copilot\.fable \(project\) isn't in its table\)$/);
    assert.equal((await runIn(fable.f, "security-reviewer")).code, 0);
    const failed = fileOf(fable)?.roles["security-reviewer"];
    assert.ok(failed !== undefined && "failed" in failed, JSON.stringify(failed));
    assert.deepEqual([failed.failed.copilot?.key, failed.failed.copilot?.source], ["engines.copilot.fable", "project"]);
  });

  test("a full-name Fable model the table doesn't map names roles.<role>.model and its source, never the owner's engines.copilot.fable line", async (t) => {
    const w = world(t, {
      profile: ["engines.copilot.fable: available", "engines.copilot.models.fable: claude-fable-9"],
      lines: ["roles.security-reviewer.model: claude-fable-5"],
    });
    seed(w, { reading: reading(0.9), readAt: ago(1) });
    assert.match((await dryLine(w, [], "security-reviewer")).line, /no alternative \(copilot: roles\.security-reviewer\.model \(project\) isn't in its table\)$/);
    assert.equal((await runIn(w.f, "security-reviewer")).code, 0);
    const failed = fileOf(w)?.roles["security-reviewer"];
    assert.ok(failed !== undefined && "failed" in failed, JSON.stringify(failed));
    assert.deepEqual([failed.failed.copilot?.key, failed.failed.copilot?.source], ["roles.security-reviewer.model", "project"]);
  });

  // A Copilot table line below its model's floor is `bad-config`: no run ever moves to one.
  test("a Fable role moved under engines.copilot.fable: none runs Opus at xhigh, not below its floor", async (t) => {
    const w = world(t, { profile: ["engines.copilot.fable: none"] });
    seed(w, { reading: reading(0.9), readAt: ago(1) });
    const { line, r: dry } = await dryLine(w, [], "security-reviewer");
    assert.ok(line.endsWith("from claude to copilot (opus at xhigh)"), line);
    assert.ok(dry.stdout.includes("\nmodel: opus\neffort: xhigh\nengine: copilot\n"), dry.stdout);
    assert.ok(dry.stderr.includes("factory-run: fable is unavailable on copilot: opus at xhigh"), dry.stderr);
    const r = await runIn(w.f, "security-reviewer");
    assert.equal(r.code, 0, r.stderr);
    const rec = record(w.f, "r0001");
    assert.deepEqual([rec.engine, rec.model, rec.effort], ["copilot", "opus", "xhigh"]);
  });
});

describe("the reading, the record and the verdict (fix 1)", () => {
  test("a start refused after its reading run leaves the reading on file; the next start takes none", async (t) => {
    const w = world(t, { claude: { rateLimit: { info: info(reading(0.85, 0.2)) }, shell: MARK }, profile: ["engines.claude.account: shared"], workersDir: true, noCommit: true });
    mkdirSync(join(w.runs, "r0009"), { recursive: true });
    const refused = await runIn(w.f, "builder", ["--run", "r0009"]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /run-exists/);
    assert.equal(readingRuns(w), 1);
    const file = fileOf(w);
    assert.ok(file?.reading !== undefined && file.reading !== "unknown" && file.reading.fiveHour.utilization === 0.85, JSON.stringify(file));
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readingRuns(w), 1, "the reading on file stood");
    assert.equal(record(w.f, /^run (r\d+) /m.exec(r.stdout)?.[1] ?? "").engine, "copilot");
  });

  test("a reading run that exits with no event is unknown; a start within 10 minutes takes none and moves", async (t) => {
    const w = world(t, { claude: { shell: MARK }, profile: ["engines.claude.account: shared"], workersDir: true, noCommit: true });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readingRuns(w), 1);
    assert.equal(fileOf(w)?.reading, "unknown");
    assert.equal(record(w.f, "r0001").reserve?.reason, "unknown");
    const again = await runIn(w.f, "builder");
    assert.equal(again.code, 0, again.stderr);
    assert.equal(readingRuns(w), 1, "the unknown reading stood");
    assert.equal(record(w.f, "r0002").engine, "copilot");
    assert.equal(record(w.f, "r0002").reserve?.reason, "unknown");
  });

  test("a busy runs' lock never holds up the write after a reading run: it gives up at once", async (t) => {
    const w = world(t, {
      claude: { rateLimit: { info: info(reading(0.9, 0.2)) }, shell: MARK },
      table: ["engines.copilot.models.sonnet: claude-sonnet-5.5"],
      profile: ["engines.claude.account: shared"],
      workersDir: true,
      noCommit: true,
    });
    mkdirSync(w.runs, { recursive: true });
    writeFileSync(join(w.runs, ".lock"), `${process.pid}\n`);
    t.after(() => rmSync(join(w.runs, ".lock"), { force: true }));
    const started = Date.now();
    const r = await runIn(w.f, "builder", ["--model", "opus"]);
    const took = Date.now() - started;
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /factory-run: usage-reserved: .*five-hour 90%/);
    assert.equal(readingRuns(w), 1);
    assert.ok(took < 10_000, `the start waited ${took} ms at the runs' lock after its reading run`);
  });

  test("the reading run runs outside the runs' lock: another start claims meanwhile", async (t) => {
    const w = world(t, {
      claude: { rateLimit: { info: info(reading(0.85, 0.2)) }, shell: inReading(': > "$CLAUDE_CONFIG_DIR/started"; while [ ! -f "$CLAUDE_CONFIG_DIR/go" ]; do sleep 0.05; done') },
      profile: ["engines.claude.account: shared"],
      workersDir: true,
      noCommit: true,
    });
    const lock = new URL("../src/run/lock.ts", import.meta.url).href;
    const script = [
      `import { withLock } from ${JSON.stringify(lock)};`,
      `import { existsSync, writeFileSync } from "node:fs";`,
      `const [runs, dir] = process.argv.slice(1);`,
      `const deadline = Date.now() + 30000;`,
      `while (!existsSync(dir + "/started") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));`,
      `let got = "claimed";`,
      `try { withLock(runs, () => {}, 0); } catch (e) { got = String(e.code); }`,
      `writeFileSync(dir + "/claim", got); writeFileSync(dir + "/go", "");`,
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, w.runs, w.workersDir], { stdio: "ignore" });
    const done = new Promise((resolve) => child.on("exit", resolve));
    const r = await runIn(w.f, "builder");
    await done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(join(w.workersDir, "claim"), "utf8"), "claimed", "the runs' lock was held during the reading run");
    assert.equal(record(w.f, "r0001").engine, "copilot");
  });

  test("a live run is untouched by a later reading over the line; back under the line, the next start runs on Claude", async (t) => {
    const w = world(t, { workersDir: true });
    behave(w, { waitFor: join(w.workersDir, "go") });
    seed(w, { reading: reading(0.2), readAt: ago(1) });
    const live = runIn(w.f, "builder");
    await until(() => existsSync(join(w.runs, "r0001", "run.json")));
    seed(w, { reading: reading(0.95), readAt: ago(0) });
    writeFileSync(join(w.workersDir, "go"), "");
    const r = await live;
    assert.equal(r.code, 0, r.stderr);
    const rec = record(w.f, "r0001");
    assert.equal(rec.engine, "claude");
    assert.equal(rec.reserve, undefined);
    assert.equal(rec.state, "done");

    const moved = await runIn(w.f, "builder");
    assert.equal(moved.code, 0, moved.stderr);
    assert.equal(record(w.f, "r0002").engine, "copilot");
    seed(w, { reading: reading(0.3), readAt: ago(0) });
    const back = await runIn(w.f, "builder");
    assert.equal(back.code, 0, back.stderr);
    assert.equal(record(w.f, "r0003").engine, "claude");
  });

  test("a --continues run decides afresh and moves, its base the old run's", async (t) => {
    const w = world(t, { copilot: { commit: { path: "more.txt", content: "m\n" } } });
    seed(w, { reading: reading(0.2), readAt: ago(1) });
    assert.equal((await runIn(w.f, "builder")).code, 0);
    const old = record(w.f, "r0001");
    assert.equal(old.engine, "claude");
    seed(w, { reading: reading(0.9), readAt: ago(0) });
    const out = sink();
    const err = sink();
    const code = await factoryRun(["builder", "--brief", w.f.brief, "--continues", "r0001"], { env: w.f.env, cwd: w.f.workspace, stdout: out.stream, stderr: err.stream });
    const rec = record(w.f, "r0002");
    assert.equal(code, 0, err.text() + JSON.stringify(rec));
    assert.equal(rec.engine, "copilot");
    assert.equal(rec.continues, "r0001");
    assert.equal(rec.base, old.head ?? old.base);
    assert.equal(rec.reserve?.reason, "five-hour");
  });

  test("the record's reason: weekly and rejected", async (t) => {
    for (const [got, reason] of [[reading(0.1, 0.85), "weekly"], [reading(0.1, 0.1, { status: "rejected" }), "rejected"]] as const) {
      const w = world(t);
      seed(w, { reading: got, readAt: ago(1) });
      const r = await runIn(w.f, "builder");
      assert.equal(r.code, 0, r.stderr);
      assert.equal(record(w.f, "r0001").reserve?.reason, reason);
    }
  });

  test("R182's order: the compare's auth status calls, then the reading run", async (t) => {
    const w = world(t, { claude: { rateLimit: { info: info(reading(0.9)) } }, workersDir: true, noCommit: true });
    const log = join(w.workersDir, "calls.jsonl");
    behave(w, {
      accounts: { folders: { default: { account: OWNER }, [w.workersDir]: { account: OWNER } }, record: log },
      shell: inReading(`echo '{"reading":true}' >> "$CLAUDE_CONFIG_DIR/calls.jsonl"`),
    });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const kinds = readFileSync(log, "utf8").trim().split("\n").map((l) => ("reading" in (JSON.parse(l) as object) ? "reading" : "auth"));
    assert.deepEqual(kinds, ["auth", "auth", "reading"]);
    assert.equal(record(w.f, "r0001").engine, "copilot");
  });

  test("R189: the dry run shows the verdict on file; an account of another form compares again; separate compares nothing", async (t) => {
    const w = world(t, { token: false, workersDir: true });
    behave(w, { accounts: { folders: { default: { account: OWNER }, [w.workersDir]: { account: OWNER } }, record: w.calls } });
    const count = (): number => (existsSync(w.calls) ? readFileSync(w.calls, "utf8").trim().split("\n").length : 0);
    seed(w, { account: { verdict: "separate", at: ago(1) } });
    const dry = await dryLine(w);
    assert.equal(dry.line, "reserve: not shared");
    assert.equal(count(), 0);
    mkdirSync(w.runs, { recursive: true });
    writeFileSync(join(w.runs, "reserve.json"), JSON.stringify({ line: 80, sharing: "shared", account: "shared", loggedIn: [], exclusions: {}, roles: {} }));
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(count(), 2, "the compare ran again");
    assert.equal(fileOf(w)?.account?.verdict, "shared");
    for (const text of [OWNER.email, OWNER.orgId]) {
      for (const out of [dry.r.stdout, dry.r.stderr, r.stdout, r.stderr]) assert.equal(out.includes(text ?? ""), false, `${text} printed`);
    }

    const separate = world(t, { token: false, workersDir: true, profile: ["engines.claude.account: separate"] });
    behave(separate, { accounts: { folders: { default: { account: OWNER } }, record: separate.calls } });
    assert.equal((await runIn(separate.f, "builder")).code, 0);
    assert.equal(existsSync(separate.calls), false, "separate compares nothing");
    assert.equal(fileOf(separate)?.account, undefined);
  });

  test("a role on Copilot that ends spent, with no file, makes none: no invented line or sharing", async (t) => {
    const w = world(t, { profile: ["roles.builder.engine: copilot", "reserve.at: off"], copilot: { events: "rate-limit" } });
    const r = await runIn(w.f, "builder");
    assert.equal(r.code, 3, r.stderr);
    assert.equal(record(w.f, "r0001").state, "stopped-limit");
    assert.equal(fileOf(w), undefined);
  });
});
