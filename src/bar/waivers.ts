import { renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOWED_MODEL, EFFORTS, FABLE_MODEL, modelRank, PROJECT_NAME, ROLES } from "../config/resolve.ts";
import type { Effort, Floor } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { escaped } from "../lib/escape.ts";
import { checkDir, readRegular } from "../lib/no-link.ts";
import { waiversDir } from "../lib/owner-paths.ts";
import { localStamp } from "../lib/stamp.ts";
import { realpathLoose } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { pluginVersion } from "../lib/version.ts";
import { WORK_SLUG } from "../run/args.ts";
import { withLock } from "../run/lock.ts";

/*
 * The waivers store (spec 5.2; S41, S64): `<config>/waivers/<project>/<slug>.md`, one append-only
 * file per work, outside the workspace, `<project>` being the name the workspace records in its git
 * config (`recordedProject`), never `factory.md`'s: the caller passes it. Every read walks from the
 * config folder's real path down with `lstat` (`waiver-unreadable`, 65, for a link or anything but
 * a folder or a regular file); every write is the whole file, a temp file in the same folder then a
 * rename, under `waivers/<project>/.lock`. Readers read only `<slug>.md`, never the temp file.
 */

/** The checks a waiver may name, in 5.2's order; the task review is never one (My call 6). */
export const CHECK_ITEMS: readonly string[] = [
  "design-check",
  "design-review",
  "design-security-review",
  "architecture-review",
  "security-review",
  "scenarios",
  "final-review",
];

/** The preset: every check item, so every check but the task review. */
const PROTOTYPE = "prototype";

/** `--said`'s limit, in UTF-8 bytes. */
const SAID_MAX_BYTES = 500;

/** One block of a waivers file: `at` is `YYYY-MM-DD HH:MM`, local time; `said` only on a `waive`. */
export type WaiverEvent = { at: string; kind: "waive" | "restore"; items: string[]; said?: string };

const ROLE_ITEM = /^(effort|model):([a-z0-9-]+)=(.+)$/;
const HEADING = /^## (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) · (.*)$/;
const ITEMS_LINE = /^- items: (.+)$/;
const SAID_LINE = /^- said: (".*")$/;
const BY_LINE = /^- by: factory-bar \d+\.\d+\.\d+, at the owner's prompt$/;

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Why `item` isn't a waiver item, or undefined when it is one; `builders` (when known) refuses Fable on a builder. */
function itemProblem(item: string, builders?: readonly string[]): string | undefined {
  if (CHECK_ITEMS.includes(item) || item === PROTOTYPE) return undefined;
  if (item === "task-review") return "the task review is never waivable";
  const m = ROLE_ITEM.exec(item);
  if (!m) return "not a waiver item";
  const [, what, role, value] = m as unknown as [string, "effort" | "model", string, string];
  if (!ROLES.includes(role)) return `${role} is not a library role`;
  if (what === "effort") return (EFFORTS as readonly string[]).includes(value) ? undefined : "not an effort";
  if (!ALLOWED_MODEL.test(value)) return "not a model a role may take";
  if (builders?.includes(role) === true && FABLE_MODEL.test(value)) return `${role} is a builder, which never runs on Fable`;
  return undefined;
}

/**
 * The items of `list` (`<item>[,<item>]`), in order, each once: a check of 5.2, `prototype`, or
 * `effort:<role>=<effort>` / `model:<role>=<model>` for a library role, never Fable for one of
 * `builders`. Anything else, `task-review` among them, is `bad-waiver-item` (64).
 */
export function parseWaiverItems(list: string, o: { builders: readonly string[] }): string[] {
  const out: string[] = [];
  for (const item of list.split(",")) {
    const why = item === "" ? "an empty item" : itemProblem(item, o.builders);
    if (why !== undefined) {
      const fix =
        "a waiver names design-check, design-review, design-security-review, architecture-review, security-review, " +
        "scenarios, final-review, prototype, effort:<role>=<effort> or model:<role>=<model>";
      throw new FactoryError("bad-waiver-item", `${escaped(item.slice(0, 80))}: ${why}; ${fix}`, 64);
    }
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

/** Refuses (`usage`, 64) the owner's words when empty or over 500 bytes. */
export function checkSaid(said: string): void {
  if (said.trim() === "") throw new FactoryError("usage", "--said is empty: give the owner's words", 64);
  const bytes = Buffer.byteLength(said, "utf8");
  if (bytes > SAID_MAX_BYTES) {
    throw new FactoryError("usage", `--said is ${bytes} bytes, over ${SAID_MAX_BYTES}: give the owner's words, shorter`, 64);
  }
}

/** The config folder's real path, the waivers folder and `<slug>.md` under it; refuses a project or slug that isn't one. */
function where(l: Pick<Layout, "configRoot">, project: string, slug: string): { root: string; dir: string; file: string } {
  if (!PROJECT_NAME.test(project)) {
    throw new FactoryError("waiver-unreadable", `${escaped(project.slice(0, 80))} is not a project name`, 65);
  }
  if (!WORK_SLUG.test(slug)) throw new FactoryError("waiver-unreadable", `${escaped(slug.slice(0, 80))} is not a work's slug`, 65);
  const root = realpathLoose(l.configRoot);
  const dir = waiversDir({ configRoot: root }, project);
  return { root, dir, file: join(dir, `${slug}.md`) };
}

function badWaiver(file: string, line: number, why: string): FactoryError {
  return new FactoryError("bad-waiver", `${file}:${line}: ${why}; the factory never repairs a waivers file`, 65);
}

/** The events of a waivers file's `text`, strictly in the form `formatWaiverBlock` writes; `bad-waiver` (65) otherwise. */
function parseWaivers(text: string, slug: string, file: string): WaiverEvent[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines[0] !== `# Waivers: ${slug}`) throw badWaiver(file, 1, `the first line isn't "# Waivers: ${slug}"`);
  const events: WaiverEvent[] = [];
  let i = 1;
  while (i < lines.length) {
    if (lines[i] === "") {
      i++;
      continue;
    }
    const n = i + 1;
    const h = HEADING.exec(lines[i] ?? "");
    if (!h) throw badWaiver(file, n, "a line outside any block");
    const [, at, kind] = h as unknown as [string, string, string];
    if (kind !== "waive" && kind !== "restore") {
      throw badWaiver(file, n, `an unknown kind of block, ${escaped(kind.slice(0, 40))}`);
    }
    const body: string[] = [];
    for (i++; i < lines.length && lines[i] !== ""; i++) body.push(lines[i] ?? "");
    const m = ITEMS_LINE.exec(body[0] ?? "");
    if (!m) throw badWaiver(file, n + 1, "a block with no items line");
    const items = (m[1] ?? "").split(",");
    for (const item of items) {
      const why = itemProblem(item);
      if (why !== undefined) throw badWaiver(file, n + 1, `${escaped(item.slice(0, 80))}: ${why}`);
    }
    if (kind === "restore") {
      if (body.length !== 1) throw badWaiver(file, n + 2, "a restore block holds only its items line");
      events.push({ at, kind, items });
      continue;
    }
    const s = SAID_LINE.exec(body[1] ?? "");
    let said: unknown;
    try {
      said = s ? JSON.parse(s[1] ?? "") : undefined;
    } catch {
      said = undefined;
    }
    if (typeof said !== "string") throw badWaiver(file, n + 2, "a waive block with no quoted said line");
    if (body.length !== 3 || !BY_LINE.test(body[2] ?? "")) {
      throw badWaiver(file, n + 3, "a waive block ends with its by line, and holds nothing after it");
    }
    events.push({ at, kind, items, said });
  }
  return events;
}

/**
 * The events of `<slug>.md` in `waivers/<project>/`, in order; none when the file or a folder on
 * the way is absent. `waiver-unreadable` (65) for a link or anything but a folder on the way down
 * from the config folder's real path, or anything but a regular file with one name; `bad-waiver`
 * (65) for a file that doesn't parse.
 */
export function readWaivers(l: Pick<Layout, "configRoot">, project: string, slug: string): WaiverEvent[] {
  const { root, file } = where(l, project, slug);
  const text = readRegular(file, root, "waiver-unreadable");
  return text === undefined ? [] : parseWaivers(text, slug, file);
}

/** The waived items: each `waive` block's items (`prototype` expanded) less those a later `restore` names. */
export function waivedSet(events: readonly WaiverEvent[]): Set<string> {
  const set = new Set<string>();
  for (const ev of events) {
    for (const item of ev.items.flatMap((i) => (i === PROTOTYPE ? [...CHECK_ITEMS] : [i]))) {
      if (ev.kind === "waive") set.add(item);
      else set.delete(item);
    }
  }
  return set;
}

/**
 * `role`'s floor lowered by the waived `effort:<role>=…` and `model:<role>=…` items, each to its
 * value when that is lower (the lowest when several name the role): a waiver never raises a floor.
 */
export function waiverFloor(waived: ReadonlySet<string>, role: string, floor: Floor): Floor {
  let { model, effort } = floor;
  for (const item of waived) {
    const m = ROLE_ITEM.exec(item);
    if (!m || m[2] !== role) continue;
    const value = m[3] ?? "";
    if (m[1] === "effort") {
      const e = EFFORTS.indexOf(value as Effort);
      if (e >= 0 && e < EFFORTS.indexOf(effort)) effort = value as Effort;
    } else {
      const r = modelRank(value);
      const now = modelRank(model);
      if (r !== undefined && (now === undefined || r < now)) model = value;
    }
  }
  return { model, effort };
}

/** The owner's words as a block's `said:` line and the ledger's waiver line quote them: JSON, with U+2028 and U+2029 escaped. */
export function quoteSaid(said: string): string {
  return JSON.stringify(said).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/**
 * A block of a waivers file, as 5.2 shows it: a `waive` holds the owner's words, quoted whole, and
 * the tool's line. U+2028 and U+2029, which `JSON.stringify` leaves raw and `SAID_LINE`'s `.` never
 * matches, are escaped too; `JSON.parse` reads them back.
 */
export function formatWaiverBlock(ev: WaiverEvent): string {
  const lines = [`## ${ev.at} · ${ev.kind}`, `- items: ${ev.items.join(",")}`];
  if (ev.kind === "waive") {
    lines.push(`- said: ${quoteSaid(ev.said ?? "")}`);
    lines.push(`- by: factory-bar ${pluginVersion(PLUGIN_ROOT)}, at the owner's prompt`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Refuses, before anything is touched, what the tool's grammar forbids: no items or an item that
 * isn't one (`bad-waiver-item`, 64), a waive without the owner's words or with words `checkSaid`
 * refuses, a restore with words (`usage`, 64). It is stricter than the reader on `said` and does
 * not check `kind`; `appendWaiver`'s round-trip parse is what keeps the reader's invariant.
 */
function checkEvent(ev: WaiverEvent): void {
  if (ev.items.length === 0) throw new FactoryError("bad-waiver-item", "a waiver names at least one item", 64);
  for (const item of ev.items) {
    const why = itemProblem(item);
    if (why !== undefined) throw new FactoryError("bad-waiver-item", `${escaped(item.slice(0, 80))}: ${why}`, 64);
  }
  if (ev.kind === "waive") checkSaid(ev.said ?? "");
  else if (ev.said !== undefined) throw new FactoryError("usage", "a restore takes no --said", 64);
}

/**
 * Appends `ev`'s block, stamped with `now()` in local time (`ev.at` is not read), to `<slug>.md` in
 * `waivers/<project>/`, made under its `# Waivers: <slug>` heading when absent. Under
 * `waivers/<project>/.lock` it reads the file as `readWaivers` does, refusing what that refuses (a
 * file that doesn't parse is never appended to), writes the whole new text to
 * `.<slug>.md.<pid>.tmp` in the same folder, then renames it over the file. The folder must exist:
 * `factory-init` and migration 0003 make it, so no forged folder is the first one
 * (`waiver-unreadable`, 65, otherwise). Before any of it, `ev` is refused where the tool's grammar
 * forbids it (`checkEvent`, 64); then the whole new text is parsed as `readWaivers` parses it
 * before the temp file is made, and that round-trip parse is what keeps the reader's invariant: one
 * bad call never leaves a file no reader takes again (`bad-waiver`, 65, nothing written). `faultAt` is the tests' seam between the two steps.
 * `after`, when given, runs under the same lock once the block is written (`withLock` isn't
 * reentrant): `factory-bar waive` appends its ledger line there, so the lines keep the blocks' order.
 */
export function appendWaiver(
  l: Pick<Layout, "configRoot">,
  project: string,
  slug: string,
  ev: WaiverEvent,
  io: { now?: () => Date; faultAt?: (at: "temp-written") => void; lockWaitMs?: number; after?: () => void } = {},
): void {
  const { root, dir, file } = where(l, project, slug);
  checkEvent(ev);
  if (!checkDir(dir, root, "waiver-unreadable")) {
    const fix = "factory-init or factory-upgrade makes it; a write never does";
    throw new FactoryError("waiver-unreadable", `${dir} is absent: ${fix}`, 65);
  }
  const write = (): void => {
    const old = readRegular(file, root, "waiver-unreadable");
    if (old !== undefined) parseWaivers(old, slug, file);
    const block = formatWaiverBlock({ ...ev, at: localStamp((io.now ?? (() => new Date()))()) });
    const text =
      old === undefined ? `# Waivers: ${slug}\n\n${block}` : `${old.endsWith("\n") ? old : `${old}\n`}\n${block}`;
    parseWaivers(text, slug, file);
    const tmp = join(dir, `.${slug}.md.${process.pid}.tmp`);
    rmSync(tmp, { force: true });
    try {
      writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
      io.faultAt?.("temp-written");
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
    io.after?.();
  };
  withLock(dir, write, io.lockWaitMs, `waivers/${project}`);
}
