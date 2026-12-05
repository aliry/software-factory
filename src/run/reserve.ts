import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { RATE_LIMIT_STATUSES, rateLimitOf, readRateLimit, workerLoggedIn } from "../engines/claude.ts";
import type { ClaudeAccountIo, RateLimitReading, Window } from "../engines/claude.ts";
import type { Engine } from "../engines/engine.ts";
import { reserveSettings, roleBudget } from "../config/resolve.ts";
import type { Budget, Effective, Effort } from "../config/resolve.ts";
import { toFactoryError } from "../lib/errors.ts";
import type { Layout } from "../lib/paths.ts";
import type { RunArgs } from "./args.ts";
import { reapMarked } from "./clone.ts";
import { workerPathOf } from "./env.ts";
import { withLock } from "./lock.ts";
import { mappedModel, refuse, withFableRule } from "./setup.ts";
import type { RunIo } from "./setup.ts";
import { writeAtomic } from "./status.ts";
import type { RunRecord } from "./status.ts";

/*
 * The coordinator's reserve (spec 5.6.7, 6.4; R176, R182, R189): a run of a role on the engine
 * that shares the coordinator's subscription (Claude) moves to another engine once that
 * subscription's reading is past `reserve.at`, or unknown, where another engine can take it. What
 * the starts learn is kept in `runs/reserve.json`, written whole under the runs' lock.
 */

/** The file, in `runs/`. */
export const RESERVE_FILE = "reserve.json";
/** The largest `reserve.json` read; a larger one is none. */
const SIZE_CAP = 256 * 1024;
/** How long a reading, an unknown one included, stands without a reading run. */
export const READING_FRESH_MS = 10 * 60_000;
/** How long `auto`'s verdict on file stands (R189). */
export const VERDICT_FRESH_MS = 10 * 60_000;
/** How long the reading run may take, then it is killed (SIGKILL). */
export const READING_CAP_MS = 60_000;
/** How often a worker's reading is written, at most, per run. */
export const WORKER_WRITE_MS = 60_000;
const MINUTE = 60_000;

/** The reading run's arguments (Global Constraints), after `claude`. */
export const READING_ARGS: readonly string[] = [
  "-p",
  "Reply with the single word OK.",
  "--model",
  "sonnet",
  "--effort",
  "low",
  "--max-turns",
  "1",
  "--output-format",
  "stream-json",
  "--verbose",
  "--setting-sources",
  "project",
  "--strict-mcp-config",
  "--no-session-persistence",
];

export type Exclusion = { code: "limit" | "login" | "login-failed" | "ran"; endedAt: string; until?: string };
export type FailedTest = {
  test: "login" | "model" | "budget" | "spent";
  key?: string;
  source?: string;
  code?: "limit" | "login" | "login-failed";
  until?: string;
};
export type ReserveFile = {
  reading?: RateLimitReading | "unknown";
  readAt?: string;
  readFrom?: string;
  line: number | "off";
  sharing: "shared" | "separate";
  account?: { verdict: "shared" | "separate" | "unknown"; at: string };
  loggedIn: string[];
  exclusions: Record<string, Exclusion>;
  roles: Record<string, { engine: string } | { failed: Record<string, FailedTest> }>;
};
export type ReserveReason = "five-hour" | "weekly" | "rejected" | "unknown";
export type RecordReserve = NonNullable<RunRecord["reserve"]>;

// ---------------------------------------------------------------------------------------------
// The file

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const onlyKeys = (o: Obj, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

function windowOf(v: unknown): Window | undefined {
  if (!isObj(v) || !onlyKeys(v, ["utilization", "resetsAt", "status"])) return undefined;
  const { utilization, resetsAt, status } = v;
  if (typeof utilization !== "number" || !(utilization >= 0 && utilization <= 1)) return undefined;
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt) || resetsAt < 0) return undefined;
  if (typeof status !== "string" || !RATE_LIMIT_STATUSES.includes(status)) return undefined;
  return { utilization, resetsAt, status };
}

function readingOf(v: unknown): RateLimitReading | "unknown" | undefined {
  if (v === "unknown") return v;
  if (!isObj(v) || !onlyKeys(v, ["status", "fiveHour", "sevenDay"])) return undefined;
  if (typeof v.status !== "string" || !RATE_LIMIT_STATUSES.includes(v.status)) return undefined;
  const fiveHour = windowOf(v.fiveHour);
  const sevenDay = windowOf(v.sevenDay);
  return fiveHour && sevenDay ? { status: v.status, fiveHour, sevenDay } : undefined;
}

const EXCLUSION_CODES: readonly string[] = ["limit", "login", "login-failed", "ran"];
const TESTS: readonly string[] = ["login", "model", "budget", "spent"];

function exclusionOf(v: unknown): Exclusion | undefined {
  if (!isObj(v) || !onlyKeys(v, ["code", "endedAt", "until"])) return undefined;
  const code = EXCLUSION_CODES.find((c) => c === v.code) as Exclusion["code"] | undefined;
  if (code === undefined || !isTime(v.endedAt)) return undefined;
  if (v.until !== undefined && !isTime(v.until)) return undefined;
  return { code, endedAt: v.endedAt, ...(v.until !== undefined ? { until: v.until } : {}) };
}

function failedOf(v: unknown): FailedTest | undefined {
  if (!isObj(v) || !onlyKeys(v, ["test", "key", "source", "code", "until"])) return undefined;
  const test = TESTS.find((t) => t === v.test) as FailedTest["test"] | undefined;
  if (test === undefined) return undefined;
  for (const k of ["key", "source"] as const) if (v[k] !== undefined && typeof v[k] !== "string") return undefined;
  if (v.code !== undefined && !["limit", "login", "login-failed"].includes(String(v.code))) return undefined;
  if (v.until !== undefined && !isTime(v.until)) return undefined;
  return v as FailedTest;
}

/** `v` as a reserve file, every field checked and nothing else held; undefined for anything else. */
function parseReserve(v: unknown): ReserveFile | undefined {
  const keys = ["reading", "readAt", "readFrom", "line", "sharing", "account", "loggedIn", "exclusions", "roles"];
  if (!isObj(v) || !onlyKeys(v, keys)) return undefined;
  const line = v.line;
  if (line !== "off" && !(typeof line === "number" && Number.isInteger(line) && line >= 1 && line <= 100)) return undefined;
  if (v.sharing !== "shared" && v.sharing !== "separate") return undefined;
  const reading = v.reading === undefined ? undefined : readingOf(v.reading);
  if (v.reading !== undefined && reading === undefined) return undefined;
  if (v.readAt !== undefined && !isTime(v.readAt)) return undefined;
  if (v.readFrom !== undefined && (typeof v.readFrom !== "string" || !NAME.test(v.readFrom))) return undefined;
  let account: ReserveFile["account"];
  if (v.account !== undefined) {
    const a = v.account;
    if (!isObj(a) || !onlyKeys(a, ["verdict", "at"]) || !isTime(a.at)) return undefined;
    if (a.verdict !== "shared" && a.verdict !== "separate" && a.verdict !== "unknown") return undefined;
    account = { verdict: a.verdict, at: a.at };
  }
  if (!Array.isArray(v.loggedIn) || !v.loggedIn.every((n) => typeof n === "string" && NAME.test(n))) return undefined;
  if (!isObj(v.exclusions) || !isObj(v.roles)) return undefined;
  const exclusions: Record<string, Exclusion> = {};
  for (const [name, e] of Object.entries(v.exclusions)) {
    const ex = exclusionOf(e);
    if (!NAME.test(name) || ex === undefined) return undefined;
    exclusions[name] = ex;
  }
  const roles: ReserveFile["roles"] = {};
  for (const [name, r] of Object.entries(v.roles)) {
    if (!NAME.test(name) || !isObj(r)) return undefined;
    if (onlyKeys(r, ["engine"]) && typeof r.engine === "string" && NAME.test(r.engine)) {
      roles[name] = { engine: r.engine };
      continue;
    }
    if (!onlyKeys(r, ["failed"]) || !isObj(r.failed)) return undefined;
    const failed: Record<string, FailedTest> = {};
    for (const [engine, t] of Object.entries(r.failed)) {
      const ft = failedOf(t);
      if (!NAME.test(engine) || ft === undefined) return undefined;
      failed[engine] = ft;
    }
    roles[name] = { failed };
  }
  return {
    ...(reading !== undefined ? { reading } : {}),
    ...(isTime(v.readAt) ? { readAt: v.readAt } : {}),
    ...(typeof v.readFrom === "string" ? { readFrom: v.readFrom } : {}),
    line,
    sharing: v.sharing,
    ...(account !== undefined ? { account } : {}),
    loggedIn: [...(v.loggedIn as string[])],
    exclusions,
    roles,
  };
}

/**
 * `runs/reserve.json`, by `lstat`: a regular file under the size cap, parsed strictly. A link, a
 * folder, a file too large, one that doesn't parse or holds anything else is none, so its reading
 * is unknown.
 */
export function readReserve(runsDir: string): ReserveFile | undefined {
  const path = join(runsDir, RESERVE_FILE);
  try {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (st === undefined || !st.isFile() || st.size > SIZE_CAP) return undefined;
    const text = readFileSync(path, "utf8");
    if (text.length > SIZE_CAP) return undefined;
    return parseReserve(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/**
 * Writes `runs/reserve.json` whole from what `change` makes of the file on hand, a temp file
 * renamed over it, for a caller already holding the runs' lock. `change` returning its argument
 * unchanged, or none, writes nothing.
 */
export function writeReserveLocked(runsDir: string, change: (f: ReserveFile | undefined) => ReserveFile | undefined): void {
  const before = readReserve(runsDir);
  const next = change(before);
  if (next === undefined || next === before) return;
  mkdirSync(runsDir, { recursive: true });
  writeAtomic(join(runsDir, RESERVE_FILE), `${JSON.stringify(next, null, 2)}\n`);
}

/**
 * `writeReserveLocked`, under the runs' lock, waiting for it at most `waitMs` (`withLock`'s wait
 * unless given); `lock-busy` after that.
 */
export function writeReserve(
  runsDir: string,
  change: (f: ReserveFile | undefined) => ReserveFile | undefined,
  waitMs?: number,
): void {
  withLock(runsDir, () => writeReserveLocked(runsDir, change), ...(waitMs !== undefined ? [waitMs] : []));
}

/** A file to start from: `f`, else an empty one at `line`. */
export function baseFile(f: ReserveFile | undefined, line: number | "off" = 80): ReserveFile {
  return f ?? { line, sharing: "shared", loggedIn: [], exclusions: {}, roles: {} };
}

/** `f` with `reading` read at `readAt` from `readFrom`, only when that is newer than the one on file; else `f`. */
export function withReading(
  f: ReserveFile | undefined,
  got: { reading: RateLimitReading | "unknown"; readAt: string; readFrom: string },
  line: number | "off" = 80,
): ReserveFile {
  if (f?.readAt !== undefined && !(Date.parse(got.readAt) > Date.parse(f.readAt))) return f;
  return { ...baseFile(f, line), reading: got.reading, readAt: got.readAt, readFrom: got.readFrom };
}

// ---------------------------------------------------------------------------------------------
// The line, the staleness and the exclusions

/**
 * Which way `r` is past the line at `at` percent: `rejected` (top-level or a window's) whatever the
 * utilization, else the five-hour window, then the weekly one, at `at` or above; an unknown or
 * missing reading is `unknown`; undefined when under.
 */
export function pastLine(r: RateLimitReading | "unknown" | undefined, at: number, _nowMs: number): ReserveReason | undefined {
  if (r === undefined || r === "unknown") return "unknown";
  if (r.status === "rejected" || r.fiveHour.status === "rejected" || r.sevenDay.status === "rejected") return "rejected";
  if (wholePercent(r.fiveHour.utilization) >= at) return "five-hour";
  if (wholePercent(r.sevenDay.utilization) >= at) return "weekly";
  return undefined;
}

/**
 * A utilization in whole percent, floored digit by digit from the number as the reserve file holds
 * it, as the briefing's `utilization_pct` reads it (0.57 * 100 is 56.99… in floating point, and
 * 0.56995 is 56): `1` or more is 100; `0.<digits>` their first two; anything else (`1e-7`) 0.
 */
function wholePercent(u: number): number {
  if (u >= 1) return 100;
  const m = /^0\.(\d+)$/.exec(String(u));
  return m === null ? 0 : Number(`${m[1] ?? ""}0`.slice(0, 2));
}

/**
 * True when a start would take a reading: none on file, one 10 minutes old or older, or one a
 * window of which has reached its `resetsAt`. An unknown reading under 10 minutes old needs none.
 * (Q34's `utilization-falls` was `yes`: a window past the line by utilization keeps no reading.)
 */
export function needsReading(f: ReserveFile | undefined, _at: number, nowMs: number): boolean {
  if (f?.reading === undefined || f.readAt === undefined) return true;
  const age = nowMs - Date.parse(f.readAt);
  if (!(age >= 0 && age < READING_FRESH_MS)) return true;
  if (f.reading === "unknown") return false;
  return [f.reading.fiveHour, f.reading.sevenDay].some((w) => w.resetsAt * 1000 <= nowMs);
}

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * The exclusion a run's final record sets for its engine: `stopped-limit` until the later of its
 * `resetsAt` and 60 minutes after its end; `not-logged-in` or `engine-logged-out` for 60 minutes;
 * `engine-login-failed` for 10. One that ends no later than the one on file is none. A `done` that
 * started after the end that set the one on file is `ran`, which clears it. Anything else is none.
 */
export function exclusionFrom(r: RunRecord, onFile: Exclusion | undefined): Exclusion | undefined {
  if (r.endedAt === undefined || !isTime(r.endedAt)) return undefined;
  const end = Date.parse(r.endedAt);
  const live = onFile !== undefined && onFile.code !== "ran";
  if (r.state === "done") {
    return live && Date.parse(r.startedAt) > Date.parse(onFile.endedAt) ? { code: "ran", endedAt: r.endedAt } : undefined;
  }
  let next: Exclusion | undefined;
  if (r.state === "stopped-limit") {
    const reset = r.resetsAt !== undefined ? Date.parse(r.resetsAt) : Number.NaN;
    next = { code: "limit", endedAt: r.endedAt, until: iso(Math.max(Number.isFinite(reset) ? reset : 0, end + 60 * MINUTE)) };
  } else if (r.state === "failed" && (r.reason === "not-logged-in" || r.reason === "engine-logged-out")) {
    next = { code: "login", endedAt: r.endedAt, until: iso(end + 60 * MINUTE) };
  } else if (r.state === "failed" && r.reason === "engine-login-failed") {
    next = { code: "login-failed", endedAt: r.endedAt, until: iso(end + 10 * MINUTE) };
  }
  if (next === undefined) return undefined;
  if (live && onFile.until !== undefined && Date.parse(onFile.until) >= Date.parse(next.until ?? "")) return undefined;
  return next;
}

// ---------------------------------------------------------------------------------------------
// The alternatives

export type Alternative = { engine: Engine; model: string; effort: Effort; budget?: Budget; budgetNone: boolean };
/** No alternative: each engine's first failed test; `byFlags` when one failed only by `--model` or `--effort`. */
export type NoAlternative = { failed: Record<string, FailedTest>; byFlags?: true };

const MODEL_FAILURES = ["model-unmapped", "model-below-floor", "effort-unsupported"];

const quiet = (): Writable =>
  new Writable({
    write(_chunk, _encoding, done): void {
      done();
    },
  });

export interface AlternativesOptions {
  c: Effective;
  args: RunArgs;
  rc: { model: string; effort: Effort; fableFallback: boolean };
  /** The engine sharing the coordinator's subscription: skipped. */
  shared: Engine;
  /** `reserve.engines`, in its order. */
  names: readonly string[];
  engines: readonly Engine[];
  builders: readonly string[];
  l: Layout;
  io: RunIo;
  file: ReserveFile | undefined;
  nowMs: number;
  /** The dry run's: Claude's login is the file's, never `claude auth status`. */
  dryRun: boolean;
  /** Filled with the engines whose login passed. */
  loggedIn?: string[];
}

/** A `model` test's failure: the key and source, never the value. */
function modelFailure(c: Effective, args: RunArgs, role: string, engine: Engine, model: string, code: string): FailedTest {
  if (code === "effort-unsupported") {
    if (args.effort !== undefined) return { test: "model", key: "--effort", source: "command line" };
    const key = `roles.${role}.effort`;
    return { test: "model", key, source: c.values.get(key)?.source ?? "defaults" };
  }
  if (code === "model-below-floor") {
    const key = `engines.${engine.name}.models.${model}`;
    return { test: "model", key, source: c.values.get(key)?.source ?? "defaults" };
  }
  if (args.model !== undefined) return { test: "model", key: "--model", source: "command line" };
  const fable = `engines.${engine.name}.fable`;
  const kept = c.values.get(fable);
  // The engine's line keeping Fable there is what left the role's `fable` unmapped; a full
  // `claude-fable-*` name is the role's own line, which the table doesn't map.
  if (model === "fable" && kept !== undefined && kept.value !== "none") return { test: "model", key: fable, source: kept.source };
  const key = `roles.${role}.model`;
  return { test: "model", key, source: c.values.get(key)?.source ?? "defaults" };
}

/** The model and effort on `engine`, or its failed `model` test. */
function modelOn(o: AlternativesOptions, engine: Engine, args: RunArgs): { model: string; effort: Effort } | FailedTest {
  try {
    const m = withFableRule(o.c, args, o.rc, engine, o.builders, { ...o.io, stderr: quiet() });
    mappedModel(o.c, engine, m.model, m.effort);
    return { model: m.model, effort: m.effort };
  } catch (e) {
    const err = toFactoryError(e);
    if (!MODEL_FAILURES.includes(err.code)) throw e;
    return modelFailure(o.c, args, args.role, engine, args.model ?? o.rc.model, err.code);
  }
}

/** The budget on `engine`, or its failed `budget` test; `budgetNone` when the role's budget came from the shared engine's line alone. */
function budgetOn(o: AlternativesOptions, engine: Engine): { budget?: Budget; budgetNone: boolean } | FailedTest {
  const role = o.args.role;
  const own = o.c.values.has(`roles.${role}.run-budget`);
  const values = new Map(o.c.values);
  values.set(`roles.${role}.engine`, { value: engine.name, source: "reserve" });
  const budget = roleBudget({ ...o.c, values }, role);
  if (budget !== undefined && !engine.metered.includes(budget.unit)) {
    // `<key>@<source>`, and a stage line's source holds an `@` of its own (`stage:<s>@<layer>`).
    const at = budget.from.indexOf("@");
    return { test: "budget", key: at < 0 ? budget.from : budget.from.slice(0, at), source: at < 0 ? "" : budget.from.slice(at + 1) };
  }
  const before = own ? undefined : roleBudget(o.c, role);
  return { ...(budget !== undefined ? { budget } : {}), budgetNone: before !== undefined && budget === undefined };
}

/** Test 1: the engine's own readiness, with the workers' `PATH`; Claude's by `workerLoggedIn` (the file's, in a dry run). */
function loggedIn(o: AlternativesOptions, engine: Engine): boolean {
  if (engine.ready) {
    const path = workerPathOf(o.l, o.io.env, o.engines);
    return engine.ready(o.l, { ...o.io.env, ...(path !== undefined ? { PATH: path } : {}) }).state === "ok";
  }
  if (engine.name !== "claude") return true;
  // Never reached today: Claude is the one engine that shares the coordinator's subscription, and
  // the shared engine is never an alternative. Kept for a second such engine, with Claude then one.
  if (o.dryRun) return o.file?.loggedIn.includes(engine.name) === true;
  return workerLoggedIn(o.l, o.io.env) === "ok";
}

/** Test 4: the exclusion on file for `name` still running, as its failed test. */
function spentOn(o: AlternativesOptions, name: string): FailedTest | undefined {
  const ex = o.file?.exclusions[name];
  if (ex === undefined || ex.code === "ran" || ex.until === undefined || !(Date.parse(ex.until) > o.nowMs)) return undefined;
  return { test: "spent", code: ex.code, until: ex.until };
}

/**
 * The first engine of `reserve.engines` (the shared one skipped) that passes the four tests, in
 * order: 1 its login, 2 the role's model and effort on it (the Fable rule and its table), 3 the
 * role's budget in a unit it meters, 4 no exclusion on file still running. Else each engine's first
 * failed test.
 */
export function alternatives(o: AlternativesOptions): Alternative | NoAlternative {
  const failed: Record<string, FailedTest> = {};
  let byFlags = false;
  let found: Alternative | undefined;
  for (const name of o.names) {
    const engine = o.engines.find((e) => e.name === name);
    if (engine === undefined || engine.name === o.shared.name) continue;
    if (!loggedIn(o, engine)) {
      failed[name] ??= { test: "login" };
      continue;
    }
    o.loggedIn?.push(name);
    if (found !== undefined) continue;
    const m = modelOn(o, engine, o.args);
    if ("test" in m) {
      // `usage-reserved` only where the role's own model and effort pass tests 2 to 4 there.
      if (o.args.model !== undefined || o.args.effort !== undefined) {
        const plain: RunArgs = { ...o.args };
        delete plain.model;
        delete plain.effort;
        if (!("test" in modelOn(o, engine, plain)) && !("test" in budgetOn(o, engine)) && spentOn(o, name) === undefined) byFlags = true;
      }
      failed[name] = m;
      continue;
    }
    const b = budgetOn(o, engine);
    if ("test" in b) {
      failed[name] = b;
      continue;
    }
    const spent = spentOn(o, name);
    if (spent !== undefined) {
      failed[name] = spent;
      continue;
    }
    found = { engine, model: m.model, effort: m.effort, ...b };
  }
  if (found !== undefined) return found;
  return byFlags ? { failed, byFlags: true } : { failed };
}

// ---------------------------------------------------------------------------------------------
// The reading run

export interface ReadingIo {
  /** How long the run may take before it is killed (SIGKILL): `READING_CAP_MS` unless a test sets it. */
  capMs: number;
  /** The folder the run's own temp folder is made in. */
  parent: string;
  /**
   * The workers' sandbox and environment for a process working in `clone` with `runTmp` its temp:
   * the command line's start (`sandbox-exec -f <profile> <claude>`), its environment, and its marker.
   */
  wrap(clone: string, runTmp: string, profileDir: string): { argv: string[]; env: Record<string, string>; marker: string };
}

/**
 * One reading (spec 5.6.7): `claude` with `READING_ARGS`, in the workers' environment and sandbox,
 * in an empty folder of its own removed after, killed (SIGKILL) at `io.capMs`. Its first top-level
 * `rate_limit_event`, read strictly; a failure, a kill or no event is `unknown`.
 */
export function readingRun(_l: Layout, _env: NodeJS.ProcessEnv, io: ReadingIo): RateLimitReading | "unknown" {
  let base: string | undefined;
  try {
    mkdirSync(io.parent, { recursive: true });
    base = mkdtempSync(join(io.parent, ".reading-"));
    const clone = join(base, "work");
    const runTmp = join(base, "tmp");
    mkdirSync(clone);
    mkdirSync(runTmp);
    const w = io.wrap(clone, runTmp, base);
    const [program = "", ...rest] = w.argv;
    const r = spawnSync(program, [...rest, ...READING_ARGS], {
      cwd: clone,
      env: w.env,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: io.capMs,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024 * 1024,
    });
    try {
      reapMarked(w.marker, 5_000);
    } catch {
      // A process the run left that won't end: its reading still stands, or doesn't.
    }
    if (r.error !== undefined || typeof r.stdout !== "string") return "unknown";
    for (const line of r.stdout.split("\n")) {
      const got = readRateLimit(line);
      if (got !== undefined) return got;
    }
    return "unknown";
  } catch {
    return "unknown";
  } finally {
    if (base !== undefined) rmSync(base, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// What is shown

const pct = (w: Window): number => Math.round(w.utilization * 100);

/** `HH:MM`, local time. */
export function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const ago = (readAt: string, nowMs: number): string => `${Math.max(0, Math.floor((nowMs - Date.parse(readAt)) / MINUTE))} min ago`;

/** A failed test, as said: `copilot: no login`, `copilot: limit until 15:40`. Values come from `valueOf`, never the file. */
export function failedText(engine: string, t: FailedTest, valueOf: (key: string) => string | undefined): string {
  const head = `${engine}: `;
  const at = t.until !== undefined ? clock(Date.parse(t.until)) : "?";
  switch (t.test) {
    case "login":
      return `${head}no login`;
    case "spent":
      if (t.code === "login") return `${head}login refused until ${at}`;
      if (t.code === "login-failed") return `${head}login failed until ${at}`;
      return `${head}limit until ${at}`;
    case "budget": {
      const value = t.key !== undefined ? valueOf(t.key) : undefined;
      return `${head}${t.key ?? "run-budget"}${value !== undefined ? ` = ${value}` : ""} (${t.source ?? "?"}) isn't metered there`;
    }
    case "model": {
      const key = t.key ?? "model";
      const what = key.endsWith("effort")
        ? "isn't taken there"
        : /^engines\.[^.]+\.models\./.test(key)
          ? "is below the floor there"
          : "isn't in its table";
      return `${head}${key} (${t.source ?? "?"}) ${what}`;
    }
  }
}

/** Each engine's failed test, as said, comma-joined. */
export function failedList(failed: Record<string, FailedTest>, valueOf: (key: string) => string | undefined): string {
  const list = Object.entries(failed).map(([engine, t]) => failedText(engine, t, valueOf));
  return list.length === 0 ? "reserve.engines names no other engine" : list.join(", ");
}

/** The reading's windows, `five-hour 84%, weekly 31%`, with `rejected, ` first when it is. */
function windowsText(r: RateLimitReading): string {
  const rejected = r.status === "rejected" || r.fiveHour.status === "rejected" || r.sevenDay.status === "rejected";
  return `${rejected ? "rejected, " : ""}five-hour ${pct(r.fiveHour)}%, weekly ${pct(r.sevenDay)}%`;
}

/** What the stderr line says of the reading: `five-hour 84%`, `weekly 81%`, `rejected`, `usage unknown`. */
export function whyText(reason: ReserveReason, r: RateLimitReading | "unknown" | undefined): string {
  if (reason === "unknown" || r === undefined || r === "unknown") return "usage unknown";
  if (reason === "rejected") return "rejected";
  return reason === "five-hour" ? `five-hour ${pct(r.fiveHour)}%` : `weekly ${pct(r.sevenDay)}%`;
}

/** The record's windows, in whole percent. */
export function windowsOf(r: RateLimitReading | "unknown" | undefined): RecordReserve["windows"] {
  return r === undefined || r === "unknown" ? {} : { fiveHour: pct(r.fiveHour), sevenDay: pct(r.sevenDay) };
}

/** A move's budget part: `budget: none on copilot`, only where the budget differs. */
export function budgetPart(alt: Alternative, before: Budget | undefined): string | undefined {
  if (alt.budgetNone) return `budget: none on ${alt.engine.name}`;
  const same = alt.budget?.cap === before?.cap && alt.budget?.unit === before?.unit;
  if (same) return undefined;
  return alt.budget === undefined ? `budget: none on ${alt.engine.name}` : `budget: ${alt.budget.cap} ${alt.budget.unit}`;
}

/**
 * The dry run's `reserve:` line (Global Constraints): `off`, `not shared`, `stale`, `unknown`,
 * `past` or `under`, with the move or `no alternative (…)`.
 */
export function reserveLine(o: {
  at: number | "off";
  sharing: "shared" | "separate";
  file: ReserveFile | undefined;
  nowMs: number;
  alt: Alternative | NoAlternative;
  from: string;
  before: Budget | undefined;
  valueOf: (key: string) => string | undefined;
}): string {
  if (o.at === "off") return "reserve: off";
  if (o.sharing === "separate") return "reserve: not shared";
  const { file, alt } = o;
  const moveTo = (withModel: boolean): string => {
    if (!("engine" in alt)) return `no alternative (${failedList(alt.failed, o.valueOf)})`;
    const budget = budgetPart(alt, o.before);
    const parts = [...(withModel ? [`${alt.model} at ${alt.effort}`] : []), ...(budget !== undefined ? [budget] : [])];
    return `from ${o.from} to ${alt.engine.name}${parts.length > 0 ? ` (${parts.join("; ")})` : ""}`;
  };
  const reading = file?.reading;
  if (needsReading(file, o.at, o.nowMs)) {
    let had = "no reading on file";
    if (reading === "unknown" && file?.readAt !== undefined) had = `reading failed ${ago(file.readAt, o.nowMs)}`;
    else if (reading !== undefined && reading !== "unknown" && file?.readAt !== undefined) {
      const w = reading.fiveHour.utilization >= reading.sevenDay.utilization ? ["five-hour", reading.fiveHour] as const : ["weekly", reading.sevenDay] as const;
      had = `${w[0]} ${pct(w[1])}% read ${ago(file.readAt, o.nowMs)}`;
    }
    if (!("engine" in alt)) return `reserve: stale (${had}): ${moveTo(true)}`;
    return `reserve: stale (a start would take a reading; ${had})`;
  }
  if (reading === "unknown" || reading === undefined || file?.readAt === undefined) {
    return `reserve: unknown (reading failed ${file?.readAt !== undefined ? ago(file.readAt, o.nowMs) : "?"}): ${moveTo(false)}`;
  }
  const head = `${windowsText(reading)}, at ${o.at}%; read ${ago(file.readAt, o.nowMs)}`;
  if (pastLine(reading, o.at, o.nowMs) !== undefined) return `reserve: past (${head}): ${moveTo(true)}`;
  return `reserve: under (${head}): ${"engine" in alt ? `alternative ${alt.engine.name}` : moveTo(true)}`;
}

// ---------------------------------------------------------------------------------------------
// The decision (R182's order)

/** What the reserve settled for a run: the dry run's line, the move, and what the claim writes. */
export interface PlanReserve {
  at: number | "off";
  sharing: "shared" | "separate";
  /** The dry run's `reserve:` line. */
  line: string;
  /** The move, when the run moves. */
  move?: Alternative & { record: RecordReserve; why: string; at: number };
  /** What the start writes to `runs/reserve.json`, under the runs' lock with its claim. */
  write: (f: ReserveFile | undefined) => ReserveFile;
}

export interface DecideOptions {
  c: Effective;
  args: RunArgs;
  rc: { model: string; effort: Effort; fableFallback: boolean };
  engine: Engine;
  engines: readonly Engine[];
  builders: readonly string[];
  l: Layout;
  io: RunIo;
  runsDir: string;
  /** The reading run's seam: built only when a reading is taken. */
  readingIo: () => ReadingIo;
}

/**
 * R182's order, for a role on the engine that shares the coordinator's subscription (none else
 * reads or writes the reserve, or runs `claude`): the line (`off` writes only that); the sharing
 * (`separate` writes its verdict and stops; under `auto`, the verdict on file under 10 minutes old,
 * else the compare); the four tests per engine; then, only with an alternative, the reading (the
 * file's, else a reading run, outside the runs' lock, its reading written as it ends, under the lock (one try, no wait),
 * if newer). Past the line, or unknown, the run moves.
 * A dry run reads the file alone: no `claude`, nothing written. `usage-reserved` (65) when the
 * role's own model has an alternative but `--model` or `--effort` has none.
 */
export function decide(o: DecideOptions): PlanReserve | undefined {
  const { engine, io, args } = o;
  if (engine.sharesCoordinator === undefined) return undefined;
  const s = reserveSettings(o.c, o.engines);
  const file = readReserve(o.runsDir);
  const nowMs = (io.nowMs ?? Date.now)();
  const dryRun = args.dryRun === true;
  if (s.at === "off") {
    return { at: "off", sharing: "shared", line: "reserve: off", write: (f) => ({ ...baseFile(f, "off"), line: "off" }) };
  }
  const at = s.at;
  let account: ReserveFile["account"];
  let sharing: "shared" | "separate";
  if (s.account !== "auto") sharing = s.account;
  else if (dryRun) sharing = file?.account?.verdict === "separate" ? "separate" : "shared";
  else {
    const kept = file?.account;
    const age = kept !== undefined ? nowMs - Date.parse(kept.at) : Number.NaN;
    if (kept !== undefined && age >= 0 && age < VERDICT_FRESH_MS) sharing = kept.verdict === "separate" ? "separate" : "shared";
    else {
      const verdict = engine.sharesCoordinator(o.l, io.env, io.accountIo);
      account = { verdict, at: iso(nowMs) };
      sharing = verdict === "separate" ? "separate" : "shared";
    }
  }
  const keep = (f: ReserveFile | undefined): ReserveFile => ({
    ...baseFile(f, at),
    line: at,
    sharing,
    ...(account !== undefined ? { account } : {}),
  });
  if (sharing === "separate") return { at, sharing, line: "reserve: not shared", write: keep };

  const loggedIn: string[] = [];
  const alt = alternatives({
    c: o.c,
    args,
    rc: o.rc,
    shared: engine,
    names: s.engines,
    engines: o.engines,
    builders: o.builders,
    l: o.l,
    io,
    file,
    nowMs,
    dryRun,
    loggedIn,
  });
  const before = roleBudget(o.c, args.role);
  const valueOf = (key: string): string | undefined => o.c.values.get(key)?.value;
  const line = reserveLine({ at, sharing, file, nowMs, alt, from: engine.name, before, valueOf });

  let reading = file?.reading;
  let readAt = file?.readAt;
  let fresh: { reading: RateLimitReading | "unknown"; readAt: string; readFrom: string } | undefined;
  // With no alternative, a reading is taken only to know whether `--model` or `--effort` is refused.
  const wanted = "engine" in alt || alt.byFlags === true;
  if (wanted && !dryRun && needsReading(file, at, nowMs)) {
    reading = readingRun(o.l, io.env, o.readingIo());
    readAt = iso((io.nowMs ?? Date.now)());
    const got = { reading, readAt, readFrom: "reading" };
    fresh = got;
    // Written at once, under the lock, if newer: a start refused after it still keeps its reading.
    // One try, never a wait: a stop is not heard while this start is synchronous.
    try {
      writeReserve(o.runsDir, (f) => withReading(f, got, at), 0);
    } catch {
      // Not written now: the claim writes it with the rest.
    }
  }
  const reason = dryRun && needsReading(file, at, nowMs) ? undefined : pastLine(reading, at, nowMs);
  const role = args.role;
  const verdict = "engine" in alt ? { engine: alt.engine.name } : { failed: alt.failed };
  const write = (f: ReserveFile | undefined): ReserveFile => {
    const base = keep(f);
    const next: ReserveFile = { ...base, loggedIn: [...loggedIn], roles: { ...base.roles, [role]: verdict } };
    return fresh !== undefined ? withReading(next, fresh, at) : next;
  };
  if (reason === undefined) return { at, sharing, line, write };
  if (!("engine" in alt)) {
    if (alt.byFlags === true) {
      const why = `${whyText(reason, reading)}, at ${at}%${readAt !== undefined ? `; read ${ago(readAt, nowMs)}` : ""}`;
      const flags = args.model !== undefined ? `--model ${args.model}` : `--effort ${args.effort ?? ""}`;
      throw refuse(
        "usage-reserved",
        `the coordinator's Claude subscription is past its reserve (${why}): ${flags} has no alternative ` +
          `(${failedList(alt.failed, valueOf)}), where the role's own model has one`,
      );
    }
    return { at, sharing, line, write };
  }
  const record: RecordReserve = { from: engine.name, reason, windows: windowsOf(reading), ...(readAt !== undefined ? { readAt } : {}) };
  return { at, sharing, line, write, move: { ...alt, record, why: whyText(reason, reading), at } };
}

/** The stderr line of a moved run, once claimed. */
export function moveNote(id: string, role: string, r: PlanReserve, model: string, effort: string): string | undefined {
  const m = r.move;
  if (m === undefined) return undefined;
  const budget = m.budgetNone ? `; budget: none on ${m.engine.name}` : "";
  return (
    `factory-run: ${id}: the coordinator's Claude subscription is past its reserve (${m.why}, at ${m.at}%): ` +
    `${role} runs on ${m.engine.name} (${model} at ${effort})${budget}\n`
  );
}

/**
 * A Claude worker's readings (spec 5.6.7): the last top-level `rate_limit_event` read strictly,
 * with its arrival time, written to the file under the runs' lock, only if newer, at most once a
 * minute, and its last at the run's end (`flush`). Never throws.
 */
export class WorkerReadings {
  #last: { reading: RateLimitReading | "unknown"; atMs: number } | undefined;
  #writtenAtMs: number | undefined;
  #writtenFor: number | undefined;
  #changedFor: number | undefined;
  readonly #runsDir: string;
  readonly #runId: string;
  readonly #line: number | "off";

  constructor(runsDir: string, runId: string, line: number | "off") {
    this.#runsDir = runsDir;
    this.#runId = runId;
    this.#line = line;
  }

  /** One event of the worker's log, `parseLine`'s value or its line's text, read at `atMs`. */
  line(event: unknown, atMs: number): void {
    let got: RateLimitReading | "unknown" | undefined;
    try {
      got = rateLimitOf(event);
    } catch {
      return;
    }
    if (got === undefined) return;
    this.#last = { reading: got, atMs };
    if (this.#writtenAtMs === undefined || atMs - this.#writtenAtMs >= WORKER_WRITE_MS) this.#write();
  }

  /** The last reading, if it isn't written yet. */
  flush(): void {
    if (this.#last !== undefined && this.#writtenFor !== this.#last.atMs) this.#write();
  }

  /**
   * The change that writes the last reading, for a write of the caller's; the caller calls
   * `commit` once that write has landed, so a write that fails leaves the reading to the next.
   */
  change(f: ReserveFile | undefined): ReserveFile | undefined {
    const last = this.#last;
    if (last === undefined || this.#writtenFor === last.atMs) return f;
    this.#changedFor = last.atMs;
    return withReading(f, { reading: last.reading, readAt: iso(last.atMs), readFrom: this.#runId }, this.#line);
  }

  /** The reading `change` gave is written. */
  commit(): void {
    if (this.#changedFor !== undefined) this.#writtenFor = this.#changedFor;
    this.#changedFor = undefined;
  }

  #write(): void {
    const last = this.#last;
    if (last === undefined) return;
    this.#writtenAtMs = last.atMs;
    try {
      // One try, never a wait: this runs in the worker's line reader, which must not block the
      // runner (the Stopper, the time cap). A busy lock leaves the reading to the next write.
      writeReserve(this.#runsDir, (f) => this.change(f), 0);
      this.commit();
    } catch {
      // A reading not written now: the next minute's event or the run's end writes it.
    }
  }
}

/** How long a run's end waits for the runs' lock, off the thread, before leaving its write. */
export const END_WAIT_MS = 5_000;
const END_RETRY_MS = 50;

/**
 * At a run's end: the worker's last reading, and the exclusion its final record sets for its
 * engine, in one write under the runs' lock, to the file a start made; with none on file, nothing
 * (a run's end never invents the line or the sharing, R182). Nothing changed writes nothing. Never
 * throws, and never waits for the lock synchronously: one try at a time, the waits between them on
 * the event loop (so a stop's signal is heard), at most `END_WAIT_MS`, and none once `stopped`
 * says so (a stop at the lock ends within its limits, fix 2).
 */
export async function atRunEnd(
  runsDir: string,
  rec: RunRecord,
  readings: WorkerReadings | undefined,
  stopped: () => boolean = () => false,
): Promise<void> {
  const deadline = Date.now() + END_WAIT_MS;
  try {
    const engine = rec.engine ?? "claude";
    const onFile = readReserve(runsDir);
    if (onFile === undefined) return;
    if (exclusionFrom(rec, onFile.exclusions[engine]) === undefined && readings === undefined) return;
    for (;;) {
      try {
        writeReserve(
          runsDir,
          (f) => {
            if (f === undefined) return f;
            const withRead = readings?.change(f) ?? f;
            const ex = exclusionFrom(rec, withRead.exclusions[engine]);
            if (ex === undefined) return withRead;
            return { ...withRead, exclusions: { ...withRead.exclusions, [engine]: ex } };
          },
          0,
        );
        readings?.commit();
        return;
      } catch (e) {
        if (toFactoryError(e).code !== "lock-busy" || stopped() || Date.now() >= deadline) return;
      }
      await new Promise((resolve) => setTimeout(resolve, END_RETRY_MS));
    }
  } catch {
    // The file not written: the next start decides on what is there.
  }
}
