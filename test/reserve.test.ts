import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { RateLimitReading } from "../src/engines/claude.ts";
import { layout } from "../src/lib/paths.ts";
import { exclusionFrom, needsReading, pastLine, readReserve, READING_ARGS, writeReserve } from "../src/run/reserve.ts";
import type { Exclusion, ReserveFile } from "../src/run/reserve.ts";
import type { RunRecord } from "../src/run/status.ts";
import { factory, record, runIn, writeToken } from "./helpers/factory.ts";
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
  } = {},
): World {
  const f = factory(t, { ...(o.noCommit === true ? {} : { commit: COMMIT }), ...o.claude });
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
    assert.equal(file?.readFrom, "reading-run");
    assert.ok(file?.reading !== undefined && file.reading !== "unknown" && file.reading.fiveHour.utilization === 0.85);
    const copies = readdirSync(w.workersDir).filter((n) => n.startsWith("reading-"));
    assert.equal(copies.length, 1);
    const got = JSON.parse(readFileSync(join(w.workersDir, copies[0] ?? ""), "utf8")) as StandInRecord;
    assert.deepEqual(got.argv, READING_ARGS);
    assert.equal(existsSync(got.cwd), false, "the reading's folder is removed");
    assert.equal(got.env.CLAUDE_CONFIG_DIR, w.workersDir);
    assert.equal(got.env.SECRET_TOKEN, undefined, "the owner's variables don't reach the reading run");
    assert.ok(got.env.FACTORY_RUN !== undefined, "the reading run carries a marker");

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
