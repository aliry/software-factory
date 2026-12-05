# Design phase: from intake to an approved plan

Each piece of work starts here: the intake, the design and its promotion, the plan and its promotion, then each milestone's scenarios. Every run of the work, from the toolchain probe on, passes `--work <slug>`. How each run is started and read is in [runs.md](runs.md), what each brief holds in [briefs.md](briefs.md), and each record's format in [ledger.md](ledger.md). The milestones themselves are in [milestones.md](milestones.md).

A repo that already held work when the factory adopted it goes through [onboarding.md](onboarding.md) first, before the first intake: the ledger's first next step says so. Onboarding lands the document of the current system, `<promote.design-dir>/current-system.md`, and may set a `scope` line in the project's `factory.md`: the one folder the work focuses on, absent or empty for the whole repo. Every design, plan and set of scenarios after it is made against that document.

## Intake

- **Its size, first,** since it decides the lane, and so whether the intake brainstorms. Propose one at the intake's start, once the owner has said what they want, with one line on why, starting from the setting below: `project` means the project's own `size` (`factory-config get size`), and otherwise it names a size. In a `critical` factory (`factory-config get shape`), propose `medium` for a change that touches what the design's security section protects, so that it gets the full lane and its security review ([small-work.md](small-work.md)). At a project's first intake there is no `size` yet: the factory's design sets it, and the first piece of work takes it. The owner confirms or corrects the size in their answer. Record it as `size: <size>` in the intake's ledger entry and as the first line of `proposals/<slug>/STATUS.md` ([ledger.md](ledger.md)). When it differs from the project's, every `factory-config get` of a budget or of `fix-rounds.cap` for this work takes `--size <size>`, so a medium change in a small project gets a medium budget.

  ```sh
  factory-config get intake.default-size
  ```

- **Its lane.** A piece of work sized `small`, once the project has merged a first piece of work, takes the light lane of [small-work.md](small-work.md), whose intake is a short one, with no brainstorming. The `maintaining` stage sets `intake.default-size: small`, so there you propose the light lane. Every other piece of work takes the full lane below.
- **With the owner, in this session only.** Use superpowers' brainstorming skill for the conversation: find out what they want and why, cover the goals, non-goals and anti-goals, lay out the approaches, and play each part back. No worker ever brainstorms or talks to the owner.
- **Where the factory departs from that skill.** Brainstorming ends with a design doc written into the repo, a builder check by a subagent, and superpowers' writing-plans. Here those are workers' jobs: the architect writes the design and the plan, and the design checker does the builder check. So stop once the decisions are settled and the owner has picked an approach. Write no design doc, start no subagent, and don't invoke writing-plans.
- **A spike** the conversation calls for is a `--spike` run ([runs.md](runs.md)). Its findings come back into the intake in your words.
- **The sandbox's code root,** when there was no onboarding. Confirm with the owner that `sandbox.code-root` is the folder holding their other repos: workers can't read it, except the product repo. After an onboarding it is already confirmed: onboarding checks it at its start, before the survey, the first worker run.
- **Commits made outside the factory,** at each intake after an onboarding. List the commits on the main branch since the factory's last landing, `<base>`: the main branch's head in the result line of the ledger's last `fast-forwarded` entry, onboarding's landing or a merge. With no `scope`, leave out `-- <scope>`. It asks the owner, as every `git log` does:

  ```sh
  git -C <repo> log --no-merges --oneline <base>..<main-branch> -- <scope>
  ```

  Each commit it lists is the owner's. When it lists any, say how many in one line, and offer a re-survey, since the current-system document may no longer be true ([onboarding.md](onboarding.md), "A re-survey"). The owner decides.
- **Name the work** with a slug: lowercase letters and digits only, at most 40, as `notesexport`, and never `unrecorded`, which `factory-metrics` uses for the runs that name no work, and `factory-run --work` refuses. It names `proposals/<slug>/`, the work branch `work/<slug>`, the promoted files, and the final reviewer's finding ids, which take letters and digits only. A slug is never reused: none that names a `proposals/<slug>/` folder, a `work/<slug>` branch, or a run that `factory-metrics --work <slug>` counts, since `factory-branch` refuses one an earlier work used (`slug-used`). And it is never `software`: its merges' subjects would end in `work/software` just before the `Factory-Merge` trailer, which the guard reads as a hidden phrase at landing.
- **Record it:**
  - When the intake starts, a ledger entry `intake: <slug> started`, whose result line gives how many lines `ledger/rulings.md` has (`wc -l < ledger/rulings.md`). This work's decisions are the lines after that, for the end-of-work message ([final-and-merge.md](final-and-merge.md)).
  - When it ends, draft the architect's brief (below) as `briefs/<slug>-design.md`. It holds the decisions in the owner's own words, so a later session resumes from it, not from memory.
- **The owner's words.** The brief holds the owner's own words, and some may be ones the brief check refuses: a hidden or brief-only phrase that is the product's own, as `verifier` in an app that verifies documents. List them:

  ```sh
  factory-guard --words briefs/<slug>-design.md
  ```

  It prints `word <phrase>` for each such phrase the brief holds that `guard.allow` doesn't already let through, and nothing when there is none. A word that is yours, not the product's, you rephrase. The product's words are proposed to the owner as `guard.allow` entries, each with its ruling, all of them in one question: at the first intake, in the factory's design ([learning.md](learning.md)); at a later intake, at this intake. Every `guard.allow` entry is the owner's: at their yes, add the entries with no run going, as a factory change. A word they turn down is rephrased in the brief.
- **New work you propose** yourself, rather than the owner asking for it, follows `gates.new-feature`: at `owner` (the `hardening` stage sets it) it waits for their yes; at `coordinator` it is a decision of yours.

## The toolchain probe

A new project's first check of its toolchain, once the intake has settled the platform and the toolchain, before the factory's design and the first design: a builder run whose brief asks it to "check the toolchain", in the smallest project of that toolchain that it makes in `$TMPDIR`, built and tested ([briefs.md](briefs.md), The toolchain check). An onboarded repo needs none: its baseline was the check ([onboarding.md](onboarding.md)). The probe runs again at an intake that changes the toolchain, which is a change of direction, and so the owner's, anyway.

```sh
factory-run builder --brief briefs/<slug>-toolchain.md --base <main-branch> --work <slug>
```

It commits nothing, so no branch comes back: the run ends `done`, with `fetched: false` in its `run.json`, as a merge check's does. Its report's `## Toolchain` section gives each build and test command as the builder ran it, with one of four results.

Ledger its run id, in the result line of the probe's entry, and add `toolchain: <run-id>` to `proposals/<slug>/STATUS.md` ([ledger.md](ledger.md)), so a later session's design and plan briefs find its report, `runs/<run-id>/report.md`. What follows from it:

- **Its report is an input** to the architect's design and plan, `--input runs/<run-id>/report.md` on each draft and revision, and the brief says it is the toolchain's report. The design's way of testing, and the plan's first task, which writes a new repo's `CLAUDE.md`, then start from what works.
- **A command that worked only with flags or an environment** goes into `CLAUDE.md` through that first task, never from you: what reaches workers comes from workers.
- **What can't run in the sandbox** becomes a host-only check, which that task lists under `## Host-only checks`, with its exact command; the owner runs it ([milestones.md](milestones.md), The summary).
- **A cache that must persist between runs,** and a product that runs only in a simulator the sandbox can't drive, are settled in the factory's design ([learning.md](learning.md)).
- **A build that can't run at all,** in any way the builder tried, goes to the owner before the design, with the report's refusals in your words: nothing could be built or checked.

## The first intake: the factory's design

After a project's first intake and its toolchain probe, and before its first design, design this project's factory with the owner: its shape, roles, checks, gates and stage, as [learning.md](learning.md) says. Later pieces of work use that factory as it stands.

## Design

**The base words, at a factory's first design with no onboarding.** The guard and the runner let through every hidden word and id that the repo already holds at a base, so the net no longer catches a slip of yours with those words. Before the first design's draft, list what the main branch holds:

```sh
factory-guard --base-words <main-branch>
```

It prints `base-word <phrase>` for each phrase, and `base-ids <n>`, a count of id-shaped strings. Record them as one decision whose context is `[base words]`, in the form [ledger.md](ledger.md) gives, and list it in the next summary to the owner, with what it means: the net doesn't catch those words. After an onboarding, that decision exists already, and the owner has seen it.

1. **The draft, then its length.** An architect run, briefed with the intake's decisions in the owner's words and the constraints, at the main branch (`factory-config get main-branch`). When the repo has a current-system document, the brief also gives its path in the repo (`<promote.design-dir>/current-system.md`), and the `scope` when `factory.md` sets one. The design then has a section on the current system and the change. Every design has a `## User experience` section, or one whose first line is `None:` with a reason when no person uses what it makes ([quality-bar.md](quality-bar.md), The standard): the brief never tells the architect to leave it out. The brief gives the design's budget in lines as well, from `factory-config get budget.design-lines`, and so does every later revision's brief. When that prints `not-set` (no `size`, and no budget line), there is no budget: none in any brief, and no length check. When a toolchain probe ran for this work, its report is an input, as above. Copy its output to `proposals/<slug>/design-v1.md`, and add `design-v1: under review` to `proposals/<slug>/STATUS.md`:

   ```sh
   factory-run architect --brief briefs/<slug>-design.md --base <main-branch> --work <slug>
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
   - **The security reviewer,** a step of its own while `security.review-designs` is `true`, whatever the size: its report counts toward the bar's design security review, and no gate approves the design without it ([quality-bar.md](quality-bar.md), The lanes). Its brief says to review a design, and gives the same `<doc>` as its `<m>`, with the decisions and the constraints.

   ```sh
   factory-run design-checker --brief <brief> --base <main-branch> --work <slug> --input proposals/<slug>/design-v1.md
   factory-run design-reviewer --brief <brief> --base <main-branch> --work <slug> --input proposals/<slug>/design-v1.md
   factory-run security-reviewer --brief <brief> --base <main-branch> --work <slug> --input proposals/<slug>/design-v1.md
   ```

   File each hidden report as soon as its run ends, as `reviews/design/<run-id>-<role>.md` ([ledger.md](ledger.md)), before you draft anything that follows from it.
3. **Settle what you can, with decisions.** For each question and finding:
   - answered by the intake, the repo, the memory or the settings: the answer is a decision for the revision
   - a finding you accept: a decision for the revision
   - a finding you turn down: a decision, with why
   - a question about the product's intent that none of those answer: step 4
   - a finding marked `decided`, which questions a decision the owner made: the owner's, always

   The revision goes back to the architect as decisions, never as review text. Its brief asks it to "revise", lists the decisions in your words, with no finding's id, reviewer or wording, and names the draft's file; the draft is its input. The design reviewer's report is filed under `reviews/design/` by then, so a brief that repeats its words is refused (`brief-leak`): rephrase. Copy the output to the next version, as `design-v2.md` after `design-v1.md`, and in `STATUS.md` add `design-v1: superseded by v2` and `design-v2: under review`.

   ```sh
   factory-run architect --brief <brief> --base <main-branch> --work <slug> --input proposals/<slug>/design-v1.md
   ```

   After each revision, its length first, as in step 1:
   - **The design reviewer** re-reviews in its scoped mode when it has Blocker or Major fixes to verify, unless the revision starts a new round (below); a revision of Minor findings only gets none: its brief says "this is a re-review" and gives the findings under verification, copied from its own report with their ids, and both versions are its inputs: the version it reviewed and the revision. It is the one worker that is ever given a superseded version.
   - **The security reviewer,** if it reviewed, reviews the new version afresh, with its filed report as an input and what was decided about each finding in its brief.
   - **The design checker** reads it again only when the revision changed the approach or added sections.

   **Rounds,** up to `factory-config get budget.review-rounds` (at `not-set`, 2). A round is one full review by the design reviewer, as in step 2, with the security reviewer's review where it reviews designs, and one revision of what they found:
   - **Blocker and Major fixes** get one scoped re-review by the design reviewer, and the security reviewer's fresh review of the revision, as above, which isn't a new round: both count in the round whose findings they check.
   - **Minor findings** are folded into the same revision, with no re-review.
   - **A Blocker or Major still open after those reviews,** either reviewer's, starts the next round: a revision, then a full review of that version, with the earlier filed reports as inputs.
   - **At the last round,** what is still open, the security reviewer's included, follows the gate (step 5). At a `coordinator` gate, a Blocker goes to the owner, with both sides in your words, as the floor says. A Major isn't sent to the owner as a matter of course: overriding a reviewer is a major decision, so it takes a major decision's route at the factory's level ([decisions.md](decisions.md)). At `autonomous` the decision board decides it, never you alone; at the other levels it goes to the owner. List the decision in the next summary. At an `owner` gate, nothing changes: the document goes to the owner with every open finding.
4. **Intent questions** follow `gates.intent`:
   - `ask`: every question about what the product is for goes to the owner, one at a time.
   - `decide`: answer what the design, the intake and the memory answer, each as a decision. At `autonomous`, the rest go by their class ([decisions.md](decisions.md)): a minor one is yours, as a decision; a major one goes to the board; a question about direction waits for the owner. At the other levels, ask the owner the rest.

   Whatever the gate, the floor decides what must go to the owner: a change of the platform, the main technology or the scope, or of a decision they made.
5. **The `gates.design` gate:**
   - `owner`: show the owner the current version (its path in this folder), the decisions made on it and the questions left. Their changes go back to the architect as a revision, in their words. Their yes approves it.
   - `coordinator`: approve it once the design checker's questions are answered and no Blocker or Major of the reviewers is open. The approval is a decision.

   **A design that defers part of the bar** (a check, the UX section's states, a threat it leaves open) goes to the owner, whatever `gates.design` says: the bar is theirs to lower, never yours or the board's. Show them the design as at `owner`, with what it defers, and wait for their yes ([quality-bar.md](quality-bar.md), Severities and triage).

   **A design that changes files outside the scope** goes to the owner, whatever `gates.design` says: the scope was theirs. With a `scope` set, the design's section on the current system and the change names every file outside that folder it changes. If it names any, show the owner the design as at `owner`, with those files, and wait for their yes.

## Promotion

The approved text goes into the repo as it is (R13, R25), in your own linked worktree, `~/.factory-worktrees/<project>/integration`, written `<integration>` below. The owner's main checkout is untouched until the final merge. Every git command there carries `--git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks>`, the worktree's own git folder and the product repo's own hooks folder ([SKILL.md](../SKILL.md)).

1. **The work branch.** At the work's first promotion, create `work/<slug>` from the main branch in the integration worktree. For the project's first piece of work, the worktree doesn't exist yet, and the first command makes it (git names its git folder after the worktree's folder, `integration`, which is the `<integration-gitdir>` the rules name; setup refuses a repo where another worktree already holds that name); after that, the second. After an onboarding, the worktree exists already, since onboarding was the project's first piece of work: use the second, `factory-branch`, never `git worktree add`. `factory-branch` makes `work/<slug>` from the main branch and switches the integration worktree to it; it refuses while that worktree has changes or the branch exists:

   ```sh
   git -C <repo> worktree add -b work/<slug> ~/.factory-worktrees/<project>/integration <main-branch>
   factory-branch <slug>
   ```

2. **The copy.** Note the branch's head, `<base>`, with `git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> rev-parse HEAD`. Copy the approved version (here `design-v2.md`) byte for byte to `<promote.design-dir>/<slug>.md` (`docs/design/<slug>.md` by default; `factory-config get promote.design-dir`), and commit it alone, with the message `docs: <slug> design`:

   ```sh
   mkdir -p <integration>/docs/design && cp proposals/<slug>/design-v2.md <integration>/docs/design/<slug>.md
   git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> add docs/design/<slug>.md && git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> commit -q -m "docs: <slug> design"
   ```

3. **The guard,** from this folder. The range is read in the product repo, where `HEAD` is the owner's main checkout, so name the branch:

   ```sh
   factory-guard <base>..work/<slug>
   ```

   On exit 0, `guard: clean (<n> commits)`, go on. A hit blocks the promotion: deal with it as [guard-hits.md](guard-hits.md) says, at a promotion, then run the guard again.
4. **The mark.** In `STATUS.md`, `design-v2: promoted <sha7>`, with the commit as it now stands (`git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> rev-parse --short=7 HEAD`). Ledger the promotion with its sha, and commit this folder.

## Plan

1. **The draft.** An architect run in its plan mode, at `work/<slug>`, so the design is in its clone. It runs on the role's own model and effort, never lowered: a weak plan misleads every worker after it. Its brief gives the approved design's path in the repo, the decisions since, and the plan's budget, from `factory-config get budget.plan-lines`, which every revision's brief gives too. A toolchain probe's report is its input, as for the design. Copy its output to `proposals/<slug>/plan-v1.md`, with `plan-v1: under review`, then count its length as for the design (step 1), with `plan-v<n>.md`: one cut at most, before the review reads it:

   ```sh
   factory-run architect --brief <brief> --base work/<slug> --work <slug>
   cp runs/<run-id>/output/plan.md proposals/<slug>/plan-v1.md
   ```

   **The plan's form.** `factory-plan check` reads every version as soon as it is copied to `proposals/<slug>/plan-v<n>.md`, this draft and every revision after it, the cut's included, before the review reads it:

   ```sh
   factory-plan check proposals/<slug>/plan-v<n>.md
   ```

   It prints the outline: each milestone, with its tasks. A refusal, exit 65, is the plan's defect: a task number used twice (`task-duplicate`), a task outside every milestone, a code fence that never closes, or no task at all; and a task's `Depends on` line that names a later task (`dependency-forward`), a task the plan lacks (`dependency-missing`), or that isn't `none` or a list of `Task <n>`, or comes twice (`dependency-unreadable`). It goes back to the architect as a revision, before any review: a brief that asks it to "revise", with the refusal's code and line as the decision to fold in. The review reads the version that passes. A revision a refusal forces doesn't count toward `budget.review-rounds`: a round is one review, and no review read that version.

   Under `parallel.mode: auto`, run the plain `factory-plan graph <plan>` on the draft too. Its barrier reasons, `no-depends`, `not-a-path`, `bare-name` and `unreadable-interfaces`, are form fixes: they go back to the architect the same way, before promotion, so the plan's tasks can run side by side.

   ```sh
   factory-plan graph proposals/<slug>/plan-v<n>.md
   ```

2. **The review.** The design reviewer, with `<doc>` `plan1`, the approved design's path, the decisions, the constraints and the budget when there is one; the plan is its input. File its report as above. Settle, revise and re-review as for the design (steps 3 and 4), in rounds up to `budget.review-rounds`: the plan's rounds are counted on their own, apart from the design's. The design checker doesn't read plans.

   ```sh
   factory-run design-reviewer --brief <brief> --base work/<slug> --work <slug> --input proposals/<slug>/plan-v1.md
   ```

3. **The `gates.plan` gate:** `owner` or `coordinator`, as for the design.
4. **Promotion,** as for the design, on the work branch as it stands: the copy goes to `<promote.plan-dir>/<slug>.md` (`docs/plans/<slug>.md` by default), committed alone as `docs: <slug> plan`, then `factory-guard <base>..work/<slug>`, and `plan-v1: promoted <sha7>`.

The plan's milestones become the workspace's milestone ids ([milestones.md](milestones.md)).

## Scenarios

- **Skipped** at `scenarios.depth: none`, or when this factory has no scenario writer. The milestones then have no verifier run.
- **When.** The scenario writer works one milestone at a time, and its brief needs the milestone's id, title and goal, which the plan settles. So each milestone's scenarios are written once the plan is promoted, before that milestone's first task, before any of its code exists.
- **The run.** The brief follows [briefs.md](briefs.md): the milestone's id, and its title and goal in your own words; the approved design's path; when the repo has one, the current-system document's path (`<promote.design-dir>/current-system.md`); the owner's words; and the depth. Never the plan's path or its text: the writer reads only the design, the current-system document and its inputs.
  - **Its base** is the design's promotion commit, `<base>` below: the sha of the last `design-v<n>: promoted <sha7>` line in `STATUS.md`, the latest one when the design was amended. That commit holds the design and the current-system document, and nothing that came after them: not the plan, and not the code.
  - **Its inputs** are every earlier file in `scenarios/`, each `<m>.md` and each `<m>-existing.md`, one `--input` each:

  ```sh
  factory-run scenario-writer --brief <brief> --base <base> --milestone <milestone> --work <slug> --input scenarios/M1.md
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

  On exit 0, the gate. Exit 65, `scenario-format`, or a hit: deal with it as [guard-hits.md](guard-hits.md) says, at a scenario check, and run the guard again. Only a clean run goes on to the gate.
- **The `gates.scenarios` gate:**
  - `owner`: the owner reads the file, and approves it or asks for changes, which go to the writer as a revision in their words.
  - `owner-skim`: show the owner each scenario's id, title and `Sees:` line, and go on at their yes, or revise.
  - `coordinator`: read the file against the design, the plan and the owner's words: the main paths covered, the edge and failure cases a person would meet, nothing the design leaves out. Read an existing-behaviour file against the design's list of what must keep working, most at risk first. Approve it as a decision, or revise.

  Ledger the approval, and commit this folder.
