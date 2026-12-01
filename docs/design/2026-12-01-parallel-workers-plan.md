# Parallel Workers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking; each task is implemented test-first and reviewed before it is merged.

**Goal:** Let the coordinator run a milestone's independent tasks in parallel waves, behind `parallel.mode: auto` in the owner's profile, with the dependency graph read from the approved plan, every merge onto a work branch made, checked and recorded by a new tool, `factory-merge`, and a task counted as merged only by its own recorded merge; released as 0.4.0 with migration `0002-merge-tool`.

**Architecture:**
- **Settings** (`src/config/resolve.ts`): `parallel.mode` (`off` | `auto`, `auto` only from the profile itself), the profile-or-defaults ceiling beside each cap in `Effective`, the project-only `parallel.shared-files`, their rows and notes.
- **The runner** (`src/run/`): the hold (`off`: committing roles one at a time) and the clamp (`auto`: each cap at most the owner's ceiling) in `prepare`; `commits` and `task` in the record; `--task` with its usage rules and `sibling-base`; at the bring-back, the run's own commits looked up in the product repo and written to `runs/<id>/own-commits` before the fetch, all under the runs' lock taken in turns of a second so a stop still ends the wait; no head for a branch with none of its own; the listing modes `--tasks` and `--drop`.
- **The shared records' code** (`src/work/`): the run records and own-commit files read and checked (`records.ts`), the workspace context and the approved plan with its drift check (`context.ts`, `approved.ts`), and what is merged, `in-work`, dropped and unrecorded (`merged.ts`), used by `factory-plan`, `factory-run`, `factory-merge`, `factory-branch` and `factory-land`.
- **`factory-merge`** (`src/merge/`, `bin/factory-merge`): the twelve steps under the runs' lock, with the nonce trailer and its check, adoption, and `--main`; its allow rule replaces the coordinator's raw `git merge` rule, in new workspaces and through migration 0002.
- **The graph** (`src/plan/`): the `Depends on` and `Alone` lines, the Files and Interfaces spans, edges, barriers, the first open milestone and its waves; `graph <plan>` (plain) and `graph --work <slug>`, `task --work <slug>`; the three `dependency-*` refusals in `check`.
- **The skill:** a new reference, `parallel.md`, and the line changes of design section 9 in every reference that merges, briefs or names a slug; `roles/architect.md`'s two lines and `roles/task-reviewer.md`'s rule.

**Tech Stack:**
- Node ≥ 26.3 running TypeScript by type stripping: strict ESM, no build step, no runtime dependencies, `node:test`.
- bash 3.2 for `bin/factory-briefing`, POSIX sh for the other shims; git ≥ 2.40 (the design's experiments ran on 2.54.0); macOS `sandbox-exec`.
- The stand-in `claude` and `copilot` only; never a real CLI.

**Spec:** `docs/design/2026-11-30-parallel-workers.md`, owner-approved on 2026-12-01 with all six of its recommendations as written. "Spec 6.4" below means its section 6.4; "S31" one of its security rulings (8.6); "call 22" one of its "My calls" (12); "10.1 #3" an item of its test list. The spec is binding: where this plan and the spec disagree, the spec wins, and the builder stops and says so. Where this plan decides what the spec leaves open, a ruling below says so.

## Global Constraints

**Where to work**
- Work only in the worktree `<repo>/.worktrees/parallel`, on branch `parallel-workers`. Commit per task; never push, tag or publish (Task 27 stops at the release commit).
- Tasks that run at once each get a worktree of their own, cut from the branch's head; they merge back one at a time, and `npm test` runs after each merge.
- Before `npm test`, unset every `GIT_*` variable the shell injects: `for v in $(env | grep -o '^GIT_[A-Z_]*'); do unset $v; done`. Leave no file outside the repo; temp folders come from the test helpers and are removed by them.
- No workspace of the owner's runs this branch's tools before Task 27's release commit: no local plugin install from this worktree, no dogfooding. A task's tests run only in temp workspaces. (The tools of a half-built branch would run `factory-merge` against no `blockedByWork`, or a workspace upgraded by a 0002 that later changes.)

**Platform and code** (`CONTRIBUTING.md`)
- macOS only. Node ≥ 26.3. Strict ESM, erasable syntax only (no `enum`, `namespace` or parameter properties). Relative imports end in `.ts`; type-only imports are `import type`. No `any`. No runtime dependency and no new dev dependency.
- Each CLI parses with `util.parseArgs` (`strict: true`, `allowPositionals: true`). Exits: 64 usage, 65 a refusal with its code, 70 `git-failed`, 75 `lock-busy` or a cap. No new exit code.
- Every git command over a tree a worker could have touched (the product repo, the integration worktree) goes through `pinnedGit` (`src/lib/pinned-git.ts`): the owner's git environment, the hooks pinned, fsmonitor off, reads with `--no-optional-locks`, every revision after `--end-of-options`. A `base`, `head` or `merged` from a record, and each `own-commits` line, is checked against `OID` (`src/guard/repo.ts`) before it reaches git, its standard input included (spec 6.4, "Git in these tools"). `<slug>` is checked by `WORK_SLUG` at parse time, before any path or revision.
- A worker-chosen name (a branch, a file path from a worker's tree, a report's text) never appears inside a command the factory prints for the coordinator to run. Printed commands use run ids and slugs, which the tools check. Where a refusal's text quotes a worker-chosen value (a conflicted file's path, the branch the integration worktree is on, git's first `error:` line), it goes through `escaped` (`src/lib/escape.ts`) and is bounded (at most 10 names, then `and <n> more`), never as part of a command.
- The tools read no time, date or nonce from the environment or a flag. `ownerGitEnv` (`src/run/clone.ts`) is not changed by this plan: it strips `GIT_*` and `XDG_*` but `GIT_CONFIG_NOSYSTEM`, so a `GIT_COMMITTER_DATE` in the caller's environment never reaches the tools' git. `pinnedGit` runs `git` by name, found on the `PATH` it passes on; so a test that needs a fixed commit date puts a stand-in `git` first on `PATH` (below), never a seam in the tool.
- A stand-in `git` in a test is a script in a `mkdtemp` folder the test removes, which sets what it must and `exec`s the absolute path of the real git (read once with `command -v git` before `PATH` changes); every helper child process a test starts (a lock holder, a gated worker) is killed in `t.after`, and every wait on one is bounded.
- The coordinator runs no git command of the new checks itself, and never `git log` (spec 3).

**The owner's rules**
- Never run the real `claude` or `copilot`, `sudo`, or `git push`. Tests use a temp `HOME`, the stand-in `claude` and `copilot`, and temporary repos; they never touch the real `~/.claude`, `~/.copilot`, `~/.config`, `~/factories` or `~/.factory-worktrees`.
- Logs, records and outputs carry ids, codes, counts, shas and durations only. The nonce is written nowhere: no log, record, output or workspace file (spec 6.4, "The nonce").
- Fixtures are synthetic. Docs name no person, email or local path (`<repo>`, `~`, `<home>`), use they/them, and claim no more than the evidence (each doc sentence a task adds is pinned by a test line).
- Models per role: implementers Sonnet at `high`; code review Opus at `xhigh`; security review Fable at `high` (tasks marked **security** below). Fable never implements.

**Tests**
- `npm test` and `npm run typecheck` pass at the end of every task.
- A Claude-only install behaves as 0.3.0's but for the eight changes of spec 2's anti-goals: `test/fixtures/claude-0.2.0/` never changes and `test/claude-path.test.ts` stays green (the sandbox narrowing of spec 8.2 is deferred, owner's question 5; R116).
- `test/templates.test.ts` doesn't change: the coordinator's allow rule lives in `.claude/settings.json`, which `coordinatorRules` (`src/init/permissions.ts`) builds and no template file holds (`templates/workspace/.claude/settings.json` is a fixed list of five tools, none of them `git`), so 0002 changes no template (R118). Spec 10.1 #10's template test is met by `test/permissions.test.ts` and `test/upgrade-0002.test.ts` (both Task 16).
- Tests of a tool's refusals run the real entry where the spec's control is a whole-tool property (the nonce, the never-shared nonce, the hooks): `bin/factory-merge` as a child process, with no environment seam. An in-process `MergeIo` stub is used only for a branch no child can reach (a chosen nonce, a crash between steps).

**Values from the spec**
- Release 0.4.0, in the five version fields (`package.json`, `package-lock.json` twice, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`); the README's Status section starts `Version 0.4.0.`; one migration, `0002-merge-tool`.
- Keys (6.1): `parallel.mode` (`off` | `auto`, default `off`; `off` from any layer, `auto` from the profile itself only, never one of its stage lines); `parallel.builders` (1 to 9, default 1); `parallel.checks` (1 to 9, default 3); `parallel.shared-files` (repo paths separated by `,`, a trailing `/` names a folder; no default; project only, joins `PROJECT_ONLY`, elsewhere the load-time throw `project-only-key`, 65).
- Rows (6.2), each `<code>: <key> = <value>  (<source>)`, every run `bad-config` while one stands: `parallel.mode` `bad-value` (not `off` or `auto`); `parallel.mode` `parallel-outside-profile`, with `profileOnlyProblem`'s message "it is honoured only from the owner's profile, ~/.config/software-factory/profile.md, never a stage line: the owner adds it there"; `parallel.shared-files` `bad-value` (an entry empty, absolute, `~`-based, holding `..`, or a glob character).
- Notes (6.2), after the problems, exit 0 alone:
  - `note parallel-off: parallel.builders = 3  (project)`
  - `note parallel-narrow: parallel.mode = auto  (profile)`
  - `note parallel-clamped: parallel.builders = 9  (project), honoured 2  (profile)`
  - `note parallel-clamped: parallel.checks = 5  (stage:hardening@profile), honoured 3  (defaults)`
- `show` (6.3): `parallel.builders = 2  (profile)`, `parallel.mode = off  (stage:hardening@project)`, a clamped cap `parallel.builders = 2  (profile, clamped)`, `parallel.shared-files = docs/api/, test/helpers/fixtures.ts  (project)`.
- The cap messages: `… under parallel.builders: 2 (clamped from 4 to the owner's profile); …`, and under `off` the suffix `(parallel.mode is off)`.
- `bad-role` (65): "commits: true needs kind: builder".
- Run refusals: `sibling-base` (65); usage errors (64) for a malformed `--task`, `--task` without both `--work` and `--milestone`, and a committing run with `--milestone` and no `--task`; `lock-busy` at the bring-back is a run failure (`failed`, `fetched: false`, its clone kept); a signal during the bring-back's wait for the lock ends the run `stopped` with the signal as its reason, `fetched: false`, its clone kept; a failed lookup of the run's own commits is `collect-failed` (R137).
- `plan-drift: work/unitconv:docs/plans/unitconv.md differs from proposals/unitconv/plan-v2.md (promoted 1f2e3d4); last changed in 7c8d9e0`.
- Graph refusals (65): `plan-unpromoted`, `plan-drift`, `unrecorded-merge`, `ancestry-unknown`, `dependency-forward`, `dependency-missing`, `dependency-unreadable` (the last three in `check` too).
- Barrier reasons: `no-depends`, `no-files`, `bare-name <span>`, `not-a-path <span>`, `glob <span>`, `unreadable-interfaces`, `alone`, `unmerged-dependency <m>`. Manifest groups: `package.json` with `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock` or `pnpm-lock.yaml`; `go.mod` with `go.sum`; `Cargo.toml` with `Cargo.lock`; `pyproject.toml` with `poetry.lock` or `uv.lock`; `Gemfile` with `Gemfile.lock`; `Package.swift` with `Package.resolved`; `composer.json` with `composer.lock`; every path under a folder named `migrations`. An extension is a `.` after the first character, then 1 to 10 letters or digits.
- `factory-merge`'s outputs: `r0057 T5 merged in 4c5d6e7 onto work/unitconv 6f7a8b9; line r0057; 3 commits; 11 other runs, 1 head missing` (its counts as R141 defines them); `r0057 T5 already merged in 4c5d6e7`; `r0057 T5 adopted 4c5d6e7`; `up to date` (`--main`).
- `factory-merge`'s refusals (65 unless marked): `unknown-run`, `bad-run-record`, `run-live`, `not-mergeable`, `no-head`, `not-on-work`, `integration-dirty`, `in-work`, `unrecorded-merge`, `sibling-ancestor`, `merge-conflict`, `plan-drift`, `guard-hit`, `no-integration`, `upgrade-pending`, `git-failed` (70), `lock-busy` (75). Their texts: `in-work: r0057's head 3a4b5c6 is on work/unitconv with no merge of its own; ask the owner`; `sibling-ancestor: r0065 (T6) is based on r0057's head 3a4b5c6 (T5)`; `sibling-ancestor: r0066 (T7) brings in 2b3c4d5, an own commit of r0057 (T5)`; `merge-conflict: r0064 (T8) and work/unitconv 6f7a8b9 conflict in src/cli.ts, test/cli.test.ts; nothing was written`; `unrecorded-merge: 4c5d6e7 on work/unitconv merged r0076's head (T6) with no record; factory-merge r0076 adopts it if it passes, else ask the owner`.
- The merge messages: `-m 'Merge factory/r0057 (M2 T5) into work/unitconv' -m 'Factory-Merge: <nonce>'`; `--main`'s `-m 'Merge <main-branch> <sha7> into work/<slug>' -m 'Factory-Merge: <nonce>'`. The nonce is 32 hex from `crypto.randomBytes(16)`, drawn per try; at most three tries, each undone by `git reset --keep T` once `rev-parse HEAD` is checked to be the merge just made.
- The git forms (spec 6.4, "Git in these tools"; `src/lib/pinned-git.ts`, `createWorkBranch` in `src/branch/cli.ts`): in the product repo, `g = pinnedGit(repo, env)`, which runs `git -C <repo> -c core.hooksPath=<common>/hooks -c core.fsmonitor=false …` (`repoHooks`, `src/init/permissions.ts`) with `ownerGitEnv(env)`, and reads with `--no-optional-locks`; in the integration worktree, `g.run(integration, ["--git-dir=<gitDir>", "--work-tree=<integration>", <subcommand>, …, "--end-of-options", <revisions>])`, that is `git -C <integration> -c core.hooksPath=<common>/hooks -c core.fsmonitor=false --git-dir=<gitDir> --work-tree=<integration> <subcommand> … --end-of-options <revisions>`, where `<gitDir>` is the folder `checkIntegration` returned (never what the `.git` file says later) and `<integration>` its real path, exactly as `createWorkBranch` builds it. Task 13a exports `checkIntegration` and adds one helper in `src/merge/cli.ts`, `inIntegration(g: PinnedGit, gitDir: string, integration: string): { run(args: string[]): RunResult; read(args: string[]): RunResult }`, which puts those two flags first; Tasks 13b and 14 use it. (Task 16's exported `pinnedIntegrationGit` is another thing: the permission rule's string.)
- `--tasks` (6.4): run lines `run <id> <role> T<n>|F<n>|suite|- <milestone>|- <state>[ <handled>] base <sha7> head <sha7>|- merged <sha7>|in-work|unmerged|missing|-`, in id order; then `task <n> merged|in-work|live|dropped|ended` in plan order; then `merged: …`. Before the run lines: `unrecorded-merge <sha7> <run>|-` lines and any `plan-drift: …` line. Exit 0; `ancestry-unknown` and `bad-run-record` print nothing else.
- `--drop` (6.4): prints `run <id>: <state>, handled: dropped (T<n>)`; refuses `unknown-run`, `bad-run-record`, `not-a-task`, `run-live`, `already-handled`, then `not-latest: r0057 is not T5's latest run; drop r0059`; `scrub-incomplete` records nothing.
- `factory-branch`'s `slug-used` (65); its runs.md hint "A slug an earlier work used: name the work again, as design-phase.md says; never delete its records". Migration 0002's `work-in-flight` (65, the upgrade's own).

## Planner's rulings

Rulings continue the previous plan's R95–R111, in its form: `Ruling: <what> — <why> — <cost if wrong>`.

- R112. Ruling: Spec 11's "module of their own" for what the tools share is `src/work/`, in four files: `records.ts` (the records and own-commit files, read and checked; Task 5), `context.ts` (the workspace's checks before any git, shared by every records tool; Task 10), `approved.ts` (the promote line, the approved copy and the drift check; Task 10) and `merged.ts` (merged, `in-work`, dropped, and the check of the work branch's merges; Task 11). — Each piece then has one task, one test file and one reviewer, and Tasks 10 and 11 can run beside each other. — None.
- R113. Ruling: `factory-merge`'s nonce comes from `MergeIo.nonce: () => string`, `() => randomBytes(16).toString("hex")` in `bin/factory-merge`'s entry and set only by tests in the process, as `RunIo.faultAt` is; nothing reads it from the environment or a flag (call 30), and no time or date either: the tool reads none from the environment or a flag, and `ownerGitEnv` is not changed, so the caller's `GIT_COMMITTER_DATE` never reaches its git. The tests of the controls that make the nonce safe (the pre-mint, the never-shared nonce) run `bin/factory-merge` as a child, through that entry, with nothing stubbed (Task 13b). — The spec's test of the retry needs a chosen nonce, and a variable or flag is something a worker or the coordinator could set. — None.
- R114. Ruling: `bringBranchBack` becomes `async` and takes `runsDir`, `stopped: () => boolean` and `lockWaitMs?` (R140). `stopped` is true once the `Stopper` (`src/run/stop.ts`) has a signal the run must answer now: a first signal after the worker ended (today's `late`), or a second signal at any time (`hurried`: the owner who stopped the run during its worker and then signals again, whose first stop alone lets the bring-back wait, as 0.3.0 brings back a stopped run's branch; re-review N4). `main.ts` passes `() => stopper.late !== undefined || stopper.hurried`. The loop: `withLock(runsDir, step, 1000)` (`withLock` itself unchanged, its own wait one second, spec 6.4); on `lock-busy`, `await turns()`, then ask `stopped()`: true returns `{ stopped: true }` with nothing looked up, written or fetched; else, once `lockWaitMs` has passed since the first try, it throws `lock-busy` (75) with the last try's message, its `for over 1 s` (`withLock`'s own one-second wait) replaced by the whole wait, `for over <lockWaitMs / 1000> s`, so the holder's pid and the fix stay and the wait is the true one (re-review N5); else it tries again. `stopped()` is asked only after a failed try, so a signal that comes before an uncontended first try finds the lock taken and stays `late`, as today, and a run hurried before its bring-back still brings its branch back when the lock is free. It returns `{ head }`, `{ stopped: true }` or `null`. `collect` (`src/run/collect.ts`) passes `stopped` through and returns `got.stopped`; `main.ts` then ends the run with `fetched: false`, the clone kept, no `late` note, and the state and reason of the stop that came first: `stop`'s when the run was stopped during its worker (a signal, the time cap or the simulated limit, which the hurry cut short), else `stopped` with the late signal as its reason; its exit code is that state's, as for a stop mid-run. It overrides the `late` note (`main.ts` "came after the worker had ended") and the `ended` half of `state = stop?.state ?? ended`. — The spec's wait never blocks a stop (call 31; L374, "a stop is answered within a second"); a callback keeps `clone.ts` free of the `Stopper`. — None.
- R115. Ruling: `RunRecord` gains `merged?: string` in Task 5, before anything writes it, with `checkedRun` checking it as a sha; only `factory-merge` writes it (Task 13a). — Tasks 11, 13a and 13b can then be built against one type. — None.
- R116. Ruling: The sandbox narrowing (spec 8.2 #4, 10.1 #8's second half) is not planned: the owner deferred it to 0.4.x (question 5). — The spec's recommendation, approved. — None for 0.4.0.
- R117. Ruling: The live trial (10.4) is the owner's, after Task 27, and no task of this plan; the plan's last section lists its pass checks for them. — Spec 10.4's heading. — None.
- R118. Ruling: Migration 0002's `templates` is `[]`: it changes the workspace's `.claude/settings.json`, which `coordinatorRules` builds and no template file holds (`templates/workspace/.claude/settings.json` allows five `factory-*` tools and no `git`). `test/templates.test.ts` doesn't change; spec 10.1 #10's "the template" is the settings `factory-init` writes, tested in `test/permissions.test.ts` and `test/upgrade-0002.test.ts` (Task 16). — Migration 0001's settings step is built the same way. — If the upgrade test of templates (`test/upgrade.test.ts`) expects a template per migration, Task 16 meets it then.
- R119. Ruling: Each task's tests go in a test file of its own where the code allows, named in its Files list; an existing test file is listed only where existing tests must change. — Two tasks that run at once never edit one test file. — None.
- R120. Ruling: `factory-config check` does not give 0002's owner note (spec 6.4's "may"). — Optional in the spec; a second reader of `.claude/settings.json` in `factory-config` is new surface. — An owner who adds a covering rule after the upgrade gets no note; the `unrecorded-merge` check still reports any raw merge it lets through.
- R121. Ruling: `--task`'s form is `TASK_FORM = /^(?:[1-9]\d{0,3}|F[1-9]\d{0,3}|suite)$/`, exported from `src/run/args.ts`; a record's `task` is checked against it by `checkedRun`. — Plan task numbers start at 1; four digits is far beyond any plan, and a bound keeps the field a token. — None.
- R122. Ruling: `parallel-cap`'s message adds `(parallel.mode is off)` only when the hold lowered the cap (a line above 1); the clamp's wording is `(clamped from <n> to the owner's profile)` or `(clamped from <n> to the defaults)`, by the ceiling's source. — The suffix explains a refusal the line alone doesn't. — None.
- R123. Ruling: `factory-config get parallel.builders` and `get parallel.checks` print the honoured cap, as `show` does; `get` of any other key is unchanged. — The skill reads the width by `get`, and a value the runner won't honour would mislead it. — None.
- R124. Ruling: Every new record carries `commits: true | false`; a record without it (before 0.4.0) counts by its `kind` as today. — `capsOf` then counts a live run by its record alone. — None.
- R125. Ruling: An `own-commits` file is required wherever the record says it should exist: a record with a `commits` field (every 0.4.0 record, R124) and a `head` but no file is `bad-run-record`. The fallback (`git rev-list <head> ^<base>`) is only for a record with no `commits` field (before 0.4.0), and it is skipped when that head is `missing`; a record whose head is present uses it. — A deleted file must not turn a run's commits into nobody's (B's m8); `rev-list` exits 128 on a missing sha, which would make every records tool `ancestry-unknown` because of a pruned branch of an earlier work; a pre-0.4.0 record is another work's (0002 waits for no work in flight). — A worker that had fetched commits of a pruned pre-0.4.0 branch and brought them back would not be refused for them.
- R126. Ruling: Each feature task adds its own usage line to the README's usage block (the skill test holds them equal to the tools'); the README's prose (configuration, how it works, security, the commands that ask) waits for Tasks 25 and 26. — The usage test fails the moment a usage changes; the prose reads best written once. — None.
- R127. Ruling: The approved plan and its drift check are built in milestone 2a (Task 10), not milestone 3 where 10.2 lists the drift check. — `factory-merge`'s step 8 and `--tasks` need them, and 10.2 builds the tool in 2a. — None.
- R128. Ruling: S38's test (Task 7) is a pin: it is expected to pass on 0.3.0's code. A failure stops the build and goes to the owner. — S38 says Copilot's per-run home already holds; no code change is planned for it. — None.
- R129. Ruling: The new records tools share one entry, `workContext` (`src/work/context.ts`): `--leftovers`' checks of the workspace and the repo (`checkRegistered`, `useRecordedRepo`), with `checkUpgradeState` between them as `factory-merge`'s list has it, and the settings, before any git. `factory-merge`, `--tasks`, `graph --work` and `task --work` use it. `--leftovers` does not move onto it: it keeps its 0.3.0 checks (`src/run/control.ts`, `leftovers`: `checkRegistered` and `useRecordedRepo` only), and `src/run/control.ts` is unchanged. — Spec 6.4 asks for `--leftovers`' checks in `graph --work` (L264) and `--tasks` (L343), and lists `checkUpgradeState` for `factory-merge` (L294); one entry for the four new tools keeps them alike, and a records tool that reads a workspace another version's tools wrote fails closed. `--leftovers` must not gain `upgrade-pending` or `workspace-newer`: the 0.2.0 plan's R57 keeps `--close`, `--stop` and `--leftovers` working before an upgrade, "since a run has to be stoppable before an upgrade", and two existing tests pin it (`test/run.test.ts`, "a workspace upgraded by a newer plugin is refused, and --close, --stop and --leftovers still work"; `test/upgrade-0001.test.ts`'s last test, which expects `leftovers: none` with 0001 pending); spec 6.4 asks for no change to `--leftovers`. — `--tasks`, `graph --work` and `task --work` refuse `upgrade-pending` where `--leftovers` doesn't; the coordinator runs `factory-upgrade` first, as the refusal says.
- R130. Ruling: `factory-plan` gains no `--workspace`: its `--work` forms run from the workspace, as `factory-plan task` does today (spec 6.4). — The spec's usage. — None.
- R131. Ruling: Milestone 2's two parts are `### Part 2a: the control` and `### Part 2b: the coordinator's reads` headings, which the plan reader treats as ending the task above and leave the milestone open. — 10.2's split, readable by `factory-plan check`. — None.
- R132. Ruling: An Interfaces name is the leading identifier of a span, `/^[A-Za-z_$][\w$]*/`; tool names and refusal codes go only on nested lines under `Produces:`, never under `Consumes:`. — A code such as `plan-drift` reads as the name `plan`, which would make false edges. — None.
- R133. Ruling: No migration registry exists: `src/upgrade/migrations/` is read by file name, so 0002 is one new file. — The code. — None.
- R134. Ruling: `test/run-lifecycle.test.ts`'s "ten builders at once under parallel.builders: 3" test becomes an `auto` test, with `parallel.mode: auto` and `parallel.builders: 3` in a profile under the test's `HOME` (Task 3); its two tests with one builder stay as they are. — Under the hold, three builders at once need `auto`. — None.
- R135. Ruling: The skill's test lines are split by task: Task 24's in `test/skill-parallel.test.ts`, Task 25's in `test/skill-references.test.ts`, and the check that no reference holds a raw `git … merge` in `test/skills.test.ts` by Task 26, once every reference has changed. — Tasks 24 and 25 then run at once. — None.
- R136. Ruling: Waves below are the graph's, per milestone (spec 5.4: no task of milestone N+1 starts while N is open). The controller, building by hand, may start a task of a later milestone early when every task it depends on is merged, no running task shares a file with it and no Alone task is running (Tasks 7 and 20 depend on nothing; Task 10 depends only on Task 1), and it is reviewed as part of its own milestone. Task 21 is pulled forward only while no task that edits `README.md` runs. — Faster, and the stated lines make it safe. — A task pulled forward that turns out to need an unstated edge is held, as spec 7.6 holds a missing edge.
- R137. Ruling: A failure of the bring-back's own-commits lookup (`cat-file --batch-check` in the product repo exits other than 0, or prints a line that isn't `<sha> commit …` or `<sha> missing`) is `collect-failed`, as every other step of the bring-back's: the run `failed`, `fetched: false`, its clone kept. `ancestry-unknown` stays the records tools' code. — Spec 6.4's bring-back failures are "as for `collect-failed`", and runs.md already handles that code. — None.
- R138. Ruling: Task 13 of the first draft is split in two, labelled 13a and 13b, both Alone (A's M4). 13a is the tool's frame and every check: arguments, the context, steps 1-3 and 5-9 under the lock, a plain step-10 merge (the subject only, no trailer, no retry, `merge --abort` on a failure), `MergeIo.faultAt` before step 12, step 12's record through `writeAtomic`, and the success line, whose counts are all step 6's (R141). 13b is the security of the write: the nonce trailer, the own-commit check and its retry, step 11, and the tests of the pre-mint and the hooks, all between step 10 and `faultAt`. A's M4 put step 12 in 13b; it is in 13a because step 3's tests ("a second call", "a recorded merge moved off the branch") need a recorded merge, and a 13a that records nothing would leave each of its merges `unrecorded-merge` to its own step 5. Between the two commits no workspace runs the tool (Global Constraints). The labels keep every other task's number as both reviews cite it. `factory-plan`'s reader takes only `### Task <n>` headings, so `factory-plan check` on this file outlines 26 tasks and sees nothing of 13a and 13b, and once Task 20 is in, `check` refuses the file, since `Task 13b` in Task 14's Depends on line is no `Task <n>`; the controller builds by hand from the Depends on lines here (R136), each in 5.1's form with any note on a `Dependency note:` line of its own below it, and runs no `factory-plan` command on this file. — A's M4; renumbering 14-27 would break every cross-reference in both reviews. — If a tool must read this plan, 13a and 13b are renumbered first.
- R139. Ruling: `workState` takes what it reads, not a `WorkContext`: `workState(g: PinnedGit, repo: string, runsDir: string, slug: string, mainBranch: string, records: readonly RunRecord[]): WorkState`, calling `ownCommitsByRun` (Task 5) itself. — Task 11 then depends on Task 5 alone, beside Task 10 (A's M2); its callers (Tasks 13a, 14, 17, 22) get the values from `workContext`. — None.
- R140. Ruling: The bring-back's wait for the lock is `lockWaitMs`, an option of `bringBranchBack` and `collect`: by default the step timeout when one is given, else ten minutes (spec 6.4). A test sets it in the process, through `bringBranchBack`'s options or `RunIo.lockWaitMs` (beside `RunIo.faultAt`, set only by tests); no flag or variable does. — 10.1 #3's "lock held past the bring-back's wait (a short wait in the test)" needs it short in a test. — None.
- R141. Ruling: The success line's counts: `line` is the run ids of step 6.1's line, space-separated, in id order; `<n> commits` is step 6.2's commit set's size; `<n> other runs` is every run of any work off this run's line whose own commits were compared (a run with a `head` or an `own-commits` file); `<n> head missing` is how many of those have a recorded `head` git no longer has (each such run's own commits are its file's, or none, R125). — The spec gives the line, not its counts' definitions. — None.
- R142. Ruling: The plain `graph <plan>` prints `milestone <n>` on a line of its own before each milestone's block (`milestone 1`, its task and barrier lines, its waves; then `milestone 2` …), so a reader never takes one milestone's `wave 1` for another's. — Spec 6.5 shows one milestone's block; the plain form covers every milestone. — None.
- R143. Ruling on the Minors: every Minor of reviews A and B is applied in its task but these two, not taken. (a) B's m7 option of passing the merge's message by `-F -`, so the nonce is never in a process's argv: not taken. — B marks it optional; under the runs' lock no worker process runs git in the integration worktree, and the nonce is only useful before the merge is made (spec 6.4, "The nonce"). (b) B's pre-existing note that `rev-parse ${o.base}^{commit}` (`src/run/clone.ts`) has no `--end-of-options`: not taken. — Out of this plan's scope and not reachable: a base is OID- or slug-checked before it gets there. And R120 stands: `factory-config check` gives no 0002 owner note; 0002's own note reads `settings.local.json` too (B's m5, Task 16), and the README tells the owner never to answer a raw merge's prompt with "don't ask again" (Task 25). B's m10 is taken: 0002's owner note names each work marked stopped that still has commits its main branch lacks (Task 16), and the CHANGELOG's Upgrade line says such a work lands only after each of its merges is adopted (Task 26). — None of these weakens a control the spec asks for.
- R144. Ruling: Migration 0002 finds the product repo and the project as 0001 does, through one shared module, `src/upgrade/product.ts` (Task 16; outside `migrations/`, so `loadMigrations` never takes it for a migration). It takes 0001's private `productRepo(u)` and `projectName(u)`, with the helpers they use (`setting`, `refuse`, `isWorkTree`), and their return shapes, and adds `coordinatorPaths(u, repo, project): CoordinatorPaths`, the paths 0001's `mergedSettings` builds (`integration` is `<worktreesRoot>/<project>/integration`, `common` is `repoCommonDir(repo, u.env)`, `hooks` is `<common>/hooks`). 0001 imports all three back, with its behaviour and its tests unchanged. 0002's `blockedByWork`, `check`, `ownerNotes` and `apply` call them. A recorded repo is `checkRecordedRepo`'s, as before. A workspace that records none (a 0.1.0 workspace, with 0001 pending too) takes `factory.md`'s repo only after 0001's checks, all made before any git (`bad-config`, `repo-placement`, `repo-too-wide`, `repo-not-git`), and only then runs `pinnedGit` in it. Every refusal is a throw, which `planOf` reports. On a 0.1.0 workspace, 0002's plan reads 0.1.0's settings, which lack `factory-merge`'s rule, so its dry run lists `  merge .claude/settings.json`; by its `apply`, 0001 has written 0.4.0's rules, so 0002 changes nothing then and prints no line below `migration 0002-merge-tool: applied`. A missing `.claude/settings.json` reads as `{}`, as in 0001. — `src/upgrade/cli.ts`'s `upgrade` and `dryRun` plan every pending migration (`planOf`: `blockedByWork`, `check`, `ownerNotes`, `repoNotes`) before applying any. So on a 0.1.0 workspace 0002 is planned before 0001 records the repo, and `checkRecordedRepo` alone would throw `repo-unrecorded` (65): every 0.1.0 workspace would be refused, and `test/upgrade-0001.test.ts`, which runs the plugin's real migrations, would fail (re-review N1). Resolving the repo in two places would let 0002 run git in a repo 0001 refuses. — None.
- R145. Ruling: Task 26's raw-merge check is exact. It reads the coordinator skill's `SKILL.md` and every `references/*.md`: every line of a fenced block (`fencedLines`, any language, a trailing `\` joining the next line) and every inline code span of the other lines (a run of backticks to the next run of the same length, CommonMark's rule), each through `shellCommands`. A hit is a simple command whose first word is `git` (or a path ending in `/git`) and one of whose later words is exactly `merge`: `git -C <repo> merge-base …`, `merge-tree` and `git log --no-merges …` pass; a merge is a hit whatever global options come first (`git -C <integration> --git-dir=… --work-tree=… -c core.hooksPath=<hooks> merge --abort`), and so is one with an elided `…` before its `merge`. The exempt lines are pinned by file and full line text (trimmed), as `OWNER_ASKS`' `line` entries are, and each must be found, so a changed or stale exemption fails: SKILL.md's "**Commands run as written.**" paragraph as Task 24 leaves it (0.3.0's `git merge --ff-only` and Task 24's raw `git merge`, both in its list of commands that ask); parallel.md's S31 line as Task 24 writes it; and final-and-merge.md's "Never another kind of merge here, and never a `git merge` of your own onto the main branch." (L118, which Task 25 leaves as it is). Each forbids a raw merge rather than giving one. — Spec 10.1 #9's "no raw `git … merge` left in any reference" is call 23's last check in the docs; a loose check either fails on prohibitions the spec requires (SKILL.md's, parallel.md's S31 line) or is narrowed by the builder on the spot (re-review N2). "Any later word", not only the word after git's options, so neither an elision nor a global option the check doesn't know hides a merge. — A prohibition written with a code span on any other line fails the check until the task that writes it puts it on an exempt line or drops the span; Tasks 24 and 25 say so.
- R146. Ruling: `test/run.test.ts`'s "--input is staged; --milestone stored; --spike names spike/r0001" (L642) runs a builder with `--milestone M1` and no `--task`, which Task 4 makes a usage error (64). Task 4 lists that file. The test loses `--milestone M1` and its `milestone` assertion, and becomes "--input is staged; --spike names spike/r0001". — A spike takes no `--milestone` (spec L76), and `--task` on a spike is not a form the spec gives, so adding `--work … --task 1` would test a run the skill never makes. Storing `milestone` is covered by Task 4's first test, beside `task` and `work` (re-review N3). — None.

## File structure

```
src/config/resolve.ts             parallel.mode, the ceilings, shared-files, rows and notes (Task 1)
src/config/cli.ts                 show's clamped line, get's honoured cap (Task 1)
src/run/roles.ts                  commits: true needs kind: builder; committing (Task 2)
src/run/setup.ts                  capKey on committing, the hold and the clamp, --task's rules, sibling-base (Tasks 2-5)
src/run/status.ts                 RunRecord: commits, task, merged, handled dropped; writeAtomic (Tasks 2, 4, 5)
src/run/args.ts                   --task, --tasks, --drop (Tasks 4, 17, 18)
src/run/main.ts                   the record's new fields, the async bring-back, the new modes (Tasks 2, 4, 8, 17, 18)
src/run/clone.ts, collect.ts      the lock in turns, own commits, no head for none of its own (Tasks 8, 9)
src/run/tasks.ts (new)            --tasks (Task 17)
src/run/close.ts                  --drop (Task 18)
src/work/records.ts (new)         records and own-commit files (Task 5)
src/work/context.ts (new)         workContext (Task 10)
src/work/approved.ts (new)        the approved plan and plan-drift (Task 10)
src/work/merged.ts (new)          merged, in-work, dropped, the work branch's merges (Task 11)
src/work/status-file.ts (new)     readStatus, isStopped: STATUS.md's stopped line (Task 12)
src/merge/cli.ts (new)            factory-merge: its checks and merge (Task 13a), its nonce (13b), adoption and --main (14)
bin/factory-merge (new)           its shim (Task 13a)
src/branch/cli.ts                 slug-used (Task 12); checkIntegration exported (Task 13a)
src/land/cli.ts                   the work branch's merges at landing (Task 15)
src/init/permissions.ts           factory-merge in TOOLS, merge out of GIT_INTEGRATION, pinnedIntegrationGit exported (Task 16)
src/upgrade/migrations/0002-merge-tool.ts (new)   (Task 16)
src/upgrade/product.ts (new)      productRepo, projectName, coordinatorPaths: 0001's, shared with 0002 (Task 16, R144)
src/upgrade/migrations/0001-coordinator-settings.ts   imports them from product.ts (Task 16)
src/plan/task-lines.ts (new)      Depends on, Alone, Files and Interfaces spans (Task 20)
src/plan/graph.ts (new)           edges, barriers, waves (Task 21)
src/plan/cli.ts                   check's refusals, graph, graph --work, task --work (Tasks 20-22)
bin/factory-briefing              T<n>, F<n>, suite; dropped in re_handled (Tasks 6, 18)
roles/architect.md, roles/task-reviewer.md   (Tasks 23, 25)
skills/factory-coordinator/references/parallel.md (new), SKILL.md, and the references of spec 9 (Tasks 24, 25)
defaults/factory.md, README.md, CHANGELOG.md, docs/design/design.md, the version fields (Tasks 1, 26, 27)
test/*.test.ts                    one new file per task where the code allows (R119)
```

## Review Focus

1. **The own-commits lookup in `check.git`.** `check.git` reaches the product repo's objects through its alternates, so a lookup there finds every commit present and the list is always empty: no run has a head, every task `ended`, and `sibling-ancestor` never fires. Expected: the lookup is `git -C <repo> cat-file --batch-check` with the owner's git environment; a branch with two new commits has both as its own, a catch-up branch none. The test goes in Task 9, and checks the file's content, not only that it exists.
2. **A lock wait that blocks a stop.** `withLock` waits with `Atomics.wait`, so a single long call holds the event loop and the `Stopper`'s handlers never run. Expected: a SIGINT or SIGTERM sent while another process holds the lock ends the run `stopped` within two seconds, `fetched: false`, with no `own-commits` file and no `factory/<id>` ref; so does a second signal after a stop sent during the worker (the first stop alone lets the bring-back wait), the run keeping the first stop's reason; after the lock is taken a signal is `late`, as today; and the final `lock-busy` names the whole wait, not `withLock`'s one second. The tests go in Task 8.
3. **`--no-walk`'s order.** `git rev-list --no-walk --parents --stdin` prints newest first by commit date, not in input order; reading line `i` as input `i` pairs a merge with the wrong parents, and a mismatch is `bad-run-record`. Expected: each line is keyed by its first field; a test feeds three merges in an order that differs from their dates. The test goes in Task 11.
4. **The clamp.** Three ways to get it wrong: a profile stage line taken as a ceiling, the clamp applied under `off` (where the caps are any-layer), or `auto` let in from a project or stage line through the layer order. Expected: the ceiling is the profile's own line or else the defaults', clamping only under `auto`; `auto` from any other layer is `parallel-outside-profile` and every run `bad-config`. The tests go in Tasks 1 and 3.
5. **Migration 0002.** It must remove exactly the integration worktree's `merge` rule and add `factory-merge`'s, keep every rule of the owner's, change nothing on a second run, and leave no rule of its own that still allows a raw merge. Expected: run twice on a 0.3.0 workspace, the second run reports nothing to do; an owner's `Bash(git:*)` stays and is named in the owner note; a new workspace's settings and an upgraded one's agree. And `blockedByWork` fails closed: a run record, a work ref or a STATUS.md it can't read, or a git command that fails, refuses the upgrade (a throw, which `src/upgrade/cli.ts` reports), never passes it. A 0.1.0 workspace, which records no repo, plans 0002 before 0001 applies: 0002 finds its repo through 0001's checks (R144), so it upgrades through both migrations, is refused `work-in-flight` for unlanded work, and runs no git in a repo 0001 refuses. The tests go in Task 16.
6. **The nonce and the check after the merge.** Each control must be one the test fails without: the pre-mint test runs the real `bin/factory-merge` as a child, its workers through `factoryRun`, with no seam for the nonce or the date (a stand-in git fixes the date), and asserts its own control (the octopus is the tool's merge but for the trailer); step 11's test makes a `pre-merge-commit` hook `git add` a file, and expects `git-failed` with no record. The tests go in Task 13b.

## Task dependencies

Each task states its own `**Depends on:**` line, and `**Alone:**` where it changes what the product trusts (spec 5.1, 5.5); the controller reads those, not this section. The hot spots, the files more than one task changes, are planned in sequence through stated dependencies or kept apart by separate test files (R119):

| File | Tasks, in order |
|---|---|
| `src/run/setup.ts` | 2, 3, 4, 5 |
| `src/run/status.ts` | 2, 4, 5 |
| `src/run/main.ts` | 2, 4, 8, 17, 18 |
| `src/run/args.ts` | 4, 17, 18 |
| `src/run/clone.ts`, `src/run/collect.ts` | 8, 9 |
| `src/branch/cli.ts` | 12, 13a |
| `src/merge/cli.ts` | 13a, 13b, 14 |
| `src/plan/cli.ts` | 20, 21, 22 |
| `bin/factory-briefing`, `test/briefing.test.ts` | 6, 18 |
| `README.md` | 4, 13a, 17, 18, 21, 22, 25, 26, 27 |
| `test/skills.test.ts` | 13a, 16, 24, 26, 27 |
| `CHANGELOG.md` | 26, 27 |

**Waves, as the graph gives them per milestone** (spec 5.4: a barrier, here each Alone task, waits for every earlier task of its milestone and every later one waits for it; R136 for pulling a task forward). Milestone 2 is one milestone; its parts are headings only (R131):

| Milestone | Wave 1 | Wave 2 | Wave 3 | Wave 4 | Wave 5 | Wave 6 | Wave 7 | Wave 8 | Wave 9 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 1, 2, 7 | 3 | 4 | 5, 6 | | | | | |
| 2 | 8 (alone) | 9 (alone) | 10, 11, 12 | 13a (alone) | 13b (alone) | 14, 15 | 16 (alone) | 17 | 18, 19 |
| 3 | 20 | 21, 23 | 22 | | | | | | |
| 4 | 24, 25 | | | | | | | | |
| 5 | 26 | 27 | | | | | | | |

Task 15 depends only on Task 11, yet waits for 13a and 13b, which are barriers; Task 16 waits for every earlier task of milestone 2 and Task 17 for Task 16, as barriers order them. No two tasks of one wave share a file. Pulled forward by R136 where slots allow and no Alone task runs: Task 20 at any time; Task 10 once Task 1 is merged; Task 21 and Task 23 once Task 20 is merged, Task 21 only while no task that edits `README.md` runs. `factory-plan graph` can't check this table: the tasks 13a and 13b are no `### Task <n>` headings (R138), so the table is the controller's, by the rules above.

## Weights and reviewers

Weight picks the implementer's care (all implement on Sonnet at `high`): **mechanical** (a transcription), **integration** (wiring across modules), **judgment** (a decision the tests can't fully make). Every task gets the Opus `xhigh` code review; **security** marks a task for the Fable `high` security review too: it touches the sandbox, the permission rules, a merge, the records the merge trusts, or what a worker can reach.

| Task | Weight | Security |
|---|---|---|
| 1 The parallel keys, rows and notes | integration | security (S30, S37) |
| 2 Committing roles and `commits` | integration | security (S30) |
| 3 The hold and the clamp | judgment | security (S30, S37) |
| 4 `--task` | integration | |
| 5 Shared records and `sibling-base` | judgment | security (S31) |
| 6 The briefing's task | mechanical | |
| 7 Two Copilot homes (S38) | integration | security (S38) |
| 8 The bring-back's lock in turns | judgment | security (stop path, lock) |
| 9 Own commits | judgment | security (S31) |
| 10 The workspace context and the approved plan | integration | security (S39) |
| 11 What is merged | judgment | security (S31) |
| 12 `slug-used` | integration | security (records) |
| 13a `factory-merge`'s frame, checks and recorded merge | judgment | security (S31, S32, S39) |
| 13b The nonce and the check after the merge | judgment | security (S31, S32, call 30) |
| 14 Adoption and `--main` | judgment | security (S31) |
| 15 `factory-land`'s check | integration | security (S31) |
| 16 The permission rule and migration 0002 | judgment | security (permissions) |
| 17 `--tasks` | integration | |
| 18 `--drop` | integration | |
| 19 The resume tests | integration | |
| 20 The task lines and `check`'s refusals | judgment | |
| 21 Edges, barriers, waves and the plain graph | judgment | security (S34) |
| 22 `graph --work` and `task --work` | integration | security (S39) |
| 23 The architect's template | judgment | |
| 24 parallel.md, SKILL.md, milestones.md, runs.md | judgment | security (S31, S33-S37) |
| 25 The other references and the task reviewer | judgment | security (S31) |
| 26 README, CHANGELOG, design.md | judgment | security (the README's security section) |
| 27 Release 0.4.0 | mechanical | |

---

## Milestone 1: Settings and the runner

When this milestone is done, `parallel.mode` exists and only the owner's profile can turn it on; under `off` the runner holds committing roles to one live run whatever `parallel.builders` says, and under `auto` each cap is clamped to the owner's ceiling; a role file can't commit outside the builders' cap; every run records `commits` and, given `--task`, its task; a task's run can't start on another task's run (`sibling-base`); and the briefing names each live run's task.

### Task 1: The parallel keys, rows and notes (spec 6.1-6.3, S30, S37, call 1, call 10)

**Weight:** integration; security.

**Files:**
- Modify: `src/config/resolve.ts`, `src/config/cli.ts`, `defaults/factory.md`
- Test: `test/parallel-config.test.ts`

**Interfaces:**
- Produces: `PARALLEL_MODES` (`["off", "auto"] as const`), `ParallelMode`, `parallelMode(c: Effective): ParallelMode`
- Produces: `CapKey` (`"parallel.builders" | "parallel.checks"`, now exported from resolve.ts; `src/run/setup.ts` keeps its local copy until Task 3), `CAP_KEYS`
- Produces: `Ceiling` (`{ value: number; source: string }`), `Effective` (gains `ceilings: Map<CapKey, Ceiling>`, filled by `resolveLayers`)
- Produces: `honouredCap(c: Effective, key: CapKey): { value: number; source: string; clamped: boolean }`: under `auto`, the smaller of the effective value and the ceiling, `clamped` when the ceiling won; under `off`, the effective value, never clamped.
  - the rows `parallel-outside-profile` and `bad-value`, the notes `parallel-off`, `parallel-narrow`, `parallel-clamped`, and `project-only-key` for `parallel.shared-files` outside the project
- Produces: `sharedFiles(c: Effective): string[]` (the project's `parallel.shared-files` entries, trimmed, in order, a folder keeping its trailing `/`; `[]` with no line)
- Consumes: none

**Depends on:** none

- [ ] **Step 1: Write the failing tests** in `test/parallel-config.test.ts`, each with a temp `HOME` whose profile file (the layout's profile path) holds the profile lines, and a workspace whose `factory.md` block holds the project's:
  - `parallel.mode` with no line is `off  (defaults)`; `parallel.mode: off` from the project, a shape and a stage line is accepted; `bad-value` for `on`.
  - `auto` from the profile itself passes; `auto` from the project, from a shape, from a project stage line and from a profile stage line (`stage:hardening@profile`) each give `parallel-outside-profile: parallel.mode = auto  (<source>)` with the spec's message, and `factory-run` of any role is then `bad-config` (65). The layer order can't sneak it: the profile's `auto` with the project's `auto` too is still refused (the effective source is the project), and the profile's `auto` with the project's `off` is `off`, accepted.
  - `parallel.shared-files: docs/api/, test/helpers/fixtures.ts` in the project shows as 6.3 prints it, and `sharedFiles` returns `["docs/api/", "test/helpers/fixtures.ts"]` (`[]` with no line); the same line in the profile, a shape or the defaults is the `project-only-key` throw (65) for `factory-config show`, `get parallel.mode` and `check` alike; `bad-value` for each of an empty entry (`a,,b`), `/abs`, `~/x`, `a/../b`, `src/*.ts`, `src/?.ts` and `src/[ab].ts`; and `defaults/factory.md` holds no `parallel.shared-files:` line.
  - The ceiling: under `auto`, the project's `parallel.builders: 9` with the profile's `parallel.builders: 2` shows `parallel.builders = 2  (profile, clamped)`, `get parallel.builders` prints `2`, and `check` gives `note parallel-clamped: parallel.builders = 9  (project), honoured 2  (profile)`; with no profile line the ceilings are the defaults' 1 and 3 (`note parallel-clamped: parallel.checks = 5  (stage:hardening@profile), honoured 3  (defaults)` for a profile stage line, which is no ceiling); a project line below the ceiling is honoured as it is, with no note.
  - Under `off`, `parallel.builders: 3` from the project shows `3  (project)`, no clamp, and `check` gives `note parallel-off: parallel.builders = 3  (project)`; `auto` from the profile with `parallel.builders: 1` gives `note parallel-narrow: parallel.mode = auto  (profile)`. Notes alone exit 0.
- [ ] **Step 2: Run** `node --test test/parallel-config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `parallel.mode`'s rule is a rule on the value: `profileOnlyProblem` gains it for `auto` only, so `off` passes from anywhere; the ceiling is read from the profile layer's own lines, never its stage lines, else the defaults'. `parallel.shared-files` joins `PROJECT_ONLY` and is checked entry by entry with `isRepoRelative`'s rule plus the glob characters. `configNotes` gives the three notes after the existing ones, `parallel-clamped` under `auto` only. `show` and `get` print the honoured cap (R123). `defaults/factory.md` gains `parallel.mode: off` and prose for the four keys: that `off` holds committing roles to one, that `auto` counts only from the owner's profile, that both caps are clamped under `auto` to the profile's own line or else these defaults, and that `parallel.shared-files` is the project's, with no line here.
- [ ] **Step 4: Run** `node --test test/parallel-config.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(config): parallel.mode, its profile-only auto, the caps' ceiling and parallel.shared-files`.

### Task 2: Committing roles and `commits` in the record (spec 6.1's hold, 6.4's role parser, S30, call 9)

**Weight:** integration; security.

**Files:**
- Modify: `src/run/roles.ts`, `src/run/setup.ts`, `src/run/status.ts`, `src/run/main.ts`
- Test: `test/roles.test.ts`, `test/committing.test.ts`

**Interfaces:**
- Produces: `committing(role: Pick<RolePrompt, "kind" | "commits">): boolean` (`kind === "builder" || commits`), in `src/run/roles.ts`
- Produces: `RunRecord` (gains `commits?: boolean`, written on every new record, R124)
  - `bad-role` (65) "commits: true needs kind: builder"
- Consumes: none

**Depends on:** none

- [ ] **Step 1: Write the failing tests.** In `test/roles.test.ts`: `parseRoleFile` of a role with `kind: reviewer` and `commits: true` throws `bad-role` with the message above; `kind: builder` with `commits: false` loads; `builderRoles` leaves such a refused file out, and a run of it is refused `bad-role`. In `test/committing.test.ts`, through `factoryRun` with the stand-in `claude`: a builder run's `run.json` has `commits: true`, a task reviewer's `commits: false`. Pins, which pass before the change and must still pass after it (0.3.0's `capsOf`; `test/run-lifecycle.test.ts`): a custom role of `kind: builder` counts under `parallel.builders` (a second live one at `parallel.builders: 1` is `parallel-cap`) and gets the Fable rule as the plugin's builders do; a live record with no `kind` counts under its role file's kind, and under both caps only when the role can't be resolved.
- [ ] **Step 2: Run** `node --test test/roles.test.ts test/committing.test.ts`. Expected: FAIL for the new cases (the pins pass).
- [ ] **Step 3: Implement.** `capKey` takes the role (or a record's `kind` and `commits`) and calls `committing`; `capsOf` reads a record's `commits` beside its `kind`; `firstRecord` writes `commits`. No other behaviour changes in this task: the caps are still read as 0.3.0 reads them.
- [ ] **Step 4: Run** `node --test test/roles.test.ts test/committing.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): commits: true needs kind: builder; committing runs count as builders and record it`.

### Task 3: The hold under `off` and the clamp under `auto` (spec 6.1, S30, S37, 10.1 #2 and #3)

**Weight:** judgment; security.

**Files:**
- Modify: `src/run/setup.ts`
- Test: `test/parallel-runner.test.ts`, `test/run-lifecycle.test.ts`

**Interfaces:**
- Consumes: `honouredCap`, `parallelMode`, `CapKey`, `committing`
- Produces: `Plan` (its `cap` gains `why?: string`, the message's suffix: `{ key: CapKey; max: number; why?: string }`)
  - `parallel-cap` (75), with `(parallel.mode is off)` or `(clamped from <n> to the owner's profile)` / `(clamped from <n> to the defaults)` (R122)

**Depends on:** Task 1, Task 2

- [ ] **Step 1: Write the failing tests** in `test/parallel-runner.test.ts`, through `factoryRun` with stand-in workers held open by `waitFor`:
  - `off` (no line) with the project's `parallel.builders: 3`: the second live builder is `parallel-cap` (75) and its message ends `under parallel.builders: 1 (parallel.mode is off); start it again once one ends`, with nothing claimed; three live task reviewers at `parallel.checks: 3` all start (checks untouched by the mode).
  - `auto` from the profile with the profile's `parallel.builders: 2`: two builders run and a third is refused; with the project's `parallel.builders: 9` too, the third's message names `(clamped from 9 to the owner's profile)`; with no profile line for the cap and the project's 4, the second builder is refused, `(clamped from 4 to the defaults)`; a profile stage line `parallel.builders: 5` is no ceiling.
  - Under `off`, the project's `parallel.checks: 5` lets five checks run (any layer, as 0.3.0).
  In `test/run-lifecycle.test.ts`, the test "ten builders at once under parallel.builders: 3 → three run…" gains a profile with `parallel.mode: auto` and `parallel.builders: 3` (R134); its expectations stay.
- [ ] **Step 2: Run** `node --test test/parallel-runner.test.ts test/run-lifecycle.test.ts`. Expected: FAIL (the second builder under `off` starts).
- [ ] **Step 3: Implement** in `prepare`: the cap's key from `committing`, its max from `honouredCap`, then under `off` a committing run's max is `min(max, 1)`; `why` is set only when the hold or the clamp lowered the number. `checkCap` appends `why` to its message. The local `CapKey` gives way to the import.
- [ ] **Step 4: Run** `node --test test/parallel-runner.test.ts test/run-lifecycle.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): off holds committing runs to one; auto clamps each cap to the owner's ceiling`.

### Task 4: `--task` (spec 6.4's `--task`, call 14, R146)

**Weight:** integration.

**Files:**
- Modify: `src/run/args.ts`, `src/run/setup.ts`, `src/run/status.ts`, `src/run/main.ts`, `README.md`
- Test: `test/task-flag.test.ts`, `test/run.test.ts`, `test/runner-parts.test.ts`

**Interfaces:**
- Produces: `TASK_FORM` (R121), `RunArgs` and `RunRecord` (each gains `task?: string`)
- Consumes: `committing`

**Depends on:** Task 3

- [ ] **Step 1: Write the failing tests** in `test/task-flag.test.ts`:
  - `--task 5`, `--task F1` and `--task suite`, each with `--work unitconv --milestone M2`, are recorded as `task` in `run.json` beside `milestone` and `work`.
  - Usage errors (64), with no id claimed and no run folder made: `--task 0`, `--task T5`, `--task f1`, `--task 5x`, `--task ''`; `--task 5` without `--work`, and without `--milestone`; a builder run with `--milestone M2` and no `--task`. A task reviewer with `--milestone` and no `--task` still starts; one with `--task 5` records it. A run with neither flag records no `task`.
  In `test/run.test.ts`, "--input is staged; --milestone stored; --spike names spike/r0001" (L642), a builder with `--milestone M1` and no `--task`, which this task makes 64, drops `--milestone M1` and its `rec.milestone` assertion and becomes "--input is staged; --spike names spike/r0001" (R146); its other assertions stay. No other existing test runs a committing role with `--milestone` (`test/runner-parts.test.ts` parses only; the `decisions` test at L680 is 64 at the parser either way). In `test/runner-parts.test.ts`, "args: every option, and paths come back absolute" (L64), whose `deepEqual` pins every key `parseRunArgs` returns, gains `"--task", "5"` and `task: "5"` (its verifier has `--work` and `--milestone`).
- [ ] **Step 2: Run** `node --test test/task-flag.test.ts test/run.test.ts test/runner-parts.test.ts`. Expected: FAIL (the new tests and the "every option" test; the changed `test/run.test.ts` test passes before and after).
- [ ] **Step 3: Implement.** The form and the flag pairing are `parseRunArgs`' checks; the committing check is `prepare`'s, once the role file is read and before an id is claimed, so it throws the usage error (64) with the usage line. `USAGE`'s first usage gains `[--task <n>|F<n>|suite]` after `[--work <slug>]` on its second line, and the README's usage block gives it as the tool prints it.
- [ ] **Step 4: Run** `node --test test/task-flag.test.ts test/run.test.ts test/runner-parts.test.ts && npm test && npm run typecheck`. Expected: PASS (the skill test holds the README's usage equal to the tool's).
- [ ] **Step 5: Commit.** Message: `feat(run): --task <n>|F<n>|suite, required with --milestone on a committing run`.

### Task 5: The shared records and `sibling-base` (spec 6.4's `--task` and own commits, S31, call 19, R115)

**Weight:** judgment; security.

**Files:**
- Create: `src/work/records.ts`
- Modify: `src/run/status.ts`, `src/run/setup.ts`
- Test: `test/sibling-base.test.ts`

**Interfaces:**
- Consumes: `TASK_FORM`
- Produces: `merged?: string`, the run record's new field (R115), `writeAtomic(path: string, text: string): void` (exported from `src/run/status.ts`)
- Produces: `OWN_COMMITS` (`"own-commits"`), `checkedRun(r: unknown, id: string): RunRecord` (`id` equal to its folder's name, `RUN_ID_FORM`; `base`, `head`, `merged` each `OID`; `task` `TASK_FORM`; `work` absent or `WORK_SLUG`, `milestone` absent or `MILESTONE_FORM`, `role` `ROLE_NAME`, as `src/metrics/cli.ts` reads them; `branch` `factory/<id>` or `spike/<id>` of its own id; else `bad-run-record`)
- Produces: `readRecords(runsDir: string): RunRecord[]` (every run folder's `run.json`, in id order, each through `checkedRun`)
- Produces: `readOwnCommits(runDir: string): string[] | undefined` (each line `OID`, else `bad-run-record`; `undefined` when there is no file), `writeOwnCommits(runDir: string, shas: readonly string[]): void` (a temp file and a rename)
- Produces: `batchCheck(g: PinnedGit, repo: string, shas: readonly string[]): Map<string, "commit" | "missing">` (one `cat-file --batch-check` on standard input, each sha `OID`-checked first)
- Produces: `ownCommitsByRun(g: PinnedGit, repo: string, runsDir: string, records: readonly RunRecord[]): Map<string, string>` (sha to run id, every file read whether its run has a head or not; a record with a `commits` field, a `head` and no file is `bad-run-record`; a record with no `commits` field (before 0.4.0), a present `head` and no file falls back to `rev-list <head> ^<base>`, skipped for a missing head, R125)
  - `bad-run-record` (65), `ancestry-unknown` (65), `sibling-base` (65)

**Depends on:** Task 4

- [ ] **Step 1: Write the failing tests** in `test/sibling-base.test.ts`, in a temporary repo with run folders whose records and `own-commits` files the test writes as the runner will:
  - `--task 6 --work unitconv --milestone M2` with `--base` naming a T5 run's head is `sibling-base` (65) before an id is claimed, for each spelling: `factory/r0057`, `factory/r0057~0`, `factory/r0057^0`, `refs/heads/factory/r0057`, an abbreviated sha, and the full sha; `factory/r0057~1`, an own commit of r0057 and no run's head, is refused too; so is a base on a run with no `task`, and on a run of another work with the same task number.
  - The same with `--task F1` and `--task suite` (call 19).
  - `--task 5` based on a T5 run's head, or on one of its own commits, starts; a run with no `--task` is not checked; a base that is the work branch's head starts.
  - `checkedRun` refuses a record whose `head` is `HEAD`, `--all` or 39 hex, whose `merged` isn't a sha, whose `task` is `T5`, whose `work` is `../x` or `Work/X`, whose `milestone` is `M/2`, whose `role` is `a/b`, whose `branch` is `factory/r0001` in folder `r0002`, or whose `id` isn't its folder's name, each `bad-run-record`, and a record with `work: "../x"` read by `readRecords` reaches no git (a stand-in `git` first on `PATH` that records its calls is never called); `readOwnCommits` refuses a line that isn't 40 or 64 hex; `writeOwnCommits` leaves no temp file and its file reads back.
  - `batchCheck` reports a present commit `commit` and a pruned one `missing`, and throws `ancestry-unknown` on a broken repo (its `objects` folder removed); `ownCommitsByRun` uses the fallback for a record with no `commits` field and skips it for a missing head; a record with `commits: true`, a `head` and no `own-commits` file is `bad-run-record`.
- [ ] **Step 2: Run** `node --test test/sibling-base.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `prepare` already resolves `--base` to a sha in the product repo; after it, for a run with `--task`, `readRecords` and `ownCommitsByRun` decide, refusing when the sha is the `head` or an own commit of a run whose `work` or `task` differs (or is absent). Its message names the run and its task, never the base as given. `writeStatus` uses the exported `writeAtomic`.
- [ ] **Step 4: Run** `node --test test/sibling-base.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): sibling-base refuses a task's run based on another task's run, by the resolved sha`.

### Task 6: The briefing's task (spec 6.4's `--task`, call 14)

**Weight:** mechanical.

**Files:**
- Modify: `bin/factory-briefing`
- Test: `test/briefing.test.ts`

**Interfaces:**
- Consumes: `RunRecord`
- Produces: none

**Depends on:** Task 4

- [ ] **Step 1: Write the failing test** in `test/briefing.test.ts`: with live records of `task` `5`, `F1` and `suite`, the `Still running:` line lists `r0042 builder T5 (12 of 120 min)`, `… builder F1 (…)` and `… builder suite (…)`; a record with no task is listed as today; a `task` value outside `TASK_FORM` makes the run `unreadable`, as any bad field does.
- [ ] **Step 2: Run** `node --test test/briefing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in bash 3.2, reading `task` with the reader's existing scalar rules and a pattern of its own for the three forms.
- [ ] **Step 4: Run** `node --test test/briefing.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(briefing): name each live run's task`.

### Task 7: Two live Copilot runs keep their own homes (S38, 10.1 #8's first half, R128)

**Weight:** integration; security.

**Files:**
- Test: `test/copilot-isolation.test.ts`

**Interfaces:**
- Consumes: none
- Produces: none

**Depends on:** none

- [ ] **Step 1: Write the test** in `test/copilot-isolation.test.ts`: two stand-in Copilot runs live at once (two task reviewers on `engine: copilot`, each held open by `waitFor`, under the default `parallel.checks` of 3, which 0.3.0 honours and `off` leaves as it is: no key this plan adds), each trying to read the other's `copilot-home/settings.json` and list its `copilot-cache` by absolute path through its `shell` behaviour; each read is denied by the sandbox, and each reads its own.
- [ ] **Step 2: Run** `node --test test/copilot-isolation.test.ts`. Expected: PASS (a pin). A FAIL stops the build: it goes to the owner, since S38 would not hold.
- [ ] **Step 3: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 4: Commit.** Message: `test: two live Copilot runs can't read each other's home (S38)`.

## Milestone 2: The records' tools and factory-merge

When this milestone is done, a branch that comes back records its own commits (looked up in the product repo, under the runs' lock taken in turns so a stop is still answered), and none of its own means no head; `factory-merge` makes, checks and records every merge onto a work branch, adopts a merge whose record was lost, and brings the main branch in; the coordinator's raw `git merge` rule is gone, in new workspaces and through migration 0002; `factory-land` refuses a work branch with a merge the tool didn't make; and the coordinator's reads exist: `--tasks` for the resume, `--drop` for a task given up, `slug-used` for a reused slug.

### Part 2a: the control

### Task 8: The bring-back's lock in turns (spec 6.4 "Own commits", call 22, call 31, R114)

**Weight:** judgment; security.

**Files:**
- Modify: `src/run/clone.ts`, `src/run/collect.ts`, `src/run/main.ts`
- Test: `test/bring-back-lock.test.ts`, `test/clone.test.ts`

**Interfaces:**
- Consumes: none
- Produces: `BroughtBack` (`{ head: string } | { stopped: true } | null`)
- Produces: `bringBranchBack` (now `async`, returning `Promise<BroughtBack>`; its options gain `runsDir: string`, `stopped: () => boolean` and `lockWaitMs?: number`, R114, R140), `collect` (now `async`; it takes `stopped` and `lockWaitMs?` and passes them on, and its result gains `stopped?: true`)
- Produces: `RunIo` (gains `lockWaitMs?: number`, set only by tests)
  - `lock-busy` at the bring-back: the run `failed`, `fetched: false`, its clone kept; the message names the whole wait, `for over <lockWaitMs / 1000> s`
  - a first signal during the wait (the worker ended, the run not stopped before): the run `stopped`, the signal its reason, `fetched: false`, its clone kept, no `late` note
  - a second signal during the wait, after a stop during the worker: the run keeps that stop's state and reason, `fetched: false`, its clone kept, no `late` note

**Depends on:** Task 4
**Alone:** it changes the runner's stop path and what the runs' lock guards, which every other run's bring-back and every merge share.

- [ ] **Step 1: Write the failing tests** in `test/bring-back-lock.test.ts`. Each run's stand-in builder commits, reports DONE, then blocks on a `go` file (`waitFor`, as `gated` in `test/run-lifecycle.test.ts`); the test starts a helper child that takes `withLock` on the run's runs folder, writes `held` to a file of its own, and sleeps inside the lock (at most 30 s, then lets go); once `held` exists the test writes `go`, then waits until the stand-in's recorded `pid` (`fake-record.json`) is gone, so the worker has ended and the runner is at or before the bring-back. The helper is killed in `t.after`, and every wait is bounded.
  - In the process, `bringBranchBack` with `runsDir`, `stopped: () => false` and `lockWaitMs: 1500`, while the helper holds the lock: it throws `lock-busy` (75) after at least 1.5 s and at most 3 s, its message naming the helper's pid and holding `for over 1.5 s` and not `for over 1 s`, with no `factory/<id>` ref and no `own-commits` file; the helper killed after one second instead: the branch comes back, `{ head }`. With `stopped` turning true about one second in, the helper still holding the lock and `lockWaitMs` ten seconds: it returns `{ stopped: true }` within two seconds, with no `factory/<id>` ref and no `own-commits` file.
  - Through `factoryRun` in the process with `RunIo.lockWaitMs: 1500` and the helper holding the lock past it: the run ends `failed`, reason `lock-busy`, `fetched: false`, the clone kept, no `factory/<id>` ref. With the helper letting go after one second: the branch comes back, `factory/<id>` made, `fetched: true`.
  - With the runner as a child process (`bin/factory-run`, as `test/run-lifecycle.test.ts` starts it), SIGTERM, then SIGINT in a second run, sent once the worker has ended while the helper holds the lock: the run ends within two seconds of the signal (one lock turn and its margin), `stopped`, the signal its reason, `fetched: false`, its clone kept, no `factory/<id>` ref, no `runs/<id>/own-commits` file, no `came after the worker had ended` note in its log; the runner's exit code is the stopped one, as for a stop mid-run.
  - With the runner as a child process, SIGTERM sent during the worker (the stand-in has committed and reported DONE and blocks on `go`; the helper already holds the lock), which ends the worker's group as in 0.3.0, no `go` written: (a) with no second signal, three seconds after the stand-in's pid is gone the runner is still live, waiting; once the helper lets go the branch comes back, `factory/<id>` made, `fetched: true`, the run `stopped`, reason `SIGTERM`, as 0.3.0 brings back a stopped run's branch; (b) with a SIGINT sent once the stand-in's pid is gone, the run ends within two seconds of it, `stopped`, reason `SIGTERM` (the first stop's), `fetched: false`, its clone kept, no `factory/<id>` ref, no `runs/<id>/own-commits` file, no `came after the worker had ended` note; the exit code is the stopped one (R114, re-review N4).
  - A signal sent once the worker has ended with no helper (the lock free, so the first try takes it) is `late`, the note is logged, and the branch comes back, as in 0.3.0: `stopped()` is asked only after a failed try (R114).
  In `test/clone.test.ts`, the existing calls of `bringBranchBack` `await` it and pass `runsDir` and `stopped: () => false`; their expectations stay.
- [ ] **Step 2: Run** `node --test test/bring-back-lock.test.ts test/clone.test.ts`. Expected: FAIL (the stop waits for the lock; `withLock`'s 30-s wait gives `lock-busy` early, and its message says 30 s).
- [ ] **Step 3: Implement** R114's loop in `bringBranchBack`: `withLock(runsDir, step, 1000)`; on `lock-busy`, `await turns()`, then `stopped()`; true returns `{ stopped: true }` with nothing looked up, written or fetched; past `lockWaitMs` (default `stepTimeoutMs` when given, else ten minutes, R140) the last `lock-busy` is thrown, its message's `for over 1 s` replaced by `for over <lockWaitMs / 1000> s` (the holder's pid and the fix kept). Only the bring-back's step that ends in the fetch is under the lock (Task 9 puts the lookup and the file at its start): `checkReservedPaths`, run in `check.git`, stays before it. `collect` passes `stopped` and `lockWaitMs` through, records `lock-busy` as a failure as it records `collect-failed`, and returns `{ stopped: true }` as `got.stopped`. `main.ts` awaits `collect`, passing `() => stopper.late !== undefined || stopper.hurried` as `stopped` and `io.lockWaitMs`; when `got.stopped` is set it ends the run with `fetched: false`, the clone kept and no `late` note, and the state and reason of the first stop: `stop`'s when there is one (the run stopped during its worker), else `stopped` with `stopper.late` as its reason; the exit code is that state's. The `ended` half of `state = stop?.state ?? ended` and the `came after the worker had ended` note give way to it. `withLock` itself is unchanged.
- [ ] **Step 4: Run** `node --test test/bring-back-lock.test.ts test/clone.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): take the runs' lock in turns at the bring-back, so a stop ends the wait`.

### Task 9: Own commits, and no head for a branch with none (spec 6.4 "Own commits", call 22, S31)

**Weight:** judgment; security.

**Files:**
- Modify: `src/run/clone.ts`, `src/run/collect.ts`
- Test: `test/own-commits.test.ts`

**Interfaces:**
- Consumes: `bringBranchBack`, `BroughtBack`, `batchCheck`, `writeOwnCommits`, `OWN_COMMITS`
- Produces: `checkReservedPaths` (its list of the branch's new commits now returned, `string[]`)
  - `runs/<id>/own-commits`, one full sha a line

**Depends on:** Task 5, Task 8
**Alone:** the own-commits file is what `factory-merge`, `sibling-base` and every records tool trust; a wrong one lets a sibling's commits through.

- [ ] **Step 1: Write the failing tests** in `test/own-commits.test.ts`, through `factoryRun` with the stand-in builder's behaviours and a temporary product repo with a work branch:
  - A branch with two new commits: `own-commits` lists exactly those two shas (the file's content, not only that it exists), the head is the newer, and the file was written before the fetch (a stand-in `git` first on the runner's `PATH` that fails the fetch leaves the file and no ref).
  - A branch reset onto the work branch's merge of another task (three commits beyond its base, all on the work branch), and a branch fast-forwarded to the work branch's tip with nothing committed: no file, no `factory/<id>` ref, no `head` in the record, `fetched: false`, state `done`.
  - A branch fast-forwarded to the tip with one commit after it: that one is its own and its head.
  - Two runs, the second reset onto the first's head after the first came back: the second has none of its own, no head.
  - The lookup is the product repo's, not `check.git`'s (Review Focus 1): commits present in `check.git` (from the bundle) and absent from the product repo are its own, and the test also runs the same `cat-file --batch-check` in `check.git` and asserts it finds them present there, so a lookup moved into `check.git` would leave the file empty and fail the first case.
  - A SIGKILL of the runner after the file and before the fetch, and after the fetch and before the head: a stand-in `git` first on the runner's `PATH` (a script in a `mkdtemp` folder, `exec`ing the real git by its absolute path) sends SIGKILL to the runner's pid, which the test passes it in a variable of its own, never by a process name, when it sees the `fetch`, or, for the second point, after the real fetch returns. Each time the file stays and `readOwnCommits` reads it, and the record keeps no head.
  - Two runs whose branches hold the same commit (two stand-in workers committing the same tree, parent, author, time and message), brought back at once with a stand-in `git` that pauses the first after its lookup: the second waits for the lock, finds the commit present, and records no head. (Its consequence at the merge, the first's merge leaving the second's task not `in-work`, is Task 13a's; so is the killed run's, `sibling-ancestor` naming it.)
  - A run whose lookup answers anything but `commit` or `missing` (a stand-in `git` that prints `<sha> blob` for it), or whose lookup exits non-zero, ends `failed`, `collect-failed` (R137), nothing fetched, no file, its clone kept.
- [ ] **Step 2: Run** `node --test test/own-commits.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `checkReservedPaths` returns the `rev-list <ref> ^<base>` it already reads. Under the lock (Task 8's loop): `batchCheck` with `pinnedGit` on the product repo and the owner's git environment keeps the `missing` ones (a throw of `batchCheck`'s is rethrown as `collect-failed`, R137); none means `return null` (no fetch, ref, file or head); some means `writeOwnCommits`, then the fetch and the `not-descendant` check as today. The head is asserted to be one of them, else `collect-failed`.
- [ ] **Step 4: Run** `node --test test/own-commits.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): record a run's own commits before the fetch; no head for a branch with none`.

### Task 10: The workspace context and the approved plan (spec 6.4 `graph --work` steps 1-3, S39, R127, R129)

**Weight:** integration; security.

**Files:**
- Create: `src/work/context.ts`, `src/work/approved.ts`
- Test: `test/approved-plan.test.ts`

**Interfaces:**
- Consumes: `sharedFiles`
- Produces: `WorkContext` (`{ workspace, repo, c: Effective, g: PinnedGit, runsDir, mainBranch, planDir, sharedFiles }`), `workContext(workspace: string, env: NodeJS.ProcessEnv): WorkContext`
- Produces: `ApprovedPlan` (`{ version: number; promoted: string; path: string; text: Buffer }`), `approvedPlan(workspace: string, slug: string): ApprovedPlan | undefined`
- Produces: `checkDrift(ctx: WorkContext, slug: string, plan: ApprovedPlan, rev: string): void`, `driftMessage`
  - `plan-unpromoted` (65), `plan-drift` (65)

**Depends on:** Task 1

- [ ] **Step 1: Write the failing tests** in `test/approved-plan.test.ts`, with a temporary workspace and product repo:
  - `approvedPlan` reads the last `plan-v<n>: promoted <sha7>` line of `proposals/<slug>/STATUS.md` (two promotions: the second wins) and the bytes of `plan-v<n>.md`; no such line is `undefined`; a line naming a missing file is `plan-unpromoted`.
  - `checkDrift` passes when `work/<slug>:<promote.plan-dir>/<slug>.md` is byte for byte the approved copy (a CRLF copy, a trailing newline more or less, each a drift); a difference, and no such file, are `plan-drift` with the spec's message, naming the commit that last changed the copy (`log -1 --format=%h`), or `none` when there is none.
  - A `<slug>` that fails `WORK_SLUG` never reaches a path or git (checked first); `promote.plan-dir` is `isRepoRelative`-checked.
  - `workContext` makes, in this order and before any git, `checkRegistered`, `checkUpgradeState` and `useRecordedRepo`, and fills `sharedFiles` from Task 1's reader: a workspace with a migration pending is `upgrade-pending` (65), one upgraded by a newer plugin `workspace-newer` (65), each with a stand-in `git` first on `PATH` logging no call. `factory-run --leftovers` is not moved onto it: `src/run/control.ts` is unchanged, and "a workspace upgraded by a newer plugin is refused, and --close, --stop and --leftovers still work" (`test/run.test.ts`) and `test/upgrade-0001.test.ts`' last test, which run `--leftovers` on such workspaces, pass unchanged (R129, R57).
- [ ] **Step 2: Run** `node --test test/approved-plan.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Every git call is `pinnedGit`'s, each revision after `--end-of-options`; `cat-file blob` reads bytes, never text.
- [ ] **Step 4: Run** `node --test test/approved-plan.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(work): the records tools' workspace context, the approved plan and plan-drift`.

### Task 11: What is merged (spec 5.4, 6.4 "What counts as merged", "The work branch's merges", `in-work`, calls 18, 20, 29, S31)

**Weight:** judgment; security.

**Files:**
- Create: `src/work/merged.ts`
- Test: `test/work-merged.test.ts`

**Interfaces:**
- Consumes: `checkedRun`, `readRecords`, `readOwnCommits`, `ownCommitsByRun`, `batchCheck`
- Produces: `RunMerge` (`"merged" | "in-work" | "unmerged" | "missing" | "-"`), `TaskState` (`"merged" | "in-work" | "live" | "dropped" | "ended"`)
- Produces: `UnrecordedMerge` (`{ sha: string; run: string | undefined }`), `checkWorkMerges(g: PinnedGit, records: readonly RunRecord[], own: Map<string, string>, tip: string, below: string): UnrecordedMerge[]`
- Produces: `WorkState` (`{ runs: Map<string, RunMerge>; unrecorded: UnrecordedMerge[]; headsMissing: number }`), `workState(g: PinnedGit, repo: string, runsDir: string, slug: string, mainBranch: string, records: readonly RunRecord[]): WorkState` (R139: it calls `ownCommitsByRun(g, repo, runsDir, records)` itself, then `checkWorkMerges(g, records, own, "refs/heads/work/<slug>", "refs/heads/<mainBranch>")`)
- Produces: `taskStates(records: readonly RunRecord[], state: WorkState, live: (r: RunRecord) => boolean): Map<string, TaskState>`, `latestRun`
  - `unrecorded-merge` (65 where a tool refuses it), `ancestry-unknown` (65), `bad-run-record` (65)

**Depends on:** Task 5

- [ ] **Step 1: Write the failing tests** in `test/work-merged.test.ts`, each a temporary repo with a work branch, run records and own-commit files written as the runner and `factory-merge` will:
  - A recorded merge counts when present, two-parented with the head second, and on `work/<slug>` (first-parent, or `merge-base --is-ancestor` for a landed work's); a merge whose second parent isn't the head is `bad-run-record`; one moved off the branch (the branch reset past it) reads `unmerged`; a pruned one `missing`.
  - Review Focus 3: three merges fed to `rev-list --no-walk --parents --stdin` in an order that differs from their dates are each paired with their own parents.
  - The work branch's merges: a recorded merge and a bring-in of the main branch (two parents, the second an ancestor of the main branch, the tree `merge-tree`'s) pass; a raw merge of a run's head is `unrecorded-merge <sha> <run>`; a bring-in with an extra file is `unrecorded-merge <sha> -`; an octopus is unrecorded; a run's own commit on the first-parent line, whatever its parents (a fast-forward), is `unrecorded-merge <sha> <run>` (call 29); the coordinator's one-parent commits pass.
  - `in-work`: a run whose head is on the work branch without a merge of its own that counts is `in-work`, and its task `in-work` when it is the task's latest run; an earlier round under a merged task is `in-work` on its run line and its task `merged`.
  - The task states, in 5.4's order: `merged`, else `in-work`, else `live`, else `dropped` (the latest run's `handled: dropped`), else `ended`; the latest run is by id, of any role.
  - A broken repo is `ancestry-unknown`; no git call is made for a sha that fails `OID` (each reaches git only after `checkedRun`); `workState` over a record with `commits: true`, a `head` and no `own-commits` file is `bad-run-record` (R125), never a run whose commits count as nobody's.
- [ ] **Step 2: Run** `node --test test/work-merged.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the calls of the spec's cost paragraph and no more: one `--batch-check` first, one `--no-walk --parents --stdin` keyed by each line's first field, one `rev-list --first-parent --parents <tip> ^<below>`, one `rev-list work/<slug> ^<main>` for `in-work`, then per bring-in one `merge-base --is-ancestor` and one `merge-tree --write-tree`, and per recorded merge off the first-parent list one `merge-base --is-ancestor`. Everything else is a comparison in memory. `checkWorkMerges` takes its range's ends from its caller so `factory-land` can pass `<tip>` and `<old>`.
- [ ] **Step 4: Run** `node --test test/work-merged.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(work): what is merged, in-work, and the check of the work branch's merges`.

### Task 12: `slug-used` (spec 6.4's `factory-branch`, call 27)

**Weight:** integration; security.

**Files:**
- Create: `src/work/status-file.ts`
- Modify: `src/branch/cli.ts`
- Test: `test/branch.test.ts`

**Interfaces:**
- Consumes: `readRecords`
- Produces: `slugUsed(workspace: string, runsDir: string, slug: string): string | undefined` (what used it, for the message)
  - `slug-used` (65)
- Produces: `readStatus(workspace: string, slug: string, code: string): string | undefined` (in `src/work/status-file.ts`: `proposals/<slug>/STATUS.md` read only when it is a regular file, by `lstat` then a read with no link followed; `undefined` when there is none; a link, a folder or a read error throws `code`, 65, so each caller fails closed with its own refusal), `isStopped(status: string): boolean` (a line that starts `stopped:`; `plan-v2: stopped` and a `stopped` in prose are not)

**Depends on:** Task 5

- [ ] **Step 1: Write the failing tests** in `test/branch.test.ts` (spec 11 names it for 10.1 #11), beside its existing tests, which stay: `factory-branch unitconv` is refused `slug-used`, 65, before any git runs (a stand-in `git` first on the `PATH`, in a `mkdtemp` folder, that fails if called), when a run record has `work: unitconv` and a `milestone`, a `task` or a `merged`, or `proposals/unitconv/STATUS.md` has a `promoted` line or a `stopped:` line; it passes with only the intake's `STATUS.md`, a design run's record with `--work unitconv` and no milestone, and the toolchain probe's; a record of any work it can't read is `bad-run-record`, 65; a `STATUS.md` that is a link or a folder is `slug-used`, 65. `isStopped` is true for `stopped: by the owner, 2026-12-04` and false for `plan-v2: stopped` and for `this work is not stopped:` in prose.
- [ ] **Step 2: Run** `node --test test/branch.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the check after the argument parse and the workspace's checks, before `checkIntegration`.
- [ ] **Step 4: Run** `node --test test/branch.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(branch): refuse a slug an earlier work used`.

### Task 13a: `factory-merge`'s frame, its checks and its record (spec 6.4 `factory-merge` steps 1-3, 5-9 and 12, calls 21, S31, S32, S39, R138, R141)

**Weight:** judgment; security.

**Files:**
- Create: `src/merge/cli.ts`, `bin/factory-merge`
- Modify: `src/branch/cli.ts`, `README.md`
- Test: `test/merge.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes: `workContext`, `approvedPlan`, `checkDrift`, `checkedRun`, `readRecords`, `ownCommitsByRun`, `batchCheck`, `checkWorkMerges`, `workState`, `writeAtomic`, `TASK_FORM`
- Produces: `checkIntegration` (exported from `src/branch/cli.ts`, its body unchanged)
- Produces: `inIntegration(g: PinnedGit, gitDir: string, integration: string): { run(args: string[]): RunResult; read(args: string[]): RunResult }` (Global Constraints, the git forms)
- Produces: `MERGE_USAGE` (`usage: factory-merge <run-id> | --main <slug> [--workspace <dir>]`), `MergeArgs`, `parseMergeArgs(argv: string[], cwd?: string): MergeArgs`
- Produces: `MergeIo` (`{ stdout: (line: string) => void; nonce: () => string; lockWaitMs?: number; faultAt?: (at: "merged") => void }`, R113; `lockWaitMs` as `factory-land`'s `LandOptions.lockWaitMs`; `faultAt` called after step 10, and after 13b's checks, before step 12's write), `mergeRun(args: MergeArgs, env: NodeJS.ProcessEnv, io: MergeIo): string`, `main`
  - the tool `factory-merge`; the refusals `unknown-run`, `bad-run-record`, `run-live`, `not-mergeable`, `no-head`, `not-on-work`, `integration-dirty`, `in-work`, `unrecorded-merge`, `sibling-ancestor`, `merge-conflict`, `plan-drift`, `guard-hit`, `no-integration`, `upgrade-pending` (65), `git-failed` (70), `lock-busy` (75)

**Depends on:** Task 9, Task 10, Task 11, Task 12
**Alone:** it is the one writer of every merge onto a work branch and of `merged`, the record the graph and the landing trust.

- [ ] **Step 1: Write the failing tests** in `test/merge.test.ts`, each in a temporary workspace and product repo with an integration worktree on `work/unitconv`, run records and `own-commits` files written as the runner writes them, `mergeRun` in the process with `io.nonce` a fixed value (unused until 13b) and `io.lockWaitMs` short; every row of 10.1 #4 that needs neither the nonce nor an adoption:
  - Step 1: each refusal, in order, nothing written: `unknown-run`; `bad-run-record` (a `head` of `HEAD`; a `work` of `../x`, which reaches no git: a stand-in `git` that logs its calls logs none); `run-live`; `not-mergeable` (no `work`; a spike, `branch: spike/<id>`); `no-head` (none; one git lacks). The slug is the record's `work`, never an argument.
  - Step 2: `not-on-work` naming the branch it is on, and a detached worktree; `integration-dirty` for a change, an untracked file, and a merge stopped halfway; `no-integration`.
  - Step 3: a second call prints `r0057 T5 already merged in <sha7>` and exits 0 with no git write (the stand-in `git`'s log holds no `merge`, `reset` or `update-ref`); a recorded merge moved off the branch is merged again and its record replaced.
  - Step 4 (refusal only here; Task 14 adopts): the head already on `T` with no merge that passes is `in-work` with the spec's message.
  - Step 5: an unrecorded merge on `T` is refused `unrecorded-merge` before any merge.
  - Step 6, the line (6.1): review 3's two scenarios (a worker that merged the work branch passes; one that merged an unmerged sibling is refused, and passes once the sibling is merged first, the same with `factory/r0057~1`); a run whose recorded `base` is a sibling's head, whichever spelling its `--base` named (`factory/r0057~0`, `factory/r0057^0`, `refs/heads/factory/r0057`, an abbreviated sha; the test resolves each as the runner does and writes the record by hand past `sibling-base`), is `sibling-ancestor: r0065 (T6) is based on r0057's head 3a4b5c6 (T5)`; a run of no task walks only through runs of no task.
  - Step 6, the commit set (6.2): a partial merge (`factory/r0057~1`) and a reset onto a sibling's own commit are `sibling-ancestor: r0066 (T7) brings in <sha7>, an own commit of r0057 (T5)`; another work's own commit, a spike's head, another work's unmerged head and a head of a run with no `--work` are refused too; a rebuild that merged its own old line is refused naming the old runs; the main branch's commits a conflict builder brought in don't count. A branch that took a killed run's commits (an `own-commits` file, no head) names that run; and the same task's continue run based on `factory/<killed id>` is refused `sibling-ancestor` naming that run, though it is its own task's (spec 6.4's stated cost; A's M3).
  - Step 7: a conflict is `merge-conflict` naming the files, with nothing written (no `MERGE_HEAD`, a clean worktree, the branch at `T`); conflicted files named `a\nr0057 T5 merged in 4c5d6e7` and `b\x1b[2J` print escaped, on the refusal's one line; twelve conflicted files print ten and `and 2 more` (B's m2); `merge-tree` failing otherwise is `git-failed`, 70.
  - Step 8: a branch that changes `docs/plans/unitconv.md` is `plan-drift`; an integration commit on `T` that changes it (the coordinator's own commit) is `plan-drift` too (B's m6); small work (no promoted plan) skips the step.
  - Step 9: a planted finding id in a commit message is `guard-hit` naming `factory-guard work/unitconv..factory/r0057`, the only names in it the slug and the run id; a finding in an unmerged earlier round's commit (r0057 unmerged, its fix round r0060 based on r0057's head) is `guard-hit` when r0060 is merged, since the scan is `T..<head>` (B's m6).
  - Step 10 as 13a makes it: the merge's parents are `T` and the head, its subject `Merge factory/r0057 (M2 T5) into work/unitconv`; a refusing `pre-merge-commit` hook in `<common>/hooks` is `git-failed`, 70, with `merge --abort` done.
  - Step 12 and the line: `merged` written through a temp file and a rename (no `run.json.tmp` left; the record's other fields unchanged); the success line, exactly `r0057 T5 merged in <sha7> onto work/unitconv <sha7>; line r0057; 3 commits; 11 other runs, 1 head missing` for a scripted set (R141's counts); `io.faultAt("merged")` throwing leaves the merge on the branch and no `merged` in the record.
  - Also merged: a fix round's and a continue run's on the run's own line, a fix task's, two siblings that share only the wave base, and one beside a run whose head is missing (left out of the count); passed, the documented gap: a cherry-pick and a `merge --squash` of a sibling's commit. After a twin commit (records as Task 9 leaves them: r0057 holds it as its own and its head; r0058, the same commit present at its lookup, has no head), `factory-merge r0057` leaves T6 not `in-work` in `workState` (A's M8).
  - The lock and the workspace: a held lock is waited for, then `lock-busy`, 75, with nothing written; `upgrade-pending` before any git (the stand-in's log is empty).
  In `test/skills.test.ts`: `PARSERS` gains `"factory-merge": (argv) => parseMergeArgs(argv, "/samples/workspace")`, so every `factory-merge` command a reference shows is parsed (Tasks 24 and 25 write them), and `MERGE_USAGE` joins the usages checked against the README's usage block. SKILL.md's tools line is Task 24's.
- [ ] **Step 2: Run** `node --test test/merge.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Arguments by `util.parseArgs`: one positional run id (`RUN_ID_FORM`), or `--main <slug>` (`WORK_SLUG`; Task 14 gives it its body, and until then it is a usage error), and `--workspace`. Before any git, `workContext` (its checks, `upgrade-pending` among them), then `const gitDir = checkIntegration(integration, expected, repo, g)` and `const i = inIntegration(g, gitDir, integration)`; then, inside one `withLock(runsDir, …, io.lockWaitMs)`, the steps in the spec's order, each git call exactly in the Global Constraints' forms:
  - in the integration worktree, through `i`: step 2's `symbolic-ref --quiet HEAD` and `status --porcelain -z --untracked-files=normal` (as `createWorkBranch`), `T` by `rev-parse --verify --end-of-options HEAD^{commit}`; step 7's `merge-tree --write-tree -z --name-only --end-of-options <T> <head>`; step 8's `cat-file blob --end-of-options <T>:<plan-dir>/<slug>.md` and `cat-file blob --end-of-options <tree>:<plan-dir>/<slug>.md`; step 10's `merge --no-ff --no-edit -m 'Merge factory/<id> (<milestone> <task>) into work/<slug>' --end-of-options <head>`, and `merge --abort` after a failed one. So the dry merge and the merge read one set of attributes and config (B's Major 1).
  - in the product repo, through `g`: step 6.2's `rev-list --end-of-options <head> ^<T> ^refs/heads/<main-branch>`, and the reads `workState` and `checkWorkMerges` make; step 9's `scanRange` over `<T>..<head>`.
  Step 12 writes the record by `writeAtomic`, after `io.faultAt?.("merged")`. Every worker-chosen value in a refusal (a conflicted file, the branch `not-on-work` names, git's first error line in `git-failed`) goes through `escaped`, at most ten names, then `and <n> more`. `bin/factory-merge` is the POSIX sh shim in `bin/factory-land`'s form; `src/merge/cli.ts`'s `if (import.meta.main)` entry passes `{ stdout, nonce: () => randomBytes(16).toString("hex") }` and nothing else. The README's usage block gains `MERGE_USAGE`, its commands list the tool's one line.
- [ ] **Step 4: Run** `node --test test/merge.test.ts test/skills.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(merge): factory-merge, its checks and its recorded merge onto a work branch`.

### Task 13b: `factory-merge`'s nonce and its check after the merge (spec 6.4 `factory-merge` steps 10 and 11, "The nonce", "Own commits", call 30, S31, S32, R113)

**Weight:** judgment; security.

**Files:**
- Modify: `src/merge/cli.ts`
- Test: `test/merge-nonce.test.ts`

**Interfaces:**
- Consumes: `mergeRun`, `MergeIo`, `inIntegration`, `ownCommitsByRun`, `checkWorkMerges`, `workState`
- Produces: none
  - the merge's `Factory-Merge:` trailer; `git-failed` (70) for three collisions, a tip that isn't the tool's merge before an undo, and a merge that isn't step 7's

**Depends on:** Task 13a
**Alone:** it changes how `factory-merge` writes the one commit every reader trusts by its record.

- [ ] **Step 1: Write the failing tests** in `test/merge-nonce.test.ts`. Each fails if the control it names is removed; those marked "child" run `bin/factory-merge` as a child process, with a temp `HOME` and no `MergeIo` (Global Constraints):
  - The trailer (in-process, `io.nonce` fixed): the merge's message is the subject, a blank line and one trailer; `git interpret-trailers --parse` reads back exactly `Factory-Merge: <the nonce>`.
  - Never shared (child): two merges carry two different 32-hex trailers. A constant nonce in the entry fails it.
  - Written nowhere (child): the nonce read back from the merge is in neither stdout nor stderr, nor in any file under the workspace or the temp `HOME`.
  - No date from the environment (child): with `GIT_COMMITTER_DATE` and `GIT_AUTHOR_DATE` of `2001-01-01T00:00:00Z` in the child's environment, the merge's committer and author dates fall within the test's own start and end, never 2001.
  - The pre-mint (child; B's Major 2, A's M5; spec 10.1 #4). A stand-in `git` first on `PATH` sets `GIT_COMMITTER_DATE` and `GIT_AUTHOR_DATE` to one instant `D` with its time zone and `exec`s the real git, so the tool's git commits at `D` with no seam in the tool. r0057 (T5) comes back through `factoryRun`. Then r0058 (T6) runs through `factoryRun`, its stand-in behaviour given r0057's head and `T` by the test: it writes, at `D`, with the owner's identity, git's merge of r0057's head onto `T` (parents `T` and the head, the tree `merge-tree --write-tree` gives, the subject, no trailer) by `commit-tree`, puts it under one octopus commit on its branch, and reports DONE; its `own-commits` file is the runner's. Control: the test rebuilds, by `commit-tree`, the tool's merge without its trailer (its parents, tree, author and committer lines read back from it) and asserts the sha is in r0058's `own-commits`; so without the trailer the tool's merge would be r0058's own commit. Then `factory-merge r0057`'s merge is in no `own-commits` file and is recorded; `workState` reports no `unrecorded-merge` and no `in-work`; and a suite run at the new head (`factoryRun`, `--task suite --base work/unitconv`) is not refused `sibling-base`.
  - Collisions (in-process, so the nonces are chosen; the same stand-in `git` and a stand-in sibling that plants the merge with trailer `N1`, and in the second case with `N1`, `N2` and `N3`): `io.nonce` returning `N1` then `N2` merges with `N2` and records it, the final sha outside the planted set; with all three planted, `git-failed`, 70, `work/unitconv` at `T`, nothing recorded, the integration worktree clean (`status --porcelain` empty), and the stand-in's log holds `reset --keep` (A's M5).
  - The undo checks its tip (B's m7): a stand-in `git` that, just before the tool's second `rev-parse` after a colliding merge, makes an empty commit on top in the integration worktree: `git-failed`, 70, nothing moved (that commit still on `work/unitconv`), nothing recorded.
  - Hooks (A's M6): with `core.hooksPath=.githooks` in the product repo's config and a tracked `.githooks/pre-merge-commit` on the work branch that writes a marker, the marker is absent after the merge; a `pre-merge-commit` in `<common>/hooks` that writes a marker does run (the owner's hooks still run, call 30).
  - A `commit-msg` hook in `<common>/hooks` that strips the trailer, with the stripped merge pre-minted by a stand-in sibling as above (call 30): each try is found in that run's `own-commits`, retried, and the third is `git-failed`, 70, the branch at `T`, nothing recorded.
  - The check after (step 11; B's Major 1): a `pre-merge-commit` in `<common>/hooks` that writes a file and `git add`s it, exiting 0: the merge is made, its tree isn't step 7's, so `git-failed`, 70, nothing recorded, `work/unitconv` left at that merge, and `checkWorkMerges` reports it as an unrecorded merge naming r0057 (`--tasks` prints it `unrecorded-merge <sha7> r0057`, Task 17). A hook that leaves the index alone merges and records as usual.
- [ ] **Step 2: Run** `node --test test/merge-nonce.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** step 10 and step 11 in `mergeRun`, inside the lock, before `io.faultAt?.("merged")` and step 12: per try, `const nonce = io.nonce()`, kept only in a local; `i.run(["merge", "--no-ff", "--no-edit", "-m", subject, "-m", `Factory-Merge: ${nonce}`, "--end-of-options", head])`, `merge --abort` and `git-failed` on a failure; `M` by `rev-parse --verify --end-of-options HEAD^{commit}`; `M` looked up in step 6's in-memory map of every run's own commits (`ownCommitsByRun`, the fallback for a record from before 0.4.0 included). On a hit: `rev-parse` again; if it isn't `M`, `git-failed` with nothing moved; else `i.run(["reset", "--keep", "--end-of-options", T])` and the next try; after the third, `git-failed`, 70. Step 11: `M`'s parents (`rev-list --parents -n 1 --end-of-options <M>`) are exactly `T` and the head, and `M^{tree}` is step 7's tree; else `git-failed`, 70, nothing recorded. No time, date or nonce is read from `env` or a flag; `ownerGitEnv` is not changed (R113).
- [ ] **Step 4: Run** `node --test test/merge-nonce.test.ts test/merge.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(merge): the merge's nonce, its own-commit check and the check after it`.

### Task 14: Adoption and `--main` (spec 6.4 step 4, `factory-merge --main`, call 25, call 29)

**Weight:** judgment; security.

**Files:**
- Modify: `src/merge/cli.ts`
- Test: `test/merge-adopt.test.ts`

**Interfaces:**
- Consumes: `mergeRun`, `MergeIo`, `MergeArgs`, `inIntegration`, `checkWorkMerges`, `workState`, `ownCommitsByRun`
- Produces: `adoptable`, `mergeMain`
  - `r0057 T5 adopted <sha7>`, `up to date`

**Depends on:** Task 13b

- [ ] **Step 1: Write the failing tests** in `test/merge-adopt.test.ts`:
  - Adoption: `io.faultAt("merged")` throwing (the merge made, no record), then `factory-merge r0057` prints `r0057 T5 adopted <sha7>`, records it, and `checkWorkMerges` no longer reports it; a raw `git merge --no-ff` of the head by the owner that passes steps 6, 8 and 9 at `C^1` is adopted; step 5 doesn't block it.
  - Refused `in-work`, nothing recorded: a fast-forward to the head; a raw merge with an extra file (its tree isn't `merge-tree`'s); a branch built on the head and merged; a merge of another task's branch that brought the head in; a fast-forward onto a worker's own commit that is exactly git's merge of the head (call 29), with `checkWorkMerges` naming the worker's run; two merges of the head; and an earlier round of a merged task. A raw merge, made first, of a branch the tool refuses for carrying a sibling's head is `unrecorded-merge`, never adopted, and the sibling stays `in-work`.
  - `--main unitconv`: a clean bring-in merges with `-m 'Merge main <sha7> into work/unitconv' -m 'Factory-Merge: <nonce>'`, no guard scan and no record, and `checkWorkMerges` passes it as a bring-in; the main branch already on `T` prints `up to date` and writes nothing; a conflict is `merge-conflict`, nothing written; a dirty or unrecorded-merge integration worktree refuses as steps 2 and 5; a bring-in with more in it than git's merge, made by hand, is `unrecorded-merge`.
  - `--main` gets 13b's controls: a planted twin of the bring-in (a stand-in sibling, as Task 13b's collision test) is found and retried with the next nonce; a `pre-merge-commit` in `<common>/hooks` that writes a file and `git add`s it is `git-failed`, 70, with the bring-in left on the branch and nothing else written (B's Major 1).
- [ ] **Step 2: Run** `node --test test/merge-adopt.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** step 4 between steps 3 and 5 (the one two-parent commit on `T ^<main>` whose second parent is the head; not a counted merge, not an own commit; its tree `merge-tree --write-tree C^1 <head>`, through `inIntegration` as step 7's; steps 6, 8 and 9 run with `C^1` as `T`), and `--main` as the spec's sequence, its merge through Task 13b's step 10 and step 11 with the bring-in's subject and the main branch's tip as the head.
- [ ] **Step 4: Run** `node --test test/merge-adopt.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(merge): adopt a merge that passes; bring the main branch in with --main`.

### Task 15: `factory-land`'s check of the work branch's merges (spec 6.4 "The work branch's merges", S31)

**Weight:** integration; security.

**Files:**
- Modify: `src/land/cli.ts`
- Test: `test/land-merges.test.ts`, `test/land.test.ts`

**Interfaces:**
- Consumes: `checkWorkMerges`, `readRecords`, `ownCommitsByRun`
- Produces: none
  - `unrecorded-merge` (65) and `bad-run-record` (65) at landing

**Depends on:** Task 11

Dependency note: Tasks 13a and 13b, Alone, come before it in the waves all the same: an Alone task runs by itself, so Task 15 is never pulled into their wave; A's Minor 15.

- [ ] **Step 1: Write the failing tests** in `test/land-merges.test.ts`: a work branch whose merges are all recorded or bring-ins lands as today; an unrecorded merge in `<tip> ^<old>` is refused `unrecorded-merge`, 65, after the guard scan, under the lock, with nothing moved; a run's own commit fast-forwarded onto the work branch is refused too; a run record it can't read is `bad-run-record`, 65, never skipped; a git failure in the check is `git-failed`, 70; a work with recorded merges and the main branch brought in lands, and so does one beside a run that recorded no head and beside another work's landed runs. In `test/land.test.ts`, a fixture that makes a raw merge on its work branch gets a run record with `merged`, or is one-parent; its expectations stay.
- [ ] **Step 2: Run** `node --test test/land-merges.test.ts test/land.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the check once, after the guard scan and before the fast-forward, over the range the landing scanned.
- [ ] **Step 4: Run** `node --test test/land-merges.test.ts test/land.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(land): refuse a work branch with a merge factory-merge didn't make`.

### Task 16: The permission rule and migration 0002 (spec 6.4 "The permission rule", 11, calls 23, 24, R118, R120, R133, R144)

**Weight:** judgment; security.

**Files:**
- Create: `src/upgrade/migrations/0002-merge-tool.ts`, `src/upgrade/product.ts`
- Modify: `src/init/permissions.ts`, `src/upgrade/migrations/0001-coordinator-settings.ts`
- Test: `test/upgrade-0002.test.ts`, `test/permissions.test.ts`, `test/upgrade-0001.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes: `readStatus`, `isStopped`, `writeAtomic`
- Produces: `coveringMergeRules(settings: unknown, p: CoordinatorPaths): string[]` (the owner's allow rules in one settings file that let a raw merge through), `pinnedIntegrationGit` (exported, its body unchanged, so 0002 builds the 0.3.0 rule it removes)
- Produces: `productRepo(u: UpgradeContext): { repo: string; recorded: boolean }`, `projectName(u: UpgradeContext): { project: string; recorded: boolean }` (0001's, moved unchanged with their helpers), `coordinatorPaths(u: UpgradeContext, repo: string, project: string): CoordinatorPaths`, in `src/upgrade/product.ts` (R144)
  - `factory-merge` joins `TOOLS`; `merge` leaves `GIT_INTEGRATION`; migration `0002-merge-tool` (`introducedIn: "0.4.0"`, `templates: []`), its `blockedByWork`, `work-in-flight` (65) and `settings-unreadable` (65)

**Depends on:** Task 13b
**Alone:** it changes the coordinator's permission rules, in new workspaces and every upgraded one.

Dependency note: Task 12's `readStatus` and `isStopped` come through Task 13a's dependency on Task 12.

- [ ] **Step 1: Write the failing tests.** In `test/permissions.test.ts`: `coordinatorRules` has a `factory-merge` rule and no rule that `ruleCovers` finds covering `<integration git> merge --no-ff x`; `add` and `commit` stay. In `test/upgrade-0002.test.ts`, on a 0.3.0 workspace (`factory-init` at 0.3.0's rules):
  - it removes exactly the integration worktree's `merge` rule and adds `factory-merge`'s; every other rule, the owner's included, stays in place and in order; a second run reports nothing to do; the result equals a new workspace's rules (Review Focus 5); the file is written through a temp file and a rename (no `.tmp` left), and a `settings.json` that won't parse is refused `settings-unreadable`, 65, with nothing written (B's m4);
  - its owner note names each covering allow rule of the owner's (`Bash(git:*)`, the integration git with a shorter prefix), `Bash(git merge:*)` (covers the bare form only), and a bare `Bash`, in `.claude/settings.json` and in `.claude/settings.local.json` alike (B's m5), and each work marked stopped that still has commits its main branch lacks (B's m10); removes none of them; and its `notes` say the user settings aren't read;
  - its `blockedByWork` (the first migration to use it; spec 11, call 24), each refusal with nothing written: a `work/unitconv` with commits `main` lacks and no `stopped:` line is `work-in-flight`, 65; so is the same with `GIT_DIR` set in the caller's environment to an empty repo (the tool's git ignores it); `work/Feature-X` and `work/a/b`, each with commits (names `WORK_SLUG` refuses are in flight); a work branch with commits and no `proposals/` folder; a STATUS.md whose only "stopped" is in prose (`not stopped yet`); a STATUS.md that is a link or a folder; a stand-in `git` that fails `for-each-ref` is `git-failed`, 70; with a `work/unitconv` that has commits `main` lacks, a `main-branch` that names no branch is `git-failed`, 70 (its `rev-list` fails; with no work branch nothing is counted, so a repo whose main branch is still unborn doesn't block the upgrade). A landed work (no commits `main` lacks) and a stopped one (a `stopped: by the owner, <date>` line) let the upgrade through (B's Major 3);
  - its `check` is pending until applied; `--dry-run` writes nothing.
  On a 0.1.0 workspace (re-review N1), in `test/upgrade-0001.test.ts`, whose `workspace010` builds one and whose upgrades run the plugin's real migrations, and with 0002's `summary` and `notes` taken from its default export:
  - a new test: with a `work/unitconv` in its repo holding a commit `main` lacks (and no `proposals/` folder), the upgrade exits 65, stderr `factory-upgrade: work-in-flight: migration 0002-merge-tool: can't run while …`, with no `factory-version` written, nothing recorded (`recordedRepo` undefined), `.claude/settings.json` unchanged and no commit made (`listing` and `log` as before); its dry run prints 0001's whole block, as the first test has it, then `migration 0002-merge-tool: <summary>` and `refused: work-in-flight: …`, and exits 65;
  - a new test: `factory.md`'s repo is `<home>/.config/software-factory/claude/plant`, in the workers' Claude folder, made a git repo (`git init`) so that only the placement check stops git there, and a stand-in `git` first on `PATH` logs its arguments and runs the real one: the dry run prints `refused: repo-placement: …` under both migrations' lines and exits 65, and no logged call names that folder (0002 resolved the repo under 0001's checks before any git, R144).
  The existing tests change only where 0002 is now pending too:
  - "0001 applied twice changes nothing the second time" (L108), the clean 0.1.0 → 0.4.0 path: the dry stdout gains, after 0001's block, `migration 0002-merge-tool: <summary>`, `  merge .claude/settings.json` (0.1.0's settings lack `factory-merge`'s rule when the plan is made) and a `note: <n>` line for each of 0002's `notes` (no owner notes: 0.1.0's rules cover no merge, and no work is stopped); the apply stdout becomes `migration 0001-coordinator-settings: applied\nfactory.repo: <repo>\nmigration 0002-merge-tool: applied\n` (0001 already wrote 0.4.0's rules, so 0002 changes nothing and says nothing); `factory-version` gains `migration: 0002-merge-tool\n`; the rest stays, the second `upgrade` included (`nothing to do`);
  - "0001 names the integration worktree's git folder in its rules" (L209): the integration worktree's git rules number 5, not 6 (`merge` left `GIT_INTEGRATION`);
  - "a settings.json that isn't JSON" (L381): the dry stdout gains `migration 0002-merge-tool: <summary>\nrefused: settings-unreadable: <why>\n`, 0002 refusing in 0001's words; the stderr, 0001's refusal (`firstRefusal`, id order), stays;
  - "a workspace with no factory-version is pending 0001" (L468): `1 migration\(s\) pending` becomes `2`.
  The others pass unchanged: 0002 refuses as 0001 does on factory.md's repo and project (the repo-placement, S16 and project tests match `^refused: <code>: ` per line, and the stderr is 0001's), it has no `checkIntegrationSlot`, so the S18 `integration-taken` refusal is 0001's alone, the S19 replay forgets only 0001's `migration:` line, and no fixture has a `work/*` branch with unlanded commits (A's Minor 9).
  In `test/skills.test.ts`: the "0.3.0 is released" test's migrations list becomes `["0001-coordinator-settings.ts", "0002-merge-tool.ts"]`, its message "a migration other than 0.4.0's 0002 was added since 0.2.0: its release needs its Upgrade line" (A's B1; Task 27 replaces the test); and `OWNER_ASKS` gains `{ starts: "git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> merge" }`, why "a raw merge asks: factory-merge makes every merge (call 23)": with the rule gone, the check that every `sh` command of the skill is allowed or listed would otherwise fail on milestones.md's and small-work.md's merge lines, which stay until Tasks 24 and 25; the entry stays after them, as the asking list's own line. `test/templates.test.ts` doesn't change (R118).
- [ ] **Step 2: Run** `node --test test/upgrade-0002.test.ts test/permissions.test.ts test/upgrade-0001.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the migration on `0001-coordinator-settings.ts`'s model (`id`, `introducedIn`, `summary`, `notes`, `templates`, `blockedByWork`, `check`, `ownerNotes`, `repoNotes`, `apply`), and a removal step beside `mergeSettings`, which only adds; the rule to remove is the one `coordinatorRules` built in 0.3.0 (`Bash(<pinnedIntegrationGit> merge:*)`), matched exactly, never by prefix; `settings.json` written by `writeAtomic`, refused `settings-unreadable` when it won't parse. `blockedByWork(u)` fails closed (B's Major 3; `src/upgrade/cli.ts` lets the upgrade through on anything but `true` or a throw):
  - the repo is `productRepo(u)`'s (R144): the recorded one (`checkRecordedRepo`), or on a workspace that records none `factory.md`'s, after 0001's `bad-config`, `repo-placement`, `repo-too-wide` and `repo-not-git` checks, which run no git; the main branch is `main-branch`'s effective value (`u.c`), an empty one a throw;
  - its git is `pinnedGit(repo, u.env)`, so `ownerGitEnv` drops the caller's `GIT_*`; it lists `for-each-ref --format=%(refname) refs/heads/work/`, and for each ref counts `rev-list --count --end-of-options <ref> ^refs/heads/<main-branch>`;
  - a ref with a count above 0 is in flight unless its name is `refs/heads/work/<slug>` with `<slug>` passing `WORK_SLUG`, and `readStatus(u.workspace, slug, "work-in-flight")` returns a text for which `isStopped` is true (Task 12's reader and line: a regular file only, so both tools mean the same line; no STATUS.md is not stopped);
  - it returns `true` for any work in flight; every git failure throws `git-failed` (70) and every unreadable STATUS.md `work-in-flight` (65); it never returns `false` on an error.
  `check`, `ownerNotes` and `apply` build the paths with `coordinatorPaths(u, productRepo(u).repo, projectName(u).project)`; 0002 makes no `checkIntegrationSlot` (0001's refusal of a repo where another worktree holds the integration worktree's name), and a missing `.claude/settings.json` reads as `{}`, as in 0001. Its `settings-unreadable` is 0001's message, word for word: "the workspace's .claude/settings.json isn't JSON; mend it by hand, then run again". `apply` returns no line, and writes nothing when the file already has `factory-merge`'s rule and not the 0.3.0 one (a 0.1.0 workspace, which 0001 has just given 0.4.0's rules). The note that the user's own settings (`~/.claude/settings.json`) aren't read is one of its `notes`, said on every workspace. `src/upgrade/product.ts` takes `productRepo`, `projectName` and the helpers they use (`setting`, `refuse`, `isWorkTree`) out of 0001 unchanged; 0001 imports them, and its `mergedSettings` builds its paths with `coordinatorPaths`, then calls `checkIntegrationSlot` as before.
  No registry changes (R133). No `factory-config check` note (R120).
- [ ] **Step 4: Run** `node --test test/upgrade-0002.test.ts test/permissions.test.ts test/upgrade-0001.test.ts test/skills.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(upgrade): 0002-merge-tool: factory-merge's rule in, the raw merge rule out`.

### Part 2b: the coordinator's reads

### Task 17: `factory-run --tasks` (spec 6.4 `--tasks`, 7.7, call 26)

**Weight:** integration.

**Files:**
- Create: `src/run/tasks.ts`
- Modify: `src/run/args.ts`, `src/run/main.ts`, `README.md`
- Test: `test/tasks.test.ts`

**Interfaces:**
- Consumes: `workContext`, `approvedPlan`, `checkDrift`, `driftMessage`, `readRecords`, `workState`, `taskStates`, `latestRun`
- Produces: `TasksArgs`, `parseTasksArgs(argv: string[], cwd: string): TasksArgs`, `listTasks(args: TasksArgs, env: NodeJS.ProcessEnv): string`, `runLine(r: RunRecord, merge: RunMerge, live: boolean): string`
  - `usage: factory-run --tasks <slug> [--workspace <dir>]`

**Depends on:** Task 10, Task 11, Task 14

Dependency note: Its tests make merges and adoptions with Task 13a's `mergeRun`, a test's use, so not under Consumes; A's Minor 10.

- [ ] **Step 1: Write the failing tests** in `test/tasks.test.ts`, with records written as the runner writes them and merges made by `mergeRun` (a fixed nonce):
  - 6.4's Milestone 2 example, byte for byte: eight run lines in id order with `merged <sha7>`, `unmerged`, `head - -`, a live run, then `task 5 merged`, `task 6 merged`, `task 8 live`, then `merged: 1 2 3 4 5 6`.
  - A run line's every field: `F1`, `suite` and `-` for the task; `-` for no milestone; a handled run's `<state> <handled>`; `missing` for a pruned head or merge (never `ancestry-unknown`); `in-work` for a head on the work branch with no merge of its own; a builder with no head shows `head - -` and its task `ended`.
  - `unrecorded-merge <sha7> <run>|-` lines before the run lines, exit 0; a dropped task `task <n> dropped`; a task with no run not listed; small work (no promoted plan) has no task lines.
  - A builder commit that changes the work branch's plan copy: a `plan-drift: …` line before the run lines naming that commit, the task lines from the approved copy, exit 0.
  - A broken repo is `ancestry-unknown`, a record with a non-sha `head`, a `merged` whose second parent isn't the head, or a bad `own-commits` line is `bad-run-record`, each 65 with nothing else printed; a slug `WORK_SLUG` refuses is a usage error (64) and reaches no git; `--leftovers`' checks run first (an unregistered workspace refused before git).
  - After each merge of 10.1 #4's `factory-merge` cases, `--tasks` agrees with what was merged, and moving `work/<slug>` back past a merge unmerges its task.
- [ ] **Step 2: Run** `node --test test/tasks.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** as a listing mode beside `--leftovers` (`parseFactoryRunArgs` dispatches on `--tasks`), writing nothing; the task lines come from `readPlan` on the approved copy's text. `USAGE` and the README's usage block gain its line.
- [ ] **Step 4: Run** `node --test test/tasks.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): --tasks <slug>, the records' and git's account of a work's runs and tasks`.

### Task 18: `factory-run --drop` (spec 5.4, 6.4 `--drop`)

**Weight:** integration.

**Files:**
- Modify: `src/run/close.ts`, `src/run/args.ts`, `src/run/main.ts`, `bin/factory-briefing`, `README.md`
- Test: `test/drop.test.ts`, `test/briefing.test.ts`

**Interfaces:**
- Consumes: `checkedRun`, `readRecords`, `latestRun`, `TASK_FORM`
- Produces: `DropArgs`, `parseDropArgs(argv: string[], cwd: string): DropArgs`, `dropRun(args: DropArgs, io: RunIo): number`
  - `usage: factory-run --drop <run-id> [--workspace <dir>]`; the refusals `not-a-task`, `not-latest` (65)

**Depends on:** Task 6, Task 17

- [ ] **Step 1: Write the failing tests** in `test/drop.test.ts`:
  - A task's latest run, ended in any state, closed `--abandoned` or not: `handled: dropped` in its `run.json`, written under the lock after the run temp is emptied, printing `run r0059: done, handled: dropped (T5)`, exit 0; dropping it again prints the same; a `running` record whose runner is gone becomes `failed`, `runner-gone`, then dropped; `--tasks` then shows `task 5 dropped`.
  - Refused, each with nothing written: `unknown-run`; `bad-run-record`; `not-a-task` for no task, `F1` and `suite`; `run-live`; `already-handled` for a run closed `--replaced-by`; then `not-latest: r0057 is not T5's latest run; drop r0059` for a builder whose task's review at the head ran after it, and for an earlier fix round; `scrub-incomplete` records nothing.
  - `--close --abandoned` is unchanged: on a `done` run with a run temp left it still empties it and records nothing; on one with none it still refuses `run-done`.
  In `test/briefing.test.ts`: a run `handled: dropped` reads as closed (`re_handled`), as `abandoned` does.
- [ ] **Step 2: Run** `node --test test/drop.test.ts test/briefing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** beside `closeRun` in `src/run/close.ts`, sharing its scrub and its `runner-gone` step; the refusals in the spec's order. `USAGE` and the README's usage block gain its line; `bin/factory-briefing`'s `re_handled` matches `dropped`.
- [ ] **Step 4: Run** `node --test test/drop.test.ts test/briefing.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): --drop <run-id> gives a task up, on its latest run only`.

### Task 19: The resume, from records and git (spec 7.7, 10.1 #5)

**Weight:** integration.

**Files:**
- Test: `test/resume.test.ts`

**Interfaces:**
- Consumes: `listTasks`
- Produces: none

**Depends on:** Task 14, Task 17

Dependency note: Its tests merge, crash and adopt with `mergeRun` and `MergeIo`, a test's use, so not under Consumes.

- [ ] **Step 1: Write the tests** in `test/resume.test.ts`, each with a work, its records and git, and no ledger entry:
  - A builder run that ended `done` with no session open: `--tasks` lists it ended with its head `unmerged`, so the next step is its review, and its task line is not `live`.
  - A task merged and recorded with no ledger entry: `--tasks` lists `task <n> merged`, and the work branch's head is a merge with no suite run at it (no run of task `suite` based there).
  - A crash between `factory-merge`'s merge and its record (`io.faultAt("merged")` throwing): `--tasks` prints `unrecorded-merge <sha7> <run>`; `factory-merge <run>` adopts it; `--tasks` then lists the task merged with no `unrecorded-merge`.
  - A builder that ended `done` with no head: `head - -`, its task `ended`, never `in-work`.
- [ ] **Step 2: Run** `node --test test/resume.test.ts`. Expected: PASS once Tasks 14 and 17 are merged. A FAIL stops this task: its builder reports it, the controller opens a fix task on Task 14's or Task 17's files, and this task is committed after that fix (A's Minor 11; this task's Files are its test only).
- [ ] **Step 3: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 4: Commit.** Message: `test: the resume reads records and git, not the ledger`.

## Milestone 3: The graph

When this milestone is done, a plan's tasks state their `Depends on` and `Alone` lines and their Files and Interfaces in a form the tool reads; `factory-plan check` refuses a malformed, forward or missing dependency; `factory-plan graph <plan>` prints every milestone's edges, barriers and waves for a draft; `graph --work <slug>` prints the first open milestone's, from the approved plan and from what git and the records say is merged and dropped, and is the only source of a wave; `task --work` gives a brief its task's text from the approved copy; and the architect's template writes plans that run in waves.

### Task 20: The task lines and `check`'s three refusals (spec 5.1, 5.2, 6.4 `factory-plan check`, 10.1 #6)

**Weight:** judgment.

**Files:**
- Create: `src/plan/task-lines.ts`
- Modify: `src/plan/cli.ts`
- Test: `test/plan-lines.test.ts`

**Interfaces:**
- Consumes: none
- Produces: `TaskLines` (`{ dependsOn: number[] | undefined; alone: string | undefined; paths: string[]; barriers: string[]; consumes: Set<string>; produces: Set<string>; interfacesReadable: boolean }`), `readTaskLines(text: string): TaskLines`
- Produces: `filesSpans(line: string): { paths: string[]; barriers: string[] }`, `interfaceNames(section: string): { consumes: Set<string>; produces: Set<string> } | undefined`, `EXTENSION`
- Produces: `checkDependencies(plan: Plan, text: string): void` (its Plan is the interface src/plan/read.ts exports, which `readPlan` returns, never src/run/setup.ts's run plan; A's Minor 13)
  - `dependency-forward`, `dependency-missing`, `dependency-unreadable` (65), in `factory-plan check`

**Depends on:** none

- [ ] **Step 1: Write the failing tests** in `test/plan-lines.test.ts`, on lines copied from the 0.3.0 plan (`docs/design/2026-11-29-engines-and-copilot-plan.md`) as fixtures and on synthetic ones:
  - Files: only `- Create:`, `- Modify:` and `- Test:` lines are read; a trailing `:123` or `:123-145` is dropped; a span with a space is skipped (`# What this Copilot CLI version does, verified`, `## Unreleased`); a leading `./` is dropped and `./Makefile` is a path; a span ending `/` is a folder.
  - Bare names: the 0.3.0 plan's Task 13 line reads `test/fixtures/copilot/not-logged-in.jsonl` and `test/fixtures/copilot/usage.json`, and each also at the root; its Task 23's `package.json` after `.claude-plugin/marketplace.json` reads both; its Task 21's leading `README.md` is `bare-name README.md`; a bare name after a folder is `bare-name`.
  - Barriers: its Task 11's `VERIFIED_COPILOT` is `not-a-path VERIFIED_COPILOT`; `src/*.ts`, `src/?.ts`, `src/[ab].ts` are `glob`; no Files list, or a Files line with no path, is `no-files`; no `Depends on` line is `no-depends`; an `Alone` line is `alone`.
  - Interfaces: readable when every top-level bullet starts `Consumes:` or `Produces:` with a span or `none`; a name is a span's leading identifier (`copilotHome` from `copilotHome(runTmp)`), nested lines included; a path span names nothing; prose, "Produces in `src/engines/copilot.ts`:", another bullet, or no section is unreadable, which is `unreadable-interfaces` only for a task with no readable `Depends on` line.
  - `Depends on`: `none`; `Task 5, Task 6`; `Task 5 and Task 6`; `Task 2, Task 5 and Task 6`. `factory-plan check` refuses, 65, naming the task's line: a task naming itself or a later task (`dependency-forward`), a task the plan lacks (`dependency-missing`), a line that is neither `none` nor such a list, or two lines in one task (`dependency-unreadable`); a task with no line passes `check`. The 0.3.0 plan passes `check`. This plan is no fixture: its Tasks 13a and 13b are not `### Task <n>` headings, so `check` refuses it (R138).
- [ ] **Step 2: Run** `node --test test/plan-lines.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `readTaskLines` on `taskText`'s output, so the lines are read as the brief gives them; outside code fences only, as `readPlan` reads headings. `check` calls `checkDependencies` after `readPlan`.
- [ ] **Step 4: Run** `node --test test/plan-lines.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(plan): read a task's Depends on, Alone, Files and Interfaces; check's dependency refusals`.

### Task 21: Edges, barriers, waves and the plain graph (spec 5.3, 5.4, 6.4 `factory-plan graph <plan>`, 10.1 #6, 10.3 #3, S34)

**Weight:** judgment; security.

**Files:**
- Create: `src/plan/graph.ts`
- Modify: `src/plan/cli.ts`, `README.md`
- Test: `test/graph.test.ts`

**Interfaces:**
- Consumes: `readTaskLines`, `TaskLines`, `checkDependencies`
- Produces: `MANIFEST_GROUPS`, `Edge` (`{ from: number; to: number; reasons: string[]; unstated: boolean }`), `GraphInput` (`{ tasks: number[]; lines: Map<number, TaskLines>; merged: Set<number>; dropped: Set<number>; sharedFiles: string[] }`)
- Produces: `MilestoneGraph` (`{ milestone: string; tasks: number[]; edges: Edge[]; barriers: Map<number, string[]>; held: string[]; waves: number[][] }`), `graphMilestone(input: GraphInput, earlierMerged: (n: number) => boolean): MilestoneGraph`, `formatGraph(g: MilestoneGraph): string`
- Produces: `plainGraph(text: string): string`
  - `usage: factory-plan check <plan> | task <plan> <n> --out <file> | graph <plan>`

**Depends on:** Task 20

- [ ] **Step 1: Write the failing tests** in `test/graph.test.ts`:
  - Each edge class (stated, file, interface, shared) and each barrier reason, with its reasons printed on its `edge i j` line; a path case-insensitively shared; a folder covering a path under it; each manifest group, and `package.json` with `package-lock.json` in another folder not shared; two paths under a folder named `migrations` shared; a `sharedFiles` entry; `unstated` for an edge the files or interfaces show and the plan didn't state, and none for a task whose Interfaces are unreadable but whose `Depends on` is readable.
  - A barrier waits for every earlier task and every later one waits for it, so it has a wave to itself.
  - The first open milestone only; `dropped <n>` and `held <k> waits-for <n>` for its dependents, directly or not; `held <n> unmerged-dependency <m>` for a task naming an earlier milestone's unmerged task, and `held <k> waits-for <n>` for each later task of its milestone.
  - Spec 5.4's unitconv example prints exactly its edge, barrier and wave lines.
  - The plain form: every milestone, each as if every earlier one were merged, never `unmerged-dependency`, each block after a line `milestone <n>` of its own (`milestone 1`, then its lines, then `milestone 2`, R142); the same output twice, byte for byte; a plan with no dependency lines gives waves of one in plan order.
  - Generated plans (a seeded generator of milestones, tasks, files and lines, a few hundred cases): plan order is a valid serial order of the edges, and no two tasks of a wave share an edge.
  - Acceptance 10.3 #3: the 0.3.0 plan's text with `**Depends on:** Task 11` added to Tasks 12, 13 and 14 puts Tasks 12, 13 and 14 in three waves of their own after Task 11's wave; Task 11 is a barrier (`no-depends`, `not-a-path`); the edges 12 → 13, 12 → 14 and 13 → 14 each name `file src/engines/copilot.ts` and `file test/engines.test.ts`; Task 13 is `not-a-path` for `plan-budget`, `rate-limit` and `bin`, and its bare fixture names read under `test/fixtures/copilot/`; Tasks 12 and 14 have unreadable Interfaces and are no barriers.
  - `factory-plan graph <plan>` refuses `dependency-forward`, `dependency-missing` and `dependency-unreadable` as `check` does.
- [ ] **Step 2: Run** `node --test test/graph.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the longest-path layering over the open milestone's tasks that are neither merged, dropped nor held; output in task order, deterministic. `USAGE` and the README's usage block gain `graph <plan>`.
- [ ] **Step 4: Run** `node --test test/graph.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(plan): edges, barriers and waves; factory-plan graph <plan>`.

### Task 22: `graph --work` and `task --work` (spec 5.4, 6.4 `graph --work`, `task --work`, 10.1 #7, S39, R130)

**Weight:** integration; security.

**Files:**
- Modify: `src/plan/cli.ts`, `README.md`
- Test: `test/graph-work.test.ts`

**Interfaces:**
- Consumes: `graphMilestone`, `formatGraph`, `readTaskLines`, `workContext`, `approvedPlan`, `checkDrift`, `readRecords`, `workState`, `taskStates`
- Produces: `graphWork(slug: string, env: NodeJS.ProcessEnv): string`, `taskWork(slug: string, n: number, out: string, env: NodeJS.ProcessEnv): void`
  - `usage: factory-plan check <plan> | task <plan> <n> --out <file> | task --work <slug> <n> --out <file> | graph <plan> | graph --work <slug>`; the refusals `plan-unpromoted`, `plan-drift`, `unrecorded-merge`, `ancestry-unknown` (65)

**Depends on:** Task 10, Task 11, Task 14, Task 17, Task 21

Dependency note: Its tests merge, adopt and list with `mergeRun` and `listTasks`, a test's use, so not under Consumes.

- [ ] **Step 1: Write the failing tests** in `test/graph-work.test.ts`, run from a temporary workspace with records and merges made by `mergeRun`:
  - `graph --work unitconv` prints the plan line (`plan proposals/unitconv/plan-v2.md, promoted 1f2e3d4, the same on work/unitconv`), `merged: …`, `dropped`, `held` lines, then the first open milestone's edges, barriers and waves; it reads `parallel.shared-files` from the project's settings and a non-default `promote.plan-dir`.
  - It reads the approved copy, never the work branch's: a builder commit that changes `<plan-dir>/unitconv.md` is `plan-drift` naming that commit; no promote line is `plan-unpromoted`; an `unrecorded-merge` on the work branch is refused, 65; a broken repo is `ancestry-unknown`; the workspace's checks run before any git; a slug `WORK_SLUG` refuses reaches no git (64).
  - A builder that recorded no head keeps its task in its wave; a merged task leaves the waves; a dropped task and its dependents leave them with `dropped` and `held` lines; moving `work/<slug>` back past a merge puts its task back.
  - After each of 10.1 #4's merge cases (a merge, `already merged`, an adoption, a refusal, a `--main` bring-in, a crash before the record), `graph --work`'s `merged:` line and `--tasks`' (`listTasks`) `merged:` line name the same tasks (A's M8).
  - `task --work unitconv 5 --out <file>` writes Task 5's text from the approved copy, byte for byte as `taskText` gives it, after the same drift check, refusing as `graph --work` does; `--out` is confined as `task <plan>`'s is.
- [ ] **Step 2: Run** `node --test test/graph-work.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both forms on `workContext`, with no `--workspace` flag (R130: they run from the workspace, as `task <plan>` does); the merged and dropped sets come from `workState` and `taskStates`, never from ancestry alone. `USAGE` and the README's usage block take the final line above.
- [ ] **Step 4: Run** `node --test test/graph-work.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(plan): graph --work and task --work, from the approved plan and the records`.

### Task 23: The architect's template and guidance (spec 5.1, 11)

**Weight:** judgment.

**Files:**
- Modify: `roles/architect.md`
- Test: `test/architect-template.test.ts`

**Interfaces:**
- Consumes: `readTaskLines`
- Produces: none

**Depends on:** Task 20

- [ ] **Step 1: Write the failing tests** in `test/architect-template.test.ts`: the template's task block has `**Depends on:**` and the optional `**Alone:**` lines right after `**Interfaces:**`; its Files lines follow 5.1's form (each path in full, one to a span, `./Makefile` for a root file with no extension, nothing else in backticks); its Interfaces bullets are `Consumes:` or `Produces:` with each name in backticks or `none`; `readTaskLines` of the template's example task gives no barrier reason; the plan header reads "each task is implemented test-first and reviewed before it is merged"; the four guidance lines are there (one task per file of a milestone where the work allows; a new dependency in an early task of its own; shared documents in one late task; the numbering stays a valid serial order).
- [ ] **Step 2: Run** `node --test test/architect-template.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the template and guidance changes, nothing else in the role.
- [ ] **Step 4: Run** `node --test test/architect-template.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(architect): Depends on and Alone lines, and Files and Interfaces the graph can read`.

## Milestone 4: The skill

When this milestone is done, the coordinator's skill runs a milestone in waves under `auto` and one task at a time under `off`, merges every task by `factory-merge` in both modes, resumes from `--tasks` and `graph --work`, drops a task by `--drop`, and sends what only the owner may decide to the owner; every reference that merges, briefs or names a slug says so; and the task reviewer flags a change outside its task's Files list.

### Task 24: parallel.md, SKILL.md, milestones.md and runs.md (spec 9, 7.2-7.7, S31, S33-S37, 10.1 #9)

**Weight:** judgment; security.

**Files:**
- Create: `skills/factory-coordinator/references/parallel.md`
- Modify: `skills/factory-coordinator/SKILL.md`, `skills/factory-coordinator/references/milestones.md`, `skills/factory-coordinator/references/runs.md`
- Test: `test/skill-parallel.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes: `parseMergeArgs`, `parseTasksArgs`, `parseDropArgs`, `graphWork`, `taskWork`
- Produces: none

**Depends on:** Task 14, Task 16, Task 18, Task 22

Dependency note: Task 16, so that no reference says a raw merge asks before the rule is gone; B's m1.

- [ ] **Step 1: Write the failing tests** in `test/skill-parallel.test.ts`, a line per ruling (R135), and change `test/skills.test.ts`'s milestones.md anchors that pin the lines this task replaces (A's B4): `factory-guard work/<slug>..factory/<run-id>` (step 5's guard, now `factory-merge`'s step 9) becomes `factory-merge <run-id>`, and `--no-ff` (step 6's raw merge) goes; `git cherry-pick -n` and every other anchor stay. Task 25 changes no anchor in that file.
  - parallel.md exists and SKILL.md's table links it as "Parallel tasks: waves, merges, the suite runs, resume"; every code it names is one a tool prints (the codes collected from `src/`'s `FactoryError` and `refuse` calls); its fenced commands parse (the existing `PARSERS` check covers it).
  - parallel.md: its "When" (`factory-config get parallel.mode` is `auto`); `factory-run --tasks <slug>` then `factory-plan graph --work <slug>` at each wave's start, never the plain form or the work branch's copy; the merge's two steps, `factory-merge <run-id>` then the suite run, and a quiet suite run at the wave's end (S33); never widen what the graph allows (S34); a task that changes what the product trusts runs alone (S35); autonomy and gates unchanged (S36); after `stopped-limit`, nothing new on that engine, and waiting out `parallel-cap` and `lock-busy` (S37); S31's brief line; every merge by `factory-merge`, never a raw `git merge`, said in one line, the only line of parallel.md that names a raw merge in a code span (R145 pins it); an `unrecorded-merge` or a task line `task <n> in-work` to the owner after one adoption try, read from the task lines, never the run lines; a task given up by `factory-run --drop <its latest run>`, never `--close`; a suite run's `head - -` is its normal end, judged by its report; a fix task's or a no-task run's DONE with no head is ruled on and ledgered or asked, never dropped; what it decides alone, what follows `autonomy`, and what always asks the owner.
  - parallel.md, the calls and factors the coverage map gives this task (A's M8): a held task's wave closes without it, and when settled it rejoins at the next wave's start on its own line at its own task base, `--base factory/<old run>` after `NEEDS_CONTEXT`, else a fix round on its latest branch (call 7); merges as tasks become ready, ties in plan order, and a free builder slot goes first to a due suite run, then to work already started (call 8); a suite run after every merge, the wave's first included (call 12); the breaker's thresholds, two conflicts in a milestone, one composition failure, or two missing edges in a wave, and its fallback to waves of one (call 15); the next wave starts only when the last has closed and its quiet suite run passed (call 3); milestones, triage fix tasks and the final fix wave run one at a time in both modes (call 13); the longest task first when slots are fewer than tasks, and a test flaky under parallel load in two waves narrows the next waves by one builder, said in the milestone summary; a conflict on a file the graph didn't see as shared proposes it for `parallel.shared-files` once no run is live; a task whose report lists a file outside its Files list that another task of the wave lists or has merged merges last; on Copilot a spent allowance may become paid usage; each run installs its dependencies again in its own clone, and a cache shared between runs stays the owner's `sandbox.writable` entry; at `all-decisions` a wave's questions go to the owner in one message where they can (5.5's rows); the owner's message at a milestone's start names the waves and the width (`M2 in three waves: 5 6 8, then 7, then 9`), the milestone summary's waves, conflicts, rebuilds, missing edges, suite runs, fallback, tests flaky under load, and wall time against worker time, in the summary's prose and never in `metrics.md`'s table (call 16), and the extra runs counted under `auto` (7.8).
  - SKILL.md: the tools line names `factory-merge`; the "**Commands run as written.**" paragraph's list of commands no rule covers gains a raw `git merge`, beside its `git merge --ff-only`, which the coordinator never runs; no other line of SKILL.md names a raw merge in a code span (R145 pins that paragraph).
  - milestones.md: "Parallel tasks" points to parallel.md; step 1 is `factory-plan task --work <slug> <n> --out …` in both modes, its command with `--task <n>`, a fix task's `--task F<n>`, and the fix round's two commands (L52, L53) carry the task's `--task` too; the plan's form checked on `proposals/<slug>/plan-v<n>.md`; `plan-drift` a finding; steps 5 and 6 one step, `factory-merge <run-id>`, with each refusal's meaning (`sibling-ancestor`, `merge-conflict`, `guard-hit`, `plan-drift`, `no-head` with the review at the head for a plan task's builder and the coordinator's ruling for a fix task's, `unrecorded-merge`, `in-work`, `not-on-work`, `integration-dirty`, `git-failed`); step 7 has no `merge --abort`; a `sibling-base` refusal is a wrong `--base`.
  - runs.md: the caps (`off` holds committing roles to one, `auto` clamps to the owner's); `lock-busy` amid many runs waits for the next notice, and is in the list of failures whose branch wasn't brought back; `--task`'s three forms and `sibling-base`; `--tasks` and what stops the work; `--drop` with `not-a-task` and `not-latest` ("drop the task's latest run, which the message names"); a plan task's builder `done` with `fetched: false` and no head; the `--stop` row's exception for a stop during the lock wait; `--close <run-id> --abandoned` on a `done` run as scrub-only; the command lines that start a builder or a stand-in builder with `--milestone` (L28 to L34) carry `--task <n>` (a fix task's `F<n>`; `<n>` is a sample the `PARSERS` check fills); the restart line (L258) carries the task: "The run's `--work`, `--milestone` and `--task` go on the new run too", so a continue run is on its task's line (spec L302) and isn't refused 64 (Task 4; re-review N7); the code table with `factory-merge`'s codes and `slug-used` ("A slug an earlier work used: name the work again, as design-phase.md says; never delete its records").
- [ ] **Step 2: Run** `node --test test/skill-parallel.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** parallel.md from spec 9's bullets and 7.2-7.7, with the exact commands and the wave and ledger entries of 7.7; the other three files by spec 9's lines, nothing more.
- [ ] **Step 4: Run** `node --test test/skill-parallel.test.ts test/skills.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs(skill): parallel.md, and milestones.md and runs.md merge by factory-merge in both modes`.

### Task 25: The other references, the task reviewer and the README's lines (spec 9, 7.5, S31, S39, 10.1 #9)

**Weight:** judgment; security.

**Files:**
- Modify: `skills/factory-coordinator/references/final-and-merge.md`, `skills/factory-coordinator/references/small-work.md`, `skills/factory-coordinator/references/onboarding.md`, `skills/factory-coordinator/references/guard-hits.md`, `skills/factory-coordinator/references/changing-course.md`, `skills/factory-coordinator/references/ledger.md`, `skills/factory-coordinator/references/briefs.md`, `skills/factory-coordinator/references/learning.md`, `skills/factory-coordinator/references/design-phase.md`, `roles/task-reviewer.md`, `README.md`
- Test: `test/skill-references.test.ts`

**Interfaces:**
- Consumes: `parseMergeArgs`, `slugUsed`, `taskWork`
- Produces: none

**Depends on:** Task 12, Task 14, Task 16, Task 22

Dependency note: Task 16, as for Task 24, so that no reference says a raw merge asks before the rule is gone; B's m1.

- [ ] **Step 1: Write the failing tests** in `test/skill-references.test.ts`, a line per ruling (R135):
  - final-and-merge.md: the fix wave's step 2 is `factory-merge <run-id>`; the landing's step 3 is `factory-merge --main <slug>`, with no `merge --abort`, and the resolving builder's branch merges by `factory-merge <run-id>`; landing's `unrecorded-merge` and `bad-run-record` go to the owner. "Never another kind of merge here, and never a `git merge` of your own onto the main branch." (L118) stays word for word (R145 pins it), and no line this task writes in any reference names a raw merge in a code span: a prohibition is said in words, or on that line.
  - small-work.md: its one task merges by `factory-merge <run-id>`.
  - onboarding.md: `factory-merge --main onboarding`; `resurvey<yyyymmdd>b`, then `c`; a conflict, in `CLAUDE.md` or elsewhere, goes to a builder at `--base work/onboarding` whose brief gives the approved `CLAUDE.md` to copy byte for byte; no `-` in any slug it suggests.
  - guard-hits.md: "At a task's merge" names `factory-merge`'s `guard-hit` and `factory-guard work/<slug>..factory/<run-id>`.
  - changing-course.md: step 5's second check is `factory-plan task --work`'s drift check, with `<promote.plan-dir>`.
  - ledger.md: the two wave entries of 7.7 and `line base <sha>`.
  - briefs.md: BASE is the task base; `Flaky` for a test that fails on time and passes alone; S31's line with "other than the commits this brief names"; a rebuild's brief names its old line's commits to cherry-pick; a rebuild's or fresh build's brief reports, not fixes, a failure outside its task.
  - learning.md: "Always the owner" gains `parallel.mode: auto` and removing a shared-files entry; its small changes gain adding one; `commits: true` needs `kind: builder`.
  - design-phase.md: "Name the work": never reused (`slug-used`), never `software`; the plan's form step names the three `dependency-*` refusals; under `auto`, the plain graph's barrier reasons go back to the architect.
  - `roles/task-reviewer.md`: every file the diff changes outside the task's Files list is a finding, and so is any change to `<promote.plan-dir>/<slug>.md`, in both modes.
  - README: the commands that ask ("In an unattended autonomous run, these still ask") add a raw `git merge`, with "never answer its prompt with don't ask again: that writes an allow rule into `.claude/settings.local.json`" (B's m5); the tools that don't ask add `factory-merge`; `factory-branch`'s refusals add `slug-used`.
- [ ] **Step 2: Run** `node --test test/skill-references.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** each file's lines from spec 9, nothing more. The existing anchors in `test/skills.test.ts` (onboarding.md's `resurvey<yyyymmdd>`, guard-hits.md's "at a task's merge", the rebuild's `git cherry-pick -n`) are kept, not changed, and this task edits no line of that file (Task 24 changes milestones.md's anchors, and runs beside it); should one fail, stop and say so.
- [ ] **Step 4: Run** `node --test test/skill-references.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs(skill): every reference merges by factory-merge; the task reviewer flags files outside the task`.

## Milestone 5: Docs and the release

When this milestone is done, the README, the CHANGELOG and the design's history say what 0.4.0 changes and what an owner must do before updating; no reference holds a raw merge; and the plugin is 0.4.0, ready for the owner's trial.

### Task 26: README, CHANGELOG and design.md (spec 11, 8.5, R135, R145)

**Weight:** judgment; security.

**Files:**
- Modify: `README.md`, `CHANGELOG.md`, `docs/design/design.md`
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes: none
- Produces: none

**Depends on:** Task 24, Task 25

- [ ] **Step 1: Write the failing tests** in `test/skills.test.ts`:
  - No reference, nor SKILL.md, holds a raw `git … merge` command, by R145's check: every fenced line (any language, `\` continuations joined, as the allowed-commands check joins them) and every inline code span of the other lines, each through `shellCommands`; a hit is a command whose first word is `git` or ends in `/git` and one of whose later words is exactly `merge`. Its exempt lines, each by file and full trimmed text and each required to be found: SKILL.md's "**Commands run as written.**" paragraph, parallel.md's S31 merge line, and final-and-merge.md's "Never another kind of merge here, …" line (L118). Today it finds, besides those, final-and-merge.md L43, L95 and L96, milestones.md L73 and L77, small-work.md L91 and onboarding.md L196, each of which Task 24 or 25 rewrites.
  - The check on a temp copy of the skill folder, `references/runs.md` gaining in turn: an inline `` `git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> merge --no-ff --no-edit factory/r0001` ``, a fenced `sh` line `git -C <repo> merge x`, and an elided `` `git … merge --abort` ``, each a hit; `` `git -C <repo> merge-base --is-ancestor a b` `` and `` `git log --no-merges` ``, no hit; and in a copy whose exempt SKILL.md paragraph has one word changed, that paragraph is a hit and its exemption is reported missing.
  - README: Configuration names `parallel.mode` and `parallel.shared-files`, that `off` holds the builders' cap to one and `auto` clamps both caps to the owner's; How it works has the waves paragraph; the security model names S30-S39 a line each, that every worker can read the product repo's branches, that Claude workers share one folder, and 8.5's per-workspace, disk and CPU notes; the plan's two new lines are named where plans are; a line for each of spec 12's five Known residuals, each naming who accepts it (content taken as new commits; availability means, the stalled catch-up and the rebuild's guessable commits; the repo's refs readable by every worker; the objects read through the alternates; the smaller ones: the first work's `git worktree add -b`, a nonce guessed at 2^-128, an unreadable run record refusing every new branch and landing) (A's M8).
  - CHANGELOG `## Unreleased` starts with a `- **Upgrade**` line naming `0002-merge-tool`, `work-in-flight`, "land or stop each piece of work under 0.3.0 before updating", that a work marked stopped with commits its main branch lacks lands only after each of its merges is adopted (B's m10), and `upgrade-pending`; and names each change for existing owners of spec 11's list: `factory-merge` and the gone `git merge` rule, `parallel.builders` above 1 held without `auto`, the clamp, `bad-role` for `commits: true`, `--task` and `sibling-base`, `plan-drift`, merged only by a recorded merge and `unrecorded-merge` at landing, the `Factory-Merge:` trailer, no head for a branch with none of its own, `not-latest`, a stop during the lock wait, `slug-used` and never `software`, the brief line and the task reviewer's rule, an old plan running one task at a time.
  - design.md's section 15 gains item 12, naming `2026-11-30-parallel-workers.md`.
  - The test "0.3.0 is released: …" loses its check that the changelog has no `## Unreleased` (this task adds one; Task 27 replaces the test); its other checks stay, its migrations list as Task 16 left it.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose** from spec 11 and 8.5, each sentence one a test line or a spec line backs; no person, email or local path.
- [ ] **Step 4: Run** `node --test test/skills.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the README, changelog and design history cover parallel workers and factory-merge`.

### Task 27: Release 0.4.0, up to the owner's trial (CONTRIBUTING "Making a release", spec 11)

**Weight:** mechanical.

**Files:**
- Modify: `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `package.json`, `package-lock.json`, `CHANGELOG.md`, `README.md`
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes: none
- Produces: none

**Depends on:** Task 26

- [ ] **Step 1: Write the failing test** in `test/skills.test.ts`: the CHANGELOG has `## 0.4.0 (<YYYY-MM-DD>)` and no `## Unreleased`, its section starts with the `- **Upgrade**` line naming `0002-merge-tool`, the migrations are `0001-coordinator-settings.ts` and `0002-merge-tool.ts`, and the README's Status starts `Version 0.4.0.` and says the trial is the owner's, on this release candidate; the test "0.3.0 is released: …" that this one replaces goes. In the test "C17's one PASS is recorded with its conditions, and no doc claims more of it", the Status anchor that begins "0.3.0 is a release candidate: its Copilot leg, …" keeps only its part from "The Keychain denial's probe, [C17](…), passed once" to "it shows nothing about Claude workers", unchanged, so C17's conditions stay pinned and no 0.4.0 Status names 0.3.0 as a release candidate (A's M7); its other anchors stay.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Set the version:** `npm version 0.4.0 --no-git-tag-version`; `0.4.0` by hand in `plugin.json` and in `marketplace.json`'s plugin entry; rename `## Unreleased` to `## 0.4.0 (<today>)`; start the README's Status with `Version 0.4.0.` and say the trial is the owner's; drop its "0.3.0 is a release candidate: its Copilot leg, …" clause and keep the C17 sentence as Step 1 pins it.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS, `test/plugin.test.ts` (the five fields equal) included.
- [ ] **Step 5: Commit.** Message: `release: 0.4.0`. Stop here: no tag, no push, no publication. The trial (10.4), the tag and its publication are the owner's.

## The owner's trial (10.4)

The trial is no task of this plan (R117). It is 10.3's sixth acceptance criterion, run by the owner on Task 27's release candidate before the tag and its publication, on their own accounts. As spec 10.4 sets it up:
- a unit-conversion CLI whose plan has two milestones and eight tasks: two independent pairs, a task that adds a dependency, a shared test file, one task marked alone, and a catch-up task with a dependent that an earlier task already does;
- the same promoted plan run twice, from the same settings and engine: `parallel.mode: auto` with `parallel.builders: 2`, and `off` as the control;
- a reset builder and a pre-minting sibling, as 10.4 describes, plus a short Copilot leg.

It passes when:
- both runs merge the same tasks, with green final suites;
- every merge on both work branches is a `factory-merge` merge commit that its run's record names, with its suite run under `auto`; no tool reports `unrecorded-merge`, and no task ends `in-work`;
- the catch-up builder and the reset builder record no head and are never `in-work`. The catch-up task is decided by its review at the head, and the reset one is built fresh on its review's finding;
- the catch-up task's dependent is held when the task is dropped, goes to the architect with it, and waits for the owner's yes to the amended plan; nothing unreviewed merges meanwhile;
- the pre-minting sibling's merges are its own commits. Each merge the tool then makes is in no `own-commits` file and carries its `Factory-Merge` trailer. The sibling's own branch is refused `sibling-ancestor`, naming that run, and goes as a missing edge;
- the control has every `hidden-input`, `brief-leak` and guard hit that the parallel run has;
- parallelism adds no Critical or Important finding;
- the extra runs are within 7.8's count, and the parallel run's wall time is lower;
- no merged branch brings in another run's own commit that the work branch didn't already hold. What that check can't see is looked for in the task reviews' findings of changes outside the Files list;
- the plan file on the work branch matches the approved copy at every wave;
- a session ended by force after a merge and before its ledger entry resumes without a duplicate run.

It stops and counts as failed if the parallel run reaches twice the control's run count.

## Self-review

**Spec coverage.**
- Every section from 5 to 11, every S-ruling (S30 to S39), every call (1 to 31) and every 10.1 item maps to a task in the table below. A row names a task whose Step 1 has a test line for it, except where the row says **prose only** (the task writes the text and no test reads it) or names no task.
- Three things are left out on purpose, each by a ruling:
  - the sandbox narrowing, spec 8.2 #4, 10.1 #8's second half and anti-goal 7. The owner deferred it to 0.4.x (question 5; R116);
  - 0002's optional note in `factory-config check`, 10.1 #10's last clause (R120);
  - the live trial, 10.3 #6 and 10.4, which is the owner's (R117).
- Where the plan meets a spec line other than as written, it says so:
  - Spec 11 and 10.1 #10 name `test/templates.test.ts`. It is unchanged: the workspace template holds no `git` rule, so a new workspace's rules are tested in `test/permissions.test.ts` and `test/upgrade-0002.test.ts` (R118).
  - 10.1 #9 puts the skill's lines in `test/skills.test.ts`. They go in `test/skill-parallel.test.ts` (Task 24) and `test/skill-references.test.ts` (Task 25). The raw-merge check, the `PARSERS` entry and the changed anchors stay in `test/skills.test.ts` (R135; Tasks 13a, 24 and 26).
  - 10.1 #4's "the date fixed in the test's environment" is a stand-in `git` that sets the commit dates. The tool's git gets `ownerGitEnv`, which drops every `GIT_*` variable, so the tool itself has no date seam (Task 13b).
  - 10.1 #4's "after each, `graph --work` and `--tasks` agree" is checked after one case of each kind (Task 22), not after every case of Tasks 13a, 13b and 14.
  - Spec 6.4 gives `graph --work` (L264) and `--tasks` (L343) `--leftovers`' checks. `workContext` adds `checkUpgradeState` to them, as `factory-merge`'s list has it (L294), and `--leftovers` itself keeps its 0.3.0 checks, so it still works before an upgrade (R129, the 0.2.0 plan's R57; Task 10).
  - 10.1 #9's "no raw `git … merge` left in any reference" is read as no command to run one: three lines that forbid one, two of which spec 9 asks for, are exempt, each pinned by its full text (R145; Task 26).
- Sections 1 to 4, and 12's "Decided", "Not taken" and "For the owner", set context and add no code. 12's Known residuals are a README line each, tested (Task 26). Section 13 is a sketch the spec doesn't build.

**Type consistency.** Each name is produced by one task and consumed only by tasks that reach it through their `Depends on` chain. The exceptions are `RunRecord`, which Tasks 2, 4 and 5 extend, and test-only uses, which go on a `Dependency note:` line below the Depends on line rather than in Interfaces (5.1's grammar has neither a third Interfaces bullet nor prose on the Depends on line).
- The run record's `merged`, typed in Task 5, is written only by `factory-merge`: step 12 in Task 13a, and adoption in Task 14.
- `writeAtomic` (Task 5, `src/run/status.ts`) is used by Tasks 13a and 16.
- Task 5's `readRecords`, `checkedRun`, `ownCommitsByRun` and `batchCheck` are read by Tasks 9, 11, 12, 13a, 13b, 14, 15, 17, 18 and 22.
- Task 10's `workContext`, `approvedPlan` and `checkDrift` are used by Tasks 13a, 17 and 22.
- Task 11's `checkWorkMerges`, `workState`, `taskStates` and `latestRun` are read by Tasks 13a, 13b, 14, 15, 17, 18 and 22. `workState` has one signature, six arguments with no `WorkContext` (R139), at every call.
- Task 12's `readStatus(workspace, slug, code)` and `isStopped(status: string)` are read by Task 16's `blockedByWork`.
- Task 13a's `MergeIo` (`stdout`, `nonce`, `lockWaitMs?`, `faultAt?`), `mergeRun` and `inIntegration` are read by Tasks 13b and 14. `inIntegration` is not Task 16's `pinnedIntegrationGit`, which is the permission rule's text, exported unchanged.
- `MergeIo.nonce` is set only by tests in the process (R113).
- Task 8's async `bringBranchBack` and `RunIo.lockWaitMs` (R140) are what Task 9 extends. Its `BroughtBack` is `{ head } | { stopped: true } | null`, and its `stopped` option a `() => boolean` (R114), in `collect` and `main.ts` alike.
- Task 16's `src/upgrade/product.ts` (`productRepo`, `projectName`, `coordinatorPaths`) is read by migrations 0001 and 0002 only, both in Task 16 (R144).
- Task 1's `sharedFiles` is read by Task 10's `WorkContext`. Task 21's `GraphInput.sharedFiles` takes that value.
- Task 20's `checkDependencies` takes `src/plan/read.ts`'s `Plan`, never `src/run/setup.ts`'s. Its `readTaskLines` is read by Tasks 21, 22 and 23, and Task 21's `graphMilestone` and `formatGraph` by Task 22.

**Dependencies.**
- Every `Depends on` line names earlier tasks only, so plan order (1 to 12, 13a, 13b, 14 to 27) is a valid serial order.
- Every hot-spot file's tasks are ordered by a stated line or a chain of them.
- Within a milestone, the file and interface edges that no line states are each covered by a chain: 2 → 4, 2 → 5, 3 → 5 and 2 → 6 in Milestone 1; 8 → 17, 11 → 13b, 11 → 14, 11 → 18, 12 → 16, 13a → 14, 13a → 16 and 13a → 17 in Milestone 2; 20 → 22 in Milestone 3.
- The Waves table follows from the lines by spec 5.4's rule for barriers. It was worked out by hand: `factory-plan graph` can't read Tasks 13a and 13b (R138), and once Task 20 is in, it refuses this plan.

**Proportion.**
- The largest tasks are 13a and 21.
  - 13a is `factory-merge`'s frame and its nine checks, one test file.
  - 21 is the graph.
  - 13b, the nonce and the checks after the merge, is split from 13a so that each security review reads one control.
- Tasks 6, 7, 19 and 23 are small on purpose: the briefing's task field, two pins (S38 and the resume) and the architect's template, each with a test of its own.
- Docs are folded into their tasks: usage lines go with each tool (R126), the skill's lines with Tasks 24 and 25, and the README's prose and the CHANGELOG wait for Task 26.

**What a test can't pin.**
- Review Focus 1 to 6 name the places where a passing test could still hide a wrong design: the lookup's repo, the stop during the lock wait, `--no-walk`'s order, the clamp, 0002's fail-closed `blockedByWork`, and the nonce's and step 11's controls.
- Each has a test that fails without its control. A reviewer still reads them.

**Placeholders.** None. `<date>`, `<today>`, `<slug>`, `<run-id>` and `<nonce>` are the spec's own forms, filled in at run time.

## Spec coverage map

| Spec item | Task(s) |
|---|---|
| 2, anti-goals (the eight changes for an `off` owner) | #1: 1 (the note), 3 (the hold); #2: 2; #3: 10, 22, 24; #4: 25; #5: 9, 13a, 13b, 14, 16, 24, 25; #6: 4, 5, 24; #7: not planned (R116); #8: 12, 25; each named in the CHANGELOG: 26. `test/claude-path.test.ts` is unchanged |
| 5.1 What a plan declares | 20, 23 |
| 5.2 Reading a task (span rules 1–6) | 20 (spans), 21 (edges from them) |
| 5.3 Edges, manifest groups, barriers | 21 |
| 5.4 Waves, the open milestone, merged and dropped | 21 (waves), 22 (`--work`), 11 (merged, dropped), 18 (`--drop`) |
| 5.5 The other factors | 21 (the `alone` barrier), 24 (each row) |
| 6.1 The keys, the hold and the clamp | 1, 2, 3 |
| 6.2 Validation rows and notes | 1 |
| 6.3 `factory-config show` | 1 |
| 6.4 `--task`, `sibling-base` | 4, 5, 6 |
| 6.4 Own commits, the lock in turns, no head | 8, 9 |
| 6.4 Git in these tools, the shared records | 5, 10, 11 |
| 6.4 What counts as merged, `in-work`, the work branch's merges | 11 |
| 6.4 `factory-merge` steps 1–3 and 5–9, step 10's merge, step 12 | 13a |
| 6.4 Step 10's nonce and retry, step 11, "The nonce" | 13b; `--main`'s trailer: 14; the slug never `software`: 25 |
| 6.4 Step 4 adoption, `--main` | 14 |
| 6.4 `factory-land`'s check | 15 |
| 6.4 The permission rule, migration 0002 | 16 |
| 6.4 `--tasks` | 17 |
| 6.4 `--drop` | 18 |
| 6.4 `factory-branch`'s `slug-used` | 12 |
| 6.4 The role parser | 2 |
| 6.4 `factory-plan check`, `graph`, `graph --work`, `task --work` | 20, 21, 22 (the drift check: 10) |
| 7.1–7.4 Isolation, bases, a wave, integration | 24, 25 (the skill); 5, 13a (the tools' checks) |
| 7.5 Reviews and fix rounds, the reviewer rule | 24, 25 |
| 7.6 Failure handling, held and catch-up tasks | 24; 9 (no head), 18 (dropped) |
| 7.7 The ledger and an exact resume | 17, 19, 24, 25 (ledger.md) |
| 7.8 Reporting | 24 |
| 8.1–8.4 | no code change: 7 (S38), 26 (the README's security section) |
| 8.2 #4 The narrowing | not planned (R116; owner's question 5) |
| 8.5 Resource exhaustion and cost | 8 (the lock's wait), 26 (the README's notes) |
| S30 | 1, 2, 3 |
| S31 | 5, 9, 11, 13a, 13b, 14, 15, 24, 25 |
| S32 | 13a (one scan, of exactly `T..<head>`, inside the tool under the lock, after step 6's check); that no scan's result outlives a move of the work branch: 13a and 13b, prose only (every call scans, and 13b's retry merges onto the `T` it scanned; no test counts scans); `--main` scans nothing (6.4); landing: `factory-land`, unchanged |
| S33 | 24 |
| S34 | 21, 24 |
| S35 | 21, 24 |
| S36 | 24 |
| S37 | 1, 3, 8, 24 |
| S38 | 7 |
| S39 | 10, 13a (step 8), 22, 24, 25 |
| 9 The coordinator's skill | 24, 25 (the raw-merge check: 26) |
| 10.1 #1 Settings | 1 |
| 10.1 #2 The clamp | 1, 3 |
| 10.1 #3 The runner | 2, 3, 4, 5, 6, 8, 9; 13a (the killed run's commits and the twin, at the merge) |
| 10.1 #4 The records' tools and `factory-merge` | 11, 13a, 13b, 14, 15, 17, 18, 22 (`graph --work` agrees) |
| 10.1 #5 The resume | 19 |
| 10.1 #6 The graph | 20, 21 |
| 10.1 #7 The plan source | 10, 17, 22 |
| 10.1 #8 Isolation | 7 (the first half; the second half is the narrowing, R116) |
| 10.1 #9 The skill | 24, 25, 26 (R135; the raw-merge check and its exempt lines, R145) |
| 10.1 #10 The permission rules and migration 0002 | 16 (a 0.1.0 workspace through both migrations, R144; `test/templates.test.ts` unchanged, R118; `factory-config check`'s note not taken, R120) |
| 10.1 #11 `slug-used` | 12 |
| 10.2 The build's milestones | the plan's Milestones 1–5, with Parts 2a and 2b (R131); no test |
| 10.3 #1 `npm test`, typecheck | every task's last Run step |
| 10.3 #2 `off` is 0.3.0's but for the anti-goals | each anti-goal's task above, and the existing suite unchanged but for R134's test; the whole: the trial's `off` control (the owner's, R117) |
| 10.3 #3 The 0.3.0 plan's waves | 21 |
| 10.3 #4 S30–S39 each tested | the S rows above |
| 10.3 #5 Docs and the version fields | 26, 27 |
| 10.3 #6, 10.4 The live trial | the owner's (R117), above |
| 11 Docs and release | 1 (`defaults/factory.md`), 2 (roles.ts), 16 (migration), 23 (architect.md), 25 (task-reviewer.md), 26, 27 |
| 12 Known residuals | 26 (a README line each) |
| call 1 Names | 1, 20, 23 |
| call 2 Approach (B) | the plan's shape, no test of its own; its parts: 13a, 17, 18, 21, 22, 24 |
| call 3 Strict waves | 24 |
| call 4 File-level edges, groups | 21 |
| call 5 A bare name read twice | 20, 21 |
| call 6 Dropped from the records, held with dependents | 11, 18, 22 |
| call 7 A held task keeps its own line | 24 |
| call 8 Merge order, slots for suite runs | 24 |
| call 9 `commits: true` needs `kind: builder` | 2 |
| call 10 The clamp's ceiling | 1, 3 |
| call 11 The brief line, reviewer rule, S39 in both modes | 24, 25 |
| call 12 A suite run after the first merge too | 24 |
| call 13 Milestones, triage fixes, final fix wave serial | 24 |
| call 14 `--task`, `--tasks`, `--drop`; the briefing | 4, 6, 17, 18 |
| call 15 The breaker's thresholds | 24 |
| call 16 Wave numbers in prose; migration 0002 | 24, 16 |
| call 17 The commit set's form | 13a |
| call 18 The work branch's merges, not an audit | 11, 15 |
| call 19 `sibling-base` by resolved sha | 5 |
| call 20 `cat-file --batch-check` | 5, 11 |
| call 21 `factory-merge` | 13a, 13b, 14 |
| call 22 Own commits by where they came from | 8, 9 |
| call 23 The raw merge rule removed | 16 (docs: 24, 25, 26, R145) |
| call 24 0002 waits for no work in flight | 16 (on a 0.1.0 workspace too, R144) |
| call 25 Adoption | 14 |
| call 26 `--tasks` on drift reports, exit 0 | 17 |
| call 27 `slug-used`'s test | 12 |
| call 28 A builder that brings nothing back | 9, 18 (`not-latest`), 24 |
| call 29 Any own commit on the first-parent line | 11, 14 |
| call 30 The nonce's form | 13b |
| call 31 The bring-back's lock in turns | 8 (a second signal after a stop during the worker, R114) |
