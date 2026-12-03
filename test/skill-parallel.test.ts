import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/*
 * Task 24's lines (R135): parallel.md, and the parallel lines of SKILL.md, milestones.md and
 * runs.md (spec 9, 7.2-7.8, S31, S33-S37). Each test is one ruling or one spec bullet. The fenced
 * commands of every reference are parsed by test/skills.test.ts's `PARSERS` check, parallel.md's
 * included.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COORDINATOR = join(root, "skills/factory-coordinator");

function read(rel: string): string {
  const file = join(COORDINATOR, rel);
  assert.ok(existsSync(file), `skills/factory-coordinator/${rel} is missing`);
  return readFileSync(file, "utf8");
}

function says(rel: string, anchors: readonly string[]): void {
  const text = read(rel);
  for (const anchor of anchors) assert.ok(text.includes(anchor), `${rel} doesn't say: ${anchor}`);
}

function saysNot(rel: string, anchors: readonly string[]): void {
  const text = read(rel);
  for (const anchor of anchors) assert.ok(!text.includes(anchor), `${rel} still says: ${anchor}`);
}

/** The bodies of the ```sh blocks of `text`, indented or not, as lines with the indent taken off. */
function shLines(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^( *)```sh\n([\s\S]*?)^\1```$/gm)) {
    const indent = m[1] ?? "";
    for (const line of (m[2] ?? "").split("\n")) out.push((line.startsWith(indent) ? line.slice(indent.length) : line).trim());
  }
  return out;
}

/** The section of `text` from the heading `## <title>` to the next `## ` heading. */
function section(text: string, title: string): string {
  const start = text.indexOf(`\n## ${title}\n`);
  assert.ok(start >= 0, `no section ## ${title}`);
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

/** Every code a tool prints: the first argument of each `new FactoryError(…)` and `refuse…(…)` call in src/. */
function toolCodes(): Set<string> {
  const codes = new Set<string>();
  const dir = join(root, "src");
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile() || !e.name.endsWith(".ts")) continue;
    const text = readFileSync(join(e.parentPath, e.name), "utf8");
    for (const m of text.matchAll(/(?:new FactoryError|\brefuse[A-Za-z]*)\(\s*"([a-z][a-z0-9-]*)"/g)) codes.add(m[1] ?? "");
  }
  return codes;
}

/**
 * The lines of `text` that hold a raw git merge in a code span or a fenced line: a command whose
 * first word is `git` (or ends in `/git`) and one of whose later words is exactly `merge` (R145).
 */
function rawMergeLines(text: string): string[] {
  const hits: string[] = [];
  const isHit = (code: string): boolean =>
    code.split(/[;&|]+/).some((part) => {
      const words = part.trim().split(/\s+/);
      return /^(?:\S*\/)?git$/.test(words[0] ?? "") && words.slice(1).includes("merge");
    });
  let fence: string | undefined;
  for (const line of text.split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== undefined) {
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = undefined;
      else if (isHit(line)) hits.push(line.trim());
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      continue;
    }
    for (const m of line.matchAll(/(`+)([\s\S]*?[^`])\1(?!`)/g)) {
      if (isHit(m[2] ?? "")) {
        hits.push(line.trim());
        break;
      }
    }
  }
  return hits;
}

/** parallel.md's one line that forbids a raw merge (R145 pins it by its full text). */
const MERGE_LINE = "- **Every merge is `factory-merge`'s,** in both modes: never a raw `git merge`, which the coordinator never runs.";

/** S31's brief line (spec 8.2, answer 2), word for word. */
const S31_BRIEF_LINE =
  "Never read, fetch or merge another task's `factory/*` or `spike/*` branch, other than the commits this brief names, and never copy from one. If your task needs a sibling's code, stop and report it as a missing edge.";

test("parallel.md exists, and SKILL.md's table links it as the parallel tasks' reference", () => {
  read("references/parallel.md");
  says("SKILL.md", ["| Parallel tasks | at `parallel.mode: auto`: waves, merges, the suite runs, resume | [parallel.md](references/parallel.md) |"]);
});

test("every code parallel.md names is one a tool prints", () => {
  const codes = toolCodes();
  const text = read("references/parallel.md");
  const named = [
    "parallel-cap",
    "lock-busy",
    "sibling-ancestor",
    "merge-conflict",
    "guard-hit",
    "no-head",
    "in-work",
    "unrecorded-merge",
    "plan-drift",
    "not-on-work",
    "integration-dirty",
    "git-failed",
    "sibling-base",
    "not-latest",
    "not-a-task",
  ];
  for (const code of named) {
    assert.ok(codes.has(code), `no tool prints ${code}`);
    assert.ok(text.includes(`\`${code}\``), `parallel.md doesn't name ${code}`);
  }
  // Every other code-shaped span is a code a tool prints, or one of these words.
  const words = new Set(["stopped-limit", "all-decisions", "factory-merge", "factory-land", "factory-run"]);
  for (const m of text.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)) {
    const span = m[1] ?? "";
    assert.ok(codes.has(span) || words.has(span), `parallel.md names ${span}, which no tool prints`);
  }
});

test("parallel.md applies only at parallel.mode: auto", () => {
  says("references/parallel.md", [
    "`factory-config get parallel.mode` prints `auto`",
    "nothing in this file applies",
    "[milestones.md](milestones.md)",
  ]);
  assert.ok(shLines(read("references/parallel.md")).includes("factory-config get parallel.mode"));
});

test("the graph: --tasks, then graph --work, at each wave's start; never the plain form or the work branch's copy", () => {
  const lines = shLines(read("references/parallel.md"));
  const tasks = lines.indexOf("factory-run --tasks <slug>");
  const graph = lines.indexOf("factory-plan graph --work <slug>");
  assert.ok(tasks >= 0 && graph === tasks + 1, "parallel.md doesn't run --tasks, then graph --work");
  says("references/parallel.md", [
    "at each wave's start",
    "Never work the graph out by reading the plan",
    "never from the work branch's copy",
    "never from the plain form",
    "which is for drafts",
  ]);
});

test("the wave: the wave base in full, builders in plan order one per Bash call, the cap waited out (7.2, 7.3)", () => {
  assert.ok(
    shLines(read("references/parallel.md")).includes(
      "factory-run builder --brief briefs/<milestone>-T<n>-builder.md --base <base> --milestone <milestone> --work <slug> --task <n>",
    ),
  );
  says("references/parallel.md", [
    "the work branch's head at the wave's start, recorded in full",
    "in plan order, one per Bash call",
    "A `parallel-cap` refusal (75) means wait for the next completion notice",
    "even when a sibling merged meanwhile",
  ]);
});

test("the merge's two steps: factory-merge, then the suite run at the new head; and the quiet one at the wave's end (S33)", () => {
  const lines = shLines(read("references/parallel.md"));
  const merge = lines.indexOf("factory-merge <run-id>");
  const suite = lines.indexOf(
    "factory-run builder --brief briefs/<milestone>-suite.md --base <head> --milestone <milestone> --work <slug> --task suite",
  );
  assert.ok(merge >= 0 && suite === merge + 1, "parallel.md's merge isn't factory-merge, then the suite run");
  says("references/parallel.md", [
    "A merge is two steps, and the next merge waits for the last",
    "after every merge onto the work branch, the wave's first included",
    "with no other builder live",
    "No run starts at a head until that head's suite run has passed",
    "`--task F<n>`",
    "under parallel load",
  ]);
});

test("merges as tasks become ready, ties in plan order; a freed builder slot to a due suite run first (call 8)", () => {
  says("references/parallel.md", [
    "in the order the tasks became ready, ties in plan order",
    "A freed builder slot goes first to a due suite run, then to work already started",
  ]);
});

test("the next wave starts only when the last has closed and its quiet suite run passed (call 3)", () => {
  says("references/parallel.md", ["The next wave starts only when the last has closed and its quiet suite run passed"]);
});

test("a task wave is not the final review's fix wave", () => {
  says("references/parallel.md", ["**task wave**", "the final review's fix wave"]);
});

test("each of factory-merge's refusals, and what it means", () => {
  const refusals = section(read("references/parallel.md"), "What each refusal means");
  for (const anchor of [
    "`sibling-ancestor` naming another task's run",
    "hold the task as a missing edge",
    "`sibling-ancestor` naming a run of the task's own",
    "rebuild it by cherry-pick",
    "`merge-conflict`",
    "`guard-hit`",
    "[guard-hits.md](guard-hits.md)",
    "`no-head`",
    "`in-work` and `unrecorded-merge`",
    "`plan-drift`",
    "`not-on-work`, `integration-dirty` and `git-failed`",
    "`sibling-base`",
    "a wrong `--base`",
  ]) {
    assert.ok(refusals.includes(anchor), `parallel.md's refusals don't say: ${anchor}`);
  }
});

test("S34: never widen what the graph allows", () => {
  says("references/parallel.md", ["Never widen what the graph allows", "never drop an edge the plan states or the files show"]);
});

test("S35: a task that changes what the product trusts runs alone", () => {
  says("references/parallel.md", [
    "A task that changes what the product trusts",
    "runs alone, in a wave of its own, even when the plan didn't mark it",
  ]);
});

test("S36: autonomy and gates unchanged; a question holds only its task and those that wait for it", () => {
  says("references/parallel.md", [
    "Autonomy and the gates are unchanged",
    "A question holds only its task and the tasks that wait for it",
  ]);
});

test("S37: after a stopped-limit, nothing new on that engine; parallel-cap and lock-busy are waited out", () => {
  says("references/parallel.md", [
    "After a `stopped-limit` on an engine, start nothing new on that engine",
    "`parallel-cap` and `lock-busy` are waited out",
    "never a reason to raise a cap",
  ]);
});

test("S31's brief line, word for word", () => {
  says("references/parallel.md", [S31_BRIEF_LINE]);
});

test("landing's unrecorded-merge goes to Stopping the work, its one adoption try included (code M6)", () => {
  const line = read("references/final-and-merge.md").split("\n").find((l) => l.trimStart().startsWith("- `unrecorded-merge` or `bad-run-record`:")) ?? "";
  for (const anchor of [
    "An `unrecorded-merge` stops the work as [parallel.md](parallel.md)'s \"Stopping the work\" says",
    "when the merge's second parent is a run's head, run `factory-merge <run-id>` once",
    "then `factory-land <slug>` again",
    "otherwise, and for a `bad-run-record`, it is the owner's, at every autonomy level",
  ]) {
    assert.ok(line.includes(anchor), `final-and-merge.md's landing line doesn't say ${anchor}`);
  }
});

test("S31's --input half, word for word, in parallel.md and briefs.md (security m1)", () => {
  const line = "A task's run takes as `--input` only its own task's runs' reports (a fix task: its suite run's).";
  says("references/parallel.md", [line]);
  says("references/briefs.md", [line]);
});

test("every merge by factory-merge, in one line: the only line of parallel.md with a raw merge in a code span (R145)", () => {
  const text = read("references/parallel.md");
  assert.ok(text.split("\n").some((l) => l.trim() === MERGE_LINE), "parallel.md lacks its merge line");
  assert.deepEqual(rawMergeLines(text), [MERGE_LINE]);
});

test("an unrecorded merge or a task line in-work stops the work: one adoption try, then the owner; read the task lines", () => {
  says("references/parallel.md", [
    "a task line `task <n> in-work`",
    "Read the task lines, never the run lines",
    "a run line `in-work` under a task line `merged` means nothing",
    "run `factory-merge <run-id>` once",
    "Otherwise tell the owner, naming the merge and the run, and ledger it",
  ]);
});

test("a task given up is dropped by factory-run --drop <its latest run>, never --close", () => {
  says("references/parallel.md", ["`factory-run --drop <its latest run>`", "never by `--close`", "`not-latest`"]);
});

test("runs with no head: a suite run's is its normal end; a fix task's or a no-task run's is ruled on, never dropped", () => {
  says("references/parallel.md", [
    "A suite run's `head - -` is its normal end, judged by its report",
    "is ruled on and ledgered, or asked, never dropped",
    "`not-a-task`",
    "a task review at the work branch's head",
    "--base <head> --milestone <milestone> --work <slug> --task <n> --input runs/<run-id>/report.md",
    "which waits for the owner's yes to the amended plan",
  ]);
});

test("a held task: its wave closes without it, and it rejoins on its own line at its own task base (call 7)", () => {
  says("references/parallel.md", [
    "its wave closes without it",
    "rejoins at the next wave's start",
    "at its own task base",
    "`--base factory/<old run>`",
    "after any other settlement, a fix round on its latest branch",
  ]);
});

test("the breaker's thresholds and its fallback to waves of one (call 15)", () => {
  says("references/parallel.md", [
    "a second merge conflict in one milestone",
    "a suite run that fails on what no task's tests showed",
    "two missing edges in one wave",
    "waves of one",
    "say why in the milestone summary",
  ]);
  // A parallel builder may run only the test files covering its change, so the breaker never counts on its own suite.
  saysNot("references/parallel.md", ["what no task's own suite showed"]);
});

test("milestones, triage fix tasks and the final fix wave run one at a time in both modes (call 13)", () => {
  says("references/parallel.md", [
    "Milestones, a milestone's triage fix tasks and the final review's fix wave run one at a time, in both modes",
  ]);
});

test("the factors (5.5's rows)", () => {
  says("references/parallel.md", [
    "start the longest first",
    "run the next waves one builder narrower, and say so in the milestone summary",
    "propose the file for `parallel.shared-files` once no run is live",
    "merge that task last",
    "on Copilot a spent allowance may become paid usage",
    "installs its dependencies again in its own clone",
    "a cache shared between runs stays a `sandbox.writable` entry, the owner's",
    "At `all-decisions`, gather a wave's questions into one message where you can",
  ]);
});

test("the ledger's wave entries, exactly as spec 7.7 shows them, and the resume's steps", () => {
  says("references/parallel.md", [
    "## 2026-12-02 10:05 — M2: wave 1 started\n- run: none\n- result: base 9f8e7d6c5b4a39281706f5e4d3c2b1a098765432 on work/unitconv; tasks 5, 6, 8 (graph --work, merged 1-4); parallel.builders 2 (profile), parallel.checks 3 (defaults)\n- next: builders of T5 and T6; T8 when a slot frees",
    "## 2026-12-02 12:40 — M2: wave 1 closed\n- run: none\n- result: merged T5 (3a4b5c6; suite r0062 passed), T6 (1a2b3c4; suite r0063 passed), T8 (r0064 @ 8e9f0a1; suite r0067 passed, quiet); head 6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a\n- next: wave 2: task 7",
    "`line base <sha>`",
    "git and the run records decide; the ledger confirms and never decides",
    "found on resume",
  ]);
  const resume = section(read("references/parallel.md"), "The ledger and a resume");
  for (const n of [1, 2, 3, 4, 5]) assert.ok(resume.includes(`\n${n}. `), `the resume has no step ${n}`);
});

test("reporting: the waves at a milestone's start, the summary's prose, and the extra runs under auto (7.8, call 16)", () => {
  says("references/parallel.md", [
    "`M2 in three waves: 5 6 8, then 7, then 9`",
    "the wall time against the worker time",
    "never in `metrics.md`'s table",
    "under `auto` only",
  ]);
});

test("what it decides alone, what follows autonomy, and what always asks the owner", () => {
  const text = read("references/parallel.md");
  const alone = section(text, "Who decides");
  for (const anchor of [
    "**Decides alone,**",
    "the order of starts and merges",
    "dropping a task that its review at the head found already met",
    "**Follows `autonomy`**",
    "adding a `parallel.shared-files` entry, with no run live",
    "**Asks the owner, always:**",
    "`parallel.mode: auto`",
    "a higher cap",
    "removing a shared-files entry",
    "a `factory-merge` `git-failed`",
    "anything that would widen what the graph allows",
    "goes back to the architect",
  ]) {
    assert.ok(alone.includes(anchor), `parallel.md's Who decides doesn't say: ${anchor}`);
  }
});

test("SKILL.md names factory-merge among its tools, and a raw git merge among the commands that ask", () => {
  const skill = read("SKILL.md");
  const tools = skill.split("\n").find((line) => line.startsWith("The factory's tools ("));
  assert.ok(tools?.includes("`factory-merge`"), "the tools line doesn't name factory-merge");
  const paragraph = skill.split("\n").find((line) => line.startsWith("**Commands run as written.**")) ?? "";
  assert.ok(paragraph.includes("a raw `git switch -c`, `git merge --ff-only` or `git merge`"), "the paragraph doesn't name a raw git merge");
  assert.ok(paragraph.includes("which the coordinator never runs"));
  assert.ok(paragraph.includes("every merge onto a work branch with `factory-merge <run-id>`"));
  // Only that paragraph names a raw merge in a code span (R145).
  assert.deepEqual(rawMergeLines(skill), [paragraph.trim()]);
});

test("milestones.md: parallel tasks point to parallel.md; the task's text from the approved copy, with --task", () => {
  says("references/milestones.md", [
    "[parallel.md](parallel.md)",
    "factory-plan task --work <slug> <n> --out briefs/<milestone>-T<n>-task.md",
    "factory-plan check proposals/<slug>/plan-v<n>.md",
    "factory-run builder --brief briefs/<milestone>-T<n>-builder.md --base work/<slug> --milestone <milestone> --work <slug> --task <n>",
    "--task F<n>",
    "`plan-drift`",
    "names the commit that last changed the copy",
  ]);
  const lines = shLines(read("references/milestones.md"));
  for (const line of [
    "factory-run builder --brief <brief> --base factory/<run-id> --milestone <milestone> --work <slug> --task <n> --input runs/<run-id>/report.md",
    "factory-run builder --brief <brief> --base factory/<run-id> --milestone <milestone> --work <slug> --task <n> --effort xhigh --input runs/<run-id>/report.md",
  ]) {
    assert.ok(lines.includes(line), `milestones.md's fix rounds lack: ${line}`);
  }
  saysNot("references/milestones.md", ["factory-plan check <integration>/", "factory-plan task <integration>/"]);
});

test("milestones.md: one merge step by factory-merge, each refusal's meaning; no merge --abort; sibling-base a wrong base", () => {
  const text = read("references/milestones.md");
  assert.ok(shLines(text).includes("factory-merge <run-id>"));
  says("references/milestones.md", [
    "`sibling-ancestor`",
    "a rebuild by cherry-pick",
    "`merge-conflict`",
    "`guard-hit`",
    "`no-head`",
    "a task review at the work branch's head",
    "never `--drop`",
    "`unrecorded-merge` and `in-work`",
    "`not-on-work`, `integration-dirty` and `git-failed`",
    "a conflict writes nothing",
    "A `sibling-base` refusal is a wrong `--base`",
    "Don't delete the task's branches",
    "git cherry-pick -n",
    "Under `off` no suite run is added",
  ]);
  saysNot("references/milestones.md", ["merge --abort", "--no-ff", "factory-guard work/<slug>..factory/<run-id>"]);
  assert.deepEqual(rawMergeLines(text), []);
});

test("runs.md: the caps by mode, lock-busy, --task, --tasks, --drop, a builder with no head, the stop's exception", () => {
  says("references/runs.md", [
    "At `parallel.mode: off`, the runner holds runs of a committing role to one at a time",
    "at `auto`, each cap is clamped to the owner's",
    "amid many runs, wait for the next completion notice",
    "`collect-failed`, `bad-bundle`, `not-descendant`, `reserved-path` (the worker committed `.factory-input` or `.factory-output`), `branch-exists`, `lock-busy`",
    "`--task <n>`, `--task F<n>` or `--task suite`",
    "required with `--milestone` on a committing run",
    "`sibling-base`",
    "factory-run --tasks <slug>",
    "a task line `task <n> in-work` or an `unrecorded-merge` line",
    "factory-run --drop <run-id>",
    "drop the task's latest run, which the message names",
    "`not-a-task`",
    "`fetched: false`",
    "the review at the head",
    "while its bring-back waits for the lock",
    "one whose worker had already ended at a usage limit stays `stopped-limit` (exit 3), its reset time kept",
    "`running runner-gone` for a `running` run whose runner is gone",
    "its record staying as it is",
  ]);
});

test("runs.md: every builder or stand-in builder with --milestone carries --task; a restart keeps it", () => {
  const lines = shLines(read("references/runs.md"));
  const starts = lines.filter((l) => /^factory-run (?:builder|stand-in-builder) .*--milestone /.test(l));
  assert.ok(starts.length >= 4, starts.join("\n"));
  for (const line of starts) assert.ok(/ --task (?:<n>|F<n>|suite)(?=\s|$)/.test(line), `no --task: ${line}`);
  says("references/runs.md", ["The run's `--work`, `--milestone` and `--task` go on the new run too"]);
});

test("runs.md: the code table holds factory-merge's codes, slug-used, and not-on-main's fix", () => {
  const text = read("references/runs.md");
  const codes = toolCodes();
  const merge = text.split("\n").filter((l) => l.startsWith("| `factory-merge` |"));
  assert.ok(merge.length > 0, "runs.md has no factory-merge rows");
  const rows = merge.join("\n");
  for (const code of [
    "unknown-run",
    "bad-run-record",
    "run-live",
    "not-mergeable",
    "no-head",
    "not-on-work",
    "not-on-main",
    "integration-dirty",
    "in-work",
    "unrecorded-merge",
    "sibling-ancestor",
    "merge-conflict",
    "plan-drift",
    "guard-hit",
    "no-integration",
    "upgrade-pending",
    "git-failed",
    "lock-busy",
  ]) {
    assert.ok(codes.has(code), `no tool prints ${code}`);
    assert.ok(rows.includes(`\`${code}\``), `runs.md's factory-merge rows don't name ${code}`);
  }
  says("references/runs.md", [
    "| `factory-branch` | `slug-used` | A slug an earlier work used: name the work again, as design-phase.md says; never delete its records. |",
    "The main checkout isn't on the main branch: tell the owner, who switches it back, and wait.",
  ]);
  saysNot("references/runs.md", ["switch the main checkout back to the main branch"]);
  assert.deepEqual(rawMergeLines(text), []);
});
