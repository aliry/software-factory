import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { isObject, parseLine } from "../engines/claude.ts";
import type { Json } from "../engines/claude.ts";

/*
 * `factory-run --peek` (spec 5.6.2, S56): a live run's last events as the engine's own words, their
 * type, their subtype and a tool call's tool name, and never a byte of a worker's text, command,
 * path or output. It reads Claude's shapes (a `tool_use` block, answered by a `tool_result` block) and
 * Copilot's (an entry of `assistant.message`'s `data.toolRequests[]`, answered by a
 * `tool.execution_complete` event naming its `toolCallId`).
 */

/** How much of the log's end `--peek` reads. */
export const PEEK_TAIL = 256 * 1024;

/** How many events it prints. */
const EVENTS = 5;

/** An engine's word, printed only when it is a plain token: anything else is `?`. */
const WORD = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

const word = (v: unknown): string => (typeof v === "string" && WORD.test(v) ? v : "?");

/** A message event's content blocks (none for any other event, or a bare string). */
function blocks(e: Json): Json[] {
  const message = e.message;
  if (!isObject(message)) return [];
  const content = message.content;
  return Array.isArray(content) ? content.filter(isObject) : [];
}

interface Shown {
  type: string;
  subtype: string;
  /** A tool call's id, to find its result by. */
  callId?: string;
  note: string;
}

/** A Copilot `assistant.message`'s tool requests that carry an id. */
function toolRequests(e: Json): Json[] {
  const data = e.data;
  if (e.type !== "assistant.message" || !isObject(data) || !Array.isArray(data.toolRequests)) return [];
  return data.toolRequests.filter((r): r is Json => isObject(r) && typeof r.toolCallId === "string");
}

/**
 * One event's fields: `type`; its `subtype`, or for a Claude message, the kind of its first
 * `tool_use` block with the tool's name, else of its first block (`text` for a bare string); for a
 * Copilot `assistant.message` with tool requests, `tool_use` and the name of the first request no
 * later event answers (`answered`), else of its first; and, for a `result`, its `result_index`
 * when that is a whole number. One line shows one call: a later request's name isn't printed.
 */
function shown(e: Json, answered: ReadonlySet<string>): Shown {
  const type = word(e.type);
  const requests = toolRequests(e);
  if (requests.length > 0) {
    const call = requests.find((r) => !answered.has(r.toolCallId as string)) ?? requests[0];
    if (call !== undefined) return { type, subtype: `tool_use ${word(call.name)}`, callId: call.toolCallId as string, note: "" };
  }
  if (e.type === "assistant" || e.type === "user") {
    const message = e.message;
    if (isObject(message) && typeof message.content === "string") return { type, subtype: "text", note: "" };
    const all = blocks(e);
    const call = all.find((b) => b.type === "tool_use");
    if (call !== undefined) {
      const callId = typeof call.id === "string" ? call.id : undefined;
      return { type, subtype: `tool_use ${word(call.name)}`, callId, note: "" };
    }
    return { type, subtype: all.length > 0 ? word(all[0]?.type) : "", note: "" };
  }
  const subtype = e.subtype === undefined ? "" : word(e.subtype);
  const index = e.result_index;
  const note = e.type === "result" && typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? `index ${index}` : "";
  return { type, subtype, note };
}

/** The tool-call ids `e` answers: its `tool_result` blocks' (Claude), or a `tool.execution_complete`'s `data.toolCallId` (Copilot). */
function resultIds(e: Json): string[] {
  const data = e.data;
  if (e.type === "tool.execution_complete") return isObject(data) && typeof data.toolCallId === "string" ? [data.toolCallId] : [];
  return blocks(e).flatMap((b) => (b.type === "tool_result" && typeof b.tool_use_id === "string" ? [b.tool_use_id] : []));
}

/**
 * What `--peek` prints after `run <id> <role>: `: `last line <n> min ago`, from the log's time,
 * then its last five whole events, newest first, as `type`, `subtype` (a tool call's with its
 * tool's name) and a note, `(no result yet)` for a tool call no later result names, or a
 * `result`'s `index <n>`. `log` starts at a line's start; a last line with no line break after it
 * (half-written) is skipped, and so is a line that isn't a JSON object. Pure.
 */
export function peekLines(log: Buffer, nowMs: number, mtimeMs: number): string[] {
  const end = log.lastIndexOf(0x0a);
  const whole = end < 0 ? [] : log.subarray(0, end).toString("utf8").split("\n");
  const events = whole.flatMap((l): Json[] => {
    const e = parseLine(l);
    return e === undefined ? [] : [e];
  });
  const answered = new Set<string>();
  const lines: string[] = [];
  for (let i = events.length - 1; i >= 0 && lines.length < EVENTS; i--) {
    const e = events[i];
    if (e === undefined) continue;
    const s = shown(e, answered);
    const note = s.callId !== undefined && !answered.has(s.callId) ? "(no result yet)" : s.note;
    for (const id of resultIds(e)) answered.add(id);
    const text = note === "" ? `${s.type.padEnd(10)} ${s.subtype}` : `${s.type.padEnd(10)} ${s.subtype.padEnd(20)} ${note}`;
    lines.push(`  ${text}`.trimEnd());
  }
  const minutes = Math.max(0, Math.floor((nowMs - mtimeMs) / 60_000));
  return [`last line ${minutes} min ago`, ...lines];
}

/**
 * The log's last `PEEK_TAIL` bytes from its first whole line (a read that starts inside the file
 * drops everything through its first line break), and its modification time; undefined when there
 * is no log yet. Never follows a link: a log that isn't a regular file throws.
 */
export function readTail(path: string): { tail: Buffer; mtimeMs: number } | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`${path} is not a regular file`);
    const start = Math.max(0, st.size - PEEK_TAIL);
    const buf = Buffer.alloc(st.size - start);
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, start + got);
      if (n === 0) break;
      got += n;
    }
    let tail = buf.subarray(0, got);
    if (start > 0) {
      const nl = tail.indexOf(0x0a);
      tail = nl < 0 ? Buffer.alloc(0) : tail.subarray(nl + 1);
    }
    return { tail, mtimeMs: st.mtimeMs };
  } finally {
    closeSync(fd);
  }
}
