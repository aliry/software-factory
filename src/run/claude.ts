import { FactoryError } from "../lib/errors.ts";
import { ALLOWED_MODEL, EFFORTS } from "../config/resolve.ts";

/** The task prompt every worker gets; the brief itself is staged as a file. */
export const BRIEF_PROMPT = "Your brief is .factory-input/brief.md. Read it first; it is your task.";

/**
 * The `claude` arguments for a worker. The role prompt goes in by file (verified Q5), and R5's
 * permission flags work under `-p` (verified Q7). The model must be at the floor or above (R10):
 * anything else throws `model-below-floor` (exit 65), and `--fallback-model` is never passed.
 * The effort always goes in, and must be a known one (`bad-effort`, exit 65).
 */
export function claudeArgs(o: { model: string; effort: string; promptFile: string }): string[] {
  if (!ALLOWED_MODEL.test(o.model)) {
    throw new FactoryError("model-below-floor", `model ${o.model} is below the floor`, 65);
  }
  if (!EFFORTS.some((e) => e === o.effort)) {
    throw new FactoryError("bad-effort", `effort ${o.effort} is not one of ${EFFORTS.join("|")}`, 65);
  }
  return [
    "-p",
    "--model",
    o.model,
    "--effort",
    o.effort,
    "--permission-mode",
    "auto",
    "--permission-prompts",
    "none",
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--append-system-prompt-file",
    o.promptFile,
    "--output-format",
    "stream-json",
    "--verbose",
    BRIEF_PROMPT,
  ];
}

export interface Outcome {
  state: "done" | "failed" | "stopped-limit";
  /** A code, never content. */
  reason: string;
  /** ISO 8601 with an offset. */
  resetsAt?: string;
  sessionId?: string;
  numTurns?: number;
  costUsd?: number;
}

/**
 * The usage-limit texts of an error `result` (verified Q12): `You've hit your <limit> · resets …`,
 * in either apostrophe, and the related phrases the binary carries. A fallback only: the
 * structured `rate_limit_event` comes first.
 */
export const LIMIT_PATTERNS: readonly RegExp[] = [
  /You['’]ve hit your [^·]*limit/,
  /usage limit reached/i,
  /You['’]ve reached your [^·]*limit/,
  /You['’]re out of usage credits/,
];

/** An error `result` that starts this way is a missing login, never a limit (verified Q10). */
export const NOT_LOGGED_IN = /^Not logged in/;

/** What a reason or a session id may look like, so no content reaches the run record. */
const CODE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const SESSION_ID = /^[A-Za-z0-9-]{1,128}$/;

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseLine(line: string): Json | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    const v: unknown = JSON.parse(line);
    return isObject(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function sessionOf(e: Json | undefined): string | undefined {
  const id = e?.session_id;
  return typeof id === "string" && SESSION_ID.test(id) ? id : undefined;
}

/** The largest distance from the epoch, in ms, that a Date can hold. */
const MAX_DATE_MS = 8.64e15;

function finiteNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/**
 * The run's outcome, from claude's exit code, its stream-json log and its stderr. Success or
 * failure comes from the last `result` event's `is_error`, never its `subtype` (verified Q6).
 * An error result is a usage limit when the last `rate_limit_event` was `rejected`, or its text
 * says so (verified Q12), and a missing login when its text says that (verified Q10). A
 * `sandbox_apply` failure in stderr means the runner itself was already in a sandbox.
 */
export function classify(exit: number | null, logLines: string[], stderr: string, now: Date): Outcome {
  if (stderr.includes("sandbox_apply")) return { state: "failed", reason: "nested-sandbox" };
  let init: Json | undefined;
  let result: Json | undefined;
  let rateLimit: Json | undefined;
  for (const line of logLines) {
    const e = parseLine(line.trim());
    if (e?.type === "system" && e.subtype === "init") init = e;
    else if (e?.type === "result") result = e;
    else if (e?.type === "rate_limit_event") rateLimit = isObject(e.rate_limit_info) ? e.rate_limit_info : undefined;
  }
  const details: Pick<Outcome, "sessionId" | "numTurns" | "costUsd"> = {};
  const sessionId = sessionOf(result) ?? sessionOf(init);
  const numTurns = finiteNumber(result?.num_turns);
  const costUsd = finiteNumber(result?.total_cost_usd);
  if (sessionId !== undefined) details.sessionId = sessionId;
  if (numTurns !== undefined) details.numTurns = numTurns;
  if (costUsd !== undefined) details.costUsd = costUsd;

  if (!result) return { state: "failed", reason: "no-result", ...details };
  if (result.is_error === true) {
    const text = typeof result.result === "string" ? result.result : "";
    if (NOT_LOGGED_IN.test(text)) return { state: "failed", reason: "not-logged-in", ...details };
    const rejected = rateLimit?.status === "rejected";
    if (rejected || LIMIT_PATTERNS.some((p) => p.test(text))) {
      const epoch = rejected ? finiteNumber(rateLimit?.resetsAt) : undefined;
      // An epoch outside what a Date can hold counts as absent (Intl would throw on it).
      const ms = epoch !== undefined && Math.abs(epoch * 1000) <= MAX_DATE_MS ? epoch * 1000 : undefined;
      const resetsAt = ms !== undefined ? isoInZone(ms, localZone()) : parseReset(text, now);
      return { state: "stopped-limit", reason: "usage-limit", ...(resetsAt ? { resetsAt } : {}), ...details };
    }
    const named = result.subtype !== "success" ? result.subtype : result.terminal_reason;
    return { state: "failed", reason: typeof named === "string" && CODE.test(named) ? named : "is-error", ...details };
  }
  if (exit === 0) return { state: "done", reason: "success", ...details };
  return { state: "failed", reason: exit === null ? "killed" : `exit-${exit}`, ...details };
}

// ---------------------------------------------------------------------------------------------
// Reset times

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  wd: number;
}

function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The wall-clock time at `ms` in `timeZone`. Throws RangeError for an unknown zone. */
function wallClock(ms: number, timeZone: string): Wall {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    weekday: "short",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(ms);
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
  return {
    y: Number(get("year")),
    mo: Number(get("month")),
    d: Number(get("day")),
    h: Number(get("hour")),
    mi: Number(get("minute")),
    s: Number(get("second")),
    wd: WEEKDAYS.indexOf(get("weekday").toLowerCase()),
  };
}

/** The zone's offset from UTC at `ms`, in minutes. */
function offsetMinutes(ms: number, timeZone: string): number {
  const w = wallClock(ms, timeZone);
  return Math.round((Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000) / 60000);
}

/** The instant whose wall-clock time in `timeZone` is the one given (days past the month's end roll over). */
function zonedInstant(timeZone: string, y: number, mo: number, d: number, h: number, mi: number): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - offsetMinutes(guess, timeZone) * 60000;
  return guess - offsetMinutes(first, timeZone) * 60000;
}

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/** `ms` as ISO 8601, in the wall-clock time of `timeZone` with its offset, to the second. */
function isoInZone(ms: number, timeZone: string): string {
  const w = wallClock(ms, timeZone);
  const off = offsetMinutes(ms, timeZone);
  const sign = off < 0 ? "-" : "+";
  const abs = Math.abs(off);
  const date = `${pad(w.y, 4)}-${pad(w.mo)}-${pad(w.d)}`;
  const time = `${pad(w.h)}:${pad(w.mi)}:${pad(w.s)}`;
  return `${date}T${time}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** `[<weekday> | <month> <day>[, <year>],] [at] <h>[:<mm>]<am|pm>`, as the binary's formatter writes it. */
const RESET_PHRASE = new RegExp(
  [
    "^(?:",
    "(?<wd>sun|mon|tue|wed|thu|fri|sat)[a-z]*\\.?\\s+",
    "|(?<mon>[a-z]{3})[a-z]*\\.?\\s+(?<day>\\d{1,2}),?\\s+(?:(?<year>\\d{4}),?\\s+)?",
    ")?(?:at\\s+)?(?<h>\\d{1,2})(?::(?<mi>\\d{2}))?\\s*(?<ap>am|pm)$",
  ].join(""),
  "i",
);

/**
 * The reset time in a limit message, as ISO 8601 with an offset, or undefined. It reads the
 * epoch form (`…|<unix seconds>`) and the binary's text forms (verified Q12): `resets 3pm`,
 * `3:45pm`, `Mon 12:00am`, `Nov 25, 3pm`, `Nov 25, 2027, 3pm`, each with an optional
 * ` (<IANA zone>)`. A time with no zone is local. A time with no date is the next one after `now`.
 */
export function parseReset(text: string, now: Date): string | undefined {
  const epoch = /\|(\d{9,12})\b/.exec(text);
  if (epoch?.[1]) return isoInZone(Number(epoch[1]) * 1000, localZone());
  const said = /resets ([^·]+)/.exec(text)?.[1]?.trim();
  if (!said) return undefined;
  const zoned = /^(.*?)\s*\(([A-Za-z0-9_+\-/]+)\)$/.exec(said);
  const phrase = zoned?.[1] ?? said;
  const zone = zoned?.[2] ?? localZone();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    return undefined;
  }
  const g = RESET_PHRASE.exec(phrase)?.groups;
  if (!g || g.h === undefined || g.ap === undefined) return undefined;
  const hour12 = Number(g.h);
  const minute = g.mi === undefined ? 0 : Number(g.mi);
  if (hour12 < 1 || hour12 > 12 || minute > 59) return undefined;
  const hour = (hour12 % 12) + (g.ap.toLowerCase() === "pm" ? 12 : 0);
  const nowMs = now.getTime();
  const today = wallClock(nowMs, zone);
  const at = (y: number, mo: number, d: number): number => zonedInstant(zone, y, mo, d, hour, minute);

  let t: number;
  if (g.mon !== undefined && g.day !== undefined) {
    const mo = MONTHS.indexOf(g.mon.toLowerCase()) + 1;
    const day = Number(g.day);
    if (mo === 0 || day < 1 || day > 31) return undefined;
    const year = g.year === undefined ? today.y : Number(g.year);
    t = at(year, mo, day);
    if (g.year === undefined && t <= nowMs) t = at(year + 1, mo, day);
    if (wallClock(t, zone).d !== day) return undefined;
  } else if (g.wd !== undefined) {
    const ahead = (WEEKDAYS.indexOf(g.wd.toLowerCase()) - today.wd + 7) % 7;
    t = at(today.y, today.mo, today.d + ahead);
    if (t <= nowMs) t = at(today.y, today.mo, today.d + ahead + 7);
  } else {
    t = at(today.y, today.mo, today.d);
    if (t <= nowMs) t = at(today.y, today.mo, today.d + 1);
  }
  return isoInZone(t, zone);
}
