# Milestones: tasks, checks, fixes and the summary

Each milestone of the promoted plan runs as below, on the work branch `work/<slug>` in your integration worktree, `~/.factory-worktrees/<project>/integration`, written `<integration>` here. Every git command there carries `--git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks>`, the worktree's own git folder and the product repo's own hooks folder ([SKILL.md](../SKILL.md)). How each run is started and read is in [runs.md](runs.md), what each brief holds in [briefs.md](briefs.md), and each record's format in [ledger.md](ledger.md).

## Milestone ids

- **`M1`, `M2`, …** in the plan's order. An id is never used twice in the workspace: `reviews/<m>/`, `scenarios/<m>.md` and the metrics are keyed by it. So a later piece of work goes on counting: after `M3`, its plan's first milestone is `M4`.
- **Never `design` or `final`:** those folders of `reviews/` hold the reviews that have no milestone, and the runner refuses both as milestone ids.
- **Every run of the milestone passes `--milestone <m>`**, the scenario writer's, the checks' and the fixes' included, and `--work <slug>`, as every run of the work does: `factory-metrics` counts the runs by both.
- **Every builder run names `--milestone <m>` and `--task`** (`--task <n>`, or `--task F<n>` for a fix task). `--milestone` places the run under its milestone's checks: a merged full-lane builder run without one is `bar-unmet` until after the final review ([quality-bar.md](quality-bar.md)). The bar finds a builder run's task review by the review's base, the builder's head. `--task` gives the run's task, which the work's state and the merge read, and the landing refuses `in-work` while a task is still in work.

## Starting a milestone

1. **Record its base,** the work branch's head as the milestone starts, in full, in the ledger. Its checks' briefs give it as BASE.

   ```sh
   git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> rev-parse HEAD
   ```

   ```text
   ## 2026-11-24 09:10 — M2: started
   - run: none
   - result: base 9f8e7d6c5b4a39281706f5e4d3c2b1a098765432 on work/notesexport
   - next: scenarios of M2
   ```

2. **Its scenarios,** unless they are skipped ([design-phase.md](design-phase.md)).

## Each task

1. **A builder run,** at the work branch's head, with the brief [briefs.md](briefs.md) gives: the task's text from the approved plan, `proposals/<slug>/plan-v<n>.md` in this folder, extracted with `factory-plan task --work`, in both modes, never from the work branch's copy. Its run carries `--task <n>`, the task's number in the plan; a fix task's carries `--task F<n>` (`M2 F1` is `--task F1`). A refusal of the check is the plan's defect: it goes back to the architect, or a ruling. A `plan-drift` refusal, the work branch's copy of the plan differing from the approved one, is a finding whose message names the commit that last changed the copy: its fix is a fix task that restores the approved copy, or, if the plan should change, the architect's amended plan, promoted as [changing-course.md](changing-course.md) says. A task that builds a stand-in for an outside service goes to `stand-in-builder` the same way.

   ```sh
   factory-plan check proposals/<slug>/plan-v<n>.md
   factory-plan task --work <slug> <n> --out briefs/<milestone>-T<n>-task.md
   factory-run builder --brief briefs/<milestone>-T<n>-builder.md --base work/<slug> --milestone <milestone> --work <slug> --task <n>
   ```

   A `sibling-base` refusal is a wrong `--base`: start the run again on the task's own base (`factory-run --tasks <slug>` lists its runs).

2. **A task-reviewer run** on the builder's branch, with the builder's report as its input. BASE is `base` in the task's first `run.json`, and HEAD is `head` in its latest, both in full.

   ```sh
   factory-run task-reviewer --brief <brief> --base factory/<run-id> --milestone <milestone> --work <slug> --task <n> --input runs/<run-id>/report.md
   ```

3. **Fix rounds,** when the review has a ❌ under Spec Compliance, a Critical or Important finding, or a ⚠️ item you confirm as a real gap. Adapted from superpowers' subagent-driven-development (`references/fix-loop.md`):
   - **Minor findings never enter the loop.** Note each in the review's ledger entry as `- deferred minor: <file:line> <one line in your words>`, for the final review.
   - **A finding labelled plan-mandated** is yours to rule on, with the design as the authority, before anything is sent.
   - **Each round is a fresh run (R11):** a builder run on the latest branch of the task, whose brief "lists findings from a review of your earlier work" and gives the open findings, with the builder's latest report as its input. The task reviewer is an open role: its findings go as written, except the words the brief check refuses, the hidden checks' plainer names (a security, architecture, final or design review, and the verifier), which you rephrase.
   - **Then a scoped re-review** by the task reviewer: its brief says "this is a re-review" and gives the findings under verification, FIX_BASE (the head the last review saw) and HEAD; its input is the builder's new report, with the fix reports at its end. First check that the fix report holds the covering tests, the command and the output.
   - **Up to `fix-rounds.cap` rounds** (3 at `size: small`, 5 otherwise: `factory-config get fix-rounds.cap`). From round 4 on, the builder runs one effort step above its setting, `--effort xhigh` for `high`, and never on another model (R12). A role already at `max` stays at `max`.

     ```sh
     factory-run builder --brief <brief> --base factory/<run-id> --milestone <milestone> --work <slug> --task <n> --input runs/<run-id>/report.md
     factory-run builder --brief <brief> --base factory/<run-id> --milestone <milestone> --work <slug> --task <n> --effort xhigh --input runs/<run-id>/report.md
     ```

   - **After each round,** ledger it (`M1 T3: fix round 2/5`, with how many findings are addressed and how many open). New Critical or Important breakage in the fix diff joins the open findings. Out-of-scope observations become deferred minors: they never extend the loop.
4. **At the cap,** stop sending rounds and settle each open finding with superpowers' breaker rules, each as a ruling (context `M1 T3`):
   - the reviewer is wrong, or the point is contestable: park it, with why the code stands
   - real, but nothing downstream builds on it: park it, as real and deferred
   - real and load-bearing (a later task builds on it, or it shows a defect in the plan): rule on the smallest change that unblocks the work, and carry it into the next task's brief. When every path forward is a guess, take it to the owner.

   Settle findings this way only at the cap, never earlier to end a loop. Parked findings go to the final review with both sides, and each task parked at the cap counts in the metrics.
5. **The merge,** of the task's latest run, with `factory-merge`, in both modes: it checks the branch, does the merge dry, checks the plan's copy, runs the guard over exactly the range it merges, then makes the merge commit in the integration worktree and records it. Nothing else merges onto the work branch.

   ```sh
   factory-merge <run-id>
   ```

   It prints the merge commit. Ledger the merge with its commit. When it refuses, it writes nothing:
   - `sibling-ancestor`: the branch holds another run's commits. Naming another task's run, the task waits for that task as a missing edge ([parallel.md](parallel.md)); naming a run of the task's own, it is a rebuild by cherry-pick, step 7.
   - `merge-conflict`: step 7, a rebuild; a conflict writes nothing, so there is nothing to undo.
   - `guard-hit`: deal with it as [guard-hits.md](guard-hits.md) says, at a task's merge. A fix run on top of the branch can't clear a hit; where a hit calls for a rebuild, that is step 7.
   - `plan-drift`: the finding of step 1.
   - `no-head`: no branch came back. A plan task's builder that reported DONE gets a task review at the work branch's head, then a fresh build on a finding, or the task dropped when it is clean ([parallel.md](parallel.md), "Runs with no head"). A fix task's is your ruling, ledgered, or the owner's, never `--drop`.
   - `unrecorded-merge` and `in-work`: a merge on the work branch the tool didn't make. Run `factory-merge <run-id>` once more for the run it names, which adopts the merge if it can; otherwise they stop the work and go to the owner.
   - `not-on-work`, `integration-dirty` and `git-failed`: stop the work and go to the owner.
   - `lock-busy`: wait for the next completion notice, then run it again.

   Under `off` no suite run is added: each task is built at the head it merges onto, so its builder's own suite saw the merged tree. Under `auto`, a suite run follows each merge ([parallel.md](parallel.md)).

6. **The task's branches,** after the merge. Don't delete the task's branches, the latest one and its earlier rounds', now or later in an unattended run: a branch delete asks the owner, and the work goes on without it. A merged `factory/*` branch costs nothing, and `factory-run --leftovers` lists it as merged. The owner deletes them when they are back: the summary and the end-of-work message hand them the list, with the command to run. Never use `-D`.
7. **Rebuilding a branch,** after a merge conflict (a conflict writes nothing, so there is nothing to abort), a `sibling-ancestor` naming a run of the task's own, or a guard hit. The runner brings a branch back only when it descends from the run's base (`not-descendant`), so the builder never rewrites the old branch: a fresh builder run starts at the work branch's head and applies the task's commits there.
   - **Its brief** is the task's own brief as before, plus: apply the commits `<old base>..<old head>` (full shas, from the task's `run.json` files) one at a time with `git cherry-pick -n`, and commit each again; then run the full suite, or, in a parallel wave, only the test files covering its change when the brief limits it so, as the builder role allows ([parallel.md](parallel.md)).
   - **After a conflict,** it resolves the conflicts so that the task's requirements still hold.
   - **After a guard hit,** it leaves out what the hit names: the file and line, or the commit whose message to write anew, in your words, never the matched text.
   - **Its run** carries the task's `--task <n>`. **Its branch** then has a full task review, BASE being its new base, then the merge, like any task. The old branch is never merged, so `-d` refuses it: ledger the rebuild's start as `<run-id> replaced by <run-id>`, naming the old branch's latest run and the rebuild's run ([ledger.md](ledger.md)), and list the old branch for the owner at the end of the work.

**A test under `Flaky`** in a worker's report for the task, the builder's, a fix round's or the task reviewer's, one that failed and then passed when run again on its own, is never counted as passed silently. It is a deferred finding: a `- deferred minor:` line in the task's ledger entry, naming the test, for the final review. It doesn't hold the task's merge.

## Parallel tasks

When `factory-config get parallel.mode` prints `auto`, a milestone's tasks run in waves, up to `parallel.builders` builders at once, as [parallel.md](parallel.md) says. At `off`, the default, the runner holds committing runs to one at a time, and the tasks go one by one as above.

**When a wave's task starts.** `factory-config get parallel.start` says. At `wave`, a wave starts once the one before it is merged, as before. At `parallel.start: eager`, the default, after each merge and its passed suite run, run `factory-plan graph --work <slug>` again, and start each task it lists in wave 1 that has no live line, at the work branch's head, recorded as its `line base`; `sibling-base`, a task's `**Alone:**` line and the milestone barrier still hold ([parallel.md](parallel.md), "The build: eager start"). Either way, the quiet suite run is at the milestone's last head, once every task is merged, before the milestone checks.

## The owner's own commits

The owner's own commit on the work branch is a step without a run: ledger it with its sha. It is a change like any other: the milestone's checks at the new head cover it, it gets no task review of its own, and a finding against it is triaged like any other. It is `ask the owner` only when the owner said the change is a decision of theirs.

## Milestone checks

Once every task is merged, at the milestone's head (the work branch's head, in full), the architecture reviewer, the security reviewer and the verifier run in parallel, each only if this factory has it, and the verifier only with scenarios. `parallel.checks` caps how many run at once.

```sh
factory-run architecture-reviewer --brief <brief> --base <head> --milestone <milestone> --work <slug> --input reviews/<milestone>/earlier-ARCH.md
factory-run security-reviewer --brief <brief> --base <head> --milestone <milestone> --work <slug> --input reviews/<milestone>/earlier-SEC.md
factory-run verifier --brief <brief> --base <head> --milestone <milestone> --work <slug> --input scenarios/M1.md --input scenarios/M2.md --input scenarios/M2-existing.md
```

- **Briefs** per [briefs.md](briefs.md). `earlier-ARCH.md` and `earlier-SEC.md` are passed only when there are earlier findings of that kind; without any, pass none, and the brief says so. The verifier gets every scenario file so far, each `scenarios/<m>-existing.md` included.
- **File each report as soon as its run ends,** as `reviews/<m>/<run-id>-<role>.md`, the verifier's results included.
- **A milestone whose builder runs changed only docs and tests** needs no security review: the bar decides it from the paths the milestone's builder runs changed, never from your word, and `factory-bar show --work <slug>` prints it (`security review <m>: not required: docs and tests only (<n> paths)`). Skip the security reviewer then, unless `security.review-docs-and-tests` is `true` (`factory-config get security.review-docs-and-tests`). The summary says why it didn't run.

## Triage

Into `reviews/<m>/triage.md`, one row per finding ([ledger.md](ledger.md)):

- **Blocker, Critical, High, Major or Medium:** fix now, unless the design defers it (`deferred`, with where), it is wrong (`won't fix`, with why), or it needs the owner (`ask the owner`).
- **Minor and Low:** deferred to the final review, as `deferred (Minor, for the final review)`, unless it is cheap and in this milestone's code.
- **A scenario not satisfied:** fix now. When the scenario asks for what the design leaves out, `won't fix`; when it shows the design missed what the owner wants, `ask the owner`. A scenario that could not run: find out why. A missing stand-in is a fix task; a limit of the sandbox is a ruling, or the owner's.
- **An existing-behaviour scenario not satisfied,** one from `scenarios/<m>-existing.md`: first find out whether the product already failed it before this milestone's work. One verifier re-run, at the milestone's base from the ledger, takes all of them. Its brief says "this is a re-run", gives their ids, and says it runs at the milestone's base. Its inputs are the existing-behaviour files that hold them and every verifier report of the milestone filed so far, so its `VER-<m>-<n>` ids continue the milestone's. File its report as `reviews/<m>/<run-id>-verifier.md`, like any.

  ```sh
  factory-run verifier --brief <brief> --base <base> --milestone <milestone> --work <slug> --input scenarios/<milestone>-existing.md --input reviews/<milestone>/<run-id>-verifier.md
  ```

  - **It passes there:** the milestone broke it. That is a regression, to fix now.
  - **It fails there too:** the current system already behaves so, and fixing it is new scope: `ask the owner`.
  - **It can't run there:** there is no telling which. `ask the owner`, with both results.

  Its results decide the first run's rows, and its own ids for the same scenarios take the same decisions. New-behaviour scenarios, those of `scenarios/<m>.md`, never get the base re-run: what this work added is this work's to fix, as above.
- **A test the baseline lists,** failing or not running as it did there, isn't new breakage, and is never triaged as one. The baseline's tests are the entries of the "Test baseline" section of `<promote.design-dir>/current-system.md` that the main branch's list also holds ([final-and-merge.md](final-and-merge.md), the merge gate); workers report them under a heading of their own, `Baseline`. An entry the work added to that list, or reworded, is a new failure, triaged like any other. A listed test that now fails another way, a new failure, or a test that ran at the baseline and now can't, is a finding like any other. With no baseline (the repo had no onboarding), every test counts.
- **A finding that questions what the owner decided:** `ask the owner`, always.
- **A real finding at an owner's severity is fixed, or goes to the owner (`ask the owner`): never `won't fix`, never parked at the fix-round cap, and never deferred past the work.** You may rule a finding wrong, with a reason, as a ruling; a real one stays the owner's to let through ([quality-bar.md](quality-bar.md), Severities and triage).
- **Rulings at once.** A finding tagged `needs-ruling` is one no builder can fix: a conflict between the design, the plan and a ruling, or a fix the task's rules forbid. When every open finding at an owner's severity of a review is tagged `needs-ruling`, rule on each at once, record each ruling, and run no fix round for them. A ruling that the finding is real still sends it to the owner, as above.
- **Each `won't fix`,** and each deferral the design doesn't make itself, is a ruling.

The verifier's `Satisfaction:` line is the milestone's score.

## Fixes

- **Fix tasks.** Group the fix-now rows into tasks, `M2 F1`, `M2 F2`, …, and fill in the triage's `task` column. Each is an ordinary task, as above: a builder run with `--task F<n>`, a full task review, fix rounds, and the merge.
- **The fix brief** is the task's text, in your own words: what's wrong, where (file and line), the expected behaviour, and the design section it follows from, then the global constraints. Never a finding's id, its reviewer, its report's words, or a scenario. A failed scenario becomes the behaviour the user expects, in your words ([briefs.md](briefs.md)). Never reuse the summary lines of `earlier-ARCH.md`, `earlier-SEC.md` or the triage: the guard reads every file under `reviews/` as report wording.
- **Scoped re-reviews (R12).** Once a reviewer's fix tasks are merged, the reviewer that raised the findings re-reviews them, at the work branch's head: its brief says "this is a re-review" and gives its own findings under verification, with their ids, FIX_BASE (the head it reviewed) and HEAD.
- **The verifier re-runs only the scenarios that failed:** its brief says "this is a re-run" and lists their ids; its inputs are the scenario files that hold them and every verifier report of the milestone filed so far.

  ```sh
  factory-run verifier --brief <brief> --base <head> --milestone <milestone> --work <slug> --input scenarios/M2.md --input reviews/<milestone>/<run-id>-verifier.md
  ```

- **Every later verifier run of a milestone,** a re-run or not, takes the milestone's earlier verifier reports as inputs, one `--input` each. The verifier numbers its new `VER-<m>-<n>` ids after the highest it is given, so an id names one finding across the milestone, and its triage row stays unique.

- **File each re-review** as above. Findings still open, and new problems in the fixes, go into the same triage: another fix task and re-review, up to `fix-rounds.cap` rounds for a finding, then the breaker rules, as at a task's cap.

## Metrics

```sh
factory-metrics --milestone <milestone>
```

It prints the milestone's runs by role, its limit stops, its failed and stopped runs, their worker time (`worker time:`, the sum of the runs' durations) and their reported cost. With the ledger's counts, it makes the milestone's row in `metrics.md` ([ledger.md](ledger.md)):

- satisfaction: the verifier's first score, then the score after its re-runs when they changed it, as `6/8 (75%) → 8/8 (100%)`
- findings by reviewer and severity, from the triage
- fix rounds per task, average and most, and the tasks parked at the cap, from the ledger
- escaped bugs: 0 for now ([final-and-merge.md](final-and-merge.md))
- runs by role, limit stops and worker time, from `factory-metrics`

## The summary

Tell the owner, in a few lines:

- the findings by severity, per reviewer
- what was fixed, deferred or decided
- the satisfaction score, and the metrics row
- the baseline's gaps, when there is a baseline: each of the baseline's tests (the entries that the main branch's list also holds) still listed, at the milestone's head, as failing or unable to run, and why. They never send a merge to the owner, so every summary lists them
- the host-only checks, when the repo's `CLAUDE.md` at the milestone's head lists any under `## Host-only checks` (below)
- the decisions made since the last summary, each with its id, its class and who made it, a board's with its tally and dissent
- the factory changes since the last summary (`factory-changes.md`)
- the merged `factory/*` branches this milestone's tasks left, as one command for the owner to run when they are back, `git -C <repo> branch -d <names>`, which refuses any that isn't merged (step 6 doesn't delete them)
- any tentative owner entry or imported preference to confirm ([memory.md](memory.md))

It follows `gates.milestone-summary`: at `wait`, wait for the owner's reply before the next milestone; at `inform`, send it and go on. Ledger it.

A scope window on this milestone ends here, with its digest: give the digest after the summary, then end the window as [decisions.md](decisions.md) says (Windows).

**Host-only checks.** A check that the sandbox can't run, such as tests that drive a device simulator, is listed with its exact command under `## Host-only checks` in the repo's `CLAUDE.md`, and workers report it as `Host-only`, never as a failure. At each summary, give the owner each command and the milestone's head, its full sha, and ask them to run them at that commit, in a terminal and a checkout of their own, and to say how each went. Ledger their answer, the commit and each check's result, as a step without a run: it is that check's evidence at the merge gate ([final-and-merge.md](final-and-merge.md)). A check they say failed is a finding of the milestone, triaged and fixed as above. Never run product code yourself, these checks included: the owner's terminal runs them, outside every sandbox.

## The retrospective

Then the retrospective, as [learning.md](learning.md) says. After it, the next milestone, or after the last one, the final review ([final-and-merge.md](final-and-merge.md)).

## What goes to the owner

Whatever the gates say: giving up a task, leaving a branch with unmerged work behind, deleting anything the owner might want (a kept clone, a branch `-d` refuses), and any change of what the owner decided.
