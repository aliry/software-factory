# Milestones: tasks, checks, fixes and the summary

Each milestone of the promoted plan runs as below, on the work branch `work/<slug>` in your integration worktree, `~/.factory-worktrees/<project>/integration`, written `<integration>` here. Every git command there carries `-c core.hooksPath=<hooks>`, the product repo's own hooks folder ([SKILL.md](../SKILL.md)). How each run is started and read is in [runs.md](runs.md), what each brief holds in [briefs.md](briefs.md), and each record's format in [ledger.md](ledger.md).

## Milestone ids

- **`M1`, `M2`, …** in the plan's order. An id is never used twice in the workspace: `reviews/<m>/`, `scenarios/<m>.md` and the metrics are keyed by it. So a later piece of work goes on counting: after `M3`, its plan's first milestone is `M4`.
- **Never `design` or `final`:** those folders of `reviews/` hold the reviews that have no milestone, and the runner refuses both as milestone ids.
- **Every run of the milestone passes `--milestone <m>`**, the scenario writer's, the checks' and the fixes' included: `factory-metrics` counts the runs by it.

## Starting a milestone

1. **Record its base,** the work branch's head as the milestone starts, in full, in the ledger. Its checks' briefs give it as BASE.

   ```sh
   git -C <integration> -c core.hooksPath=<hooks> rev-parse HEAD
   ```

   ```text
   ## 2026-11-24 09:10 — M2: started
   - run: none
   - result: base 9f8e7d6c5b4a39281706f5e4d3c2b1a098765432 on work/notesexport
   - next: scenarios of M2
   ```

2. **Its scenarios,** unless they are skipped ([design-phase.md](design-phase.md)).

## Each task

1. **A builder run,** at the work branch's head, with the brief [briefs.md](briefs.md) gives: the task's text from the plan, extracted with `factory-plan` from the integration worktree. A refusal is the plan's defect: it goes back to the architect, or a ruling. A task that builds a stand-in for an outside service goes to `stand-in-builder` the same way.

   ```sh
   factory-plan check <integration>/docs/plans/<slug>.md
   factory-plan task <integration>/docs/plans/<slug>.md <n> --out briefs/<milestone>-T<n>-task.md
   factory-run builder --brief briefs/<milestone>-T3-builder.md --base work/<slug> --milestone <milestone>
   ```

2. **A task-reviewer run** on the builder's branch, with the builder's report as its input. BASE is `base` in the task's first `run.json`, and HEAD is `head` in its latest, both in full.

   ```sh
   factory-run task-reviewer --brief <brief> --base factory/<run-id> --milestone <milestone> --input runs/<run-id>/report.md
   ```

3. **Fix rounds,** when the review has a ❌ under Spec Compliance, a Critical or Important finding, or a ⚠️ item you confirm as a real gap. Adapted from superpowers' subagent-driven-development (`references/fix-loop.md`):
   - **Minor findings never enter the loop.** Note each in the review's ledger entry as `- deferred minor: <file:line> <one line in your words>`, for the final review.
   - **A finding labelled plan-mandated** is yours to rule on, with the design as the authority, before anything is sent.
   - **Each round is a fresh run (R11):** a builder run on the latest branch of the task, whose brief "lists findings from a review of your earlier work" and gives the open findings, with the builder's latest report as its input. The task reviewer is an open role, so its findings may go as written.
   - **Then a scoped re-review** by the task reviewer: its brief says "this is a re-review" and gives the findings under verification, FIX_BASE (the head the last review saw) and HEAD; its input is the builder's new report, with the fix reports at its end. First check that the fix report holds the covering tests, the command and the output.
   - **Up to `fix-rounds.cap` rounds** (5 by default). From round 4 on, the builder runs one effort step above its setting, `--effort xhigh` for `high`, and never on another model (R12). A role already at `max` stays at `max`.

     ```sh
     factory-run builder --brief <brief> --base factory/<run-id> --milestone <milestone> --input runs/<run-id>/report.md
     factory-run builder --brief <brief> --base factory/<run-id> --milestone <milestone> --effort xhigh --input runs/<run-id>/report.md
     ```

   - **After each round,** ledger it (`M1 T3: fix round 2/5`, with how many findings are addressed and how many open). New Critical or Important breakage in the fix diff joins the open findings. Out-of-scope observations become deferred minors: they never extend the loop.
4. **At the cap,** stop sending rounds and settle each open finding with superpowers' breaker rules, each as a ruling (context `M1 T3`):
   - the reviewer is wrong, or the point is contestable: park it, with why the code stands
   - real, but nothing downstream builds on it: park it, as real and deferred
   - real and load-bearing (a later task builds on it, or it shows a defect in the plan): rule on the smallest change that unblocks the work, and carry it into the next task's brief. When every path forward is a guess, take it to the owner.

   Settle findings this way only at the cap, never earlier to end a loop. Parked findings go to the final review with both sides, and each task parked at the cap counts in the metrics.
5. **The guard,** on the task's latest branch, from this folder:

   ```sh
   factory-guard work/<slug>..factory/<run-id>
   ```

   On exit 0, merge. A hit blocks the merge. Read each hit's kind and the place it names:
   - **A false positive** (the product's own word that only looks hidden): every `guard.allow` entry is the owner's ([learning.md](learning.md)), so propose the entry and its ruling to the owner, and edit `factory.md` at their yes, with no run going, since `factory.md` is a control file. Then run the guard again. Until their yes, the hit blocks the merge.
   - **`guard-value` or `scenario-id`:** a leak, not a wording problem. Those values are made up, and reach a worker's commits only through something it was given. Stop: find how it got there (the run's brief, its inputs, its `log.jsonl`), write a ruling on what you found and what changes, and tell the owner. Then rebuild the branch (step 7).
   - **`scenario-text`:** a run of a story's words. When you judge it a coincidence, wording the product would have anyway, the scenario writer revises that story in other words. Copy the revised file to `scenarios/<m>.md` again, and take it through the scenario check and its gate again ([design-phase.md](design-phase.md)). Once it passes both, run the guard again on the task's branch. Otherwise it is a leak, as above.
   - **`scenario-in-base`,** at `scenarios/<m>.md <SC-id>`: the work branch, the range's base, already holds that scenario's id or one of its guard values, so the scenario protects nothing. It isn't the task's doing, so the task's branch isn't rebuilt, but the hit blocks the merge, as on every guard run until it is dealt with. Deal with it as at the scenario check ([design-phase.md](design-phase.md), Scenarios), with `work/<slug>` as its `<base>`, and as for an earlier milestone's file there, whichever milestone's file it names: every file is past its gate by now.
     - **The id:** propose letting it through, as every other id the base holds already passes: a `guard.allow` entry and a `[base words]` ruling that names it. The edit of `factory.md` waits for the owner's yes before the edit, and is made with no run going. New guard values couldn't clear it.
     - **A guard value:** the scenario file goes back to the writer for new guard values, and stays in place meanwhile. Copy that revision run's output over the file the hit names, and only that file: its `scenarios.md` over `scenarios/<m>.md`, or its `scenarios-existing.md` over `scenarios/<m>-existing.md`.

     Then run the guard again on the task's branch, with the same range, and merge on exit 0.
   - **`report-text` or `role-text`:** ten words of a filed report, or of a role prompt (the plugin's or this workspace's). The guard lets through every 10-word run that the whole tracked tree at the range's base holds, so these hits are words not at the range's base, as far as the check reads it: almost always words the task's commits brought in, or, rarely, words in a file the check doesn't read (one holding a NUL, a blob over its size cap, or files past its cap on bytes read). The quote-or-leak test is for that case. Find where the words come from: for `report-text`, the review under `reviews/` that holds the words at the place the hit names (`git -C <integration> -c core.hooksPath=<hooks> show factory/<run-id>:<path>` shows that file); for `role-text`, the role file. Then check whether the product held those words earlier, before any worker could have seen them, in a file since changed or removed: for a review, at its run's `base` (`runs/<review-run-id>/run.json`, the review being filed as `<review-run-id>-<role>.md`); for a role prompt, at the work's first base.

     ```sh
     git -C <integration> -c core.hooksPath=<hooks> show <base>:<path>
     ```

     - **The product's own words, already there** (a review quoted the product, or a role prompt happens to share its wording): a quote, not a leak, and it is never rebuilt away unless the owner asks. Bring the owner the hit's kind and place and where the product held the words: propose the entry and its ruling to the owner, and edit `factory.md` at their yes, with no run going, then run the guard again. Until their yes, the hit blocks the merge.
     - **Otherwise** it is a leak: rebuild the branch without it (step 7), and find how it got there, as for a `guard-value`.
   - **Any other hit:** rebuild the branch without it (step 7).

   A fix run on top of the branch can't clear a hit: the guard scans every commit of the range, the one that holds it included. Exit 65 (`scenario-format`), 64 and 70 are as in [design-phase.md](design-phase.md).
6. **The merge,** in the integration worktree, then the task's branches, the latest one and its earlier rounds', each deleted with `-d`:

   ```sh
   git -C <integration> -c core.hooksPath=<hooks> merge --no-ff --no-edit factory/<run-id>
   git -C <integration> -c core.hooksPath=<hooks> branch -d factory/<run-id>
   ```

   `-d` refuses a branch that isn't merged: leave that one, and never use `-D`. Ledger the merge with its commit.
7. **Rebuilding a branch,** after a merge conflict (`git -C <integration> -c core.hooksPath=<hooks> merge --abort` first) or a guard hit. The runner brings a branch back only when it descends from the run's base (`not-descendant`), so the builder never rewrites the old branch: a fresh builder run starts at the work branch's head and applies the task's commits there.
   - **Its brief** is the task's own brief as before, plus: apply the commits `<old base>..<old head>` (full shas, from the task's `run.json` files) one at a time with `git cherry-pick -n`, and commit each again; then run the full suite.
   - **After a conflict,** it resolves the conflicts so that the task's requirements still hold.
   - **After a guard hit,** it leaves out what the hit names: the file and line, or the commit whose message to write anew, in your words, never the matched text.
   - **Its branch** then has a full task review, BASE being its new base, then the guard and the merge, like any task. The old branch is never merged, so `-d` refuses it: ledger the rebuild's start as `<run-id> replaced by <run-id>`, naming the old branch's latest run and the rebuild's run ([ledger.md](ledger.md)), and list the old branch for the owner at the end of the work.

## Parallel tasks

- Only when the plan says the tasks' files don't overlap, and never more builders at once than `parallel.builders` (the runner refuses the next one with `parallel-cap`, exit 75).
- Each starts at the same head of the work branch and is reviewed on its own. Merge them one at a time, each through the guard first. A conflict is handled as above.

## The owner's own commits

The owner's own commit on the work branch is a step without a run: ledger it with its sha. It is a change like any other: the milestone's checks at the new head cover it, it gets no task review of its own, and a finding against it is triaged like any other. It is `ask the owner` only when the owner said the change is a decision of theirs.

## Milestone checks

Once every task is merged, at the milestone's head (the work branch's head, in full), the architecture reviewer, the security reviewer and the verifier run in parallel, each only if this factory has it, and the verifier only with scenarios. `parallel.checks` caps how many run at once.

```sh
factory-run architecture-reviewer --brief <brief> --base <head> --milestone <milestone> --input reviews/<milestone>/earlier-ARCH.md
factory-run security-reviewer --brief <brief> --base <head> --milestone <milestone> --input reviews/<milestone>/earlier-SEC.md
factory-run verifier --brief <brief> --base <head> --milestone <milestone> --input scenarios/M1.md --input scenarios/M2.md --input scenarios/M2-existing.md
```

- **Briefs** per [briefs.md](briefs.md). `earlier-ARCH.md` and `earlier-SEC.md` are passed only when there are earlier findings of that kind; without any, pass none, and the brief says so. The verifier gets every scenario file so far, each `scenarios/<m>-existing.md` included.
- **File each report as soon as its run ends,** as `reviews/<m>/<run-id>-<role>.md`, the verifier's results included.

## Triage

Into `reviews/<m>/triage.md`, one row per finding ([ledger.md](ledger.md)):

- **Blocker, Critical, High, Major or Medium:** fix now, unless the design defers it (`deferred`, with where), it is wrong (`won't fix`, with why), or it needs the owner (`ask the owner`).
- **Minor and Low:** deferred to the final review, as `deferred (Minor, for the final review)`, unless it is cheap and in this milestone's code.
- **A scenario not satisfied:** fix now. When the scenario asks for what the design leaves out, `won't fix`; when it shows the design missed what the owner wants, `ask the owner`. A scenario that could not run: find out why. A missing stand-in is a fix task; a limit of the sandbox is a ruling, or the owner's.
- **An existing-behaviour scenario not satisfied,** one from `scenarios/<m>-existing.md`: first find out whether the product already failed it before this milestone's work. One verifier re-run, at the milestone's base from the ledger, takes all of them. Its brief says "this is a re-run", gives their ids, and says it runs at the milestone's base. Its inputs are the existing-behaviour files that hold them and every verifier report of the milestone filed so far, so its `VER-<m>-<n>` ids continue the milestone's. File its report as `reviews/<m>/<run-id>-verifier.md`, like any.

  ```sh
  factory-run verifier --brief <brief> --base <base> --milestone <milestone> --input scenarios/<milestone>-existing.md --input reviews/<milestone>/<run-id>-verifier.md
  ```

  - **It passes there:** the milestone broke it. That is a regression, to fix now.
  - **It fails there too:** the current system already behaves so, and fixing it is new scope: `ask the owner`.
  - **It can't run there:** there is no telling which. `ask the owner`, with both results.

  Its results decide the first run's rows, and its own ids for the same scenarios take the same decisions. New-behaviour scenarios, those of `scenarios/<m>.md`, never get the base re-run: what this work added is this work's to fix, as above.
- **A test the baseline lists,** failing or not running as it did there, isn't new breakage, and is never triaged as one. The baseline's tests are the entries of the "Test baseline" section of `<promote.design-dir>/current-system.md` that the main branch's list also holds ([final-and-merge.md](final-and-merge.md), the merge gate); workers report them under a heading of their own, `Baseline`. An entry the work added to that list, or reworded, is a new failure, triaged like any other. A listed test that now fails another way, a new failure, or a test that ran at the baseline and now can't, is a finding like any other. With no baseline (the repo had no onboarding), every test counts.
- **A finding that questions what the owner decided:** `ask the owner`, always.
- **Each `won't fix`,** and each deferral the design doesn't make itself, is a ruling.

The verifier's `Satisfaction:` line is the milestone's score.

## Fixes

- **Fix tasks.** Group the fix-now rows into tasks, `M2 F1`, `M2 F2`, …, and fill in the triage's `task` column. Each is an ordinary task, as above: a builder run, a full task review, fix rounds, the guard and the merge.
- **The fix brief** is the task's text, in your own words: what's wrong, where (file and line), the expected behaviour, and the design section it follows from, then the global constraints. Never a finding's id, its reviewer, its report's words, or a scenario. A failed scenario becomes the behaviour the user expects, in your words ([briefs.md](briefs.md)). Never reuse the summary lines of `earlier-ARCH.md`, `earlier-SEC.md` or the triage: the guard reads every file under `reviews/` as report wording.
- **Scoped re-reviews (R12).** Once a reviewer's fix tasks are merged, the reviewer that raised the findings re-reviews them, at the work branch's head: its brief says "this is a re-review" and gives its own findings under verification, with their ids, FIX_BASE (the head it reviewed) and HEAD.
- **The verifier re-runs only the scenarios that failed:** its brief says "this is a re-run" and lists their ids; its inputs are the scenario files that hold them and every verifier report of the milestone filed so far.

  ```sh
  factory-run verifier --brief <brief> --base <head> --milestone <milestone> --input scenarios/M2.md --input reviews/<milestone>/<run-id>-verifier.md
  ```

- **Every later verifier run of a milestone,** a re-run or not, takes the milestone's earlier verifier reports as inputs, one `--input` each. The verifier numbers its new `VER-<m>-<n>` ids after the highest it is given, so an id names one finding across the milestone, and its triage row stays unique.

- **File each re-review** as above. Findings still open, and new problems in the fixes, go into the same triage: another fix task and re-review, up to `fix-rounds.cap` rounds for a finding, then the breaker rules, as at a task's cap.

## Metrics

```sh
factory-metrics --milestone <milestone>
```

It prints the milestone's runs by role, its limit stops, its failed and stopped runs, their total duration and their reported cost. With the ledger's counts, it makes the milestone's row in `metrics.md` ([ledger.md](ledger.md)):

- satisfaction: the verifier's first score, then the score after its re-runs when they changed it, as `6/8 (75%) → 8/8 (100%)`
- findings by reviewer and severity, from the triage
- fix rounds per task, average and most, and the tasks parked at the cap, from the ledger
- escaped bugs: 0 for now ([final-and-merge.md](final-and-merge.md))
- runs by role and limit stops, from `factory-metrics`

## The summary

First list the hidden words the work branch now holds. A task's merge can bring in a phrase that the repo guard doesn't check, such as a brief-only one, and from then on every brief whose base holds it lets it through:

```sh
factory-guard --base-words work/<slug>
```

Compare its `base-word` lines with the `[base words]` rulings in `ledger/rulings.md`. A word that none of them lists is new: record a `[base words]` ruling of its own, with only what is new ([ledger.md](ledger.md)), so nothing loosens silently through the milestone's merges.

Then tell the owner, in a few lines:

- the findings by severity, per reviewer
- what was fixed, deferred or ruled
- the satisfaction score, and the metrics row
- the baseline's gaps, when there is a baseline: each of the baseline's tests (the entries that the main branch's list also holds) still listed, at the milestone's head, as failing or unable to run, and why. They never send a merge to the owner, so every summary lists them
- the new rulings: every ruling since the last summary, a new `[base words]` ruling among them, with what it means: the net no longer catches those words
- the factory changes since the last summary (`factory-changes.md`)
- any tentative preference to confirm ([learning.md](learning.md))

It follows `gates.milestone-summary`: at `wait`, wait for the owner's reply before the next milestone; at `inform`, send it and go on. Ledger it.

## The retrospective

Then the retrospective, as [learning.md](learning.md) says. After it, the next milestone, or after the last one, the final review ([final-and-merge.md](final-and-merge.md)).

## What goes to the owner

Whatever the gates say: giving up a task, leaving a branch with unmerged work behind, deleting anything the owner might want (a kept clone, a branch `-d` refuses), and any change of what the owner decided.
