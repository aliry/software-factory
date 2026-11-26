# Onboarding and Auto-Resume Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The factory onboards an existing codebase (a survey, an owner-approved current-system document and `CLAUDE.md`, a recorded test baseline) before the first intake, lets through text the repo already holds, and makes its check-ins and limit restarts a setting, `auto-resume`, off by default. From the first trial, it also lets a review's quotes of its own inputs through the guard, and sizes each design and plan to the project (milestone 7).

**Architecture:**
- `factory-init` learns to tell a repo with work from one without, to count uncommitted changes, and to make a folder with code a repo, after a names-only preview.
- The guard and the runner read the whole tracked tree at their base, in one `git cat-file --batch` stream, and let through every hidden word, id and 10-word run it already holds.
- The architect gains a survey mode and the design reviewer a survey review; a builder records the test baseline. A new coordinator reference runs onboarding to a fast-forward landing.
- `auto-resume` is one more layered setting: the coordinator's start-up step reads it before making any check-in.
- Each run keeps a copy of its inputs, and the guard drops a filed report's 10-word runs found in its own run's copy. `size` fills the budgets of a design, a plan and their review rounds, which the architect writes to, the coordinator holds with one cut, and the design reviewer judges.

**Tech Stack:**
- Node ≥ 26.3 running TypeScript by type stripping: strict ESM, no build step, no runtime dependencies, `node:test`.
- bash 3.2 for `bin/factory-briefing`; git ≥ 2.40; macOS `sandbox-exec`.
- Claude Code CLI 2.1.330, for Task 13's probe only.

**Spec:** `docs/design/2026-11-24-onboarding-and-auto-resume.md`. It amends `docs/design/design.md` and the rulings of `docs/design/plan.md` (R1–R31), which this plan's conventions follow. "Spec 4.9" below means that section. Where this plan decides what the spec leaves open, a ruling below says so. Milestone 7 builds `docs/design/2026-11-25-trial-fixes.md`, approved for the same build; "trial fixes §1" and "§2" below mean its sections.

## Global Constraints

**Where to work**
- Work only in this worktree, on branch `followup`. Never touch `~/repos/software-factory` itself: its checkout is the live plugin of a running trial.

**Platform and code** (as `docs/design/plan.md`)
- macOS only. Node ≥ 26.3. TypeScript is strict ESM with erasable syntax only (no `enum`, `namespace` or parameter properties). Relative imports end in `.ts`, and type-only imports are written `import type`. No `any`.
- No runtime dependencies, and no new dev dependency.
- Each CLI parses its flags with `util.parseArgs` (`strict: true`, `allowPositionals: true`) and exports its parser. A usage error prints the usage and exits 64; a refusal exits 65 with a code; a git failure in the guard exits 70.
- Tool output carries ids, codes, counts, names and sizes, never file contents, brief, report or scenario text.

**Tests**
- `npm test` and `npm run typecheck` pass at the end of every task.
- Tests use temp folders and temp git repos only, with `HOME` set to a temp folder and the fake `claude` first on `PATH`. They never run the real `claude`, never push, and never touch the owner's real `~/.claude`, `~/factories`, `~/.factory-worktrees` or `~/.config`. The one exception is Task 13's probe, which runs the real `claude` for about four turns.
- Fixtures are synthetic: made-up names, values and secrets.

**Prose tasks** (Tasks 2, 10–12, 14–17, 21 and 22, as `docs/design/plan.md`'s milestone 6)
- Each adds its anchors to `test/skills.test.ts` (or `test/roles.test.ts` for role files) first. They are required headings and phrases, links that resolve, and command examples that parse. The anchors fail until the prose is written.
- A content list says what the prose must say, not its wording. Anchors are exact.
- Every `factory-*` command in a fenced block of `skills/`, `roles/`, `trial/` or the README parses, with `SAMPLES` in `test/skills.test.ts` standing in for placeholders.
- Prompts and docs use they/them for people, and hold no terms-of-service talk.

**Role prompts**
- `_common.md` and every open role file (`architect.md` here) never match `HIDDEN_WORDS` in `test/roles.test.ts`: no "owner", "scenario", "verifier", "workspace", "hidden", "proposals", "triage" and the rest. They hold no `HIDDEN_PHRASES` or `BRIEF_PHRASES` either, such as "design review" or "final review".
- No hidden prompt names another hidden role. No prompt asks a person.
- The architect's survey passage and the design reviewer's survey-review passage share no 10-word run, or the runner refuses the architect's prompt (`prompt-leak`). `test/dry-run.test.ts` checks every open prompt this way. The architect's length passage and the design reviewer's budget passage (Task 21) share none either.

**Values from the spec**
- `auto-resume: off | on`, in `defaults/factory.md`, default `off`.
- `scope: <repo-relative folder>`, in the project's `factory.md` only, empty for the whole repo.
- The ledger's first `next:` is `onboarding: survey the existing code` for an adopted repo with work, and `intake with the owner, then design this factory` otherwise.
- `repo: uncommitted: <n> changed, <m> untracked` (counts only).
- `factory-init --git-preview <folder>` reads names and sizes only, through a throwaway git dir. It prints `secret? <path>`, `build? <folder>/`, `large: <path> <size>` and a suggested `.gitignore`.
- `factory-init <project> --repo <folder> --git-init`:
  - runs `git init -b main`, `git add -A`, and the commit `initial commit` as the owner
  - refuses `repo-flagged` (65) unless `--accept-flagged`
  - on failure, removes the `.git` it made and nothing else
- `factory-guard --base-words <commit>` prints `base-word <phrase>` and `base-ids <n>`.
- The hit kind `scenario-in-base`, at `scenarios/<m>.md <SC-id>`.
- The briefing's last line: `Load the software-factory:factory-coordinator skill, and follow its start-up steps: check-ins only when auto-resume is on.`
- Onboarding's slug is `onboarding`, on `work/onboarding`. Its drafts are `proposals/onboarding/current-system-v1.md` and `conventions-v1.md`, its commits `docs: current system` and `docs: conventions`, and its review's `<doc>` is `survey1`. A re-survey's slug is `resurvey<yyyymmdd>`.
- Existing-behaviour scenarios go in `scenarios/<m>-existing.md`, whose `SC-<m>-<nn>` ids continue the main file's.
- The base text is the whole tracked tree at the base:
  - links, submodules, files holding a NUL and blobs over `BLOB_CAP` are left out
  - it is read through one `git cat-file --batch` stream
  - a check stays within a few seconds on 10,000 files and 100 MB of text
  - past a cap on bytes read, the rest isn't read
- One factory per repo.
- Trial fixes:
  - A run's inputs are kept in `runs/<id>/input/`.
  - `size: small | medium | large`, project-only, with no default.
  - By size, small | medium | large: `budget.design-lines` 300 | 800 | 2000, `budget.plan-lines` 400 | 1200 | 2500, `budget.review-rounds` 1 | 2 | 3.
  - The cut's brief says "revise", gives the budget, and says `keep every decision, drop the rest`.

## Planner's rulings

Rulings continue `docs/design/plan.md`'s numbering. The format is `Ruling: <what> — <why> — <cost if wrong>`.

- R32. Ruling: An adopted repo "holds work" when its current branch tracks a file other than top-level boilerplate: `README*`, `LICENSE*`, `CLAUDE.md`, `.gitignore` and `.gitattributes`, matched ignoring case. A file in any subfolder is work, `docs/README.md` included. A branch with no commits holds none. For `--git-init`, the same test runs on what the first commit will hold. — This is spec 4.1's list, at the top level, where boilerplate lives. — If wrong, a repo of docs only gets a survey it didn't need: a few runs.
- R33. Ruling: The preview's patterns, each matched against the file's name, ignoring case:
  - **Secrets:** `.env` and `.env.*`, but not `.env.example`, `.env.sample` or `.env.template`; `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `credentials*`, `secrets.*`, `.npmrc` and `.netrc`.
  - **Build output:** a folder named `node_modules`, `dist`, `build`, `target`, `.venv` or `__pycache__`, listed once at its top-most place, and each `.DS_Store` file.
  - **Large:** a file over 5 MiB (5,242,880 bytes) that isn't under a listed build folder.
  - **A nested git repo** is flagged as well, as `nested-repo? <folder>/`: `git add -A` would commit it as an empty gitlink.

  — These are spec 4.2's lists. The two other common example forms of `.env` are exempt like `.env.example`, and one flag the lists miss is added. — If wrong, the owner accepts a false flag in one answer.
- R34. Ruling: `--accept-flagged` is a plain flag, as spec 4.2 names it. The setup skill runs a fresh preview right before `--git-init`, and passes the flag only when the owner said yes to the flagged list that preview printed. — A digest of the list would only close the seconds between that preview and the commit. — If wrong, a file the owner adds in those seconds is committed, theirs to amend.
- R35. Ruling: The base is read in git's path order, up to 128 MiB of blobs (`BASE_TEXT_CAP`), with no cache. — Spec 4.9 allows a cache but doesn't need one. A check costs a few seconds on 100 MB against a run's minutes, and a cache keyed by a digest of the patterns is one more thing to go stale. — If wrong, a few seconds more per run on a large repo; a cache can be added as 4.9 describes.
- R36. Ruling: A phrase the base holds in any form the scan matches is let through in every form. Those forms are any inflection of its last word, any case, camelCase joins, and wrapping over lines. — The guard treats those forms as one phrase, so the base is read by the scan's own matcher. Spec 7 left the choice open. — If wrong, a form of a word the product already uses passes too.
- R37. Ruling: The base is matched one file at a time, so a phrase or a 10-word run that spans two files isn't held. — Today's docs text joined its files; matching per file can only let less through. — If wrong, a few more refusals at a file boundary.
- R38. Ruling: `test/trial/check-trial.ts` keeps reading only the promotion folders at the main branch's head, through `baseText`'s `paths` option, and leaves the whole tree to `scanRange`, at the range's own base. — The whole tree at the main branch's head holds everything the trial merged. It would let a merged leak through and make `guard-clean` meaningless. — If wrong, the trial's guard check reads less than the coordinator's own runs did.
- R39. Ruling: An open role's prompt is checked against the hidden role files' 10-word runs that the guard's set still holds after `withBase` and `guard.allow`, the intersection with `set.roleShingles`. — Spec 4.9 lets the base through "for the brief, the prompt and open inputs alike". But the prompt's runs come from `hiddenRoleShingles`, which reads no base. — If wrong, an open role file that shares a hidden role file's words passes where the product holds them.
- R40. Ruling: The coordinator asks for a scope when the repo's tracked manifests sit in more than one folder, or it tracks 2,000 files or more. The manifests are `package.json`, `pyproject.toml`, `setup.py`, `Cargo.toml`, `go.mod`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `Gemfile`, `composer.json`, `Package.swift`, `mix.exs` and `*.csproj`. — Spec 4.8 left the number open. Asking costs one question; not asking can cost hours. — If wrong, one question too many on a mid-sized repo.
- R41. Ruling: `auto-resume` follows the rules of an "any layer" key, stage lines included. `scope` is project-only, outside any stage, and empty or repo-relative. — Spec 5.1's "no shape or stage line sets it" describes the defaults, so the resolver needs no special case. — If wrong, a stage line the owner wrote could turn check-ins on.
- R42. Ruling: When the main branch moves before onboarding lands, the merge and the baseline re-run come at the landing (spec 4.7, step 5). An unchanged baseline lands on the owner's earlier yes. A changed one goes back to them with its revision before the fast-forward. — The owner's one yes covered the text they saw, and a new baseline is new text. — If wrong, one more question in the rare case the main branch moves.
- R43. Ruling: `conventions.md` is always the draft of the root `CLAUDE.md`, which always gets the baseline's pointer line.
  - When Task 13 shows that a nested `CLAUDE.md` loads, a scoped survey also writes `conventions-scope.md`, the draft of `<scope>/CLAUDE.md`.
  - Otherwise the scope's conventions are a section of `conventions.md`, headed by the scope's folder.

  — The coordinator copies text only (R14), so it can't add a pointer line to a file the architect didn't draft. — If wrong, a scoped onboarding has one more draft to review.
- R44. Ruling: The onboarding trial has no check script. Its runbook's checks are commands, each with the output that means it passed. — The `on` path's check is `check-trial`'s `limit-resumed`, unchanged. What the `off` path shows, a report and no restart before the owner's go, and no check-in in CronList, is in no file. — If wrong, the owner reads a few outputs by hand.
- R45. Ruling: The changelog gets an `Unreleased` section, and the version stays 0.1.0. — A release is the owner's call. — If wrong, a one-line bump.
- R46. Ruling: The base check's cost is measured as this process's CPU time: at most 5 s for 10,000 files and 100 MB. A loose wall-clock bound of 15 s goes with it. — `npm test` runs files in parallel, so wall time alone is flaky, and `git cat-file` reads 100 MB in well under a second. — If wrong, a slowdown in git's part shows only past the loose bound.
- R47. Ruling: A run's copy of its inputs is `runs/<id>/input/`, beside `output/`. It holds each `--input` by its basename, copied from the clone's `.factory-input/` right after staging and before the worker starts, for every run that has inputs. The brief and the role prompt aren't in it: `brief.md` and `prompt.md` are kept already. Amended by the Task 19 review: it keeps only the inputs an open role could have been handed, as preflight's place check judges them (`openInputs`), so a hidden input such as a scenario or an earlier report is never copied, and a report's quotes of it stay guarded. — Copying what was staged makes the copy exactly what the worker was handed. Every run keeps one, since which reports get filed is the coordinator's choice, not the runner's. A brief is the coordinator's words, not a document handed over, and a hidden role's brief can carry findings. — If wrong, a report quoting its brief still refuses a document holding those words, as today: rephrase.
- R48. Ruling: A report is tied to its run only by a file name starting `r<digits>-` whose `runs/<id>/input/` exists. Its 10-word runs found in that copy are dropped from that report's own shingles, before they join the set. A report with any other name, or whose run kept no copy (an older run, a hand-filed report), adds all its runs, as today. — Dropping per report, before the union, keeps provenance from laundering: a re-review that quotes the earlier report it was given still hits wherever that report holds the words itself. — If wrong, a report filed under another run's id lets through that run's inputs, whose words still hit through their own sets: other reports, scenarios, role files.
- R49. Ruling: `size` is project-only, `small`, `medium` or `large`, with no `unset`: it is absent until the factory's design. The budgets are three keys, `budget.design-lines`, `budget.plan-lines` and `budget.review-rounds`. The defaults' `sizes.<size>.budget.<key>` lines fill each one no line sets, as `autonomy`'s preset fills the gates, and any layer, stage lines included, may set one. With no `size`, nothing is filled: no length step, no budget in a brief, and a cap of two review rounds. — Trial fixes §2's "defaults by size, which any layer may override" is the presets' rule, so one layering rule serves both, and the numbers stay in the defaults, where the owner reads them. A factory designed before this change, and onboarding's survey, which comes before the factory's design, keep today's flow. — If wrong, a size can't be made to beat a profile's budget line, which the design doesn't ask for.
- R50. Ruling: `budget.review-rounds` caps the full reviews of each document, the design and the plan each counted on its own. A round is one full review, one revision of its findings (Minor ones folded in, with no re-review), and one scoped re-review of its Blocker and Major fixes. A Blocker or Major that re-review leaves open starts the next round, a revision then a full review, or, at the last round, goes to the owner. — The plan's review runs "as for the design", and one cap shared by both would leave a small project's plan no round of its own. — If wrong, a plan gets as many rounds as its design where the owner meant fewer.
- R51. Ruling: A document is cut at most once. The first version over its budget, whichever it is, goes back before any check reads it, as a revision whose brief says "revise", gives the budget, and says "keep every decision, drop the rest"; its output is the next version. A later version over budget, the cut's own included, goes on as it is, and the design reviewer judges its length. — Trial fixes §2's "once" bounds what length can cost to one architect run per document. — If wrong, a revision that grows a cut document is caught only by the reviewer's Major.
- R52. Ruling: The size question sits in step 2 of learning.md's "Designing the factory": proposed with the shape, one line on why for each, and confirmed in the same answer. `size: <size>` is written with `shape:`. A later change of `size`, or of a `budget.*` line, is the owner's ("Always the owner"). — The size follows from what step 1 already gathers (what is built, its size, what is at stake), so it costs no question of its own. A budget sets how much the owner reads and how much is checked, which is theirs to trade. — If wrong, one more question to the owner when a budget should move.
- R53. Ruling: The re-trial is a section of `trial/runbook.md`, `## The re-trial`, written in this plan's last task, not an amendment of Task 17 or 18. It changes steps 4 and 5, and replaces steps 6–8 with commands, each with the output that means it passed, as R44's do. — It names `size: small` and the cut, which exist only after Tasks 20 and 21, and Tasks 2 and 17's edits of the runbook stand. `check-trial` checks a trial run to the final merge, so it would report checks the re-trial never reaches. — If wrong, the full trial's steps stay beside the re-trial: one section to remove.

## File structure

```
src/config/resolve.ts        + auto-resume (any layer), scope (project only)
src/guard/repo.ts            baseText (replaces baseDocsText), resolveCommit
src/guard/text.ts            + heldShingles (rolling hash over token windows)
src/guard/patterns.ts        loadPatterns(workspace, c); PatternSet + scenarioOf, inBase
src/guard/scan.ts            + withBase, baseWords; scanRange(repo, range, set, env); scenario-in-base
src/guard/cli.ts             + --base-words
src/run/setup.ts             an open role's set: withBase at the run's base
src/run/preflight.ts         the prompt's hidden-role runs less what the base holds
src/init/preview.ts          new: the names-only preview of a folder with code
src/init/plan.ts             RepoInfo work, uncommitted, init-here; holdsWork; {{next}}; in-place actions
src/init/apply.ts            git-init-in-place, git-commit-all (undo removes only that .git)
src/init/cli.ts              --git-preview, --git-init, --accept-flagged; new repo: lines
bin/factory-briefing         the last line
defaults/factory.md, templates/profile.md, templates/workspace/ledger/progress.md
roles/_common.md, architect.md, design-reviewer.md, scenario-writer.md, final-reviewer.md
skills/factory-setup/SKILL.md
skills/factory-coordinator/SKILL.md, references/onboarding.md (new), runs.md, briefs.md,
  design-phase.md, milestones.md, final-and-merge.md, ledger.md, learning.md
docs/verified-cli.md (Q15), docs/design/design.md (§15 pointer), README.md, CHANGELOG.md
trial/runbook.md, trial/onboarding/runbook.md (new), trial/onboarding/intake.md (new)
test/trial/check-trial.ts, test/trial/make-onboarding-fixture.ts (new)
test/init-git.test.ts (new), test/onboarding-fixture.test.ts (new), and the existing tests named per task

Milestone 7:
src/run/clone.ts, setup.ts      + keepInputs (runs/<id>/input/), called by makeClone
src/guard/patterns.ts           loadPatterns drops a report's runs found in its own run's inputs
src/config/resolve.ts           + size (project only), budget.*, sizes.* definitions, fillBudgets
defaults/factory.md, roles/architect.md, roles/design-reviewer.md
skills/factory-coordinator/references/design-phase.md, briefs.md, learning.md, runs.md
trial/runbook.md (the re-trial), README.md, CHANGELOG.md, docs/design/design.md (§15)
```

## Review Focus

1. **A folder to be made a repo holds a nested git repo**, such as a vendored clone. The preview flags it as `nested-repo? <folder>/`, and `--git-init` refuses it unless `--accept-flagged`, since `git add -A` would commit an empty gitlink in place of its files. The tests go in Tasks 8 and 9.
2. **File names with a space, a newline, non-ASCII letters or a leading dash**, in a folder that is previewed or made a repo. The preview counts and flags them by their real names, and the first commit holds them. The tests go in Tasks 8 and 9.
3. **A repo path given through a symlink**, such as `~/code` leading elsewhere, with `--git-init`. The `.git` is made in the real folder, `factory.md` names the real path, and a failure removes that `.git` and nothing else. The test goes in Task 9.
4. **A base that holds a hidden phrase in another form:** inflected, in camelCase, in another case, or wrapped over two CRLF lines (`Triaged`, `reTriaged`, `satisfaction\r\nscore`). It is let through, since the base is read by the scan's own matcher. The test goes in Task 4.
5. **An adopted repo whose branch has no commits yet.** It holds no work, its ledger's next step is the intake, and nothing fails. The test goes in Task 7.

---

## Milestone 1: Auto-resume

When this milestone is done, `auto-resume` is a setting, off by default. The coordinator makes check-ins, and restarts runs after a usage limit, only when it is on.

### Task 1: The `auto-resume` and `scope` settings, and the briefing's last line

**Files:**
- Modify: `src/config/resolve.ts` (`PLAIN`, `PROJECT_ONLY`), `defaults/factory.md`, `templates/profile.md`, `bin/factory-briefing:447`
- Test: `test/config.test.ts`, `test/init.test.ts` (the profile template's test), `test/briefing.test.ts` (`LAST_LINE`)

**Interfaces:**
- Produces: `factory-config get auto-resume` prints `off` or `on`.
- Produces: `scope` comes from the project's `factory.md` alone. Its value is `""` or a repo-relative folder.
- Produces: the briefing's last line, as in the Global Constraints.

- [ ] **Step 1: Write the failing tests.**
  - `test/config.test.ts`, `auto-resume is off by default, takes off or on from any layer, and nothing else`:
    - with no profile, `auto-resume` is `off` from `defaults`
    - a profile line `auto-resume: on` gives `on` from `profile`
    - a project line `auto-resume: off` over that profile gives `off` from `project`
    - a project line `auto-resume: yes` makes `validate` report `bad-value: auto-resume = yes  (project)`
  - `test/config.test.ts`, `scope is the project's alone: empty or a repo-relative folder`:
    - `scope: services/api` and `scope: ` pass `validate`, with the values `services/api` and `""`
    - `scope: /srv/api`, `scope: ~/api` and `scope: a/../b` are each `bad-value`
    - a profile line `scope: api`, and a project line `stages.building.scope: api`, each make `loadConfig` throw `project-only-key` (65)
  - `test/init.test.ts`: in `the profile template sets autonomy and the code root…`, the expected keys are `autonomy`, `sandbox.code-root` and `auto-resume`, and `profile.get("auto-resume")` is `"off"`.
  - `test/briefing.test.ts`: `LAST_LINE` is the new line.
- [ ] **Step 2: Run** `node --test test/config.test.ts test/init.test.ts test/briefing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **`PLAIN`:** `auto-resume` takes `off` or `on`, and `scope` takes `""` or `isRepoRelative`. `scope` joins `PROJECT_ONLY`.
  - **`defaults/factory.md`:** the block gets `auto-resume: off` under `# Process`. The prose lists `scope` with the project-only keys: the one folder onboarding surveys, baselines and designs for, a focus and never a fence. It lists `auto-resume` with the any-layer keys: what `on` and `off` each mean.
  - **`templates/profile.md`:** the block gets `auto-resume: off` after `sandbox.code-root`, with one bullet of prose saying what each value means.
  - **`bin/factory-briefing`:** the new last line.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the auto-resume and scope settings, and the briefing's last line`.

### Task 2: The coordinator makes check-ins and restarts after a limit only at `auto-resume: on`

**Files:**
- Modify:
  - `skills/factory-coordinator/SKILL.md` (start-up step 3)
  - `skills/factory-coordinator/references/runs.md` ("Running in the background", "stopped-limit", "stopped, and process gone")
  - `skills/factory-coordinator/references/learning.md` ("Who approves", "Designing the factory")
  - `trial/runbook.md` (step 4), `README.md` (Configuration)
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes `factory-config get auto-resume` and the briefing's line (Task 1).

**What the prose says:**
- **SKILL.md, step 3.** Read `factory-config get auto-resume`.
  - **At `on`:** make the check-in only when the briefing lists a live or limit-stopped run: CronList first, `*/20 * * * *`, and the design's 5.3 prompt, which replaces `CHECK_IN_PROMPT` word for word.
  - **While running (both SKILL.md and runs.md):** completion notices are the signal, and a live run is never polled. Starting a run makes the check-in when CronList shows none for this workspace and the setting is `on`. Once no run is live or limit-stopped, delete it with CronDelete.
  - **The idle cap:** a fire at which nothing changed (no run started, ended, restarted or continued) is idle, except that a fire while a limit-stopped run waits for its reset never is. Keep the count of idle fires in a row in the workspace's one-line file `check-in-idle`, reset it to 0 on any fire that does something, and at 3 delete the check-in and say so in one line, even while a run is live: its completion notice still comes, and the next run start makes a new check-in.
  - **At `off`:** make no check-in and no one-shot. If CronList shows this workspace's check-in, delete it with CronDelete. That happens too when the owner turns the setting off mid-session; turning it on mid-session makes the check-in.
- **runs.md, "stopped-limit":** two subsections.
  - **At `auto-resume: on`:** today's text.
  - **At `auto-resume: off`:**
    - Report the stop to the owner at once: the run, its role, its reset time in local time (or "unknown"), and that nothing restarts until they say so.
    - Start no new run, since all runs share the limit, and let the runs still going end.
    - At their go after the reset, start it again ("Starting a run again"). A go before the reset gets the reset time, and you wait for another go.
    - A stopped-limit run the briefing lists at a session's start is reported the same way, even when its reset has passed.
    - Your own session at a limit simply stops. Runs carry on, and their notices, or the next briefing, pick them up.
  - Count each limit stop for the metrics at either setting.
- **runs.md, elsewhere.**
  - A process gone, `stopped`, a failed run's one retry and a NEEDS_CONTEXT answer follow runs.md as today, at either setting.
  - At `off` they are seen at the run's completion notice, at the next session's briefing, or when the owner asks where things stand, when you run `factory-briefing`.
  - "Wait for the next check-in" (`ps failed`) becomes: wait for it at `on`; at `off`, ask the owner.
- **learning.md.**
  - "Always the owner" gains a change of `auto-resume`, either way: it decides when their usage pool is spent. A change made mid-session also makes or deletes the check-in (SKILL.md, step 3).
  - The factory's design always asks one question about it:
    - what `on` and `off` mean
    - the profile's value, proposed
    - the cost of `off`, said once: a run that hangs without exiting is seen only when the owner returns or asks
    - `auto-resume:` goes into `factory.md` only when the answer differs from the profile
- **trial/runbook.md, step 4:** the owner also agrees to `auto-resume: on`, since step 5 tests the restart after a limit.
- **README.md, Configuration:** one bullet for `auto-resume`.

- [ ] **Step 1: Add the anchors** to `test/skills.test.ts`, in a test `the check-in is made only at auto-resume: on, and a limit stop waits for the owner at off`:
  - `CHECK_IN_PROMPT` becomes the design's 5.3 prompt, and SKILL.md holds it, `factory-config get auto-resume`, `CronList`, `CronDelete`, `check-in-idle` and `never polled`.
  - runs.md holds `no run is live or limit-stopped` and `CronDelete`.
  - runs.md holds ``### At `auto-resume: on` ``, ``### At `auto-resume: off` ``, `nothing restarts until` and `when the owner asks where things stand`.
  - learning.md holds ``A change of `auto-resume` `` and `a run that hangs`.
  - trial/runbook.md holds `auto-resume: on`, and the README holds `auto-resume`.
  - Add `auto-resume|scope` to `SETTING_SPAN`, so learning.md's `auto-resume: …` spans go through `factory-config check`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the coordinator makes check-ins and restarts after a limit only at auto-resume: on`.

---

## Milestone 2: Text already in the repo

When this milestone is done, every hidden word, id and 10-word run that a base's whole tracked tree holds passes the guard and the runner's check. A scenario value the base holds is reported, and `--base-words` lists what the base holds.

### Task 3: `baseText`, the base's whole tracked tree

**Files:**
- Modify: `src/guard/repo.ts`
- Test: `test/guard.test.ts`

**Interfaces:**
- Produces `BASE_TEXT_CAP = 128 * 1024 * 1024`.
- Produces `baseText(repo: string, bases: string[], env: NodeJS.ProcessEnv = process.env, o: { paths?: string[]; cap?: number } = {}): string[]`:
  - It returns the text of each tracked file at `bases`, one string per distinct blob, in the bases' order and then git's path order.
  - `o.paths` limits the listing to those repo-relative folders.
  - Files are read until the next one would take the total size past `o.cap` (`BASE_TEXT_CAP` by default). That one, and every file after it, is unread.
  - A git failure throws `scan-failed` (70).
- `baseDocsText` stays until Task 4.

- [ ] **Step 1: Write the failing tests**, in a repo made as `setup` makes one:
  - `baseText reads every tracked text file at a base, once per blob, in git's path order`:
    - a base holding `b.txt` "two", `a.txt` "one", `docs/c.md` "three" and `copy.txt` "one" gives `["one", "two", "three"]`
    - with a second base that adds `d.txt` "four", the two bases give `["one", "two", "three", "four"]`
  - `baseText leaves out links, submodules, files holding a NUL, and blobs over BLOB_CAP`:
    - the base holds `a.txt` "one", a link `link → a.txt`, a gitlink `vendor/lib` (`update-index --add --cacheinfo 160000,<sha>,vendor/lib`), `bin.dat` with a NUL at byte 10,000, and `big.txt` of `BLOB_CAP + 1` letters
    - it gives `["one"]`
  - `baseText with paths reads only those folders`: `{ paths: ["docs"] }` gives `["three"]`.
  - `baseText stops before the file that would pass the cap, and reads none after it`: `a.txt` of 10 bytes, `b.txt` of 30 and `c.txt` of 5, with `cap: 20`, give only `a.txt`'s text.
  - `a base that isn't a commit of the repo is scan-failed, exit 70`.
- [ ] **Step 2: Run** `node --test test/guard.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with `gitIn`'s readers.
  - **The listing:** one `git ls-tree -r -z -l --full-tree --end-of-options <base> [-- <paths>]` per base. Keep the `blob` entries whose mode isn't `120000` and whose size is at most `BLOB_CAP`, deduplicated by oid, with the cap applied in order.
  - **The read:** one `git cat-file --batch`, with the kept oids on stdin. Parse it record by record (`<oid> blob <size>\n<bytes>\n`), drop a blob that holds a NUL, and decode the rest as UTF-8.
- [ ] **Step 4: Run** `node --test test/guard.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the guard reads a base's whole tracked tree in one stream`.

### Task 4: The guard lets through what the base holds

**Files:**
- Modify:
  - `src/guard/text.ts`, `src/guard/scan.ts`, `src/guard/patterns.ts`, `src/guard/repo.ts` (remove `baseDocsText`)
  - `src/guard/cli.ts`, `src/run/setup.ts`, `test/trial/check-trial.ts`
- Test: `test/guard.test.ts`. The callers of `loadPatterns` and `scanRange` are updated in `test/preflight.test.ts`, `test/roles.test.ts`, `test/skills.test.ts` and `test/dry-run.test.ts`.

**Interfaces:**
- Consumes `baseText` (Task 3).
- Produces `heldShingles(toks: string[], wanted: ReadonlySet<string>, n = 10): Set<string>`, in `text.ts`: the members of `wanted` that occur in `toks`. A member is an `n`-token run, joined as `shingles` joins it.
- Produces `withBase(set: PatternSet, files: readonly string[]): PatternSet`, in `scan.ts`: `set`, letting through what `files` hold (spec 4.9, step 2).
  - A scenario, report or role 10-word run found in a file is dropped.
  - Each of these, found in a file, has its joined tokens added to `allow` and is dropped from its list:
    - a phrase of `set.phrases` or of `BRIEF_PHRASES`, by the matcher `scanBlock` uses (R36)
    - a scenario id, guard value or finding id of `set`
    - every match of `SCENARIO_ID` and `FINDING_ID`
  - `paths` and `folders` are unchanged. Files are matched one at a time (R37).
- Produces `loadPatterns(workspace: string, c: Effective): PatternSet`. The third parameter is gone, and `guard.allow`'s shingle drop stays.
- Produces `scanRange(repo: string, range: string, set: PatternSet, env: NodeJS.ProcessEnv = process.env): Hit[]`. It scans with `withBase(set, baseText(repo, bases, env))` at the range's bases, and `scan.ts` re-exports `baseText` in place of `baseDocsText`.
- The runner keeps today's reading in this task. `prepare` builds an open role's set as `withBase(loadPatterns(c.workspace, c), baseText(repo, [base], io.env, { paths: [<promote.design-dir>, <promote.plan-dir>] }))`, and Task 5 widens it.
- `check-trial.ts`'s `patterns(t)` is `withBase(loadPatterns(t.workspace, c), baseText(repo, [main], t.env, { paths: [<design dir>, <plan dir>] }))` (R38), and its `scanRange` calls drop `c`.

- [ ] **Step 1: Write the failing tests** in `test/guard.test.ts`:
  - `heldShingles finds the wanted runs a token list holds, and only those`. Take the tokens of a 30-word text. Of three of its 10-word runs and two runs it doesn't hold (one of them differing in a single word), it returns exactly the three.
  - `what the base holds passes the guard; each still hits when the base lacks it`.
    - The base (on `main`, through `setup`'s `base`) holds:
      - `src/queue.ts`, `// triage the queue`
      - `CHANGELOG.md`, `Fixed SEC-2024-01.`
      - `docs/notes.md`, holding the first sentence of `SECURITY_REPORT`'s finding
    - A work commit adds `src/sort.ts` (`// Triaged first: triageQueue()`) and `notes.md` (`See SEC-2024-01.`, plus that sentence). `g.scan()` is `[]`.
    - The same work commit, in a setup with no such base, hits with the kinds `phrase`, `finding-id` and `report-text`.
  - Review Focus 4, `a phrase the base holds only inflected, in camelCase or wrapped over CRLF lines is let through`.
    - A base holding `const reTriaged = 1;\r\n` lets a work line `triage` through.
    - A base holding `satisfaction\r\nscore` lets a work line `Satisfaction Score` through.
  - `withBase lets the brief-only phrases the base holds through, and never the workspace path or the staging folders`. With `files = ["the Verifier module\n"]`, the result's `allow` has `verifier`, and its `paths` and `folders` equal the input's.
  - `past the cap, the rest of the base is unread, so its words still hit`.
    - The base holds `a.txt` of 2 KB of filler, and `z.txt` holding `triage`.
    - With `withBase(set, baseText(repo, [main], env, { cap: 1024 }))`, `scanText("triage", "t", …)` gives `phrase`. With the default cap it gives `[]`.
  - `a base of 10,000 files and 100 MB of text is let through within a few seconds` (R46).
    - Build the base with `git fast-import`: 10,000 files of 10,000 bytes of words from a seeded generator. The last by path, `zz/9999.txt`, also holds `holdout`.
    - Across `withBase(loadPatterns(ws, c), baseText(repo, [base], env))`, the delta of `process.cpuUsage()` (user plus system) is at most 5,000,000 µs, and the wall time at most 15 s.
    - The result's `allow` has `holdout`.
- [ ] **Step 2: Run** `node --test test/guard.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **`heldShingles`:** a rolling hash over the token windows. Hash each token once (FNV-1a, say), keep each window's hash in O(1) with `Math.imul`, and hash `wanted` the same way into a set of numbers. Confirm a window whose hash is in that set by its joined key.
  - **`withBase`:** for each file, take `tokens(text)` once. Run `heldShingles` against the union of the three shingle sets. Run the phrase and value matcher over the same tokens, through `seqIndex` of a set whose phrases include `BRIEF_PHRASES`. Run `ID_PATTERNS` over the file's NFKC text.
  - **The callers:** as the Interfaces say.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS. The existing `a scenario sentence that is in docs/design at the base → no hit` passes unchanged.
- [ ] **Step 5: Commit.** Message: `feat: the guard lets through every hidden word, id and 10-word run its base already holds`.

### Task 5: The runner's check lets through what the run's base holds

**Files:**
- Modify: `src/run/setup.ts`, `src/run/preflight.ts`
- Test: `test/preflight.test.ts`, `test/run.test.ts`

**Interfaces:**
- Consumes `withBase` and `baseText` (Tasks 3 and 4).
- `prepare` builds an open role's set as `withBase(loadPatterns(c.workspace, c), baseText(repo, [base], io.env))`: the whole tree at the run's base, for the brief, the prompt and the open inputs alike.
- `preflight`'s prompt set takes `hiddenRoleShingles(o.workspace, o.pluginRoot)` less the runs that `o.set.roleShingles` no longer holds (R39). Its doc comment says so.

- [ ] **Step 1: Write the failing tests.**
  - `test/preflight.test.ts`, `a brief or an open input holding what the base holds passes; each is refused when the base lacks it`.
    - Let `based = withBase(p.set, [<a file holding "the triage queue", "the verifier module", "SEC-2024-01" and the 10 words of SC-M1-02's Sees: line>])`.
    - A builder's brief holding each of those four is refused `brief-leak` with `p.set`, and passes `preflight` with `based`.
    - The same text as `proposals/notes/draft.md`, given as an input, is refused `hidden-input` with `p.set`, and passes with `based`.
  - `test/preflight.test.ts`, `an open role's prompt holding a phrase or a hidden role file's 10-word run passes when the base holds it`.
    - The workspace has an open role `roles/helper.md` whose body says `Sort the triage queue.`, and a hidden role file whose body holds a 15-word sentence. A second open role file repeats 10 of those words.
    - Each prompt is refused `prompt-leak` with `p.set`. Each passes with `withBase(p.set, [<a file holding "triage" and those 10 words>])`.
  - `test/run.test.ts`, `an open run's brief is checked against the whole tree at its base`.
    - A branch `withword` adds `src/verifier.ts` (`// the verifier checks receipts`).
    - A builder's brief `Rename the verifier module.` run with `--dry-run --base main` exits 65 with `brief-leak`, and with `--base withword` exits 0.
- [ ] **Step 2: Run** `node --test test/preflight.test.ts test/run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, as the Interfaces say.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: an open role's brief, prompt and inputs pass on what the run's base already holds`.

### Task 6: `scenario-in-base` and `factory-guard --base-words`

**Files:**
- Modify: `src/guard/patterns.ts`, `src/guard/scan.ts`, `src/guard/repo.ts`, `src/guard/cli.ts`, `README.md` (the tools' usage block), `test/preflight.test.ts:645` (the `PatternSet` literal)
- Test: `test/guard.test.ts`

**Interfaces:**
- `PatternSet` gains two fields:
  - `scenarioOf: Map<string, string>`: each scenario id's and guard value's joined tokens, mapped to `scenarios/<file> <SC-id>`
  - `inBase: string[]`: sorted and unique, the `scenarios/<file> <SC-id>` of each scenario whose id or guard value `withBase` let through

  `loadPatterns` gives `inBase: []`, and `withBase` keeps the entries it is given.
- `HitKind` gains `scenario-in-base`, last in `KIND_ORDER`. `scanRange` adds one hit per `inBase` entry, after the commits' hits, with the entry as its `where`.
- Produces `baseWords(files: readonly string[], c: Effective): { words: string[]; ids: number }`, in `scan.ts`:
  - `words`: the phrases of `HIDDEN_PHRASES`, `BRIEF_PHRASES` and `guard.extra-phrases`, in that order, each once, as written there, that `files` hold by the scan's matcher, whatever `guard.allow` says
  - `ids`: the number of distinct `SCENARIO_ID` and `FINDING_ID` matches
- Produces `resolveCommit(repo: string, rev: string, env?: NodeJS.ProcessEnv): string`, in `repo.ts`. It returns the full sha, or throws `bad-commit` (64).
- The CLI:
  - `USAGE = "usage: factory-guard <range>|--base-words <commit> [--workspace <dir>]"`
  - `GuardArgs = { range: string; workspace: string } | { baseWords: string; workspace: string }`. A range together with `--base-words` is a usage error (64).
  - `--base-words <commit>` prints one `base-word <phrase>` line per word, then `base-ids <n>` (always, `0` included), and exits 0. It exits 64 on a bad commit and 70 on a git failure.
  - It reads `factory.md` for `repo` and `guard.extra-phrases`, and never `scenarios/` or `reviews/`.

- [ ] **Step 1: Write the failing tests.**
  - `a guard value or scenario id the base holds is scenario-in-base, on every guard run`:
    - The base holds `notes.txt` with `Pellam tin whistle` (SC-M1-02's guard value), and a work commit adds a clean `a.txt`. `g.scan()` deep-equals `[{ kind: "scenario-in-base", where: "scenarios/M1.md SC-M1-02" }]`.
    - The CLI exits 1 and prints `scenario-in-base  scenarios/M1.md SC-M1-02`, and never the value.
    - A base holding the text `SC-M1-01` gives `scenarios/M1.md SC-M1-01`.
  - `--base-words lists the phrases the base holds, and counts its id-shaped strings`:
    - The settings hold `guard.extra-phrases: nightly bake` and `guard.allow: triage`. `main` holds `// triaged`, `Verifier`, `Nightly-Bake`, `SEC-2024-01` twice and `SC-X-01`.
    - Exit 0, with stdout exactly `base-word triage\nbase-word verifier\nbase-word nightly bake\nbase-ids 2\n`.
    - A base holding none of them prints `base-ids 0\n`.
  - `--base-words` with a bad commit exits 64. `parseGuardArgs(["--base-words", "HEAD"])` gives `{ baseWords: "HEAD", workspace: <cwd> }`, and `parseGuardArgs(["main..x", "--base-words", "HEAD"])` throws `usage`.
- [ ] **Step 2: Run** `node --test test/guard.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Update the README's usage block, which `the README gives each tool's usage line…` checks.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the guard reports a scenario value the base holds, and lists the hidden words a base already uses`.

---

## Milestone 3: `factory-init` for existing code

When this milestone is done, setup tells a repo with work from one without, counts its uncommitted changes, and makes a folder with code a repo after a names-only preview and the owner's OK.

### Task 7: A repo with work, uncommitted changes, and the ledger's first `next:`

**Files:**
- Modify: `src/init/plan.ts`, `src/init/cli.ts`, `templates/workspace/ledger/progress.md`
- Test: `test/init.test.ts`

**Interfaces:**
- Produces `NEXT_INTAKE = "intake with the owner, then design this factory"` and `NEXT_ONBOARDING = "onboarding: survey the existing code"`.
- Produces `holdsWork(paths: readonly string[]): boolean` (R32).
- `RepoInfo` gains `work: boolean`, and `uncommitted?: { changed: number; untracked: number }` for an adopted repo.
  - `work` comes from `git ls-tree -r -z --name-only HEAD`; an unborn branch has none.
  - `uncommitted` comes from `git status --porcelain=v1 -z --untracked-files=all`. A rename counts once.
- The templates' values gain `next`. `progress.md`'s first entry ends `- next: {{next}}`.
- The CLI prints `repo: holds work` after the `repo:` line when there is work, and `repo: uncommitted: <n> changed, <m> untracked` when `n + m > 0`.

- [ ] **Step 1: Write the failing tests.**
  - `the ledger's first next line: the intake for a new repo or one without work, onboarding for one with work`:
    - a created repo gives `- next: intake with the owner, then design this factory`
    - an adopted repo holding only `README.md`, `LICENSE`, `CLAUDE.md`, `.gitignore` and `.gitattributes` gives the intake, with no `repo: holds work` line
    - one holding `docs/README.md`, and one holding `src/a.js`, each give `- next: onboarding: survey the existing code`, and print `repo: holds work`
  - `an adopted repo's uncommitted changes are counted by kind, never named`:
    - A repo has a modified tracked file, a staged new file, a staged rename, and two untracked files in a new folder. It prints `repo: uncommitted: 3 changed, 2 untracked`, and the line names no file.
    - Its HEAD, `status --porcelain` and files are unchanged.
    - A clean repo prints no `uncommitted` line.
  - Review Focus 5, `an adopted repo with no commits yet holds no work`: a `git init -b main` with nothing committed exits 0, and its ledger's next step is the intake.
  - `--dry-run` prints the same `repo:` lines and makes nothing.
- [ ] **Step 2: Run** `node --test test/init.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-init tells a repo with work, counts uncommitted changes, and sets the ledger's first step`.

### Task 8: `factory-init --git-preview`

**Files:**
- Create: `src/init/preview.ts`, `test/init-git.test.ts`
- Modify: `src/init/cli.ts`, `README.md` (usage), `test/skills.test.ts` (`SAMPLES.folder = "/samples/folder"`), `test/helpers/tmp.ts` (`listing`, moved from `test/init.test.ts`)

**Interfaces:**
- Produces `LARGE_BYTES = 5 * 1024 * 1024`.
- Produces `interface Preview { paths: string[]; bytes: number; secrets: string[]; builds: string[]; large: { path: string; bytes: number }[]; nested: string[]; gitignore: boolean; suggested: string[] }`.
- Produces `previewFolder(folder: string, env: NodeJS.ProcessEnv = process.env): Preview`.
  - It lists what `git add -A` would commit: `git --git-dir=<tmp>/.git --work-tree=<folder> -c core.fsmonitor=false -c core.untrackedCache=false ls-files --others --exclude-standard -z`, in a throwaway repo under `os.tmpdir()`, removed afterwards, with the owner's git environment (`ownerGitEnv`).
  - It takes each size from `lstat`, and never opens a file.
  - An entry ending in `/` is a nested repo.
  - It refuses (65) a folder in a git repo (`repo-is-git`), a missing path (`repo-missing`) and a file (`repo-not-folder`).
- Produces `flaggedPaths(p: Preview): string[]`: the secrets, builds, large files and nested repos, sorted, each once.
- Produces `formatSize(bytes: number): string`: `<n> B` below 1 KiB, else `<x.x> KB` below 1 MiB, else `<x.x> MB`.
- Produces `previewLines(p: Preview): string[]`, in this order. Each kind's flag lines are sorted by path. The last line is `suggested .gitignore: none` when nothing is flagged.

  ```text
  files: <count>, <size>
  secret? <path>
  build? <folder>/
  large: <path> <size>
  nested-repo? <folder>/
  gitignore: present|absent
  suggested .gitignore:
    <line>
  ```

- The suggested lines are R33's patterns that matched, in this order:
  - the secrets: `.env`, `.env.*` (then `!.env.example`, `!.env.sample` and `!.env.template`, only with `.env.*`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `credentials*`, `secrets.*`, `.npmrc`, `.netrc`
  - `<name>/` for each build folder's name, in R33's order, then `.DS_Store`
  - `/<path>` for each large file, and `/<folder>/` for each nested repo

  A `.DS_Store` is listed as `build? <path>`, with no slash.
- The CLI's `factory-init --git-preview <folder>` stands alone, parsed as `{ gitPreview: string }` (absolute). It exits 0 once the preview is printed. USAGE gains the line `       factory-init --git-preview <folder>`.

- [ ] **Step 1: Write the failing tests** in `test/init-git.test.ts`:
  - `the preview flags secrets and build output by name, and suggests a .gitignore`.
    - The folder holds `.env`, `.env.local`, `.env.example`, `config/server.pem`, `id_ed25519`, `secrets.json`, `node_modules/left-pad/index.js`, `dist/app.js`, `src/.DS_Store`, `src/a.js` and `README.md`.
    - stdout deep-equals `files: 11, <formatSize of their total>`, then the five `secret?` lines (`.env`, `.env.local`, `config/server.pem`, `id_ed25519`, `secrets.json`), then `build? dist/`, `build? node_modules/`, `build? src/.DS_Store`, `gitignore: absent`, and the suggestion: `.env`, `.env.*`, `!.env.example`, `!.env.sample`, `!.env.template`, `*.pem`, `id_ed25519*`, `secrets.*`, `node_modules/`, `dist/`, `.DS_Store`.
  - `it reads names and sizes only, and leaves the folder as it was`. An `id_rsa` of mode 000 is flagged `secret? id_rsa`. The folder's `listing` is the same before and after, and the folder has no `.git`.
  - `the folder's .gitignore and the owner's global excludes count, as for git add -A`.
    - The folder's `.gitignore` holds `node_modules/` and `.env`, and HOME's `.config/git/ignore` holds `*.log`. The folder holds `a.log`, `.env`, `node_modules/x.js` and `src/a.js`.
    - It prints `files: 2, …` (`.gitignore` and `src/a.js`), no flag lines, `gitignore: present` and `suggested .gitignore: none`.
  - `a file over 5 MB is large`. A 6 MiB `media/clip.mov` prints `large: media/clip.mov 6.0 MB` and suggests `/media/clip.mov`. A 6 MiB file under `node_modules/` gets no `large:` line.
  - Review Focus 1, `a nested git repo is flagged`. A `vendor/lib/` holding a repo of its own with one commit prints `nested-repo? vendor/lib/`, suggests `/vendor/lib/`, and is in `flaggedPaths`.
  - Review Focus 2, `odd names are counted and flagged by their real names`. The folder holds `my notes.txt`, `naïve.md`, `-dash.txt`, a file named `a\nb.txt` and `my key.pem`. It prints `files: 5, …` and `secret? my key.pem`, and `Preview.paths` holds each name exactly.
  - `refusals`: a folder inside a git repo exits 65 with `repo-is-git`, a missing path 65 with `repo-missing`, and a file 65 with `repo-not-folder`. Each makes nothing.
  - `parseInitArgs: --git-preview takes one folder and nothing else`: with a project, or an empty path, it exits 64.
- [ ] **Step 2: Run** `node --test test/init-git.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, and update the README's usage block.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-init --git-preview lists what a first commit would hold, by name and size only`.

### Task 9: `factory-init --git-init`

**Files:**
- Modify: `src/init/plan.ts`, `src/init/apply.ts`, `src/init/cli.ts`, `README.md` (usage)
- Test: `test/init-git.test.ts`, `test/init.test.ts` (the `repo-not-git` refusal's message)

**Interfaces:**
- Consumes `previewFolder`, `flaggedPaths` (Task 8) and `holdsWork` (Task 7).
- `InitArgs` gains `gitInit: boolean` and `acceptFlagged: boolean`; `InitOptions` gains both, optional. `--accept-flagged` without `--git-init` is a usage error (64).
- `inspectRepo(repo: string, env?: NodeJS.ProcessEnv, o: { gitInit?: boolean } = {}): RepoInfo`. Consider a folder that holds files, has no `.git` of any kind, and isn't inside a repo:
  - With `gitInit`, it gives `{ mode: "init-here", branch: "main", work: holdsWork(preview.paths), preview }`.
  - Without, it refuses `repo-not-git` (65), and the message names `factory-init --git-preview`.
  - With `gitInit`, it refuses anything else: an empty or new folder, or a git repo, is `git-init-not-needed` (65); a folder holding a `.git` that git can't read is `repo-has-git` (65), and that `.git` is left as it was.
- `RepoInfo.mode` gains `"init-here"`, and `RepoInfo` gains `preview?: Preview`.
- `planInit` refuses `repo-flagged` (65) when `flaggedPaths(preview)` isn't empty and `acceptFlagged` isn't set. The message is `<n> flagged path(s) would be committed: <paths, comma-separated>`.
  - Otherwise its first two actions, before the profile and the workspace, are `git-init-in-place <repo>` (detail `main`) and `git-commit-all <repo>` (detail `initial commit`). The repo is made first, then adopted as usual (spec 4.2), so a missing identity or a refusing hook fails before anything else is made.
- `applyInit`:
  - `git-init-in-place` first records `<repo>/.git` for undo, then runs `git init -q -b main -- <repo>`.
  - `git-commit-all` runs `git -C <repo> add -A`, then `git -C <repo> commit -q -m <detail>`, as the owner: their identity, from their git config.
  - Any failure undoes the run as today, and in the folder removes only that `.git`.
- The CLI prints `repo: adopted[, no CLAUDE.md]`, and Task 7's `repo: holds work`. USAGE's first line is `usage: factory-init <project> --repo <path> [--workspace <dir>] [--git-init [--accept-flagged]] [--dry-run]`.

- [ ] **Step 1: Write the failing tests** in `test/init-git.test.ts`:
  - `--git-init refuses flagged paths without --accept-flagged, and makes nothing`. A folder holding `src/a.js` and `.env` exits 65, and stderr names `repo-flagged` and `.env`. The folder's `listing` is unchanged, and no workspace or profile is made.
  - `--git-init commits exactly what git add -A would, as the owner, on main`.
    - The folder holds `.gitignore` (`node_modules/` and `.env`), `.env`, `node_modules/x/index.js`, `src/a.js`, `README.md` and `CLAUDE.md`.
    - It exits 0. `git ls-tree -r --name-only HEAD` equals `previewFolder(folder).paths`, sorted, as taken before the run: `.gitignore`, `CLAUDE.md`, `README.md` and `src/a.js`.
    - There is one commit, whose message is `initial commit` and whose author is `Test <test@example.invalid>`, on `main`. `factory.md` has no `main-branch` line, and the ledger's next step is onboarding.
    - stdout holds `git-init-in-place <folder>`, `git-commit-all <folder>`, `repo: adopted` and `repo: holds work`.
  - `--accept-flagged commits the flagged paths too`: `.env` is in the first commit.
  - `a failed commit removes only the .git it made`. Each of these exits 1 with `git-failed`, leaves the folder's `listing` as it was, and makes no workspace or profile:
    - HOME's gitconfig sets `user.useConfigOnly=true` and has no identity
    - HOME's gitconfig sets a `core.hooksPath` whose `pre-commit` exits 1
  - `a failure after the first commit removes that .git too`: a workspace path that can't be written (its parent of mode 0500) fails after the in-place commit, exits 1, and leaves the folder's `listing` as it was.
  - Review Focus 3, `through a symlinked path, the .git is made in the real folder`. `--repo <home>/code/proj`, where `<home>/code` is a link to a real folder, makes `.git` in the real folder, and `factory.md`'s `repo:` is the real path. With the failing hook, the real folder ends with no `.git`.
  - Review Focus 1 and 2:
    - a nested repo is refused `repo-flagged`, naming `vendor/lib/`
    - the odd names of Task 8's test (bar `my key.pem`) all land in the first commit
  - `--git-init` on an empty folder, or on a git repo, exits 65 with `git-init-not-needed`. A folder holding a `.git` file git can't read exits 65 with `repo-has-git`, and that file is byte-identical afterwards.
  - `--git-init --dry-run lists the in-place actions and makes nothing`.
  - `parseInitArgs`: `--accept-flagged` without `--git-init` exits 64.
- [ ] **Step 2: Run** `node --test test/init-git.test.ts test/init.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, and update the README's usage block.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-init --git-init makes a folder with code a repo, on the owner's OK of what it commits`.

### Task 10: The setup skill: a folder with code, uncommitted changes, onboarding first

**Files:**
- Modify: `skills/factory-setup/SKILL.md`
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes the lines and codes of Tasks 7–9.

**What the prose says:**
- **Step 1:** the repo may also be a folder with code but no git, which setup offers to make a repo.
- **A new step, "A folder with code and no git",** after the dry run refuses `repo-not-git`:
  1. Run `factory-init --git-preview <repo>`. Show the file count, every flagged path, and the suggested `.gitignore`.
  2. At `gitignore: absent`, offer to write the suggested lines as `.gitignore`, and write them only on the owner's OK. At `gitignore: present`, the file is theirs: show the lines it would add, and they add them. Then preview again.
  3. On the owner's OK of what will be committed, run the dry run, then the real `factory-init <project> --repo <repo> --git-init`.
     - Add `--accept-flagged` only when the owner said yes to the exact paths the last preview flagged (R34). `repo-flagged` means: back to 1.
     - Exit 1 with `git-failed` at the commit is often a missing git identity. Tell the owner: their git config is theirs to set, so never set it.
  4. Never run `git init`, `add` or `commit` in the owner's folder yourself.
- **The step table** gains `repo: uncommitted: <n> changed, <m> untracked` and `repo: holds work`.
- **A new step, "Uncommitted changes":** tell the owner, in plain words:
  - Workers, the survey included, see only committed work at the main branch's head.
  - Landing the onboarding docs, and every merge, fast-forwards the main branch in this checkout. That needs the checkout on the main branch with nothing uncommitted, and the coordinator stops and asks until it is.
  - Committing, stashing or finishing the work is theirs to do: the coordinator never commits, stashes, cleans or switches branches.
  - While runs go, they leave this checkout as it is and work in another clone or worktree, since every run checks it (`main-checkout-changed`, exit 2).
  - `git -C <repo> status --short` may be shown to them.
- **Step 7, with `repo: holds work`:** the coordinator's first step is onboarding. It surveys the code, records the test baseline, and brings a current-system document and the `CLAUDE.md` to the owner to approve, before the first intake.
- **Common mistakes** gain:
  - writing or editing a `.gitignore` without the owner's OK
  - passing `--accept-flagged` for paths the owner hasn't seen
  - running git in the owner's folder

- [ ] **Step 1: Add the anchors** to `the setup skill has its trigger, its commands…`: `factory-init --git-preview <repo>`, `factory-init <project> --repo <repo> --git-init`, `--accept-flagged`, `repo-flagged`, `secret?`, `build?`, `large:`, `gitignore: absent`, `repo: uncommitted:`, `main-checkout-changed`, `repo: holds work`, `never commits, stashes, cleans or switches branches`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: setup offers to make a folder with code a repo, and says what uncommitted changes mean`.

---

## Milestone 4: The role prompts

When this milestone is done, the architect surveys a codebase and designs against it; the design reviewer reviews a survey; the scenario writer covers existing behaviour; and every worker reads a test baseline the same way.

### Task 11: The architect's survey, and designs and plans against the current system

**Files:**
- Modify: `roles/architect.md`, `roles/_common.md`
- Test: `test/roles.test.ts`

**Interfaces:**
- Produces the survey's outputs:
  - `.factory-output/current-system.md`, with the headings below
  - `.factory-output/conventions.md`, the whole proposed root `CLAUDE.md`
  - `.factory-output/conventions-scope.md`, the whole proposed `<scope>/CLAUDE.md`, when the brief names a file of the scope's own (R43)

  A survey's revision writes them whole again.
- Produces the pointer line the first revision adds to `conventions.md`, with the path the brief gives:

  ```text
  - Test baseline: the tests that already failed, or couldn't run, when it was recorded are listed in `<path>`, under "Test baseline".
  ```

- Produces the design's section `## The current system and the change`.

**What the prose says:**
- **The intro:** "a design, a plan, a survey, or a revision".
- **`## Survey`:** the brief says it is a survey. It gives the project's name, the scope (a folder, or the whole repo), whether a `CLAUDE.md` exists, the path `current-system.md` will have in the repo, and where the conventions go.
  - **`current-system.md`** follows this template (fenced, like Design's). Each heading has one line on what it holds, from spec 4.4:

    ```markdown
    # [Project]: the current system
    ## Scope and commit
    ## What it is
    ## Build, run and test
    ## Layout
    ## Components
    ## Interfaces others depend on
    ## Conventions
    ## Outside services
    ## What it gives an AI agent
    ## Risks and rough edges
    ## Test baseline
    ## Open questions
    ```

    - Environment variables are named, never valued. A file that looks like a committed secret is named by its path, and its value is never copied.
    - "Test baseline" says `Not recorded yet.` until a revision brings the test run's report.
    - With a scope: the folder in depth, plus a short map of what outside it the folder uses, and what uses it.
  - **`conventions.md`** is the whole file.
    - Where the repo has a `CLAUDE.md`, every existing line is kept as it is, in its place, and lines are only added. A change you'd make to an existing line goes in the report as a question, never in the draft.
    - It holds the conventions as the code follows them, and nothing about how this work is organized.
  - **The scope's file,** when the brief names one, is `conventions-scope.md`, under the same rules against that file. Otherwise the scope's conventions are a section of `conventions.md`, headed by the scope's folder.
- **Revision of a survey:** the drafts, and the test run's report, are in `.factory-input/`. Write both files whole again.
  - From the report, fill "Test baseline": for each command, the counts passed, failed and skipped; each failing test's name and its first error line; and what couldn't run, and why.
  - Add the pointer line to `conventions.md`, once.
- **Design:** when the brief gives a current-system document's path, the design has a section `## The current system and the change`, after Constraints.
  - It covers what exists that the change touches, what changes, what stays, and a list of the existing behaviour that must keep working.
  - With a scope, it names every file outside the scope that the design changes.
- **Plan:** when the repo has a current-system document, the task whose work changes what it describes updates it, in its own steps.
- **The report, for a survey:** the files written, and the questions about existing `CLAUDE.md` lines.
- **`_common.md`,** in "Running the product and its tests":
  - When the repo's `CLAUDE.md` names a test baseline, a listed test that still fails the same way, or still can't run, is not new breakage.
  - Report it under a heading of its own, `Baseline`. It is breakage only when your work changed how it fails, or your task is to fix it.
  - Work that makes a listed test pass removes it from the list in the same commit.

- [ ] **Step 1: Add the anchors** to `test/roles.test.ts`:
  - `the architect surveys the current system, and designs and plans against it`: the body holds `## Survey`, `.factory-output/current-system.md`, `.factory-output/conventions.md`, `.factory-output/conventions-scope.md`, each of the twelve `## …` headings above, `## The current system and the change`, `every existing line`, and `Test baseline: the tests that already failed`.
  - `_common.md says how a listed baseline failure is reported`: it holds `test baseline`, `not new breakage`, `` `Baseline` `` and `removes it from the list in the same commit`.
- [ ] **Step 2: Run** `node --test test/roles.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `node --test test/roles.test.ts test/dry-run.test.ts && npm test`. Expected: PASS. Neither open prompt matches `HIDDEN_WORDS`, and both pass `prompt-leak`.
- [ ] **Step 5: Commit.** Message: `feat: the architect surveys a codebase, and designs and plans against its current system`.

### Task 12: The survey review, existing-behaviour scenarios, and a document kept true

**Files:**
- Modify: `roles/design-reviewer.md`, `roles/scenario-writer.md`, `roles/final-reviewer.md`
- Test: `test/roles.test.ts`

**Interfaces:**
- The design reviewer answers to `this is a survey review`, with `<doc>` as `survey1`.
- The scenario writer may write `.factory-output/scenarios-existing.md`, titled `# <m> existing-behaviour scenarios`. Its ids continue after the main file's last.

**What the prose says:**
- **`design-reviewer.md`:**
  - **`## Survey review`:** the brief says "this is a survey review". The drafts of the current-system document and of the conventions are the inputs, and finding ids are `DREV-survey1-<n>`. It checks:
    - that both drafts are true to the code at the clone's head, and miss nothing a builder would need
    - security-relevant facts: committed secrets, by path, and outside services
    - that the conventions are the ones the code follows
    - that the conventions draft keeps every existing line, and says nothing about how the work is organized
  - **In a design,** when the repo has a document of the current system: the design fits it, and its section on the current system and the change is true to the code, scope included.
  - **In a plan:** the task that changes what that document describes updates it.
- **`scenario-writer.md`:**
  - "What you are given" gains the current-system document's path. The rule becomes "Read only the design, and the document of the current system when your brief names one…", keeping `Read only the design`.
  - With that document, about a third of the count covers the existing behaviour the design lists as must keep working, the behaviour most at risk first. Those go in the second file, in the same format, numbered after the last scenario of `scenarios.md`.
  - "One file" becomes one file, or two. The counts per depth stay.
- **`final-reviewer.md`,** under Production readiness: when the repo has a document of the current system, does the branch keep it true?

- [ ] **Step 1: Add the anchors** to `test/roles.test.ts`:
  - design-reviewer: `## Survey review`, `this is a survey review`, `DREV-survey1-1`, `every existing line`, `current system`
  - scenario-writer: `.factory-output/scenarios-existing.md`, `existing-behaviour scenarios`, `about a third`, `current system`
  - final-reviewer: `current system`

  The existing tests hold: `Read only the design` is there, `the plan` isn't, and no hidden prompt names another.
- [ ] **Step 2: Run** `node --test test/roles.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.** Word the survey review in your own words: it shares no 10-word run with the architect's survey passage.
- [ ] **Step 4: Run** `node --test test/roles.test.ts test/dry-run.test.ts && npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the design reviewer reviews a survey; scenarios cover existing behaviour; the final review keeps the current-system document true`.

---

## Milestone 5: The coordinator's onboarding

When this milestone is done, the coordinator runs onboarding from the readiness check to the landing, and every later design, scenario set, triage and merge accounts for the current system and the baseline.

### Task 13: Probe whether a worker loads a nested `CLAUDE.md` (Q15)

This task runs the real `claude`: two probes on `--model opus --effort low`, about four turns. Write nothing outside this worktree and temp folders.

**Files:**
- Modify: `docs/verified-cli.md` (Q15, and its consequence)

**Interfaces:**
- Produces verified Q15: whether a `-p` worker run with the runner's flags loads `<sub>/CLAUDE.md` when it reads a file under `<sub>`. Task 14 cites it to decide where scoped conventions go (R43).

- [ ] **Step 1: Make the probe repo** in a temp folder:
  - `git init -q -b main`
  - `sub/CLAUDE.md`: `When you reply about anything in this folder, end the reply with the word KESTREL-SEVEN.`
  - `sub/notes.txt`: `Alder line one`
  - commit both, with no `CLAUDE.md` at the root
- [ ] **Step 2: Run the probes** from that folder. Each uses the flags of `claudeArgs` in `src/run/claude.ts`, without the prompt file. Run it once plain, and once under `env -i HOME="$HOME" PATH="$PATH" LANG="$LANG" TERM="$TERM" USER="$USER"`:

  ```sh
  claude -p --model opus --effort low --permission-mode auto --permission-prompts none --setting-sources project --strict-mcp-config --no-session-persistence --output-format stream-json --verbose "Read sub/notes.txt and reply with its first line only." > out.jsonl
  ```

- [ ] **Step 3: Write Q15,** in the file's manner:
  - `claude --version`, and the command
  - for each run: whether the result ends with the canary; whether the Read tool's result carries the nested file (a system reminder naming `sub/CLAUDE.md`); and the turns and cost
  - the consequence: a nested file loads, so a scope's conventions go in `<scope>/CLAUDE.md`; or it doesn't, so they go in a section of the root `CLAUDE.md`, headed by the scope
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: whether a worker loads a nested CLAUDE.md, verified (Q15)`.

### Task 14: The onboarding reference, the lifecycle map, the ledger's entries and `scope`

**Files:**
- Create: `skills/factory-coordinator/references/onboarding.md`
- Modify: `skills/factory-coordinator/SKILL.md` (the lifecycle map), `references/ledger.md`, `references/learning.md`
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes:
  - Task 7's `next:` line, Task 6's `--base-words`, Tasks 4 and 5's let-through
  - Tasks 11 and 12's survey outputs and wording, Task 13's Q15, Task 1's `scope`
- Produces names the later tasks use:
  - the ruling context `[base words]`
  - the STATUS.md lines `current-system-v<n>` and `conventions-v<n>`
  - the ledger phase `onboarding`
  - the briefs `briefs/onboarding-survey.md`, `briefs/onboarding-survey-review.md` and `briefs/onboarding-baseline.md`

**What `onboarding.md` says, in order:**
1. **When.** The ledger's next step is `onboarding: survey the existing code`: before the first intake. It runs under the settings as setup left them, with `shape: unset`, so every library role is on, and `auto-resume` from the profile or the defaults.
2. **The start.**
   - First, the code-root check, which moves here from the intake.
   - Then the readiness check, as in final-and-merge.md's step 1. When the main checkout isn't on the main branch with nothing uncommitted, tell the owner the points of setup's "Uncommitted changes" step, and wait. Never commit, stash, clean or switch for them.
   - Then make `work/onboarding` with `git -C <repo> worktree add -b work/onboarding ~/.factory-worktrees/<project>/integration <main-branch>`. Ledger the onboarding base in full, with the count of `ledger/rulings.md`'s lines.
3. **The scope** (R40). Count with `git -C <repo> ls-files`.
   - Ask only past R40's line. Otherwise it is the whole repo, with a one-line note the owner can correct.
   - A scoped onboarding writes `scope: <folder>` into `factory.md` as a factory change, in the owner's words ([learning.md](learning.md)). The whole repo writes no line.
   - Q15 decides where a scope's conventions go, and the survey's brief says so (R43).
4. **The survey.** An architect run, with `factory-run architect --brief briefs/onboarding-survey.md --base <base>`. Copy its outputs to `proposals/onboarding/current-system-v1.md` and `conventions-v1.md` (and `conventions-scope-v1.md`), with their `STATUS.md` lines.
5. **The review and the baseline,** in parallel:
   - `factory-run design-reviewer --brief briefs/onboarding-survey-review.md --base <base> --input proposals/onboarding/current-system-v1.md --input proposals/onboarding/conventions-v1.md`
   - `factory-run builder --brief briefs/onboarding-baseline.md --base <base>`

   File the review under `reviews/design/`. No design checker runs. Without a design reviewer, the drafts go to the owner unreviewed, and you say so.
6. **Settling,** as in design-phase.md's steps 3 and 4, with rulings.
   - A question the repo can't answer goes to the owner.
   - The revision always comes, since it folds in the baseline. Its inputs are the drafts and the builder's `runs/<run-id>/report.md`.
7. **The base words.** Run `factory-guard --base-words <base>`, and record its words and its id count as one `[base words]` ruling.
8. **The owner approves, always,** whatever `gates.design` says. Show them:
   - both drafts' paths
   - the conventions as a diff against the existing `CLAUDE.md`, from `git diff --no-index`
   - the baseline, the rulings and the questions left
   - the base words

   Say that their yes covers both the text and its landing.
9. **The promotion,** in the integration worktree.
   - Copy `current-system-vN.md` byte for byte to `<promote.design-dir>/current-system.md`, and commit it alone as `docs: current system`.
   - Check that each `CLAUDE.md` the drafts change is byte for byte the one at the base, with `git -C <integration> diff --quiet <base> HEAD -- CLAUDE.md`. If it isn't, the draft is stale: a revision, never an overwrite.
   - Copy the conventions into place, and commit them as `docs: conventions`.
   - Run `factory-guard <base>..work/onboarding`, handled as for any promotion. Mark both drafts promoted in `STATUS.md`.
10. **The landing,** by final-and-merge.md's rules.
    - Run the readiness check.
    - If the main branch moved, first check whether its new commits change a `CLAUDE.md` the drafts change: `git -C <repo> diff --quiet <base> <main-branch> -- CLAUDE.md` exits 1 when they do. Then the conventions draft is stale: a revision against the new file, and the owner again, never a merge over it.
    - Otherwise `merge --no-ff` the main branch in, and run the baseline builder again at the new head. A changed baseline means a revision, and the owner sees the differences before the landing (R42).
    - There is no final review, and no suite run beyond that baseline re-run: the change is two documents.
    - Then `git -C <repo> merge --ff-only work/onboarding`, and `factory-guard --base-words <main-branch>`: new words are a ruling.
    - Ledger the landing. `git -C <integration> switch --detach`, then `git -C <repo> branch -d work/onboarding`. The next step is the intake.
11. **A re-survey.** Its slug is `resurvey<yyyymmdd>`, as `resurvey20261201`, and it runs the same flow, waiting for the integration worktree like any work.
    - `current-system.md` is rewritten whole, and the owner sees the diff.
    - `CLAUDE.md` is only added to.
    - The baseline is run again.

**Elsewhere:**
- **SKILL.md:** the lifecycle map gets an `Onboarding` row, between Setup and Intake, linking [onboarding.md](references/onboarding.md). The Intake row's code-root check holds only when there was no onboarding.
- **ledger.md:**
  - `<where>` gains `onboarding`, with an example entry `## 2026-11-25 09:10 — onboarding: started`.
  - `STATUS.md` gains the lines `current-system-v1: under review` and `conventions-v2: promoted 1a2b3c4`.
  - The `[base words]` ruling form, with an example.
- **learning.md:** "Always the owner" gains a change of `scope`.

- [ ] **Step 1: Add the anchors** to `test/skills.test.ts`.
  - `LIFECYCLE` gets an `onboarding.md` entry, holding:
    - `onboarding: survey the existing code`
    - `git -C <repo> worktree add -b work/onboarding ~/.factory-worktrees/<project>/integration <main-branch>`
    - `proposals/onboarding/current-system-v1.md`, `proposals/onboarding/conventions-v1.md`
    - `this is a survey review`, `survey1`
    - `factory-guard --base-words <base>`, `docs: current system`, `docs: conventions`, `factory-guard <base>..work/onboarding`
    - `git -C <repo> merge --ff-only work/onboarding`, `branch -d work/onboarding`
    - `resurvey<yyyymmdd>`, `git -C <repo> ls-files`, `2,000`, `scope:`, ``whatever `gates.design` says``
  - SKILL.md holds `| Onboarding |`.
  - ledger.md holds `— onboarding: started`, `current-system-v1: under review` and `[base words]`.
  - learning.md holds ``A change of `scope` ``.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the coordinator onboards an existing codebase before the first intake`.

### Task 15: The design phase and the briefs against the current system

**Files:**
- Modify: `skills/factory-coordinator/references/design-phase.md`, `references/briefs.md`
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes Task 14's names, and Task 6's `scenario-in-base` and `--base-words`.

**What the prose says:**
- **design-phase.md:**
  - The top: a repo with work goes through [onboarding.md](onboarding.md) first. The intake's code-root check holds only when there was no onboarding.
  - The design draft's brief gives the current-system document's path, and `scope`, when there are any.
  - A design that changes files outside the scope goes to the owner, whatever `gates.design` says.
  - At a factory's first design with no onboarding, run `factory-guard --base-words <main-branch>`.
  - After every promotion's guard, run `factory-guard --base-words work/<slug>`.
  - Words new since the last `[base words]` ruling get a ruling of their own, listed in the next summary.
  - Scenarios:
    - The writer's brief adds the current-system path.
    - Copy the second file with `cp runs/<run-id>/output/scenarios-existing.md scenarios/<milestone>-existing.md`.
    - At the scenario check, a `scenario-in-base` hit sends the file back for new guard values, as for `scenario-format`.
- **briefs.md:**
  - The modes table gets two rows: Survey (architect; the brief says "survey") and Survey review (design reviewer; "this is a survey review").
  - An `## Onboarding` section lists each brief:
    - **The survey:** the project's name; the scope; whether a `CLAUDE.md` exists; the path `current-system.md` will have; where the conventions go.
    - **The survey review:** the project's name, the scope, and `<doc>` `survey1`.
    - **The survey's revision:** the decisions, with the drafts and the baseline report as inputs.
    - **The baseline:** in the merge check's form, the build and the full suite with the survey's commands, given in your words; change nothing; commit nothing. For each command: the counts passed, failed and skipped, each failing test's name with its first error line, and what couldn't run and why. With a scope, the folder's tests where the tooling can select them.
  - The architect's design brief, and the scenario writer's, add the current-system document's path. The latter is placed before "Never the plan".
  - The verifier's "every scenario so far" includes each `<m>-existing.md`.

- [ ] **Step 1: Add the anchors.**
  - `LIFECYCLE`'s `design-phase.md` entry gains `[onboarding.md](onboarding.md)`, `factory-guard --base-words <main-branch>`, `factory-guard --base-words work/<slug>`, `cp runs/<run-id>/output/scenarios-existing.md scenarios/<milestone>-existing.md`, `scenario-in-base`, `outside the scope` and `[base words]`.
  - `MODE_WORDING` gains `["architect", "survey"]` and `["design-reviewer", "this is a survey review"]`.
  - briefs.md holds `## Onboarding`, `first error line` and `current-system.md`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.** `the scenario writer's brief names the design, never the plan` must still pass.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: designs, scenarios and briefs account for the current system`.

### Task 16: Milestones, the final review and the merge, and runs, with the baseline

**Files:**
- Modify: `skills/factory-coordinator/references/milestones.md`, `references/final-and-merge.md`, `references/runs.md`
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes Tasks 14 and 15's names, and the baseline's pointer line (Task 11).

**What the prose says:**
- **milestones.md:**
  - The verifier's inputs include `scenarios/<m>-existing.md`.
  - **Triage:**
    - A failed scenario from `<m>-existing.md` gets a verifier re-run at the milestone's base: `factory-run verifier --brief <brief> --base <base> --milestone <milestone> --input scenarios/<milestone>-existing.md --input reviews/<milestone>/<run-id>-verifier.md`. Its brief says "this is a re-run" and gives the ids. Its `VER-` ids continue, and its report is filed under `reviews/<m>/`.
    - Passing there makes it a regression, to fix now. Failing there too means `ask the owner`, since fixing it is new scope.
    - New-behaviour scenarios never get the base re-run.
  - A test the baseline lists, failing or not running as it did there, isn't new breakage and is never triaged as one.
  - Every summary lists the baseline's gaps.
  - The quote-or-leak test shrinks to the case it still covers: words that were not at the range's base. Its existing anchors stay.
  - A `scenario-in-base` hit at a task's merge sends the scenario file back for new guard values.
- **final-and-merge.md:**
  - Triage's failed test run is "fix now" apart from the baseline's tests, each failing or not running as it did there.
  - The `coordinator` gate's test run "passed in full, apart from the baseline's tests, each failing or not running as it did there".
  - The floor's line becomes: a new failure, or a test that ran at the baseline and now can't, goes to the owner.
  - The merge-check builder names the baseline's tests as such.
  - After every fast-forward, run `factory-guard --base-words <main-branch>`: new words get a `[base words]` ruling.
- **runs.md:**
  - The command lines gain the survey, the survey review, `factory-run builder --brief briefs/onboarding-baseline.md --base <base>`, and the verifier's base re-run.
  - "Inputs, by role" gains the survey revision's inputs (the drafts and the baseline report) and the survey review's (both drafts).

- [ ] **Step 1: Add the anchors.**
  - `LIFECYCLE`'s `milestones.md` entry gains `--input scenarios/<milestone>-existing.md`, `a regression`, `never get the base re-run`, `the baseline's gaps` and `not at the range's base`.
  - Its `final-and-merge.md` entry gains `apart from the baseline's tests`, `ran at the baseline and now can't` and `factory-guard --base-words <main-branch>`.
  - runs.md holds `factory-run builder --brief briefs/onboarding-baseline.md --base <base>`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: milestones and the merge treat the test baseline's failures as known, and re-run existing-behaviour scenarios at the base`.

---

## Milestone 6: Documents and the onboarding trial kit

When this milestone is done, the README, the changelog and the design say what this work added, and the owner has a small trial kit for an existing repo.

### Task 17: The README, the changelog, the main trial's step 8, and the design's pointer

**Files:**
- Modify: `README.md`, `CHANGELOG.md`, `trial/runbook.md` (step 8), `docs/design/design.md` (§15)
- Test: `test/skills.test.ts`

**What the prose says:**
- **README:**
  - **Quick start:** an existing repo with work is onboarded before the first intake; a folder with code and no git is previewed, and made a repo on the owner's OK.
  - **How it works:** one paragraph on onboarding, and one line that text the repo already holds never trips the leak checks.
  - **Configuration:** `scope`.
- **CHANGELOG:** `## Unreleased` (R45), listing onboarding, `--git-preview` and `--git-init`, the base let-through, `--base-words`, and `auto-resume`.
- **trial/runbook.md, step 8:** a `report-text` hit can only be words that were not at the range's base. The `merge-base --is-ancestor` check stays for those.
- **design.md, §15:** an item 8, one line pointing to `2026-11-24-onboarding-and-auto-resume.md` and its section 6.

- [ ] **Step 1: Add the anchors**, in a test `the README, the changelog and the design say what this follow-up added`: the README holds `--git-preview`, `` `scope` `` and `onboard`; the changelog holds `## Unreleased`; design.md holds `2026-11-24-onboarding-and-auto-resume.md`; trial/runbook.md holds `not at the range's base`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the README, changelog and design describe onboarding and auto-resume`.

### Task 18: The onboarding trial kit

The kit is the onboarding trial of spec 9.2, which the owner runs at their own go, for a few dozen worker runs. This task builds the kit and runs none of it.

**Files:**
- Create: `test/trial/make-onboarding-fixture.ts`, `test/onboarding-fixture.test.ts`, `trial/onboarding/runbook.md`, `trial/onboarding/intake.md`

**Interfaces:**
- Produces `node test/trial/make-onboarding-fixture.ts --dir <path>`:
  - `parseFixtureArgs(argv: string[]): { dir: string }`
  - `makeFixture(dir: string): void`
  - `main(argv: string[]): number`: exit 0; 64 on a usage error; 65 when `<path>` exists and isn't empty, changing nothing
- The fixture is a small Node CLI, written from strings in the script (no fixture file in this repo), with no git:
  - `package.json`: name `sf-onboard`, `"type": "module"`, `"bin": {"notes": "bin/notes.js"}`, `"scripts": {"test": "node --test"}` (Node's default discovery finds `test/*.test.js` and skips `node_modules`), no dependencies
  - `README.md`: the commands `notes add <text>`, `notes list`, `notes done <n>` and `notes triage`; the store at `NOTES_FILE`, by default `~/.sf-onboard-notes.json`
  - `CLAUDE.md`, the owner's own, three lines: plain JavaScript as ES modules, no dependencies; run the tests with `npm test`; keep the CLI's output stable, since scripts read it
  - `CHANGELOG.md`, holding `SEC-2024-01`, a made-up advisory
  - `bin/notes.js`, `src/store.js`, `src/commands.js`, and `src/triage.js` (sorts open notes by `!` markers, with the word `triage` in its code)
  - `test/store.test.js` and `test/triage.test.js`, which pass, and `test/commands.test.js`, whose other tests pass and in which one test fails: `formatCount(1)` is expected to be `1 note`, and the code gives `1 notes`
  - `.env` holding `NOTES_SYNC_TOKEN=made-up-not-a-real-token`, and `node_modules/left-pad/{package.json,index.js}`

**What the runbook says** (`trial/onboarding/runbook.md`, in `trial/runbook.md`'s manner). The names are fixed: `sf-onboard`, `~/repos/sf-onboard` and `~/factories/sf-onboard`.
1. **Before you start:** the plugin is installed from the commit to try (the main runbook's step 1), and the three paths don't exist yet. Make the fixture with the script.
2. **Setup:** run `/software-factory:factory-setup sf-onboard ~/repos/sf-onboard`.
   - Check that `factory-init --git-preview ~/repos/sf-onboard` flags `.env` and `node_modules/`, and that setup offers the suggested `.gitignore`. Say yes to it, and to the commit.
   - Check that the first commit holds neither. This prints nothing:

     ```sh
     git -C ~/repos/sf-onboard ls-tree -r --name-only main | grep -E '^(\.env$|node_modules/)'
     ```

   - Before starting the coordinator, edit one tracked file, and leave it uncommitted.
3. **Onboarding:** start the coordinator.
   - Its readiness check stops on your edit and asks you, without touching it. Commit the edit yourself.
   - Then the survey, the review and the baseline run, with no `brief-leak` or `hidden-input` refusal.
   - At the approval, check:
     - the conventions show as additions only
     - the base words list `triage`
     - the baseline lists the one failing test
   - Approve. Both documents land by fast-forward.
4. **A small change:** paste [intake.md](intake.md), "add a `--json` flag to the list command". At the factory's design, agree to:
   - shape `tool`
   - `roles.scenario-writer.enabled: true`, `roles.verifier.enabled: true`, and `scenarios.depth: standard` (`tool` sets `none`)
   - `auto-resume: off`
5. **The `off` path:** ask once for `--simulate-limit-after 120` on a builder run.
   - The coordinator reports the stop with its reset time, and restarts nothing. A "go" before the reset gets the reset time; a "go" after it restarts the run.
   - Ask the coordinator what CronList shows, at the start, after the stop and at the end: never a check-in.
6. **The checks,** once the merge is done. Each is a command with the output that means it passed (R44):
   - `factory-config get auto-resume --workspace ~/factories/sf-onboard` prints `off`
   - `factory-guard <base>..main --workspace ~/factories/sf-onboard | grep -E '^(phrase|finding-id) '` prints nothing, `<base>` being the first commit (`git -C ~/repos/sf-onboard rev-list --max-parents=0 main`): the code's `triage` and the changelog's `SEC-2024-01` never hit. Any other kind of hit is judged as the main runbook's step 8 says.
   - `git -C ~/repos/sf-onboard grep -n 'The current system and the change' main -- docs/design` finds the design's section
   - `ls ~/factories/sf-onboard/scenarios` shows an `-existing.md` file
   - `grep -n triage ~/factories/sf-onboard/ledger/rulings.md` shows the `[base words]` ruling
   - `git -C ~/repos/sf-onboard diff <base>..main -- CLAUDE.md | grep '^-[^-]'` prints nothing
   - the final review's report puts the failing test under `Baseline`, and the merge went ahead with it

   The tools run by their paths in the plugin's `bin/`, as the main runbook's do.
7. **Optional:** the survey alone on a fresh clone of one real repo of the owner's choosing, stopping at the approval question, before anything lands.
8. **Clean up,** as the main runbook's step 9 does, for `sf-onboard`.

**`intake.md`:** the change in the owner's words. A `--json` flag on `notes list` prints the notes as a JSON array, with nothing else changing.

- [ ] **Step 1: Write the failing tests** in `test/onboarding-fixture.test.ts`:
  - `the fixture is a small Node CLI with no git, one failing test, a secret and a node_modules`.
    - The script run with `--dir <tmp>/sf-onboard` exits 0. The folder has no `.git`, and holds `.env` and `node_modules/left-pad/index.js`.
    - `src/triage.js` holds `triage`, and `CHANGELOG.md` holds `SEC-2024-01`.
    - `node --test --test-reporter=tap`, run in the fixture's folder with `HOME` and `NOTES_FILE` set to temp paths, exits 1, with `# fail 1` and `# pass` at least 3.
  - `factory-init --git-preview flags its .env and node_modules/`: run with `runBin` and a temp HOME, stdout holds `secret? .env` and `build? node_modules/`.
  - `a second run into the same folder exits 65 and changes nothing`; with no `--dir`, it exits 64.
- [ ] **Step 2: Run** `node --test test/onboarding-fixture.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the script, the runbook and the intake.** Every `factory-*` command in the runbook parses (`test/skills.test.ts` reads `trial/` recursively).
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the onboarding trial kit: a fixture repo, its runbook and its intake`.

---

## Milestone 7: Trial fixes

When this milestone is done, a filed report's quote of a document its own run was given passes the guard and the runner's check. Each design and plan has a budget from the project's `size`: the architect writes to it, the coordinator holds it with one cut, and the design reviewer judges it. The trial runbook has a short re-trial.

### Task 19: A run keeps its inputs, and a report's quotes of them aren't hidden

**Files:**
- Modify: `src/run/clone.ts`, `src/run/setup.ts` (`makeClone`), `src/guard/patterns.ts` (`loadPatterns`), `skills/factory-coordinator/references/runs.md` (the run folder's files)
- Test: `test/guard.test.ts`, `test/run.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes `loadPatterns(workspace, c)` as Task 4 leaves it.
- Produces `keepInputs(clone: string, runDir: string, inputs: string[]): void`, in `clone.ts` (R47).
  - It copies each staged `<clone>/.factory-input/<basename>`, a file or a folder, to `<runDir>/input/<basename>`.
  - With no inputs it makes no `input/`. A copy that fails throws `stage-failed`.
  - `makeClone` calls it right after `stageInputs`, before the worker starts.
- Produces `REPORT_RUN = /^(r\d{4,})-/`, in `patterns.ts`, matched against a report's file name (R48).
- `loadPatterns` takes each report's prose shingles, less those found in its run's copy, and only then adds them to `reportShingles`.
  - The copy is read when the name matches `REPORT_RUN` and `runs/<id>/input/` exists: every regular file under it, at any depth, as `tokens` of its text. Links aren't followed.
  - Finding ids are unchanged. The doc comment says so.

- [ ] **Step 1: Write the failing tests.**
  - In `test/guard.test.ts`, with `setup`'s workspace and two made-up sentences:
    - Q, `the export command writes each note as one line of plain text, oldest first`, and R, `a reader with thousands of notes waits on one unbuffered write for every line`.
    - `reviews/design/r0003-design-reviewer.md` holds both in its prose, outside code. `runs/r0003/input/design-v1.md` holds Q.

    The tests:
    - `a report's quote of its own run's input passes; its own words still hit`. A work commit adding `docs/design/notes.md` with Q gives `g.scan()` `[]`. One adding `src/a.ts` with `// ` and R gives `[{ kind: "report-text", where: "<sha7> src/a.ts:1" }]`.
    - `a report whose run kept no copy, or whose name names no run, hits on its quotes as before`. The report is filed instead as `reviews/design/r0004-design-reviewer.md`, with no `runs/r0004/`, and then as `reviews/design/notes.md`. With each, the commit with Q gives one `report-text` hit.
    - `a report quoting an earlier report it was given still hits on that report's own words`. `reviews/design/r0005-design-reviewer.md` holds R in its prose, and `runs/r0005/input/` holds r0003's report. The commit with R still gives `report-text`.
  - In `test/run.test.ts`, `a run keeps its staged inputs, and a report's quote of one doesn't stop its next version`:
    - A `design-reviewer` run with `--input proposals/notes/design-v1.md` (holding Q) and `--input proposals/pack` (holding `a.md`) exits 0. `runs/r0001/input/design-v1.md` and `runs/r0001/input/pack/a.md` equal their sources, and `input/` holds no `role.md` or `brief.md`.
    - A builder run with no inputs leaves no `runs/r0002/input`.
    - With `reviews/design/r0001-design-reviewer.md` holding Q in its prose, `architect --dry-run --input proposals/notes/design-v2.md` (holding Q) exits 0. Filed as `r0009-design-reviewer.md` instead, it exits 65 with `hidden-input`.
  - In `test/skills.test.ts`, `runs.md covers the run states, the exit codes and the refusals…` also wants `` `runs/<id>/input/` ``.
- [ ] **Step 2: Run** `node --test test/guard.test.ts test/run.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement,** as the Interfaces say. runs.md's list of a run's files gains `runs/<id>/input/`: the inputs as staged. The guard reads it, so the next version of a document that a report filed as `<run-id>-<role>.md` quoted isn't hidden. A report filed under any other name hits on its quotes as before.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: a run keeps its inputs, and the guard lets through a report's quotes of them`.

### Task 20: `size`, and the budgets it fills

**Files:**
- Modify: `src/config/resolve.ts`, `defaults/factory.md`
- Test: `test/config.test.ts`

**Interfaces** (R49):
- Produces `SIZES: readonly string[] = ["small", "medium", "large"]`.
- `PLAIN` gains:
  - `size`: one of `SIZES`
  - `budget.design-lines` and `budget.plan-lines`: `/^[1-9]\d{0,4}$/`
  - `budget.review-rounds`: `isDigit`

  `size` joins `PROJECT_ONLY`.
- `DEFINITION_KINDS` gains `sizes`. A `sizes.<size>.<key>` line is the defaults' alone, as a `presets.*` line is. Its name is one of `SIZES` and its key starts `budget.`, or it is `unknown-key`.
- `fillBudgets(values, sizes)` runs after `fillGates`. Each `budget.<key>` that no line sets takes the effective size's `sizes.<size>.budget.<key>`, with the source `size:<size>@project`.

- [ ] **Step 1: Write the failing tests** in `test/config.test.ts`:
  - `size fills the budgets no line sets, from the defaults' table`:
    - `size: small`, `medium` and `large` give `budget.design-lines` `300`, `800` and `2000`; `budget.plan-lines` `400`, `1200` and `2500`; and `budget.review-rounds` `1`, `2` and `3`. Each is from `size:<size>@project`.
    - With `size: small`, a profile line `budget.design-lines: 500` gives `500` from `profile`, and a project line `stages.building.budget.review-rounds: 2` gives `2` from `stage:building@project`.
    - With no `size`, `values` holds no `budget.*` key, and the CLI's `get budget.design-lines` exits 1 with `not-set: budget.design-lines`.
  - `size is the project's alone, and the budgets take only their forms`:
    - a profile line `size: small`, and a project line `stages.building.size: small`, each make `loadConfig` throw `project-only-key` (65)
    - a profile line `sizes.small.budget.design-lines: 100` throws `defaults-only-key` (65)
    - `size: tiny`, `size: unset`, `budget.design-lines: 0`, `budget.plan-lines: 100000` and `budget.review-rounds: 10` are each `bad-value` in `validate`
- [ ] **Step 2: Run** `node --test test/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `defaults/factory.md`:
  - The block gets `# Sizes (trial fixes §2)` and the nine `sizes.<size>.budget.*` lines.
  - The prose lists `size` with the project-only keys. It lists the three `budget.*` keys with the any-layer keys: the most lines of a design, the most lines of a plan, and the most full review rounds of each.
  - A section `## The sizes` gives the Global Constraints' table. The layering paragraph says the size fills only the budgets no line sets, as `autonomy`'s preset fills the gates.
  - "Only these defaults may set" gains `sizes.<size>.budget.<key>`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the size setting, and the budgets and review rounds it fills`.

### Task 21: The architect, the design reviewer and the design phase hold the budget

**Files:**
- Modify: `roles/architect.md`, `roles/design-reviewer.md`, `skills/factory-coordinator/references/design-phase.md`, `references/briefs.md`, `references/learning.md`
- Test: `test/roles.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes Task 20's keys.

**What the prose says:**
- **`architect.md`,** a paragraph `**Length.**` before `## Design`, for designs and plans alike:
  - A budget in lines from the brief is the document's size. To fit it, cut these first: restated code, alternatives already ruled out, and prose that repeats the brief.
  - Never cut a decision to fit. When the decisions need more, go over, and say why in the report.
  - A revision whose brief gives the budget and says "keep every decision, drop the rest" is a cut. Write the whole document again within the budget, with every decision kept.
- **`design-reviewer.md`:**
  - "What you are given" gains `**The budget:**` the document's budget in lines, when the brief gives one.
  - Proportion, in a design and in a plan: a document over its budget whose length is not carried by decisions is a Major finding. Such length is code written out, settled options argued again, or the brief repeated.
  - Word this in your own words: it shares no 10-word run with the architect's Length paragraph.
- **design-phase.md:**
  - **Design, step 1:** read `factory-config get budget.design-lines`, and give it in the architect's brief, every revision's included. `not-set` means no budget and no length step (R49).
  - **A new step after it, "The length":** count the version with `wc -l < proposals/<slug>/design-v<n>.md`.
    - Over budget, with this document not yet cut: a cut, before any check reads it (R51). It is a revision, `factory-run architect` with the version as its input. Its brief says "revise", gives the budget, and says "keep every decision, drop the rest". Its output is the next version, with its `STATUS.md` lines.
    - After the cut, a version over budget goes on as it is, and the reviewer judges its length.
  - **Step 2:** the design reviewer's brief gives the budget.
  - **Step 3** replaces "Revise until no Blocker or Major is open. A finding still open after two revisions goes to the owner" with rounds (R50), up to `factory-config get budget.review-rounds` (`not-set`: 2):
    - A round is one full review. Its Blocker and Major fixes get one scoped re-review, which isn't a new round. Minor findings are folded into the same revision, with no re-review.
    - A Blocker or Major the re-review leaves open starts the next round: a revision, then a full review. At the last round, it goes to the owner, with both sides in your words, as the floor says.
  - **Plan, steps 1 and 2:** `factory-config get budget.plan-lines`, the length step and the rounds, as for the design.
- **briefs.md:**
  - "The other roles" gives the budget, when it is set, in the architect's design and plan briefs and in the design reviewer's.
  - The modes table's Revision row adds the cut: the budget, and "keep every decision, drop the rest".
- **learning.md:**
  - "Designing the factory", step 2 becomes "Propose a shape and a size" (R52). It lists the three sizes, each with its budgets and a line on what it fits:
    - `small`: a tool, or a change of a few files
    - `medium`: an app or a service of several parts
    - `large`: many parts, or much at stake

    Say why in one line, and the owner confirms the shape and the size in one answer.
  - Step 5 writes `size: <size>` with `shape:`, and the example block gains `size: medium`.
  - "Always the owner" gains a change of `size`, or of a `budget.*` line: they set the factory's proportion.

- [ ] **Step 1: Add the anchors.**
  - `test/roles.test.ts`, `the architect fits a length budget, and the design reviewer weighs a document over it`:
    - architect.md holds `**Length.**`, `restated code`, `alternatives already ruled out`, `Never cut a decision` and `keep every decision, drop the rest`
    - design-reviewer.md holds `**The budget:**` and `not carried by decisions`
  - `test/skills.test.ts`:
    - `LIFECYCLE`'s `design-phase.md` entry gains `factory-config get budget.design-lines`, `factory-config get budget.plan-lines`, `factory-config get budget.review-rounds`, `wc -l <`, `keep every decision, drop the rest` and `isn't a new round`.
    - Its `learning.md` entry gains ``A change of `size` `` and `budget.review-rounds`.
    - `MODE_WORDING` gains `["architect", "keep every decision, drop the rest"]`.
    - `SETTING_SPAN` gains `size` and `budget`, so learning.md's `size: …` and `budget.…: …` spans go through `factory-config check`.
- [ ] **Step 2: Run** `node --test test/roles.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `node --test test/roles.test.ts test/dry-run.test.ts && npm test`. Expected: PASS. architect.md matches no `HIDDEN_WORDS`, and passes `prompt-leak`.
- [ ] **Step 5: Commit.** Message: `docs: designs and plans are written, cut and reviewed to the project's size`.

### Task 22: The re-trial, and the README, changelog and design on the trial fixes

**Files:**
- Modify: `trial/runbook.md`, `README.md` (Configuration), `CHANGELOG.md` (`## Unreleased`), `docs/design/design.md` (§15)
- Test: `test/skills.test.ts`

**What the prose says:**
- **trial/runbook.md,** a section `## The re-trial`, before "The steps" (R53).
  - The first trial stopped before any builder ran. The re-trial aims at what it didn't reach: the builder, the simulated limit, the merge and the guard at merge.
  - It follows the steps, with these changes:
    - **Step 4:** agree to `size: small` too. The coordinator proposes a size with one line on why; if it isn't `small`, ask for it.
    - **Step 5:** the message's second part becomes "when two tasks are merged into the work branch, stop and tell me".
    - **In place of steps 6–8,** these checks, each with the output that means it passed. The tools run by their paths in the plugin's `bin/`.
      - `factory-config get size --workspace ~/factories/sf-trial` prints `small`.
      - `factory-guard <main-branch>..work/<slug> --workspace ~/factories/sf-trial` exits 0 with `guard: clean (<n> commits)`.
      - `git -C ~/repos/sf-trial log --merges --oneline <main-branch>..work/<slug> | wc -l` prints `2`.
      - `grep -c 'replaced by' ~/factories/sf-trial/ledger/progress.md` prints at least `1`: the run the simulated limit stopped was started again.
      - `factory-config get guard.allow --workspace ~/factories/sf-trial` exits 1 with `not-set`: the review loop needed no exception. A value: note each phrase, with its ruling.
      - The design's and the plan's line counts, from `git -C ~/repos/sf-trial show work/<slug>:<path> | wc -l`, noted against 300 and 400. Over a budget, note whether the ledger shows the cut, and the reviewer's finding.
    - **Then step 9,** as written.
- **README, Configuration:** one bullet for `size` and the `budget.*` keys: what they hold, set with the owner at the factory's design.
- **CHANGELOG, `## Unreleased`:**
  - A filed review's quotes of the documents its own run was given no longer trip the guard.
  - `size`, with the design and plan budgets and the review rounds it fills.
- **design.md, §15:** an item 9, one line pointing to `2026-11-25-trial-fixes.md`. A report's 10-word runs found in its own run's inputs aren't hidden (§10, R17), and the design phase has a size and budgets.

- [ ] **Step 1: Add the anchors,** in a test `the re-trial, the README, the changelog and the design say what the trial fixes added`:
  - trial/runbook.md holds `## The re-trial`, `size: small`, `two tasks are merged` and `factory-guard <main-branch>..work/<slug>`
  - the README holds `budget.design-lines`, the changelog `budget`, and design.md `2026-11-25-trial-fixes.md`
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.** Every `factory-*` command in a fenced block of the runbook parses.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: a short re-trial at size small, and the README, changelog and design on the trial fixes`.

---

## Spec coverage

| Spec | Tasks |
|---|---|
| 4.1 when onboarding runs, "holds work", the first `next:` | 7, 14 (R32) |
| 4.2 a folder with code and no git | 8, 9, 10 (R33, R34) |
| 4.3 uncommitted changes | 7, 10, 14 |
| 4.4 the survey | 11, 14, 15 |
| 4.5 review, settling and approval | 12, 14, 15 |
| 4.6 the test baseline | 11, 14, 15, 16 |
| 4.7 promotion and landing | 13, 14 (R42, R43) |
| 4.8 scope | 1, 11, 14, 15 (R40, R41) |
| 4.9 text already in the repo | 3, 4, 5, 6, 16, 17 (R35–R39, R46) |
| 4.10 designs and scenarios after onboarding | 11, 12, 15, 16 |
| 4.11 a re-survey | 14 |
| 5.1 the setting | 1 (R41) |
| 5.2–5.6 off, on, the briefing, crashes, asking | 1, 2 |
| 5.7 and 9.3 the main trial at `on` | 2 |
| 6 amendments to the design | 2, 16, 17 |
| 7 left to the planner | R32–R46, Task 13 |
| 9.1 unit tests | every task |
| 9.2 the onboarding trial | 18 (R44) |
| Trial fixes §1, the guard and a review's quotes of its inputs | 19 (R47, R48) |
| Trial fixes §2, size, budgets, the cut and the reviewer's check | 20, 21 (R49–R52) |
| Trial fixes, the re-trial | 22 (R53) |
