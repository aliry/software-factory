import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { MILESTONE_FORM, WORK_SLUG } from "../run/args.ts";
import { LEVEL_ALIASES, PRESETS } from "./resolve.ts";

/*
 * The autonomy window (spec 13.3, R77): a level the owner set for one scope or until one time,
 * which the coordinator records in the workspace and removes at the scope's last step. It moves
 * the factory's level, and through it the gates its preset fills, and nothing else. No run reads
 * it. The briefing reads the same file in bash: keep the two readers in step.
 */

/** The window's file, at the workspace's top folder. */
export const WINDOW_FILE = "autonomy-window";

export interface Window {
  /** The level, by its new name: an old one is renamed, as in `autonomy` (R83). */
  level: string;
  /** `milestone <id>` or `work <slug>`, for a scope window. */
  scope?: string;
  /** The end of a time window. */
  until?: Date;
  /** When the window opened, `YYYY-MM-DD HH:MM`, local. */
  started: string;
  /** The owner's decision that opened it, `D<NNNN>`. */
  decision: string;
}

/** The most of the file read: its four lines are under 200 bytes. */
const LIMIT = 1024;
/** A local time as the file writes one, in this century: the briefing's `date` reads no other years alike. */
const TIME = /^(20\d{2})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;

/** `s`, a local `YYYY-MM-DD HH:MM`, as a Date; undefined when it isn't one, or names no such minute. */
function localTime(s: string): Date | undefined {
  const m = TIME.exec(s);
  if (!m) return undefined;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = m.slice(1).map(Number);
  const d = new Date(year, month - 1, day, hour, minute);
  const two = (n: number): string => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return `${date} ${two(d.getHours())}:${two(d.getMinutes())}` === s ? d : undefined;
}

/**
 * The file's first LIMIT + 1 bytes; undefined when there is none; null when it isn't a plain file.
 * `O_NONBLOCK`, since opening a FIFO for reading waits for a writer: every `loadConfig` would hang.
 */
function readCapped(file: string): string | undefined | null {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
  }
  try {
    if (!fstatSync(fd).isFile()) return null;
    const buf = Buffer.alloc(LIMIT + 1);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * The workspace's window, read at `now` (R77). The file holds exactly four lines: `level: <level>`;
 * `scope: milestone <id>`, `scope: work <slug>` or `until: <YYYY-MM-DD HH:MM>`; `started:
 * <YYYY-MM-DD HH:MM>`; and `decision: D<NNNN>`, the times local and in the years 2000 to 2099,
 * with one newline at the end or none. No file is no window. Any other file, an empty one, a
 * symlink and what isn't a plain file included, is no window either, with `problem` naming its
 * first wrong line, as `autonomy-window:<line>` (line 1 when it can't be read), for
 * `factory-config check`: a bad window never stops a run, and the factory runs at its own level
 * until the coordinator fixes it. A scope window is in force until its file is removed; a time
 * window until its end, and not from then on.
 */
export function readWindow(workspace: string, now: Date): { window?: Window; inForce: boolean; problem?: string } {
  const text = readCapped(join(workspace, WINDOW_FILE));
  if (text === undefined) return { inForce: false };
  const bad = (line: number): { inForce: boolean; problem: string } => ({
    inForce: false,
    problem: `${WINDOW_FILE}:${line}`,
  });
  if (text === null) return bad(1);
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const [levelLine = "", reachLine = "", startedLine = "", decisionLine = ""] = lines;

  const levelMatch = /^level: (.*)$/.exec(levelLine)?.[1];
  const named = levelMatch === undefined ? undefined : (LEVEL_ALIASES.get(levelMatch) ?? levelMatch);
  if (named === undefined || !PRESETS.includes(named)) return bad(1);
  const level = named;

  let scope: string | undefined;
  let until: Date | undefined;
  const milestone = /^scope: milestone (.*)$/.exec(reachLine)?.[1];
  const work = /^scope: work (.*)$/.exec(reachLine)?.[1];
  const end = /^until: (.*)$/.exec(reachLine)?.[1];
  if (milestone !== undefined && MILESTONE_FORM.test(milestone)) scope = `milestone ${milestone}`;
  else if (work !== undefined && WORK_SLUG.test(work)) scope = `work ${work}`;
  else if (end !== undefined) until = localTime(end);
  if (scope === undefined && until === undefined) return bad(2);

  const started = /^started: (.*)$/.exec(startedLine)?.[1];
  if (started === undefined || localTime(started) === undefined) return bad(3);
  const decision = /^decision: (D\d{4})$/.exec(decisionLine)?.[1];
  if (decision === undefined) return bad(4);
  if (lines.length > 4) return bad(5);

  const reach = scope === undefined ? { until } : { scope };
  const window: Window = { level, ...reach, started, decision };
  return { window, inForce: until === undefined || now < until };
}
