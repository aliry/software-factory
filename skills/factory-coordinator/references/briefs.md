# Briefs: what each worker is told

A worker knows only its role prompt, its brief and its inputs. The brief is the one place you choose what it learns, so write it as a recipe: the parts below, in order, and nothing else, then the memory's notes at its end ("The memory's notes", below).

## Where briefs live

- Draft each brief in `briefs/`, named for its step, for example `briefs/M1-T3-builder.md`. Pass it with `--brief` ([runs.md](runs.md)). The runner copies it into `runs/<id>/brief.md`, and the worker reads it as `.factory-input/brief.md`.
- `briefs/` is never an input. A worker gets the brief's text through `--brief`, and nothing else from that folder.
- **An open role's inputs** (architect, design-checker, builder, task-reviewer, stand-in-builder) come only from:
  - the product repo
  - the workspace's `proposals/`: the one current draft file, never the folder, which holds rejected and superseded versions
  - the folders of open roles' runs, such as `runs/<id>/report.md` of a builder
- A task's run takes as `--input` only its own task's runs' reports (a fix task: its suite run's).
- Anything else an open role needs is promoted to the repo first, or said in the brief in your own words.
- A hidden role gets, as inputs, the workspace material its own job needs: its own kind's earlier findings, or the scenarios.

## What a brief never holds

For every role:
- **hidden names:** the hidden roles, the milestone reviewers, the verifier, the scenarios, scenario ids, finding ids
- **scenario text**
- **report text** of a hidden role's run
- **rejected or superseded proposals**
- **the workspace's path**, or any mention of the workspace
- **this skill's words**
- **an owner's waiver's words**, which are the owner's, never a worker's

Some of this is for open roles only: a hidden reviewer's own re-review brief carries its own findings, with their ids.

For an open role, the runner refuses a brief (`brief-leak`) that holds what the guard knows: the workspace's path, the hidden phrases and the hidden checks' plainer names (the verifier, a security, architecture, milestone, final or design review), what is in `scenarios/`, and the finding ids and wording of the reports filed under `reviews/`. So a hidden role's report is filed under `reviews/` before you draft any brief that follows from it ([ledger.md](ledger.md)). A paraphrase still gets through: the check is a net, and the brief's content stays your job. On a refusal, rephrase; never route around the check.

**Fix tasks** state, in your own words:
- what's wrong
- where (file and line)
- the expected behaviour
- the design section it follows from

They never say where the finding came from: not its id, its reviewer, or its report's words.

**A failed scenario** becomes the behaviour the user expects, in your own words: who does what, and what they should see. Never the scenario's text, its id or its guard values.

## The modes, and their exact wording

The role prompts switch mode on these words. Use them as written:

| Mode | Role | The brief says | Inputs |
|---|---|---|---|
| Fix round | builder, stand-in builder | it "lists findings from a review of your earlier work", then the findings | the earlier report, `runs/<id>/report.md`; `--base factory/<id>` |
| Continue | builder, stand-in builder | "continue from your branch `factory/<id>`; read the previous report", in those words | the previous report, if there is one; `--base factory/<id>` |
| Scoped re-review | task reviewer, architecture, security, design and final reviewers | "this is a re-review", the findings under verification (copied from that reviewer's own report), FIX_BASE and HEAD; the task reviewer's also the task and the plan file's path, as its first brief gave them | the task reviewer's: the builder's latest report, with its fix reports at the end. The design reviewer's: both versions of the document |
| Re-run | verifier | "this is a re-run", and the scenario ids to run again | the scenarios, and every earlier verifier report of the milestone |
| Revision | architect, scenario writer | asks them to "revise", the decisions to fold in (never review text), and the draft's file name. The architect's cut, of a design or a plan over its budget, gives the budget and says "keep every decision, drop the rest" | the current draft |
| Survey | architect | asks it to "survey the code as it is", then what [Onboarding](#onboarding) lists | none: the code at the onboarding base |
| Survey review | design reviewer | "this is a survey review", and `<doc>` `survey1` | both survey drafts |
| Change note | architect | asks it to "write a change note", then what [The other roles](#the-other-roles) lists | none: the code at the main branch |
| Toolchain check | builder | asks it to "check the toolchain", then what [The toolchain check](#the-toolchain-check) lists | none: `--base <main-branch>`, and it commits nothing |

Milestone fix tasks are not scoped re-reviews. Each is an ordinary task, with a builder run and a full task review.

## The builder

In this order:

1. **One line of context:** where this task fits in the project.
2. **The task's full text,** from the approved plan, `proposals/<slug>/plan-v<n>.md` in this folder, in both modes, never from the work branch's copy. Check the approved version with `factory-plan`, then extract the task into `briefs/` with `task --work`, from this folder:

   ```sh
   factory-plan check proposals/<slug>/plan-v<n>.md
   factory-plan task --work <slug> <n> --out briefs/<milestone>-T<n>-task.md
   ```

   - In `check`, `<n>` is the approved version, the last `plan-v<n>: promoted <sha7>` line in `STATUS.md`; in `task --work`, it is the task's number.
   - `check` prints the plan's outline: each milestone, with its tasks. `task --work` writes Task `<n>`'s text from that approved version, up to the next heading of level 3 or less, outside a fence.
   - Before it writes, `task --work` compares the work branch's copy, `<promote.plan-dir>/<slug>.md`, with the approved version. A copy that isn't byte for byte the same is refused (`plan-drift`), and the message names the commit that last changed it. That is a finding, never a reason to read the copy: its fix is a fix task that restores the approved copy, or, if the plan should change, the architect's amended plan, promoted as [changing-course.md](changing-course.md) says.
   - A refusal of the plan's form, exit 65, is the plan's defect: a task number used twice (`task-duplicate`), a task outside every milestone, a code fence that never closes, no task at all, or no Task `<n>` (`task-missing`). Send it back to the architect, or rule. Any other refusal: read its message, and start no run of the task until it is settled.
   - Append the extracted file to the brief with `cat`, rather than retyping it.
3. **The interfaces from earlier tasks** that this task touches, and that the plan can't know: names, signatures, the files they live in.
4. **Your resolution of any ambiguity** you noticed in the task, each as a decision.
5. **The global constraints:** the plan's Global Constraints section, verbatim.

Nothing else: no history of earlier tasks, and no other task's text. A stand-in builder's brief is the same, plus the contract of the service it stands in for.

Every builder's brief, in both modes, also says:

- **`Truth edits: refused`,** on a line of its own, when `factory-config get builders.truth-edits` prints `refuse`: the builder then changes nothing outside its task's Files list, and reports NEEDS_CONTEXT naming a line its change made false. At `allow`, the default, the brief says nothing of it, and the role's own rule holds: a doc or test line its change made false is corrected and named under `Truth edits:` in its report.

- **This line, word for word:** "Never read, fetch or merge another task's `factory/*` or `spike/*` branch, other than the commits this brief names, and never copy from one. If your task needs a sibling's code, stop and report it as a missing edge." A branch that takes another run's commits is refused at its merge (`sibling-ancestor`), so the task is held or rebuilt.
- **Other builders may share the machine,** so a test that fails on time and passes when run again alone goes under `Flaky` in the report, never under the failures and never fixed by a longer timeout.
- **A rebuild's brief** names its task's old line, `<task base>..<old head>` as full shas, and says to cherry-pick those commits onto its base, never to merge them, then resolve the conflicts so that the task's requirements still hold.
- **A rebuild's or a fresh build's brief** says that when a test outside its task fails, it is to report it, not fix it: the report names the test and its output, and the coordinator rules.

In small work, the approved change note is the task's text: append `proposals/<slug>/change-v<n>.md` with `cat`. There is no plan, so there are no Global Constraints ([small-work.md](small-work.md)).

### Dependencies and the environment

1. **Each clone installs its own.** Every run's clone, and every parallel clone or worktree, installs its own dependencies, with the project's own install command (lifecycle scripts off where the toolchain allows). A dependency folder (`node_modules`, a virtualenv, `vendor`) is never linked or shared between clones, and never points outside its clone.
2. **Why:** a link out of the clone is untracked in git, because an ignore rule ending in a slash (`node_modules/`) matches folders, not links, so every dirty-tree check fails. And under the worker sandbox a lookup that leaves the clone fails (`EPERM`) while a real install passes, so the same tests fail only in the linked clone.
3. **When the environment fails, the builder stops** and reports `NEEDS_CONTEXT` with the failure. It never patches production code, `.gitignore`, lockfiles or any file outside its task's Files list to get round it.
4. **A task is verified in its own clone,** with its own install and with every `GIT_*` variable unset: some tools put them into the shell, and they break tests that drive git. A controller outside the factory, when one checks the work, does that. You never do, since you run no product code ([SKILL.md](../SKILL.md), Isolation): your check of a task is its workers' reports and its suite run, each in its own clone with its own install. Never put that `GIT_*` clause into a worker's brief: a worker keeps the runner's own git variables ([runs.md](runs.md)).

Every builder's brief, in both modes, says points 1 and 3 in your words: its clone installs its own dependencies and links none, and when the environment fails it stops and reports `NEEDS_CONTEXT`, patching nothing to get round it.

## The task reviewer

1. **One line of context.**
2. **The builder's requirements:** the same task text, interfaces, resolutions of ambiguity and global constraints the builder got. Append the same files, and copy the same interfaces and resolutions. The builder's brief can't be an input: its name, `brief.md`, is taken, and `briefs/` is closed.
3. **BASE and HEAD:** BASE is the task base, the base of the run that began the task's current line (its first build, a fresh build or a rebuild; the ledger's `line base`), and HEAD its latest branch's head (`head` in its `run.json`), both as full shas. In serial work that is the commit the builder started from.
4. **The builder's report:** "the builder's report is `.factory-input/report.md`", passed with `--input runs/<id>/report.md`.
5. **The plan file's path:** `<promote.plan-dir>/<slug>.md`, with the work's folder and slug filled in, so the role's finding for a change to it names a real path.

`--base` is the builder's branch, `factory/<id>`, so the clone is at HEAD. The reviewer computes its own diff. Its role file makes every file the diff changes outside the task's Files list a finding, and any change to `<promote.plan-dir>/<slug>.md`, so a brief never excuses one ahead of the review.

The role also makes any environment workaround a finding (a `.gitignore` entry, a lockfile change, or production code changed to make a test pass in one environment), even when every test passes because of it. And a reviewer that can't read its brief, the builder's report or the diff reports that and stops: it never reviews blind. What the coordinator does with each:

- **A review that stopped unread is never a pass.** Fix what it couldn't read (the brief, the `--input`, the `--base`) and run the review again.
- **An environment workaround is undone,** never accepted because the tests pass: a fix round removes it, and the environment failure behind it goes to the owner as one.

## The milestone checks

The architecture reviewer and the security reviewer:

1. **The milestone:** its id (as `--milestone` takes it, and as `M2` in finding ids) and its title.
2. **BASE and HEAD:** the milestone's base, from the ledger, and its head on the work branch. `--base` is the head.
3. **The design and the plan:** their paths in the repo. When either was amended mid-build ([changing-course.md](changing-course.md)), the amendment's commit, its full sha, and that the amended text is the source of truth, so an agreed change isn't reported as a departure.
4. **Earlier findings of the same kind,** with what was decided about each, when there are any. Gather their triage rows from every earlier `reviews/<m>/triage.md` into one file, `reviews/<milestone>/earlier-ARCH.md` or `earlier-SEC.md`, and pass it as the input. Give each row a one-line summary of the finding, in your own words, since a triage row alone doesn't say what was found. With no earlier findings, pass no such file, and the brief says there are none. Those summary lines are for that reviewer only: never reuse them in a brief to anyone else. The file is under `reviews/`, so the guard treats its words as report wording, and an open role's brief that repeats them is refused (`brief-leak`). The same holds for `reviews/final/deferred.md` ([final-and-merge.md](final-and-merge.md)).

## The verifier

1. **The milestone:** its id. `--base` is the milestone's head. When the design or the plan was amended mid-build, the amendment's commit, its full sha, and that the amended text is the source of truth.
2. **Every scenario so far:** each `scenarios/<m>.md` up to and including this milestone's, and each `scenarios/<m>-existing.md` of those milestones, the existing-behaviour scenarios, one `--input` each.
3. **Earlier results:** on every later verifier run of the milestone (a re-run included), each of the milestone's verifier reports filed so far, `reviews/<m>/<run-id>-verifier.md`, one `--input` each. The verifier numbers new `VER-<m>-<n>` ids after the highest it is given, so no id of the milestone is used twice.

The verifier runs the product. Its brief says nothing about how the product is built: that is the repo's `CLAUDE.md`.

## The other roles

- **Architect, design:** the intake's decisions in the owner's words, and the constraints ([design-phase.md](design-phase.md)). When the repo has a current-system document, its path in the repo (`<promote.design-dir>/current-system.md`), and the `scope` when `factory.md` sets one. The design's budget, `budget.design-lines`, when it is set. When a toolchain check ran for this work, that its report is the toolchain report, passed as `--input runs/<run-id>/report.md`.
- **Architect, plan:** the approved design's path in the repo, and the decisions since. The plan's budget, `budget.plan-lines`, when it is set. The toolchain report, as for the design.
- **Architect, change note** (small work): the intake's decisions in the owner's words, and what must keep working. When the repo has a current-system document, its path in the repo, and the `scope` when `factory.md` sets one ([small-work.md](small-work.md)).
- **Design checker:** the domain, and the draft's file name.
- **Design reviewer:** the decisions in the owner's words, the constraints, `<doc>` (the document's short id, as `design2`), and for a plan, the approved design's path. With a `scope` set, the scope too. With a budget set, the document's: `budget.design-lines` for a design, `budget.plan-lines` for a plan.
- **Scenario writer:** the milestone's id, and its title and goal in your own words; the approved design's path; when the repo has one, the current-system document's path; the owner's words; the depth (`scenarios.depth`). Never the plan's path or its text: the writer reads only the design, the current-system document and its inputs, so the scenarios stay on what the users expect, not on how the work was planned.
- **Final reviewer:** what was built, `<slug>`, the design and plan paths, BASE and HEAD ([final-and-merge.md](final-and-merge.md)). When the design or the plan was amended mid-build, the amendment's commit, its full sha, and that the amended text is the source of truth.

## The decision board

Every seat of one board gets the same brief body and the same inputs ([decisions.md](decisions.md)), in a copy of its own per seat's role, `briefs/decision-<decision-id>-<seat>.md`, as `briefs/decision-D0007-risk.md`; the copies differ only in their notes, and seats 4 and 5 of a five-seat board take their role's copy. The seats are hidden roles, so the brief may name the findings the decision is about, with their ids. In this order:

1. **The decision's id,** as `D0007`.
2. **The question,** in your own words. A board that takes several findings of one review asks one question per finding, each under its finding's id.
3. **Two to four options,** labelled `A`, `B`, `C`, `D`, each with its cost if wrong.
4. **The major criteria it meets:** what makes the decision major ([decisions.md](decisions.md)).
5. **The context,** as paths in the repo: the design, the plan, and the files the decision touches.
6. **Your leaning,** with its reason.

The inputs are the one current proposal file concerned and the filed reports concerned, as `reviews/<m>/<run-id>-<role>.md`. What the owner wants reaches each seat as the memory's notes, rendered into its own copy with `--role board-<seat>` ("The memory's notes", below), never as a file. Render every copy before any seat starts, since the seats start at once. `--base` is the work branch's head ([runs.md](runs.md)).

**Round 2's brief,** `briefs/decision-<decision-id>-<seat>-r2.md`, one copy per seat's role as in round 1, repeats round 1's question and options word for word, so that the guard drops a round-2 report's restatement of them, as it drops round 1's. Then it gives each option added in round 1 under its new label, in your own words, never copied from the report that added it, with its cost if wrong; says which seat's letter became which label; and says that this is round 2: a final vote among all the options, and all of them ranked again by how easy each is to undo. Its inputs are round 1's, and every round-1 report as filed.

The board's outcome reaches an open role (a builder, the architect) only as a decision in your own words, like any other: never an option's words from a seat's report.

## The memory's notes

After a brief is written and before its run, render the memory's notes into it, at the brief's end ([memory.md](memory.md), Briefs):

```sh
factory-memory brief --role <role> --work <slug> --tags <tags> --append briefs/<file>
```

- **The tags** are the work's and the task's subject (`auth`, `ui`, `export`). A decision board seat takes `--role board-<seat>`, into its own copy, as `factory-memory brief --role board-<seat> --work <slug> --tags <tags> --append briefs/decision-<decision-id>-<seat>.md`: the owner's entries reach that seat in its notes.
- **Read the section once** before the run. A note that doesn't fit the task may be dropped from the brief, never edited: preflight refuses a changed or invented note line (`memory-edited`). A brief that needs none may go without the section.
- **A continue's brief** gets the section again: `--append` into a brief that already holds it replaces it with a fresh rendering.
- **A `brief-leak` in the section** is a note that holds hidden material: [guard-hits.md](guard-hits.md), "A hit in the memory's notes, or in a steer".

## The toolchain check

A builder run that builds no feature and commits nothing ([design-phase.md](design-phase.md), The toolchain probe), as `briefs/<slug>-toolchain.md`. In this order:

1. **One line of context:** a new project before its first design, or a project whose toolchain changes.
2. **The platform and the toolchain,** in your words, as the intake settled them: the language, the build tool and the test tool, and the platform the product runs on, as a command-line tool for macOS or an iPhone app.
3. **The task:** "check the toolchain", in those words: make the smallest project of that toolchain in a fresh folder under `$TMPDIR`, build it, and run its tests, with the commands a project of that toolchain would use.
4. **The report:** a `## Toolchain` section, which gives each command exactly as it ran, with one of four results:
   - `worked`
   - `worked with` the flags or environment it needed, given exactly
   - `refused by the sandbox`, with the operation and the path the error names, and under it each way around the refusal that was tried, and what came of it
   - `needs a service outside the sandbox`, naming the service

No inputs, and no global constraints: there is no plan yet. An onboarded repo's check is its baseline, below, whose brief gives the same report items.

## Onboarding

The briefs of [onboarding.md](onboarding.md), each drafted in `briefs/` under the name that file gives it. The base is the onboarding base throughout.

- **The survey** (architect): it asks the architect to "survey the code as it is", then gives:
  - the project's name
  - the scope: the folder `scope` names, or the whole repo
  - whether the repo has a `CLAUDE.md`
  - the path `current-system.md` will have in the repo: `<promote.design-dir>/current-system.md`
  - where the conventions go: the root `CLAUDE.md`, and with a scope, a section of it headed by the scope's folder

  No inputs: the architect reads the code in its clone.
- **The survey review** (design reviewer): "this is a survey review", the project's name, the scope, and `<doc>` `survey1`. Its inputs are both drafts, `current-system-v1.md` and `conventions-v1.md`.
- **The survey's revision** (architect): it asks the architect to "revise" the survey, lists the decisions in your words, with no finding's id, reviewer or wording, and names the drafts. Its inputs are both drafts and the baseline's report, `runs/<run-id>/report.md`, whose results it writes into the current-system draft, and whose commands that worked, with their flags and environment, and whose host-only checks, under `## Host-only checks`, it writes into the conventions draft. The re-review after it is the design reviewer's scoped mode, as in the modes table, with both versions of both drafts as inputs.
- **The baseline** (builder), which is also the repo's toolchain check: in the merge check's form ([final-and-merge.md](final-and-merge.md)). One line of context; then the task: "check the toolchain" in the repo as it is, and run the build and the full suite with the commands the survey's draft gives, written out in your words; change nothing; commit nothing. At small, where the baseline starts with the survey ([onboarding.md](onboarding.md)), there is no draft yet: say that the commands are to be found in the repo, its `CLAUDE.md`, README and manifests. For each command, report:
  - the counts passed, failed and skipped
  - each failing test's name, with its first error line
  - what couldn't run, and why: the sandbox, a missing service or a missing tool
  - the toolchain check's report items, under `## Toolchain`, as [The toolchain check](#the-toolchain-check) lists them

  With a scope, it runs the folder's tests where the repo's tooling can select them, and the whole suite otherwise. No inputs: the commands are in the brief, in your words.
