# Decisions

Every decision made for the project is one line in `ledger/rulings.md`, with an id, a class and who decided: yours, the owner's, and the decision board's ([the coordinator skill](../SKILL.md), Decisions; the line form is in [ledger.md](ledger.md)). This reference says how a decision is classed, who makes it at each level, how a window moves the level for a while, how the board decides at `autonomous`, and how the log is read back. The floor stays the owner's at every level.

## The three levels

`autonomy` names the level, by the decisions that wait for the owner. Its preset fills the gates no line sets ([learning.md](learning.md)): the gates are the lifecycle's fixed checkpoints, and each gate's value says who decides there. Everything else you decide, as settling a finding, a decision at a cap, an answer to a builder's question or an ambiguity resolved, goes by its class:

| Level | Was | A minor decision | A major decision | The floor |
|---|---|---|---|---|
| `all-decisions` | `guided` | made, and shown to the owner at once, with what was chosen and over what; they can reverse it | waits for the owner | the owner's |
| `major-decisions` | `balanced` | made, recorded, and listed in the summaries | waits for the owner | the owner's |
| `autonomous` | `autonomous` | made and recorded | the decision board (below) | the owner's; a change of direction pauses (below) |

- **Read the level before every decision and every gate,** since a window can change it mid-work (below):

  ```sh
  factory-config get autonomy
  ```

- **Shown at once,** at `all-decisions`: as you make a minor decision, tell the owner in one line its id, what you chose and the main option you didn't, as "D0014: the export keeps each note's own timestamps, over stamping the export time; say if you'd rather the other." The work goes on.
- **A reversed decision** is a new decision of the owner's, whose line says `replaces D<NNNN>` (Reopening, below). When work already builds on the old one, the reversal is a change of course ([changing-course.md](changing-course.md)).
- **Waits for the owner:** ask it as a question to the owner, in the ledger's form ([ledger.md](ledger.md)), with the options and each one's cost if wrong. The work that doesn't depend on it goes on.
- **`gates.intent: decide`** at `autonomous`: answer what the design, the intake and the memory answer. The rest go by their class: a minor one is yours, as a decision; a major one goes to the board; a question about direction waits for the owner.
- The old names `guided` and `balanced` still work until 1.0, with the same meaning.

## What makes a decision major

Write the cost if wrong first, then class the decision. It is **major** when it:

- is hard to undo
- changes the approved design, the scope, an interface or a data format
- trades off security or privacy
- adds a dependency or an outside service
- drops a requirement or a scenario
- overrides a reviewer, a Major left open at the last round included

A cost if wrong beyond redoing about one task, or one you can't bound, makes it major too. Everything else is **minor**. When unsure, it is major. A decision on a floor item is of the class **floor**, and is always the owner's.

**Overriding a reviewer** is turning down or parking a Blocker or Major finding, or what a role's own scale puts above Minor, from any reviewer role, the task reviewer and the design checker included. Parking one at a cap or at the final review is an override too. Turning down or parking a Minor, and settling a "Declined to Judge" line, are minor, as triage always was.

**At the gates.** An `owner` gate waits for the owner at every level. A gate's approval of a document that passed its own reviews with no open Blocker or Major is minor. So are `gates.scenarios` and `gates.merge` at `autonomous`: they stay yours, as the gate says, and go to no board. An override inside a gate's step, as a scenario file accepted despite an open Blocker or Major, or a merge with a parked Major, is a decision of its own, classed on its own.

## Windows

The owner may set a level for one scope or until one time, in their own words: "autonomous for M3", "for this piece of work", "for the next 4 hours", or the other way, "ask me everything for this design". One window is in force at a time: a new one replaces it.

- **Opening one toward less involvement is the owner's alone** ([learning.md](learning.md), "Always the owner"): never open one yourself. A window toward more involvement follows the level, as a gate moved toward the owner does.
- **Record it** in `autonomy-window`, at the workspace's top folder, with your edit tool, in four lines:

  ```text
  level: autonomous
  scope: milestone M3
  started: 2026-12-03 14:00
  decision: D0021
  ```

  The second line is `scope: milestone <m>`, `scope: work <slug>`, or `until: <YYYY-MM-DD HH:MM>`, and the times are local. `decision:` is the id of the owner's decision that opened it, logged like any of theirs. No run reads the window. Then run `factory-config check`: a malformed window is ignored, so the factory stays at its own level, and the check reports it as `bad-window: autonomy-window:<line>`. Fix that line.
- **Name the gates that still hold.** While the window is in force, `factory-config show` gives `autonomy`, and the gates its preset fills, the layer `window`. A gate line the project sets itself still wins: name each such gate to the owner in one line, as "`gates.design` stays `owner`, as you set it", so they can say otherwise.
- **The end.** A time window ends at its time, which you see at your next step, since you read the level before every decision and every gate; the briefing shows one that ended while no session was open as `Autonomy window ended at 18:00: digest due`. A scope window ends at its scope's last step: the milestone's summary, or the work's end-of-work message. Read the file's `decision:` line for the digest, then remove it, a time window's file too once its time has passed:

  ```sh
  rm <workspace>/autonomy-window
  ```

  At the end: a ledger entry, the factory back at its own level, and the digest (below).
- **A decision in progress at the end.** A board already started finishes, and its result stands: the digest lists it first, as decided as the window closed. A decision not yet put to the board follows the new level. A question already with the owner stays theirs. Runs aren't decisions, and go on.

## Direction and the floor

At every level, `autonomous` and any window included, a change of the platform, the main technology or the scope, or overriding a design decision the owner made, is the owner's. So is the rest of the floor ([the coordinator skill](../SKILL.md)), and so are the "Always the owner" changes to the factory ([learning.md](learning.md)), every `guard.allow` entry among them.

At `autonomous`, such an item pauses: ask it as a question to the owner, go on with the work that doesn't depend on it, and leave the rest waiting until they answer. What depends on it is your judgment, recorded as a decision; when unsure, the work waits. The board never takes a floor item.

**The bar too.** The board may rule whether a finding is real; it never accepts a real one, and never rules on a waiver, which is the owner's alone ([quality-bar.md](quality-bar.md)). A real finding at an owner's severity is fixed, or goes to the owner.

## The decision board

**When.** At `autonomous`, whether it is the factory's level or a window's, each major decision you would otherwise make alone goes to the board. It never takes a floor item, a minor decision, or a step that already passed its own review: a design that passed its design review, a plan that passed its plan review, a task that passed its task review.

**Isolation.** The seats are hidden roles, so they may be given what the decision needs, hidden reports included. Open roles never learn of the board: its outcome reaches a builder only as a decision in your own words, like any other ([briefs.md](briefs.md)), never in an option's words from a seat's report.

**One board per review.** The contested Blocker and Major findings of one review may go to one board as one decision, with one id. The seats vote on each finding, and the tally has a table for each.

**The seats.** `board-product` weighs what the owner wants for the product (the intake, the design, and the owner's entries in its notes), `board-architecture` the architecture and how easy each option is to undo, and `board-risk` security, data and cost. They judge and never implement. How many sit:

```sh
factory-config get board.size
```

At `3`, one run of each role. At `5`, a second `board-risk` run and a second `board-architecture` run join them, each with `--model opus --effort xhigh`, so each of those angles hears both models ([runs.md](runs.md)). A change of `board.size` is the owner's ([learning.md](learning.md)). The board never decides with fewer seats than its size.

### 1. The framing

Take the decision's id (The decision log, below), and make its folder at once, so the next decision's id is read past it, even before any seat's report is filed:

```sh
mkdir -p reviews/decisions/<decision-id>
```

Ledger the board's start with the id, and write the brief, one copy per seat's role, `briefs/decision-<decision-id>-<seat>.md`, as `briefs/decision-D0007-product.md` ([briefs.md](briefs.md)): the id, the question, two to four options labelled `A`, `B`, `C`, `D`, each with its cost if wrong, the major criteria it meets, the context as paths in the repo, and your leaning with its reason. The inputs are what the decision is about: the one current proposal file concerned, the filed reports concerned; the memory section comes in the brief, rendered into each copy with `factory-memory brief --role board-<seat>` before any seat starts, so each seat's brief ends with its own notes. Every seat gets the same brief body and the same inputs; the copies differ only in their notes. Seats 4 and 5 of a five-seat board take their role's copy.

### 2. Round 1

Start every seat at once, within `parallel.checks`, at the work branch's head, each with `--work <slug>`, and `--milestone <milestone>` within a milestone ([runs.md](runs.md)). File each report as soon as its run ends, before anything follows from it, so the guard reads its wording as report text:

```sh
cp runs/<run-id>/report.md reviews/decisions/<decision-id>/<run-id>-<role>.md
```

Each report gives any option the seat added, its position from its angle, its vote, every option ranked by how easy it is to undo, and what would change its mind.

### 3. Round 2

A unanimous round 1 that added no option decides: go to the tally. Otherwise there is a round 2. An option added in round 1 forces round 2, even after a unanimous round 1, so every seat sees the new option, votes among all of them, and ranks them all.

- **Relabel first.** A seat labels an option it adds with the next free letter, so two seats can add different options under the same letter. Give every added option a label of its own, in letters after the brief's last option, in order of the round-1 run id of the seat that added it, and note which seat's letter became which label. Never count the votes for two added options as one: from round 1's votes on, a vote for an added option counts under its own new label.
- **The round-2 brief,** `briefs/decision-<decision-id>-<seat>-r2.md`, one copy per seat's role as in round 1, each with its seat's notes, repeats round 1's question and options word for word, so that the guard drops a round-2 report's restatement of them, as it drops round 1's. Then it gives each added option under its new label, in your own words, never copied from the report that added it, with its cost if wrong; says which seat's letter became which label; and says that this is round 2: a final vote among all the options, and all of them ranked again by how easy each is to undo.
- **The inputs** are round 1's, and every round-1 report as filed, each seat's own included. Start every seat again, at once, at round 1's base, and file each report as in round 1.
- **Pair each round-2 run with its seat.** At five seats, two seats of one role differ only by their model. Ledger each round-2 run with the round-1 run it continues, as `r0047 board-risk continues r0043`, and start it with that seat's model and effort; its votes and ranks go in the row named by that round-1 run.

### 4. The tally

Write `reviews/decisions/<decision-id>/tally.md`, labels and votes only, never prose ([ledger.md](ledger.md)):

```text
# D0007 tally

options: A, B, C

| seat | round 1 | round 2 | undo ranks |
|---|---|---|---|
| r0041 board-product | A | A | A2 B1 C3 |
| r0042 board-architecture | B | A | A1 B2 C3 |
| r0043 board-risk | B | B | A2 B1 C3 |
```

- **One row per seat,** named by its round-1 run, as `<run-id> <role>`. A board that took several findings has one table per finding, each under its `## <finding id>` heading; a single question has one table, under no heading.
- **The votes** are labels, after the relabelling. The round 2 column is `—` when there was no round 2.
- **The undo ranks:** write round 2's undo ranks whenever there was a round 2, the one an added option forced included, since only then has every seat ranked every option, which `factory-tally` requires; round 1's only when round 1 was unanimous and added no option.

Then count it:

```sh
factory-tally reviews/decisions/<decision-id>/tally.md
```

It prints one result line per question, as `result: A — votes 2–1, dissent: board-risk`, or `result: paused (tie)`, and writes the same lines at the file's end, in place of an earlier count's. A majority of the final votes wins. With none, only the options tied for the most final votes are candidates, and the one with the lowest sum of the architecture seats' undo ranks wins; if they still tie, the decision pauses. A file not in the board's form is refused (`tally-format`): fix the file, and count it again.

### 5. Filing the decision

Write the decision's line in `ledger/rulings.md`, with `board` as who, the winning option in your own words, and the tally's ending, as `- 2026-12-04 [triage M2] D0007 major board: <what> — <why> — <cost if wrong> — votes 2–1, dissent: board-risk`. A board that took several findings gets one line per finding, each with the decision's id, then that finding's id, and that finding's tally, as `- 2026-12-04 [triage M2] D0007 ARCH-M2-3 major board: <what> — <why> — <cost if wrong> — votes 3, dissent: none`. Ledger the board's end with the id, commit the workspace, and act on the decision as on one of your own: a fix is an ordinary task, in your words.

**A board that can't decide goes to the owner:** a paused tie, or a seat that failed or was stopped and still can't finish once it is started again as [runs.md](runs.md) says. Ask it as a question to the owner, with the options and the seats' votes. The decision keeps its id, and the owner's answer is its line, with `owner` as who. The work that doesn't depend on it goes on.

**The cost.** Three runs when round 1 decides, six when there is a round 2; five and ten at five seats. Each seat's run carries `--work`, so `factory-metrics` counts it by role.

## The decision log

`ledger/rulings.md` holds one line per decision, in the form [ledger.md](ledger.md) gives.

- **The id** is `D` and four digits, one more than the highest yet. A board's id is taken when its brief is written, and its line written when it ends, after the lines of the decisions made meanwhile, so the highest id isn't always on the last line. Read every id, and the boards' folders, which each board makes at its framing, so one still open is counted before any seat has reported, and the boards' briefs, which git keeps while a board's folder is still empty:

  ```sh
  grep -oE '\] D[0-9]{4} ' ledger/rulings.md
  ls reviews/decisions/
  ls briefs/ | grep -oE 'decision-D[0-9]{4}'
  ```

- **The class** is `minor`, `major` or `floor`, and **who** is `owner`, `coordinator` or `board`.
- **The options and reasons:** a minor decision's why names the main option not taken. An owner's decision points to its question's ledger entry, which holds the options. A board's decision has its briefs in `briefs/`, with the options' text, and its folder, `reviews/decisions/<decision-id>/`, with each seat's reports and `tally.md`.
- **The step's ledger entry** names its decisions' ids in its result line, which ties the two records together.
- **The owner's own decisions are logged too:** their answers to questions, the windows they open, and their yes on a floor item. Each gets an id and a line with `owner` as who, classed as any other, and a yes on a floor item as `floor`.
- **Older `Ruling:` lines** stay as they are, as history, read as unclassified.

**Reading it back** needs no command: the lines are made for `grep`. The major decisions, and the board's, a finding's id after the decision's included:

```sh
grep -E ' D[0-9]{4} ([A-Z]+-[^ ]+ )?major ' ledger/rulings.md
grep -E ' D[0-9]{4} ([A-Z]+-[^ ]+ )?[a-z]+ board: ' ledger/rulings.md
```

"Show me M2's decisions" is the same, with the lines whose context names M2.

## Reopening

The owner reopens any decision by its id, a board's included. A board that took several findings has one line per finding under one id: reopening one finding names the id and that finding's id, as `D0007 ARCH-M2-3`, and its new line says `replaces D0007 ARCH-M2-3`; the board's other findings stand. When nothing builds on it yet, their new decision replaces it: a new line, with its own id, that says `replaces D<NNNN>`, and the old line stays. When work already builds on it, it is a change of course ([changing-course.md](changing-course.md)).

## The digest

At a window's end, and in the end-of-work message ([final-and-merge.md](final-and-merge.md)): the decisions of that window, from the one that opened it on, or of that piece of work, those after the count its intake recorded.

```text
D<NNNN> major <who>: <what>[ — votes …, dissent: …]
minor: <n> by the coordinator, <m> by the owner
board: <r> runs, <h>h<mm>m worker time
The rest: grep -E ' D[0-9]{4} ' ledger/rulings.md
```

- **Each major decision** in one line, a board's with its tally and dissent; a board that took several findings has one line per finding, each with its finding's id and tally, as `D0007 ARCH-M2-3 major board: <what> — votes 3, dissent: none`. A board that finished as its window closed comes first.
- **The minor decisions** as a count, by who made them.
- **The board's runs** are its seats' runs, and their worker time the sum of their `durationMs` in `runs/<run-id>/run.json`.
- **It ends with how to see the rest:** the `grep` line, which lists every decision with an id.
