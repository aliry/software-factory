# Guard hits: at a promotion, at a scenario check and at a task's merge

`factory-guard` checks a range of the product repo for hidden material. Run it from this folder, where the range is read in the product repo: `HEAD` there is the owner's main checkout, so every range names its branches. It runs at three places, and what a hit means depends on where:

- **At a promotion:** `factory-guard <base>..work/<slug>`, on the one commit that promotes a design or a plan ([design-phase.md](design-phase.md), Promotion), or on the two commits that promote onboarding's documents ([onboarding.md](onboarding.md)).
- **At a scenario check:** `factory-guard <main-branch>..work/<slug>`, on the whole work branch, as soon as a milestone's scenarios are copied in ([design-phase.md](design-phase.md), Scenarios).
- **At a task's merge:** `factory-merge <run-id>`'s `guard-hit`, on the task's latest branch: it names how many hits and their kinds, and `factory-guard work/<slug>..factory/<run-id>` lists them ([milestones.md](milestones.md), step 5). The final review's fix wave ([final-and-merge.md](final-and-merge.md)) and small work's task ([small-work.md](small-work.md)) are merged the same way.

Integration worktree commands below use `<integration>` and `<hooks>` as [SKILL.md](../SKILL.md) says. The guard's exit:

- **0,** `guard: clean (<n> commits)`: go on.
- **1:** one `<kind>  <where>` line per hit, never the matched text. A hit blocks what the guard gates (the promotion, the milestone's first task, the merge) until it is dealt with as below, and the guard, run again on the same range, comes out clean.
- **65,** `scenario-format`: a file in `scenarios/` isn't a scenario file. Every open role's run is refused while it is there (`scenario-format`).
- **64** is a bad range, and **70** a failure of git or the guard: read the message.

The guard lets through every word, id and 10-word run that the whole tracked tree at the range's base holds. So a hit is something not at the range's base, as far as the check reads it, which was brought in by the range's commits, or, for a scenario, something the base already holds (`scenario-in-base`).

## The table

| Hit | At a promotion | At a scenario check | At a task's merge |
|---|---|---|---|
| A false positive: the product's own word that only looks hidden | the owner's entry | the owner's entry | the owner's entry |
| `guard-value`, `scenario-id` | hidden material in the copy | at the new file: a revision; else on the work branch | a leak |
| `scenario-text` | hidden material in the copy | at the new file: a revision; else on the work branch | a coincidence, or a leak |
| `report-text`, `role-text` | hidden material in the copy | on the work branch | a quote, or a leak |
| `scenario-in-base` | the scenario's id or guard value | the scenario's id or guard value | the scenario's id or guard value |
| Any other kind | hidden material in the copy | on the work branch | a rebuild |
| Exit 65, `scenario-format` | the file back to the writer | the file back to the writer | the file back to the writer |

A fix commit on top of a range can't clear a hit: the guard scans every commit of the range, the one that holds it included.

## A false positive, anywhere

The product's own word that only looks hidden: every `guard.allow` entry is the owner's ([learning.md](learning.md)), so propose the entry and its ruling to the owner, and edit `factory.md` at their yes, with no run going, since `factory.md` is a control file. Then run the guard again. Until their yes, the hit blocks what the guard gates.

## At a promotion

The range holds the promotion's commit alone, so every hit but `scenario-in-base` is in the copied text. Onboarding's promotion makes two commits, `docs: current system` and then `docs: conventions`, and its range holds both.

- **Hidden material in the copy:** take it out of the copy, `git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> commit -q --amend --no-edit`, and run the guard again until it is clean. Make the same change in the proposal, so the two stay the same, and record it as a ruling. A change to what the document says is a revision instead: back to the architect, then amend the commit with the approved revision.
- **A hit in `docs: current system`,** the first of onboarding's two commits: an amend reaches only the last, and a fix on top can't clear it, so both commits are made again on the work branch. Put `work/onboarding` back at the onboarding base, `git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> reset -q --hard <base>`, which no rule covers, so the owner is asked; then, with the copy and its proposal mended as above, steps 1 and 2 of onboarding's promotion again, and the guard on the same range.
- **`scenario-in-base`,** at `scenarios/<m>.md <SC-id>`: not the commit's, but a scenario whose id or guard value the base already holds. Deal with it as below, with the promotion's `<base>`, and as for an earlier milestone's file.
- **Exit 65,** `scenario-format`: as at a scenario check.

## At a scenario check

The range is the whole work branch, and "the new file" is the scenario file just copied in, `scenarios/<m>.md` or `scenarios/<m>-existing.md`.

- **Exit 65,** `scenario-format`: the copy isn't a scenario file. Remove it from `scenarios/` at once, since every open role's run is refused while it is there; the writer's original stays in its run folder. Then a revision: the brief asks the writer to "revise", says what to fix, and the drafts, `runs/<run-id>/output/scenarios.md` and, when there is one, `runs/<run-id>/output/scenarios-existing.md`, are its inputs.
- **`guard-value`, `scenario-id` or `scenario-text` at the new file's own values or words** (look at the place the hit names): the work branch already holds them, because the writer took them from the design or chose them too close to the product. Remove the file from `scenarios/`, and start a revision, with new guard values or the story in other words. Its output is copied in and checked again.
- **`scenario-in-base`:** as below.
- **Any other kind, or one of those three that points at an earlier milestone's file:** a hit on the work branch itself, whatever the new file holds. A false positive is the owner's entry, as above. A real hit goes to the owner: the work branch already holds the commit, and clearing it means rewriting that branch's history. Bring them the hit's kind and place, how it got there, and how it would be cleared, and wait for their answer before the milestone's first task.

## At a task's merge

Read each hit's kind and the place it names. Rebuilding the branch is step 7 of [milestones.md](milestones.md)'s "Each task".

- **`guard-value` or `scenario-id`:** a leak, not a wording problem. Those values are made up, and reach a worker's commits only through something it was given. Stop: find how it got there (the run's brief, its inputs, its `log.jsonl`), write a ruling on what you found and what changes, and tell the owner. Then rebuild the branch.
- **`scenario-text`:** a run of a story's words. When you judge it a coincidence, wording the product would have anyway, the scenario writer revises that story in other words. Copy the revised file to `scenarios/<m>.md` again, and take it through the scenario check and its gate again ([design-phase.md](design-phase.md), Scenarios). Once it passes both, run the guard again on the task's branch. Otherwise it is a leak, as above.
- **`scenario-in-base`,** at `scenarios/<m>.md <SC-id>`: the work branch, the range's base, already holds that scenario's id or one of its guard values. It isn't the task's doing, so the task's branch isn't rebuilt, but the hit blocks the merge. Deal with it as below, with `work/<slug>` as its `<base>`, and as for an earlier milestone's file, whichever milestone's file it names: every file is past its gate by now. Then run the guard again on the task's branch, with the same range, and merge on exit 0.
- **`report-text` or `role-text`:** ten words of a filed report, or of a role prompt (the plugin's or this workspace's). These are words not at the range's base, as far as the check reads it: almost always words the task's commits brought in, or, rarely, words in a file the check doesn't read (one holding a NUL, a blob over its size cap, or files past its cap on bytes read). A `report-text` hit can also mean the guard couldn't read the report's base: a report with no run record, or whose run's `base` git can't read, keeps every quote of that base as a hit, and the guard says nothing of it. The quote-or-leak test is for these cases. Find where the words come from: for `report-text`, the review under `reviews/` that holds the words at the place the hit names (`git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> show factory/<run-id>:<path>` shows that file); for `role-text`, the role file. Then check whether the product held those words earlier, before any worker could have seen them, in a file since changed or removed: for a review, at its run's `base` (`runs/<review-run-id>/run.json`, the review being filed as `<review-run-id>-<role>.md`); for a role prompt, at the work's first base.

  ```sh
  git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> show <base>:<path>
  ```

  - **The product's own words, already there** (a review quoted the product, or a role prompt happens to share its wording): a quote, not a leak, and it is never rebuilt away unless the owner asks. Bring the owner the hit's kind and place and where the product held the words: propose the entry and its ruling to the owner, and edit `factory.md` at their yes, with no run going, then run the guard again. Until their yes, the hit blocks the merge.
  - **Otherwise** it is a leak: rebuild the branch without it, and find how it got there, as for a `guard-value`. When there is no base to read (no run record, or a base git can't read), the test can't tell: bring the hit to the owner as it stands.
- **Any other hit:** rebuild the branch without it.

## A hit in the memory's notes, or in a steer

**A `brief-leak` whose hit is in the brief's memory section** (the notes `factory-memory brief` rendered at its end, [briefs.md](briefs.md)) is a note that holds hidden material. Preflight refuses it, and the run doesn't start. First find the note: the refusal names where.
- **A note this task can do without:** drop the note from the brief, never edit it (an edited note is `memory-edited`), and start the run again.
- **A note that is an open rewrite of hidden material:** retire it and tell the owner, since it can reach every later brief: `factory-memory retire <id> --why "<why>"`, then render the section again.
- **A retired hidden entry blocking an open text that is truly open:** the phrase goes in `guard.allow`, as an edit of `factory.md` the owner approves, with its `[base words]` ruling ([ledger.md](ledger.md)), as for an id below.

**A `steer-leak`:** `factory-run --steer` refused the message, since it holds hidden material ([supervision.md](supervision.md), Steering). Write it again without that material, from what you knew before the run; never reword it until it passes. When the run needs what the hidden text holds, it isn't a steer: stop the run, and continue it with a brief that passes.

## `scenario-in-base`

At `scenarios/<m>.md <SC-id>`: the repo already holds that scenario's id or one of its guard values at the range's base, so it protects nothing. The guard reports it on every run until it is dealt with. First find which. This lists the files that hold the id at `<base>`, the commit before `..` in the guard's range, and prints nothing when it is a guard value:

```sh
git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> grep -l -i -w -F -e '<SC-id>' <base>
```

- **The id.** New guard values can't clear it, and needn't: a scenario's guard values are what keep it hidden, and the guard and the runner already let through every id the base holds. Let this one through the same way, as an edit of `factory.md` the owner approves (`guard.allow` stays theirs to widen): propose to them the `guard.allow` entry and its `[base words]` ruling, which names the id ([ledger.md](ledger.md)), and wait for the owner's yes before the edit. Then, with no run going, add the id to `guard.allow` in `factory.md`, as a factory change with the owner as its approver ([learning.md](learning.md)), record the ruling, and run the guard again. While it waits, the hit blocks what the guard gates. The same hit again means a guard value is held too: go on as below. And a hit that new guard values didn't clear is the id, in a form the `grep` missed: propose it to the owner as here.
- **A guard value, at the new file** (at a scenario check): send it back as for `scenario-format`. Remove it from `scenarios/`, and start a revision whose brief asks for new guard values for the scenario the hit names. Its output is copied in and checked again.
- **A guard value, at an earlier milestone's file,** `<m>.md` or `<m>-existing.md`, and every file at a promotion or a task's merge: leave the file in place, and send that milestone's scenarios back to the writer.
  - **The brief** asks to "revise", and names that milestone's id and the scenario. It asks for new guard values for that scenario and no other change. It gives the current-system document's path when that milestone's own brief did.
  - **The inputs** are that milestone's files: `scenarios/<m>.md`, and `scenarios/<m>-existing.md` when there is one. `--milestone` is the milestone in progress, or at a promotion, when none is, the milestone the file names.
  - **Copy that revision run's output over the file the hit names, and only that file:** `runs/<run-id>/output/scenarios.md` over `scenarios/<m>.md`, or `runs/<run-id>/output/scenarios-existing.md` over `scenarios/<m>-existing.md`.
  - **Before you copy,** `diff` the two. When only that scenario's `Guard:` line changed, the file needs no gate again. Anything more goes through its gate again.
  - **Then run the guard again,** on the same range.
