# The ledger and the workspace's other records

Each format below is one you write. Dates are local, `YYYY-MM-DD`, with `HH:MM` where a time is shown. Records carry ids, codes, counts, shas and short summaries in your own words: never a secret, and never a report's or a scenario's text copied in. After writing any of them, commit the workspace.

## `ledger/progress.md`

One entry per step, newest last. The start-up hook reads it: the `## ` headings, and the last `- next:` line.

```text
## 2026-11-22 15:04 — M1 T3: builder done
- run: r0012 builder → factory/r0012 @ 1a2b3c4
- result: DONE, 14/14 tests
- next: task review of M1 T3 on factory/r0012
```

- **The heading:** `## <date> <time> — <where>: <what happened>`. `<where>` is the milestone and task (`M1 T3`), or the phase (`onboarding`, `intake`, `design`, `plan`, `final review`, `merge`). Small work's change note, task and suite run use the slug ([small-work.md](small-work.md)).
- **`- run:`** `<run-id> <role> → <branch> @ <sha7>`, or `none` for a step without a run.
- **`- result:`** the status and the numbers that matter: tests, findings by severity, the satisfaction score, or the merge's commit. It names the ids of the decisions the step made, as `2 fixes, 1 parked (D0012, D0013)`, which ties the entry to their lines in `ledger/rulings.md`.
- **`- next:`** the very next step, specific enough to resume from with no memory. Every entry has one, and it is always last.

A run that is started gets an entry too (`M1 T3: builder started`, with its run id). The entry that starts a task's line (its first build, a fresh build, or a rebuild) adds `line base <sha>` to its result: the task base, in full.

**A wave** has two entries of its own, with context the milestone alone: one when it starts, giving its base, its tasks and the caps, and one when it closes, giving each task's merge and suite run and the work branch's head:

```text
## 2026-12-02 10:05 — M2: wave 1 started
- run: none
- result: base 9f8e7d6c5b4a39281706f5e4d3c2b1a098765432 on work/unitconv; tasks 5, 6, 8 (graph --work, merged 1-4); parallel.builders 2 (profile), parallel.checks 3 (defaults)
- next: builders of T5 and T6; T8 when a slot frees

## 2026-12-02 12:40 — M2: wave 1 closed
- run: none
- result: merged T5 (3a4b5c6; suite r0062 passed), T6 (1a2b3c4; suite r0063 passed), T8 (r0064 @ 8e9f0a1; suite r0067 passed, quiet); head 6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a
- next: wave 2: task 7
```

Some entries hold more, before `- next:`:
- **`- deferred minor:`** `<file:line> <what, in one line of your words>`, one per Minor finding of a task review, which never enters the fix loop. The final review gets them ([final-and-merge.md](final-and-merge.md)).
- **In an intake's first entry,** the result line gives how many lines `ledger/rulings.md` has then, as `rulings.md has 41 lines`: the work's decisions are the lines after it.
- **In the intake's entry that settles the size,** the result line holds `size: <size>`, the size the owner confirmed, with its reason ([design-phase.md](design-phase.md)):

  ```text
  ## 2026-12-02 10:15 — intake: notesexport sized
  - run: none
  - result: size: small, confirmed by the owner (one command and its tests)
  - next: the change note: an architect run with briefs/notesexport-change.md
  ```

- **In onboarding's first entry,** the result line gives the onboarding base in full, and the same count ([onboarding.md](onboarding.md)):

  ```text
  ## 2026-11-25 09:10 — onboarding: started
  - run: none
  - result: onboarding base 3f9c2a7d5e1b8c4f6a0d2e9b7c5a3f1e8d6b4c2a on work/onboarding; rulings.md has 12 lines
  - next: the survey: an architect run with briefs/onboarding-survey.md
  ```

**A run that didn't end `done`** stays listed by the briefing until it is closed. Once you have dealt with it, its entry's heading says so, in one of two fixed forms, and then you close it ([runs.md](runs.md)):

```text
## 2026-11-22 16:20 — M1 T3: r0012 replaced by r0013
- run: r0013 builder → factory/r0013, from factory/r0012
- result: r0012 stopped on a usage limit; r0013 continues it
- next: wait for r0013

## 2026-11-22 16:25 — M1 T3: r0012 abandoned
- run: none
- result: refused before start, brief-leak; the brief is rephrased
- next: start the builder of M1 T3 again
```

- `<run-id> replaced by <run-id>`: a new run takes over its work.
- `<run-id> abandoned`: nothing does.

A live run you stop with `factory-run --stop` gets an entry `<run-id> stopped: <why>` when you send the stop, before one of the two above ([runs.md](runs.md)):

```text
## 2026-11-24 11:02 — M3 T2: r0031 stopped: the owner dropped M3
- run: none
- result: stop sent; r0031 builder was 40 of 120 min in
- next: wait for r0031 to end, then ledger it abandoned and close it
```

```sh
factory-run --close <run-id> --replaced-by <new-run-id>
factory-run --close <run-id> --abandoned
```

**A live run you watch** gets an entry of its own for what you did while it ran ([supervision.md](supervision.md)):
- **`<run-id> stalled: <what>`:** the briefing flagged it silent, and you peeked at it; the result line says what you found and whether you stopped it.
- **`<run-id> steered: <why>`:** you sent it a steer, by `factory-run --steer`; the result line gives the steer's file and its mark (`sent`, `late` or refused). The steer's own words are in `runs/<id>/steer/`, written by `factory-run --steer` and committed with the run, as a brief is; never copy them into the ledger.

```text
## 2026-12-03 14:10 — M2 T3: r0219 steered: M2-T1 renamed the function its brief names
- run: r0219 builder
- result: steer 1 sent, briefs/M2-T3-builder-2-steer1.md
- next: wait for r0219
```

Before acting on a run the briefing lists, look it up: a `replaced by` or `abandoned` match was dealt with, and only needs its close; a `stopped:` match alone is a stop you sent, still waiting for one of the two.

```sh
grep -nE '<run-id> (replaced by|abandoned|stopped:)' ledger/progress.md
```

**A question to the owner** is an entry of its own, so that a compaction or a break loses nothing. Its heading is `<where>: question to the owner`, its result line is the question, in one line of your words, and its `next:` line starts `owner:` and says what waits on the answer. The answer is an entry `<where>: the owner answered`, whose result line gives their decision or their preference:

```text
## 2026-12-02 10:05 — intake: question to the owner
- run: none
- result: should the export keep each note's own timestamps, or stamp the export time?
- next: owner: the change note's brief waits on the answer

## 2026-12-02 10:12 — intake: the owner answered
- run: none
- result: keep each note's own timestamps
- next: the size of notesexport
```

**A waiver** is the owner's, made by `factory-bar waive`, which they run at their prompt ([quality-bar.md](quality-bar.md), Waivers). The tool writes its ledger entry itself, under the waivers' lock, once the waiver is written; never write it yourself, and never one for a waiver the owner didn't give:

```text
## 2026-12-03 09:40 — waiver: notesexport security-review "it's a doc fix, skip it"
```

Its heading is `waiver: <slug> <items> "<words>"`, the owner's words as they said them. The waiver itself is outside the workspace, in `~/.config/software-factory/waivers/<project>/<slug>.md`, where no worker and no write of yours reaches it; `factory-bar show --work <slug>` prints it.

## `ledger/rulings.md`

One line per decision, yours, the owner's or the decision board's ([decisions.md](decisions.md)):

```text
- <date> [<context>] D<NNNN> <class> <who>: <what> — <why> — <cost if wrong>
```

- **`<context>`** is where it was made, as `M1 T3`, `design`, or `triage M2`.
- **`D<NNNN>`** is the decision's id, `D` and four digits, one more than the highest yet ([decisions.md](decisions.md) says how to find it).
- **`<class>`** is `minor`, `major` or `floor`, and **`<who>`** is `owner`, `coordinator` or `board`.
- The three parts after the colon are separated by ` — ` (an em dash with a space on each side). A minor decision's why names the main option not taken.
- **A board's line** ends with its tally, as `factory-tally` printed it: the votes, most first, and the seats that voted otherwise, or `none`:

  ```text
  - 2026-12-04 [triage M2] D0007 major board: the import keeps its own retry queue — two seats weigh the lost-write case above the extra code — one task to fold it into the shared queue — votes 2–1, dissent: board-risk
  ```

- **A board that took several findings** has one line per finding, each with the decision's id, then the finding's id, then that finding's tally:

  ```text
  - 2026-12-04 [triage M2] D0007 ARCH-M2-3 major board: <what> — <why> — <cost if wrong> — votes 3, dissent: none
  ```

- **A reopened decision** is a new line, with its own id, whose what says `replaces D<NNNN>`, or `replaces D<NNNN> <finding id>` for one finding of a board that took several. The old line stays.
- **Older `Ruling:` lines,** from before decisions had ids, stay as they are, as history, read as unclassified.

**The hidden words the repo already holds** are one minor coordinator decision whose context is `[base words]`, made at onboarding, or at the first design when there was no onboarding, from what `factory-guard --base-words` printed ([onboarding.md](onboarding.md), [design-phase.md](design-phase.md)). Each `base-word` phrase is listed, separated by `;`, then the `base-ids` count. The later run, after each fast-forward of a piece of work onto the main branch ([final-and-merge.md](final-and-merge.md)), records the words that this decision, or a later one, doesn't list as one `[base words]` decision of its own, with only the new words:

```text
- <date> [base words] D<NNNN> minor coordinator: <commit> holds <phrase>; <phrase>; base-ids <n> — <why> — <cost if wrong>
- 2026-11-25 [base words] D0003 minor coordinator: 3f9c2a7 holds triage; verifier; base-ids 2 — the repo's own code and changelog use them, so the guard and the runner let them through — a slip of mine with these words isn't caught
```

A scenario's id that the base holds, let through with `guard.allow` at a `scenario-in-base` hit ([guard-hits.md](guard-hits.md)), gets a `[base words]` decision of its own that names the id in place of the phrases, with no `base-ids` count: `<commit> holds <SC-id>`. It is proposed with the `guard.allow` entry, and both wait for the owner's yes before the edit of `factory.md`.

## `reviews/`

**File each hidden role's report as soon as its run ends,** before you draft any brief that follows from it:
- the design reviewer's, the architecture and security reviewers', the verifier's, the final reviewer's, and each decision board seat's
- copied from `runs/<id>/report.md` to `reviews/<folder>/<run-id>-<role>.md`

The runner's check of an open role's brief takes finding ids and wording only from `reviews/**/*.md`. A report still only in `runs/` is unknown to it, so a brief could leak it unchecked.

The folders:
- **`reviews/<m>/`:** a milestone's reports, and its `triage.md`
- **`reviews/design/`:** design and plan reviews, which have no milestone
- **`reviews/final/`:** the final review, its triage, and `deferred.md`, the deferred findings gathered for it ([final-and-merge.md](final-and-merge.md))
- **`reviews/decisions/<decision-id>/`:** one decision board's folder: each seat's report, of each round, and `tally.md` ([decisions.md](decisions.md))

### `reviews/<m>/`

- **What goes there:** the milestone's review reports and the verifier's results, filed as above, and `triage.md`.
- **`triage.md`:** one row per finding:

  ```text
  | id | severity | decision: fix now / deferred (where the design defers it) / won't fix (reason) / ask the owner | task |
  |---|---|---|---|
  | ARCH-M2-3 | Major | fix now | M2 F1 |
  | SEC-M2-1 | Low | deferred (design §9, "export hardening comes later") | |
  | VER-M2-2 | Major | won't fix (the scenario asks for what the design leaves out; ruling of 2026-11-23) | |
  ```

  - **`decision`** is one of the four, with its reason in brackets: where the design defers it, or why it won't be fixed. A Minor finding the design doesn't defer waits for the final review: `deferred (Minor, for the final review)`.
  - **`task`** is the fix task's id. Fill it in when the task is made.
  - An `ask the owner` row stays open until the owner answers. Then change the decision, and log their answer as a decision of theirs.
- **`earlier-ARCH.md` and `earlier-SEC.md`:** the rows of earlier milestones' triage of that kind, each with a one-line summary of the finding in your own words, gathered for the next check when there are any ([briefs.md](briefs.md)). Being under `reviews/`, their summaries count as report wording for the guard: never reuse them in a brief, where the guard would refuse them in an open role's (`brief-leak`), and they would carry a hidden report to anyone else.

### `reviews/decisions/<decision-id>/`

- **What goes there:** each seat's report, filed as `<run-id>-<role>.md` as soon as its run ends, round 2's as well as round 1's, and `tally.md`.
- **`tally.md`:** labels and votes only, never prose, since the guard reads everything under `reviews/` as hidden text. The options' text is in the board's brief, in `briefs/`, and the decision is in your words in its line in `ledger/rulings.md`. A `# D<NNNN> tally` title, an `options:` line, and a table with one row per seat, named by its round-1 run; a board that took several findings has one table per finding, under its `## <finding id>` heading:

  ```text
  # D0007 tally

  options: A, B, C

  | seat | round 1 | round 2 | undo ranks |
  |---|---|---|---|
  | r0041 board-product | A | A | A2 B1 C3 |
  | r0042 board-architecture | B | A | A1 B2 C3 |
  | r0043 board-risk | B | B | A2 B1 C3 |

  result: A — votes 2–1, dissent: board-risk
  ```

  - The votes are the options' labels, added options relabelled first; round 2 is `—` when there was none. The undo ranks are round 2's whenever there was a round 2, and round 1's otherwise ([decisions.md](decisions.md)).
  - The `result:` lines are `factory-tally`'s, which it writes at the file's end in place of an earlier count's. Never write them yourself.

## `scenarios/`

`scenarios/<m>.md` holds the milestone's scenarios: a `#` title and `## SC-…` sections, in the scenario format. Nothing else goes in that folder: no README, notes or results. The guard refuses anything else, and so does every open role's run. Results go under `reviews/<m>/`.

## `metrics.md`

One row per milestone, and one per piece of work of the light lane, with this header:

```text
| milestone or work | satisfaction | findings by reviewer and severity | fix rounds per task (avg/max) | parked at cap | escaped bugs | runs by role | limit stops | worker time | lessons applied | stalled / budget / steered / continued | date |
|---|---|---|---|---|---|---|---|---|---|---|---|
| M1 | 7/8 (88%) | ARCH 0B 1M 3m; SEC 0H 2L; VER 1 | 1.4/3 | 0 | 0 | builder 9, task-reviewer 12, architecture-reviewer 1, security-reviewer 1, verifier 2 | 1 | 6h40m | architect mem-7; builder mem-4 | 1 / 0 / 1 / 2 | 2026-11-24 |
| notesexport | — | task review 0C 1I 2m; SEC 0H 1L | 1/1 | 0 | 0 | architect 1, builder 3, task-reviewer 2, security-reviewer 1 | 0 | 1h05m | — | 0 / 0 / 0 / 0 | 2026-12-02 |
```

- `factory-metrics --milestone <milestone>` counts a milestone's runs, by role and state, and their worker time, from the run records; `factory-metrics --work <slug>` counts a piece of work's ([small-work.md](small-work.md)). The rest comes from the ledger and the triage.
- A light-lane row puts its slug in the first column, where a milestone's id goes, and `—` for its satisfaction: it has no scenarios.
- `worker time` is the `worker time:` line of `factory-metrics`, the sum of the runs' durations.
- `lessons applied` is the `lessons applied:` line of `factory-metrics --work <slug>`: each memory id its runs' briefs held, by role, or `—`. It counts what the briefs carried, not what it changed ([learning.md](learning.md)).
- `stalled / budget / steered / continued` is its `supervision:` line: the runs that went silent, that stopped at their budget, that were steered, and that a later run continued ([supervision.md](supervision.md)).
- Rows from before 0.5.0 hold `—` in the two columns the upgrade added.
- An escaped bug, a problem found after the merge, is added to the row of the milestone that shipped it.

## `proposals/<slug>/STATUS.md`

One line per version of the proposal, kept as history. For a piece of work from an intake, the first line is its size, as the owner confirmed it there ([design-phase.md](design-phase.md)). At a project's first piece of work, a toolchain probe's line, `toolchain: <run-id>`, may come before it, since the factory's design sets the size after the probe:

```text
size: medium
design-v1: superseded by v2
design-v2: promoted 1a2b3c4
plan-v1: under review
```

Small work's change note has lines of its own. It is approved, never promoted ([small-work.md](small-work.md)). A note that says the change isn't small, once the owner picks a larger size, adds a second `size:` line after the note's: the last `size:` line is the size in force.

```text
size: small
change-v1: under review
```

Onboarding's drafts are two, each with its own lines: while the survey is reviewed,

```text
current-system-v1: under review
conventions-v1: under review
```

and once it is promoted, each promoted version names its own commit:

```text
current-system-v1: superseded by v2
conventions-v1: superseded by v2
current-system-v2: promoted 9e8d7c6
conventions-v2: promoted 1a2b3c4
```

- A promoted version names the repo commit that holds its copy. An approved change note says `approved`, as `change-v2: approved`.
- A design or plan amended mid-build is a new version, promoted with its own commit, as `design-v3: promoted 5d6e7f8` after `design-v2: promoted 1a2b3c4`: the last promoted line is the text in force. A piece of work the owner stops ends with a `stopped` line, as `stopped: by the owner, 2026-12-04`, and each version still under review gets one too, as `plan-v2: stopped` ([changing-course.md](changing-course.md)).
- A superseded or rejected version stays in the folder, and is never given to a worker. The one exception is the design reviewer's re-review, which compares the version it reviewed with the revision ([design-phase.md](design-phase.md)).

## `memory/memory.md`

The factory's memory: what it learned and what the owner wants, in entries written only by `factory-memory`, append-only ([memory.md](memory.md)). Never edit it by hand: its folder is denied to every write but the tool's. Commit it with the ledger, as you commit the workspace after any record.

- **The owner's entries** are theirs: a confirmed one only by `factory-memory owner add`, at their prompt, with their words in `said`. An inference of yours is `tentative`, and is never rendered into a brief until they confirm it in their words.
- **Lessons, what works, and facts** are yours, in your own words, each with its source; `factory-memory list` and `factory-memory show <id>` read them.
- **Before 0.5.0** the owner's wishes were kept in a file of their own: migration 0003 imported the old `preferences.md` into `memory/memory.md`: each `said:` entry as an imported preference, not confirmed until the owner confirms it; each `inferred from:` entry as `tentative`, never rendered; an entry that didn't parse, or was over 600 bytes, wasn't imported. The old file is kept as `memory/imported-preferences.md`, and nothing reads or writes it now.

## `factory-changes.md`

One entry per change to the factory (`factory.md`, `roles/`, a gate, a stage):

```text
## 2026-11-24 — builder effort raised to xhigh
- what: roles.builder.effort: high → xhigh in factory.md
- why: fix rounds kept going past the third in M1
- evidence: metrics M1, fix rounds 1.4/3, two tasks at round 4
- approved by: coordinator, D0009
```

- **`approved by:`** `the owner`, with the date, or `coordinator` with its decision's id.
- A bigger change always says `the owner`: removing a check, adding a role, less owner involvement, or a new stage.
