import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import { recordedProject } from "../../config/repo-record.ts";
import { ADDS_TO, ROLES, isRoleFile, resolveLayers, standingCompromises } from "../../config/resolve.ts";
import { mergeSettings, rulesAdded050 } from "../../init/permissions.ts";
import type { CoordinatorPaths } from "../../init/permissions.ts";
import { FactoryError } from "../../lib/errors.ts";
import { escapeControls } from "../../lib/escape.ts";
import { checkDir, readNoFollow, readRegular } from "../../lib/no-link.ts";
import { gateDir, sharedMemoryDir, waiversDir, waiversRoot } from "../../lib/owner-paths.ts";
import { canonicalLoose, realpathLoose } from "../../lib/paths.ts";
import { IMPORTED_FROM, IMPORTED_SOURCE, importEvents, parsePreferences } from "../../memory/import.ts";
import type { Pref } from "../../memory/import.ts";
import { BadMemory, appendEvents, formatEvent, localDate, parseStore, readStoreText, workspaceStore } from "../../memory/store.ts";
import type { MemEvent } from "../../memory/store.ts";
import { WORK_SLUG } from "../../run/args.ts";
import { isStopped, readStatus } from "../../work/status-file.ts";
import type { Change, Migration, UpgradeContext } from "../migration.ts";
import { coordinatorPaths, inFlightLine, landUnder, mainBranchOf, productRepo, projectName, refuse, workBranches } from "../product.ts";
import { UPGRADE_STARTED, readFactoryVersion, recordStarted, wasStarted } from "../state.ts";
import { ARCHITECT_040, BUILDER_040 } from "../texts-0.4.0.ts";
import { METRICS_0_1, METRICS_HEADER, METRICS_HEADER_0_1 } from "./0001-coordinator-settings.ts";

/*
 * 0003 brings a workspace made by 0.4.0 (or by any earlier build, after 0001 and 0002) to 0.5.0's
 * quality bar and memory (spec 6.4): the project's standing compromises out of `factory.md`, the
 * role copies that only added turned into additions, the rules, the owner's folders,
 * `preferences.md` imported into the memory store and moved into `memory/`, `metrics.md`'s
 * two new columns, `.gitignore`'s new caches, and a leftover `check-in-idle` removed. Each step acts
 * on what the files hold, so a second run finds nothing to do. It reads the settings with
 * `loadConfig` alone, never `validate`: the problems 0.5.0's `validate` reports are what it removes.
 * It never writes into the product repo, and reads it only to list the work branches.
 */

const SETTINGS = ".claude/settings.json";
const GITIGNORE = ".gitignore";
const METRICS = "metrics.md";
const FACTORY_MD = "factory.md";
const CHANGES = "factory-changes.md";
const CHECK_IN_IDLE = "check-in-idle";
const WHO = "0003";

/**
 * `metrics.md`'s table header from 0.5.0: 0001's, with `lessons applied` and
 * `stalled / budget / steered / continued` before the date.
 */
export const METRICS_HEADER_050 =
  "| milestone or work | satisfaction | findings by reviewer and severity | fix rounds per task (avg/max) | parked at cap | escaped bugs | runs by role | limit stops | worker time | lessons applied | stalled / budget / steered / continued | date |";
/** A Markdown table's separator line, of any width. */
const SEPARATOR = /^\|(?:\s*:?-+:?\s*\|)+\s*$/;

/**
 * The lines 0.5.0's workspace `.gitignore` adds to 0.4.0's, each with its comment, in the
 * template's order: a 0.4.0 copy with these appended is the template, byte for byte. The reserve's
 * is there whether or not the plugin has the reserve (R180).
 */
export const IGNORED_050: readonly { line: string; comment: string }[] = [
  { line: "memory/.lock*", comment: "# The memory's lock, which factory-memory holds while it writes, and its temp files while one takes it." },
  { line: "memory/.memory.md.*", comment: "# The memory store's temp file while factory-memory writes it." },
  { line: "runs/*/steer/*.tmp", comment: "# A steer's temp file while factory-run --steer writes it." },
  {
    line: "runs/reserve.json*",
    comment: "# The reserve's last reading of the coordinator's usage, and its temp file: it changes with every reading.",
  },
];

/** What 0003 says of a library role's copy it leaves (spec 6.4). */
const LISTED =
  "every run is `bad-config` until you remove it; put what it adds in memory, or for the architect or the builder in " +
  "`roles/<name>.add.md`";
/** The `factory-changes.md` entry's why (spec 6.4, step 1). */
const COMPROMISE_WHY = "removed by the upgrade to 0.5.0: since 0.5.0 a compromise is a waiver for one work";
/** The reserve's owner note (spec 6.4), given only when the plugin has the reserve (R176). */
export const RESERVE_NOTE =
  "from 0.5.0, once the coordinator's Claude subscription is 80% spent, new runs start on another engine the owner " +
  "set up, where one can take them; `reserve.at: off` in the profile keeps them on Claude";
/** The most an additions file may hold, in bytes, as the runner reads it. */
const ADDITIONS_MAX = 16 * 1024;
const OWNED_MODE = 0o700;
/** The code of a workspace file 0003 reads or writes that is a link, or sits under one (65). */
const LINKED = "workspace-link";
const LEDGER = "ledger/progress.md";

/** The plugin's own file's text, or undefined when there is none. */
function textOf(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/*
 * The workspace's files. The coordinator writes the workspace root unasked, so a link it put there,
 * at a file's name, at a folder's or at the temp name a write goes through, would have this owner's
 * run read or write any file the owner can: each is refused, never followed.
 */

/** The text of the workspace's `rel`, a regular file with one name under folders alone; undefined when there is none. */
function wsText(u: UpgradeContext, rel: string, code = LINKED): string | undefined {
  return readRegular(join(u.workspace, rel), u.workspace, code);
}

/** The temp file a write of `path` goes through. */
const tempOf = (path: string): string => `${path}.${process.pid}.tmp`;

/** Refuses (`code`, 65) a write of the workspace's `rel` that would go through a link: at it, a folder above it, or its temp name. */
function checkWritable(u: UpgradeContext, rel: string, code = LINKED): void {
  const path = join(u.workspace, rel);
  checkDir(dirname(path), u.workspace, code);
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st !== undefined && (!st.isFile() || st.nlink !== 1)) {
    throw new FactoryError(code, `${path} is ${st.isSymbolicLink() ? "a link" : "not a file with one name"}, where the upgrade writes; it writes none through it`, 65);
  }
  if (lstatSync(tempOf(path), { throwIfNoEntry: false }) !== undefined) {
    throw new FactoryError(code, `${tempOf(path)} is there already, where the upgrade writes its temp file: move it away, then upgrade`, 65);
  }
}

/** Writes the workspace's `rel` through a temp file it makes (`wx`, so a link there is never followed) and a rename. */
function writeWs(u: UpgradeContext, rel: string, text: string, code = LINKED): void {
  checkWritable(u, rel, code);
  const path = join(u.workspace, rel);
  const tmp = tempOf(path);
  try {
    // `wx` makes the temp file or fails: a link put at its name since `checkWritable` is never followed.
    writeFileSync(tmp, text, { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      throw new FactoryError(code, `${tmp} is there already, where the upgrade writes its temp file: move it away, then upgrade`, 65);
    }
    throw e;
  }
  try {
    renameSync(tmp, path);
  } catch (e) {
    // Belt and braces: the temp file is this run's own, so this matters only in a race or a failed rename.
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Appends `text` to the workspace's `rel`, opened without following a link; anything but a regular file with one name is refused. */
function appendWs(u: UpgradeContext, rel: string, text: string): void {
  checkWritable(u, rel);
  const path = join(u.workspace, rel);
  const refused = (what: string): FactoryError => new FactoryError(LINKED, `${path} is ${what}, where the upgrade writes; it writes none through it`, 65);
  let fd: number;
  try {
    // `O_NOFOLLOW`: a link put at the name since `checkWritable` fails the open (ELOOP), never followed.
    fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644);
  } catch (e) {
    const errno = (e as NodeJS.ErrnoException).code ?? "unknown";
    throw refused(errno === "ELOOP" ? "a link" : `a file it can't write (${errno})`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw refused("not a file with one name");
    writeFileSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** `line` without the `\r` of a CRLF end, and that end. */
function splitEnd(line: string): [string, string] {
  return line.endsWith("\r") ? [line.slice(0, -1), "\r"] : [line, ""];
}

/** The local date, `YYYY-MM-DD`, as `factory-changes.md`'s entries give it. */
function today(): string {
  const d = new Date();
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// Step 1: the standing compromises.

/** A standing compromise `standingCompromises` reports, read back: its key, value and source. */
interface Compromise {
  key: string;
  value: string;
  source: string;
  text: string;
}

const COMPROMISE = /^standing-compromise: (\S+) = (.*?) {2}\(([^()]*)\): /;

/** `standingCompromises`' lines, read back, each with the full block key its line has (`stages.<s>.<key>` for a stage line). */
function compromises(u: UpgradeContext): Compromise[] {
  const out: Compromise[] = [];
  for (const text of standingCompromises(u.c)) {
    const m = COMPROMISE.exec(text);
    if (m === null) continue;
    const [, key = "", value = "", source = ""] = m;
    const stage = /^stage:([^@]+)@(.+)$/.exec(source);
    out.push({
      key: stage ? `stages.${stage[1]}.${key}` : key,
      value,
      source: stage ? (stage[2] ?? "") : source,
      text,
    });
  }
  return out;
}

/**
 * The lines of `text`'s first factory block that set one of `keys`, 1-based, found as
 * `parseFactoryBlock` reads them: the start trimmed, blank and `#` lines skipped, the key the text
 * before the first `": "`, trimmed.
 */
export function compromiseLines(text: string, keys: string[]): { line: number; key: string }[] {
  const lines = text.split("\n");
  const open = lines.findIndex((line) => /^```factory\s*$/.test(splitEnd(line)[0]));
  if (open < 0) return [];
  const wanted = new Set(keys);
  const out: { line: number; key: string }[] = [];
  for (let i = open + 1; i < lines.length; i++) {
    const [raw] = splitEnd(lines[i] ?? "");
    if (/^```\s*$/.test(raw)) break;
    const line = raw.trimStart();
    if (line.trim() === "" || line.startsWith("#")) continue;
    const sep = line.indexOf(": ");
    const key = sep < 0 ? "" : line.slice(0, sep).trim();
    if (wanted.has(key)) out.push({ line: i + 1, key });
  }
  return out;
}

/** An effective pair's sources, `model: <source>; effort: <source>`, read back. */
const PAIR = /^model: (.+); effort: (.+)$/;
/** A source that is the project's `factory.md`: a plain line, or a stage line, of it. */
const PROJECT_SOURCE = /^(?:project|stage:([^@]+)@project)$/;

/**
 * The keys of the project's lines an effective pair `c` stands on (ruling: remove what the project
 * set): for its model and its effort, each whose source is the project's, the one line that source
 * names (the plain line, or the stage line of its stage). None when `c` isn't a pair or neither is the project's.
 */
function pairKeys(c: Compromise): string[] {
  const sources = PAIR.exec(c.source);
  if (sources === null) return [];
  const keys: string[] = [];
  for (const [attr, source] of [["model", sources[1] ?? ""], ["effort", sources[2] ?? ""]] as const) {
    const m = PROJECT_SOURCE.exec(source);
    if (m === null) continue;
    keys.push(m[1] === undefined ? `${c.key}.${attr}` : `stages.${m[1]}.${c.key}.${attr}`);
  }
  return keys;
}

/**
 * Step 1's plan: the project's keys it removes, and the effective pairs still standing after. The
 * project's compromise lines, then each pair's project lines; the settings are resolved again without
 * them, and again while a pair the project sets stands, so a plain line a removed stage line hid is
 * removed only if it raises the pair again (code review Important 1).
 */
function compromisePlan(u: UpgradeContext): { keys: string[]; standing: Compromise[] } {
  const removed = new Set(compromises(u).flatMap((c) => (c.source === "project" ? [c.key] : [])));
  const { defaults, profile, project } = u.c.layers;
  const autonomy = u.c.values.get("autonomy");
  const window = autonomy?.source === "window" ? autonomy.value : undefined;
  for (;;) {
    const entries = new Map([...project.entries].filter(([key]) => !removed.has(key)));
    const c = resolveLayers({ defaults, profile, project: { ...project, entries } }, u.c.workspace, u.l, undefined, window);
    const pairs = compromises({ ...u, c }).filter((p) => PAIR.test(p.source));
    const more = pairs.flatMap(pairKeys).filter((key) => !removed.has(key));
    if (more.length === 0) return { keys: [...removed], standing: pairs };
    for (const key of more) removed.add(key);
  }
}

/** What step 1 does to `factory.md`: the new text and the lines it removes, each as the dry run shows it; none to remove, nothing. */
function factoryMdPlan(u: UpgradeContext): { text: string; removed: { line: number; shown: string }[] } | undefined {
  const { keys } = compromisePlan(u);
  const text = wsText(u, FACTORY_MD);
  if (text === undefined || keys.length === 0) return undefined;
  const found = compromiseLines(text, keys);
  if (found.length === 0) return undefined;
  const lines = text.split("\n");
  const drop = new Set(found.map((f) => f.line - 1));
  const removed = found.map((f) => ({ line: f.line, shown: escapeControls(splitEnd(lines[f.line - 1] ?? "")[0].trim()) }));
  return { text: lines.filter((_, i) => !drop.has(i)).join("\n"), removed };
}

/** The one `factory-changes.md` entry for the lines step 1 removes. */
function compromiseEntry(removed: { line: number; shown: string }[]): string {
  const listed = removed.map((r) => `\`${r.shown}\` (line ${r.line})`).join(", ");
  return (
    `\n## ${today()} — standing compromises removed by the 0.5.0 upgrade\n` +
    `- what: removed from factory.md: ${listed}\n` +
    `- why: ${COMPROMISE_WHY}\n` +
    `- approved by: the owner, ${today()} (the upgrade's dry run)\n`
  );
}

/** The owner notes for the compromises 0003 leaves: the profile's lines, and each effective pair its removals leave standing. */
function compromiseNotes(u: UpgradeContext): string[] {
  const notes: string[] = [];
  for (const c of compromises(u)) {
    if (c.source === "profile") {
      notes.push(
        `the profile's ${escapeControls(c.key)}: ${escapeControls(c.value)} is a standing compromise 0003 leaves, ` +
          `since the profile is yours: ${"every run is `bad-config` until you remove it from your profile"}`,
      );
    }
  }
  for (const c of compromisePlan(u).standing) {
    notes.push(
      `${escapeControls(c.text.slice("standing-compromise: ".length))}: 0003 removes no line for it; every run is ` +
        "`bad-config` until the role's model or effort line is changed",
    );
  }
  return notes;
}

// Role copies.

/** The library roles: `ROLES`, and each role file of the plugin's `roles/`. */
function libraryRoles(pluginRoot: string): Set<string> {
  const library = new Set(ROLES);
  const plugin = join(pluginRoot, "roles");
  if (existsSync(plugin)) {
    for (const file of readdirSync(plugin)) if (isRoleFile(file)) library.add(file.slice(0, -".md".length));
  }
  return library;
}

/** `path`'s text when it is a plain file with one name, read without following a link; else why not. */
function plainText(path: string): { text: string } | { why: string } {
  try {
    const text = readNoFollow(path, "bad-role");
    return text === undefined ? { why: "it is gone" } : { text };
  } catch (e) {
    return { why: e instanceof FactoryError ? e.message : String(e) };
  }
}

/** Why `added` can't be an additions file (front matter, over 16 KB), or undefined when it can. */
function refusedAddition(added: string): string | undefined {
  if (/^\uFEFF?---[ \t]*\r?(?:\n|$)/.test(added)) return "what it adds starts with front matter, which an additions file can't hold";
  if (Buffer.byteLength(added) > ADDITIONS_MAX) return "what it adds is over 16 KB, the most an additions file holds";
  return undefined;
}

/**
 * What 0003 does with the workspace's copies of library roles (spec 5.1.4, 6.4): a file of
 * `roles/` named for a library role (`ROLES` and the plugin's own, its name lowercased, or the file
 * the file system finds by a library role's name). Only `architect.md` or `builder.md`, a plain file
 * with one name, whose text starts with that role's 0.4.0 file whole, front matter and all, converts:
 * what follows (at a line's start, since the 0.4.0 text ends in a newline) is `added`; with nothing
 * but blank space after it, or with `roles/<name>.add.md` holding those very lines (an earlier run
 * cut short), the copy is `remove`d. Every other copy is `listed`, never changed, with why: one that
 * differs, a role that takes no additions, additions `readAdditions` would refuse, or an additions
 * file there already with other text.
 */
export function roleCopyPlan(
  workspace: string,
  pluginRoot: string,
): { convert: { name: string; added: string }[]; remove: string[]; listed: { file: string; why: string }[] } {
  const plan = {
    convert: [] as { name: string; added: string }[],
    remove: [] as string[],
    listed: [] as { file: string; why: string }[],
  };
  const dir = join(workspace, "roles");
  let files: string[];
  try {
    files = readdirSync(dir).sort();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return plan;
    throw e;
  }
  const library = libraryRoles(pluginRoot);
  const idOf = (st: Stats): string => `${st.dev}:${st.ino}`;
  const copies = new Set<string>();
  for (const role of library) {
    const st = lstatSync(join(dir, `${role}.md`), { throwIfNoEntry: false });
    if (st !== undefined) copies.add(idOf(st));
  }
  const list = (file: string, why: string): void => {
    plan.listed.push({ file, why: `${why}: ${LISTED}` });
  };
  for (const file of files) {
    const st = lstatSync(join(dir, file), { throwIfNoEntry: false });
    if (st === undefined || !isRoleFile(file)) continue;
    const stem = file.toLowerCase().slice(0, -".md".length);
    if (!library.has(stem) && !copies.has(idOf(st))) continue;
    if (!ADDS_TO.includes(file.slice(0, -".md".length))) {
      list(file, "a workspace can't replace a library role");
      continue;
    }
    const name = file.slice(0, -".md".length);
    const read = plainText(join(dir, file));
    if ("why" in read) {
      list(file, read.why);
      continue;
    }
    const base = name === "architect" ? ARCHITECT_040 : BUILDER_040;
    if (!read.text.startsWith(base)) {
      list(file, `it isn't the 0.4.0 ${name} with lines added after it`);
      continue;
    }
    const added = read.text.slice(base.length);
    if (added.trim() === "") {
      plan.remove.push(name);
      continue;
    }
    const refused = refusedAddition(added);
    if (refused !== undefined) {
      list(file, refused);
      continue;
    }
    const addFile = join(dir, `${name}.add.md`);
    if (lstatSync(addFile, { throwIfNoEntry: false }) === undefined) {
      plan.convert.push({ name, added });
      continue;
    }
    const there = plainText(addFile);
    if ("text" in there && there.text === added) plan.remove.push(name);
    else list(file, `roles/${name}.add.md is there already, with other text`);
  }
  return plan;
}

/** The dry run's lines of `added`: each line, escaped, the last newline's empty line left out. */
function shownLines(added: string): string[] {
  const lines = added.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => escapeControls(splitEnd(line)[0]));
}

// Step 2: the rules.

/** The coordinator's paths, found as 0001 finds them (R144). */
function pathsOf(u: UpgradeContext): CoordinatorPaths & { config: string } {
  return coordinatorPaths(u, productRepo(u).repo, projectName(u).project);
}

/** The workspace's settings with 0.5.0's rules merged in (`mergeSettings`, which only adds; R154). */
function settingsPlan(u: UpgradeContext): { text: string; changed: boolean; settings: Record<string, unknown> } {
  const added = rulesAdded050(pathsOf(u));
  const existing = wsText(u, SETTINGS, "settings-unreadable") ?? "{}";
  const { settings, changed } = mergeSettings(existing, added.allow, [], added.deny);
  return { text: `${JSON.stringify(settings, null, 2)}\n`, changed, settings };
}

/** An owner note per deny rule of the settings that names a `gate` folder other than the one the tools read. */
function gateNotes(u: UpgradeContext): string[] {
  const gate = gateDir({ configRoot: pathsOf(u).config });
  const permissions = settingsPlan(u).settings.permissions as { deny?: unknown } | undefined;
  const deny = Array.isArray(permissions?.deny) ? permissions.deny : [];
  const notes: string[] = [];
  for (const rule of deny) {
    if (typeof rule !== "string") continue;
    const path = /^Edit\(\/(\/.*\/gate)(?:\/\*\*)?\)$/.exec(rule)?.[1];
    if (path === undefined || path === gate) continue;
    notes.push(
      `${SETTINGS} denies ${escapeControls(rule)}, a gate folder other than the one the tools read, ${gate}: ` +
        "check it names the owner's config folder",
    );
  }
  return notes;
}

// Step 3: the folders.

/** A folder 0003 makes, the root its walk starts from, and the code its reader refuses a link with. */
interface Folder {
  path: string;
  root: string;
  code: string;
  shown: string;
  /** A folder there already, empty, that this run takes as its own: set to 0700 as one it made. */
  adopt?: true;
}

/** The workspace's `memory/`, and the config folder's `memory/`, `waivers/`, `waivers/<project>/` and `gate/`, walked from its real path. */
function foldersOf(u: UpgradeContext): Folder[] {
  const config = realpathLoose(u.l.configRoot);
  const project = projectName(u).project;
  const at = { configRoot: config };
  return [
    { path: join(u.workspace, "memory"), root: u.workspace, code: "memory-unreadable", shown: "memory/" },
    { path: sharedMemoryDir(at), root: config, code: "memory-unreadable", shown: `${sharedMemoryDir(at)}/` },
    { path: waiversRoot(at), root: config, code: "waiver-unreadable", shown: `${waiversRoot(at)}/` },
    { path: waiversDir(at, project), root: config, code: "waiver-unreadable", shown: `${waiversDir(at, project)}/` },
    { path: gateDir(at), root: config, code: "gate-unconfirmed", shown: `${gateDir(at)}/` },
  ];
}

/** `waivers-exist` (65), naming the folder, as `factory-init` refuses it, and why. */
function waiversExist(path: string, why: string): FactoryError {
  return refuse(
    "waivers-exist",
    `${path} ${why}, and this factory never takes over the waivers of another under that name; give one of them ` +
      "another project name, or move that folder away, then upgrade",
  );
}

/** The workspaces factory-init listed, read as `checkRegistered` trusts the list: none from one others can write. */
function listedWorkspaces(u: UpgradeContext): string[] {
  try {
    const st = statSync(u.l.workspacesFile);
    if (!st.isFile() || st.uid !== process.geteuid?.() || (st.mode & 0o022) !== 0) return [];
    return readFileSync(u.l.workspacesFile, "utf8").split("\n").filter((line) => line !== "");
  } catch {
    return [];
  }
}

/**
 * Refuses before anything is written: a folder 0003 makes, or one on the way to it, that is a link
 * or not a folder (`checkDir`, its reader's code); `waivers/<project>` there as anything but an
 * empty folder, which an earlier run of 0003 left (`waivers-exist`); and a project name another
 * listed workspace records (`waivers-exist`): their waivers would be one folder; and a workspace
 * `memory/` that holds anything but what 0003's step 4 writes, from a run cut short or one that
 * finished (`checkImportLeft`, `memory-exists`): 0003 never takes a store it didn't make as the
 * owner's (ruling: fail closed).
 * Returns the folders still to make, and a workspace `memory/` there already, not 0700, to set to
 * 0700.
 */
function checkFolders(u: UpgradeContext): Folder[] {
  const [memory, ...others] = foldersOf(u);
  const missing = others.filter((f) => !checkDir(f.path, f.root, f.code));
  if (memory !== undefined && !checkDir(memory.path, memory.root, memory.code)) missing.unshift(memory);
  else if (memory !== undefined) {
    checkImportLeft(u, memory);
    if ((lstatSync(memory.path).mode & 0o777) !== OWNED_MODE) missing.unshift({ ...memory, adopt: true });
  }
  const project = projectName(u).project;
  const waivers = waiversDir({ configRoot: realpathLoose(u.l.configRoot) }, project);
  if (!missing.some((f) => f.path === waivers) && readdirSync(waivers).length > 0) {
    throw waiversExist(waivers, "holds files already");
  }
  const self = canonicalLoose(u.workspace);
  for (const other of listedWorkspaces(u)) {
    if (canonicalLoose(other) === self) continue;
    let theirs: string | undefined;
    try {
      theirs = recordedProject(other, u.env);
    } catch {
      theirs = undefined;
    }
    if (theirs === project) throw waiversExist(waivers, `would be shared with ${other}, a workspace that records the project ${project} too`);
  }
  return missing;
}

/**
 * Makes `path` mode 0700 (spec 5.2, 5.3.1, 5.4), as `factory-init` makes it: `mkdir`, then `lstat`,
 * a link or anything but a folder refused with `code`; a folder this run made, or one `adopt` takes
 * (`checkFolders` accepted it: empty, or holding only what 0003's step 4 writes), is set to 0700,
 * whatever the umask, through a descriptor opened without following a link and checked to be the
 * folder the `lstat` saw. Any other folder there already is kept as it is.
 */
function makeOwned(path: string, code: string, adopt = false): void {
  let made = true;
  try {
    mkdirSync(path, { mode: OWNED_MODE });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    made = false;
  }
  const st = lstatSync(path);
  const notOwned = (what: string): FactoryError =>
    new FactoryError(code, `${path} is ${what}, where the factory keeps its own records; it makes none through it`, 65);
  if (!st.isDirectory()) throw notOwned(st.isSymbolicLink() ? "a link" : "not a folder");
  if (!made && !adopt) return;
  const gone = made ? "no longer the folder this run made" : "no longer the folder this run checked";
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch {
    throw notOwned(gone);
  }
  try {
    const open = fstatSync(fd);
    if (open.dev !== st.dev || open.ino !== st.ino) throw notOwned(gone);
    fchmodSync(fd, OWNED_MODE);
  } finally {
    closeSync(fd);
  }
}

// Step 4: preferences.md's import.

const PREFS = "preferences.md";
const STORE = "memory/memory.md";

/** The names a write of the store leaves in its folder while it runs, or when cut short: the lock, its temp and takeover names, and the store's temp file. */
const STORE_LEFTOVER = /^(?:\.lock(?:\..+)?|\.memory\.md\.\d+\.tmp)$/;

/** The store's events as text, their dates aside: what `checkImportLeft` compares. */
const undated = (events: MemEvent[]): string => events.map((e) => formatEvent({ ...e, date: "-" })).join("\n");

/**
 * `memory-exists` (65) for a workspace `memory/` (`shown`) holding a store 0003 didn't make. With
 * `moved`, `memory/imported-preferences.md` there and no `preferences.md`, it says to move that file
 * back first: moving `memory/` aside would take the old preferences with it, and the next run would
 * import none.
 */
function notOwnersStore(shown: string, moved: boolean): FactoryError {
  const aside = moved ? `move ${IMPORTED_FROM} back to ${PREFS}, then move ${shown} aside` : "move it aside";
  return refuse("memory-exists", `${shown} already holds files 0003 didn't make: ${aside} (it is not read as the owner's), then run the upgrade again`);
}

/**
 * The workspace's role files as 0003's step 1 leaves them (`roleCopyPlan`), for `loadPatterns`:
 * each copy it converts or removes dropped, each `.add.md` it writes added. After step 1 it is
 * nothing, so the dry run, the import and 0003 deriving the import again judge clearance alike.
 */
function rolesAfterStep1(u: UpgradeContext): { drop: string[]; add: string[] } {
  const plan = roleCopyPlan(u.workspace, u.pluginRoot);
  const roles = join(u.workspace, "roles");
  return {
    drop: [...plan.convert.map((c) => c.name), ...plan.remove].map((name) => join(roles, `${name}.md`)),
    add: plan.convert.map((c) => c.added),
  };
}

/**
 * Refuses (`memory-exists`, 65) a workspace `memory/` holding anything but what 0003's step 4
 * writes: 0003 never takes a store it didn't make as the owner's (T30's and T31's rulings: fail
 * closed). It takes:
 * - nothing (T30's empty folder);
 * - `imported-preferences.md` with `preferences.md` beside it: `prefsPlan` refuses the pair,
 *   `imported-preferences-exist`;
 * - `imported-preferences.md` alone when a run of 0003 started on this workspace (`wasStarted`):
 *   a run cut short after the move, or one that finished with nothing to import (R173);
 * - `imported-preferences.md` and a `memory.md`, with no `preferences.md`, when the store's events
 *   are exactly those `importEvents` gives the moved file again, their dates aside: the import of a
 *   run that finished, or was cut short after it.
 * Names a write of the store leaves (its lock, a temp file) are named in the refusal, with the
 * lock's remedy, rather than called files 0003 didn't make. The refusal of anything else names, when
 * `imported-preferences.md` is there with no `preferences.md`, the way to import it again
 * (`notOwnersStore`).
 */
function checkImportLeft(u: UpgradeContext, memory: Folder): void {
  const names = readdirSync(memory.path).sort();
  const moved = IMPORTED_FROM.slice("memory/".length);
  const prefs = lstatSync(join(u.workspace, PREFS), { throwIfNoEntry: false }) !== undefined;
  const refused = (): FactoryError => notOwnersStore(memory.shown, names.includes(moved) && !prefs);
  const others = names.filter((n) => n !== moved && n !== "memory.md");
  if (others.some((n) => !STORE_LEFTOVER.test(n))) throw refused();
  if (others.length > 0) {
    throw refuse(
      "memory-exists",
      `${memory.shown} holds ${others.map((n) => `memory/${escapeControls(n)}`).join(", ")}, names a write of the store leaves: ` +
        "once no factory tool is writing there, remove them (and any memory/.lock.*.takeover folder), then run the upgrade again",
    );
  }
  if (!names.includes(moved)) {
    if (names.length === 0) return;
    throw refused();
  }
  if (!names.includes("memory.md")) {
    if (prefs || wasStarted(u.workspace, migration.id)) return;
    throw refused();
  }
  if (prefs) throw refused();
  const store = workspaceStore(u.workspace);
  let events: MemEvent[];
  try {
    events = parseStore(readStoreText(store.dir, store.root), store.file).events;
  } catch (e) {
    if (e instanceof BadMemory) throw refused();
    throw e;
  }
  const { prefs: parsed } = parsePreferences(wsText(u, IMPORTED_FROM, "memory-unreadable") ?? "");
  const again = importEvents(parsed, { workspace: u.workspace, c: u.c, env: u.env, entries: new Map(), date: "-", workspaceRoles: rolesAfterStep1(u) });
  if (undated(events) !== undated(again)) throw refused();
}

interface PrefsPlan {
  /** `preferences.md` is still to move; else a run cut short moved it and imported nothing. */
  move: boolean;
  prefs: Pref[];
  skipped: { heading: string; why: string }[];
  events: MemEvent[];
}

/**
 * What step 4 has to do, or undefined for nothing: `preferences.md` to move to
 * `memory/imported-preferences.md` and import; or, with only the moved file and an empty store (a
 * run cut short between the move and the import), the import alone. Both files there is
 * `imported-preferences-exist` (65): the second would overwrite the first.
 */
function prefsPlan(u: UpgradeContext): PrefsPlan | undefined {
  const prefs = wsText(u, PREFS);
  const moved = wsText(u, IMPORTED_FROM, "memory-unreadable");
  if (prefs !== undefined && moved !== undefined) {
    throw refuse(
      "imported-preferences-exist",
      `${IMPORTED_FROM} is there already, and so is ${PREFS}, which the upgrade moves there: move one of them aside, then upgrade`,
    );
  }
  if (prefs !== undefined) checkWritable(u, UPGRADE_STARTED);
  const store = workspaceStore(u.workspace);
  const { entries } = parseStore(readStoreText(store.dir, store.root), store.file);
  const text = prefs ?? (entries.size === 0 ? moved : undefined);
  if (text === undefined) return undefined;
  const { prefs: parsed, skipped } = parsePreferences(text);
  const events = importEvents(parsed, { workspace: u.workspace, c: u.c, env: u.env, entries, date: localDate(new Date()), workspaceRoles: rolesAfterStep1(u) });
  return { move: prefs !== undefined, prefs: parsed, skipped, events };
}

/** An event's line in the dry run: an add's id, status, clearance if hidden, tags, target and words; a retire's why. */
function eventLine(e: MemEvent): string {
  const f = e.fields;
  if (e.event !== "add") return escapeControls(`${e.id} · retired · ${f.get("why") ?? ""}`);
  const parts = [e.id, f.get("status") ?? ""];
  if (f.get("clearance") === "hidden") parts.push("hidden");
  if (f.get("tags") !== "none") parts.push(f.get("tags") ?? "");
  if (f.get("replaces") !== "none") parts.push(`replaces ${f.get("replaces") ?? ""}`);
  parts.push(f.get("said") ?? inferredOf(e));
  return escapeControls(parts.join(" · "));
}

/** `inferred from <what>`, from a tentative entry's source. */
const inferredOf = (e: MemEvent): string => /^owner \((.*)\)$/.exec(e.fields.get("source") ?? "")?.[1] ?? "";

const CONFIRM_NOTE =
  "the imported preferences are not confirmed: the owner's yes to this upgrade is consent to the import, not a " +
  'confirmation of each; confirm one with `factory-memory owner add --roles all --said "<words>" --replaces <id> --body "<text>"`, ' +
  'or drop it with `factory-memory owner retire <id> --said "<words>"`';

/**
 * Step 4's owner notes: each entry not imported, with why; each tentative one, for the coordinator
 * to ask about at the next summary; each `replaces:` naming no imported entry; each imported
 * hidden; and, when any is imported, that the import confirms none.
 */
function prefsNotes(u: UpgradeContext): string[] {
  const plan = prefsPlan(u);
  if (plan === undefined) return [];
  const notes = plan.skipped.map((s) => `${PREFS}'s "${escapeControls(s.heading)}" is not imported (${s.why}); it stays in ${IMPORTED_FROM}`);
  const adds = plan.events.filter((e) => e.event === "add");
  adds.forEach((e, i) => {
    const replaces = plan.prefs[i]?.replaces;
    if (e.fields.get("status") === "tentative") {
      notes.push(`${e.id} is imported tentative (${escapeControls(inferredOf(e))}): the coordinator asks the owner about it at the next summary`);
    }
    if (replaces !== undefined && e.fields.get("replaces") === "none") {
      notes.push(`${e.id}'s \`replaces: ${escapeControls(replaces)}\` names no imported entry: it is imported, replacing none`);
    }
    if (e.fields.get("clearance") === "hidden") {
      notes.push(`${e.id} is imported hidden: its body holds what an open role never gets, so only a hidden role's brief carries it`);
    }
  });
  if (adds.some((e) => e.fields.get("source") === IMPORTED_SOURCE)) notes.push(CONFIRM_NOTE);
  return notes;
}

/** The workspace `memory/`'s `dev:ino` when it is a real folder; undefined for a link, anything else or nothing. */
function memoryId(u: UpgradeContext): string | undefined {
  const st = lstatSync(join(u.workspace, "memory"), { throwIfNoEntry: false });
  return st?.isDirectory() === true ? `${st.dev}:${st.ino}` : undefined;
}

/**
 * Step 4: records that this run of 0003 started (`recordStarted`), moves `preferences.md` to
 * `memory/imported-preferences.md` (when `move`), then imports the moved file into the store under
 * its lock (`appendEvents`). The record first: without it the moved file alone is one 0003 didn't
 * make (`checkImportLeft`). The move before the import: a run cut short between the two finds the
 * moved file and an empty store, and imports it then; the other way round, it would find both and
 * import again. Fails closed (ruling: 0003 never takes a store it didn't make as the owner's):
 * - `memory/` must be the folder `apply` checked (`memoryAt`, its `dev:ino`) just before the move
 *   and just after it, else `memory-unreadable` (65): a link swapped in would take the move out of
 *   the workspace;
 * - a store written since the checks, found non-empty under the lock, is `memory-exists` (65),
 *   nothing added to it: no run gets here with a store it didn't write (`checkImportLeft` refuses
 *   a `memory.md` beside `preferences.md`, and `prefsPlan` plans no import into a non-empty one).
 */
function importPrefs(u: UpgradeContext, move: boolean, memoryAt: string | undefined): void {
  const swapped = (): FactoryError =>
    new FactoryError(
      "memory-unreadable",
      `${join(u.workspace, "memory")} is no longer the folder this run checked: the upgrade moves and imports nothing through it; ` +
        "put the workspace's memory/ folder back, then run the upgrade again",
      65,
    );
  if (move) {
    if (wsText(u, PREFS) === undefined) return;
    if (lstatSync(join(u.workspace, IMPORTED_FROM), { throwIfNoEntry: false }) !== undefined) {
      throw refuse("imported-preferences-exist", `${IMPORTED_FROM} is there already, and so is ${PREFS}: move one of them aside, then upgrade`);
    }
    recordStarted(u.workspace, migration.id);
    if (memoryAt === undefined || memoryId(u) !== memoryAt) throw swapped();
    renameSync(join(u.workspace, PREFS), join(u.workspace, IMPORTED_FROM));
    if (memoryId(u) !== memoryAt) throw swapped();
  }
  const { prefs } = parsePreferences(wsText(u, IMPORTED_FROM, "memory-unreadable") ?? "");
  // R173: nothing to import writes no store.
  if (prefs.length === 0) return;
  const store = workspaceStore(u.workspace);
  const date = localDate(new Date());
  const workspaceRoles = rolesAfterStep1(u);
  appendEvents(
    store.dir,
    store.label,
    (entries) => {
      if (entries.size > 0) throw notOwnersStore("memory/", true);
      return importEvents(prefs, { workspace: u.workspace, c: u.c, env: u.env, entries, date, workspaceRoles });
    },
    { root: store.root },
  );
}

// Step 5: metrics.md.

/** `row`, a table row, with `cells` cells of `filler` put before its last cell; unchanged when it doesn't end in `|`. */
function withCells(row: string, cells: number, filler = " — "): string {
  const [body, end] = splitEnd(row);
  const trimmed = body.trimEnd();
  if (!trimmed.endsWith("|")) return row;
  const k = trimmed.lastIndexOf("|", trimmed.length - 2);
  if (k < 0) return row;
  return `${trimmed.slice(0, k + 1)}${`${filler}|`.repeat(cells)}${trimmed.slice(k + 1)}${body.slice(trimmed.length)}${end}`;
}

/**
 * `text` with each `METRICS_HEADER` line (0001's, which 0002 keeps) rewritten as `METRICS_HEADER_050`,
 * two `---` cells put in the separator under it, and two `—` cells in each row of its table, before
 * the last cell, the date (R181), so a separator's alignment is kept; undefined when it holds none.
 */
function metricsRewritten(text: string): string | undefined {
  const lines = text.split("\n");
  let found = false;
  for (let i = 0; i < lines.length; i++) {
    const [line, end] = splitEnd(lines[i] ?? "");
    if (line.trim() !== METRICS_HEADER) continue;
    found = true;
    lines[i] = `${METRICS_HEADER_050}${end}`;
    let j = i + 1;
    const [next, nextEnd] = splitEnd(lines[j] ?? "");
    if (SEPARATOR.test(next)) lines[j++] = `${withCells(next, 2, "---")}${nextEnd}`;
    for (; j < lines.length && splitEnd(lines[j] ?? "")[0].trimStart().startsWith("|"); j++) {
      lines[j] = withCells(lines[j] ?? "", 2);
    }
    i = j - 1;
  }
  return found ? lines.join("\n") : undefined;
}

/**
 * What 0003 does to `metrics.md`: the new text to write, `pending` when 0001 has yet to rewrite
 * 0.1.0's header (a whole upgrade's dry run, from before 0001), a note, or nothing. The template's
 * copy, 0.1.0's (which 0001 replaces), and one with 0.5.0's header are left.
 */
function metricsPlan(u: UpgradeContext): { text?: string; pending?: true; note?: string } {
  const text = wsText(u, METRICS);
  if (text === undefined || text === METRICS_0_1) return {};
  const template = textOf(join(u.pluginRoot, "templates/workspace", METRICS));
  if (text === template) return {};
  const rewritten = metricsRewritten(text);
  if (rewritten !== undefined) return { text: rewritten };
  const has = (header: string): boolean => text.split("\n").some((line) => splitEnd(line)[0].trim() === header);
  if (has(METRICS_HEADER_050)) return {};
  if (has(METRICS_HEADER_0_1)) return { pending: true };
  return { note: "metrics.md was changed by hand: its header is left as it is" };
}

// Step 6: .gitignore.

/** `.gitignore` with each of `IGNORED_050` it lacks appended, with its comment; undefined when it lacks none. */
function ignoredAdded(text: string): string | undefined {
  const have = new Set(text.split("\n").map((line) => splitEnd(line)[0].trim()));
  const missing = IGNORED_050.filter((i) => !have.has(i.line));
  if (missing.length === 0) return undefined;
  let out = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  for (const i of missing) out += `${out === "" ? "" : "\n"}${i.comment}\n${i.line}\n`;
  return out;
}

// Step 7: check-in-idle.

/** Whether a leftover `check-in-idle` is there: anything at that name but a folder. */
function idleLeft(workspace: string): boolean {
  const st = lstatSync(join(workspace, CHECK_IN_IDLE), { throwIfNoEntry: false });
  return st !== undefined && !st.isDirectory();
}

// blockedByWork.

const APPROVED = /^change-v[1-9]\d*: approved\s*$/;
const PROMOTED = /^plan-v[1-9]\d*: promoted [0-9a-f]{7,64}\s*$/;

/** The slugs of `proposals/`, those `WORK_SLUG` takes; none when there is no such folder. */
function proposalSlugs(workspace: string): string[] {
  let names: string[];
  try {
    names = readdirSync(join(workspace, "proposals"));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw e;
  }
  return names.filter((n) => WORK_SLUG.test(n)).sort();
}

/** Whether the ledger records `slug`'s landing: the entry `merge: work/<slug> fast-forwarded` final-and-merge.md writes. */
function ledgerLanded(ledger: string, slug: string): boolean {
  const entry = `merge: work/${slug} fast-forwarded`;
  return ledger.split("\n").some((line) => {
    const at = splitEnd(line)[0].indexOf(entry);
    if (at < 0) return false;
    const after = splitEnd(line)[0].slice(at + entry.length);
    return after === "" || /^\s/.test(after);
  });
}

/** Refuses, before anything is written, a write of this run that would go through a link (`checkWritable`). */
function checkWrites(u: UpgradeContext): void {
  if (factoryMdPlan(u) !== undefined) {
    checkWritable(u, CHANGES);
    checkWritable(u, FACTORY_MD);
  }
  const roles = roleCopyPlan(u.workspace, u.pluginRoot);
  if (roles.convert.length + roles.remove.length > 0) checkDir(join(u.workspace, "roles"), u.workspace, LINKED);
  for (const c of roles.convert) checkWritable(u, `roles/${c.name}.add.md`);
  if (settingsPlan(u).changed) checkWritable(u, SETTINGS, "settings-unreadable");
  if (metricsPlan(u).text !== undefined) checkWritable(u, METRICS);
  if (ignoredAdded(wsText(u, GITIGNORE) ?? "") !== undefined) checkWritable(u, GITIGNORE);
}

const migration: Migration = {
  id: "0003-quality-and-memory",
  introducedIn: "0.5.0",
  summary: "the quality bar: compromises out, role copies into additions, the rules, the owner's folders, preferences.md into memory and the new columns",
  notes: [
    "a line anywhere, the profile's included, that turns a check off or puts a library role below the plugin's " +
      "default now stops every run (bad-config) until it is removed: a compromise is now a waiver for one work",
    "every project now runs every check, whatever its shape or stage, and spends accordingly",
    "a workspace copy of a library role stops every run until it is removed; the architect and the builder take " +
      "additions in roles/<name>.add.md",
  ],
  templates: [GITIGNORE, "preferences.md"],

  /**
   * Any work with an approved change note or a promoted plan that hasn't landed (spec 6.4,
   * `work-in-flight` as 0002): a `work/*` branch with commits the main branch lacks and no
   * `stopped:` line, and a `STATUS.md` with an approved change note or a promoted plan, no
   * `stopped:` line, no work branch at all, and no `merge: work/<slug> fast-forwarded` in
   * `ledger/progress.md`, the entry each landing writes (the owner deletes a landed branch, as
   * 0.4.0's end-of-work message tells them to); a branch with no commits the main branch lacks counts
   * as none. A ledger that can't be read is `work-in-flight`. Each is to be landed under the release
   * the workspace was last upgraded by (`factory-version`), since no upgrade commit was made.
   */
  blockedByWork(u) {
    const ahead = workBranches(u, WHO).filter((b) => b.ahead > 0);
    const main = escapeControls(mainBranchOf(u, WHO));
    const recorded = readFactoryVersion(u.workspace);
    const version = recorded?.upgradedBy ?? recorded?.madeBy;
    const lines = ahead.filter((b) => !b.stopped).map((b) => inFlightLine(b, main, version));
    const named = new Set(ahead.map((b) => b.ref.slice("refs/heads/work/".length)));
    let ledger: string | undefined;
    for (const slug of proposalSlugs(u.workspace)) {
      if (named.has(slug)) continue;
      const status = readStatus(u.workspace, slug, "work-in-flight");
      if (status === undefined || isStopped(status)) continue;
      const lines_ = status.split("\n").map((line) => splitEnd(line)[0]);
      if (!lines_.some((line) => APPROVED.test(line) || PROMOTED.test(line))) continue;
      ledger ??= wsText(u, LEDGER, "work-in-flight") ?? "";
      if (ledgerLanded(ledger, slug)) continue;
      lines.push(
        `\`proposals/${slug}/STATUS.md\` has an approved change note or a promoted plan, no \`stopped:\` line and no ` +
          `\`work/${slug}\` branch with commits \`${main}\` lacks: ${landUnder(version)}, or mark it stopped, then upgrade`,
      );
    }
    return lines;
  },

  check(u) {
    checkWrites(u);
    const changes: Change[] = [];
    const factoryMd = factoryMdPlan(u);
    if (factoryMd !== undefined) {
      changes.push(
        { how: "write", path: FACTORY_MD, lines: factoryMd.removed.map((r) => `line ${r.line}: ${r.shown}`) },
        { how: "add-lines", path: CHANGES },
      );
    }
    const roles = roleCopyPlan(u.workspace, u.pluginRoot);
    for (const c of roles.convert) {
      changes.push({ how: "move", path: `roles/${c.name}.md`, to: `roles/${c.name}.add.md`, lines: shownLines(c.added) });
    }
    for (const name of roles.remove) changes.push({ how: "remove", path: `roles/${name}.md` });
    if (settingsPlan(u).changed) changes.push({ how: "merge", path: SETTINGS });
    for (const f of checkFolders(u)) changes.push({ how: "write", path: f.shown });
    const prefs = prefsPlan(u);
    if (prefs?.move === true) changes.push({ how: "move", path: PREFS, to: IMPORTED_FROM });
    if (prefs !== undefined && prefs.events.length > 0) changes.push({ how: "add-lines", path: STORE, lines: prefs.events.map(eventLine) });
    const metrics = metricsPlan(u);
    if (metrics.text !== undefined || metrics.pending === true) changes.push({ how: "write", path: METRICS });
    if (ignoredAdded(wsText(u, GITIGNORE) ?? "") !== undefined) {
      changes.push({ how: "add-lines", path: GITIGNORE });
    }
    if (idleLeft(u.workspace)) changes.push({ how: "remove", path: CHECK_IN_IDLE });
    return changes;
  },

  ownerNotes(u) {
    const notes = compromiseNotes(u);
    for (const x of roleCopyPlan(u.workspace, u.pluginRoot).listed) notes.push(`roles/${escapeControls(x.file)}: ${x.why}`);
    notes.push(...gateNotes(u));
    notes.push(...prefsNotes(u));
    const metrics = metricsPlan(u).note;
    if (metrics !== undefined) notes.push(metrics);
    if (existsSync(join(u.pluginRoot, "src/run/reserve.ts"))) notes.push(RESERVE_NOTE);
    return notes;
  },

  repoNotes() {
    return [];
  },

  apply(u) {
    // Every refusal first, so a link where a folder goes stops the migration before it makes or writes anything.
    const folders = checkFolders(u);
    checkWrites(u);
    const prefs = prefsPlan(u);
    const settings = settingsPlan(u);
    mkdirSync(u.l.configRoot, { recursive: true });

    const factoryMd = factoryMdPlan(u);
    if (factoryMd !== undefined) {
      // The record first: a run cut short between the two writes repeats an entry, and never loses one.
      appendWs(u, CHANGES, compromiseEntry(factoryMd.removed));
      writeWs(u, FACTORY_MD, factoryMd.text);
    }
    const roles = roleCopyPlan(u.workspace, u.pluginRoot);
    for (const c of roles.convert) {
      // The additions first: a run cut short leaves both, and the next finds the copy's lines there and removes it.
      writeWs(u, `roles/${c.name}.add.md`, c.added);
      unlinkSync(join(u.workspace, "roles", `${c.name}.md`));
    }
    for (const name of roles.remove) unlinkSync(join(u.workspace, "roles", `${name}.md`));
    if (settings.changed) {
      mkdirSync(dirname(join(u.workspace, SETTINGS)), { recursive: true });
      writeWs(u, SETTINGS, settings.text, "settings-unreadable");
    }
    for (const f of folders) makeOwned(f.path, f.code, f.adopt === true);
    if (prefs !== undefined) importPrefs(u, prefs.move, memoryId(u));
    const metrics = metricsPlan(u).text;
    if (metrics !== undefined) writeWs(u, METRICS, metrics);
    const ignore = ignoredAdded(wsText(u, GITIGNORE) ?? "");
    if (ignore !== undefined) writeWs(u, GITIGNORE, ignore);
    if (idleLeft(u.workspace)) unlinkSync(join(u.workspace, CHECK_IN_IDLE));
    return [];
  },
};

export default migration;
