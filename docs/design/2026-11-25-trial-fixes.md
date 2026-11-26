# Trial fixes: the guard's self-quotes and proportion

- **Date:** 2026-11-25
- **Status:** approved by the owner (2026-11-25). It is built with the onboarding and auto-resume follow-up (`2026-11-24-onboarding-and-auto-resume.md`), in the same build and the same final review.
- **From:** the first real trial (Task 21, 2026-11-25), recorded in the build ledger. Nine runs, all design and planning, stopped before any builder ran.

## Why

The trial showed two faults that would stop or bloat any project, not just the trial:

1. **The guard treats a reviewer's quote of the document it reviewed as hidden text.** Review reports are hidden from open roles, and the guard refuses any input holding a 10-word run of a report (`report-text`). A reviewer quotes the document it reviews, so the next version of that document "echoes a filed report". It hit 4 times in 9 runs:
   - the design checker was refused the revised design, and was skipped by ruling
   - the promotion to the repo needed four `guard.allow` passages
   - the plan was refused as the input to its own revision, and the coordinator stopped there, because auto mode denied its edit of `factory.md`
2. **Nothing keeps the design and plan in proportion.** A toy CLI got a 2,015-line design and an 1,850-line plan, in three design rounds, about 2 hours of worker time before any code.

## Goals and non-goals

- **Goals:** a review loop that runs without guard stops when no hidden text has actually leaked, and a design and plan sized to the project.
- **Non-goals:**
  - weakening the guard for text that really came from a hidden place
  - an automatic `guard.allow`
- **Anti-goal:** a cap so tight that a real decision is cut to fit it.

## 1. The guard: text a reviewer was given isn't its own

**The rule.** A 10-word run of a review report is hidden only if the reviewer didn't already have it. Runs that also appear in the open inputs its run was given are dropped from the report's shingles, as runs found in the base docs are dropped today. *Amended (the plan's R47, as ruled at its review):* a run keeps a copy only of the inputs an open role could have been handed, never one from the workspace's hidden places (scenarios, reviews, the ledger, runs), so a report's quotes of a hidden input stay hidden text, and a run whose inputs are all hidden keeps no copy.

**Approaches.**
- **(Chosen) Provenance by run.** A filed report is tied to the run that wrote it, by the `r<NNNN>-` start of its file name. `factory-run` keeps a copy of each run's inputs in the run's folder, and `loadPatterns` drops a report's runs found in that copy. This is exact: only what that reviewer was handed is let through.
- **Drop runs found in any open document (`proposals/`).** Simpler, but it launders: text that leaked from a report into a proposal would then be allowed everywhere.
- **Let the reviewer mark its quotes.** It relies on the reviewer, and a missed mark is the same stop.

**Details left to the planner:**
- where the copy lives in the run's folder
- that a report whose run has no copy (older runs, a hand-filed report) keeps today's behaviour
- the tests:
  - a report quoting its input lets that input's next version through
  - a report with its own new prose still refuses it
  - a report whose run had no copy refuses as today

**`guard.allow` stays an owner-approved edit** (my call). It was meant to be the third fix: letting the coordinator add exceptions without an edit of `factory.md`. All the trial's hits were self-quotes, which this rule removes, so what's left is rare. An exception to the guard that keeps hidden text from workers is a fair thing to stop for.

## 2. Proportion: a size, and budgets from it

**The setting.** `size: small | medium | large`, project-only.
- At the factory's design, the coordinator proposes one from the intake, with one line on why, and the owner confirms it in the same round of questions.
- The owner may change it later.

**The budgets,** as settings with these defaults by size, which any layer may override:

| | small | medium | large |
|---|---|---|---|
| `budget.design-lines` | 300 | 800 | 2000 |
| `budget.plan-lines` | 400 | 1200 | 2500 |
| design review rounds | 1 | 2 | 3 |

- A round is one review. Its Blocker and Major fixes get a scoped re-review, which isn't a new round. Minor findings are folded in by the architect with no re-review.
- At the last round, an open Blocker or Major goes to the owner, as the floor already says for anything unresolved.

**How it's held:**
- **The architect's brief states the budget,** and the architect role says what to cut first:
  - restated code
  - alternatives already ruled out
  - prose that repeats the intake
- **Over budget, the coordinator sends it back once before review,** with a cut brief: the budget, and "keep every decision, drop the rest". A second overrun is reviewed as it is.
- **The reviewer checks proportion.** Over budget is a Major finding when the length isn't carried by decisions.
- **`factory-run` refuses nothing for length.** The coordinator reads the length with `wc -l` from the output it copies anyway.

## Where this changes the approved designs

- **The guard's report shingles** (design §10, R17): runs from the reviewer's own inputs are dropped (section 1).
- **The design phase** (design-phase.md, learning.md): the size question, the budgets, the round cap and the cut-before-review step.
- **The trial runbook:** the re-trial is `size: small` and stops after the first two builder tasks are merged. It aims at the path this trial didn't reach: the builder, the simulated limit, the merge and the guard at merge.
