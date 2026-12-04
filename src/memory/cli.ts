import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gatherEvidence, laneOf } from "../bar/lane.ts";
import { knownRoles, memoryNumber } from "../config/resolve.ts";
import { OID } from "../guard/repo.ts";
import { confinedOut } from "../lib/confined-out.ts";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import { checkDir, readRegular } from "../lib/no-link.ts";
import { requireGatedFirst } from "../lib/owner-gate.ts";
import type { GateIo } from "../lib/owner-gate.ts";
import { layout } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { ROLE_NAME, RUN_ID_FORM, WORK_SLUG } from "../run/args.ts";
import { resolveRole } from "../run/roles.ts";
import { runFolders } from "../run/status.ts";
import { workContext } from "../work/context.ts";
import type { WorkContext } from "../work/context.ts";
import { clearanceOf, leakCheck, parseFrom, relPath } from "./clearance.ts";
import type { FromItem } from "./clearance.ts";
import { ownerAdd, ownerGate, ownerRetire, parseOwnerArgs } from "./owner.ts";
import { appendSection, candidates, ordered, renderSection } from "./render.ts";
import {
  BODY_CONTROL,
  BODY_MAX,
  BadMemory,
  KINDS,
  MEMORY_ID,
  OUTCOMES,
  VALUE_CONTROL,
  appendEvents,
  formatEvent,
  localDate,
  nextId,
  parseStore,
  readStore,
  readStoreText,
  sharedStore,
  workspaceStore,
} from "./store.ts";
import type { Entry, Kind, MemEvent, StoreRef } from "./store.ts";

/*
 * factory-memory (spec 5.3, 6.4): the coordinator's subcommands, each under an allow rule: `add`,
 * `verify`, `retire`, `list`, `show`, `brief` and `due`; and the owner's, behind the owner gate:
 * `owner add` and `owner retire` (`owner.ts`). Every refusal comes before the store's lock; the
 * write is `appendEvents`'. An entry's clearance follows the sources it names (`clearanceOf`, 5.3.5),
 * and an open body is leak-checked (`leakCheck`).
 */

export const USAGE = [
  'usage: factory-memory add --kind lesson|works|fact|owner --roles <r>[,<r>] [--tags <t>[,<t>]] [--from <ref>[,<ref>]|none] --owner-inferred "<what>"|--inferred "<what>"|--worker <run-id>|--repo <path>@<sha7> [--measure "<m>" --baseline "<b>"] [--replaces <id>] [--open-rewrite-of <id>] --body "<text>"',
  'usage: factory-memory verify <id> --how "<how>" | --outcome held|no-effect|worse --evidence "<counts, run ids>"',
  'usage: factory-memory retire <id> --why "<why>"',
  'usage: factory-memory owner add [--shared] --roles <r>[,<r>] [--tags <t>[,<t>]] --said "<words>" [--replaces <id>] --body "<text>"',
  'usage: factory-memory owner retire <id> --said "<words>"',
  "usage: factory-memory list [--role <r>] [--kind <k>] [--all] [--raw]",
  "usage: factory-memory show <id>",
  "usage: factory-memory brief --role <r> [--work <slug>] [--tags <t>[,<t>]] [--append <file>]",
  "usage: factory-memory due",
  "       (each takes [--workspace <dir>]; owner add and owner retire ask the owner, through the owner gate)",
].join("\n");

export type Source =
  | { type: "owner-inferred"; what: string }
  | { type: "inferred"; what: string }
  | { type: "worker"; run: string }
  | { type: "repo"; path: string; sha: string };

export type MemoryArgs =
  | {
      command: "add";
      workspace: string;
      kind: Kind;
      roles: string[];
      tags: string[];
      /** The `--from` items: `none` for `none`, empty for none given. */
      from: FromItem[] | "none";
      source: Source;
      measure?: string;
      baseline?: string;
      replaces?: string;
      openRewriteOf?: string;
      body: string;
    }
  | { command: "verify"; workspace: string; id: string; how: string }
  | { command: "verify"; workspace: string; id: string; outcome: (typeof OUTCOMES)[number]; evidence: string }
  | { command: "retire"; workspace: string; id: string; why: string }
  | { command: "list"; workspace: string; role?: string; kind?: Kind; all: boolean; raw: boolean }
  | { command: "show"; workspace: string; id: string }
  | { command: "brief"; workspace: string; role: string; work?: string; tags: string[]; append?: string }
  | { command: "due"; workspace: string }
  | { command: "owner-add"; workspace: string; shared: boolean; roles: string[]; tags: string[]; said: string; replaces?: string; body: string }
  | { command: "owner-retire"; workspace: string; id: string; said: string };

/**
 * In-process callers (the tests) may set the clock, a crash in the write and the lock's wait, catch
 * the output, and stand in for the owner gate's reads (`GateIo`).
 */
export type MemoryIo = Partial<GateIo> & {
  stdout?: (s: string) => void;
  stderr?: (s: string) => void;
  cwd?: string;
  now?: () => Date;
  faultAt?: "temp-written";
  lockWaitMs?: number;
  /** For the tests: run once a write is prepared, before its lock is taken (another writer's turn). */
  beforeLock?: () => void;
};

export function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** The most bytes a field's text may hold. */
const TEXT_MAX = 500;
const TAG = /^[a-z0-9][a-z0-9-]*$/;
const MAX_TAGS = 8;

const OPTIONS = {
  kind: { type: "string" },
  roles: { type: "string" },
  tags: { type: "string" },
  from: { type: "string" },
  "owner-inferred": { type: "string" },
  inferred: { type: "string" },
  worker: { type: "string" },
  repo: { type: "string" },
  measure: { type: "string" },
  baseline: { type: "string" },
  replaces: { type: "string" },
  "open-rewrite-of": { type: "string" },
  body: { type: "string" },
  how: { type: "string" },
  outcome: { type: "string" },
  evidence: { type: "string" },
  why: { type: "string" },
  role: { type: "string" },
  all: { type: "boolean" },
  raw: { type: "boolean" },
  work: { type: "string" },
  append: { type: "string" },
  workspace: { type: "string" },
} as const;

const TAKES: Record<string, readonly string[]> = {
  add: ["kind", "roles", "tags", "from", "owner-inferred", "inferred", "worker", "repo", "measure", "baseline", "replaces", "open-rewrite-of", "body"],
  verify: ["how", "outcome", "evidence"],
  retire: ["why"],
  list: ["role", "kind", "all", "raw"],
  show: [],
  brief: ["role", "work", "tags", "append"],
  due: [],
};

/** A single line of free text for `name`: not empty, no control character, at most `TEXT_MAX` bytes. */
function text(name: string, v: string): string {
  const t = v.trim();
  if (t === "") throw usage(`--${name} is empty`);
  if (VALUE_CONTROL.test(t)) throw usage(`--${name} holds a newline or a control character: one line of plain text`);
  if (Buffer.byteLength(t) > TEXT_MAX) throw usage(`--${name} is over ${TEXT_MAX} bytes`);
  return t;
}

export function idOf(what: string, v: string): string {
  if (!MEMORY_ID.test(v)) throw usage(`${what} is not an entry id (mem-<n> or shared-<n>): ${escapeControls(v)}`);
  return v;
}

const items = (v: string): string[] => v.split(",").map((s) => s.trim());

export function rolesOf(v: string): string[] {
  const roles = items(v);
  for (const r of roles) if (!ROLE_NAME.test(r)) throw usage(`not a role name: ${escapeControls(r)}`);
  return [...new Set(roles)];
}

export function tagsOf(v: string | undefined): string[] {
  if (v === undefined) return [];
  const tags = [...new Set(items(v))];
  for (const t of tags) {
    if (!TAG.test(t) || t === "none") throw new FactoryError("bad-tag", `not a tag (lower case letters, digits and -): ${escapeControls(t)}`, 64);
    if (t.startsWith("stage-")) throw new FactoryError("bad-tag", `${t}: a stage- tag is only migration 0003's, from preferences.md`, 64);
  }
  if (tags.length > MAX_TAGS) throw new FactoryError("bad-tag", `${tags.length} tags: at most ${MAX_TAGS}`, 64);
  return tags;
}

export function bodyOf(v: string): string {
  const body = v.replace(/^\n+|\n+$/g, "");
  if (body.trim() === "") throw usage("--body is empty");
  if (BODY_CONTROL.test(body)) throw usage("--body holds a control character");
  if (Buffer.byteLength(body) > BODY_MAX) {
    throw new FactoryError("memory-too-long", `the body is ${Buffer.byteLength(body)} bytes: at most ${BODY_MAX}`, 64);
  }
  if (body.split("\n").some((line) => line.startsWith("## "))) {
    throw new FactoryError("memory-too-long", "the body holds a line starting ## , which would start a block of its own", 64);
  }
  return body;
}

export function memoryKind(message: string): FactoryError {
  return new FactoryError("memory-kind", message, 64);
}

type Values = { [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]["type"] extends "boolean" ? boolean : string };

function parseAdd(v: Values, workspace: string): MemoryArgs {
  if (v.kind === undefined) throw usage("add needs --kind lesson|works|fact|owner");
  const kind = v.kind;
  if (!(KINDS as readonly string[]).includes(kind)) throw usage(`not a kind: ${escapeControls(kind)} (lesson, works, fact or owner)`);
  const k = kind as Kind;
  if (v["owner-inferred"] !== undefined && k !== "owner") throw memoryKind("--owner-inferred goes with --kind owner only");
  if (v.worker !== undefined && k !== "fact") throw memoryKind("--worker goes with --kind fact only");
  if (v.repo !== undefined && k !== "fact") throw memoryKind("--repo goes with --kind fact only");
  if ((v.measure !== undefined || v.baseline !== undefined) && k !== "lesson") throw memoryKind("--measure and --baseline go with --kind lesson only");
  if (k === "lesson" && (v.measure === undefined || v.baseline === undefined)) throw memoryKind("a lesson needs --measure and --baseline");
  if (k === "owner" && v["owner-inferred"] === undefined) {
    throw memoryKind("--kind owner needs --owner-inferred: a confirmed owner entry is factory-memory owner add's, at the owner's prompt");
  }
  const sources = (["owner-inferred", "inferred", "worker", "repo"] as const).filter((s) => v[s] !== undefined);
  if (sources.length !== 1) throw usage('give exactly one source: --owner-inferred "<what>", --inferred "<what>", --worker <run-id> or --repo <path>@<sha7>');
  if (v.roles === undefined) throw usage("add needs --roles <r>[,<r>]");
  const roles = rolesOf(v.roles);
  if ((k === "lesson" || k === "works") && v.from === undefined) {
    throw new FactoryError("memory-from-required", `a ${k === "works" ? '"works" entry' : "lesson"} needs --from: the runs, paths or entries it was drawn from, or none`, 64);
  }
  const tags = tagsOf(v.tags);
  const from = v.from === undefined ? [] : parseFrom(v.from, workspace);
  let source: Source;
  if (v["owner-inferred"] !== undefined) source = { type: "owner-inferred", what: text("owner-inferred", v["owner-inferred"]) };
  else if (v.inferred !== undefined) source = { type: "inferred", what: text("inferred", v.inferred) };
  else if (v.worker !== undefined) {
    if (!RUN_ID_FORM.test(v.worker)) throw usage(`--worker is not a run id: ${escapeControls(v.worker)}`);
    source = { type: "worker", run: v.worker };
  } else {
    const m = /^(.+)@([^@]+)$/.exec(v.repo ?? "");
    if (!m) throw usage(`--repo is not <path>@<sha7>: ${escapeControls(v.repo ?? "")}`);
    source = { type: "repo", path: relPath("--repo's path", m[1] ?? ""), sha: m[2] ?? "" };
  }
  if (v.body === undefined) throw usage('add needs --body "<text>"');
  const a: MemoryArgs = { command: "add", workspace, kind: k, roles, tags, from, source, body: bodyOf(v.body) };
  if (v.measure !== undefined) a.measure = text("measure", v.measure);
  if (v.baseline !== undefined) a.baseline = text("baseline", v.baseline);
  if (v.replaces !== undefined) a.replaces = idOf("--replaces", v.replaces);
  if (v["open-rewrite-of"] !== undefined) a.openRewriteOf = idOf("--open-rewrite-of", v["open-rewrite-of"]);
  return a;
}

/** `brief`'s options: a role a brief may go to, a work's slug, tags in `add`'s form, a file to append to. */
function parseBrief(v: Values, workspace: string): MemoryArgs {
  if (v.role === undefined) throw usage("brief needs --role <r>");
  if (!ROLE_NAME.test(v.role)) throw usage(`not a role name: ${escapeControls(v.role)}`);
  if (v.role === "coordinator") throw usage("the coordinator's entries are never rendered into a brief: read them with list --role coordinator");
  if (v.work !== undefined && !WORK_SLUG.test(v.work)) throw usage(`not a piece of work's slug: ${escapeControls(v.work)}`);
  const tags = v.tags === undefined ? [] : [...new Set(items(v.tags))];
  for (const t of tags) if (!TAG.test(t)) throw new FactoryError("bad-tag", `not a tag (lower case letters, digits and -): ${escapeControls(t)}`, 64);
  if (v.append === "") throw usage("--append is empty");
  const a: MemoryArgs = { command: "brief", workspace, role: v.role, tags };
  if (v.work !== undefined) a.work = v.work;
  if (v.append !== undefined) a.append = v.append;
  return a;
}

/**
 * The command line, read with no file touched: each subcommand takes exactly its own options, and
 * every id, role name, tag and text is checked here (a usage error, `memory-kind`,
 * `memory-from-required`, `bad-tag` or `memory-too-long`, each 64).
 */
export function parseMemoryArgs(argv: string[], cwd: string): MemoryArgs {
  requireGatedFirst(argv, ["owner"]);
  if (argv[0] === "owner") return parseOwnerArgs(argv, cwd);
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: true });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v: Values = parsed.values;
  const [command, id, ...extra] = parsed.positionals;
  if (command === undefined) throw usage("give add, verify, retire, owner, list, show, brief or due");
  const takes = TAKES[command];
  if (takes === undefined) throw usage(`unknown subcommand: ${escapeControls(command)}`);
  for (const key of Object.keys(v)) {
    if (key !== "workspace" && !takes.includes(key)) throw usage(`--${key} is not ${command}'s`);
  }
  if (v.workspace === "") throw usage("--workspace is empty");
  const workspace = resolve(cwd, v.workspace ?? ".");
  const withId = command === "verify" || command === "retire" || command === "show";
  const unexpected = withId ? extra[0] : id;
  if (unexpected !== undefined) throw usage(`unexpected argument: ${escapeControls(unexpected)}`);
  if (command === "add") return parseAdd(v, workspace);
  if (command === "list") {
    if (v.role !== undefined && !ROLE_NAME.test(v.role)) throw usage(`not a role name: ${escapeControls(v.role)}`);
    if (v.kind !== undefined && !(KINDS as readonly string[]).includes(v.kind)) throw usage(`not a kind: ${escapeControls(v.kind)} (lesson, works, fact or owner)`);
    const a: MemoryArgs = { command, workspace, all: v.all === true, raw: v.raw === true };
    if (v.role !== undefined) a.role = v.role;
    if (v.kind !== undefined) a.kind = v.kind as Kind;
    return a;
  }
  if (command === "brief") return parseBrief(v, workspace);
  if (command === "due") return { command, workspace };
  if (id === undefined) throw usage(`${command} takes an entry id`);
  const entry = idOf("the id", id);
  if (command === "show") return { command, workspace, id: entry };
  if (command === "retire") {
    if (v.why === undefined) throw usage('retire needs --why "<why>"');
    return { command, workspace, id: entry, why: text("why", v.why) };
  }
  if (v.how !== undefined) {
    if (v.outcome !== undefined || v.evidence !== undefined) throw usage("verify takes --how, or --outcome and --evidence, not both");
    return { command: "verify", workspace, id: entry, how: text("how", v.how) };
  }
  if (v.outcome === undefined || v.evidence === undefined) throw usage('verify needs --how "<how>", or --outcome held|no-effect|worse and --evidence "<counts, run ids>"');
  const outcome = OUTCOMES.find((o) => o === v.outcome);
  if (outcome === undefined) throw usage(`not an outcome: ${escapeControls(v.outcome)} (held, no-effect or worse)`);
  return { command: "verify", workspace, id: entry, outcome, evidence: text("evidence", v.evidence) };
}

// ---------------------------------------------------------------------------------------------

export type Ctx = { ctx: WorkContext; l: Layout; local: StoreRef; shared: StoreRef; now: Date; io: MemoryIo; env: NodeJS.ProcessEnv };

type Read = { ref: StoreRef; events: MemEvent[]; entries: Map<string, Entry> };

export function load(ref: StoreRef): Read {
  const s = readStore(ref.dir, ref.label, ref.root);
  return { ref, events: s.events, entries: s.entries };
}

/** The store an id belongs to, read. */
function storeOf(c: Ctx, id: string): Read {
  return load(id.startsWith("shared-") ? c.shared : c.local);
}

export function unknown(id: string, ref: StoreRef): FactoryError {
  return new FactoryError("memory-unknown", `${id} is no entry of ${ref.file}`, 65);
}

/** The entry `id` names in `s` (a store's entries, or the store read), active: `memory-unknown`, `memory-retired` (65). */
export function active(s: Read, id: string, entries = s.entries): Entry {
  const e = entries.get(id);
  if (e === undefined) throw unknown(id, s.ref);
  if (e.retired) throw new FactoryError("memory-retired", `${id} was retired on ${e.retired.date}: ${escapeControls(e.retired.why)}`, 65);
  return e;
}

export const isOwnersOwn = (e: Entry): boolean => e.kind === "owner" && (e.status === "confirmed" || e.status === "imported");

/** The run `id`'s record, read as the bar reads one; `memory-unknown` when there is none. */
function runExists(c: Ctx, id: string): void {
  const record = readRegular(join(c.ctx.runsDir, id, "run.json"), c.ctx.workspace, "record-unreadable");
  if (record === undefined) throw new FactoryError("memory-unknown", `no run ${id} in ${c.ctx.runsDir}`, 65);
}

/** `<path>@<sha>` at a commit of the recorded repo, the path in it: the sha7 to record. Else `memory-bad-source` (65). */
function repoSource(c: Ctx, path: string, sha: string): string {
  const bad = (why: string): FactoryError => new FactoryError("memory-bad-source", `${escapeControls(path)}@${escapeControls(sha)}: ${why}`, 65);
  if (!/^[0-9a-f]{4,64}$/.test(sha)) throw bad("not a commit's sha");
  const rev = c.ctx.g.read(c.ctx.repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${sha}^{commit}`]);
  const full = rev.stdout.trim();
  if (rev.status !== 0 || !OID.test(full) || !full.startsWith(sha)) throw bad("not a commit of the repo");
  const has = c.ctx.g.read(c.ctx.repo, ["cat-file", "-e", `${full}:${path}`]);
  if (has.status !== 0) throw bad(`the commit ${full.slice(0, 7)} has no ${escapeControls(path)}`);
  return `repo ${path}@${full.slice(0, 7)}`;
}

function add(a: Extract<MemoryArgs, { command: "add" }>, c: Ctx, out: (s: string) => void): void {
  const known = new Set([...knownRoles(c.ctx.workspace, c.l), "all", "coordinator"]);
  for (const r of a.roles) if (!known.has(r)) throw usage(`${r} is no role the config knows (nor all, nor coordinator)`);
  const local = load(c.local);
  let shared: Read | undefined;
  const entryExists = (id: string): void => {
    const s = id.startsWith("shared-") ? (shared ??= load(c.shared)) : local;
    if (!s.entries.has(id)) throw unknown(id, s.ref);
  };
  const from = a.from === "none" ? [] : a.from.map((i) => i.ref);
  for (const item of a.from === "none" ? [] : a.from) {
    if (item.kind === "run") runExists(c, item.ref);
    else if (item.kind === "entry") entryExists(item.ref);
  }
  if (a.openRewriteOf !== undefined) {
    entryExists(a.openRewriteOf);
    if (!from.includes(a.openRewriteOf)) from.push(a.openRewriteOf);
  }
  let source: string;
  if (a.source.type === "owner-inferred") source = `owner (inferred from ${a.source.what})`;
  else if (a.source.type === "inferred") source = `coordinator (inferred from ${a.source.what})`;
  else if (a.source.type === "worker") {
    runExists(c, a.source.run);
    source = `worker ${a.source.run}`;
    if (!from.includes(a.source.run)) from.push(a.source.run);
  } else source = repoSource(c, a.source.path, a.source.sha);
  const entries = new Map([...local.entries, ...(shared?.entries ?? [])]);
  const o: Parameters<typeof clearanceOf>[0] = { from: a.from, body: a.body, workspace: c.ctx.workspace, entries };
  if (a.source.type === "worker") o.worker = a.source.run;
  if (a.openRewriteOf !== undefined) o.openRewriteOf = a.openRewriteOf;
  const clearance = clearanceOf(o);
  if (clearance === "open") leakCheck(a.body, c.ctx.workspace, c.ctx.c, c.env);
  const replaceable = (entries: Map<string, Entry>, replaces: string): void => {
    const old = active(local, replaces, entries);
    if (isOwnersOwn(old)) {
      throw new FactoryError("memory-owner-entry", `${replaces} is the owner's (${old.status}): only factory-memory owner add --replaces, at the owner's prompt, replaces it`, 65);
    }
    if (old.kind !== a.kind) throw memoryKind(`${replaces} is a ${old.kind}, not a ${a.kind}`);
  };
  if (a.replaces !== undefined) {
    if (a.replaces.startsWith("shared-")) throw unknown(a.replaces, c.local);
    replaceable(local.entries, a.replaces);
  }
  const date = localDate(c.now);
  const fields = new Map<string, string>([
    ["kind", a.kind],
    ["roles", a.roles.join(", ")],
    ["tags", a.tags.length === 0 ? "none" : a.tags.join(", ")],
    ["source", source],
    ["from", from.length === 0 ? "none" : from.join(", ")],
    ["clearance", clearance],
  ]);
  if (a.kind === "owner") fields.set("status", "tentative");
  if (a.measure !== undefined) fields.set("measure", a.measure);
  if (a.baseline !== undefined) fields.set("baseline", a.baseline);
  if (a.kind === "fact") fields.set("verified", "no");
  fields.set("replaces", a.replaces ?? "none");
  let id = "";
  // The id and the target's check are made again under the lock, from the store as it is then.
  write(c, c.local, (entries) => {
    id = nextId(entries, "mem");
    const events: MemEvent[] = [{ id, event: "add", date, fields, body: a.body }];
    if (a.replaces !== undefined) {
      replaceable(entries, a.replaces);
      events.push({ id: a.replaces, event: "retire", date, fields: new Map([["why", `replaced by ${id}`]]), body: "" });
    }
    return events;
  });
  out(`${id} added: ${a.kind}, ${clearance}, for ${a.roles.join(", ")}\n`);
}

export function write(c: Ctx, ref: StoreRef, events: (entries: Map<string, Entry>) => MemEvent[]): void {
  const io: { root: string; faultAt?: "temp-written"; lockWaitMs?: number } = { root: ref.root };
  if (c.io.faultAt !== undefined) io.faultAt = c.io.faultAt;
  if (c.io.lockWaitMs !== undefined) io.lockWaitMs = c.io.lockWaitMs;
  c.io.beforeLock?.();
  appendEvents(ref.dir, ref.label, events, io);
}

function verify(a: Extract<MemoryArgs, { command: "verify" }>, c: Ctx, out: (s: string) => void): void {
  const s = storeOf(c, a.id);
  const e = active(s, a.id);
  const date = localDate(c.now);
  let fields: Map<string, string>;
  if ("how" in a) {
    if (e.kind !== "fact") throw memoryKind(`${a.id} is a ${e.kind}: --how records a fact's check; a lesson takes --outcome and --evidence`);
    fields = new Map([["verified", `${date} (${a.how})`]]);
  } else {
    if (e.kind !== "lesson") throw memoryKind(`${a.id} is a ${e.kind}: --outcome records a lesson's measure${e.kind === "fact" ? "; a fact takes --how" : ""}`);
    fields = new Map([
      ["outcome", a.outcome],
      ["evidence", a.evidence],
    ]);
  }
  write(c, s.ref, (entries) => {
    active(s, a.id, entries);
    return [{ id: a.id, event: "verify", date, fields, body: "" }];
  });
  out(`${a.id} verified: ${"how" in a ? `checked ${date}` : a.outcome}\n`);
}

function retire(a: Extract<MemoryArgs, { command: "retire" }>, c: Ctx, out: (s: string) => void): void {
  const s = storeOf(c, a.id);
  const e = active(s, a.id);
  if (isOwnersOwn(e)) {
    throw new FactoryError("memory-owner-entry", `${a.id} is the owner's (${e.status}): only factory-memory owner retire, at the owner's prompt, retires it`, 65);
  }
  write(c, s.ref, (entries) => {
    active(s, a.id, entries);
    return [{ id: a.id, event: "retire", date: localDate(c.now), fields: new Map([["why", a.why]]), body: "" }];
  });
  out(`${a.id} retired\n`);
}

/** `s`'s first `max` bytes, cut at a character's edge. */
function firstBytes(s: string, max: number): string {
  let n = 0;
  let out = "";
  for (const ch of s) {
    n += Buffer.byteLength(ch);
    if (n > max) break;
    out += ch;
  }
  return out;
}

function lastVerified(e: Entry): string {
  if (e.kind === "fact") return e.verified?.date ?? "no";
  if (e.kind === "lesson") return e.outcomes.at(-1)?.date ?? "-";
  return "-";
}

function listLine(e: Entry): string {
  const status = [e.status, e.retired ? "retired" : undefined].filter((s) => s !== undefined).join(", ") || "-";
  const body = escapeControls(firstBytes(e.body.replace(/\n+/g, " "), 80));
  return [e.id, e.kind, e.roles.join(","), e.clearance, status, lastVerified(e), body].join(" · ");
}

function list(a: Extract<MemoryArgs, { command: "list" }>, c: Ctx, out: (s: string) => void): void {
  let text = "";
  for (const ref of [c.local, c.shared]) {
    let entries: Map<string, Entry>;
    if (a.raw) {
      const raw = readStoreText(ref.dir, ref.root);
      try {
        entries = parseStore(raw, ref.file).entries;
      } catch (e) {
        if (!(e instanceof BadMemory)) throw e;
        text += `${ref.file}:${e.line}: ${escapeControls(e.why)}\n${escapeControls(e.text)}\n`;
        continue;
      }
    } else entries = load(ref).entries;
    for (const e of entries.values()) {
      if (e.retired && !a.all) continue;
      if (a.kind !== undefined && e.kind !== a.kind) continue;
      if (a.role !== undefined && !(e.roles.includes(a.role) || (a.role !== "coordinator" && e.roles.includes("all")))) continue;
      text += `${listLine(e)}\n`;
    }
  }
  out(text);
}

function show(a: Extract<MemoryArgs, { command: "show" }>, c: Ctx, out: (s: string) => void): void {
  const s = storeOf(c, a.id);
  const events = s.events.filter((e) => e.id === a.id);
  if (events.length === 0) throw unknown(a.id, s.ref);
  out(events.map(formatEvent).join("\n"));
}

/** Days from `a` to `b`, each `YYYY-MM-DD`. */
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Each run with a brief: its id, its start's day and its brief, in run order. */
function briefs(c: Ctx): { id: string; day: string; brief: string }[] {
  const { runsDir, workspace } = c.ctx;
  if (!checkDir(runsDir, workspace, "record-unreadable")) return [];
  const out: { id: string; day: string; brief: string }[] = [];
  for (const id of runFolders(runsDir)) {
    const brief = readRegular(join(runsDir, id, "brief.md"), workspace, "record-unreadable");
    const record = readRegular(join(runsDir, id, "run.json"), workspace, "record-unreadable");
    if (brief === undefined || record === undefined) continue;
    let startedAt: unknown;
    try {
      startedAt = (JSON.parse(record) as { startedAt?: unknown }).startedAt;
    } catch {
      continue;
    }
    if (typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt))) continue;
    out.push({ id, day: localDate(new Date(startedAt)), brief });
  }
  return out;
}

function due(c: Ctx, out: (s: string) => void): void {
  const raw = c.ctx.c.values.get("memory.fact-days")?.value ?? "";
  const days = memoryNumber("memory.fact-days", raw);
  if (days === undefined) throw new FactoryError("bad-config", `memory.fact-days is not a whole number from 1 to 90: ${escapeControls(raw)}`, 65);
  const { entries } = load(c.local);
  const today = localDate(c.now);
  let runs: { id: string; day: string; brief: string }[] | undefined;
  let text = "";
  for (const e of entries.values()) {
    if (e.retired) continue;
    if (e.kind === "fact") {
      if (e.verified === undefined) text += `${e.id} · fact · never checked\n`;
      else if (daysBetween(e.verified.date, today) > days) text += `${e.id} · fact · last checked ${e.verified.date}, over ${days} days\n`;
      continue;
    }
    if (e.kind !== "lesson") continue;
    const last = e.outcomes.at(-1)?.date;
    const since = last ?? e.added;
    const named = new RegExp(`(?<![A-Za-z0-9-])${e.id}(?![0-9])`);
    runs ??= briefs(c);
    // A brief can't name an id before it exists, so a never-verified lesson counts any run that
    // names it, the add's own day included. After a verify, only a run on a later day counts:
    // events carry dates, not times, so a run the same day as the verify may have preceded it.
    const run = runs.find((r) => (last === undefined || r.day > last) && named.test(r.brief));
    if (run !== undefined) {
      text += `${e.id} · lesson · carried by ${run.id} since ${last === undefined ? `it was added (${since})` : `its last verify (${since})`}\n`;
    }
  }
  out(text);
}

/** A `memory.*` number from the settings; `bad-config` (65) when it is out of its range. */
function memorySetting(c: Ctx, key: string): number {
  const raw = c.ctx.c.values.get(key)?.value ?? "";
  const n = memoryNumber(key, raw);
  if (n === undefined) throw new FactoryError("bad-config", `${key} is not a whole number in its range: ${escapeControls(raw)}`, 65);
  return n;
}

/**
 * `brief` (5.3.6): `--append`'s file confined first (`confinedOut`: `out-outside`, `bad-file`,
 * before any store is read); the role's clearance from its role file; the work's derived lane as a
 * tag; both stores' candidates, in order, capped; printed, or written into the brief in place of
 * any section it holds. With no candidate it prints nothing, and writes nothing but the removal of
 * a section the brief already holds.
 */
function brief(a: Extract<MemoryArgs, { command: "brief" }>, c: Ctx, out: (s: string) => void): void {
  const file = a.append === undefined ? undefined : confinedOut(a.append, "--append", c.env, { cwd: c.io.cwd ?? process.cwd(), workspace: c.ctx.workspace });
  const { clearance } = resolveRole(a.role, c.ctx.workspace, c.l.pluginRoot, "clearance");
  const factDays = memorySetting(c, "memory.fact-days");
  const entries = memorySetting(c, "memory.brief-entries");
  const bytes = memorySetting(c, "memory.brief-bytes");
  const tags = [...a.tags];
  if (a.work !== undefined) {
    const { lane } = laneOf(gatherEvidence({ workspace: c.ctx.workspace, slug: a.work, c: c.ctx.c, g: c.ctx.g, main: c.ctx.mainBranch }));
    if (lane !== "none" && !tags.includes(lane)) tags.push(lane);
  }
  const stage = c.ctx.c.values.get("stage")?.value ?? "";
  const local = [...load(c.local).entries.values()];
  const shared = [...load(c.shared).entries.values()];
  const notes = ordered(candidates({ role: a.role, clearance, stage, now: c.now, factDays, local, shared }), tags);
  const section = renderSection({ notes, entries, bytes });
  if (file === undefined) {
    out(section);
    return;
  }
  if (section === "" && lstatSync(file, { throwIfNoEntry: false }) === undefined) return;
  appendSection(file, section);
}

/** Runs `factory-memory` on `argv`; returns its exit code. */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env, io: MemoryIo = {}): number {
  const out = io.stdout ?? ((s: string) => void process.stdout.write(s));
  const err = io.stderr ?? ((s: string) => void process.stderr.write(s));
  const cwd = io.cwd ?? process.cwd();
  try {
    // An owner command spends the hook's token for its words before anything can refuse it (spec 5.4).
    const gate = argv[0] === "owner" ? ownerGate(argv, env, io, cwd) : undefined;
    const a = parseMemoryArgs(argv, cwd);
    const l = layout(env);
    const ctx = workContext(a.workspace, env);
    const c: Ctx = { ctx, l, local: workspaceStore(ctx.workspace), shared: sharedStore(l), now: io.now?.() ?? new Date(), io, env };
    if (a.command === "add") add(a, c, out);
    else if (a.command === "verify") verify(a, c, out);
    else if (a.command === "retire") retire(a, c, out);
    else if (a.command === "list") list(a, c, out);
    else if (a.command === "show") show(a, c, out);
    else if (a.command === "brief") brief(a, c, out);
    else if (a.command === "owner-add") ownerAdd(a, argv, c, gate ?? ownerGate(argv, env, io, cwd), out);
    else if (a.command === "owner-retire") ownerRetire(a, argv, c, gate ?? ownerGate(argv, env, io, cwd), out);
    else due(c, out);
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    err(`factory-memory: ${e.code}: ${e.message}\n`);
    if (e.code === "usage") err(`${USAGE}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
