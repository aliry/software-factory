import { FactoryError } from "../lib/errors.ts";
import { readPlan, taskText } from "./read.ts";
import type { Plan } from "./read.ts";
import { checkDependencies, readTaskLines } from "./task-lines.ts";
import type { TaskLines } from "./task-lines.ts";

/*
 * The graph of a milestone's tasks (spec 5.3, 5.4): the edges the plan states or the files and
 * interfaces show, the barriers, the tasks dropped and held, and the waves, the longest-path
 * layering of what may run now. Unknown is serial (S34): only edges and barriers are added, never
 * taken away. Everything is printed in task order, so the same input prints the same bytes.
 */

/** A package manifest, then the lockfiles that go with it in one folder (spec 5.3's `shared` row). */
export const MANIFEST_GROUPS: readonly (readonly string[])[] = [
  ["package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml"],
  ["go.mod", "go.sum"],
  ["Cargo.toml", "Cargo.lock"],
  ["pyproject.toml", "poetry.lock", "uv.lock"],
  ["Gemfile", "Gemfile.lock"],
  ["Package.swift", "Package.resolved"],
  ["composer.json", "composer.lock"],
];

/** `to` waits for `from`'s merge; `unstated` when the files or interfaces show it and `to`'s `Depends on` doesn't name `from`. */
export interface Edge {
  from: number;
  to: number;
  reasons: string[];
  unstated: boolean;
}

export interface GraphInput {
  /** The milestone's tasks, in plan order. */
  tasks: number[];
  lines: Map<number, TaskLines>;
  merged: Set<number>;
  dropped: Set<number>;
  /** `parallel.shared-files`' entries, checked here before use. */
  sharedFiles: string[];
  /** The milestone's number, as `formatGraph` prints it; none prints no number. */
  milestone?: string;
}

export interface MilestoneGraph {
  milestone: string;
  /** The milestone's unmerged tasks, in plan order. */
  tasks: number[];
  edges: Edge[];
  barriers: Map<number, string[]>;
  /** The `dropped <n>` lines, then the `held <k> unmerged-dependency <m>` and `held <k> waits-for <n>` ones in task order. */
  held: string[];
  waves: number[][];
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const GLOB_CHAR = /[*?[\]{}]/;

/**
 * Refuses (`bad-config`, 65) a `parallel.shared-files` entry that could reach anything as more than
 * a repo path: empty, shaped like an option (`-`) or a git pathspec magic (`:`), absolute or
 * `~`-based, not canonical (a `..` or `.` part, a doubled `/`), holding a control character or a
 * glob character. A folder keeps its one trailing `/`.
 */
function checkSharedFiles(entries: string[]): void {
  for (const entry of entries) {
    const parts = entry.split("/");
    if (parts.at(-1) === "") parts.pop();
    const bad =
      entry === "" ||
      /^[-:~/]/.test(entry) ||
      CONTROL.test(entry) ||
      GLOB_CHAR.test(entry) ||
      parts.length === 0 ||
      parts.some((p) => p === "" || p === "." || p === "..");
    if (bad) throw new FactoryError("bad-config", `parallel.shared-files: ${JSON.stringify(entry)} is not a canonical repo path`, 65);
  }
}

/** Whether one path covers the other, case-insensitively: the same, or a folder holding it. */
function covers(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x === y || (x.endsWith("/") && y.startsWith(x)) || (y.endsWith("/") && x.startsWith(y));
}

/** The shared resources a path touches: each as a key (case-folded) and the label an edge prints. */
function resources(path: string, sharedFiles: string[]): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  const slash = path.lastIndexOf("/");
  const folder = path.slice(0, slash + 1);
  const base = path.slice(slash + 1).toLowerCase();
  for (const [g, group] of MANIFEST_GROUPS.entries()) {
    if (group.some((name) => name.toLowerCase() === base)) {
      out.push({ key: `manifest ${g} ${folder.toLowerCase()}`, label: `${folder}${group[0] ?? ""}` });
    }
  }
  const parts = path.split("/");
  const at = parts.findIndex((p, i) => i < parts.length - 1 && p.toLowerCase() === "migrations");
  if (at >= 0) {
    const dir = `${parts.slice(0, at + 1).join("/")}/`;
    out.push({ key: `migrations ${dir.toLowerCase()}`, label: dir });
  }
  for (const [s, entry] of sharedFiles.entries()) {
    if (covers(entry, path)) out.push({ key: `shared ${s}`, label: entry });
  }
  return out;
}

/** The reasons `j` waits for `i` (spec 5.3's rows but `unknown`), and whether the files or interfaces show it unstated. */
function edgeOf(i: number, a: TaskLines, j: number, b: TaskLines, sharedFiles: string[]): Edge | undefined {
  const reasons: string[] = [];
  const add = (reason: string): void => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  const stated = b.dependsOn?.includes(i) === true;
  if (stated) add("stated");
  for (const p of a.paths) {
    for (const q of b.paths) {
      if (covers(p, q)) add(`file ${q.length > p.length ? q : p}`);
    }
  }
  for (const name of b.consumes) if (a.produces.has(name)) add(`consumes ${name}`);
  const theirs = new Set(b.paths.flatMap((q) => resources(q, sharedFiles)).map((r) => r.key));
  for (const p of a.paths) {
    for (const r of resources(p, sharedFiles)) if (theirs.has(r.key)) add(`shared ${r.label}`);
  }
  if (reasons.length === 0) return undefined;
  return { from: i, to: j, reasons, unstated: !stated };
}

/**
 * The graph of one milestone (spec 5.3, 5.4). Edges join its unmerged tasks, dropped and held ones
 * included; a barrier waits for every earlier unmerged task and every later one waits for it. A task
 * whose `Depends on` names a task outside the milestone that `earlierMerged` says isn't merged is a
 * barrier, `unmerged-dependency <m>`, and held, with every task that waits for it, directly or not;
 * so is every task that waits for a dropped one. The waves are the longest-path layering of the
 * rest. Throws `bad-config` (65) for a `parallel.shared-files` entry that isn't a canonical repo path.
 */
export function graphMilestone(input: GraphInput, earlierMerged: (n: number) => boolean): MilestoneGraph {
  checkSharedFiles(input.sharedFiles);
  const own = new Set(input.tasks);
  const tasks = input.tasks.filter((n) => !input.merged.has(n));
  const linesOf = (n: number): TaskLines => {
    const l = input.lines.get(n);
    if (l === undefined) throw new Error(`no lines for Task ${n}`);
    return l;
  };

  const unmergedDeps = new Map<number, number[]>();
  const barriers = new Map<number, string[]>();
  for (const n of tasks) {
    const l = linesOf(n);
    const deps = (l.dependsOn ?? []).filter((m) => !own.has(m) && !earlierMerged(m));
    if (deps.length > 0) unmergedDeps.set(n, deps);
    const reasons = [...l.barriers, ...deps.map((m) => `unmerged-dependency ${m}`)];
    if (reasons.length > 0) barriers.set(n, reasons);
  }

  const edges: Edge[] = [];
  const edgeKeys = new Set<string>();
  for (const [x, i] of tasks.entries()) {
    for (const j of tasks.slice(x + 1)) {
      const e = edgeOf(i, linesOf(i), j, linesOf(j), input.sharedFiles);
      if (e === undefined) continue;
      edges.push(e);
      edgeKeys.add(`${i} ${j}`);
    }
  }
  const position = new Map(tasks.map((n, x) => [n, x]));
  /** Whether `j` waits for `i`, `i` before `j`: an edge, or either a barrier. */
  const waits = (i: number, j: number): boolean =>
    (position.get(i) ?? 0) < (position.get(j) ?? 0) && (edgeKeys.has(`${i} ${j}`) || barriers.has(i) || barriers.has(j));

  const roots = tasks.filter((n) => input.dropped.has(n) || unmergedDeps.has(n));
  const waitsFor = new Map<number, number[]>();
  for (const r of roots) {
    const reached = [r];
    for (const k of tasks.slice((position.get(r) ?? 0) + 1)) {
      if (!reached.some((x) => waits(x, k))) continue;
      reached.push(k);
      waitsFor.set(k, [...(waitsFor.get(k) ?? []), r]);
    }
  }
  const held: string[] = [];
  const order = (n: number): number => position.get(n) ?? tasks.length + n;
  const dropped = [...input.dropped].filter((n) => !input.merged.has(n)).sort((a, b) => order(a) - order(b) || a - b);
  for (const n of dropped) held.push(`dropped ${n}`);
  const out = new Set<number>(dropped);
  for (const k of tasks) {
    if (input.dropped.has(k)) continue;
    for (const m of unmergedDeps.get(k) ?? []) held.push(`held ${k} unmerged-dependency ${m}`);
    for (const r of waitsFor.get(k) ?? []) held.push(`held ${k} waits-for ${r}`);
    if (unmergedDeps.has(k) || waitsFor.has(k)) out.add(k);
  }

  const waveOf = new Map<number, number>();
  const waves: number[][] = [];
  const active = tasks.filter((n) => !out.has(n));
  for (const [x, k] of active.entries()) {
    let wave = 0;
    for (const i of active.slice(0, x)) if (waits(i, k)) wave = Math.max(wave, (waveOf.get(i) ?? 0) + 1);
    waveOf.set(k, wave);
    (waves[wave] ??= []).push(k);
  }
  return { milestone: input.milestone ?? "", tasks, edges, barriers, held, waves };
}

/**
 * A milestone's graph as the tools print it: `milestone <n>: tasks …`, the `dropped` and `held`
 * lines, `edge <i> <j> <reasons>` (with `unstated` last where it is), `barrier <n> <reasons>`, and
 * `wave <w>: …`, each list in task order.
 */
export function formatGraph(g: MilestoneGraph): string {
  const out = [`${g.milestone === "" ? "" : `milestone ${g.milestone}: `}tasks${g.tasks.map((n) => ` ${n}`).join("")}`];
  out.push(...g.held);
  for (const e of g.edges) out.push(`edge ${e.from} ${e.to} ${[...e.reasons, ...(e.unstated ? ["unstated"] : [])].join(", ")}`);
  for (const [n, reasons] of g.barriers) out.push(`barrier ${n} ${reasons.join(", ")}`);
  for (const [w, tasks] of g.waves.entries()) out.push(`wave ${w + 1}: ${tasks.join(" ")}`);
  return out.map((line) => `${line}\n`).join("");
}

/** A milestone's input, its tasks' lines read from the plan's text as `taskText` gives each. */
function milestoneInput(
  text: string,
  m: Plan["milestones"][number],
  merged: Set<number>,
  dropped: Set<number>,
  sharedFiles: string[],
): GraphInput {
  const tasks = m.tasks.map((t) => t.n);
  const lines = new Map(tasks.map((n) => [n, readTaskLines(taskText(text, n))]));
  return { milestone: String(m.n), tasks, lines, merged, dropped, sharedFiles };
}

/**
 * The graph of the plan's first open milestone, the first in plan order with a task neither merged
 * nor dropped (spec 5.4), or undefined when every task is one or the other. A task of an earlier
 * milestone counts as merged only when `merged` holds it. Refuses as `readPlan` and
 * `checkDependencies` do, and `bad-config` for a shared-files entry.
 */
export function openGraph(text: string, merged: Set<number>, dropped: Set<number>, sharedFiles: string[]): MilestoneGraph | undefined {
  const plan = readPlan(text);
  checkDependencies(plan, text);
  const open = plan.milestones.find((m) => m.tasks.some((t) => !merged.has(t.n) && !dropped.has(t.n)));
  if (open === undefined) return undefined;
  return graphMilestone(milestoneInput(text, open, merged, dropped, sharedFiles), (n) => merged.has(n));
}

/**
 * `factory-plan graph <plan>`, the plain form (spec 6.4): every milestone, each after a line
 * `milestone <n>` of its own (R142), as if every earlier one were merged and nothing were dropped,
 * so never `unmerged-dependency`. No records, no git, no settings. Refuses as `readPlan` and
 * `checkDependencies` do.
 */
export function plainGraph(text: string): string {
  const plan = readPlan(text);
  checkDependencies(plan, text);
  let out = "";
  for (const m of plan.milestones) {
    const g = graphMilestone(milestoneInput(text, m, new Set(), new Set(), []), () => true);
    out += `milestone ${m.n}\n${formatGraph(g)}`;
  }
  return out;
}
