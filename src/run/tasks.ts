import { readPlan } from "../plan/read.ts";
import { approvedPlan, driftMessage } from "../work/approved.ts";
import type { ApprovedPlan } from "../work/approved.ts";
import { workContext } from "../work/context.ts";
import type { WorkContext } from "../work/context.ts";
import { taskStates, workState } from "../work/merged.ts";
import type { RunMerge } from "../work/merged.ts";
import { readRecords } from "../work/records.ts";
import type { TasksArgs } from "./args.ts";
import { runnerLiveness } from "./status.ts";
import type { RunRecord } from "./status.ts";

/*
 * `factory-run --tasks <slug>` (spec 6.4 `--tasks`, 7.7, call 26): the resume's first read, the
 * records' and git's account of a work's runs and tasks, never the ledger's. A listing mode like
 * `--leftovers`: it writes and starts nothing. Every line is built before any is printed, so a
 * refusal (`ancestry-unknown`, `bad-run-record`, …) prints nothing else.
 */

const short = (sha: string): string => sha.slice(0, 7);

/** A run is live while its record says `running` and its runner isn't shown gone (`runnerLiveness`). */
export const isLive = (r: RunRecord): boolean => r.state === "running" && runnerLiveness(r.pid, r.startedAt) !== "gone";

/**
 * `driftMessage` for `work/<slug>`, read by the branch's full ref so no tag of the name is read, and
 * the message naming it `work/<slug>` as the spec does; undefined when the copies are the same.
 */
export function workDrift(ctx: WorkContext, slug: string, approved: ApprovedPlan): string | undefined {
  const ref = `refs/heads/work/${slug}`;
  const drift = driftMessage(ctx, slug, approved, ref);
  return drift?.startsWith(`${ref}:`) === true ? `work/${slug}${drift.slice(ref.length)}` : drift;
}

/**
 * A run's line: `run <id> <role> T<n>|F<n>|suite|- <milestone>|- <state>[ <handled>] base <sha7>
 * head <sha7>|- merged <sha7>|in-work|unmerged|missing|-`. A `running` record whose runner is shown
 * gone (`live` false) says `runner-gone` after its state, as `--close` and `--drop` would record it.
 */
export function runLine(r: RunRecord, merge: RunMerge, live: boolean): string {
  const task = r.task === undefined ? "-" : /^\d/.test(r.task) ? `T${r.task}` : r.task;
  const gone = r.state === "running" && !live ? " runner-gone" : "";
  const handled = r.handled === undefined ? "" : ` ${r.handled}`;
  const head = r.head === undefined ? "-" : short(r.head);
  const merged = merge === "merged" && r.merged !== undefined ? `merged ${short(r.merged)}` : merge;
  return `run ${r.id} ${r.role} ${task} ${r.milestone ?? "-"} ${r.state}${gone}${handled} base ${short(r.base)} head ${head} ${merged}`;
}

/**
 * What `factory-run --tasks <slug>` prints, as one string: `unrecorded-merge <sha7> <run>|-` for
 * each merge on `work/<slug>` the tool didn't make, a `plan-drift: …` line when the work branch's
 * plan copy isn't the approved one (call 26: a report, not a refusal), a line per run of the work
 * in id order (`runLine`), then, for a work with a promoted plan, `task <n> <state>` for each task of
 * the approved copy with a run, in plan order, and `merged: <n>…`. The workspace's checks come
 * before any git (`workContext`). Throws, with nothing printed: `ancestry-unknown`,
 * `bad-run-record`, the workspace's refusals, `plan-unpromoted` and `readPlan`'s (65), `git-failed`
 * (70).
 */
export function listTasks(args: TasksArgs, env: NodeJS.ProcessEnv): string {
  const ctx = workContext(args.workspace, env);
  const slug = args.tasks;
  // The approved copy, read before any git: the task lines are its, never the work branch's.
  const approved = approvedPlan(ctx.workspace, slug);
  const plan = approved === undefined ? undefined : readPlan(approved.text.toString("utf8"));
  const records = readRecords(ctx.runsDir);
  const state = workState(ctx.g, ctx.repo, ctx.runsDir, slug, ctx.mainBranch, records);

  const lines = state.unrecorded.map((u) => `unrecorded-merge ${short(u.sha)} ${u.run ?? "-"}`);
  if (approved !== undefined) {
    const drift = workDrift(ctx, slug, approved);
    if (drift !== undefined) lines.push(`plan-drift: ${drift}`);
  }
  for (const r of records) {
    const merge = state.runs.get(r.id);
    if (merge !== undefined) lines.push(runLine(r, merge, isLive(r)));
  }
  if (plan !== undefined) {
    const states = taskStates(records, state, isLive);
    const merged: number[] = [];
    for (const m of plan.milestones) {
      for (const { n } of m.tasks) {
        const s = states.get(String(n));
        if (s === undefined) continue;
        lines.push(`task ${n} ${s}`);
        if (s === "merged") merged.push(n);
      }
    }
    lines.push(["merged:", ...merged].join(" "));
  }
  return lines.map((l) => `${l}\n`).join("");
}
