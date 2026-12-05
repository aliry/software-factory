import { renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import { checkDir, readRegular } from "../lib/no-link.ts";
import { sharedMemoryDir } from "../lib/owner-paths.ts";
import { realpathLoose } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { withLock } from "../run/lock.ts";

/*
 * The memory's stores (spec 5.3.1, 5.3.2): `memory/memory.md` in the workspace and the owner's
 * shared one, each a `# Memory` heading and then events, each a block after a blank line:
 *
 *   ## <id> · <add|verify|retire> · <YYYY-MM-DD>
 *   - <key>: <value>
 *   …
 *   (an add only: a blank line, then its body)
 *
 * An entry is the fold of its events. The file is append-only and written whole, under the store's
 * lock, through a temp file renamed into place, so a reader without the lock sees the old file or
 * the new one. Its parse is strict: anything it doesn't know is `bad-memory` (65), naming the line
 * it stopped at.
 */

export const MEMORY_ID = /^(mem|shared)-[1-9][0-9]{0,5}$/;
export const KINDS = ["lesson", "works", "fact", "owner"] as const;
export type Kind = (typeof KINDS)[number];
export const OUTCOMES = ["held", "no-effect", "worse"] as const;
const STATUSES = ["confirmed", "imported", "tentative"] as const;
/** The most bytes a body may hold (5.3.2). */
export const BODY_MAX = 600;
const HEADING = "# Memory";
const HEADER = /^## (\S+) · (add|verify|retire) · (\S+)$/;
const FIELD = /^- ([a-z]+): (.*)$/;
/** The control characters `escapeControls` escapes, but a tab and a newline: what no body may hold. */
export const BODY_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
/** Every control character `escapeControls` escapes: what no field's value may hold. */
export const VALUE_CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const ROLE = /^[a-z][a-z0-9-]*$/;
const TAG = /^[a-z0-9][a-z0-9-]*$/;

export type MemEvent = { id: string; event: "add" | "verify" | "retire"; date: string; fields: Map<string, string>; body: string };

export type Entry = {
  id: string;
  kind: Kind;
  roles: string[];
  tags: string[];
  source: string;
  from: string[];
  clearance: "open" | "hidden";
  status?: "confirmed" | "imported" | "tentative";
  said?: string;
  measure?: string;
  baseline?: string;
  verified?: { date: string; how: string };
  outcomes: { date: string; outcome: string; evidence: string }[];
  retired?: { date: string; why: string };
  body: string;
  added: string;
};

/** `bad-memory` (65): `<file>:<line>: <why>`, with the line's number and text for `list --raw`. */
export class BadMemory extends FactoryError {
  line: number;
  text: string;
  why: string;

  constructor(file: string, line: number, text: string, why: string) {
    super("bad-memory", `${file}:${line}: ${why}`, 65);
    this.line = line;
    this.text = text;
    this.why = why;
  }
}

const member = <T extends string>(list: readonly T[], v: string): v is T => (list as readonly string[]).includes(v);

/** `YYYY-MM-DD`, a real day. */
export function isDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** `now`'s day where the owner is, `YYYY-MM-DD`. */
export function localDate(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** A list field's items: none for `none`, else the items separated by `,`. */
function listOf(v: string): string[] {
  return v === "none" ? [] : v.split(",").map((s) => s.trim());
}

/** The keys an `add` may hold, in the order the tool writes them. */
const ADD_KEYS = ["kind", "roles", "tags", "source", "from", "clearance", "status", "said", "measure", "baseline", "verified", "replaces"];
const ADD_ALWAYS = ["kind", "roles", "tags", "source", "from", "clearance", "replaces"];
/** The keys only one kind's `add` holds, and must. */
const KIND_KEYS: Record<Kind, string[]> = { lesson: ["measure", "baseline"], works: [], fact: ["verified"], owner: ["status"] };
/** `said` goes only with an owner entry, and needn't. */
const KIND_OPTIONAL: Record<Kind, string[]> = { lesson: [], works: [], fact: [], owner: ["said"] };
const EVENT_KEYS: Record<MemEvent["event"], string[]> = { add: ADD_KEYS, verify: ["verified", "outcome", "evidence"], retire: ["why"] };

/** What is wrong with a field's value, by its key; undefined when nothing is. */
function valueProblem(key: string, v: string): string | undefined {
  if (v === "" || v !== v.trim()) return `${key} is empty or padded`;
  if (VALUE_CONTROL.test(v)) return `${key} holds a control character`;
  switch (key) {
    case "kind":
      return member(KINDS, v) ? undefined : `unknown kind: ${v}`;
    case "roles":
      return v.split(",").every((r) => ROLE.test(r.trim())) ? undefined : "roles is not a list of role names";
    case "tags":
      return v === "none" || v.split(",").every((t) => TAG.test(t.trim())) ? undefined : "tags is not none or a list of tags";
    case "from":
      return v === "none" || v.split(",").every((t) => t.trim() !== "") ? undefined : "from has an empty item";
    case "clearance":
      return v === "open" || v === "hidden" ? undefined : `unknown clearance: ${v}`;
    case "status":
      return member(STATUSES, v) ? undefined : `unknown status: ${v}`;
    case "said": {
      let said: unknown;
      try {
        said = JSON.parse(v);
      } catch {
        said = undefined;
      }
      return typeof said === "string" && said !== "" ? undefined : "said is not a quoted string";
    }
    case "replaces":
      return v === "none" || MEMORY_ID.test(v) ? undefined : "replaces is not an id or none";
    case "outcome":
      return member(OUTCOMES, v) ? undefined : `unknown outcome: ${v}`;
    default:
      return undefined;
  }
}

/** `verified: <date> (<how>)`'s parts. */
function checkOf(v: string): { date: string; how: string } | undefined {
  const m = /^(\S+) \((.+)\)$/.exec(v);
  return m && isDate(m[1] ?? "") ? { date: m[1] ?? "", how: m[2] ?? "" } : undefined;
}

/**
 * Parses a store's text: its events, in order, and the entries they fold into, in the order they
 * were added. Empty text is an empty store. Throws `BadMemory` at the first line it can't take: a
 * missing heading or blank line, a header or field it doesn't know, a key twice or missing, another
 * kind's field, a body over `BODY_MAX` bytes or with a `## ` line, an id added twice or named before
 * it is added, a verify or retire of a retired entry, the ids of two stores in one file.
 */
export function parseStore(text: string, file: string): { events: MemEvent[]; entries: Map<string, Entry> } {
  const events: MemEvent[] = [];
  const entries = new Map<string, Entry>();
  if (text === "") return { events, entries };
  const lines = text.split("\n");
  const last = lines.length - 1;
  const bad = (i: number, why: string): BadMemory => new BadMemory(file, i + 1, lines[i] ?? "", why);
  if (lines[0] !== HEADING) throw bad(0, `the file doesn't start with "${HEADING}"`);
  if (lines[last] !== "") throw bad(last, "the file doesn't end with a newline");
  let prefix: string | undefined;
  let i = 1;
  while (i < last) {
    if (lines[i] !== "") throw bad(i, "a block must follow a blank line");
    i++;
    const h = HEADER.exec(lines[i] ?? "");
    if (!h) throw bad(i, "not a block's header: ## <id> · add|verify|retire · <date>");
    const headerAt = i;
    const id = h[1] ?? "";
    const event = (h[2] ?? "add") as MemEvent["event"];
    const date = h[3] ?? "";
    if (!MEMORY_ID.test(id)) throw bad(i, `not an entry id: ${escapeControls(id)}`);
    if (!isDate(date)) throw bad(i, `not a date: ${escapeControls(date)}`);
    const p = id.split("-")[0] ?? "";
    if (prefix !== undefined && p !== prefix) throw bad(i, `${id} is another store's id`);
    prefix = p;
    i++;
    const fields = new Map<string, string>();
    const at = new Map<string, number>();
    while (i < last && (lines[i] ?? "").startsWith("- ")) {
      const f = FIELD.exec(lines[i] ?? "");
      if (!f) throw bad(i, "not a field: - <key>: <value>");
      const key = f[1] ?? "";
      const value = f[2] ?? "";
      if (!EVENT_KEYS[event].includes(key)) throw bad(i, `${event} holds no ${key}`);
      if (fields.has(key)) throw bad(i, `${key} twice`);
      const problem = valueProblem(key, value);
      if (problem !== undefined) throw bad(i, problem);
      fields.set(key, value);
      at.set(key, i);
      i++;
    }
    let body = "";
    if (event === "add") {
      if (lines[i] !== "" || i >= last) throw bad(headerAt, `${id}'s add has no body`);
      const start = i + 1;
      let end = start;
      while (end < last && !(lines[end] === "" && (lines[end + 1] ?? "").startsWith("## "))) {
        if ((lines[end] ?? "").startsWith("## ")) throw bad(end, "a body holds no line starting ## ");
        end++;
      }
      body = lines.slice(start, end).join("\n");
      if (body.trim() === "" || body !== body.replace(/^\n+|\n+$/g, "")) throw bad(start, `${id}'s body is empty, or starts or ends blank`);
      if (Buffer.byteLength(body) > BODY_MAX) throw bad(start, `${id}'s body is over ${BODY_MAX} bytes`);
      if (BODY_CONTROL.test(body)) throw bad(start, `${id}'s body holds a control character`);
      i = end;
    }
    const e: MemEvent = { id, event, date, fields, body };
    fold(entries, e, (key, why) => bad(key === undefined ? headerAt : (at.get(key) ?? headerAt), why));
    events.push(e);
  }
  return { events, entries };
}

/** Folds `e` into `entries`; `bad` makes the error, at a field's line or else the header's. */
function fold(entries: Map<string, Entry>, e: MemEvent, bad: (key: string | undefined, why: string) => BadMemory): void {
  const f = e.fields;
  const need = (keys: string[]): void => {
    const missing = keys.find((k) => !f.has(k));
    if (missing !== undefined) throw bad(undefined, `${e.id}'s ${e.event} has no ${missing}`);
  };
  if (e.event === "add") {
    if (entries.has(e.id)) throw bad(undefined, `${e.id} is added twice`);
    need(ADD_ALWAYS);
    const kind = (f.get("kind") ?? "") as Kind;
    need(KIND_KEYS[kind]);
    for (const key of f.keys()) {
      if (ADD_ALWAYS.includes(key) || KIND_KEYS[kind].includes(key) || KIND_OPTIONAL[kind].includes(key)) continue;
      throw bad(key, `a ${kind} holds no ${key}`);
    }
    if (kind === "fact" && f.get("verified") !== "no") throw bad("verified", "a fact is added verified: no");
    const entry: Entry = {
      id: e.id,
      kind,
      roles: listOf(f.get("roles") ?? ""),
      tags: listOf(f.get("tags") ?? "none"),
      source: f.get("source") ?? "",
      from: listOf(f.get("from") ?? "none"),
      clearance: f.get("clearance") === "open" ? "open" : "hidden",
      outcomes: [],
      body: e.body,
      added: e.date,
    };
    const status = f.get("status");
    if (status !== undefined && member(STATUSES, status)) entry.status = status;
    const said = f.get("said");
    if (said !== undefined) entry.said = JSON.parse(said) as string;
    const measure = f.get("measure");
    const baseline = f.get("baseline");
    if (measure !== undefined) entry.measure = measure;
    if (baseline !== undefined) entry.baseline = baseline;
    entries.set(e.id, entry);
    return;
  }
  const entry = entries.get(e.id);
  if (entry === undefined) throw bad(undefined, `${e.id} is named before it is added`);
  if (entry.retired) throw bad(undefined, `${e.id} is retired`);
  if (e.event === "retire") {
    need(["why"]);
    entry.retired = { date: e.date, why: f.get("why") ?? "" };
    return;
  }
  if (entry.kind === "fact") {
    need(["verified"]);
    const other = [...f.keys()].find((k) => k !== "verified");
    if (other !== undefined) throw bad(other, "a fact's verify holds verified alone");
    const check = checkOf(f.get("verified") ?? "");
    if (check === undefined) throw bad("verified", "not verified: <date> (<how>)");
    entry.verified = check;
    return;
  }
  if (entry.kind === "lesson") {
    need(["outcome", "evidence"]);
    if (f.has("verified")) throw bad("verified", "a lesson's verify holds outcome and evidence");
    entry.outcomes.push({ date: e.date, outcome: f.get("outcome") ?? "", evidence: f.get("evidence") ?? "" });
    return;
  }
  throw bad(undefined, `a ${entry.kind} entry is never verified`);
}

/** The block for `e`, ending in a newline. */
export function formatEvent(e: MemEvent): string {
  const fields = [...e.fields].map(([k, v]) => `- ${k}: ${v}\n`).join("");
  return `## ${e.id} · ${e.event} · ${e.date}\n${fields}${e.event === "add" ? `\n${e.body}\n` : ""}`;
}

/** One above the highest id with `prefix` the store ever added: ids are never reused. */
export function nextId(entries: ReadonlyMap<string, Entry>, prefix: "mem" | "shared"): string {
  let top = 0;
  for (const id of entries.keys()) {
    const [p, n] = id.split("-");
    if (p === prefix) top = Math.max(top, Number(n));
  }
  return `${prefix}-${top + 1}`;
}

export interface StoreRef {
  /** The store's folder, its lock beside the file. */
  dir: string;
  /** `<dir>/memory.md`. */
  file: string;
  /** The folder walked down from, a step at a time: the workspace, or the owner's config folder. */
  root: string;
  /** The lock's label (R153). */
  label: string;
  prefix: "mem" | "shared";
}

/** This factory's store: `<workspace>/memory/memory.md`. */
export function workspaceStore(workspace: string): StoreRef {
  const dir = join(workspace, "memory");
  return { dir, file: join(dir, "memory.md"), root: workspace, label: "memory", prefix: "mem" };
}

/** The owner's shared store, under the config folder's real path. */
export function sharedStore(l: Pick<Layout, "configRoot">): StoreRef {
  const root = realpathLoose(l.configRoot);
  const dir = sharedMemoryDir({ configRoot: root });
  return { dir, file: join(dir, "memory.md"), root, label: "shared memory", prefix: "shared" };
}

const UNREADABLE = "memory-unreadable";

/**
 * The store's text, `""` when its folder or file is absent; `memory-unreadable` (65) when the
 * folder, a folder above it under `root`, or the file is a link or not what it should be (R160).
 */
export function readStoreText(dir: string, root = dirname(dir)): string {
  if (!checkDir(dir, root, UNREADABLE)) return "";
  return readRegular(join(dir, "memory.md"), root, UNREADABLE) ?? "";
}

/**
 * The store in `dir` (`label` names it, as its lock does), read without the lock and parsed:
 * `memory-unreadable`, `bad-memory`. Only `memory.md` is read: a temp file beside it never is.
 */
export function readStore(
  dir: string,
  label: string,
  root = dirname(dir),
): { label: string; text: string; events: MemEvent[]; entries: Map<string, Entry> } {
  const text = readStoreText(dir, root);
  return { label, text, ...parseStore(text, join(dir, "memory.md")) };
}

export interface AppendIo {
  /** A crash, for the tests: thrown once the temp file is written, before the rename. */
  faultAt?: "temp-written";
  /** The lock's wait (`withLock`'s default when not given). */
  lockWaitMs?: number;
  /** The folder `dir` is checked from: `dir`'s parent when not given. */
  root?: string;
}

/**
 * Appends `events` to the store in `dir`, all in one write, under `withLock(dir, …, label)`: reads
 * the file again and, when `events` is a function, builds them from the store as read under the
 * lock (a new id, a check that a target is still active: a refusal it throws writes nothing), so
 * writers queue on the lock rather than fail. Checks that the whole new text parses (`bad-memory`;
 * nothing is written), writes it to `<dir>/.memory.md.<pid>.tmp` and renames that over
 * `memory.md`. The folder must exist (`factory-init` and `factory-upgrade` make it), else
 * `memory-unreadable` (65), as for a link.
 */
export function appendEvents(
  dir: string,
  label: string,
  events: MemEvent[] | ((entries: Map<string, Entry>) => MemEvent[]),
  io: AppendIo = {},
): void {
  const root = io.root ?? dirname(dir);
  if (!checkDir(dir, root, UNREADABLE)) {
    throw new FactoryError(UNREADABLE, `${dir} is missing: factory-init or factory-upgrade makes it`, 65);
  }
  const file = join(dir, "memory.md");
  withLock(
    dir,
    () => {
      const old = readStoreText(dir, root);
      const { entries } = parseStore(old, file);
      const added = typeof events === "function" ? events(entries) : events;
      const text = `${old === "" ? `${HEADING}\n` : old}${added.map((e) => `\n${formatEvent(e)}`).join("")}`;
      try {
        parseStore(text, file);
      } catch (e) {
        if (!(e instanceof BadMemory)) throw e;
        throw new FactoryError("bad-memory", `${file} changed while this write was prepared (${e.why}); run it again`, 65);
      }
      // A temp file with this pid is a crashed write's: the lock is this process's now.
      const tmp = join(dir, `.memory.md.${process.pid}.tmp`);
      rmSync(tmp, { force: true });
      writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
      if (io.faultAt === "temp-written") throw new Error("fault injected: the temp file is written, not renamed");
      renameSync(tmp, file);
    },
    io.lockWaitMs,
    label,
  );
}
