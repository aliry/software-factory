# Review fixes and versioning: design

- **Date:** 2026-11-26
- **Status:** approved by the owner: sections 1–12 and 14–16 on 2026-11-27 ("everything look good"), and section 13 the same day ("approved, keep autonomous as default"). Amended during the build: section 18.
- **Builds on:** the approved design, [design.md](design.md), as section 15 amends it; [2026-11-24-onboarding-and-auto-resume.md](2026-11-24-onboarding-and-auto-resume.md); [2026-11-25-trial-fixes.md](2026-11-25-trial-fixes.md); and the plugin at `main` f4ac558 (0.1.0, plus the changelog's Unreleased work).
- **Answers:** the independent architect and manager review of 2026-11-26 (`.superpowers/reviews/2026-11-26-architect-manager-review.md`): findings A1–A5, B1–B12, C1–C5, and its gold-plating section.

How to read this: **Decided** is the owner's decision of 2026-11-26, "fix all the issues", with the review's open questions answered as recommended, plus versioning with upgrades, and their decision of 2026-11-27 on levels of independence (section 13). It binds. **My call** is mine, made while designing; the owner can change it. **Planner** is left to whoever plans this. Each fix names the review's finding id.

## 1. Why

The review found the structure sound, with two risks on the re-trial's own path: a worker that hangs has no way out (A2), and the guard can still stop the work at the scenario check (A1). Past the re-trial it found three kinds of gap:

- **Proportion after the first merge.** There is one lane for all work, so a one-line fix costs about fifteen runs (B3).
- **Friction on existing repos.** The owner's main checkout has to stay frozen while any run is live (B4).
- **What a stranger meets.** Requirements nobody states (models, permission modes, tool versions: B5), usage nobody can see per piece of work (B8), and no steps for changing course (B9).

The owner also asked for real versioning. The version is 0.1.0 in every file, an installed copy updates only when it changes, and nothing records which version made a workspace or a run. Preparing the re-trial found a stale installed copy for exactly that reason (A3).

## 2. Goals, non-goals, anti-goals

**Goals**

1. Every finding fixed, or answered with a reason where the review's direction would cost more than it saves.
2. A release scheme in which a newer version always replaces the installed one, and what an older version left behind is upgraded by a tool, never by hand.
3. Small work after the first merge costs a handful of runs.
4. The owner keeps working in their own checkout while the factory runs.
5. A stranger can install, run and stop a project from the README alone, with or without Fable.
6. A Swift or Xcode project either builds and tests under the factory, or gets a clear report of what has to run outside it.
7. The owner sets how independent the factory is, for the project or for a scope or a time; full autonomy decides major questions by a board, never alone; and every decision is on record for the owner to review.

**Non-goals**

- Downgrade migrations. Going back is a revert of the upgrade commit and the older version reinstalled (3.6).
- Changing the product repo during an upgrade without the owner (3.7).
- Linux, teams of humans, a dashboard: as the base design says.
- Reopening the owner's security decisions. Home reads stay a deny-list, command lines stay visible to workers, the keychain-write risk stays accepted, and workers keep general network access with only pushes cut off.

**Anti-goals**

- A light lane that skips the task review, or the merge's own suite run.
- An upgrade that runs while a run is live, or stops halfway with no record of how far it got.
- New guard patterns. The guard is deep enough, and every new pattern is another false stop for the owner (A4).
- A toolchain promise that `sandbox-exec` can't keep.
- A board that decides the project's direction, or anything else on the floor.

## 3. Versioning and upgrades

### 3.1 The version scheme (my call)

**Semantic versions, `MAJOR.MINOR.PATCH`.** While the plugin is 0.x:

- **A minor release** carries any migration (3.6), or a breaking change: a setting, flag, exit code or refusal code that the coordinator skill or the owner uses is removed or renamed; a workspace file the tools read changes its format; what lands in the product repo changes.
- **A patch release** is a fix with none of those. The owner updates and restarts, and nothing else.

From 1.0 the same changes take a major release. 1.0 is the owner's call, no earlier than going public.

Approaches:

- **(Chosen) SemVer, where a migration means at least a minor release.** The version tells the owner what an update will ask of them.
- **Calendar versions.** They say when, not what: every update looks the same.
- **A plain build number.** The same problem, and the plugin manifest expects a semver string.

**Every install is a release** (my call). An installed copy changes only when the version changes, so any build the owner installs, a trial build included, gets a version of its own. There is no "install `main` as it is". This removes A3's root cause.

### 3.2 The manifests stay in sync

The version lives in five fields: `.claude-plugin/plugin.json`, the plugin entry of `.claude-plugin/marketplace.json`, `package.json`, and `package-lock.json` (its top `version` and its `packages[""].version`). `test/plugin.test.ts` already compares the first two (line 62). It will check that all five agree, that `CHANGELOG.md` has a `## <version>` heading, and that the README's Status line names the same version (B7). The briefing reads the version out of `plugin.json` in bash, and a test checks that it reads the same value.

### 3.3 Releasing, and moving to a new version

**The release steps** replace `CONTRIBUTING.md`'s "Making a release" (lines 26–30):

1. Pick the version by 3.1. If a migration has been added under `src/upgrade/migrations/` since the last tag, it is at least a minor release.
2. Set it in the four files: `npm version <v> --no-git-tag-version` for the two package files, and the two manifests by hand. The test catches a miss.
3. Rename `## Unreleased` to `## <v> (<date>)`. When the release has migrations, its entry starts with an **Upgrade** line: what the upgrade does, and every default that now checks less.
4. Run `npm test` and `npm run typecheck`.
5. Commit `release: <v>`, then run `claude plugin tag .`, which makes the local tag `software-factory--v<v>`.
6. Pushing the commit or the tag, and any publication, is the owner's (the floor).

**Moving to a new version.** This replaces the README's "Updating":

1. Update only when no run is live in any workspace, which the briefing shows. A live runner was started from the old copy, and an update in mid-run can take its files away.
2. Run `claude plugin marketplace update software-factory`, then `claude plugin update software-factory@software-factory`. Check with `claude plugin list --json`, which shows the new `version` and `installPath`.
3. **Restart every coordinator session**: `/exit`, then `claude` in the workspace again. A running session keeps the old copy, its `bin/` and its skill, until it restarts. `/reload-plugins` isn't relied on until a probe shows that it reloads `bin/` and the hook (planner).
4. In the new session, the briefing says whether the workspace needs an upgrade (3.5).

A session the owner forgets to restart goes on running the old code against a workspace the old code understands. If another session has upgraded that workspace in the meantime, the old tools refuse it (3.5), which is the safe outcome.

### 3.4 What a workspace and a run record

- **`<workspace>/factory-version`**, a short file of lines that the tools write and bash can read:

  ```text
  made-by: 0.2.0
  upgraded-by: 0.2.0
  migration: 0001-coordinator-settings
  ```

  `factory-init` writes it for a new workspace and lists every migration the plugin has as applied, since the templates it copies are current. `factory-upgrade` rewrites it. It isn't a control file: no run is live when it changes (3.6).
- **`run.json` gets a `plugin` field** with the version of the runner that wrote it (C5). Older records don't have it, and every tool reads that as "unrecorded". Run records are history, and no migration touches them.
- **The briefing's first line** names the plugin's version, as `Factory workspace: <path> (plugin 0.2.0)`.
- **The ledger** gets an entry at every upgrade (3.6), and the first entry of a new workspace names the version in its result line.

### 3.5 Detecting a mismatch

The plugin's migrations are the files in `src/upgrade/migrations/`, named `<NNNN>-<name>.ts`. A workspace's migrations are the `migration:` lines of its `factory-version`. A workspace with no `factory-version` predates 0.2.0, so it has none applied. The tools compare the two sets of ids, never version numbers:

| Case | The briefing says | `factory-run` and `factory-guard` | The coordinator |
|---|---|---|---|
| **Pending:** the plugin has migrations the workspace lacks | under "Needs attention": `upgrade: <n> migration(s) pending (workspace last upgraded by <v>)` | refuse, `upgrade-pending` (65) | stops, runs `factory-upgrade --dry-run`, shows the owner its plan and notes, and upgrades once they say yes |
| **Newer:** the workspace has migrations the plugin doesn't know | `upgrade: this workspace was upgraded by <v>, newer than this plugin` | refuse, `workspace-newer` (65) | stops, and tells the owner to install that version or a newer one, or to go back (3.6) |
| The same migrations, a different version | the version line only | run as usual | nothing: a patch release, or a minor one with no migration |

The guard refuses as well because it gates every promotion and every merge, so nothing reaches the repo from a workspace in either state. `factory-run --close`, `--stop` and `--leftovers` still work, since a run has to be stoppable before an upgrade, and so do `factory-config`, `factory-metrics`, the briefing and the dry run.

### 3.6 The upgrade

**A tool, `factory-upgrade [--dry-run] [--workspace <dir>]`.**

Approaches:

- **(Chosen) A list of applied migrations.** Each migration runs once, by its id, in order. If the tool stops between two of them, the list shows which ran. Both kinds of mismatch fall out of one comparison of two sets.
- **Comparing the recorded version with the running one.** Every patch release would count as a mismatch, and which steps are missing would have to be worked out from ranges of versions.
- **A format number.** One more number to keep in step with the code, and a newer workspace would still need a rule of its own.

**Each migration** is a module with an `id`, the version it was `introducedIn`, `notes` for the owner (what changes in how the factory behaves), a `check` (is it needed in this workspace?) and an `apply`. Every `apply` is idempotent: it acts on what the files actually hold, never on what a version says, so it is safe on a workspace made by any earlier build, unreleased ones included.

**The tool's steps, in order:**

1. **Refuse while a run is live** (`run-live`), by the liveness rule that `factory-run --close` uses. Hold `runs/.lock` the whole time, so that no run can start meanwhile (`lock-busy`, as today).
2. **The dry run** prints a line per pending migration, `migration <id>: <one line>`; then each path it would change and how (`merge`, `write`, `add-lines`); then its notes and any repo notes (3.7). With nothing pending it prints `nothing to do`. It changes nothing.
3. **Commit first.** If the workspace has changes not yet committed, commit them on their own, as `upgrade: pending work before <from> → <to>`. The coordinator commits after every step, so this is rare, and it keeps the upgrade's own commit to the upgrade alone.
4. **Apply** the pending migrations in id order, and add each id to `factory-version` once it is done.
5. **Ledger and commit.** Append a ledger entry, `## <date> — upgrade: <from> → <to>`, whose result line names the migrations and whose `next:` repeats the ledger's last `next:` line, so the coordinator carries on where it was. Then commit `upgrade: <from> → <to>`.

**Who runs it** (my call): the coordinator, once the owner has said yes to the dry run. Not the session-start hook, which must never fail and never writes. The plugin's allow rules (8.2) cover only `factory-upgrade --dry-run`, so the real run asks for permission as well: the owner's yes, made concrete.

**Going back.** No migration has a reverse. To go back, the owner reverts the upgrade commit in the workspace (`git revert` makes a new commit, so no history is lost) and installs the older version. The README says so.

**Work in flight.** An upgrade may run between runs, in the middle of a piece of work. A migration that can't run then says so, and the tool refuses it (`work-in-flight`) until the ledger shows the work merged or stopped. 0.2.0's migration has no such limit.

**Scope.** A migration acts on one workspace. The owner's profile and the workers' Claude folder are shared by every workspace, and 0.2.0 changes neither. A record of migrations at that level comes with the first migration that needs it, not before.

### 3.7 The product repo

**An upgrade never writes into the product repo on its own** (Decided). A migration may only report a repo note: what it found, and what it would change. A change it proposes is brought to the owner, and landed the way onboarding lands: on a work branch in the integration worktree (`work/upgrade<yyyymmdd>`), through the guard, then the owner's yes to the diff, the main checkout's readiness check and a fast-forward (onboarding.md, "The promotion" and "The landing"). The text is the migration's own, copied byte for byte as a promotion copies. 0.2.0 proposes no change to any repo, so this is a rule for later releases, and costs no code now.

### 3.8 The first migration, `0001-coordinator-settings`

Into 0.2.0. It:

1. **Writes `factory-version`**, with `made-by: unknown`.
2. **Merges the coordinator's allow rules** (8.2) into the workspace's `.claude/settings.json`. Every entry already there stays, the owner's own approvals among them. It sets `permissions.defaultMode` only when that key is absent.
3. **Adds `.cache/` (4.1) and `coordinator.lease` (5.3)** to the workspace's `.gitignore`.
4. **Reads the repo, and reports** a repo note when the repo's `CLAUDE.md` is missing or still setup's placeholder, which the next plan's first task will write (6.3), and when no toolchain probe is on record, which the next intake will run (10).
5. **Brings the template copies up to date** (my call, from the builder check). A workspace holds copies of `templates/workspace/` files, and this change alters some of them: `metrics.md`'s header gains `worker time`, and its rows may be keyed by a piece of work's slug (9.1); the workspace `CLAUDE.md` and `factory.md`'s comments change where the plan touches their templates. A copy still identical to 0.1.0's template is replaced with 0.2.0's. A copy the owner or the coordinator has changed keeps its content: in `metrics.md` only the header line is rewritten, the existing rows are kept, and their new column reads `—`; any other changed copy is left as it is, with a note in the dry run naming the file. **The rule for later releases:** a change to a template whose format a tool or the skill reads ships with a migration step for the workspace copies, and a test compares each template with the last release's to catch a missing one.
6. **Renames the autonomy level** in the project's `factory.md`: `autonomy: guided` becomes `all-decisions`, and `balanced` becomes `major-decisions` (13.1), with a `factory-changes.md` entry. The owner's profile is theirs and isn't edited: when it holds an old name, the dry run says so, and the old name keeps working until 1.0.
7. **Its notes** list what changes in behaviour: owner edits in the main checkout no longer fail a run (7.1); small work after the first merge takes the light lane, and the `maintaining` stage proposes it (6.1); `fix-rounds.cap` at `size: small` falls from 5 to 3, which checks less (6.2); the default models change for every project (18.5): builders on Sonnet, the final reviewer on Opus `xhigh`, the design checker on Fable, the task reviewer at `xhigh`, and the verifier and the scenario writer at `medium`, which checks less; the base words are reported at the start and at each merge only (12.1); at `autonomous`, a major decision, turning down a reviewer's Blocker or Major among them, now goes to a board of three or five seats, three to ten runs, which spends more usage (13.2, 13.4).

Nothing else in a 0.1.0 workspace changes meaning. Apart from the renamed levels, the `factory.md` keys, the ledger, the rulings, the proposals, the reviews and the scenarios stay as they are. Older rulings stay in their old form (13.5).

A test applies the migration twice to a fixture workspace made from 0.1.0's templates, and checks that the second time changes nothing, and that the dry run changes nothing either.

### 3.9 What this change ships as

**0.2.0** (my call): a minor release, since it has a migration. It carries the changelog's Unreleased work (onboarding, auto-resume, sizes) as well as this change. It supersedes the plan's ruling R45, which kept the version at 0.1.0 because a release was the owner's call; the owner has now asked for versioning. It is released by 3.3's steps once its build's final review passes, before the re-trial, which runs on it (11). Fixes that the trials call for ship as 0.2.x, or as 0.3.0 if one needs a migration.

## 4. The guard

### 4.1 A report's quotes of its own base (A1)

**The rule.** A filed report's 10-word runs that the tracked tree at **its own run's base** holds aren't hidden text, just as the runs found in its run's copy of its inputs aren't today (`src/guard/patterns.ts:132-141`). Every `run.json` records `base`, older ones included. A reviewer was given its clone as well as its inputs, and what that clone held was text it was handed. Quotes of hidden inputs, scenarios and earlier reports, are still caught, because no tree of the repo holds them.

This is the review's direction, and it keeps provenance exact. It clears the hit at the scenario check, whose range is `<main-branch>..work/<slug>` (`design-phase.md:177-181`), for a design reviewer that restated the design while running at `--base work/<slug>`. It clears milestone 2's hit, too, for a milestone 1 report that restated milestone 1's code.

**The cost** (planner, within this bound): a base's tree is read at most once per filed report, never once per guard run. Either resolve it lazily, only for a report whose run actually hits, or cache each report's held runs, keyed by the report's digest and its run's base, neither of which ever changes, under `<workspace>/.cache/`, which git ignores. A report filed under a name with no run id keeps today's behaviour.

The tests: the review's reproduction (a report that restates a design sentence, then `factory-guard main..work/x`) comes out clean; the same sentence quoted from a scenario still hits; a report filed by hand hits as before.

### 4.2 Ordinary words (A4)

- **`scenario` and `scenarios` leave `BRIEF_PHRASES`** (`src/guard/text.ts:132-133`) (Decided). The hidden phrases `hidden scenario` and `acceptance scenario` stay.
- **`milestones.md:45` is corrected.** A task reviewer's findings go to the builder as written, except for words the brief check refuses, the hidden checks' plainer names: a security, architecture, final or design review, and the verifier. Those are rephrased.
- **The owner's domain words are checked at the intake** (Decided). A new `factory-guard --words <file>` prints `word <phrase>` for each hidden or brief-only phrase the file holds, as `--base-words` does for a commit. The coordinator runs it on the drafted architect brief, which holds the intake's decisions in the owner's words. At the first intake, each word it finds that belongs to the product is proposed as a `guard.allow` entry, with its ruling, in the factory-design conversation, all of them in one question. At a later intake, the same happens as one question at that intake. Every `guard.allow` entry stays the owner's.

## 5. Runs and hangs

### 5.1 A worker that hangs (A2)

Approaches:

- **(Chosen) A wall-clock cap in the runner.** It turns a hang into an ordinary exit, which the completion notice, the briefing and the check-in already handle.
- **A turn cap passed to `claude`.** A hang is a tool call that never returns, inside a single turn, so a turn cap doesn't end it. No such flag has been verified either.
- **The coordinator watches the clock.** That means polling live runs, which runs.md forbids, and nothing watches while no session is open.

**The cap.** A new setting, `timeout.minutes`, which any layer may set, defaults to 120 (my call: well above the first trial's longest run), and `roles.<role>.timeout-minutes` sets it for one role. The runner starts the timer when the worker starts; today it waits for the worker with no timer at all (`src/run/worker.ts:98-107`). When the timer fires, the runner stops the run the same way as on a signal (`src/run/stop.ts`): SIGTERM to the worker's group, SIGKILL after the grace, then the reap, the outputs and the branch brought back. The record says `stopped`, with reason `timeout`, and the exit is 4. Raising a cap is the owner's decision, as a higher parallel cap is, since it spends their usage.

**After a timeout** (runs.md): read the end of the run's `log.jsonl` for the command it was waiting on. Start the run again once, as a continue run, whose brief adds, in the coordinator's words, what it waited on and that a command that never ends (a watch mode, a server in the foreground) isn't to be run that way. A second timeout of the same task goes to the owner.

**Prevention.**

- `_common.md` gets one more rule: never run a command in the foreground that waits for input or never ends; start a server in the background, with a time limit, and stop it afterwards.
- The worker's environment gets `CI=true` (my call). Most test runners read it and skip watch mode and prompts. A product whose tests behave differently under `CI` shows it at its baseline or its first suite run.

**Seeing it.** The briefing prints each live run's age and cap, as `Still running: r0012 builder (47 of 120 min)`. It already reads `startedAt` (`bin/factory-briefing:411,442`). A run still live more than 15 minutes past its cap means its runner is stuck: the briefing lists it under "Needs attention" as `running past its time limit`, and the coordinator stops it (5.2). The check-in's prompt (`SKILL.md:58`) drops the undefined word "stalled": it handles what the briefing lists under "Needs attention", this case included.

### 5.2 Stopping a live run (A2, B9)

**`factory-run --stop <run-id>`.** It checks that the run's runner is alive and is the run's own, by the rule that the briefing and `--close` use (the pid and its start time), then sends it SIGTERM. The runner ends the run as `stopped` (exit 4) and brings its branch back, as on any signal. The tool prints `run <id>: stop sent` and exits 0, or refuses with `run-not-live` (65) when the run isn't running. A runner that doesn't end within the grace and the reap shows up in the briefing as "process gone", handled as today.

This is the one documented way, for the coordinator, and for an owner who asks; nobody has to hunt for pids. The ledger entry is `<run-id> stopped: <why>`, and the run is then closed as abandoned, or replaced, like any run that didn't end `done`.

### 5.3 Two coordinator sessions (B12)

**A lease** (my call on the mechanism). The session-start hook writes `coordinator.lease` in the workspace. It names the session's id, from the hook's input, and the session's process, by pid and start time. When the briefing, run in another session, finds a lease of another session that is still alive, it prints, before anything else: `Another coordinator session is live here (since <time>): this session is read-only.` The skill then has that session answer questions and read, and start nothing: no run, no ledger entry, no commit, no edit. A session that ends takes its process with it, so the lease goes stale by itself. When the owner says the other session is gone and the lease didn't see it, the new session takes the lease over.

How the hook finds its session's process is a probe (planner): the nearest ancestor of the hook that isn't a shell, if that holds up. If it doesn't, the coordinator's ledger commits keep the lease fresh instead, and a lease more than 30 minutes old is stale.

### 5.4 Fable never implements (B11)

`factory-config check` reports `fable-implements` for `fable` on any role of `kind: builder`, and `factory-run --model fable` on such a role refuses with the same code (65). Today only the model floor is checked (`src/config/resolve.ts:289`).

### 5.5 What a process listing shows (C4)

- **The README's sentence** (`README.md:107`) says what actually holds. Open roles are never told of the hidden checks, but a worker that lists the owner's processes can see role names and the workspace's path in their command lines and environments: the known limit the owner accepted.
- **The sandbox profile is passed by file**, as `sandbox-exec -f <run folder>/profile.sb` (`src/run/worker.ts:76`). That takes the profile's paths off the most visible command line at no cost. The file stays in the run's folder, for a later look.
- **The runner's own arguments stay** (my call). Moving the role and the inputs into a file would change every command line in the skill, and the runner's environment and open files would still show the workspace, so it would buy little.

## 6. The lifecycle and small work

### 6.1 The light lane (B3)

**Decided:** small work after the first merge goes through a light lane. The size is asked at each intake, as a property of the piece of work, and defaults to the project's. The `maintaining` stage defaults to the lane.

**The size of a piece of work.** At each intake the coordinator proposes a size, with one line on why, starting from `factory-config get intake.default-size`. That setting is `project` by default, meaning the project's own `size`, or else a size. The defaults gain the line `stages.maintaining.intake.default-size: small`, so `maintaining` finally changes something (`defaults/factory.md:216`). The owner confirms or corrects the size in their answer. It is recorded in the intake's ledger entry (`size: small`) and as the first line of `proposals/<slug>/STATUS.md`. `factory-config get` and `show` take `--size <size>`, which fills the budgets from that size's row instead of the project's, so a medium change in a small project gets a medium budget.

**The lane** is for a piece of work sized `small`, once the project has had a first piece of work merged. Onboarding's landing doesn't count: it lands two documents, not a design and code. Medium and large work, and every project's first piece of work, take the full lane, with that size's budgets.

1. **A short intake**, in the coordinator's session: what is wanted and why, and what must keep working, one question at a time. No brainstorming ceremony, no approaches, no factory design.
2. **A change note.** An architect run in a new mode, whose brief asks it to "write a change note", at the main branch. It writes `change.md`, of about 60 lines at most: what changes and why, the files, the tests that prove it, what must keep working, the current-system document's sections to update when the repo has one, and any decision it made. If the change turns out not to be small, the note says so, and the coordinator proposes a larger size to the owner. No design checker and no design reviewer. `gates.design` applies to the note: at `owner` the owner reads it, and at `coordinator` the coordinator approves it against the intake, as a ruling.
3. **No promotion.** The note stays in `proposals/<slug>/`, and goes to the builder as the task's text, appended to its brief as a plan's task is today. An open role may be given that one current file.
4. **The task.** `work/<slug>` is made from the main branch in the integration worktree. Then a builder at its head, the task review, fix rounds up to `fix-rounds.cap`, the guard, and the merge into `work/<slug>`.
5. **One suite run.** A builder in the merge check's form, at `work/<slug>`'s head (final-and-merge.md, step 3), which is the merge's evidence.
6. **The merge**, by `gates.merge` and final-and-merge.md's steps, then the end-of-work message.

There are no scenarios, milestone checks, final review or verifier. Every run passes `--work <slug>`, and none passes `--milestone`. A light-lane piece of work gets one metrics row, keyed by its slug (9.1). It costs four runs, plus two for each fix round.

**In a `critical` factory** the lane is the same (my call). At the intake, the coordinator proposes `medium` for a change that touches what the design's security section protects, so that it gets the full lane and its security review. The owner decides.

The lane gets a reference of its own, `references/small-work.md`, and a row in the lifecycle map of `SKILL.md`.

### 6.2 Proportion beyond the plan (C5)

`fix-rounds.cap` joins the sizes table: 3 at `small`, and 5 at `medium` and `large`. Today `defaults/factory.md:152` sets 5 for every project. `sizes.<size>.fix-rounds.cap` becomes a definition the defaults may set, as `sizes.<size>.budget.*` already are.

**With no size** (my call, from the builder check): a workspace has no `size` until the factory's design, and one made by tagged 0.1.0 has none at all. There the cap stays 5, as today. The plain `fix-rounds.cap: 5` line in the defaults becomes the fallback beneath the size's row, not above it: a size fills the key unless a layer above the defaults sets it, and `factory-config show` names where the value came from (`fix-rounds.cap@size:small` or `fix-rounds.cap@defaults`).

### 6.3 A new repo's `CLAUDE.md` (B2)

In `roles/architect.md`'s plan section: when the repo's `CLAUDE.md` is missing, holds only setup's placeholder (`templates/repo/CLAUDE.md:3`), or has no build and test commands, the plan's **first task writes it**. It covers how to build, test and run the product, the layout, the conventions, and the commands that the toolchain probe found to work (10). Later tasks keep it true, as plans already do for the current-system document. The design reviewer's plan checklist gains this check. The setup skill's line at `skills/factory-setup/SKILL.md:191` then says where the coordinator comes back to it: at onboarding, or in the first plan.

### 6.4 Plans and their tasks (A5)

**Decided:** tasks are numbered once across the whole plan, and the design reviewer checks it.

**The factory reads a plan's tasks itself** (my call). Approaches:

- **(Chosen) A small tool of the factory's own, `factory-plan`.** The plan's format is the factory's own (`roles/architect.md:110-114`), so its reader should be the factory's too. superpowers' `task-brief` is an internal script of another plugin, found through `installed_plugins.json`, and its place and behaviour change with that plugin's version, which this plugin's versioning can't pin. Checked on 7.0.2: it doesn't end a task at a `## Milestone` heading, so a milestone's last task carries the next milestone's opening text, and a number used twice returns both tasks run together.
- **Keep `task-brief`, with the numbering rule.** That leaves the dependency, and the defect at milestone boundaries.
- **The coordinator copies each task by hand.** It is error-prone, and it fills the coordinator's context.

`factory-plan check <plan>` prints the plan's outline, each milestone with its tasks. It refuses (65) a plan in which a task number repeats (`task-duplicate`), a task that sits outside any milestone, or a code fence that never closes, reading fences as the guard does (`prosePieces`, `src/guard/patterns.ts:163`). The coordinator runs it on every version of a plan before its review, so the numbering is checked by code as well as by the reviewer. `factory-plan task <plan> <n> --out <file>` writes Task `<n>`'s text, and ends it at the next heading of its own level or higher, a `## Milestone` heading included.

superpowers stays, for the coordinator's own brainstorming at the intake. `briefs.md:61-70` and `milestones.md:30` name `factory-plan` instead, and the trial's check of superpowers' `installPath` goes.

### 6.5 The last round at a `coordinator` gate (C2)

At the last review round, under a `coordinator` gate, an open Blocker goes to the owner, as today. A Major still open is no longer sent to the owner as a matter of course: overriding a reviewer is a major decision (13.2), so it takes a major decision's route at the factory's level. At `autonomous` the board decides it (13.4), never the coordinator alone; at the other levels it goes to the owner. The decision is listed in the next summary. At an `owner` gate, the document goes to the owner with every open finding, as today (`design-phase.md:79-82`). `roles/architect.md:16` says the budget is the most a document should have, "at most", so it reads as a ceiling and not a target.

### 6.6 The scenario writer's base (C3)

The scenario writer runs at the design's promotion commit (the latest one, when the design was amended, 9.2), not at `work/<slug>` (`design-phase.md:161`). That commit holds the design and the current-system document, and nothing that came after them, so the writer's rule against reading the plan and the code becomes structural.

**Amended during the build (section 18):** after a mid-build amendment, the latest design promotion is a commit on the work branch, which then holds the plan and code as well, so for amended work the isolation rests on the scenario writer's own rule again.

### 6.7 Questions to the owner (C5)

`ledger.md` gets a form for them. A question is an entry `<where>: question to the owner`. Its result line holds the question, in one line of the coordinator's words, and its `next:` line starts with `owner:` and says what waits on the answer. The answer is an entry `<where>: the owner answered`, with its ruling or its preference. A compaction or a break then loses nothing.

### 6.8 A test that fails once (C5)

`_common.md`: a worker runs a failing test once more on its own before it reports the failure. A test that passes the second time is reported under a heading of its own, `Flaky`, with both outputs. The coordinator never counts a flaky test as passed silently: at a task, it is a deferred finding; at the merge gate, it is a ruling and a line of the end-of-work message. A test that fails twice is a failure, as today (`final-and-merge.md:54,70`).

## 7. Existing repos

### 7.1 The owner's main checkout (B4)

**Decided:** edits the owner makes in their main checkout no longer fail a run.

- `compare` (`src/run/integrity.ts:283`) no longer reports a changed HEAD, branch or status as `main-checkout-changed`. The runner records it in `run.json` as `mainCheckout: changed`, and exits as it otherwise would.
- **The checks of the checkout's git config and hooks stay** (`main-checkout-changed:<path>`, exit 2). That is where the risk of running code lies. The sandbox already refuses workers any write there (`src/run/profile.ts:259`).
- **Cleanliness is checked where it matters:** at a fast-forward or a landing (final-and-merge.md, step 1; onboarding.md, "The landing"), as today. A merge still runs with no run going, since it changes the checkout.
- Onboarding's readiness check at its start stays: it decides, once, what the survey sees.
- The setup skill's step 7, onboarding.md's start and runs.md's integrity section (lines 243–254) drop "leave this checkout as it is while runs go".

### 7.2 Onboarding in proportion (gold plating)

Onboarding comes before the factory's design, so it has no project size to use. Its size comes from the repo instead, from the tracked files in the scope (or in the whole repo), counted as the scope check counts them already (`onboarding.md:42-47`):

- **small**, under 200 files: the survey and the baseline at once, one revision that folds in the baseline, then the owner. There is no survey review: the owner always approves onboarding and reads both drafts, and the baseline runs the survey's commands for real.
- **medium**, 200 to 1,999 files: as today.
- **large**, 2,000 files or more, or manifests in several folders: the scope question, as today, then medium's flow on the scope.

The coordinator states the size in one line that the owner can correct, next to the scope's note, as "this repo is small: no separate review of the survey; say if you want one". The thresholds are the planner's to tune.

### 7.3 A monorepo's folder (B10)

`factory-init <project> --repo <top> --scope <folder>`. The `repo-not-top` refusal (`src/init/plan.ts:319-321`) says to give the repo's top folder, with the folder the owner named as its scope, and prints that command. With `--scope`, init writes `scope: <folder>` into the new `factory.md`, with a `factory-changes.md` entry, "scope named by the owner at setup". Onboarding then finds the scope already set, and doesn't ask again. The setup skill explains this refusal next to the other three (`skills/factory-setup/SKILL.md:46-52`).

### 7.4 A stale current-system document (C5)

At each intake after an onboarding, the coordinator lists the commits on the main branch since the factory's last landing: `git log --no-merges <last landing>..<main-branch> -- <scope>`. Every one of them is the owner's, made outside the factory. If any touch the scope, the coordinator says how many in one line, and offers a re-survey (onboarding.md, "A re-survey"). The owner decides.

## 8. Setup and prerequisites (B5)

### 8.1 Models

**Decided:** accounts without Fable are supported. One line in the profile, `models.fable: none` (the default is `available`), turns every role whose model would be `fable` into `opus`, at the same effort. `factory-config show` names its layer (`models.fable@profile`). It is the owner's own line, so the rule against downgrades holds: nothing lowers a model on its own. The README's requirements say which roles run on Fable unless that line is set (18.5 changed the defaults). runs.md: a run that fails because its model isn't available goes to the owner, with this line.

### 8.2 Permissions

**Decided:** the plugin ships allow rules for the fixed commands the coordinator runs, and the README names the coordinator's permission mode.

Approaches:

- **(Chosen) `acceptEdits`, plus allow rules for the exact command forms the skill uses.** Edits in the workspace go through, the listed commands go through, and anything else, a push above all, still asks.
- **Auto mode.** Its classifier refused the coordinator's edit of `factory.md` in the first trial (finding F3).
- **Bypass mode.** It removes the prompt that is the last net before a push.

**The rules**, which `factory-init` writes into the workspace's `.claude/settings.json` (today it lists only the five tools, lines 6–13). The paths are absolute, since a rule matches the start of a command:

- every factory tool, but `factory-upgrade` with `--dry-run` only
- git in the workspace: `add`, `commit`, `status`, `log`, `diff`, `show`, `rev-parse`, `grep`
- git with `-C <integration>`: `switch`, `merge`, `add`, `commit`, `rev-parse`, `grep`, `show`, `diff`, `log`, `merge-base`, `branch -d`
- git with `-C <repo>`: `worktree add`, `symbolic-ref`, `status --porcelain`, `merge-base`, `merge --ff-only`, `branch -d`, `branch --list`, `log`, `diff`
- `wc`, `grep`, `tail`, `cat`, `diff`, `ls`, `mkdir -p`, and `cp` from `proposals/` and from `runs/`
- `permissions.defaultMode: acceptEdits`

Not listed, so they still ask: any push, `reset`, `clean`, `stash`, `branch -D`, `rm`, and everything else. A check-in that fires while the owner is away meets no prompt for the commands its steps use. The skill writes paths in commands as the rules do. A test reads every command in the `sh` blocks of the skill and its references, and checks that each matches a rule or is on a short list of the owner's (a push). Whether Claude Code reads `defaultMode` and these prefixes as intended is a probe (planner) and a trial check.

**Amended during the build (section 18):** the list above was narrowed by security rulings S1–S20. git takes options anywhere, abbreviated and negated, so a prefix that names an option narrows nothing: the rules are exact forms, or prefixes whose further arguments can't write outside their repo or run a program; every git rule names its repo by an absolute `-C`, and the workspace's and integration worktree's rules pin their hooks folder, `git log`, `diff`, `show` and branch deletes still ask, deny rules keep the coordinator's edits off `.git`, `.claude` and `runs/`, and the tools that run git act only in a registered workspace and on the repo recorded at setup. Creating a work branch, landing, pushing to a private remote and a local deploy go through four narrow tools instead (Milestone 9).

### 8.3 Versions

- `factory-init` prints a `check` line each for Node (26.3 or newer), git (2.40 or newer), `/usr/bin/sandbox-exec`, and the `claude` version against the verified one. `check claude: 2.1.334 (newer than the verified 2.1.330)` informs; it refuses nothing. Today it checks only superpowers, the login and the code root (`src/init/cli.ts:165-171`).
- The `bin/` shims check that `node` is on the `PATH` and new enough before they run it, and say so in one sentence, with an exit code of their own, instead of a loader error.
- The README's requirements gain the workers' permission mode (`auto`, which the account has to offer), the coordinator's (8.2), and the models (8.1).

## 9. Visibility and changing course

### 9.1 Usage (B8)

- **`factory-run --work <slug>`**, recorded in `run.json` as `work`, goes on every run of a piece of work, onboarding's included; `--milestone` stays as today on a milestone's runs.
- **`factory-metrics --work <slug> | --milestone <m> | --all`.** Today it requires `--milestone` (`src/metrics/cli.ts:37`). `--work` prints the work's runs by role, their duration, their reported cost and its limit stops, then a line per milestone and one for the runs with none (the design, the plan, the final review, the merge check). `--all` prints a line per piece of work. Runs with no `work` are counted as `unrecorded`.
- **Duration joins the metrics row** (`ledger.md:122`) as `worker time`, and the end-of-work message gives the work's total runs and worker time.
- **The factory's design states a rough cost** (learning.md:71-86): the number of runs a first piece of work takes for the proposed shape and size, and the light lane's four for later small work. At `autonomous` it adds the boards: three runs for a board whose first round agrees, six when it doesn't, five or ten at five seats, and one board per review's contested findings (13.4). learning.md gets a small table. The planner fills it from the first trial's records, and the re-trial's metrics correct it.

### 9.2 Changing course (B9)

A new reference, `references/changing-course.md`:

- **A live run** is stopped with `factory-run --stop` (5.2) when its work is no longer wanted, or a change makes it moot.
- **Amending an approved design in mid-build** is the owner's: it is a change of direction. The architect revises the promoted text, with the current version in `proposals/` as its input; the design reviewer re-reviews the changed parts in its scoped mode; and the amendment is promoted as a new commit on the work branch, `docs: <slug> design, amended`, with its own line in `STATUS.md`. The plan is amended the same way for the milestones the change touches, and `factory-plan check` reads it again. From then on, every milestone reviewer's brief says that the design and the plan were amended at that commit, and that the amended text is the source of truth, so an agreed change isn't reported as a departure.
- **Dropping a milestone:** its scenario files move out of `scenarios/` into `scenarios-dropped/`, so the verifier stops running them and the guard stops reading them. Its id is never used again.
- **Stopping a piece of work:** with no run live, its `STATUS.md` lines say `stopped`, the ledger gets an entry, and the owner gets the end-of-work message, with what is on `work/<slug>`. The branch stays: deleting it is the owner's.
- **Pausing:** let the runs end, or stop them, then close the session. At `auto-resume: on`, the check-in goes once no run is live.

### 9.3 The README on stopping and removing (B6)

A new README section, "Stopping, pausing and removing", lists each thing a project leaves behind and the command that removes it: the workspace and its line in `~/.config/software-factory/workspaces`; `~/.factory-worktrees/<project>`, followed by `git -C <repo> worktree prune`; the `work/*`, `factory/*` and `spike/*` branches; the workers' log folders. For the plugin as a whole: the workers' login (`claude auth logout` with their folder), the profile, the plugin and its marketplace, and superpowers. Every removal is the owner's to run.

### 9.4 Leftovers (C5)

`factory-run --leftovers` lists, and removes nothing: the clones kept in `~/.factory-worktrees/<project>/`, each with its run's state, and the `factory/*` and `spike/*` branches, each marked merged or unmerged into the main branch. The end-of-work message uses it for its list of what waits on the owner.

## 10. The toolchain (C1)

**Decided:** a toolchain probe, whose findings go into the repo's `CLAUDE.md` and into `sandbox.writable` for caches; Swift, Xcode builds and simulator tests either work, or fail with a clear report of what to do.

**The probe** is a builder run with a "check the toolchain" brief, and it commits nothing.

- **For a new project:** once the intake has settled the platform and the toolchain, before the first design. In `$TMPDIR`, it makes the smallest project of that toolchain, then builds and tests it. Its report is an input to the architect's design and plan briefs, so the design's way of testing, and the plan's first task (6.3), start from what works.
- **For an existing repo:** the onboarding baseline is the probe. Its brief adds the probe's report items.
- **Again** when the toolchain changes, which is a change of direction anyway.

**Its report**, for each build and test command, says one of four things: it worked; it worked with the given flags or environment; the sandbox refused it (the operation and the path, from the error); or it needs a service outside the sandbox. For each refusal, it tries the documented way to keep the tool's writes in the clone or in `$TMPDIR`, or to turn off the tool's own nested sandbox, and says what it tried.

**Where the findings go:**

1. **Commands that work with flags** go into the repo's `CLAUDE.md`, under building and testing, through the plan's first task or the survey's revision: what reaches workers comes from workers.
2. **A cache that has to persist** between runs, because fetching it again in every run is too slow, becomes a `sandbox.writable` proposal. It is a factory change the owner approves, since it widens the sandbox and is a path that every later run shares. A cache kept per run is preferred. **Amended during the build (section 18):** by ruling S14, `sandbox.writable` counts only from the owner's profile, so the approval is the owner's edit of their profile, which the coordinator can't make without a prompt; in `factory.md` or a stage line it is refused.
3. **What can't run in the sandbox** becomes a **host-only check**: `CLAUDE.md` lists its exact command under a heading of its own. Workers report such a check as `Host-only`, not as a failure. At each milestone summary and before a merge, the coordinator asks the owner to run those checks at the head, in a terminal of their own, and to say how they went. The owner's answer, in the ledger, is that check's evidence at the merge gate. The coordinator still runs no product code.

**Known workarounds**, in `_common.md`, for every worker: build flags that keep caches in the clone or in `$TMPDIR`, or that turn off a tool's own nested sandbox, are allowed, and are reported. The worker's environment (`src/run/profile.ts:121-141`) gains per-run caches for Go (`GOCACHE`, `GOMODCACHE`) and Gradle (`GRADLE_USER_HOME`), as it has for npm, yarn and pip.

**Swift and Xcode.** What the probe tries, in order, and what is known:

- **SwiftPM:** `swift build` and `swift test` with `--disable-sandbox`, which the review verified is needed, since SwiftPM's own sandbox can't start inside another. Its cache, config and security paths go under `$TMPDIR`.
- **Xcode builds:** `xcodebuild … build` with `-derivedDataPath` and `-clonedSourcePackagesDirPath` inside the clone, for `generic/platform=iOS Simulator`, which needs no booted device. Writes that Xcode still makes under `~/Library` show up as refusals, and each becomes a per-run flag or a `sandbox.writable` proposal.
- **Simulator tests:** `xcrun simctl list`, then `xcodebuild test` on a simulator destination. Booting and driving a simulator goes through CoreSimulator's own service, writes under `~/Library/Developer/CoreSimulator`, and may need launchd jobs. None of this is verified: the probe finds out.

**What stays denied** (my call): job creation (`src/run/profile.ts:275`). A launchd job outlives the run's process group and its marker, so allowing it would defeat the runner's proof that a worker is gone. If simulator tests need it, they are host-only checks. Apple events and opening apps stay denied too. A first-launch step that needs sudo (`xcodebuild -runFirstLaunch`) is the owner's, by the floor.

**Scenarios for such a product.** The verifier runs the product. When the product runs only in a simulator the sandbox can't drive, the factory's design, informed by the probe, either points the scenarios at what can run (the app's logic, through a small command-line harness the plan builds), or turns them off with the owner.

So for an iPhone app, expect SwiftPM and Xcode builds and unit tests to run inside the factory, and simulator and UI tests possibly outside it. Each is found by the probe and written down, never discovered by a failing verifier. The README's Configuration documents `sandbox.writable` for this use, and says that every entry is shared by every run.

## 11. The trials (B1, A3)

**Decided:** the re-trial runs the whole lifecycle at `size: small`, to the final merge, with the planted bug and `check-trial`; the onboarding trial runs once before the repo goes public; the README's status line stays honest about what has run.

**The re-trial** (`trial/runbook.md`). Its short "re-trial" section (lines 25–85) goes. Steps 1 to 9 run as written, at `size: small`, on 0.2.0, with these additions:

- **Before you start:** install the release under test, then check it is that release. `claude plugin list --json` shows its version and its `installPath`, and `diff -r` of `installPath` against the checkout at the release's tag, leaving out `.git` and `node_modules`, prints nothing.
- **Every check runs from the installed copy**, through a variable set from `installPath`: the tools from its `bin/`, and `check-trial.ts` from its `test/trial/`. None runs from the checkout (today's lines 45, 51 and 69 do).
- **After the merge,** one small change goes through the light lane ("fix the unit label"), about five more runs.
- **`check-trial`** gains checks that every run's `plugin` is the release's, that the toolchain probe ran, and that the light-lane work merged with no design or plan review and no milestone checks. The planner sets the exact checks.

**The onboarding trial** runs once on 0.2.x before the repo goes public. Its fixture is small, so it walks the small onboarding (7.2); at the size note, the owner asks for the survey review, so that mode runs once too. Step 2 gains one check: during a builder run, the owner edits a scratch file in the checkout. The run doesn't fail, and the landing then waits until the checkout is clean (7.1).

**The README's Status line** names, at each release, which trials have run on which version, and how far each got.

## 12. Docs and gold plating

### 12.1 The base words: once at the start, and at each merge

`factory-guard --base-words` runs at onboarding, or at the first design when there was no onboarding, and the owner sees its ruling then. At each merge into the main branch, the words that are new since the last `[base words]` ruling become one ruling, and one line of the end-of-work message. The runs at every promotion and every milestone summary go (`design-phase.md:125-131`, `milestones.md:178-184`, `onboarding.md:189-192`). A word that a task's merge brings in loosens the brief check for the rest of that piece of work, unrecorded until its merge: accepted, as the review judged.

### 12.2 One reference for guard hits

A new `references/guard-hits.md` holds the handling of each kind of hit, at a promotion, at a scenario check and at a task's merge: one table, and the steps under it. `design-phase.md:118-123,183-200` and `milestones.md:67-86` point to it. The coordinator's manual gets shorter, and the three copies can no longer drift apart.

### 12.3 What stays as it is

The briefing's text cleaner (`bin/factory-briefing:92-168`) and the guard's depth (`src/guard/scan.ts:302-398`) are built and tested, and cost the owner nothing, so they stay. `CONTRIBUTING.md` gains a rule: no new guard pattern or hidden phrase without a trial finding of a leak that it would have caught.

### 12.4 The version and the status text (B7)

Settled by 3.1 to 3.3 and 3.9: 0.2.0 now, and every install a release. The README's Install section drops "the repo stays private until its first full trial passes" when the owner makes the repo public. Its Updating section becomes 3.3's.

## 13. Levels of independence

**Decided** (the owner, 2026-11-27): "we need to make sure the software factory can work in different levels of independence. user can adjust it. for ex user can say I want to be in the loop for all decisions, or I only want to be in the loop for major decisions, or I want you to work fully autonomous for this milestone or for next x hours. in case of full autonomous it means the factory needs to have extra caution on decision making. all important decisions need to have an independent review board of at least 3 reviewers to debate different angles and vote on best option. and all decisions should be recorded for the user to review if needed later." The shape below was put to the owner and accepted, with three binding answers: the project's direction stays theirs at every level (13.6); the board mixes Fable and Opus, or is all Opus at extra-high effort without Fable (13.4); and at `all-decisions`, minor decisions are made and shown at once, while major ones wait (13.1).

Today `autonomy` is a preset of seven gates (`defaults/factory.md:40-71,159-180`; design §8). The gates are the fixed checkpoints of the lifecycle. The new part is everything else the coordinator decides: settling a finding, a breaker ruling at a cap, an answer to a builder's question, a resolution of an ambiguity. Those are rulings today (`SKILL.md:114-126`), made alone at every level.

### 13.1 Three levels, named by decisions

Approaches:

- **(Chosen) Keep the presets' gates, and add how each level routes a decision.** Every gate keeps its values and its per-gate overrides, so existing `factory.md` files keep their meaning.
- **Replace the gates with classes of decision.** The skill's steps hang on the gates, and a gate is a decision whose class is known in advance, so this would rewrite every reference for nothing.
- **A fourth level.** The owner named three.

| Level | Was | Its gates | A minor decision | A major decision | The floor |
|---|---|---|---|---|---|
| `all-decisions` | `guided` | `guided`'s | made, and shown to the owner at once, with what was chosen and over what; they can reverse it | waits for the owner | the owner's |
| `major-decisions` | `balanced` | `balanced`'s | made, recorded, listed in the summaries, as today | waits for the owner | the owner's |
| `autonomous` | `autonomous` | `autonomous`'s | made and recorded | the decision board (13.4) | the owner's; direction pauses (13.6) |

- **The old names stay valid until 1.0,** as aliases: `factory-config show` prints the new name, and `check` notes the rename without refusing. The 0.2.0 migration renames them in the project's `factory.md` (3.8, step 6). Dropping the aliases is a breaking change, for a major release.
- **The default stays `autonomous`** (my call): it was the owner's lean (design §8), and the board is exactly the caution they asked for at that level. It costs more runs than today, and the factory's design says so (13.4). Whether a new project should start at `major-decisions` instead is a question for the owner (section 17).
- **A reversed minor decision** is a new decision of the owner's that replaces it (13.5). When work already builds on it, it is a change of course (9.2).
- At `autonomous`, `gates.intent: decide` means: answer what the design, the intake and `preferences.md` answer; a major question goes to the board; a question about direction waits for the owner.

### 13.2 What makes a decision major

One definition, kept in one place in the skill (a "Decisions" section in place of `SKILL.md`'s "Rulings"), used both by `major-decisions` and by the board's trigger. A decision is **major** when it:

- is hard to undo
- changes the approved design, the scope, an interface or a data format
- trades off security or privacy
- adds a dependency or an outside service
- drops a requirement or a scenario
- overrides a reviewer, a Major left open at the last round included (6.5)

Everything else is **minor**. When unsure, it is major. The coordinator writes the decision's cost if wrong before it classifies it: a cost beyond redoing about one task, or one it can't bound, makes it major. A decision on a floor item is of the class **floor**, and is always the owner's.

**Overriding a reviewer** (my call, from the builder check) is turning down or parking a Blocker or Major finding, or what a role's own scale puts above Minor, from any reviewer role, the task reviewer and the design checker included. Parking one at a cap or at the final review is an override too. Turning down or parking a Minor, and settling a "Declined to Judge" line, are minor, as triage rulings are today.

A gate's approval of a document that passed its own reviews with no open Blocker or Major is minor. So are `gates.scenarios` and `gates.merge` at `autonomous` (my call, from the builder check): the coordinator's alone, as today. A merge reaches main only after a clean final review and a passing suite run, and the owner said of merges "its git and eventually can be reverted" (design §8). An override inside any of these steps, as a scenario file accepted despite an open Blocker or Major, or a merge with a parked Major, is a decision of its own, classified on its own.

### 13.3 A level for a scope or a time

- **The owner opens a window** in their own words: "autonomous for M3", "for this piece of work", "for the next 4 hours", or the other way, "ask me everything for this design". Any level, for one scope or until one time. Opening one toward less involvement is the owner's alone (learning.md:44): the coordinator never opens one. One window at a time: a new one replaces it.
- **The coordinator records it** in `<workspace>/autonomy-window` (my call on the form): its level, its scope (`milestone M3`, `work <slug>`) or its end time, when it started, and the id of the owner's decision that opened it. It isn't a control file: no run reads the level.
- **`factory-config` reads the window** while it is in force: `autonomy`, and the gates its preset fills, show with the layer `window`. A gate line that the project sets itself still wins, as a gate line wins over any preset today. When the owner opens a window, the coordinator names such gates in one line ("`gates.design` stays `owner`, as you set it"), so the owner can say otherwise.
- **The end.** A time window ends at its time. A scope window ends at its scope's last step: the milestone's summary, or the work's end-of-work message, where the coordinator removes the file. There is no new scheduled job. The coordinator reads the level before every decision and every gate, so it sees a time window's end at its next step, and the briefing shows it at a session's start or a check-in. Check-ins stay as bounded as they are.
- **At the end:** a ledger entry, the factory back at its own level, and the digest (13.5).
- **A decision in progress at the end.** A board already started finishes, and its result stands; the digest lists it first, as decided as the window closed. A decision not yet put to the board follows the new level. A question already with the owner stays theirs. Runs aren't decisions, and go on.
- **The briefing** shows a window in force, as `Autonomy: autonomous for M3 (since 14:00), then the factory's own level`, or `until 18:00`. It shows a time window that ended while no session was open as `Autonomy window ended at 18:00: digest due`. It reads the file's lines in bash; the factory's own level comes from `factory-config show`, as each session's first step already runs it.

### 13.4 The decision board

**When.** At `autonomous`, whether it is the factory's level or a window's, for each major decision the coordinator would otherwise make alone. It replaces the coordinator deciding alone, and adds nothing to what the owner approves at the other levels. It never takes a floor item (13.6), a minor decision, or a step that already passed its own review: a design that passed its design review, a plan that passed its plan review, a task that passed its task review.

**The seats** are three plugin roles, each `kind: reviewer`, `clearance: hidden`, `commits: false`, one for each of the owner's angles:

| Role | Its angle | Model and effort (my call) |
|---|---|---|
| `board-product` | what the owner wants for the product: the intake, the design and `preferences.md` | Opus, `xhigh` |
| `board-architecture` | the architecture, and how easy the decision is to undo | Fable, `xhigh` |
| `board-risk` | risk: security, data and cost | Fable, `xhigh` |

Fable is the owner's model for security and for reviewing complex work, which are the risk and architecture seats' jobs. The product seat weighs the owner's own words, and Opus there gives the mix the owner asked for. With `models.fable: none`, all three are Opus at `xhigh` (8.1). These roles judge and never implement, so Fable's rule holds.

**The size.** `board.size` is 3 or 5, default 3 (my call, from the builder check: more would be gold plating); the `critical` shape sets 5 (my call: that shape is for money, health and personal data). The fourth and fifth seats are a second risk seat and a second architecture seat, run on Opus at `xhigh`, so each of those angles hears both models. Taking a seat's model by `--model` here adds a seat; it lowers no one's. A change of `board.size` is the owner's: a smaller board checks less, and a larger one spends more.

**One board per review** (my call, from the builder check). The contested Blocker and Major findings of one review may go to one board as one decision, with one id. The seats vote on each finding, and the tally records each.

**The framing.** The coordinator writes the brief (briefs.md gains it): the decision's id, the question, two to four options with the cost if wrong of each, the major criteria it meets, the context as paths in the repo, and its own leaning with its reason. The inputs are what the decision is about: the one current proposal file concerned, the filed reports concerned, and `preferences.md`. Every seat gets the same brief and inputs, at the work branch's head; its angle comes from its role prompt. A seat may add an option.

**The debate.**

1. **Round 1:** every seat at once, within `parallel.checks`. Each report gives any added option, a position from its angle, a vote for one option, every option ranked by how easy it is to undo, and what would change its mind.
2. **A unanimous first round decides** (my call): there is nothing to debate, so there is no second round.
3. **Round 2,** otherwise: each seat gets every round-1 report as an input, its own included, revises its position, and casts a final vote among all the options, the added ones included.
4. **The tally,** for each finding when the board takes several. The option with a majority of the final votes wins, and the dissent is recorded. With no majority (my call, from the builder check), only the options tied for the most final votes are candidates, and the one the architecture seats rank easiest to undo wins: the lowest sum of their ranks, that being their angle. If they still tie, that decision pauses for the owner, as 13.6 pauses direction.

A seat that fails, or is stopped by a usage limit, is restarted as any run is (runs.md). The board never decides with fewer seats than its size: one that can't finish leaves the decision paused for the owner, as 13.6 pauses direction.

**Isolation.** The seats are hidden roles, so they may be given what the decision needs, hidden reports included. Open roles never learn of the board: its outcome reaches a builder only as a decision in the coordinator's words, like any ruling. Each seat's report is filed as soon as its run ends, as `reviews/decisions/<id>/<run-id>-<role>.md`, so the guard reads its wording as report text and 4.1's rules apply. `decisions` joins `design` and `final` as names the runner refuses as milestone ids (`src/run/args.ts:52-56`). The board's role prompts join the role-text check by themselves. No new hidden phrase is added (12.3).

**The board's files and the guard** (my call, from the builder check). The guard reads every `reviews/**/*.md` as hidden text (`src/guard/patterns.ts:281`), so the chosen option's wording would refuse the next builder brief, as in A1. So:

- **A seat report's 10-word runs that its own run's brief holds are dropped** from its patterns, as its input copy's are (4.1, R47). The runner already keeps every run's brief, as `runs/<id>/brief.md` (`src/run/main.ts:108`). It is safe: anything the brief quoted from a hidden report or a scenario is still caught through that source, which the guard reads on its own.
- **`tally.md` holds no prose:** the options' labels (A, B, C…), each seat's vote in each round, the result, and the dissenting seats' names. The options' text lives in the board's brief, in `briefs/`, and the decision in the coordinator's words in its `rulings.md` line. Neither is under `reviews/`.

**The cost.** Three runs when the first round agrees, six when it doesn't; five and ten at five seats. Every seat's run carries `--work`, and `--milestone` within a milestone, so `factory-metrics` counts it by role (9.1). The digest gives the board's runs and worker time, and the factory's design, when it proposes `autonomous`, adds the boards to its rough cost.

### 13.5 The decision log

**It extends `ledger/rulings.md`** (my call), keeping its path and its one line per decision, so the summaries and the end-of-work message keep listing decisions as they do (final-and-merge.md, "The end-of-work message"). Each new line has an id, a class and who decided:

```text
- <date> [<context>] D<NNNN> <class> <who>: <what> — <why> — <cost if wrong>
```

- **`<class>`** is `minor`, `major` or `floor`, and **`<who>`** is `owner`, `coordinator` or `board`. A board's line ends with its tally and its dissent, as `— votes 2–1, dissent: board-risk`.
- **The owner's decisions are logged too:** their answers to questions (6.7), the windows they open, and their yes on a floor item.
- **The options and reasons:** a minor decision's why names the main option not taken. An owner's decision points to its question's ledger entry, which holds the options. A board's decision has its brief in `briefs/`, which holds the options' text, and its folder, `reviews/decisions/<id>/`: each seat's reports, and `tally.md`, with labels and votes only (13.4).
- **The ledger entry** of the step names its decisions' ids in its result line, which ties the two records together.
- **Older `Ruling:` lines** stay as history, read as unclassified. The `[base words]` rulings take the new form, as minor coordinator decisions.

**The digest.** At a window's end, and in the end-of-work message: each major decision in one line, a board's with its tally and dissent; the count of minor decisions, by who made them; and the board's runs and worker time. It ends with how to see the rest.

**Reopening.** The owner reopens any decision by its id. When nothing builds on it yet, their new decision replaces it, and says `replaces D<NNNN>`. Otherwise it is a change of course (9.2).

**No new command** (my call). The line form is built to be filtered with `grep`, as `grep -E ' D[0-9]{4} ([A-Z]+-[^ ]+ )?major ' ledger/rulings.md` (the optional group is a finding id), and the README gives that line and one for the board's decisions. The coordinator answers "show me M2's decisions" the same way.

### 13.6 Direction, and the rest of the floor

**Decided:** at every level, full autonomy included, a change of the platform, the main technology or the scope, or overriding a design decision the owner made, is the owner's. At `autonomous`, the factory pauses that item: it asks the owner in the form of 6.7, goes on with the work that doesn't depend on the item, and leaves the rest waiting until the owner answers. What depends on it is the coordinator's judgment, recorded as a decision; when unsure, the work waits.

The rest of the floor is unchanged at every level: a push, a publish, a release, sudo, system settings, accounts, credentials, spending money, and deleting data or history. **Amended during the build (section 18):** by the owner's decisions of 2026-11-27, at `autonomous` a push of the main branch to a remote the owner confirmed private, and a local deploy of commands the owner approved, are the coordinator's; a push to a public remote and a production or public deploy stay the floor. So are learning.md's "always the owner" changes to the factory (lines 40–51), every `guard.allow` entry among them. A board never decides any of them.

### 13.7 Where it lands

- **`defaults/factory.md` and `src/config/resolve.ts`:** the renamed presets and their aliases, the window as a layer, `board.size` with `shapes.critical.board.size: 5`, and the three board roles with their models and efforts.
- **`roles/board-product.md`, `roles/board-architecture.md`, `roles/board-risk.md`:** the angle, the report's form (13.4), and one shared instruction on how to rank options by how easy they are to undo.
- **A new `references/decisions.md`:** the levels, the definition of major, windows, the board's steps and the digest. `SKILL.md`'s "Rulings" section becomes "Decisions", and points to it. `ledger.md` gets the line form and `tally.md`. `briefs.md` gets the board's brief. learning.md uses the new level names.
- **`bin/factory-briefing`:** the window's line.
- **`test/trial/check-trial.ts`:** its rulings check (line 406) reads the new line form as well as the old.

## 14. Where this changes the approved designs

- **design.md §6 (the lifecycle):** the light lane for small work after the first merge (6.1); the toolchain probe before the first design (10); the scenario writer's base (6.6).
- **§7.3 (metrics):** durations, and metrics per piece of work (9.1).
- **§8a (stages and sizes):** `maintaining` proposes the light lane, and sizes fill `fix-rounds.cap` (6.1, 6.2). At a `coordinator` gate, a Major left open at the last round takes a major decision's route at the factory's level (6.5).
- **§9 (the plugin):** versions, releases and `factory-upgrade` (3); `factory-plan`, so superpowers is used only for brainstorming (6.4).
- **§10 and §15.4 (the runner and the integrity check):** the time cap and `--stop` (5.1, 5.2); a changed HEAD or status of the main checkout is recorded, not failed (7.1); `plugin` and `work` in the run record; the profile by file (5.5); Fable refused on builder roles (5.4).
- **§11 (continuity):** the lease (5.3); the briefing's version, ages and upgrade lines; the check-in's prompt (5.1).
- **§15.7 (known limits):** the README's wording on what a process listing shows (5.5).
- **The onboarding design:** 4.3's "leave this checkout as it is while runs go" goes (7.1); 4.5's survey review is skipped at a small onboarding (7.2); 4.6's baseline is the toolchain probe too (10); 4.9's step 3 runs only at the start and at merges (12.1).
- **The trial fixes:** §1's rule also drops a report's runs found at its own run's base (4.1); §2's size belongs to each piece of work as well as to the project (6.1); the trial runbook runs the whole lifecycle (11).
- **The plan's ruling R45** (the version stays 0.1.0) is superseded by 3.9.
- **design.md §8 (autonomy):** the levels are named by how they route a decision; `guided` and `balanced` are renamed; a level can be set for a scope or a time; at `autonomous`, a major decision goes to a board, not to the coordinator alone; the floor is unchanged (13.1, 13.3, 13.4, 13.6). **§8's rulings** become a decision log with ids, classes and who decided (13.5).
- **§5.2 (roles):** three hidden board roles (13.4). **§8a's "who approves"** gains windows and `board.size` as the owner's (13.3, 13.4).
- **This design's 6.5:** a Major left open at the last round is decided by the level's route for a major decision.

## 15. Left to the planner

- The final names of new files, settings and codes, where these are placeholders: `factory-version`, `coordinator.lease`, `timeout.minutes`, `intake.default-size`, `models.fable`, `scenarios-dropped/`, `all-decisions`, `major-decisions`, `autonomy-window`, `board.size`, the board's role names, and the `D<NNNN>` ids.
- The levels' and the board's wording in the skill and the role prompts. The board's prompts are hidden, so no open role's prompt may share a 10-word run with them.
- The digest's exact lines, and the line form's exact separators, which a `grep` and `check-trial` must read.
- The probes, in `docs/verified-cli.md`'s manner:
  - that `claude plugin update` replaces the installed copy on a version change, and what happens to the old folder
  - whether `/reload-plugins` reloads `bin/` and the hook
  - that `defaultMode` and the allow-rule prefixes work in the workspace's settings
  - how the session-start hook finds its session's process (5.3)
  - what `claude plugin tag` needs
- The cache or the lazy lookup of 4.1, within its bound.
- The onboarding thresholds (7.2), the timeout's default (5.1), the change note's length and sections (6.1), and the table of run counts (9.1).
- Every new role-prompt passage. The open roles' new passages (the architect's change note, the new rules in `_common.md`) must share no 10-word run with a hidden role's prompt, or the runner refuses them (`prompt-leak`).
- The tests, at least:
  - the five version fields, the changelog heading and the README's Status line agree
  - the first migration, applied twice to a 0.1.0 fixture, changes nothing the second time, and its dry run changes nothing
  - `upgrade-pending` and `workspace-newer` refuse, each way, and `--close` and `--stop` still work
  - a stand-in worker that hangs ends `stopped`, with reason `timeout` and its branch back; `--stop` does the same
  - a changed HEAD or status doesn't fail a run, and a changed hook still does
  - `factory-plan` on a two-milestone plan, on a number used twice, and on a fence that never closes
  - the allow rules cover every command in the skill and its references
  - `fable-implements`, in `check` and for `--model`
  - the old level names resolve as the new ones, and the migration renames them in `factory.md` and leaves the profile alone
  - a window in force shows its level and gates `@window`, a gate line the project set still wins, and a time window past its end is no longer in force
  - `board.size` takes only 3 or 5, and `critical` sets 5; with `models.fable: none`, every seat resolves to Opus at `xhigh`
  - `decisions` is refused as a milestone id
  - a builder brief that states a board's chosen option in that board brief's own words passes the brief check, and a seat report's new prose still refuses it
  - a tie on votes goes to the lowest sum of the architecture seats' ranks, and a tie there too pauses the decision
- The CHANGELOG's 0.2.0 entry, with its Upgrade line.

## 16. My calls the owner should check

1. **The factory reads its own plans** (`factory-plan`), in place of superpowers' `task-brief` (6.4).
2. **Upgrades go by recorded migrations, with no way down** but a revert of the upgrade commit and the older version reinstalled (3.6). This change is 0.2.0, and the plugin stays at 0.x until you say 1.0 (3.1, 3.9).
3. **The coordinator runs in `acceptEdits`**, with allow rules for exact command forms and absolute paths; a push always asks (8.2).
4. **Workers get `CI=true` and a 120-minute cap.** A run that times out is continued once, then comes to you (5.1).
5. **Job creation stays denied, even for Xcode.** Simulator tests that need it run on your side, as host-only checks (10).
6. **A small onboarding has no survey review**, unless you ask for one: you read the drafts and the baseline (7.2).
7. **In a `critical` factory the light lane stays**, and a change near the security section is proposed as `medium` (6.1).
8. **Only the sandbox profile leaves the command line**; the runner's own arguments stay (5.5).
9. **An upgrade refreshes the workspace's template copies,** replacing the ones still as shipped and keeping the ones that were changed (3.8). **A workspace with no size keeps a fix-round cap of 5** (6.2).
10. **The levels keep today's gates.** `guided` and `balanced` are renamed `all-decisions` and `major-decisions`, and the old names keep working until 1.0 (13.1).
11. **The board's seats:** risk and architecture on Fable, the product seat on Opus, all at `xhigh`; five seats in a `critical` factory, the extra two on Opus (13.4).
12. **A unanimous first round decides,** with no second round. With no majority, only the options tied for the most votes are candidates, the lowest sum of the architecture seats' undo ranks wins, and a tie there too comes to you (13.4).
13. **The decision log extends `rulings.md`,** with ids, classes and who decided, and no new command: `grep` filters it (13.5).
14. **A gate line you set yourself still holds inside a window,** and the coordinator says so when the window opens (13.3).
15. **From the builder check:** turning down or parking a reviewer's Blocker or Major is major, a Minor or a "Declined to Judge" line minor, and one board may take a review's contested findings together (13.2, 13.4); `board.size` is 3 or 5 (13.4); `gates.scenarios` and `gates.merge` stay the coordinator's at `autonomous` (13.2); a seat report's runs that its own brief holds don't count for the guard, and `tally.md` holds no prose (13.4).

## 17. Questions for the owner

1. **Which level should a new project start at?** Answered by the owner (2026-11-27): "keep autonomous as default". The default stays `autonomous`, with the board for each major decision (13.1, 13.4).

The calls above are yours to overturn.

## 18. Amended during the build

The build (`2026-11-26-review-fixes-and-versioning-plan.md`) changed this design in the places below, each from a review or a probe found while building, or from the owner. Where these differ from the text above, they replace it.

### 18.1 The coordinator's permissions and the trust anchor (8.2, 10)

A security review of 8.2's allow rules showed that git takes options anywhere, abbreviated and negated (`--no-<option>`), so a prefix rule that names an option narrows nothing, and options such as `--output` or `-O` make a reading command write a file or run a program. These rulings, made during the build, replace 8.2's list:

- **S1.** No prefix rule whose further arguments could write a file outside the workspace or run a program: `git log`, `diff`, `show` and `grep`, branch deletes, and `cp` from `proposals/` and `runs/` lost their rules, so they ask. Copies inside the workspace still pass under `acceptEdits`; S4 covers copies into the integration worktree.
- **S2.** The read-only file commands, `wc`, `grep`, `tail`, `cat`, `diff` and `ls`, keep their rules: reading sends nothing out, Claude Code refuses their redirections outside the workspace (Q21), and every network command and push still asks.
- **S3.** `symbolic-ref` is allowed only as its exact read form, `--short HEAD`, and `worktree add` asks, once, at onboarding.
- **S4.** The integration worktree is an additional folder in the workspace's settings, so the coordinator's copies and edits there go through under `acceptEdits` without an any-destination `cp` rule. Whether a Bash `cp` from the workspace into an additional folder passes is unverified, and a trial check; if it doesn't, promotions ask at `autonomous`.
- **S5.** Deny rules keep the coordinator's edits off the workspace's `.git/` and `.claude/` and the integration worktree's `.git`, so it can't plant a hook or widen its own rules; they stop `cp`, `mv`, `tee` and redirections too (Q22), and case variants of those names (Q23).
- **S6.** The git rules are exact rules, or prefixes only where no argument can do harm. `switch -c`, a `branch --list` prefix, `merge --ff-only` and `mkdir -p` lost their rules; `factory-plan --out` is confined by the tool itself.
- **S7.** The integration worktree's commit and merge run with the product repo's own hooks folder pinned (`-c core.hooksPath=<hooks>`), so a hooks folder tracked in the work tree never runs there while the owner's own hooks still do; `factory-plan --out` writes only a new or plain file in the workspace's `briefs/`, never a `.git` or `.claude` path, a symlink, a pipe or a file with a second link.
- **S8.** The deny rules cover nested `.git` files and folders in the workspace and the integration worktree, and a hooks folder that lies outside the repo's `.git`.
- **S9.** Every workspace git rule names the workspace by `-C`, with its own hooks pinned, so no allowed git command follows the session into another folder.
- **S10.** No git rule depends on the session's folder: each names its repo by an absolute `-C`, and every workspace and integration rule carries its hooks pin. What remains is `add`, `commit`, `status` and `rev-parse` in the workspace; `merge`, `add`, `commit`, `rev-parse`, `merge-base` and an exact `switch --detach` in the integration worktree; and, reading only, `status --porcelain`, `merge-base`, `ls-files` and the exact `symbolic-ref --short HEAD` and `branch --list 'factory/*' 'spike/*'` in the main checkout.
- **S11.** Run records are the runner's: the coordinator's edits are denied `runs/`. `factory-init` records the product repo in the workspace's `.git/config` as `factory.repo`, and every tool that runs git in the repo refuses (`repo-mismatch`) when `factory.md`, which the coordinator edits, names another; 0001 records it for an older workspace. The README warns against a relative `PATH` entry.
- **S12.** That check hands back the recorded repo's real path, and the tools use only that path afterwards, so a symlink swapped after the check can't redirect git.
- **S13.** The tools that run git or signal a process act only in a workspace listed in `~/.config/software-factory/workspaces` (`workspace-unregistered`), so a workspace a worker makes in a folder it can write is never acted on.
- **S14.** `sandbox.writable` counts only from the owner's profile; in a project's `factory.md` or a stage line, `factory-config check` reports it and `factory-run` refuses. Section 10's "`sandbox.writable` proposal" is the owner's edit of their profile, which the coordinator can't make without a prompt. The same rule later covered `push.private-remotes` and `deploy.local.approved` (18.2).
- **S15.** The registration check compares the path the settings loader already resolved, never resolving it again, so a symlink flipped between the two can't pass a fake workspace; `factory-upgrade` and `factory-plan task` check registration too.
- **S16.** 0001 records the repo only after the checks `factory-init` makes: an absolute path, not too wide a folder, outside the workspace and the factory's own folders, and a git work tree.
- **S17.** Once `factory-branch` has checked the integration worktree, every later git call names the checked git folder and work tree itself, never reading the worktree's `.git` file again.
- **S18.** Every integration git rule names the worktree's own git folder and work tree, `--git-dir=<common git folder>/worktrees/integration --work-tree=<integration>`, besides its `-C` and its hooks pin, so git never looks for a repo in the integration folder, which the coordinator can write and which doesn't exist until the first promotion: plain files planted there, a bare repo's layout, or a `.git` removed from it make nothing a repo whose `core.fsmonitor` or `core.editor` would run. `factory-init` and 0001 refuse (`integration-taken`) a repo where another worktree already holds that git folder's name.
- **S19.** The workspace's `factory-version`, the record of the migrations applied, and its `.mcp.json` are denied to the coordinator's edits: a line removed from `factory-version` would make `factory-upgrade` run 0001 again, which writes allow rules, deny rules and an additional folder for whatever `project` the coordinator's `factory.md` then names. `factory-init` and 0001 also record the project's name as `factory.project` in the workspace's `.git/config`, beside `factory.repo`; 0001 refuses `bad-config` a `project` that isn't a project's name, and `project-mismatch` one that isn't the recorded one, and takes the repo only from the record (`repo-mismatch`). `factory.md`'s name is trusted only on a true first run, when neither key is recorded: a recorded repo with no recorded project is `project-unrecorded`, and the owner sets it with `git config factory.project <name>` in the workspace.
- **S20.** A local deploy's approval is keyed on the repo the workspace recorded (`factory.repo`), as `<repo path>:<sha256>`, never on `factory.md`'s `project`, which the coordinator edits: one project's approval can't run in another project's repo by renaming. The old `<project>:<sha256>` form is refused as `bad-config`. The owner is told to run `factory-deploy` in their own terminal before approving, since the profile edit's prompt shows only a hash.

What still asks the owner in an unattended run is `git log`, `diff` and `show`, `git worktree add` and branch deletes: no prefix rule can be made safe for them, and an exact rule can't hold the work's slug. Two of these come up in ordinary work and stop an unattended run at that step until the owner answers: the baseline `git diff` at each merge gate of an onboarded repo, and `git worktree add` at a new project's first promotion. Branch deletes don't stop it: the coordinator leaves them to the owner and lists the branches in its summaries (final review, code I2). `factory-upgrade`'s real run asks as well, as 3.6 intends.

### 18.2 Milestone 9: `autonomous` works on its own (13.2, 13.6)

The owner's decisions of 2026-11-27, after the security rulings made a work branch's creation and every landing ask:

- **"Add to 0.2.0 now":** two narrow tools that build their one git command themselves, so the coordinator runs them without a prompt. **`factory-branch <slug>`** makes `work/<slug>` from the main branch in the integration worktree. **`factory-land <slug>`** fast-forwards the main branch in the owner's checkout to the very commit of `work/<slug>` that the guard scanned, by its sha, once no run is live and the checkout is on the main branch and clean.
- **"in autonomous pushing to main and remote should also happen without me / all of this actions are reverable if needed" (verbatim):** **`factory-push`** pushes the main branch, and nothing else, with no force and no tags, to the remote that `push.remote` names, configured in the recorded repo.
- **"autonomous should be able to fully independently work and build an entire feature or software, test it and even deploy it locally / the only pieces need permission is public deployment to prod or pushing to a public remote repo" (verbatim):** `factory-push` pushes only to a remote whose every push URL is on the profile's `push.private-remotes` and, when `gh` can tell, that GitHub calls `PRIVATE`, checked again before each push; and **`factory-deploy`** runs, on this machine, only the first `sh` block under `## Local deploy` in the repo `CLAUDE.md` on the main branch, and only when `<repo>:<sha256>` of its text is on the profile's `deploy.local.approved`, `<repo>` being the repo the workspace recorded (S20). Both act only while `gates.merge` resolves to `coordinator` (`gate-owner` otherwise). The rest of the floor stays the owner's: a push to a public remote, a production or public deploy, a force-push, another branch, tags and releases, sudo, credentials, spending money, deleting data or history, and a change of direction.
- **The owner's approvals live in the profile.** `push.private-remotes`, `deploy.local.approved` and `sandbox.writable` count only there, and the profile is outside every folder the coordinator edits without a prompt.
- **An intent question at `autonomous`** that the design, the intake and `preferences.md` don't answer goes by its class: a minor one is a decision the coordinator makes and records, a major one goes to the board, and one about direction to the owner. This completes 13.1's last bullet.

Each of the four tools refuses in a workspace that needs an upgrade or was upgraded by a newer plugin, as `factory-run` does, since it changes the repo.

### 18.3 The scenario writer's base after an amendment (6.6)

After a mid-build amendment (9.2), the latest design promotion is a commit on the work branch, which then holds the plan and code as well. For amended work, the scenario writer's isolation from them rests on its own rule, as it did before 6.6, not on its base.

### 18.4 Accepted as known limits

The README lists them. `factory-push` and `factory-deploy` check `gate-owner`, which reads the level from `factory.md` and `autonomy-window`, files the coordinator edits, so a steered coordinator could raise its own level, then land, push and deploy without asking. For a push that is still only to a remote on the owner's list; for a deploy it is worse: the approved block is in the repo's `CLAUDE.md`, which the coordinator can write and land, so once any block is approved for a repo, the editable level is all that stands between a steered coordinator and its own code running on the owner's Mac outside the sandbox (S20 keeps the approval to the recorded repo, so it can't be borrowed from another project; an owner who wants the level to be a boundary for deploys keeps `deploy.local.approved` empty). `factory-land` reads no gate: below `autonomous` the landing waits for the owner only because the coordinator follows the merge gate, and the landing is bounded, fast-forward only, guard-checked and local. `factory-run --brief` and `--input` can hand a worker any file the owner can read. `sandbox.code-root` and `sandbox.deny-read` can be set in `factory.md`. The four narrow tools act in any registered workspace given by `--workspace`, and `main-branch` is a `factory.md` line, so a steered coordinator of one project could land another's unfinished work branch, or land, push or deploy onto the branch the owner's clean checkout sits on, each bounded as the tools are. Whether Claude Code loads anything from the integration worktree's `.claude/`, or prompts for writes into that folder before it exists, is a trial check. An owner's git-lfs `pre-push` hook may send LFS objects to the `lfs.url` of a tracked `.lfsconfig`.

### 18.5 The owner's model rule as the defaults (5.2 of the first design, 8.1)

The owner's rule of 2026-11-27: "Implementers=Sonnet/high / code Rwviewers=Opus Xhigh / design and plan=Opus xhigh / Review of technical design and security review = Fable high / testers = Opus medium" (typos as written). The defaults follow it, and the model floor widens to Sonnet, so the first design's "Opus is the floor" no longer holds.

| Role | Model | Effort |
|---|---|---|
| `builder`, `stand-in-builder` | Sonnet | `high` |
| `architect` | Opus | `xhigh` |
| `task-reviewer`, `final-reviewer` | Opus | `xhigh` |
| `design-checker`, `design-reviewer`, `architecture-reviewer`, `security-reviewer` | Fable | `high` |
| `verifier`, `scenario-writer` | Opus | `medium` |
| the board's seats | unchanged (13.4) | `xhigh` |

- A model is `sonnet`, `opus`, `fable`, or a full `claude-sonnet-*`, `claude-opus-*` or `claude-fable-*` name. Anything else, Haiku included, is `model-below-floor` (exit 65) in `factory-config check` from any layer, and for `--model`.
- Fable still never implements (`fable-implements`), and `models.fable: none` still turns every Fable role into Opus at the same effort, so the design checker and the reviewers of designs, architecture and security run on Opus at `high`.
- Nothing lowers a model on its own: a layer's line or `--model` is the only way, as before. Any layer may move a role's model within the floor.

## Coverage

| Finding | Section |
|---|---|
| A1, a report's quote of its base | 4.1 |
| A2, hangs and stopping a run | 5.1, 5.2 |
| A3, a stale installed copy | 3.1, 3.3, 11 |
| A4, ordinary words | 4.2 |
| A5, task extraction and numbering | 6.4 |
| B1, the unproven lifecycle | 11 |
| B2, a new repo's `CLAUDE.md` | 6.3 |
| B3, a light lane | 6.1 |
| B4, the frozen main checkout | 7.1 |
| B5, requirements: models, permissions, versions | 8.1, 8.2, 8.3 |
| B6, stopping and removing in the README | 9.3 |
| B7, the version and the status text | 3.2, 3.9, 12.4 |
| B8, usage | 9.1 |
| B9, changing course | 9.2, 5.2 |
| B10, a monorepo's folder | 7.3 |
| B11, Fable never implements | 5.4 |
| B12, two coordinator sessions | 5.3 |
| C1, platform toolchains | 10 |
| C2, the last round, and "at most" | 6.5 |
| C3, the scenario writer's base | 6.6 |
| C4, process listings | 5.5 |
| C5, `fix-rounds.cap` by size | 6.2 |
| C5, leftovers | 9.4 |
| C5, a stale current-system document | 7.4 |
| C5, the plugin's version in records | 3.4 |
| C5, questions to the owner | 6.7 |
| C5, flaky tests | 6.8 |
| Gold plating: the briefing's text cleaner, the guard's depth | 12.3 |
| Gold plating: the base-words ceremony | 12.1 |
| Gold plating: guard hits written three times | 12.2 |
| Gold plating: onboarding at one size | 7.2 |
| Gold plating: a full intake for every piece of work | 6.1 |
| Open questions 1–7 (trials, light lane, checkout, permissions, Fable, iPhone app, "scenario") | 11, 6.1, 7.1, 8.2, 8.1, 10, 4.2 |
| Versioning and upgrades (the owner's new requirement) | 3 |
| Levels named by decisions, adjustable by the owner | 13.1 |
| One definition of a major decision | 13.2 |
| A level for a milestone, a piece of work or some hours | 13.3 |
| A board of at least three for major decisions at full autonomy | 13.4 |
| Every decision recorded for the owner to review | 13.5 |
| Direction and the floor stay the owner's at every level | 13.6 |
