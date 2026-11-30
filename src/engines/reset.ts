/* Reset times: when a usage limit lifts, from what the worker's CLI says. */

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

export function localZone(): string {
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
export function isoInZone(ms: number, timeZone: string): string {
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
