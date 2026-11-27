# Small work: the light lane

A small change to a product the factory already shipped doesn't need a design, a plan, scenarios and milestones. It goes through a light lane: a short intake, an architect's change note, one task with its review, one suite run, and the merge. Your integration worktree, `~/.factory-worktrees/<project>/integration`, is written `<integration>` here, and every git command there carries `--git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks>`, the worktree's own git folder and the product repo's own hooks folder ([SKILL.md](../SKILL.md)). How each run is started and read is in [runs.md](runs.md), what each brief holds in [briefs.md](briefs.md), and each record's format in [ledger.md](ledger.md).

## When

- **A piece of work sized `small`,** as the owner confirmed it at the intake ([design-phase.md](design-phase.md), Intake).
- **Once the project has merged a first piece of work:** the ledger holds a `merge: work/<slug> fast-forwarded` entry. This prints it, or nothing. Onboarding's landing is `onboarding: work/onboarding fast-forwarded`, and onboarding's landing doesn't count: it lands two documents, not a design and code. Likewise a re-survey's landing doesn't count, on `work/resurvey<yyyymmdd>` ([onboarding.md](onboarding.md)): it lands documents, not code, so a line that names that branch is no first merge.

  ```sh
  grep -nE 'merge: work/[a-z0-9]+ fast-forwarded' ledger/progress.md
  ```

- Medium and large work, and every project's first piece of work, take the full lane ([design-phase.md](design-phase.md)), with that size's budgets.
- **In a `critical` factory** (`factory-config get shape`), the lane is the same, but at the intake you propose `medium` for a change that touches what the design's security section protects, so that it gets the full lane and its security review. The owner decides.

**What it costs:** four runs, the change note, the builder, the task review and the suite run, plus two for each fix round, a builder and a re-review. Every run passes `--work <slug>`, and none passes `--milestone`. There are no scenarios, milestone checks, final review or verifier.

**In an unattended run,** the baseline `git diff` at the merge gate of an onboarded repo asks and waits for the owner; the coordinator runs no branch delete, leaving them to the owner, who gets them listed; and a push to a remote the owner hasn't confirmed private waits for them too, since `factory-push` refuses it. The work branch is made by `factory-branch` and landed by `factory-land`, which allow rules cover.

## 1. A short intake

In this session, with the owner: what is wanted and why, and what must keep working, one question at a time. No brainstorming, no approaches, and no factory design. The rest is [design-phase.md](design-phase.md)'s Intake: the slug, the `intake: <slug> started` entry, the check for commits made outside the factory, and the size, proposed from the setting below and recorded in the ledger and as the first line of `proposals/<slug>/STATUS.md`. The second command shows the budgets and the fix-round cap of the size the owner confirmed:

```sh
factory-config get intake.default-size
factory-config show --size <size>
```

Then draft the architect's brief, `briefs/<slug>-change.md`: it asks the architect to "write a change note", and gives the intake's decisions in the owner's words, what must keep working, the current-system document's path when the repo has one, and the `scope` when `factory.md` sets one ([briefs.md](briefs.md)).

## 2. The change note

An architect run at the main branch. Copy its output to `proposals/<slug>/change-v1.md`, and add `change-v1: under review` to `STATUS.md`, under its `size:` line. Then look for the line that says the change isn't small:

```sh
factory-run architect --brief briefs/<slug>-change.md --base <main-branch> --work <slug>
cp runs/<run-id>/output/change.md proposals/<slug>/change-v1.md
grep -n '^Not small:' proposals/<slug>/change-v1.md
```

- **A note saying `Not small:`** goes back to the owner, whatever `gates.design` says: propose a larger size, `medium` or `large`, with the note's reason in one line. At their yes:
  - **The size:** record it as at the intake, in a ledger entry and as a new `size: <size>` line of `STATUS.md`, after the note's lines. The first `size:` line stays as it was, so the file keeps the history; the last one is the size in force.
  - **The note:** mark it `change-v<n>: rejected (not small)`, with the version the owner saw.
  - **The full lane:** finish the intake with the owner as the full lane holds it, with brainstorming and the approaches ([design-phase.md](design-phase.md), Intake), then the design, with that size's budgets.

  If they keep it small, their answer goes back to the architect as a revision.
- **No design checker and no design reviewer.** The `gates.design` gate applies to the note:
  - `owner`: show the owner the note, its path in this folder. Their changes go back to the architect as a revision, in their words. Their yes approves it.
  - `coordinator`: approve it against the intake: it does what the owner asked, keeps what they said must keep working, and changes nothing else. The approval is a ruling, whose context is the slug.

  A note whose files reach outside the `scope` goes to the owner whatever the gate, as a design does.
- **A revision** is an architect run with the note as its input. Its brief asks it to "revise" and lists the decisions in your words. Its output is the next version, with the `STATUS.md` lines `change-v1: superseded by v2` and `change-v2: under review`.

  ```sh
  factory-run architect --brief <brief> --base <main-branch> --work <slug> --input proposals/<slug>/change-v1.md
  ```

Once approved, mark it `change-v<n>: approved`, ledger the approval, and commit this folder.

## 3. No promotion

The note stays in `proposals/<slug>/` and never goes into the repo. It goes to the builder as the task's text: append the approved version to its brief with `cat`, as a plan's task is appended ([briefs.md](briefs.md)). An open role may be given that one current file as an input, never the folder.

## 4. The task

Make the work branch from the main branch, and switch the integration worktree to it, with `factory-branch`:

```sh
factory-branch <slug>
```

Then the task runs as [milestones.md](milestones.md)'s "Each task" says, with `--work <slug>` in place of `--milestone <milestone>`:

1. **The builder,** at the work branch's head. Its brief is briefs.md's builder brief with the note as the task's text: one line of context, the note, and your resolution of any ambiguity. There is no plan, so no Global Constraints: the repo's `CLAUDE.md` holds the conventions, and the note says what must keep working.
2. **The task review,** on the builder's branch, with the same requirements and the builder's report as its input.
3. **Fix rounds,** up to the cap of a small piece of work, 3 unless a line of the profile or the project sets it. Minor findings never enter the loop: with no final review, the end-of-work message lists them as parked.

   ```sh
   factory-config get fix-rounds.cap --size small
   ```

4. **At the cap,** the breaker rules, as there.
5. **The guard and the merge into `work/<slug>`,** as there, a rebuild included.

```sh
factory-run builder --brief <brief> --base work/<slug> --work <slug>
factory-run task-reviewer --brief <brief> --base factory/<run-id> --work <slug> --input runs/<run-id>/report.md
factory-run builder --brief <brief> --base factory/<run-id> --work <slug> --input runs/<run-id>/report.md
factory-guard work/<slug>..factory/<run-id>
git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> merge --no-ff --no-edit factory/<run-id>
```

## 5. One suite run

First the guard on everything the landing will bring onto the main branch. A false positive is handled as [guard-hits.md](guard-hits.md) says; a real hit goes to the owner, since clearing it means rewriting the work branch's history:

```sh
factory-guard <main-branch>..work/<slug>
```

Then a builder run in the merge check's form ([final-and-merge.md](final-and-merge.md), step 3), at the work branch's head: its brief asks it to run the full suite and the checks the repo's `CLAUDE.md` names, to change nothing, and to report each command and its result, naming the baseline's tests as such. Its report is the merge's evidence.

```sh
factory-run builder --brief briefs/<slug>-suite.md --base work/<slug> --work <slug>
```

A failure outside the baseline's tests is a fix task, as in step 4, then the suite run again; or the owner's.

## 6. The merge

By the `gates.merge` gate and the steps of [final-and-merge.md](final-and-merge.md), with the task review where the final review would be:

- `owner`: bring them what was built, the task review's verdict, the suite run's results, what is parked, and the rulings. Wait for their yes.
- `coordinator`: merge only when the task review's last verdict approves the task, nothing is open but findings parked with rulings, and the suite run at the head being merged passed in full, apart from the baseline's tests. The merge is a ruling.
- Anything the gate doesn't cover goes to the owner, as there.

Then final-and-merge.md's steps: the main checkout ready, the main branch brought in if it moved (then the guard above and the suite run again), the fast-forward with `factory-land`, the base words, and the entry `merge: work/<slug> fast-forwarded`. Then its section "A push", the move of the integration worktree off the work branch (the branch's removal is the owner's), and the end-of-work message, with this work's rulings and its parked findings.

## The records

- **The ledger:** each step's entry, with the slug as its `<where>`, as `notesexport: builder done` ([ledger.md](ledger.md)).
- **`STATUS.md`:** `size: small` first, then the note's lines, as `change-v1: superseded by v2` and `change-v2: approved`.
- **Metrics:** one row in `metrics.md`, with the slug in its first column in place of a milestone id, and no satisfaction score: the findings, the fix rounds and what was parked at the cap, from the ledger; the runs by role, the limit stops and the worker time, from `factory-metrics --work <slug>` ([ledger.md](ledger.md)).
