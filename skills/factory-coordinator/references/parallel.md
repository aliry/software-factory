# Parallel tasks

How a milestone's tasks run in waves: several builders at once, each task merged onto the work branch by `factory-merge` as it becomes ready, and a suite run after each merge. The rest of a task's life (its review, its fix rounds, its cap) is [milestones.md](milestones.md)'s; how a run starts, ends and is started again is [runs.md](runs.md)'s.

## When

Only when `factory-config get parallel.mode` prints `auto`:

```sh
factory-config get parallel.mode
```

At `off`, the default, tasks run one at a time, as [milestones.md](milestones.md) says, and nothing in this file applies. `auto` is the owner's alone: it is set in their profile, never by you.

Milestones, a milestone's triage fix tasks and the final review's fix wave run one at a time, in both modes: only tasks of one milestone share a wave, and a milestone's checks start once its last task is merged and its last wave closed.

A **task wave** here is a set of a milestone's plan tasks that run at once; it is not the final review's fix wave ([final-and-merge.md](final-and-merge.md)), which stays one task at a time.

## The graph

Read what may run together at each wave's start, from the records and the approved plan:

```sh
factory-run --tasks <slug>
factory-plan graph --work <slug>
```

The first lists the work's runs by task, with what each task's line has come to (`merged <sha7>`, `in-work`, ended, dropped); the second gives the waves of the tasks not yet merged or dropped, from the approved copy of the plan, `proposals/<slug>/plan-v<n>.md`. Never work the graph out by reading the plan, never from the work branch's copy, and never from the plain form, `factory-plan graph <plan>`, which is for drafts.

The graph's first wave, less what the factors below narrow, is this wave. A refusal of either command stops new runs of the work: `unrecorded-merge` and `in-work` as "Stopping the work" says, `plan-drift` as "What each refusal means" says.

## The wave, step by step

1. **The graph,** as above.
2. **Ledger the start** ("The ledger and a resume"): the wave base, the tasks, and the caps with their layers. The **wave base** is the work branch's head at the wave's start, recorded in full. A wave starts only once the suite run at that head has passed.
3. **Start the builders,** in plan order, one per Bash call, each at the wave base, even when a sibling merged meanwhile, until `parallel.builders` are live:

   ```sh
   factory-run builder --brief briefs/<milestone>-T<n>-builder.md --base <base> --milestone <milestone> --work <slug> --task <n>
   ```

   A `parallel-cap` refusal (75) means wait for the next completion notice, then start the next. Each brief is [briefs.md](briefs.md)'s, with S31's line ("Siblings' branches").
4. **As each builder ends,** its task goes on as [milestones.md](milestones.md) says, steps 2 to 4: a task review within `parallel.checks`, fix rounds on that task's own branch, the breaker rules at its cap. A builder with no head goes as "Runs with no head" says. A freed builder slot goes first to a due suite run, then to work already started (a fix round, a rebuild, a fresh build), then to the wave's next unstarted task.
5. **As each task's review is clean,** merge it, one at a time, in the order the tasks became ready, ties in plan order.
6. **The wave closes** when each of its tasks is merged, held or dropped, and the suite run at its final head has passed on a quiet machine. Ledger the close. The next wave starts only when the last has closed and its quiet suite run passed: then step 1 again.

### A task's line and its base

A task's branches form a line. It begins at the task's first build, at a fresh build (after a missing edge, or after a review's finding on a builder with no head), or at a rebuild after a conflict; a fix round or a continue run extends it, each `--base factory/<run-id>` of the latest. The **task base** is the base of the run that began its current line: the wave base for a first build, the work branch's head at that moment for the others. Its review's BASE is the task base. No run starts at a head until that head's suite run has passed.

### The merge

A merge is two steps, and the next merge waits for the last:

```sh
factory-merge <run-id>
factory-run builder --brief briefs/<milestone>-suite.md --base <head> --milestone <milestone> --work <slug> --task suite
```

The first makes the merge, with every check: the merge check, the merge done dry, the plan's copy, the guard over exactly the range it merges, then the merge commit and its record. `<head>` is the merge commit it prints. The second is the **suite run**: a builder run that only runs the suite and commits nothing, with [final-and-merge.md](final-and-merge.md)'s suite brief (run the full suite and the repo's `CLAUDE.md` checks, change nothing, report each command and its result). It runs:

- after every merge onto the work branch, the wave's first included, at the new head, before the next merge and before any run starts at that head; and
- once at the wave's end, at its final head, with no other builder live, so the suite runs on a quiet machine. The last merge's suite run is this one when no other builder was live while it ran.

A suite run that fails is a fix task: an ordinary task at that head, `--task F<n>`, whose builder gets the suite run's report, and whose merge is a merge like any other, with its own suite run. Builds and reviews already live go on meanwhile; merges wait. A `Flaky` test in a suite run is a deferred finding as always, noted "under parallel load".

Nothing rebases a task's branch: it merges as built and reviewed. A conflict is a rebuild ("What each refusal means").

## The build: eager start

`factory-config get parallel.start` prints `eager`, the default, or `wave`, which any layer may set and none can undo.

- **`wave`:** as before: a wave's tasks start together at its base, and the next wave starts once every task of this one is merged.
- **`eager`:** a task starts as soon as what it depends on is merged, not when its whole wave is. After each merge, once its suite run has passed, run `factory-plan graph --work <slug>` again: it lists in wave 1 the tasks whose dependencies are all merged. Start each of those with no live line at the work branch's head, that is, with no builder or task review of it live, and record that head as its `line base` in the entry that starts it, within `parallel.builders`.
- **What still holds:** `sibling-base` stands, so a task starts only at the work branch's head, never on a sibling's branch; an `Alone` task still runs alone, with no other builder live, as its `**Alone:**` line says; and the milestone barrier: no task of a later milestone starts while one is open, its checks included.
- **The quiet suite run** is at the milestone's last head, once every task of the milestone is merged, with no other builder live: an eager build has no wave's end to wait for, so this is the one run on a quiet machine. The suite run after each merge stays as above.
- **The ledger:** the entry that starts each task adds `line base <sha>`, as below; the breaker below still runs the rest of the milestone in waves of one.

## What each refusal means

`factory-merge` writes nothing when it refuses:

- `sibling-ancestor` naming another task's run: a missing edge, so hold the task as a missing edge until the task that run belongs to is merged or dropped, as `factory-run --tasks <slug>` says. Merged: a fresh build at the work branch's head, which begins a new line, ledgered `<old run> replaced by <new run>`, with a decision and an `unstated` lesson for the retrospective. Dropped: the held task goes to the architect with the dropped task's dependents. A run that is no plan task's (a fix task, a suite run, a spike, another work's run) is yours to rule on.
- `sibling-ancestor` naming a run of the task's own (an earlier line, a rebuild's replaced run): no missing edge and no hold, so rebuild it by cherry-pick, as for a conflict, with a brief that says so.
- `merge-conflict`: a rebuild. A fresh builder at the work branch's head cherry-picks the task's line (`<task base>..<old head>`), never merges it, and resolves the conflicts so the task's requirements still hold; it begins a new line. Then its full task review, and the merge's two steps; ledgered `<old run> replaced by <new run>`. A builder resolves it, never you. Its brief says to report, not fix, a failure of a test outside the task. The file goes to the factors' past conflicts.
- `guard-hit`: [guard-hits.md](guard-hits.md)'s.
- `no-head`: no branch came back; see "Runs with no head".
- `in-work` and `unrecorded-merge`: they stop the work ("Stopping the work").
- `plan-drift`: a finding, whose message names the commit that last changed the copy. Its fix is a fix task that restores the approved copy, or, if the plan should change, the architect's amended plan, promoted as [changing-course.md](changing-course.md) says.
- `not-on-work`, `integration-dirty` and `git-failed`: go to the owner, as `factory-land`'s do.
- At a run's start, `sibling-base` from `factory-run`: a wrong `--base`, your own slip and no missing edge. Read `factory-run --tasks <slug>`, and start the run again on its own task's base.
- `lock-busy` (75): another run held the lock; wait for the next completion notice and run it again.

## The rules

- **S34. Never widen what the graph allows,** and never drop an edge the plan states or the files show. A factor below may only narrow a wave: fewer tasks, or one alone.
- **S35. A task that changes what the product trusts** (authentication, permissions, a sandbox, credentials, input from outside, the build or the test harness) runs alone, in a wave of its own, even when the plan didn't mark it, so its review saw exactly the head it merges onto. It keeps any extra review the factory gives it.
- **S36. Autonomy and the gates are unchanged.** A question holds only its task and the tasks that wait for it, never the wave.
- **S37. After a `stopped-limit` on an engine, start nothing new on that engine;** runs on another engine may go on. `parallel-cap` and `lock-busy` are waited out, for the next completion notice: never a reason to raise a cap.
- **Siblings' branches (S31).** Every builder's brief has this line, word for word: "Never read, fetch or merge another task's `factory/*` or `spike/*` branch, other than the commits this brief names, and never copy from one. If your task needs a sibling's code, stop and report it as a missing edge." A branch that takes another run's commits is refused at its merge. A task's run takes as `--input` only its own task's runs' reports (a fix task: its suite run's).
- **Every merge is `factory-merge`'s,** in both modes: never a raw `git merge`, which the coordinator never runs.

## Dependencies and the environment

1. Every parallel clone or worktree installs its own dependencies, with the project's own install command (lifecycle scripts off where the toolchain allows). A dependency folder (`node_modules`, a virtualenv, `vendor`) is never linked or shared between clones, and never points outside its clone.
2. Why: a link out of the clone is untracked in git, because an ignore rule ending in a slash (`node_modules/`) matches folders, not links, so every dirty-tree check fails. And under the worker sandbox a lookup that leaves the clone fails (`EPERM`) while a real install passes, so the same tests fail only in the linked clone.
3. When the environment fails, a builder stops and reports `NEEDS_CONTEXT` with the failure. It never patches production code, `.gitignore`, lockfiles or any file outside its task's Files list to get round it.
4. A controller outside the factory, when one checks the work, verifies each task in its own clone, with its own install and with every `GIT_*` variable unset: some tools put them into the shell, and they break tests that drive git. You never do: you run no product code ([SKILL.md](../SKILL.md), Isolation). Your check of a task is its workers' reports and the suite run, each in its own clone with its own install. Never put that `GIT_*` clause into a worker's brief: a worker keeps the runner's own git variables ([runs.md](runs.md)).

Every parallel builder's brief says points 1 and 3, in your words: its clone installs its own dependencies and links none, and when the environment fails it stops and reports `NEEDS_CONTEXT`, patching nothing to get round it.

**Full suites one at a time.** Full test suites of parallel tasks run one at a time on one machine (or within a small cap), while builders run only the test files covering their change. With several suites, builders and builds at once, a load average of 60 made timing tests fail in every task, and builders then edited shared tests' timing, out of scope. A test failing outside a task's files is not that task's to change. It is a finding for the suite run and its fix task. Every parallel builder's brief limits it to the test files covering its change, as the builder role allows in a parallel wave: the suite run after its merge runs the full suite.

## The factors

The graph says what may run together; these say whether it should. Weigh each at a wave's start; each can only narrow a wave.

- **Risk:** S35, above.
- **Size:** a wave's slowest task sets its length. With fewer slots than tasks, start the longest first (by the plan's step count and the toolchain's known suite time). Each run installs its dependencies again in its own clone: that time and disk count, and a cache shared between runs stays a `sandbox.writable` entry, the owner's.
- **Timing tests:** parallel suites slow each other. When the same test flakes in two waves, run the next waves one builder narrower, and say so in the milestone summary.
- **Engine limits:** a wave spends an engine's limit as fast as its width; S37, above.
- **Cost:** parallelism adds runs (a suite run per merge, a rebuild per conflict) and spends faster, and on Copilot a spent allowance may become paid usage.
- **Questions:** S36, above. At `all-decisions`, gather a wave's questions into one message where you can.
- **Past conflicts:** a merge conflict on a file the graph didn't see as shared is a lesson: propose the file for `parallel.shared-files` once no run is live.
- **Likely conflicts:** a builder's report lists its files changed, and the task reviewer flags any outside the task's Files list. When such a file is one another task of the wave lists, or has merged, merge that task last, and expect its suite run to matter.

## Stopping the work

An `unrecorded-merge` line, from `factory-run --tasks <slug>`, `factory-plan graph --work <slug>` or `factory-merge`, stops the work: new runs of the work stop and nothing lands. So does a task line `task <n> in-work`, which always comes with one. Read the task lines, never the run lines: a run line `in-work` under a task line `merged` means nothing (an earlier round).

When the merge's second parent is a run's head, run `factory-merge <run-id>` once: it adopts the merge if it is exactly git's merge of that head and every check passes, and the work goes on. Otherwise tell the owner, naming the merge and the run, and ledger it. Nothing in the factory rewrites a branch: the owner moves `work/<slug>` back, lands by hand, or gives the work up.

## Failures

- **A run that fails or stops** is started again by [runs.md](runs.md)'s rules, with its `--task`; its siblings go on.
- **A held task** (waiting on the owner or the board, on a `NEEDS_CONTEXT` answer, or on a finding parked at the cap): its wave closes without it, and the tasks that wait for it, directly or not, don't start. When it is settled it rejoins at the next wave's start on its own line, at its own task base: after `NEEDS_CONTEXT`, runs.md's continue run, `--base factory/<old run>`, with the old brief and the answers; after any other settlement, a fix round on its latest branch. Its merge is a three-way merge onto the head as it then stands, with its own suite run.
- **A task given up** is dropped by `factory-run --drop <its latest run>`, never by `--close`. `--drop` refuses any other run of the task, `not-latest`, naming the latest. A dropped task is a plan defect for its dependents: back to the architect. Nothing merged is undone.

  ```sh
  factory-run --drop <run-id>
  ```

### Runs with no head

A run that reported DONE and brought back no commit of its own has no head: `--tasks` prints `head - -`, and `factory-merge` refuses it, `no-head`.

- **A plan task's builder** (`--task <n>`): a task review at the work branch's head decides, BASE the task base, with the builder's report as its input, asking whether the work branch as it stands meets the task:

  ```sh
  factory-run task-reviewer --brief briefs/<milestone>-T<n>-review.md --base <head> --milestone <milestone> --work <slug> --task <n> --input runs/<run-id>/report.md
  ```

  A finding is a fresh build at the head, which begins a new line, ledgered `<old run> replaced by <new run>`. A clean review: drop the task, by a decision, with `factory-run --drop` on the review's run (the task's latest), and its dependents go to the architect, which waits for the owner's yes to the amended plan.
- **A suite run's `head - -` is its normal end, judged by its report,** never a review at the head.
- **A fix task's (`--task F<n>`) or a no-task run's** DONE with no head is ruled on and ledgered, or asked, never dropped: a fresh run at the head, or the finding it was for closed as met with the evidence (for a fix task of a failed suite run, a suite run at the head that passed), or the owner's question. `--drop` refuses it, `not-a-task`.

### The breaker

After a second merge conflict in one milestone, or a suite run that fails on what no task's tests showed, or two missing edges in one wave, run the rest of that milestone in waves of one, as a decision of your own, and say why in the milestone summary. The next milestone starts in `auto` again.

## The ledger and a resume

git and the run records decide; the ledger confirms and never decides. Each task's own entries are as [ledger.md](ledger.md) says, with context `M2 T5`; the entry that starts a task's line adds `line base <sha>` to its result. On a resume:

1. Run `factory-run --tasks <slug>` and `factory-plan graph --work <slug>`: what is merged, live, ended and dropped is theirs. An `unrecorded-merge`, or a task line `task <n> in-work`, goes to "Stopping the work" first, its adoption try included.
2. Read the milestone's last `wave <k> started` with no `closed` after it, for the wave's base and tasks.
3. For each of the wave's tasks: merged is done, and a missing ledger entry for its merge is written, marked "found on resume"; live waits for its notice; ended but unmerged goes on from the step its record's state and its report say ([runs.md](runs.md)), and a builder with no head and no review after it gets the review at the head; a task with no run starts at the wave base.
4. If the work branch's head is a merge with no passed suite run at it, run one first, before anything else starts there.
5. Ledger any disagreement between the ledger and git or the records, and act on git and the records.

Two entries of their own, in [ledger.md](ledger.md)'s form:

```text
## 2026-12-02 10:05 — M2: wave 1 started
- run: none
- result: base 9f8e7d6c5b4a39281706f5e4d3c2b1a098765432 on work/unitconv; tasks 5, 6, 8 (graph --work, merged 1-4); parallel.builders 2 (profile), parallel.checks 3 (defaults)
- next: builders of T5 and T6; T8 when a slot frees
```

```text
## 2026-12-02 12:40 — M2: wave 1 closed
- run: none
- result: merged T5 (3a4b5c6; suite r0062 passed), T6 (1a2b3c4; suite r0063 passed), T8 (r0064 @ 8e9f0a1; suite r0067 passed, quiet); head 6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a
- next: wave 2: task 7
```

## Reporting

- **At a milestone's start,** the owner's message names the waves and the width: `M2 in three waves: 5 6 8, then 7, then 9`.
- **The milestone summary** gains, in its prose: the waves and their tasks, conflicts, rebuilds and missing edges, the suite runs, any fallback to waves of one and why, tests flaky under load, and the wall time against the worker time; never in `metrics.md`'s table, whose format stays.
- **Extra runs,** counted under `auto` only: one suite run per merge, plus at most one per wave; a rebuild per conflict; a fresh build per missing edge. In both modes, a builder with no head adds a task review at the head, and a fresh build if that review finds.

## Who decides

- **Decides alone,** ledgered as a decision of its class: the order of starts and merges; running fewer tasks than the wave, or a task alone; a wave one builder narrower after flakes; the fallback to waves of one; holding a task for a missing edge; dropping a task that its review at the head found already met.
- **Follows `autonomy`** (a small change, since it only adds waiting): adding a `parallel.shared-files` entry, with no run live.
- **Asks the owner, always:** `parallel.mode: auto` (they set it in their profile), a higher cap, removing a shared-files entry, an `unrecorded-merge` (and a task line `in-work` with it) that `factory-merge` doesn't adopt, a `factory-merge` `git-failed`, and anything that would widen what the graph allows. A plan defect (a wrong or missing dependency that changes what gets built, a dropped task's dependents) goes back to the architect, as [changing-course.md](changing-course.md) says.
