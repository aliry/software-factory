# Onboarding an existing codebase, and auto-resume: design

- **Date:** 2026-11-24
- **Status:** approved by the owner (2026-11-24)
- **Builds on:** the approved design, [design.md](design.md), as section 15 and the plan's rulings (R1–R31) amend it, and the plugin as built (0.1.0).

How to read this: **Decided** is the owner's decision of 2026-11-24, which binds. **My call** is mine, made while designing; the owner can change it. **Planner** is left to whoever plans this.

## 1. Intent and why

Two follow-ups to the built plugin.

**A. Onboarding.** Today the factory assumes a new project. It adopts an existing repo "as it is", but nothing tells the workers how that code works, which of its tests already fail, or which of its conventions to keep. And `factory-init` refuses a folder that holds code but no git. So on an existing codebase the first architect designs blind, reviewers flag old failures as new breakage, and the leak checks trip on the product's own words. Onboarding surveys the code once, before the first intake, and puts what it learns into the repo, where every worker reads it.

**B. Auto-resume.** Today every coordinator session makes a 20-minute check-in, and restarts runs that a usage limit stopped as soon as the limit resets. That spends the owner's usage pool while they are away, which they may not want. Auto-resume becomes a setting, off by default.

## 2. Goals and non-goals

**Goals**

1. A repo that already holds work, or a folder with code, gets a survey, an owner-approved current-system document and `CLAUDE.md`, and a recorded test baseline, before the first intake.
2. After onboarding, every design is a change to the current system, and the scenarios cover the existing behaviour it could break.
3. Text already in the repo never trips the leak checks.
4. A folder with code and no git can be adopted, with the owner seeing what would be committed and warned about likely secrets.
5. With `auto-resume: off`, nothing spends the usage pool without the owner: no timers, no restart after a limit.

**Non-goals**

- Keeping the baseline fresh by re-running it on a schedule. It is re-recorded when the owner asks, as a new survey (4.11).
- Repos whose build needs submodule checkouts or LFS objects: the runner already refuses objects outside the repo, and clones have no remote to fetch from.
- Two factories on one repo. **Decided** (the owner, 2026-11-24): one factory per repo, and several factories in one repo is a non-goal. Their run and work branches would collide (`factory/r0001`, `work/<slug>`). One factory per repo, with at most one scope (4.8).
- Reading file contents to find secrets. The git-init check works on names and sizes only.
- A current-system document for projects the factory started from empty: their designs are the record.

## 3. Approaches weighed

| Question                           | Options                                                                                                                                   | Pick, and why                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who surveys                        | the architect in a new `survey` mode; a new `surveyor` role; the coordinator itself                                                       | **Architect, survey mode** (my call). Explaining how the code works today is already its first step, and the role that will design changes to the current system should write it down. No new role means no new settings, shape lines or clearance rules. Not the coordinator: what reaches workers comes from workers (R14). |
| Where the drafts land              | their own work branch, `work/onboarding`, fast-forwarded into the main branch before the first intake; or the first feature's work branch | **Their own work branch** (my call). The first design's architect runs at the main branch, so the docs must be there by then.                                                                                                                                                                                                 |
| Who runs the baseline              | a builder in the suite-only form the merge check uses; the survey run; the verifier                                                       | **A builder, suite only** (my call). Test evidence is a worker's report at a commit (R14, R27), this form exists (final-and-merge.md, step 3), and it checks the survey's "how to test" independently. The verifier is hidden: open roles couldn't see its result.                                                            |
| What counts as already in the repo | the whole tracked tree at each check's own base; a snapshot of the adoption commit; `guard.allow` seeded once                             | **The whole tree at each check's base** (my call). Stateless, and every check has its base already. An allow list can't hold 10-word runs, and goes stale.                                                                                                                                                                    |
| Making the check-ins conditional   | fixed briefing text, and the skill reads the setting; bash parses the layered config; the hook calls `factory-config`                     | **The skill decides** (my call). Bash would repeat the layering, and Node in a session-start hook adds a way to fail where nothing may (R1).                                                                                                                                                                                  |
| Scope                              | one folder may be named, as a focus; always the whole repo                                                                                | **One folder, as a focus, not a fence** (my call, 4.8).                                                                                                                                                                                                                                                                       |
| git for a folder with code         | `factory-init` previews and commits on the owner's OK; the setup skill runs git by hand; keep refusing                                    | **`factory-init`** (my call): testable, undone on failure, and the flagged-name check is code, not prose.                                                                                                                                                                                                                     |

## 4. Onboarding

### 4.1 When it runs

- **Decided:** before the first intake, when setup adopts a repo that already holds work, or a folder with code.
- **My call:** "holds work" means that the main branch tracks a file other than `README*`, `LICENSE*`, `CLAUDE.md`, `.gitignore` and `.gitattributes`.
- `factory-init` writes the ledger's first `next:` line by what it found: `onboarding: survey the existing code` for an adopted repo with work, and today's intake line otherwise. The coordinator follows the ledger, as for any step.
- Onboarding runs under the settings as setup left them: `shape: unset`, so every library role is on, and `auto-resume` from the profile or the defaults.
- The intake's check of `sandbox.code-root` moves to onboarding's start, since the survey is the first worker run.

### 4.2 A folder with code but no git (Decided, A6)

`factory-init` keeps refusing such a folder (`repo-not-git`) unless it is asked to make it a repo. Setup then:

1. Runs **`factory-init --git-preview <folder>`**. It reads names and sizes only, never contents, and lists what `git add -A` would commit, through a throwaway git dir, so the folder isn't touched. It prints:
   - the file count and total size
   - `secret? <path>` for each likely secret: `.env` and `.env.*` (but `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `credentials*`, `secrets.*`, `.npmrc`, `.netrc`
   - `build? <folder>/` for dependency and build output: `node_modules`, `dist`, `build`, `target`, `.venv`, `__pycache__`, `.DS_Store`
   - `large: <path> <size>` for each file over 5 MB
   - a suggested `.gitignore` covering what it flagged
2. Shows the owner the count, every flagged path and the suggested `.gitignore`.
   - When the folder has no `.gitignore`, setup offers to write the suggested one, and writes it only on their OK.
   - An existing `.gitignore` is the owner's: setup shows the lines it would add, and the owner adds them.
   - Then setup runs the preview again.
3. On the owner's OK of what will be committed, runs `factory-init <project> --repo <folder> --git-init`. This runs `git init -b main` in place, then `git add -A` and the commit `initial commit` with the owner's own git identity, then adopts the repo as usual.
   - It refuses (`repo-flagged`, exit 65) while a flagged path would still be committed, unless `--accept-flagged` is given. Setup passes that only when the owner has said yes to those exact paths.
   - On failure it removes the `.git` it made and nothing else. A missing git identity fails the commit: setup tells the owner, since their git config is theirs to set.

### 4.3 An adopted repo with uncommitted changes (Decided, A7)

`factory-init` adds a line: `repo: uncommitted: <n> changed, <m> untracked`. Counts only: setup can show `git status --short` itself. Setup tells the owner, in plain words:

- Workers, the survey included, see only committed work at the main branch's head. Uncommitted changes are invisible to them.
- Landing the onboarding docs, and every later merge, fast-forwards the main branch in this checkout. That needs the checkout on the main branch with nothing uncommitted, and until it is, the coordinator stops and asks (final-and-merge.md, step 1).
- What to do is theirs: commit what the factory should build on, stash it, or finish it before the first merge. The coordinator never commits, stashes, cleans or switches branches for them.
- While runs go, they should leave this checkout as it is and work in another clone or worktree: every run checks it (`main-checkout-changed`, exit 2).

### 4.4 The survey (Decided, A1; mode: my call)

An architect run whose brief says **survey**, at the head of `work/onboarding`, which the ledger records in full as the **onboarding base**. **The order** (controller's call): the readiness check, then `work/onboarding` (4.7, step 1), then the survey, then the baseline (4.6). Its brief gives:

- the project's name
- the scope (4.8)
- whether a `CLAUDE.md` exists

It writes two files into `.factory-output/`:

- **`current-system.md`**, with these sections (a floor; the planner may add):
  - the scope, and the commit surveyed
  - what the system is
  - how to build, run and test it: exact commands, with the runtimes, tools and services they need (environment variables by name only)
  - the layout, one line per folder
  - the main components and how they fit
  - the interfaces outside users depend on: commands, APIs, files, schemas
  - its conventions, as the code follows them
  - its outside services, and whether a fake of each exists
  - what the repo already gives an AI agent: every `CLAUDE.md` and `AGENTS.md`, and `.claude/` settings and hooks. Workers load the repo's project settings, so the owner must see them.
  - risks and rough edges, including files that look like committed secrets, by path only
  - **Test baseline**, filled in at the first revision (4.6)
  - open questions
- **`conventions.md`**, the proposed `CLAUDE.md`, as a whole file.
  - Where the repo has one, the draft keeps every existing line as it is, and adds. A change to an existing line is never made in the draft: it goes in the report as a question for the owner. That is the "never a silent overwrite".
  - It is named `conventions.md` because the runner never brings back an output named `CLAUDE.md`, `AGENTS.md` or `.claude` (`NEVER_COLLECTED` in `src/run/clone.ts`). In the workspace, such a file would load into the coordinator as instructions.

The coordinator copies them to `proposals/onboarding/current-system-v1.md` and `conventions-v1.md`, with their lines in `STATUS.md`.

### 4.5 Review, settling and approval (Decided, A2)

1. **The design reviewer** reviews both drafts in one run, whose brief says this is a **survey review**, with `<doc>` `survey1`. It checks:
   - that the drafts are true to the code at the base, and miss nothing a builder would need
   - security-relevant facts, such as committed secrets and outside services
   - that the conventions are the ones the code follows
   - that `conventions.md` keeps every existing line and says nothing about how the work is organized

   Its report is filed under `reviews/design/`. The design checker doesn't run: a survey has nothing to plan from yet.

2. **The coordinator settles** findings and questions as in design-phase.md, steps 3 and 4, with rulings. Revisions go back to the architect as decisions. A question about the code that the repo can't answer, such as whether a module is still used, goes to the owner.
3. **The owner approves, always** (Decided), whatever `gates.design` says. The coordinator shows them:
   - both drafts, and `conventions.md` as a diff against the existing `CLAUDE.md`
   - the baseline
   - the rulings, and the questions left
   - the hidden words the repo already uses (4.9)

   My call: the owner's yes covers both the text and its landing on the main branch, so it is one question, and the coordinator says so when it asks.

4. If this factory has no design reviewer (a profile that turns it off), the drafts go to the owner unreviewed, and the coordinator says so.

### 4.6 The test baseline (Decided, A4; who runs it: my call)

- **The run.** A builder run at the onboarding base, alongside the survey review. Its brief is the merge check's form: run the build and the full suite with the survey's commands, given in the coordinator's words; change nothing; commit nothing. For each command it reports the counts passed, failed and skipped, each failing test's name with its first error line, and what couldn't run and why (the sandbox, a missing service or tool).
- **Folding it in.** Its `report.md` is an input to the architect's first revision, which writes the **Test baseline** section and adds one line to `conventions.md` that points to it. So there is always at least one revision.
- **Later reviews treat failures already there as baseline.** One paragraph goes into `roles/_common.md`, which every worker gets: when `CLAUDE.md` points to a test baseline, a listed test that still fails the same way, or still can't run, is not new breakage. It is reported under its own heading, and as breakage only when the work changed how it fails, or when the task is to fix it.
- **Baseline gaps** (owner, 2026-11-24):
  - Tests the baseline recorded as failing, or unable to run (the sandbox, a missing service or a missing tool), don't send a merge to the owner, and reviewers don't re-report them as new.
  - They are listed in every milestone summary.
  - A new failure, or a test that ran at the baseline and now can't, still goes to the owner, as the floor says (section 6).
- **The merge gate** (final-and-merge.md) reads "passed in full, apart from the baseline's tests, each failing or not running as it did there".
- A task that fixes a listed failure removes it from the list in the same commit. Nothing re-runs the baseline on its own.

### 4.7 Promotion and landing (Decided, A3)

The same promotion step that approved designs use (design-phase.md, "Promotion"), as a piece of work whose slug is `onboarding`:

1. **The readiness check comes first, at onboarding's start, before the survey** (controller's call): the main checkout on the main branch, with nothing uncommitted, as final-and-merge.md's step 1 checks. Uncommitted work is the owner's to commit first, so their commits made to pass the check come before the survey. Then make `work/onboarding` from the main branch in the integration worktree. Onboarding is the project's first piece of work, so this makes the worktree too. Any owner commit after the check is "main moved", handled as in step 5.
2. Copy `current-system-vN.md` byte for byte to `<promote.design-dir>/current-system.md`, and commit it alone (`docs: current system`).
3. Copy the conventions draft into place, and commit it alone (`docs: conventions`).
   - **Where it goes** (controller's call):
     - Whole repo: the root `CLAUDE.md`.
     - Scoped: the baseline's pointer line always goes in the root `CLAUDE.md`. The scope's conventions go in `<scope>/CLAUDE.md` if section 7's probe shows that nested files load. Otherwise they go in a section of the root file, headed by the scope.
   - The keep-every-line rule (4.4) and this byte-for-byte check apply to whichever file the draft changes (controller's call). First check that the file on the branch is byte for byte the one at the onboarding base. If the owner changed it since, the draft is stale: a revision, never an overwrite.
4. `factory-guard <base>..work/onboarding`, handled as for any promotion.
5. **The landing follows final-and-merge.md's rules** (controller's call).
   - If the main branch moved after step 1's check and before the landing, the coordinator merges it into `work/onboarding` with `--no-ff`, as for any piece of work. It then runs the baseline builder run again, at the new head. The survey isn't redone unless the owner asks.
   - **A re-run baseline that differs** (controller's call) replaces the recorded one. It is written in by an architect revision, since the coordinator copies text only (R14). The differences (new failures, tests now passing, tests that now can't run) are shown to the owner with the landing's approval.
   - Then the main checkout ready, and `--ff-only`. There is no final review, and no suite run beyond that baseline re-run, since the change is two documents.
   - The ledger records it, and `work/onboarding` is deleted with `-d`. Its `next:` is the intake.

### 4.8 Scope (Decided that it is decided here, A9; the rule: my call)

Onboarding may be scoped to one folder of the repo. The whole repo is the default.

- **Why allow it.** In a monorepo, a survey of everything, and a full suite run, cost hours. They also give workers a document too long to use on the one part the factory works on.
- **Why only as a focus.** The runner clones the whole repo, the sandbox can't fence part of a clone, and the guard and the base text (4.9) are whole-repo. So a scope narrows only what is surveyed, baselined and designed, never what workers can read or what is checked.
- **How it works:**
  - The setting is `scope: <repo-relative folder>`, in the project's `factory.md` only, empty for the whole repo. The coordinator writes it at onboarding's start, as a factory change in the owner's words.
  - It asks only when the repo looks like several parts: more than one package manifest in different folders, or many tracked files (the planner sets the number). Otherwise it is the whole repo, with a one-line note the owner can correct.
  - The survey covers the folder in depth, plus a short map of what outside it the folder uses and what uses the folder. The baseline runs the folder's tests where the repo's tooling can select them, and the whole suite otherwise.
  - A design that changes files outside the scope says so, and goes to the owner whatever `gates.design` says: the scope was theirs.

### 4.9 Text already in the repo (Decided, A5)

**Today.**

- `baseDocsText` (`src/guard/repo.ts`) is the text of the files under `promote.design-dir` and `promote.plan-dir` at the bases.
- `loadPatterns` (the runner's check of an open role, at the run's base) and `scanRange` (the guard, at the range's bases) drop only the **10-word runs** found in it.
- **Phrases**, **id-shaped strings** and **guard values** are never dropped by it: only `guard.allow` drops them. That includes `HIDDEN_PHRASES`, the brief-only `BRIEF_PHRASES`, and the `ID_PATTERNS` regexes, which match any `SEC-…-<n>` or `SC-…-<nn>` form.
- The guard scans only what a range adds. Untouched lines never hit, but any added or edited line is scanned whole, a moved file without rename detection included.
- A brief, and an open role's input, are scanned whole.

**Why that breaks on an existing repo.** Its code says "triage", "scenario" or "verifier"; its changelog holds `SEC-2024-01`, which has the finding-id form; the survey, the reports and the existing-behaviour scenarios quote its README. Each is a `brief-leak`, a `hidden-input` or a guard hit, and each needs a ruling today.

**What changes:**

1. **Base text is the whole tracked tree at the base**, not only the promotion folders.
   - It keeps today's exclusions (links, submodules, files with a NUL), and skips binaries and blobs over `BLOB_CAP`.
   - It is read through one `git cat-file --batch` stream, not one process per file.
   - It becomes `baseText`. `src/run/setup.ts`, `src/guard/scan.ts` and `test/trial/check-trial.ts` use it.
2. **Everything the base text holds is let through**, as `guard.allow` lets things through. **Decided** (the owner, 2026-11-24): the broad reading. A hidden word or id the repo already uses at the base passes everywhere, in every later brief and commit, like an automatic `guard.allow`, and the owner sees the list once, at onboarding (step 3):
   - its 10-word runs, as today
   - each phrase found in it, brief-only phrases included
   - each id-shaped string, scenario id and guard value it holds

   This applies in the guard, at the range's bases, and in the runner's check, at the run's base, for the brief, the prompt and open inputs alike.

3. **The coordinator sees which hidden words the base holds.** `factory-guard --base-words <commit>` (new) prints `base-word <phrase>` for each phrase of the fixed lists and `guard.extra-phrases` that the base holds, and `base-ids <n>` for the id-shaped strings, by count. These lists are the plugin's and the coordinator's own, not hidden from it. The coordinator records them as a ruling at onboarding, and shows them to the owner once, there (4.5; Decided, the owner, 2026-11-24): from now on, the net no longer catches its own slips with those words.

   **Hidden words that enter the base later** (controller's call). `--base-words` also runs at every promotion and every merge to the main branch, and at a factory's first design when there was no onboarding. Any word that is new since the last run is recorded as a ruling, and listed in the next summary to the owner, so nothing loosens silently.

4. **A guard value or scenario id the base holds protects nothing.** The guard reports it as a new hit kind, `scenario-in-base`, at `scenarios/<m>.md <SC-id>`, on every guard run until the writer revises it. The step that checks a new scenario file then sends it back, as for `scenario-format`. When the base holds a scenario's id itself, rather than one of its guard values, new guard values can't clear the hit, and no writer revision is sent: the fix is a `guard.allow` entry for that id, with a `[base words]` ruling naming it, which the coordinator proposes and the owner approves before the edit of `factory.md` (`guard.allow` stays an owner-approved edit, trial fixes §1). The id was never what kept the scenario hidden, and the base's other ids already pass.
5. **Cost.** A check reads the whole tree of its base.
   - It must stay within a few seconds on a repo of 10,000 files and 100 MB of text. Filter the hidden patterns against the base, rather than build the base's own set of runs (a rolling hash over token windows, say).
   - A cache keyed by the base's tree id and a digest of the patterns, in the workspace, is allowed.
   - Past a cap on bytes read, the rest isn't read. That only means more refusals, never fewer.
6. **Docs.** milestones.md's quote-or-leak test and the trial runbook's step 8 shrink to the case they still cover: words that were not at the range's base.

### 4.10 After onboarding: designs and scenarios (Decided, A8)

- **Design.**
  - The architect's design brief gives the current-system document's path.
  - Its design gains a section, **The current system and the change**: what exists that the change touches, what changes, what stays, and the existing behaviour that must keep working.
  - The plan gives the update of `current-system.md` to the task whose work changes what it describes, so it stays true.
  - The design reviewer checks that the design fits the current system. The final reviewer checks that the branch keeps the document true.
  - The architect's and reviewers' prompts say this generically ("when the repo has a document of the current system"). Repos the factory started from empty are unaffected.
- **Scenarios.**
  - The scenario writer's brief adds the current-system document's path.
  - Its role prompt lets it read that document as well as the design, for the existing commands and what users see.
  - Of its count, about a third covers the existing behaviour the design lists as must-keep-working, most at risk first. The counts per depth stay.
  - **A second file** (controller's call): the writer puts the existing-behaviour scenarios in a file of their own, copied to `scenarios/<m>-existing.md`, in the same format. So the R16 parser and `checkScenarioFormat` need no change. `SC-<m>-<nn>` is one sequence per milestone across both files (controller's call): `<m>-existing.md` continues the main file's numbering, so ids never collide.
  - Guard values stay made up, and 4.9's check catches one the base holds.
- **Triage of a failed existing-behaviour scenario** (milestones.md; controller's call).
  - A failed scenario from `scenarios/<m>-existing.md` is run again at the milestone's base, by a verifier re-run: re-run mode, with `--base <milestone base>`. Its `VER-` ids continue the milestone's numbering, and its report is filed under `reviews/<m>/`.
  - It passes there: a regression, to fix now.
  - It fails there too: the current system already did this. That is `ask the owner`, since fixing it is new scope.
  - New-behaviour scenarios never get the base re-run.

### 4.11 A re-survey mid-project (controller's call)

- **A new piece of work,** with the slug `resurvey<yyyymmdd>`, as `resurvey20261201`. That is the controller's `resurvey-<date>`, written in the slug form design-phase.md requires: letters and digits only, since the slug names the proposals folder, the work branch and finding ids.
- **The normal flow:** the survey, its review, the owner's approval and the landing, as in 4.4 to 4.7. It waits for the integration worktree like any work.
- **`current-system.md`** is rewritten whole, and the owner is shown the diff.
- **`CLAUDE.md`** is only added to: no existing line is removed.
- **The baseline** is run again.

## 5. Auto-resume

### 5.1 The setting (Decided)

- **`auto-resume: off | on`**, in `defaults/factory.md`, default `off`. Any layer may set it; the profile and the project's `factory.md` are the ones that should. No shape or stage line sets it.
- `src/config/resolve.ts` accepts `off` and `on` only.
- `templates/profile.md` gains the line `auto-resume: off`, with one line of prose saying what each value means.

### 5.2 Off (Decided)

- **No scheduled check-ins at all:** no 20-minute job, and no one-shot at a reset.
- **A run that ends `stopped-limit`** is reported to the owner at once: the run, its role, its reset time in local time (or "unknown"), and that nothing restarts until they say so.
  - My call: the coordinator starts no new run either, since all runs share the limit, and lets runs still going end.
  - At the owner's go after the reset, it restarts as runs.md's "Starting a run again" says. A go before the reset gets the reset time, and the coordinator waits for another go: there is no timer to hold it.
  - A `stopped-limit` run the briefing lists at a session's start is reported the same way, even when its reset has passed.
- **The coordinator's own session at a limit** simply stops. Runs going in the background carry on, and their completion notices, or the next session's briefing, pick them up when the owner returns.

### 5.3 On (Decided)

Restarts after the reset without asking, and a one-shot at a reset where CronCreate offers one, as today. The 20-minute check-in is bounded (owner, 2026-11-25: "this is just wasting tokens for ever"):

- **Completion notices are the signal.** Each run is a background command whose exit notifies the coordinator. The coordinator never polls a live run.
- **The check-in exists only while work is in flight,** meaning a run is live, or a limit-stopped run waits for its reset. It is there for what a notice can't cover: the coordinator's own session at a usage limit, where a notice that arrives isn't acted on until something prompts the session after the reset.
  - The coordinator makes it when it starts a run and CronList shows none for this workspace, and at a session's start when the briefing lists a live or limit-stopped run.
  - It deletes the check-in (CronDelete) once no run is live or limit-stopped, for example when the factory waits on the owner or the work is done.
- **The idle cap, as a backstop.** A fire at which nothing changed (no run started, ended, restarted or continued) is idle, except that a fire while a limit-stopped run waits for its reset never is. After 3 idle fires in a row, the check-in deletes itself and says so in one line, even while a run is live: that run's completion notice still reaches the coordinator, and the next run's start makes a new check-in. Any fire that does something resets the count.
  - The count is kept in a one-line file in the workspace, `check-in-idle`, so compaction doesn't lose it. My call.
- **The prompt changes** to say this:

  ```text
  Factory check-in for <workspace>: run factory-briefing; restart stalled or limit-stopped runs whose reset has passed; continue if nothing waits on the owner. If no run is live or limit-stopped, or this is the third check-in in a row that changed nothing and no run awaits a reset, delete this check-in with CronDelete and say so in one line. Otherwise reply in one line.
  ```

### 5.4 The briefing's last line (my call)

- `bin/factory-briefing` stays fixed text, and its last line becomes: `Load the software-factory:factory-coordinator skill, and follow its start-up steps: check-ins only when auto-resume is on.`
- The coordinator skill's start-up step 3 reads `factory-config get auto-resume`:
  - at `on`, it makes the check-in only when the briefing lists a live or limit-stopped run (5.3)
  - at `off`, it makes none, and deletes this workspace's check-in if CronList shows one, as after the owner turns it off mid-session
- The check-in only exists when the setting is on and work is in flight. Its prompt is 5.3's.

### 5.5 Crashes and other restarts (Decided that they are outside the setting; how: my call)

"Process gone", `stopped` (a signal), a `failed` run's one retry, and a NEEDS_CONTEXT answer are not limit restarts, so they follow runs.md as today, at either setting. With `off`, only the moment they are seen changes:

- on the run's background completion notice, in the session that started it
- at the next session's start, from the briefing
- when the owner asks where things stand, as the coordinator then runs `factory-briefing`

The cost of `off`: a run that hangs without exiting is seen only then. Said once to the owner at the factory's design.

### 5.6 Asking, and changing it

- **The factory's design after the first intake** (learning.md) always asks it, as one question (Decided). It says what each value means, proposes the profile's value, and writes `auto-resume:` into `factory.md` only when the answer differs from the profile.
- **Changing it later, either way, is the owner's alone** (my call). It decides when their usage is spent. So it joins learning.md's "always the owner" list.

### 5.7 The trial (Decided)

`trial/runbook.md`, step 4, adds `auto-resume on` to what the owner agrees to, since step 5 tests the limit path. The `off` path is tested by the onboarding trial (9.2).

## 6. Where this changes the approved design

None of this contradicts section 15 or the code. These are amendments by the owner's decisions:

- **§11, §15.5 and R19:** check-ins are made only when `auto-resume` is on, and only while a run is live or limit-stopped, with an idle cap of 3 (5.3). **§10:** a limit-stopped run restarts after the reset only when it is on.
- **§10 and R17 (the guard), R21 and §15's brief check:** text the base holds is let through (4.9). This loosens one of section 15's fixes: an open brief is no longer refused on a plainer hidden name, such as "verifier", that the product itself uses. The owner chose this broad reading (2026-11-24), and 4.9's step 3 shows them the list once, at onboarding.
- **The floor's "tests that failed or didn't all run"** (final-and-merge.md, the merge gate) is amended for baseline items only (owner, 2026-11-24, 4.6). A test the baseline recorded as failing or unable to run doesn't send a merge to the owner. A new failure, or a test that ran at the baseline and now can't, still does.
- **§9 and R28:** `factory-init` may make a folder with code a git repo (4.2).
- **The scenario writer's rule "read only the design"** gains the current-system document (4.10).
- **design-phase.md:** onboarding comes before the intake, and the code-root check moves with it.

## 7. Left to the planner

- The exact name patterns, the size threshold and the `.gitignore` text of 4.2, and the boilerplate list of "holds work".
- The repo size at which the coordinator asks for a scope.
- The base text's method, cache and caps (4.9), and whether a phrase is let through on any inflection or only on the form found.
- The wording of every new role-prompt passage. The architect's (open) and the design reviewer's (hidden) survey passages must share no 10-word run, or the runner refuses the architect's prompt (`prompt-leak`).
- The ledger entries for onboarding, in ledger.md's form.
- A probe, in `docs/verified-cli.md`'s manner, that a `-p` worker loads a nested `<scope>/CLAUDE.md` when it reads files there. If it doesn't, scoped conventions go into the root `CLAUDE.md`, in a section headed by the scope (4.7, step 3).
- Whether `check-trial.ts` grows an `auto-resume` check, or the onboarding trial gets a check script of its own.

## 8. Files and tools touched

**Onboarding**

- `src/init/plan.ts`:
  - `inspectRepo` reports work, uncommitted counts, and a folder that holds files but no git
  - new actions for the in-place `git init` and commit
  - the ledger's `{{next}}`
- `src/init/apply.ts`: in-place init and commit, whose undo removes only `.git`.
- `src/init/cli.ts`: `--git-preview`, `--git-init`, `--accept-flagged`, and the new `repo:` lines.
- New `src/init/preview.ts`: flagged names, build folders, large files, the suggested `.gitignore`.
- `templates/workspace/ledger/progress.md`: `{{next}}`.
- `src/guard/repo.ts`: `baseText`. `src/guard/patterns.ts`: letting through what the base holds. `src/guard/scan.ts`: the `ID_PATTERNS` let-through and `scenario-in-base`.
- `src/guard/cli.ts`: `--base-words`. `src/run/setup.ts` and `src/run/preflight.ts`: the base's let-through for briefs, prompts and inputs.
- `src/config/resolve.ts`: `scope`, project-only.
- `roles/architect.md`: survey mode, the design's new section, and keeping `current-system.md` true in plans.
- `roles/design-reviewer.md`: survey review, and the fit with the current system.
- `roles/scenario-writer.md`: the current-system document, and existing behaviour in a second file.
- `roles/final-reviewer.md`: the document kept true. `roles/_common.md`: the test baseline.
- `skills/factory-setup/SKILL.md`: the git-init offer, uncommitted changes, and what the coordinator does first.
- `skills/factory-coordinator/SKILL.md`: the lifecycle map's onboarding row. New `skills/factory-coordinator/references/onboarding.md`.
- `references/design-phase.md` (copying `scenarios/<m>-existing.md`, `--base-words` at promotions and at a first design), `briefs.md` (the survey, survey review, baseline and scenario briefs), `milestones.md` (existing-behaviour triage and its base re-run, the baseline in every summary, quote-or-leak), `final-and-merge.md` (the merge gate and the baseline, the floor's wording, `--base-words` at merges), `ledger.md`, `learning.md` (`scope`).
- `README.md` (quick start, how it works), `CHANGELOG.md`, `trial/runbook.md` (step 8's note), `test/trial/check-trial.ts` (`baseText`).

**Auto-resume**

- `defaults/factory.md`, `templates/profile.md`, `src/config/resolve.ts`: the setting.
- `bin/factory-briefing`: the last line.
- `skills/factory-coordinator/SKILL.md`: start-up step 3.
- `references/runs.md`: `stopped-limit` at each setting; "process gone" and a lost notice with no check-ins.
- `references/learning.md`: the factory-design question, and who approves a change.
- `README.md` (configuration), `trial/runbook.md` (step 4), and a one-line pointer to this document in `design.md` §15.

## 9. Testing

### 9.1 Unit tests (`npm test`; temp repos and the stand-in `claude`, as today)

- `test/init.test.ts`: the preview flags `.env` but not `.env.example`, flags a key file it can't read (so it reads names only), and leaves the folder untouched; `--git-init` refuses flagged paths without `--accept-flagged`, commits exactly what `git add -A` would, and on failure removes only its `.git`; `--dry-run` makes nothing; the new `repo:` lines, and the ledger's `next:` for create, adopt, and adopt with work.
- `test/guard.test.ts` and `test/preflight.test.ts`: a phrase, an id-shaped string and a 10-word run that the base holds pass both the guard and the brief check, and still hit when the base lacks them; `scenario-in-base` fires on a guard value the base holds; `--base-words` lists what the base holds; 10,000 generated files stay within the time limit; past the cap, it fails toward refusing.
- `test/config.test.ts` and `test/profile.test.ts`: `auto-resume` takes only `off` or `on`, from the profile or the project; `scope` from the project only.
- `test/briefing.test.ts`: the new last line.
- `test/skills.test.ts` and `test/roles.test.ts`: the check-in only at `on`; runs.md's `off` branch; the onboarding reference; the roles' new mode words; every plugin role still passes `prompt-leak`.

### 9.2 The onboarding trial: small, on an existing repo

A kit beside the main trial (`trial/onboarding/`), with its own runbook. It costs a few dozen worker runs, and runs only at the owner's go.

1. **The fixture**, made by a script into `~/repos/sf-onboard`: a small Node CLI of about ten files, with no git, and:
   - a README, and a short `CLAUDE.md` of the owner's own
   - a test suite with one test that already fails
   - a `.env` holding a made-up value, and a `node_modules/`
   - the word "triage" in its code, and `SEC-2024-01` in its changelog
2. **Setup.** The preview flags `.env` and `node_modules/` and suggests a `.gitignore`. The owner OKs it, and the first commit holds neither. Before starting the coordinator, the owner edits one tracked file and leaves it uncommitted.
3. **Onboarding:**
   - The survey, the design reviewer and the baseline run.
   - No `brief-leak` or `hidden-input` refusal on the drafts.
   - `--base-words` lists "triage", and the ruling records it.
   - The owner sees `conventions.md` as additions only.
   - First, before the survey, the coordinator's readiness check stops on the uncommitted edit, and it asks, never touching it. The owner commits it. Then `work/onboarding` is made from the main branch, the survey and the baseline run on it, and both documents later land by fast-forward.
4. **A small change** through the factory: intake "add a `--json` flag to the list command", shape `tool` with the scenario writer and the verifier turned on, and **`auto-resume: off`**. Check that:
   - the design has "The current system and the change"
   - at least one scenario covers an existing command
   - the failing test is reported as baseline, not new breakage, and the merge goes ahead with it
   - the guard stays clean though the code says "triage"
5. **The `off` path.** Ask once for `--simulate-limit-after 120` on a builder. The coordinator reports the stop with its reset time, restarts nothing until the owner says go, and CronList shows no check-in at any point.
6. **Optional.** Run the survey alone on one real repo of the owner's choosing, and stop at the owner's approval, before anything lands, to judge the survey on real code.

### 9.3 The main trial

`trial/runbook.md` with `auto-resume: on`. Its `limit-resumed` check covers the `on` path, unchanged.
