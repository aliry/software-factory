# Design phase: from intake to an approved plan

Each piece of work starts here: the intake, the design and its promotion, the plan and its promotion, then each milestone's scenarios. How each run is started and read is in [runs.md](runs.md), what each brief holds in [briefs.md](briefs.md), and each record's format in [ledger.md](ledger.md). The milestones themselves are in [milestones.md](milestones.md).

A repo that already held work when the factory adopted it goes through [onboarding.md](onboarding.md) first, before the first intake: the ledger's first next step says so. Onboarding lands the document of the current system, `<promote.design-dir>/current-system.md`, and may set a `scope` line in the project's `factory.md`: the one folder the work focuses on, absent or empty for the whole repo. Every design, plan and set of scenarios after it is made against that document.

## Intake

- **With the owner, in this session only.** Use superpowers' brainstorming skill for the conversation: find out what they want and why, cover the goals, non-goals and anti-goals, lay out the approaches, and play each part back. No worker ever brainstorms or talks to the owner.
- **Where the factory departs from that skill.** Brainstorming ends with a design doc written into the repo, a builder check by a subagent, and superpowers' writing-plans. Here those are workers' jobs: the architect writes the design and the plan, and the design checker does the builder check. So stop once the decisions are settled and the owner has picked an approach. Write no design doc, start no subagent, and don't invoke writing-plans.
- **A spike** the conversation calls for is a `--spike` run ([runs.md](runs.md)). Its findings come back into the intake in your words.
- **The sandbox's code root,** when there was no onboarding. Confirm with the owner that `sandbox.code-root` is the folder holding their other repos: workers can't read it, except the product repo. After an onboarding it is already confirmed: onboarding checks it at its start, before the survey, the first worker run.
- **Commits made outside the factory,** at each intake after an onboarding. List the commits on the main branch since the factory's last landing, `<base>`: the main branch's head in the result line of the ledger's last `fast-forwarded` entry, onboarding's landing or a merge. With no `scope`, leave out `-- <scope>`. It asks the owner, as every `git log` does:

  ```sh
  git -C <repo> log --no-merges --oneline <base>..<main-branch> -- <scope>
  ```

  Each commit it lists is the owner's. When it lists any, say how many in one line, and offer a re-survey, since the current-system document may no longer be true ([onboarding.md](onboarding.md), "A re-survey"). The owner decides.
- **Name the work** with a slug: lowercase letters and digits only, as `notesexport`. It names `proposals/<slug>/`, the work branch `work/<slug>`, the promoted files, and the final reviewer's finding ids, which take letters and digits only.
- **Its size.** Propose one, with one line on why, starting from the setting below: `project` means the project's own `size` (`factory-config get size`), and otherwise it names a size. At a project's first intake there is no `size` yet: the factory's design sets it, and the first piece of work takes it. The owner confirms or corrects the size in their answer. Record it as `size: <size>` in the intake's ledger entry and as the first line of `proposals/<slug>/STATUS.md` ([ledger.md](ledger.md)). When it differs from the project's, every `factory-config get` of a budget or of `fix-rounds.cap` for this work takes `--size <size>`, so a medium change in a small project gets a medium budget.

  ```sh
  factory-config get intake.default-size
  ```

- **Its lane.** A piece of work sized `small`, once the project has merged a first piece of work, takes the light lane of [small-work.md](small-work.md), whose intake is a short one, with no brainstorming. The `maintaining` stage sets `intake.default-size: small`, so there you propose the light lane. Every other piece of work takes the full lane below.
- **Record it:**
  - When the intake starts, a ledger entry `intake: <slug> started`, whose result line gives how many lines `ledger/rulings.md` has (`wc -l < ledger/rulings.md`). This work's rulings are the lines after that, for the end-of-work message ([final-and-merge.md](final-and-merge.md)).
  - When it ends, draft the architect's brief (below) in `briefs/`. It holds the decisions in the owner's own words, so a later session resumes from it, not from memory.
- **New work you propose** yourself, rather than the owner asking for it, follows `gates.new-feature`: at `owner` (the `hardening` stage sets it) it waits for their yes; at `coordinator` it is a ruling.

## The first intake: the factory's design

After a project's first intake, and before its first design, design this project's factory with the owner: its shape, roles, checks, gates and stage, as [learning.md](learning.md) says. Later pieces of work use that factory as it stands.

## Design

**The base words, at a factory's first design with no onboarding.** The guard and the runner let through every hidden word and id that the repo already holds at a base, so the net no longer catches a slip of yours with those words. Before the first design's draft, list what the main branch holds:

```sh
factory-guard --base-words <main-branch>
```

It prints `base-word <phrase>` for each phrase, and `base-ids <n>`, a count of id-shaped strings. Record them as one ruling whose context is `[base words]`, in the form [ledger.md](ledger.md) gives, and list it in the next summary to the owner, with what it means: the net doesn't catch those words. After an onboarding, that ruling exists already, and the owner has seen it.

1. **The draft, then its length.** An architect run, briefed with the intake's decisions in the owner's words and the constraints, at the main branch (`factory-config get main-branch`). When the repo has a current-system document, the brief also gives its path in the repo (`<promote.design-dir>/current-system.md`), and the `scope` when `factory.md` sets one. The design then has a section on the current system and the change. The brief gives the design's budget in lines as well, from `factory-config get budget.design-lines`, and so does every later revision's brief. When that prints `not-set` (no `size`, and no budget line), there is no budget: none in any brief, and no length check. Copy its output to `proposals/<slug>/design-v1.md`, and add `design-v1: under review` to `proposals/<slug>/STATUS.md`:

   ```sh
   factory-run architect --brief briefs/<slug>-design-v1-architect.md --base <main-branch>
   mkdir -p proposals/<slug> && cp runs/<run-id>/output/design.md proposals/<slug>/design-v1.md
   ```

   **The length,** when there is a budget: count each version the architect writes, this draft and every revision after it, before any check reads it:

   ```sh
   wc -l < proposals/<slug>/design-v<n>.md
   ```

   - **Over the budget, with this design not cut yet:** the cut, once, before any check reads the version. It is a revision: `factory-run architect` with the version as its input, and a brief that asks it to "revise", gives the budget, and says "keep every decision, drop the rest", with nothing else to fold in. Its output is the next version, with its `STATUS.md` lines (`design-v1: superseded by v2`, `design-v2: under review`), and the checks read that one.
   - **Over the budget, after the cut,** the cut's own output included: it goes on as it is, and the design reviewer judges its length.

2. **The checks.** Each reads the current version, passed as the one file, never the folder. They may run at once, within `parallel.checks`:
   - **The design checker:** the domain and the draft's file name. It returns ranked questions, or `nothing important left`.
   - **The design reviewer:** the decisions in the owner's words, the constraints, the budget when there is one, and `<doc>`: the version's short id in letters and digits, `design1` for `design-v1.md`. With a `scope` set, the scope too, so its check of the files outside it can run ([briefs.md](briefs.md)).
   - **The security reviewer too,** where `security.review-designs` is `true`: its brief says to review a design, and gives the same `<doc>` as its `<m>`, with the decisions and the constraints.

   ```sh
   factory-run design-checker --brief <brief> --base <main-branch> --input proposals/<slug>/design-v1.md
   factory-run design-reviewer --brief <brief> --base <main-branch> --input proposals/<slug>/design-v1.md
   factory-run security-reviewer --brief <brief> --base <main-branch> --input proposals/<slug>/design-v1.md
   ```

   File each hidden report as soon as its run ends, as `reviews/design/<run-id>-<role>.md` ([ledger.md](ledger.md)), before you draft anything that follows from it.
3. **Settle what you can, with rulings.** For each question and finding:
   - answered by the intake, the repo, `preferences.md` or the settings: the answer is a decision for the revision
   - a finding you accept: a decision for the revision
   - a finding you turn down: a ruling, with why
   - a question about the product's intent that none of those answer: step 4
   - a finding marked `decided`, which questions a decision the owner made: the owner's, always

   The revision goes back to the architect as decisions, never as review text. Its brief asks it to "revise", lists the decisions in your words, with no finding's id, reviewer or wording, and names the draft's file; the draft is its input. The design reviewer's report is filed under `reviews/design/` by then, so a brief that repeats its words is refused (`brief-leak`): rephrase. Copy the output to the next version, as `design-v2.md` after `design-v1.md`, and in `STATUS.md` add `design-v1: superseded by v2` and `design-v2: under review`.

   ```sh
   factory-run architect --brief <brief> --base <main-branch> --input proposals/<slug>/design-v1.md
   ```

   After each revision, its length first, as in step 1:
   - **The design reviewer** re-reviews in its scoped mode when it has Blocker or Major fixes to verify, unless the revision starts a new round (below); a revision of Minor findings only gets none: its brief says "this is a re-review" and gives the findings under verification, copied from its own report with their ids, and both versions are its inputs: the version it reviewed and the revision. It is the one worker that is ever given a superseded version.
   - **The security reviewer,** if it reviewed, reviews the new version afresh, with its filed report as an input and what was decided about each finding in its brief.
   - **The design checker** reads it again only when the revision changed the approach or added sections.

   **Rounds,** up to `factory-config get budget.review-rounds` (at `not-set`, 2). A round is one full review by the design reviewer, as in step 2, with the security reviewer's review where it reviews designs, and one revision of what they found:
   - **Blocker and Major fixes** get one scoped re-review by the design reviewer, and the security reviewer's fresh review of the revision, as above, which isn't a new round: both count in the round whose findings they check.
   - **Minor findings** are folded into the same revision, with no re-review.
   - **A Blocker or Major still open after those reviews,** either reviewer's, starts the next round: a revision, then a full review of that version, with the earlier filed reports as inputs. At the last round, every Blocker or Major still open, the security reviewer's included, goes to the owner instead, with both sides in your words, as the floor says.
4. **Intent questions** follow `gates.intent`:
   - `ask`: every question about what the product is for goes to the owner, one at a time.
   - `decide`: answer what the design, the intake and `preferences.md` answer, each as a ruling, and ask the owner the rest.

   Whatever the gate, the floor decides what must go to the owner: a change of the platform, the main technology or the scope, or of a decision they made.
5. **The `gates.design` gate:**
   - `owner`: show the owner the current version (its path in this folder), the rulings made on it and the questions left. Their changes go back to the architect as a revision, in their words. Their yes approves it.
   - `coordinator`: approve it once the design checker's questions are answered and no Blocker or Major of the reviewers is open. The approval is a ruling.

   **A design that changes files outside the scope** goes to the owner, whatever `gates.design` says: the scope was theirs. With a `scope` set, the design's section on the current system and the change names every file outside that folder it changes. If it names any, show the owner the design as at `owner`, with those files, and wait for their yes.

## Promotion

The approved text goes into the repo as it is (R13, R25), in your own linked worktree, `~/.factory-worktrees/<project>/integration`, written `<integration>` below. The owner's main checkout is untouched until the final merge. Every git command there carries `-c core.hooksPath=<hooks>`, the product repo's own hooks folder ([SKILL.md](../SKILL.md)).

1. **The work branch.** At the work's first promotion, create `work/<slug>` from the main branch in the integration worktree. For the project's first piece of work, the worktree doesn't exist yet, and the first command makes it; after that, the second. After an onboarding, the worktree exists already, since onboarding was the project's first piece of work: use the second, `git switch -c` in it, never `git worktree add`:

   ```sh
   git -C <repo> worktree add -b work/<slug> ~/.factory-worktrees/<project>/integration <main-branch>
   git -C <integration> -c core.hooksPath=<hooks> switch -c work/<slug> <main-branch>
   ```

2. **The copy.** Note the branch's head, `<base>`, with `git -C <integration> -c core.hooksPath=<hooks> rev-parse HEAD`. Copy the approved version (here `design-v2.md`) byte for byte to `<promote.design-dir>/<slug>.md` (`docs/design/<slug>.md` by default; `factory-config get promote.design-dir`), and commit it alone, with the message `docs: <slug> design`:

   ```sh
   mkdir -p <integration>/docs/design && cp proposals/<slug>/design-v2.md <integration>/docs/design/<slug>.md
   git -C <integration> -c core.hooksPath=<hooks> add docs/design/<slug>.md && git -C <integration> -c core.hooksPath=<hooks> commit -q -m "docs: <slug> design"
   ```

3. **The guard,** from this folder. The range is read in the product repo, where `HEAD` is the owner's main checkout, so name the branch:

   ```sh
   factory-guard <base>..work/<slug>
   ```

   - **Exit 0,** `guard: clean (<n> commits)`: go on.
   - **Exit 1:** one `<kind>  <where>` line per hit, never the matched text.
     - A false positive (the product's own word that looks hidden): every `guard.allow` entry is the owner's ([learning.md](learning.md)), so propose the entry and its ruling to the owner, and edit `factory.md` at their yes, with no run going (`factory.md` is a control file). Then run the guard again. Until their yes, the hit blocks the promotion.
     - Hidden material in the text itself: take it out of the copy, `git -C <integration> -c core.hooksPath=<hooks> commit -q --amend --no-edit`, and run the guard again until it is clean. Make the same change in the proposal, so the two stay the same, and record it as a ruling. A change to what the design says is a revision instead: back to the architect, then amend the commit with the approved revision.
     - `scenario-in-base`, at `scenarios/<m>.md <SC-id>`: not the commit's, but a scenario whose id or guard value the base already holds. Send that file back to the writer, as at the scenario check (Scenarios, below).
   - **Exit 65,** `scenario-format`: a file in `scenarios/` isn't a scenario file (Scenarios, below). **Exit 64** is a bad range, and **70** a failure of git or the guard: read the message.

   Once it is clean, list the hidden words the work branch now holds, since every later run's base holds what this promotion added:

   ```sh
   factory-guard --base-words work/<slug>
   ```

   Compare its `base-word` lines with the `[base words]` rulings in `ledger/rulings.md`. A word that none of them lists is new: record a `[base words]` ruling of its own, with only what is new, as [ledger.md](ledger.md) says, and list it in the next summary to the owner, so nothing loosens silently.
4. **The mark.** In `STATUS.md`, `design-v2: promoted <sha7>`, with the commit as it now stands (`git -C <integration> -c core.hooksPath=<hooks> rev-parse --short=7 HEAD`). Ledger the promotion with its sha, and commit this folder.

## Plan

1. **The draft.** An architect run in its plan mode, at `work/<slug>`, so the design is in its clone. It runs on the role's own model and effort, never lowered: a weak plan misleads every worker after it. Its brief gives the approved design's path in the repo, the decisions since, and the plan's budget, from `factory-config get budget.plan-lines`, which every revision's brief gives too. Copy its output to `proposals/<slug>/plan-v1.md`, with `plan-v1: under review`, then count its length as for the design (step 1), with `plan-v<n>.md`: one cut at most, before any check reads it:

   ```sh
   factory-run architect --brief <brief> --base work/<slug>
   cp runs/<run-id>/output/plan.md proposals/<slug>/plan-v1.md
   ```

   **The plan's form.** Check each version as soon as it is copied to `proposals/<slug>/plan-v<n>.md`, this draft and every revision after it, the cut's included, before the review reads it:

   ```sh
   factory-plan check proposals/<slug>/plan-v<n>.md
   ```

   It prints the outline: each milestone, with its tasks. A refusal, exit 65, is the plan's defect: a task number used twice (`task-duplicate`), a task outside every milestone, a code fence that never closes, or no task at all. It goes back to the architect as a revision, before any review: a brief that asks it to "revise", with the refusal's code and line as the decision to fold in. The review reads the version that passes.

2. **The review.** The design reviewer, with `<doc>` `plan1`, the approved design's path, the decisions, the constraints and the budget when there is one; the plan is its input. File its report as above. Settle, revise and re-review as for the design (steps 3 and 4), in rounds up to `budget.review-rounds`: the plan's rounds are counted on their own, apart from the design's. The design checker doesn't read plans.

   ```sh
   factory-run design-reviewer --brief <brief> --base work/<slug> --input proposals/<slug>/plan-v1.md
   ```

3. **The `gates.plan` gate:** `owner` or `coordinator`, as for the design.
4. **Promotion,** as for the design, on the work branch as it stands: the copy goes to `<promote.plan-dir>/<slug>.md` (`docs/plans/<slug>.md` by default), committed alone as `docs: <slug> plan`, then `factory-guard <base>..work/<slug>`, the base words, and `plan-v1: promoted <sha7>`.

The plan's milestones become the workspace's milestone ids ([milestones.md](milestones.md)).

## Scenarios

- **Skipped** at `scenarios.depth: none`, or when this factory has no scenario writer. The milestones then have no verifier run.
- **When.** The scenario writer works one milestone at a time, and its brief needs the milestone's id, title and goal, which the plan settles. So each milestone's scenarios are written once the plan is promoted, before that milestone's first task, before any of its code exists.
- **The run.** The brief follows [briefs.md](briefs.md): the milestone's id, and its title and goal in your own words; the approved design's path; when the repo has one, the current-system document's path (`<promote.design-dir>/current-system.md`); the owner's words; and the depth. Never the plan's path or its text: the writer reads only the design, the current-system document and its inputs. Every earlier file in `scenarios/`, each `<m>.md` and each `<m>-existing.md`, is an input:

  ```sh
  factory-run scenario-writer --brief <brief> --base work/<slug> --milestone <milestone> --input scenarios/M1.md --input scenarios/M1-existing.md
  ```

- **The copy.** Copy its output to `scenarios/<m>.md`, as it is: the writer's `#` title and its `## SC-…` sections, and nothing else. Notes, results and anything of yours never go in `scenarios/`.

  ```sh
  cp runs/<run-id>/output/scenarios.md scenarios/<milestone>.md
  ```

  When the brief named a current-system document, the writer also wrote the existing-behaviour scenarios, in a second file of the same format, whose ids continue the first file's. Copy it the same way, as it is:

  ```sh
  cp runs/<run-id>/output/scenarios-existing.md scenarios/<milestone>-existing.md
  ```

  Everything below holds for both files: "the new file" is either of them, and the gate reads both.
- **The check.** `factory-guard` reads every file in `scenarios/` and refuses one it can't parse (`factory-config` doesn't read them). Run it at once, on the work so far:

  ```sh
  factory-guard <main-branch>..work/<slug>
  ```

  - **Exit 65,** `scenario-format`: the copy isn't a scenario file. Remove it from `scenarios/` at once, since every open role's run is refused while it is there (`scenario-format`); the writer's original stays in its run folder. Then a revision: the brief asks the writer to "revise", says what to fix, and the drafts, `runs/<run-id>/output/scenarios.md` and, when there is one, `runs/<run-id>/output/scenarios-existing.md`, are its inputs.
  - **Exit 1:** read each hit's kind.
    - `scenario-in-base`, at `scenarios/<m>.md <SC-id>`: the repo already holds that scenario's id or one of its guard values at the range's base, so it protects nothing. The guard reports it on every run until it is dealt with. First find which. This lists the files that hold the id at `<base>`, the commit before `..` in the guard's range (`<main-branch>` here), and prints nothing when it is a guard value:

      ```sh
      git -C <integration> -c core.hooksPath=<hooks> grep -l -i -w -F -e '<SC-id>' <base>
      ```

      - **The id.** New guard values can't clear it, and needn't: a scenario's guard values are what keep it hidden, and the guard and the runner already let through every id the base holds. Let this one through the same way, as an edit of `factory.md` the owner approves (`guard.allow` stays theirs to widen): propose to them the `guard.allow` entry and its `[base words]` ruling, which names the id ([ledger.md](ledger.md)), and wait for the owner's yes before the edit. Then, with no run going, add the id to `guard.allow` in `factory.md`, as a factory change with the owner as its approver ([learning.md](learning.md)), record the ruling, and run the guard again. While it waits, the hit blocks what the guard gates. The same hit again means a guard value is held too: go on as below. And a hit that new guard values didn't clear is the id, in a form the `grep` missed: propose it to the owner as here.
      - **A guard value, at the new file:** send it back as for `scenario-format`. Remove it from `scenarios/`, and start a revision whose brief asks for new guard values for the scenario the hit names. Its output is copied in and checked again, as above.
      - **A guard value, at an earlier milestone's file,** `<m>.md` or `<m>-existing.md`: leave the file in place, and send that milestone's scenarios back to the writer.
        - **The brief** asks to "revise", and names that milestone's id and the scenario. It asks for new guard values for that scenario and no other change. It gives the current-system document's path when that milestone's own brief did.
        - **The inputs** are that milestone's files: `scenarios/<m>.md`, and `scenarios/<m>-existing.md` when there is one. `--milestone` is the milestone in progress.
        - **Copy that revision run's output over the file the hit names, and only that file:** `runs/<run-id>/output/scenarios.md` over `scenarios/<m>.md`, or `runs/<run-id>/output/scenarios-existing.md` over `scenarios/<m>-existing.md`.
        - **Before you copy,** `diff` the two. When only that scenario's `Guard:` line changed, the file needs no gate again. Anything more goes through its gate again.
        - **Then run the guard again,** on the same range.
    - Of the other kinds, only three concern the new file: `guard-value`, `scenario-id` or `scenario-text` that points at the new file's own values or words (look at the place the hit names). The work branch already holds them, because the writer took them from the design or chose them too close to the product. A revision, with new guard values or the story in other words.
    - Any other kind, or one of those three that points at an earlier milestone's file: a hit on the work branch itself, whatever the new file holds. A false positive is handled as at a task's merge ([milestones.md](milestones.md)): propose the entry and its ruling to the owner, and edit `factory.md` at their yes, with no run going. A real hit goes to the owner: the work branch already holds the commit, and clearing it means rewriting that branch's history. Bring them the hit's kind and place, how it got there, and how it would be cleared, and wait for their answer before the milestone's first task.
  - **Exit 0:** the gate.
- **The `gates.scenarios` gate:**
  - `owner`: the owner reads the file, and approves it or asks for changes, which go to the writer as a revision in their words.
  - `owner-skim`: show the owner each scenario's id, title and `Sees:` line, and go on at their yes, or revise.
  - `coordinator`: read the file against the design, the plan and the owner's words: the main paths covered, the edge and failure cases a person would meet, nothing the design leaves out. Read an existing-behaviour file against the design's list of what must keep working, most at risk first. Approve it as a ruling, or revise.

  Ledger the approval, and commit this folder.
