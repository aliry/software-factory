import { closeSync, openSync, readFileSync, readSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkSaid } from "../bar/waivers.ts";
import { knownRoles } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import { gatedWrite } from "../lib/owner-gate.ts";
import type { GateIo, TtyIo } from "../lib/owner-gate.ts";
import { layout } from "../lib/paths.ts";
import { runOk } from "../lib/proc.ts";
import { clearanceOf, leakCheck } from "./clearance.ts";
import { active, bodyOf, idOf, isOwnersOwn, load, memoryKind, rolesOf, tagsOf, unknown, usage, write } from "./cli.ts";
import type { Ctx, MemoryArgs } from "./cli.ts";
import { VALUE_CONTROL, formatEvent, localDate, nextId } from "./store.ts";
import type { Entry, MemEvent, StoreRef } from "./store.ts";

/*
 * `factory-memory owner add` and `owner retire` (spec 5.3.4, 5.3.5 point 5, 5.3.8, 5.4): the owner's
 * own entries, written only through the owner gate (`gatedWrite`). Everything that can be refused is
 * refused before the gate asks; the id and the target's check are made again under the store's lock.
 */

export type OwnerArgs = Extract<MemoryArgs, { command: "owner-add" | "owner-retire" }>;

const OPTIONS = {
  shared: { type: "boolean" },
  roles: { type: "string" },
  tags: { type: "string" },
  said: { type: "string" },
  replaces: { type: "string" },
  body: { type: "string" },
  workspace: { type: "string" },
} as const;

const TAKES: Record<string, readonly string[]> = {
  add: ["shared", "roles", "tags", "said", "replaces", "body"],
  retire: ["said"],
};

/** The owner's words: `checkSaid`'s limits, and one line of plain text. */
function saidOf(v: string | undefined, sub: string): string {
  if (v === undefined) throw usage(`owner ${sub} needs --said "<words>": the owner's own words`);
  checkSaid(v);
  const said = v.trim();
  if (VALUE_CONTROL.test(said)) throw usage("--said holds a newline or a control character: one line of plain text");
  return said;
}

/** `owner <add|retire> …` (`argv` from `owner` on), read with no file touched. */
export function parseOwnerArgs(argv: string[], cwd: string): OwnerArgs {
  let parsed;
  try {
    parsed = parseArgs({ args: argv.slice(1), options: OPTIONS, strict: true, allowPositionals: true });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  const [sub, id, ...extra] = parsed.positionals;
  if (sub === undefined) throw usage("owner takes add or retire");
  const takes = TAKES[sub];
  if (takes === undefined) throw usage(`owner takes add or retire, not ${escapeControls(sub)}`);
  for (const key of Object.keys(v)) {
    if (key !== "workspace" && !takes.includes(key)) throw usage(`--${key} is not owner ${sub}'s`);
  }
  if (v.workspace === "") throw usage("--workspace is empty");
  const workspace = resolve(cwd, v.workspace ?? ".");
  const unexpected = sub === "retire" ? extra[0] : id;
  if (unexpected !== undefined) throw usage(`unexpected argument: ${escapeControls(unexpected)}`);
  if (sub === "retire") {
    if (id === undefined) throw usage("owner retire takes an entry id");
    return { command: "owner-retire", workspace, id: idOf("the id", id), said: saidOf(v.said, sub) };
  }
  if (v.roles === undefined) throw usage("owner add needs --roles <r>[,<r>]");
  const roles = rolesOf(v.roles);
  const tags = tagsOf(v.tags);
  const said = saidOf(v.said, sub);
  if (v.body === undefined) throw usage('owner add needs --body "<text>"');
  const a: OwnerArgs = { command: "owner-add", workspace, shared: v.shared === true, roles, tags, said, body: bodyOf(v.body) };
  if (v.replaces !== undefined) a.replaces = idOf("--replaces", v.replaces);
  return a;
}

/** The owner's real gate reads: `ps`, the process, HOME, the clock, the settings files and `/dev/tty`. */
function realGateIo(env: NodeJS.ProcessEnv, cwd: string): GateIo {
  return {
    cwd,
    ps: () =>
      runOk("/bin/ps", ["-ww", "-ax", "-o", "pid=,ppid=,tty=,etime=,command="], { env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }).stdout,
    selfPid: process.pid,
    home: layout(env).home,
    nowMs: () => Date.now(),
    readText: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    openTty: (): TtyIo | undefined => {
      let fd: number;
      try {
        fd = openSync("/dev/tty", "r+");
      } catch {
        return undefined;
      }
      return {
        write: (s) => {
          writeSync(fd, s);
        },
        readLine: () => {
          const bytes: number[] = [];
          const one = Buffer.alloc(1);
          for (;;) {
            let n: number;
            try {
              n = readSync(fd, one, 0, 1, null);
            } catch {
              return undefined;
            }
            if (n === 0) return bytes.length === 0 ? undefined : Buffer.from(bytes).toString("utf8");
            if (one[0] === 0x0a) return Buffer.from(bytes).toString("utf8");
            bytes.push(one[0] ?? 0);
          }
        },
        close: () => closeSync(fd),
      };
    },
  };
}

/** Asks the owner (`gatedWrite`) to write `events(entries)` to `ref`, shown first as they stand now. */
function gated(c: Ctx, sub: "add" | "retire", argv: string[], ref: StoreRef, entries: Map<string, Entry>, events: (entries: Map<string, Entry>) => MemEvent[]): void {
  const { stdout: _o, stderr: _e, now: _n, faultAt: _f, lockWaitMs: _l, beforeLock: _b, ...gate } = c.io;
  const io: GateIo = { ...realGateIo(c.env, c.io.cwd ?? process.cwd()), ...gate };
  const block = `factory-memory owner ${sub}, into ${ref.file}:\n\n${events(entries).map(formatEvent).join("\n")}`;
  gatedWrite({ workspace: c.ctx.workspace, argv: ["factory-memory", ...argv], block, write: () => write(c, ref, events) }, io);
}

export function ownerAdd(a: Extract<OwnerArgs, { command: "owner-add" }>, argv: string[], c: Ctx, out: (s: string) => void): void {
  const known = new Set([...knownRoles(c.ctx.workspace, c.l), "all", "coordinator"]);
  for (const r of a.roles) if (!known.has(r)) throw usage(`${r} is no role the config knows (nor all, nor coordinator)`);
  const ref = a.shared ? c.shared : c.local;
  const prefix = a.shared ? "shared" : "mem";
  const s = load(ref);
  // Only an imported or a tentative owner entry is confirmed by replacing it; the shared store holds confirmed ones only.
  const replaceable = (entries: Map<string, Entry>, replaces: string): void => {
    const old = active(s, replaces, entries);
    if (old.kind !== "owner") throw memoryKind(`${replaces} is a ${old.kind}: owner add --replaces confirms an imported or a tentative owner entry`);
    if (old.status !== "imported" && old.status !== "tentative") {
      throw memoryKind(`${replaces} is ${old.status ?? "not tentative"}: owner add --replaces confirms an imported or a tentative owner entry; owner retire retires it`);
    }
  };
  if (a.replaces !== undefined) {
    if (!a.replaces.startsWith(`${prefix}-`)) throw unknown(a.replaces, ref);
    replaceable(s.entries, a.replaces);
  }
  const clearance = clearanceOf({ from: [], body: a.body, workspace: c.ctx.workspace, entries: s.entries });
  if (a.shared && clearance === "hidden") {
    throw new FactoryError("memory-hidden-shared", "the body names hidden material, and the shared store holds open entries only", 65);
  }
  if (clearance === "open") leakCheck(a.body, c.ctx.workspace, c.ctx.c, c.env);
  const quoted = JSON.stringify(a.said);
  const date = localDate(c.now);
  const fields = new Map<string, string>([
    ["kind", "owner"],
    ["roles", a.roles.join(", ")],
    ["tags", a.tags.length === 0 ? "none" : a.tags.join(", ")],
    ["source", `owner (said ${quoted})`],
    ["from", "none"],
    ["clearance", clearance],
    ["status", "confirmed"],
    ["said", quoted],
    ["replaces", a.replaces ?? "none"],
  ]);
  let id = "";
  gated(c, "add", argv, ref, s.entries, (entries) => {
    id = nextId(entries, prefix);
    const events: MemEvent[] = [{ id, event: "add", date, fields, body: a.body }];
    if (a.replaces !== undefined) {
      replaceable(entries, a.replaces);
      events.push({ id: a.replaces, event: "retire", date, fields: new Map([["why", `replaced by ${id}`]]), body: "" });
    }
    return events;
  });
  out(`${id} added: owner, confirmed, for ${a.roles.join(", ")}\n`);
}

export function ownerRetire(a: Extract<OwnerArgs, { command: "owner-retire" }>, argv: string[], c: Ctx, out: (s: string) => void): void {
  const shared = a.id.startsWith("shared-");
  const s = load(shared ? c.shared : c.local);
  const e = active(s, a.id);
  if (!shared && !isOwnersOwn(e)) {
    throw memoryKind(`${a.id} is ${e.kind === "owner" ? `a ${e.status ?? "tentative"} owner entry` : `a ${e.kind}`}, not the owner's: factory-memory retire retires it`);
  }
  const fields = new Map([["why", `the owner said ${JSON.stringify(a.said)}`]]);
  const date = localDate(c.now);
  gated(c, "retire", argv, s.ref, s.entries, (entries) => {
    active(s, a.id, entries);
    return [{ id: a.id, event: "retire", date, fields, body: "" }];
  });
  out(`${a.id} retired\n`);
}
