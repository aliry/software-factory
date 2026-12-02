import { fenceLines } from "../guard/patterns.ts";
import { FactoryError } from "../lib/errors.ts";
import type { Plan } from "./read.ts";

/*
 * A task's lines as the parallel runner reads them (spec 5.1, 5.2): its `**Depends on:**` and
 * `**Alone:**` lines, the paths of its `**Files:**` list and the names of its `**Interfaces:**`,
 * each read outside code fences, as `readPlan` reads headings (an Interfaces bullet keeps the code
 * block under it). What can't be read makes the task a barrier, with its reason; a malformed `Depends on` line is a refusal (`checkDependencies`).
 */

export interface TaskLines {
  /** The tasks its `Depends on` line names, `[]` for `none`, undefined with no line. */
  dependsOn: number[] | undefined;
  /** Its `Alone` line's why, undefined with no line. */
  alone: string | undefined;
  paths: string[];
  /** Its barrier reasons (spec 5.3): `no-depends`, `alone`, `bare-name <span>`, `not-a-path <span>`, `glob <span>`, `no-files`, `unreadable-interfaces`. */
  barriers: string[];
  consumes: Set<string>;
  produces: Set<string>;
  interfacesReadable: boolean;
}

/** A bare file name's ending: a `.` after its first character, then 1 to 10 letters or digits. */
export const EXTENSION = /^..*\.[A-Za-z0-9]{1,10}$/;

const FILES_LINE = /^- (?:Create|Modify|Test):/;
const DEPENDS = /^\*\*Depends on/;
const DEPENDS_LINE = /^\*\*Depends on:\*\*(.*)$/;
const DEPENDS_LIST = /^Task \d+(?:\s*(?:,|,?\s+and)\s+Task \d+)*$/;
const ALONE = /^\*\*Alone:\*\*(.*)$/;
/** A line that ends a task's Files or Interfaces section: a bold label, a step, a heading or a break. */
const SECTION_END = /^(?:\*\*[^*]+:\*\*|[-*] \[[ xX]\]|#{1,6}(?:\s|$)| {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$)/;
const GLOB = /[*?[]/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*/;

/** The contents of a line's backticked spans, in order, as Markdown reads code spans. */
function spans(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line[i] !== "`") {
      i++;
      continue;
    }
    let n = 0;
    while (line[i + n] === "`") n++;
    let j = i + n;
    let close = -1;
    while (j < line.length) {
      if (line[j] !== "`") {
        j++;
        continue;
      }
      let m = 0;
      while (line[j + m] === "`") m++;
      if (m === n) {
        close = j;
        break;
      }
      j += m;
    }
    if (close < 0) {
      i += n;
      continue;
    }
    let content = line.slice(i + n, close);
    if (content.length > 1 && content.startsWith(" ") && content.endsWith(" ") && content.trim() !== "") {
      content = content.slice(1, -1);
    }
    out.push(content);
    i = close + n;
  }
  return out;
}

/** Whether a span is a path by the Files rules: no space, and a `/` or a bare name's extension. */
function isPath(span: string): boolean {
  return !/\s/.test(span) && (span.includes("/") || EXTENSION.test(span));
}

/**
 * The paths and barrier reasons of one Files line's backticked spans, in order (spec 5.2): a trailing
 * `:<lines>` dropped; a span with a space skipped; one with a `/` a path, a leading `./` dropped, a
 * folder when it ends in `/`; a bare name read in the folder of the nearest file path before it on
 * the line and at the root, or `bare-name` with none or after a folder; `glob` for a path with `*`,
 * `?` or `[`; `not-a-path` for anything else.
 */
export function filesSpans(line: string): { paths: string[]; barriers: string[] } {
  const paths: string[] = [];
  const barriers: string[] = [];
  const add = (list: string[], item: string): void => {
    if (!list.includes(item)) list.push(item);
  };
  let folder: string | undefined;
  for (const raw of spans(line)) {
    let s = raw.replace(/:\d+(?:-\d+)?$/, "");
    if (s === "" || /\s/.test(s)) continue;
    if (!isPath(s)) {
      add(barriers, `not-a-path ${s}`);
      continue;
    }
    const slashed = s.includes("/");
    if (s.startsWith("./")) s = s.slice(2);
    if (GLOB.test(s)) {
      add(barriers, `glob ${s}`);
      folder = undefined;
      continue;
    }
    if (slashed) {
      add(paths, s);
      folder = s.endsWith("/") ? undefined : s.slice(0, s.lastIndexOf("/") + 1);
      continue;
    }
    if (folder === undefined) add(barriers, `bare-name ${s}`);
    else add(paths, `${folder}${s}`);
    add(paths, s);
  }
  return { paths, barriers };
}

/**
 * The names an Interfaces section consumes and produces, or undefined when it is unreadable (spec
 * 5.2): readable when it has a top-level bullet, each beginning `Consumes:` or `Produces:` and
 * holding a backticked span or the word `none`, with every other line nested under one (indented,
 * a code block, or a paragraph's continuation). A name is a span's leading identifier; a span that
 * is a path names nothing.
 */
export function interfaceNames(section: string): { consumes: Set<string>; produces: Set<string> } | undefined {
  const lines = section.split(/\r?\n/);
  const { inFence } = fenceLines(lines);
  const consumes = new Set<string>();
  const produces = new Set<string>();
  let bullet: { names: Set<string>; held: boolean } | undefined;
  let bullets = 0;
  let blank = false;
  const read = (text: string): void => {
    if (bullet === undefined) return;
    for (const span of spans(text)) {
      bullet.held = true;
      const name = IDENTIFIER.exec(span)?.[0];
      if (name !== undefined && !isPath(span)) bullet.names.add(name);
    }
  };
  for (const [i, line] of lines.entries()) {
    if (inFence[i]) {
      if (bullet === undefined) return undefined;
      continue;
    }
    if (line.trim() === "") {
      blank = true;
      continue;
    }
    const top = /^[-*+] (.*)$/.exec(line);
    if (top !== null) {
      if (bullet !== undefined && !bullet.held) return undefined;
      const kind = /^(Consumes|Produces):(.*)$/.exec(top[1] ?? "");
      if (kind === null) return undefined;
      const rest = (kind[2] ?? "").trim();
      bullet = { names: kind[1] === "Consumes" ? consumes : produces, held: /^none\.?$/.test(rest) };
      bullets++;
      read(rest);
    } else if (bullet === undefined || (!/^\s/.test(line) && blank)) {
      return undefined;
    } else {
      read(line);
    }
    blank = false;
  }
  if (bullets === 0 || bullet?.held !== true) return undefined;
  return { consumes, produces };
}

/** Each `Depends on` line in `lines[from..to)` outside a fence: its index, and its tasks, undefined when malformed. */
function dependsLines(lines: string[], inFence: boolean[], from: number, to: number): { at: number; tasks: number[] | undefined }[] {
  const out: { at: number; tasks: number[] | undefined }[] = [];
  for (let i = from; i < to; i++) {
    const line = lines[i] ?? "";
    if (inFence[i] || !DEPENDS.test(line)) continue;
    const value = DEPENDS_LINE.exec(line)?.[1]?.trim();
    let tasks: number[] | undefined;
    if (value === "none") tasks = [];
    else if (value !== undefined && DEPENDS_LIST.test(value)) tasks = [...value.matchAll(/\d+/g)].map((m) => Number(m[0]));
    out.push({ at: i, tasks });
  }
  return out;
}

function unreadable(where: string, why: string): FactoryError {
  return new FactoryError("dependency-unreadable", `${where}: ${why}`, 65);
}

const NOT_A_LIST = "a Depends on line that is neither none nor a list of Task <n>";

/**
 * The body of the section a `**<label>:**` line starts, with that line's rest first when it has one.
 * `fenced` keeps its lines inside code fences: an Interfaces bullet owns the code block under it (spec 5.2).
 */
function section(lines: string[], inFence: boolean[], label: string, fenced: boolean): string[] | undefined {
  const start = lines.findIndex((line, i) => !inFence[i] && line.startsWith(`**${label}:**`));
  if (start < 0) return undefined;
  const rest = (lines[start] ?? "").slice(label.length + 5).trim();
  const body = rest === "" ? [] : [rest];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!inFence[i] && SECTION_END.test(line)) break;
    if (fenced || !inFence[i]) body.push(line);
  }
  return body;
}

/**
 * A task's lines, from its text as `taskText` gives it. Throws `dependency-unreadable` (65) for a
 * malformed `Depends on` line or a second one; `checkDependencies` names the plan's line.
 */
export function readTaskLines(text: string): TaskLines {
  const lines = text.split(/\r?\n/);
  const { inFence } = fenceLines(lines);
  const found = dependsLines(lines, inFence, 0, lines.length);
  const second = found[1];
  if (second !== undefined) throw unreadable(`the task's line ${second.at + 1}`, "a second Depends on line");
  const first = found[0];
  if (first !== undefined && first.tasks === undefined) throw unreadable(`the task's line ${first.at + 1}`, NOT_A_LIST);
  const dependsOn = first?.tasks;
  const aloneAt = lines.findIndex((line, i) => !inFence[i] && ALONE.test(line));
  const alone = aloneAt < 0 ? undefined : (ALONE.exec(lines[aloneAt] ?? "")?.[1] ?? "").trim();

  const paths: string[] = [];
  const spanBarriers: string[] = [];
  let noFiles = false;
  const files = section(lines, inFence, "Files", false);
  const filesLines = (files ?? []).filter((line) => FILES_LINE.test(line));
  if (filesLines.length === 0) noFiles = true;
  for (const line of filesLines) {
    const f = filesSpans(line);
    if (f.paths.length === 0 && !f.barriers.some((b) => b.startsWith("glob "))) noFiles = true;
    for (const p of f.paths) if (!paths.includes(p)) paths.push(p);
    for (const b of f.barriers) if (!spanBarriers.includes(b)) spanBarriers.push(b);
  }

  const iface = section(lines, inFence, "Interfaces", true);
  const names = iface === undefined ? undefined : interfaceNames(iface.join("\n"));

  const barriers: string[] = [];
  if (dependsOn === undefined) barriers.push("no-depends");
  if (alone !== undefined) barriers.push("alone");
  barriers.push(...spanBarriers);
  if (noFiles) barriers.push("no-files");
  if (names === undefined && dependsOn === undefined) barriers.push("unreadable-interfaces");
  return {
    dependsOn,
    alone,
    paths,
    barriers,
    consumes: names?.consumes ?? new Set(),
    produces: names?.produces ?? new Set(),
    interfacesReadable: names !== undefined,
  };
}

/**
 * Refuses (65), naming the plan's line, a task's `Depends on` line that names itself or a later task
 * (`dependency-forward`), names a task the plan lacks (`dependency-missing`), or is neither `none`
 * nor a list of `Task <n>`, or a task's second such line (`dependency-unreadable`). A task with no
 * line passes. `plan` is `readPlan(text)`'s.
 */
export function checkDependencies(plan: Plan, text: string): void {
  const lines = text.split(/\r?\n/);
  const { inFence } = fenceLines(lines);
  const tasks = plan.milestones.flatMap((m) => m.tasks);
  const order = new Map(tasks.map((t, i) => [t.n, i]));
  for (const [own, task] of tasks.entries()) {
    const found = dependsLines(lines, inFence, task.from + 1, task.to);
    const [first, second] = found;
    if (second !== undefined) {
      throw unreadable(`line ${second.at + 1}`, `Task ${task.n} has a second Depends on line (the first at line ${(first?.at ?? 0) + 1})`);
    }
    if (first === undefined) continue;
    if (first.tasks === undefined) throw unreadable(`line ${first.at + 1}`, `Task ${task.n} has ${NOT_A_LIST}`);
    for (const n of first.tasks) {
      const at = order.get(n);
      if (at === undefined) {
        throw new FactoryError("dependency-missing", `line ${first.at + 1}: Task ${task.n} depends on Task ${n}, which the plan lacks`, 65);
      }
      if (at >= own) {
        throw new FactoryError("dependency-forward", `line ${first.at + 1}: Task ${task.n} depends on Task ${n}, which isn't an earlier task`, 65);
      }
    }
  }
}
