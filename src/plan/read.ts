import { fenceLines } from "../guard/patterns.ts";
import { FactoryError } from "../lib/errors.ts";

/*
 * The factory's reader of a plan (spec 6.4, R71). It reads the architect's own template headings,
 * `## Milestone <n>[: <title>]` and `### Task <n>[:.] <title>`, outside code fences, with CRLF read
 * as LF. A plan in another heading form is refused, and goes back to the architect.
 */

/** A task: its number, its title, and its lines' indexes, from its heading to `to` (exclusive). */
export interface PlanTask {
  n: number;
  title: string;
  from: number;
  to: number;
}

export interface Plan {
  milestones: { n: number; title: string; tasks: PlanTask[] }[];
}

const MILESTONE = /^## Milestone (\d+)(?::\s*(.*?))?\s*$/;
const TASK = /^### Task (\d+)(?:[:.]\s*|\s+|$)(.*?)\s*$/;
/** A heading of level 1 to 3: one ends a task. */
const HEADING_TO_3 = /^#{1,3}(?:\s|$)/;
/** A heading of level 1 or 2: one that isn't a milestone's ends the milestone. */
const HEADING_TO_2 = /^#{1,2}(?:\s|$)/;
/** A thematic break, which a plan puts before a milestone's heading. */
const BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/**
 * The plan's milestones and their tasks. Throws (65), each naming its line: `fence-unclosed`, a code
 * fence that never closes, since the headings after it can't be read; `task-outside-milestone`, a
 * task before the first milestone, or after a level-1 or level-2 heading that ended its milestone;
 * `task-duplicate`, a task number used a second time; and `no-tasks`, a plan with no task at all.
 * A task runs to the next heading of level 3 or less outside a fence, or the end.
 */
export function readPlan(text: string): Plan {
  const lines = text.split(/\r?\n/);
  const { inFence, unclosed } = fenceLines(lines);
  const open = unclosed[0];
  if (open !== undefined) throw refuse("fence-unclosed", `line ${open + 1}: a code fence that never closes`);
  const plan: Plan = { milestones: [] };
  let milestone: Plan["milestones"][number] | undefined;
  let task: PlanTask | undefined;
  const seen = new Map<number, number>();
  for (const [i, line] of lines.entries()) {
    if (inFence[i] || !HEADING_TO_3.test(line)) continue;
    if (task !== undefined) task.to = i;
    task = undefined;
    const m = MILESTONE.exec(line);
    if (m !== null) {
      milestone = { n: Number(m[1]), title: m[2] ?? "", tasks: [] };
      plan.milestones.push(milestone);
      continue;
    }
    if (HEADING_TO_2.test(line)) {
      milestone = undefined;
      continue;
    }
    const t = TASK.exec(line);
    if (t === null) continue;
    const n = Number(t[1]);
    if (milestone === undefined) throw refuse("task-outside-milestone", `line ${i + 1}: Task ${n} is in no milestone`);
    const first = seen.get(n);
    if (first !== undefined) {
      throw refuse("task-duplicate", `line ${i + 1}: Task ${n} is numbered again (first at line ${first + 1})`);
    }
    seen.set(n, i);
    task = { n, title: t[2] ?? "", from: i, to: lines.length };
    milestone.tasks.push(task);
  }
  if (seen.size === 0) throw refuse("no-tasks", "the plan has no \"### Task <n>\" heading in a milestone");
  return plan;
}

/** The plan's outline, as `factory-plan check` prints it. */
export function outline(plan: Plan): string {
  const named = (head: string, title: string): string => (title === "" ? head : `${head} ${title}`);
  const out: string[] = [];
  let tasks = 0;
  for (const m of plan.milestones) {
    out.push(named(`M${m.n}`, m.title));
    for (const t of m.tasks) out.push(named(`  T${t.n}`, t.title));
    tasks += m.tasks.length;
  }
  out.push(`plan: ${plan.milestones.length} milestone(s), ${tasks} task(s)`);
  return out.map((line) => `${line}\n`).join("");
}

/**
 * Task `n`'s text: from its heading to the next heading of level 3 or less outside a fence, or the
 * end, with LF line endings, less the blank lines and thematic breaks that end it (the break before
 * a milestone's heading), and ending in a newline. The plan must pass `readPlan`; a number it lacks
 * is `task-missing` (65).
 */
export function taskText(text: string, n: number): string {
  const task = readPlan(text)
    .milestones.flatMap((m) => m.tasks)
    .find((t) => t.n === n);
  if (task === undefined) throw refuse("task-missing", `the plan has no Task ${n}`);
  const lines = text.split(/\r?\n/).slice(task.from, task.to);
  while (lines.length > 1 && (lines.at(-1)?.trim() === "" || BREAK.test(lines.at(-1) ?? ""))) lines.pop();
  return `${lines.join("\n")}\n`;
}
