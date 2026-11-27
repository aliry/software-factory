# Review Fixes and Versioning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix every finding of the 2026-11-26 architect and manager review, give the plugin real versions with a tool that upgrades a workspace, add levels of independence with a decision board and a decision log, and release it all as 0.2.0.

**Architecture:**
- The settings gain keys and layers: renamed levels with aliases, `models.fable`, time caps, sizes that fill `fix-rounds.cap`, a size per piece of work, `board.size`, and a window layer. The run record gains `plugin`, `work`, `timeoutMinutes` and `mainCheckout`.
- The runner ends a hung worker at its cap, a live run can be stopped by its id, and the briefing shows ages, caps, the version, pending upgrades, a second session's lease and a window.
- Versions are recorded in `factory-version` as applied migration ids, compared with the files of `src/upgrade/migrations/`. `factory-upgrade` applies them, and `0001-coordinator-settings` brings a 0.1.0 workspace to 0.2.0.
- The guard drops a report's quotes of its own run's base, and a seat report's quotes of its own brief. `factory-plan` reads plans, `factory-tally` counts a board's votes, and the skill gains the light lane, changing course, guard hits, decisions and the toolchain probe.

**Tech Stack:**
- Node ≥ 26.3 running TypeScript by type stripping: strict ESM, no build step, no runtime dependencies, `node:test`.
- bash 3.2 for `bin/factory-briefing`, POSIX sh for the other shims; git ≥ 2.40; macOS `sandbox-exec`.
- Claude Code CLI, for Task 1's probes and Task 32's `claude plugin tag` only.

**Spec:** `docs/design/2026-11-26-review-fixes-and-versioning.md`, approved 2026-11-27. "Spec 5.1" below means its section 5.1. It answers `.superpowers/reviews/2026-11-26-architect-manager-review.md`, whose finding ids (A1–C5) the tasks name. Where this plan decides what the spec leaves open, a ruling below says so.

## Global Constraints

**Where to work**
- Work only in the worktree `<repo>/.worktrees/review-fixes`, on branch `review-fixes`.

**Platform and code** (`CONTRIBUTING.md`)
- macOS only. Node ≥ 26.3. Strict ESM, erasable syntax only (no `enum`, `namespace` or parameter properties). Relative imports end in `.ts`; type-only imports are `import type`. No `any`.
- No runtime dependencies, and no new dev dependency. Dependency versions stay pinned exactly. Prefer Node built-ins.
- Each CLI parses its flags with `util.parseArgs` (`strict: true`, `allowPositionals: true`) and exports its parser. A usage error prints the usage and exits 64; a refusal exits 65 with a code; a git failure in the guard exits 70; a held lock or a cap exits 75.
- A task that changes a tool's `USAGE` changes the README's usage block in the same task (`the README gives each tool's usage line as the tool prints it`), and a new tool gets its `bin/` shim, its `PARSERS` entry in `test/skills.test.ts`, and its allow rule (Task 16).
- `bin/` holds POSIX sh shims, except `bin/factory-briefing`, which is bash 3.2 using only builtins and programs named by their paths.

**The owner's rules**
- Logs and records carry ids, codes, counts and durations only, never the content of briefs, reports or scenarios.
- No real personal data in tests or fixtures; fixtures are synthetic.
- Never push, publish or run sudo. The release (Task 32) makes a local commit and a local tag only.
- Tests never run the real `claude`, never install plugins, and never touch the real `~/.claude`, `~/factories`, `~/.factory-worktrees` or `~/.config`: the test helpers give a temp `HOME` and the stand-in `claude`. Task 1's probes are the one exception, and Task 32's `claude plugin tag .` the one other run of the real CLI.
- The models per role: Fable never implements. Implementers of this plan run on Opus; Fable reviews.
- No terms-of-service talk in docs. They/them for people.

**Tests**
- `npm test` and `npm run typecheck` pass at the end of every task.
- A test that makes a factory workspace writes a current `factory-version` (`writeCurrentVersion`, Task 14), so no test workspace is refused as `upgrade-pending` once Task 18 adds a migration.

**Prose tasks** (Tasks 19–22, 24, 28, 29, 31, as the previous plan's)
- Each adds its anchors to `test/skills.test.ts` (or `test/roles.test.ts` for role files) first: required headings and phrases, links that resolve, and command examples that parse. The anchors fail until the prose is written. A content list says what the prose must say, not its wording; anchors are exact.
- Every `factory-*` command in a fenced block of `skills/`, `roles/`, `trial/` or the README parses, with `SAMPLES` standing in for placeholders. Every command in an `sh` block of the coordinator skill is covered by an allow rule or is on `OWNER_ASKS` (Task 16).

**Role prompts**
- `_common.md` and every open role file never match `HIDDEN_WORDS` in `test/roles.test.ts`, and hold no `HIDDEN_PHRASES` or `BRIEF_PHRASES`.
- No hidden prompt names another hidden role. No prompt asks a person.
- **New role prompts and new passages in open roles share no 10-word run with any hidden role's prompt, or the runner refuses them (`prompt-leak`).** That covers the architect's change-note and plan passages, the builder's toolchain check and `_common.md`'s new rules (Task 19) against every hidden role file, the three board roles (Task 26) included. `test/dry-run.test.ts` ("every open role's composed prompt passes the leak scan") and `test/roles.test.ts`'s `no open role file and no hidden role file share a 10-word run of prose` (Task 19) check it.

**Values from the spec**
- Versions: `MAJOR.MINOR.PATCH`; a migration means at least a minor release. Five version fields: `.claude-plugin/plugin.json`, the plugin entry of `.claude-plugin/marketplace.json`, `package.json`, `package-lock.json`'s top `version` and `packages[""].version`.
- `factory-version` lines: `made-by: <v>`, `upgraded-by: <v>`, `migration: <id>`. Migrations are `src/upgrade/migrations/<NNNN>-<name>.ts`; the first is `0001-coordinator-settings`.
- Codes: `upgrade-pending` (65), `workspace-newer` (65), `run-live` (65), `lock-busy` (75), `work-in-flight` (65), `run-not-live` (65), `fable-implements` (65), `task-duplicate` (65).
- Briefing lines:
  - first line `Factory workspace: <path> (plugin <v>)`
  - `upgrade: <n> migration(s) pending (workspace last upgraded by <v>)` and `upgrade: this workspace was upgraded by <v>, newer than this plugin`, under "Needs attention"
  - before anything else: `Another coordinator session is live here (since <time>): this session is read-only.`
  - `Still running: r0012 builder (47 of 120 min)`, and `running past its time limit` under "Needs attention", 15 minutes past the cap
  - `Autonomy: autonomous for M3 (since 14:00), then the factory's own level`, or `until 18:00`; `Autonomy window ended at 18:00: digest due`
- `timeout.minutes` defaults to 120; `roles.<role>.timeout-minutes` sets one role's. A timeout is `stopped`, reason `timeout`, exit 4. Workers get `CI=true`.
- `factory-run --stop <run-id>` prints `run <id>: stop sent`, exit 0.
- `fix-rounds.cap` by size: 3 at `small`, 5 at `medium` and `large`, and 5 with no size.
- Onboarding by tracked files in the scope: small under 200, medium 200 to 1,999, large 2,000 or more or manifests in several folders.
- Toolchain checks: Node 26.3 or newer, git 2.40 or newer, `/usr/bin/sandbox-exec`, and `check claude: <v> (newer than the verified <vv>)`.
- Levels: `all-decisions` (was `guided`), `major-decisions` (was `balanced`), `autonomous`, the default. The old names work until 1.0.
- Board: `board-product` Opus `xhigh`, `board-architecture` Fable `xhigh`, `board-risk` Fable `xhigh`; `board.size` 3 or 5, default 3, `critical` 5; seats 4 and 5 are a second risk seat and a second architecture seat on Opus `xhigh`. Three runs when round 1 agrees, six when not; five and ten at five seats.
- Decision line: `- <date> [<context>] D<NNNN> <class> <who>: <what> — <why> — <cost if wrong>`; `<class>` is `minor`, `major` or `floor`; `<who>` is `owner`, `coordinator` or `board`; a board's line ends `— votes 2–1, dissent: board-risk`.
- Lease fallback (if Q19 fails): a lease more than 30 minutes old is stale.

## Planner's rulings

Rulings continue the previous plan's R32–R53, in its form: `Ruling: <what> — <why> — <cost if wrong>`.

- R54. Ruling: The spec's placeholder names are final: `factory-version`, `coordinator.lease`, `timeout.minutes`, `roles.<role>.timeout-minutes`, `intake.default-size`, `models.fable`, `scenarios-dropped/`, `all-decisions`, `major-decisions`, `autonomy-window`, `board.size`, `board-product`, `board-architecture`, `board-risk`, and `D<NNNN>`, numbered per workspace. — They read plainly, and the approved spec already uses them. — A later rename is a minor release with a migration.
- R55. Ruling: The version has one source, `plugin.json`, read by `pluginVersion(pluginRoot)` and, in bash, by the briefing. `run.json`'s `plugin` is that value. — The release step sets it, and Task 13's test holds the five fields equal. — None beyond a failed test.
- R56. Ruling: A migration's id is its file name without `.ts`. The tools read the ids from the folder, so bash and TypeScript list the same set, and only `factory-upgrade` imports the modules. A migration's `check` returns the changes it would make, and an empty list means it isn't needed. — The refusal check stays synchronous and cheap, and needs no import. — A module whose `id` differs from its file name is caught only at upgrade time (`bad-migration`, 70).
- R57. Ruling: A mismatch refuses `factory-run` runs, dry runs included, and `factory-guard` range scans. Everything else works: `--close`, `--stop`, `--leftovers`, `--base-words`, `--words`, `factory-config`, `factory-metrics`, `factory-plan`, `factory-tally`, the briefing and `factory-upgrade --dry-run`. — Only those two gate what reaches the repo. — A `--base-words` list in a mismatched workspace uses that plugin's phrase lists, which is informational only.
- R58. Ruling: `factory-version` is read line by line. CRLF, blank lines and a repeated `migration:` line are tolerated; any other line refuses `bad-factory-version` (65). No file means made before 0.2.0, with nothing applied, and its version reads `unrecorded`. — An owner's hand edit shouldn't wedge every tool, and a garbled file mustn't pass as current. — One refusal to fix by hand.
- R59. Ruling: `factory-upgrade` refuses `run-live` while any `running` record isn't shown gone, or any process carries a run's marker. That is `--close`'s rule (`checkGone`), extracted as `runMayLive`. The dry run reads only, and works while runs are live. — It is the rule the spec names. — None.
- R60. Ruling: The upgrade's `<from>` is `upgraded-by`, else `made-by`, else `unrecorded`, and `<to>` is `pluginVersion`. Its ledger entry is `## <YYYY-MM-DD HH:MM> — upgrade: <from> → <to>`, with `- run: none`, `- result: migrations <id>[, <id>…]` and `- next:` copied from the ledger's last `next:` line. — That is spec 3.6's form, made exact. — None.
- R61. Ruling: A migration that fails ends the upgrade with exit 1 and `applied: <ids>|none`, and `factory-version` lists the migrations that ran. A rerun's commit-first step commits the partial changes as pending work, then applies the rest. — Each `apply` is idempotent and the list records what ran, so no recovery path is needed. — An interrupted upgrade costs one extra workspace commit.
- R62. Ruling: The coordinator's allow rules are exactly `coordinatorRules`'s list (Task 16). That is spec 8.2's list, plus `git -C <repo> ls-files` (onboarding's scope count), `factory-plan` and `factory-tally`. Each rule is `Bash(<prefix>:*)`. Paths are absolute, and quoted by `shellWord` when they hold a shell character, as the coordinator must then type them. What no rule covers asks: a push, `kill`, and the `/bin/ps` listing of runs.md (`OWNER_ASKS`). — The forms are the skill's own, made exact enough for a test. — If Q18 shows a form that doesn't match, Task 16 drops it, and it asks.
- R63. Ruling: Merging the settings keeps every existing entry and appends the missing rules in list order. It sets `permissions.defaultMode: "acceptEdits"` only when the key is absent. A file that isn't a JSON object, or whose `permissions`, `permissions.allow` or `defaultMode` has the wrong type, refuses `settings-unreadable` (65), and nothing is written. — The owner's approvals and choices are theirs. — The owner fixes a hand-broken file once.
- R64. Ruling: The lease is keyed by a process, not by a session id. `coordinator.lease` holds `session`, `pid`, `start` (epoch seconds) and `since`. The hook takes it when it is absent, unreadable, stale or its own. The plain briefing only reads it, and `factory-briefing --take-lease` takes it over. A failure to write it is silent. The hook's session process is the nearest ancestor that isn't `sh`, `bash`, `zsh` or `dash`, and Q19 checks that it is the same process as a Bash tool command's. With Q19 negative, Task 9 builds spec 5.3's fallback instead. — A `/clear` or a compaction keeps the process, so the session stays its own, and the read-only line needs no session id. The lease is the briefing's one write. — A session whose process can't be found takes no lease, and is never shown read-only.
- R65. Ruling: `timeout.minutes` and `roles.<role>.timeout-minutes` take 1 to 999. The record keeps `timeoutMinutes`, and `RunIo.minuteMs` (default 60,000) is the tests' only lever. A run with no recorded cap shows its age only, and is never flagged past it. — The briefing reads only `run.json`. — None.
- R66. Ruling: `--stop` signals only a runner that `runnerLiveness` shows `alive`. `unverified` and `gone` refuse `run-not-live`, saying which. The record's reason stays the signal's, `SIGTERM`. — A pid that may be another process is never signalled. — The owner stops a rare unverified run by hand.
- R67. Ruling: `--leftovers` prints `clone <run-id> <state>[ <handled>]` for each run folder in `~/.factory-worktrees/<project>/`, or `clone <run-id> no-record`. Then it prints `branch <name> merged|unmerged` for each `factory/*` and `spike/*` branch, against the main branch, or `leftovers: none` when there are neither. It removes nothing. — These are spec 9.4's items, one per line. — None.
- R68. Ruling: Spec 4.1's cost is held by a cache. `<workspace>/.cache/guard/<sha256 of the report>-<base>.json` holds the report's 10-word runs that its run's base holds. Each base is read at most once per tool call, and a cache that can't be written is ignored. A run with no record, no base, or a base git can't read keeps the report's runs. — Both keys never change, so the cache can't go stale, and repeated guard runs read no tree. — A first guard run reads each new report's base once.
- R69. Ruling: A seat report's runs found in its run's `runs/<id>/brief.md` are dropped only for reports under `reviews/decisions/`. — Elsewhere a brief can carry findings (R47's reason). — None.
- R70. Ruling: `factory-guard --words <file>` prints `word <phrase>` for each phrase of `HIDDEN_PHRASES`, `BRIEF_PHRASES` and `guard.extra-phrases` the file holds, less what `guard.allow` already lets through. It prints no id count, and exits 0. — The coordinator proposes only new entries. — An id-shaped word in the owner's text shows up at the brief check instead.
- R71. Ruling: `factory-plan` reads `## Milestone <n>[: <title>]` and `### Task <n>[:.] <title>` outside fences, with CRLF tolerated. `check` prints `M<n> <title>` and `  T<k> <title>` lines, then `plan: <m> milestone(s), <t> task(s)`. Its refusals are `task-duplicate`, `task-outside-milestone`, `fence-unclosed` and `no-tasks`, and `task` adds `task-missing`. — These are the architect's own template headings. — A plan in another heading form is refused, and goes back to the architect.
- R72. Ruling: A piece of work's slug is `/^[a-z0-9]{1,40}$/`, the intake's own rule, for `--work` and `factory-metrics --work`. `SAMPLES.slug` becomes `samplework`. — Slugs name finding ids, which take letters and digits only. — None.
- R73. Ruling: The change note is `.factory-output/change.md`, 60 lines at most, under `# <Topic>: change note`. Its headings are `## What changes and why`, `## Files`, `## Tests that prove it`, `## What must keep working`, `## The current-system document` (when the repo has one) and `## Decisions`. A change that isn't small says `Not small: <why>` as its first line after the title. — These are spec 6.1's items, as headings the coordinator can check. — None.
- R74. Ruling: Onboarding's thresholds are the spec's: small under 200 tracked files, medium 200 to 1,999, large 2,000 or more or manifests in several folders (R40's list). — The spec's numbers fit the first trial's fixture, which is small. — One extra survey review on a mid-sized repo.
- R75. Ruling: learning.md's rough cost table comes from the lifecycle's own run counts, checked against the first trial's nine design and plan runs at `small`. It gives a first piece of work about 15, 25, 30 and 35 runs at `small` for `prototype`, `tool`, `product` and `critical`; about 35, 55, 70 and 80 at `medium`; and about 70, 110, 140 and 160 at `large`. The light lane takes 4 runs plus 2 per fix round, and boards add as the Global Constraints say. — The re-trial's metrics correct it, as spec 9.1 says. — The owner is told a rough number.
- R76. Ruling: A decision's id is `D` and four digits, one more than the highest in `ledger/rulings.md`. The line form is the Global Constraints'. `test/trial/check-trial.ts` reads it with `/^- \d{4}-\d{2}-\d{2} \[[^\]]+\] D\d{4} (minor|major|floor) (owner|coordinator|board): .+ — .+ — .+$/`. The digest's lines are `D<NNNN> major <who>: <what>[ — votes …, dissent: …]`, then `minor: <n> by the coordinator, <m> by the owner`, then `board: <r> runs, <h>h<mm>m worker time`. It ends `The rest: grep -E ' D[0-9]{4} ' ledger/rulings.md`. — It filters with `grep`, as spec 13.5 asks. — None.
- R77. Ruling: `autonomy-window` holds `level: <level>`, then `scope: milestone <m>`, `scope: work <slug>` or `until: <YYYY-MM-DD HH:MM>` (local), then `started: <YYYY-MM-DD HH:MM>` and `decision: D<NNNN>`. A malformed file is ignored by `loadConfig` and reported by `factory-config check` as `bad-window: autonomy-window:<line>`. — No run reads the level, so a bad window must never stop a run. — Until the coordinator fixes it, the factory runs at its own level.
- R78. Ruling: A small tool, `factory-tally <tally-file>`, counts a board's votes and applies the tie-break. The coordinator writes the vote rows, and the tool prints the result. — Rank sums are arithmetic that is easy to get wrong by hand, and spec 15's tie-break test needs code. Spec 13.5's "no new command" is about reading the log. — One more tool of about 100 lines.
- R79. Ruling: `tally.md` is a `# D<NNNN> tally` title, an `options: A, B, …` line, and one table per finding (`## <finding id>`, or none for a single question). The table's header is `| seat | round 1 | round 2 | undo ranks |`. Each row is `| <run-id> <role> | <label> | <label>|— | A1 B2 C3 |`. Labels only, no prose. — That is spec 13.4's content, in a form the tool can read. — None.
- R80. Ruling: `models.fable: available | none` may be set at any layer, and the defaults say `available`. With `none`, every `roles.<role>.model` of Fable's form becomes `opus`, with source `models.fable@<its layer>`, and the effort is unchanged. — It is the owner's own line, as spec 8.1 says, and no shape or stage sets it. — None.
- R81. Ruling: `validate` gains `builders: readonly string[]`: the roles whose resolved file has `kind: builder` (`builderRoles`). A Fable model on one is `fable-implements`. `prepare` also refuses `--model` Fable on such a role. — The kind lives in the role file, which the config can't read alone. — None.
- R82. Ruling: A size-filled key's source is `size:<size>@<layer>`, which is spec 6.2's `fix-rounds.cap@size:small`. `--size <size>` gives `size:<size>@--size`. A size fills `fix-rounds.cap` over the defaults' own lines, stage lines included, and never over a profile, shape or project line. — It is spec 6.2's "fallback beneath the size's row". — None.
- R83. Ruling: An old level name resolves to its new one, and `Effective.renamed` keeps the rename. `factory-config check` then prints `note renamed-level: autonomy = balanced → major-decisions  (<source>)`, and still exits 0 when nothing else is wrong. — Spec 13.1 says check "notes the rename without refusing". — None.
- R84. Ruling: A changed main-checkout HEAD, branch or status is recorded as `mainCheckout: "changed"`, and the field is absent otherwise. `main-checkout-changed:<path>` still exits 2. — It is spec 7.1's field. — None.
- R85. Ruling: The check-in prompt becomes: `Factory check-in for <workspace>: run factory-briefing; handle what it lists under "Needs attention", restarting limit-stopped runs whose reset has passed; continue if nothing waits on the owner. If no run is live or limit-stopped, or this is the third check-in in a row that changed nothing and no run awaits a reset, delete this check-in with CronDelete and say so in one line. Otherwise reply in one line.` The test that held it equal to the onboarding design's 5.3 block goes. — This design amends that prompt (spec 5.1). — None.
- R86. Ruling: The metrics header becomes `| milestone or work | satisfaction | findings by reviewer and severity | fix rounds per task (avg/max) | parked at cap | escaped bugs | runs by role | limit stops | worker time | date |`. 0001 rewrites a 0.1.0 header line and its separator, and puts a `—` cell before each row's last cell. A header that is neither is left alone, with a note. — Light-lane rows use the first column for the slug (spec 9.1). — None.
- R87. Ruling: In 0.2.0, only `metrics.md` (its prose) and `.gitignore` (`.cache/` and `coordinator.lease`) change among the workspace template files. `.claude/settings.json`'s file is unchanged, but its copies gain the rules by merge, which `factory-init` and 0001 make, so 0001 lists it too. The workspace `CLAUDE.md` and `factory.md` templates don't change: `--scope` adds its line in code. The records `ledger/progress.md`, `ledger/rulings.md`, `factory-changes.md` and `preferences.md` are history, and never refreshed. The last release's templates are kept as `test/fixtures/templates-0.1.0/`, copied from commit `f6be2a4`, for the fixture workspace and for the drift test. — There is no 0.1.0 tag to read them from. — None.
- R88. Ruling: `check-trial` gains three checks:
  - `plugin-recorded`: every run's `plugin` equals `pluginVersion` of the copy running the check.
  - `toolchain-probed`: some builder run's `runs/<id>/brief.md` holds `check the toolchain`.
  - `light-lane`: a slug whose runs hold an architect whose brief holds `write a change note`, and no design checker, design reviewer, scenario writer, verifier, architecture reviewer, security reviewer or final reviewer, and whose `work/<slug>` merged into the main branch.

  `rulings` accepts the old and the new line form. — Each is read from records, never from text a worker chose. — None.
- R89. Ruling: The shims source `src/lib/need-node.sh`. With no `node`, or one older than 26.3, it prints `<tool>: needs Node 26.3 or newer on the PATH (found <v>|none)` and exits 69. — One copy of the check, beside the code. — None.
- R90. Ruling: `factory-init`'s new check lines are `check node: <v>` (`, older than 26.3` when it is), `check git: <v>` (`, older than 2.40`, or `missing`), `check sandbox-exec: present|missing`, and `check claude: <v> (the verified version)` or `(newer|older than the verified <vv>)`, or `missing`. `VERIFIED_CLAUDE` is the version Task 1 probes. — The spec's forms, completed. — None.
- R91. Ruling: The probes are verified Q16–Q20 in `docs/verified-cli.md`. Plugin installs run under a temp `CLAUDE_CONFIG_DIR`, and session probes run with `--plugin-dir`. — Nothing is installed into the owner's `~/.claude`. — A probe that can't run that way is recorded as not verified, and its fallback holds.
- R92. Ruling: `scenarios-dropped/` needs no code. The guard reads only `scenarios/*.md` at its top level, and the runner's place check closes every workspace folder but `proposals/` and open runs. — Checked in `loadPatterns` and `placeCheck`. — None.
- R93. Ruling: The toolchain probe is a builder run whose brief says "check the toolchain", at `--base <main-branch>`, with `--work <slug>`. It commits nothing, and reports under `## Toolchain`. — A builder already runs builds and tests, and the mode wording is checked like the others. — None.
- R94. Ruling: A window toward less involvement, a change of `board.size`, and a raise of `timeout.minutes` join "Always the owner" in learning.md. A window toward more involvement follows the level, as a gate moved toward the owner does. — These are spec 13.3, 13.4 and 5.1's rules, placed where the others are. — None.

## File structure

```
src/lib/version.ts (new)       pluginVersion
src/lib/need-node.sh (new)     the shims' Node check
src/lib/shell.ts (new)         shellWord, moved from src/init/checks.ts
src/config/resolve.ts          levels and aliases, models.fable, fable-implements, sizes fill fix-rounds.cap,
                               intake.default-size, timeouts, board.size, the window layer, board roles
src/config/window.ts (new)     readWindow
src/config/cli.ts              --size; check notes and bad-window
src/run/args.ts, main.ts, status.ts, integrity.ts, stop.ts, worker.ts, collect.ts, setup.ts, profile.ts
src/run/control.ts (new)       --stop, --leftovers; runMayLive (from close.ts)
src/guard/patterns.ts          a report's runs held at its base (cached) and a seat report's in its brief; fenceLines
src/guard/text.ts, cli.ts      BRIEF_PHRASES; --words
src/plan/read.ts, cli.ts (new) factory-plan
src/board/tally.ts, cli.ts (new) factory-tally
src/upgrade/state.ts (new)     migration ids, factory-version, upgradeState
src/upgrade/migration.ts, cli.ts (new)  the Migration type; factory-upgrade
src/upgrade/migrations/0001-coordinator-settings.ts (new)
src/init/permissions.ts (new)  coordinatorRules, mergeSettings, ruleCovers
src/init/checks.ts, cli.ts, plan.ts   tool checks, --scope, settings, factory-version
src/metrics/cli.ts             --work, --all
bin/factory-briefing           version, ages and caps, upgrade lines, lease, window
bin/factory-plan, factory-upgrade, factory-tally (new); every shim sources need-node.sh
defaults/factory.md, templates/profile.md, templates/workspace/{.gitignore,metrics.md,.claude/settings.json,ledger/progress.md}
roles/_common.md, architect.md, builder.md, design-reviewer.md; roles/board-{product,architecture,risk}.md (new)
skills/factory-coordinator/SKILL.md; references/{small-work,changing-course,guard-hits,decisions}.md (new)
  and runs.md, briefs.md, design-phase.md, milestones.md, final-and-merge.md, ledger.md, learning.md, onboarding.md
skills/factory-setup/SKILL.md, README.md, CONTRIBUTING.md, CHANGELOG.md, docs/design/design.md, docs/verified-cli.md
trial/runbook.md, trial/small-change.md (new), trial/onboarding/runbook.md, test/trial/check-trial.ts
test/fixtures/templates-0.1.0/ (new); test/upgrade.test.ts, upgrade-0001.test.ts, plan.test.ts, tally.test.ts,
  templates.test.ts (new), and the existing tests named per task
```

## Review Focus

1. **A workspace `.claude/settings.json` the owner broke by hand,** with invalid JSON, or with `permissions.allow` that isn't an array. The merge refuses `settings-unreadable` and writes nothing. 0001's dry run names the problem, and the upgrade refuses, changing nothing. The tests go in Tasks 16 and 18.
2. **A repo or worktree path with a space or a quote,** as `~/My Code/app`. Its allow rules quote the path as the coordinator must type it, and the coverage test matches the quoted form. The test goes in Task 16.
3. **An upgrade that fails partway, then is run again.** `factory-version` names the migrations that ran, the rerun applies only the rest, and the workspace ends current, with exit 0 (R61). The test goes in Task 15.
4. **Run records from before 0.2.0,** with no `plugin`, `work` or `timeoutMinutes`. The briefing shows such a run's age without a cap and never flags it past one. `factory-metrics --all` counts it as `unrecorded`, and `check-trial` names it in `plugin-recorded`'s reason. The tests go in Tasks 8, 23 and 30.
5. **A plan with CRLF line endings, a `### Task` heading inside a backtick or tilde fence, or a fence that holds a shorter fence.** `factory-plan` ignores headings inside fences, reads CRLF as LF, and ends a task's text correctly. The test goes in Task 12.

---

## Milestone 1: Probes and the settings

When this milestone is done, the real CLI's behaviour that later tasks rely on is on record. The settings hold the renamed levels, `models.fable`, the time caps, sizes that fill `fix-rounds.cap`, a size per piece of work and `board.size`. Every run records its plugin version and its piece of work, and the owner's edits in their main checkout no longer fail a run.

### Task 1: Probe plugin updates, reloads, permission rules, the hook's process and `plugin tag` (spec 15)

This task runs the real `claude`. It makes three `-p` probes on `--model opus --effort low`, of about six turns in all, plus local `claude plugin` commands under a temp `CLAUDE_CONFIG_DIR` (R91). It installs nothing into the owner's `~/.claude`, pushes nothing, and writes nothing outside this worktree and temp folders. `$T` below is a fresh temp folder.

**Files:**
- Modify: `docs/verified-cli.md` (Q16–Q20, and "Consequences, by task")

**Interfaces:**
- Produces verified Q16–Q20, cited by Tasks 9 (Q19), 16 (Q18), 17 (the version), 30 and 31 (Q16, Q17) and 32 (Q20).

- [ ] **Step 1: Q16, `claude plugin update` on a version change.** With `export CLAUDE_CONFIG_DIR="$T/cfg"`, copy `test/fixtures/probe-plugin` to `$T/mkt`, add a `.claude-plugin/marketplace.json` naming the marketplace `sf-probe-mkt`, and keep its plugin at `0.0.1`. Then:

  ```sh
  claude plugin marketplace add "$T/mkt" && claude plugin install sf-probe@sf-probe-mkt && claude plugin list --json
  # change a file, same version:
  claude plugin marketplace update sf-probe-mkt && claude plugin update sf-probe@sf-probe-mkt && claude plugin list --json
  # set both manifests to 0.0.2:
  claude plugin marketplace update sf-probe-mkt && claude plugin update sf-probe@sf-probe-mkt && claude plugin list --json
  ```

  Record `version` and `installPath` after each update, whether the same-version change reached the installed copy, and whether the old `installPath` folder still exists.
- [ ] **Step 2: Q17, `/reload-plugins`.** Run `claude -p --plugin-dir <copy> "/reload-plugins"`. Record whether `-p` accepts it, and whether a changed `bin/` file and a changed hook take effect without a restart. If `-p` can't run it, record "not verified": the README keeps the restart.
- [ ] **Step 3: Q18, `defaultMode` and the allow-rule prefixes.** In `$T/ws`, a git repo, write `.claude/settings.json` with `permissions.defaultMode: "acceptEdits"`. Give it rules of each Task 16 form:
  - `Bash(git -C $T/repo log:*)` and `Bash(git -C '$T/My Code/repo' status --porcelain:*)`, the second quoted
  - `Bash(git add:*)`, `Bash(git commit:*)`, `Bash(wc:*)`, `Bash(cp runs/:*)`
  - `Bash(git -C $T/repo branch -d:*)`
  - a stand-in tool `Bash(sf-tool --dry-run:*)`

  Run `claude -p --model opus --effort low --setting-sources project --permission-prompts none --output-format stream-json --verbose` with a prompt that runs, one Bash call each:
  - each allowed form
  - `git add -A && git commit -q -m probe`
  - `wc -l < notes.txt`
  - `sf-tool --dry-run --workspace x`, then `sf-tool` alone
  - `git -C $T/repo branch -D x`
  - one edit of a file in `$T/ws`

  Record `init.permissionMode`, which calls ran, and `result.permission_denials`.
- [ ] **Step 4: Q19, the hook's process.** In a copy of the probe plugin, `hooks/start` also saves its stdin to `$T/hook-stdin.json`. It walks its ancestors from `$PPID`, with `/bin/ps -o pid=,ppid=,comm= -p <pid>` up to pid 1, into `$T/hook-chain.txt`. Run `claude -p --plugin-dir <copy> ...` with a prompt that runs the same walk through the Bash tool into `$T/tool-chain.txt`. Record:
  - whether stdin carried `session_id`
  - each chain's `comm` names, without pids
  - whether the nearest ancestor that isn't `sh`, `bash`, `zsh` or `dash` is the same process in both
- [ ] **Step 5: Q20, `claude plugin tag`.** Run `claude plugin tag --help`. Then, in `git clone -q <this worktree> "$T/tagrepo"`, with its `origin` removed, run `claude plugin tag .` once with uncommitted changes and once clean. Record:
  - what it requires
  - the tag it makes
  - that it pushes nothing: `git -C <this worktree> tag -l` is unchanged
- [ ] **Step 6: Write Q16–Q20** in the file's manner: `claude --version`, each command, what was seen, turns and cost, and a **Consequence** line for each:
  - **Q16:** the README's Updating section and the runbook's install check (Tasks 30, 31).
  - **Q17:** whether the README may name `/reload-plugins` (Task 31).
  - **Q18:** the rule forms that work. Task 16 drops any that don't, and they ask (R62). If `defaultMode` isn't read, the README tells the owner to start the coordinator with `claude --permission-mode acceptEdits`.
  - **Q19:** the lease by process (R64), or spec 5.3's fallback (Task 9).
  - **Q20:** Task 32's tag step. If the subcommand is missing, Task 32 runs `git tag software-factory--v0.2.0`.

  Add the version probed to the file's header, for Task 17's `VERIFIED_CLAUDE`.
- [ ] **Step 7: Run** `npm test`. Expected: PASS. **Commit:** `docs: what plugin updates, reloads, permission rules, the hook's process and plugin tag do, verified (Q16–Q20)`.

### Task 2: The renamed levels, `models.fable`, `fable-implements` and `board.size` (spec 13.1, 8.1, 5.4, 13.4)

**Files:**
- Modify: `src/config/resolve.ts`, `src/config/cli.ts`, `src/run/roles.ts`, `src/run/setup.ts` (`prepare`), `src/init/plan.ts` (its `validate` call), `defaults/factory.md`, `templates/profile.md`
- Test: `test/config.test.ts`, `test/run.test.ts`

**Interfaces:**
- Produces `PRESETS = ["all-decisions", "major-decisions", "autonomous"]` and `LEVEL_ALIASES: ReadonlyMap<string, string>` (`guided` → `all-decisions`, `balanced` → `major-decisions`). Task 18 and Task 25 use the map.
- `Effective` gains `renamed: { key: string; from: string; to: string; source: string }[]` (R83).
- Produces `builderRoles(workspace: string, pluginRoot: string): string[]`, in `roles.ts` (R81).
- `validate(c: Effective, knownRoles: string[], builders: readonly string[] = []): string[]`. Every caller passes `builderRoles`.
- `PLAIN` gains `models.fable` (`available | none`) and `board.size` (`3 | 5`).
- The defaults' block:
  - the `presets.all-decisions.*` and `presets.major-decisions.*` lines, with the old presets' values
  - `models.fable: available`
  - `board.size: 3`
  - `shapes.critical.board.size: 5`

- [ ] **Step 1: Write the failing tests** in `test/config.test.ts`:
  - `the old level names resolve as the new ones, and check notes the rename`:
    - a project line `autonomy: balanced` gives `autonomy` = `major-decisions` from `project`, and every gate from `autonomy:major-decisions@project`, with `balanced`'s old values
    - `guided` gives `all-decisions` the same way
    - `factory-config check` exits 0 and prints `note renamed-level: autonomy = balanced → major-decisions  (project)`
    - `autonomy: careful` is `bad-value`
  - `models.fable: none turns every Fable role to Opus at the same effort`:
    - a profile line gives `roles.design-reviewer.model` `opus` from `models.fable@profile`, with its effort still `high`
    - a project line `roles.final-reviewer.model: claude-fable-5` becomes `opus` too
    - `models.fable: maybe` is `bad-value`
  - `fable-implements, in check`: `roles.builder.model: fable` prints `fable-implements: roles.builder.model = fable  (project)`. So does a workspace role `roles/porter.md` of `kind: builder` with `roles.porter.model: fable`. `roles.task-reviewer.model: fable` passes.
  - `board.size takes only 3 or 5, and critical sets 5`: it is `3` from `defaults`, `5` from `shape:critical` at `shape: critical`, and `board.size: 4` is `bad-value`.

  And in `test/run.test.ts`, `fable-implements for --model`: `builder --model fable --dry-run` exits 65 with `fable-implements`, and `task-reviewer --model fable --dry-run` exits 0.
- [ ] **Step 2: Run** `node --test test/config.test.ts test/run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Map an old name after the layers, before `fillGates`. Apply `models.fable` after the fills.
  - **`defaults/factory.md`:** the gates table's header becomes `| Gate key | \`all-decisions\` | \`major-decisions\` | \`autonomous\` |`, and the prose says the old names work until 1.0. The keys list gains `models.fable` (spec 8.1's meaning) and `board.size` (spec 13.4).
  - **`templates/profile.md`:** the prose names the new levels.

  Update tests that expect the old names in `show` output.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: levels named by decisions, with the old names as aliases; models.fable; Fable refused on builder roles; board.size`.

### Task 3: Sizes fill `fix-rounds.cap`, the size of a piece of work, and the time caps (spec 6.1, 6.2, 5.1)

**Files:**
- Modify: `src/config/resolve.ts`, `src/config/cli.ts`, `defaults/factory.md`, `README.md` (usage)
- Test: `test/config.test.ts`

**Interfaces:**
- `fillBudgets` becomes `fillSizes(values: Values, sizes: Table, size?: { value: string; source: string }): void` (R82).
- A `sizes.<size>.<key>` line's key starts `budget.` or is `fix-rounds.cap`. Anything else is `unknown-key`.
- `loadConfig(workspace: string, l: Layout, o: { size?: string; now?: Date } = {}): Effective`. Task 25 uses `now`.
- `ConfigArgs` gains `size?: string`. `USAGE = "usage: factory-config show|get <key>|check [--size <size>] [--workspace <dir>]"`.
- `PLAIN` gains:
  - `intake.default-size`: `project`, `small`, `medium` or `large`
  - `timeout.minutes`: `/^[1-9]\d{0,2}$/`
- `ROLE_ATTRS` gains `timeout-minutes`, with the same check.
- Produces `roleTimeout(c: Effective, role: string): number`: the role's own line, else `timeout.minutes`, else 120.
- The defaults' block:
  - `timeout.minutes: 120`
  - `intake.default-size: project`
  - `stages.maintaining.intake.default-size: small`
  - `sizes.small.fix-rounds.cap: 3`, `sizes.medium.fix-rounds.cap: 5`, `sizes.large.fix-rounds.cap: 5`

- [ ] **Step 1: Write the failing tests:**
  - `size fills fix-rounds.cap beneath the size, and the defaults' line is the fallback`:
    - `size: small` gives `3` from `size:small@project`; `medium` and `large` give `5`
    - no size gives `5` from `defaults`
    - with `size: small`, a profile line `fix-rounds.cap: 4` gives `4` from `profile`
  - `--size fills the budgets and the cap from that size's row`:
    - with `size: small`, `get budget.design-lines --size medium` prints `800`
    - `show --size large` holds `budget.plan-lines = 2500  (size:large@--size)`
    - `--size tiny` exits 64
  - `intake.default-size is project, and small at maintaining`. `intake.default-size: tiny` is `bad-value`.
  - `the time caps`:
    - `roleTimeout` is 120 for any role by default
    - `roles.builder.timeout-minutes: 30` gives 30 for the builder and 120 for the task reviewer
    - `timeout.minutes: 0`, `1000` and `roles.builder.timeout-minutes: x` are each `bad-value`
  - `sizes.small.parallel.checks: 2` in the defaults is `unknown-key`
- [ ] **Step 2: Run** `node --test test/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `defaults/factory.md`:
  - the sizes table gains a `fix-rounds.cap` row (3, 5, 5), and the prose says a size fills it beneath any line above the defaults
  - the keys list gains `intake.default-size`, `timeout.minutes` and `roles.<role>.timeout-minutes`, each with its spec meaning
  - `maintaining`'s line says it proposes small work's lane
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: sizes fill fix-rounds.cap, a size per piece of work with --size, and time caps per run and per role`.

### Task 4: The run record: `plugin`, `work`, a reserved `decisions`, and the main checkout's own edits (spec 3.4, 9.1, 13.4, 7.1)

**Files:**
- Create: `src/lib/version.ts`
- Modify: `src/run/args.ts`, `src/run/main.ts`, `src/run/status.ts`, `src/run/integrity.ts`, `skills/factory-coordinator/references/runs.md` ("Integrity: exit 2"), `README.md` (usage)
- Test: `test/run.test.ts`, `test/run-lifecycle.test.ts`, `test/runner-parts.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Produces `pluginVersion(pluginRoot: string): string` (R55). An unreadable or versionless manifest throws `bad-plugin-manifest` (65).
- `RunRecord` gains `plugin?: string`, `work?: string` and `mainCheckout?: "changed"` (R84). `firstRecord` sets `plugin` and, with `--work`, `work`.
- Produces `WORK_SLUG = /^[a-z0-9]{1,40}$/` (R72), in `args.ts`. `RunArgs` gains `work?: string`, and the usage's second line gains `[--work <slug>]` after `[--milestone <id>]`.
- `MILESTONE_ID` refuses `decisions` as it refuses `design` and `final`.
- `compare(a, b)` no longer returns `main-checkout-changed`. Produces `mainCheckoutChanged(a: Snapshot, b: Snapshot): boolean`.

- [ ] **Step 1: Write the failing tests:**
  - `test/run.test.ts`, `a run records the plugin's version and its piece of work`:
    - `--work samplework` gives `rec.plugin === pluginVersion(root)` and `rec.work === "samplework"`
    - without it, the record has no `work`
    - `--work Sample-1` exits 64
  - `test/run.test.ts`, `decisions is refused as a milestone id, in any case`: `--milestone decisions` and `--milestone Decisions` exit 64.
  - `test/run-lifecycle.test.ts`, `a changed HEAD or status doesn't fail a run, and a changed hook still does`:
    - The fake waits for a path (`waitFor`). Meanwhile the test commits a file on the main checkout's branch and leaves an untracked file, then makes the path.
    - Exit 0, `state` `done`, `mainCheckout` `"changed"` and `integrity` `[]`.
    - Writing `.git/hooks/pre-commit` instead gives exit 2 and `integrity` `["main-checkout-changed:.git/hooks/pre-commit"]`.
  - `test/runner-parts.test.ts`: `compare` of snapshots that differ in `head` and `status` only is `[]`, and `mainCheckoutChanged` is true.
  - `test/skills.test.ts`: runs.md holds `` `mainCheckout: changed` `` and no longer the bullet starting `` - `main-checkout-changed` (or ``.
- [ ] **Step 2: Run** `node --test test/run.test.ts test/run-lifecycle.test.ts test/runner-parts.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** runs.md's integrity section says what spec 7.1 says:
  - a changed HEAD, branch or status of the main checkout is the owner's, recorded as `mainCheckout: changed`, and fails nothing
  - its git config and hooks still exit 2
  - cleanliness is checked at a fast-forward or a landing
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: run.json records the plugin's version and the piece of work; the owner's edits in their checkout no longer fail a run`.

---

## Milestone 2: Runs and hangs

When this milestone is done, a worker that hangs ends at its cap, a live run is stopped by its id, leftovers are listed, workers get `CI=true` and their caches, and the briefing shows the version, each live run's age and cap, and a second session's lease.

### Task 5: The worker's environment, and the sandbox profile by file (spec 5.1, 10, 5.5)

**Files:**
- Modify: `src/run/profile.ts` (`workerEnv`), `src/run/worker.ts`, `src/run/collect.ts`, `src/run/setup.ts` (`printPlan`, `sandboxFor`), `src/run/main.ts`
- Test: `test/profile.test.ts`, `test/run.test.ts`

**Interfaces:**
- `workerEnv` adds `CI: "true"`, `GOCACHE: <runTmp>/go-cache`, `GOMODCACHE: <runTmp>/go-mod` and `GRADLE_USER_HOME: <runTmp>/gradle`.
- Produces `PROFILE_FILE = "profile.sb"` and `STEPS_PROFILE_FILE = "steps.sb"`. The runner writes each to the run folder before its process starts, and runs `sandbox-exec -f <file>`.
- `runWorker`'s option `profile: string` becomes `profileFile: string`.
- The dry run's argv line is `[SANDBOX_EXEC, "-f", "<runDir>/profile.sb", "claude", …]`, and it still prints the profile's text.

- [ ] **Step 1: Write the failing tests:**
  - `test/profile.test.ts`: `workerEnv sets CI and the Go and Gradle caches in the run's temp folder`.
  - `test/run.test.ts`, `the worker's sandbox takes its profile by file, kept in the run folder`:
    - after a builder run, `runs/r0001/profile.sb` equals the dry run's profile text for that run
    - the fake's recorded env has `CI=true`
    - the dry run's `argv:` line holds `"-f"`, and never `"-p"` before `"claude"`
- [ ] **Step 2: Run** `node --test test/profile.test.ts test/run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: workers get CI=true and per-run Go and Gradle caches; the sandbox profile is passed by file`.

### Task 6: A time cap on every run (spec 5.1)

**Files:**
- Modify: `src/run/stop.ts`, `src/run/setup.ts` (`Plan`), `src/run/main.ts`, `src/run/status.ts`, `test/helpers/factory.ts` (`runIn` takes `io` overrides)
- Test: `test/run-lifecycle.test.ts`

**Interfaces:**
- Consumes `roleTimeout` (Task 3).
- `Plan` gains `timeoutMinutes: number`, and `RunRecord` gains `timeoutMinutes?: number`, set at the first record.
- `RunIo` gains `minuteMs?: number`, 60,000 by default and set only by tests (R65).
- `Stop`'s `stopped` reason is `NodeJS.Signals | "timeout"`. Produces `Stopper.capAfter(ms: number): void`: the timer starts at `started` and is cleared at `exited`. At the cap it requests `{ state: "stopped", reason: "timeout" }`, and the group gets SIGTERM, then SIGKILL after the grace, as for a signal. A timeout doesn't count as a first signal.
- `factoryRun` calls `stopper.capAfter(plan.timeoutMinutes * (io.minuteMs ?? 60_000))` after `prepare`.

- [ ] **Step 1: Write the failing tests:**
  - `a worker that hangs ends stopped, with reason timeout, exit 4, and its branch back`:
    - The fake commits a file, then waits for a path that never appears. The settings say `roles.builder.timeout-minutes: 1`, and `runIn` runs with `minuteMs: 300`.
    - It exits 4. The record says `stopped`, reason `timeout`, `timeoutMinutes` 1.
    - `factory/r0001` holds the commit, and the worker's pid is gone.
  - `a run that ends before its cap is untouched`: the default fake with `timeout.minutes: 1` and the default `minuteMs` ends `done`.
  - `the cap sends SIGTERM to the group, then SIGKILL once the grace has passed`: a `Stopper({ graceMs: 300 })` with `capAfter(50)` on the stubborn group of the existing Stopper tests. `stop` is `{ state: "stopped", reason: "timeout" }`.
- [ ] **Step 2: Run** `node --test test/run-lifecycle.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: a run is stopped at its time cap, as on a signal, with reason timeout`.

### Task 7: `factory-run --stop` and `--leftovers` (spec 5.2, 9.4)

**Files:**
- Create: `src/run/control.ts`
- Modify: `src/run/args.ts`, `src/run/main.ts`, `src/run/close.ts` (`runMayLive` moves to `control.ts`), `README.md` (usage)
- Test: `test/run-lifecycle.test.ts`, `test/close.test.ts`

**Interfaces:**
- `USAGE` gains `usage: factory-run --stop <run-id> [--workspace <dir>]` and `usage: factory-run --leftovers [--workspace <dir>]`.
- Produces `StopArgs { stop: string; workspace: string }` and `LeftoversArgs { leftovers: true; workspace: string }`. `parseFactoryRunArgs` returns `RunArgs | CloseArgs | StopArgs | LeftoversArgs`. `--stop` and `--leftovers` each stand alone, with only `--workspace`.
- Produces `runMayLive(r: RunRecord, project: string): boolean` (R59), used by `closeRun` and by Task 15.
- Produces `stopRun(args: StopArgs, io: RunIo): number` (R66):
  - `unknown-run` (65) for no such folder
  - `run-not-live` (65) when the run isn't `running`, or its runner isn't shown `alive`
  - otherwise SIGTERM to the runner's pid, `run <id>: stop sent`, and 0
- Produces `leftovers(args: LeftoversArgs, io: RunIo): number`, printing R67's lines, and 0.

- [ ] **Step 1: Write the failing tests** in `test/run-lifecycle.test.ts`, with `startBin`:
  - `--stop ends a live run as stopped, with its branch back`:
    - the fake commits and waits; `factoryRun(["--stop", "r0001"], io)` returns 0 and prints `run r0001: stop sent`
    - the runner exits 4, the record says `stopped` with reason `SIGTERM`, and `factory/r0001` holds the commit
  - `--stop refuses a run that isn't running`: a `done` run gives 65 `run-not-live`, `r0099` gives 65 `unknown-run`, and `--stop r0001 --abandoned` gives 64.
  - `--leftovers lists kept clones and the factory and spike branches, and removes nothing`:
    - after a `--keep` builder run and a `--keep --spike` run, whose fakes each commit, stdout is exactly `clone r0001 done\nclone r0002 done\nbranch factory/r0001 unmerged\nbranch spike/r0002 unmerged\n`
    - the worktrees' `listing` is unchanged
    - with nothing left, it prints `leftovers: none`
- [ ] **Step 2: Run** `node --test test/run-lifecycle.test.ts test/close.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-run --stop stops a live run by its id, and --leftovers lists kept clones and branches`.

### Task 8: The briefing: the version, each live run's age and cap, and runs past their cap (spec 3.2, 3.4, 5.1)

**Files:**
- Modify: `bin/factory-briefing`, `skills/factory-coordinator/SKILL.md` (the check-in prompt, R85)
- Test: `test/briefing.test.ts`, `test/skills.test.ts` (`CHECK_IN_PROMPT`; remove `the design's 5.3 text block holds the check-in prompt byte for byte`)

**Interfaces:**
- Consumes `timeoutMinutes` (Task 6) and `pluginVersion` (Task 4).
- The first line becomes `Factory workspace: <path> (plugin <v>)`. `<v>` comes from `<plugin root>/.claude-plugin/plugin.json`, found from the script's own path (`${BASH_SOURCE[0]%/bin/*}`). The briefing reads the file's first 4 KB for `"version": "<x.y.z>"`, and prints `?` when it can't.
- `read_record` also reads `timeoutMinutes`.
- A live run reads `r0012 builder (47 of 120 min)`, or `(47 min)` with no cap. The age is in whole minutes from `startedAt`.
- 15 minutes past its cap, the run is listed under "Needs attention" as `  r0012 builder: running past its time limit`, and not under "Still running".

- [ ] **Step 1: Write the failing tests:**
  - `the first line names the plugin's version, as bash reads it from plugin.json`: it is `Factory workspace: <ws> (plugin ${pluginVersion(root)})`.
  - `a live run shows its age and cap; past cap + 15 it needs attention`:
    - Records with `pid: 1` (launchd: alive, and older than any `startedAt` since boot) and `startedAt` 47 minutes ago. `timeoutMinutes: 120` gives `Still running: r0001 builder (47 of 120 min)`. No `timeoutMinutes` gives `(47 min)` (Review Focus 4).
    - `startedAt` 200 minutes ago with a cap of 120 gives `  r0001 builder: running past its time limit`.
    - Skip with `t.skip` when pid 1's `etime` is under 3 hours.
  - `test/skills.test.ts`: `CHECK_IN_PROMPT` is R85's text, and SKILL.md holds it.
- [ ] **Step 2: Run** `node --test test/briefing.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Stay in bash 3.2, with programs named by their paths only.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the briefing names the plugin's version, each live run's age and cap, and runs past their cap`.

### Task 9: Two coordinator sessions: the lease (spec 5.3)

**Files:**
- Modify: `bin/factory-briefing`, `templates/workspace/.gitignore` (`coordinator.lease`), `skills/factory-coordinator/SKILL.md` (start-up), `README.md` (the briefing's usage line)
- Test: `test/briefing.test.ts`, `test/skills.test.ts` (`BRIEFING_USAGE` and its parser mirror)

**Interfaces:**
- Consumes Q19 (Task 1).
- `usage: factory-briefing [--hook | --take-lease] [--workspace <dir>]`.
- `coordinator.lease` holds four lines, `session: <id>|-`, `pid: <n>`, `start: <epoch s>` and `since: <YYYY-MM-DD HH:MM>`, written to `coordinator.lease.<pid>.tmp` and moved with `/bin/mv -f` (R64).
- **`--hook`:**
  - It reads at most 64 KB of stdin, waiting at most 2 s, for `"session_id":"<[A-Za-z0-9-]{1,128}>"`.
  - It finds the session process: the nearest ancestor that isn't `sh`, `bash`, `zsh` or `dash`. Its start is now minus its `etime`.
  - It writes its own lease when the lease is absent, unreadable, or its process is gone (`runner_alive`'s rule, against `start`), or is this one.
  - Otherwise it prints the read-only line before anything else.
- **Plain mode** only reads the lease, and prints the line when the lease's process is alive and isn't this briefing's session process.
- **`--take-lease`** writes the lease, prints `lease taken`, and exits 0. A write that fails prints nothing, and the exit is still 0.
- **The fallback, when Q19 shows the process can't be found:**
  - The lease holds `session` and `refreshed: <epoch s>`, and is stale 30 minutes after `refreshed`.
  - The hook compares session ids.
  - `--take-lease` rewrites `refreshed`, and SKILL.md runs it after each ledger commit.

- [ ] **Step 1: Write the failing tests** in `test/briefing.test.ts` (the primary design):
  - `the hook takes the lease, and another session's briefing says it is read-only`:
    - `--hook` with stdin `{"session_id":"s-one"}` writes a lease naming the test's process, and prints no read-only line.
    - The briefing run through a child `node` (another process) prints, as its first line, `Another coordinator session is live here (since <since>): this session is read-only.`
  - `a stale lease, or one's own, is taken without a word`:
    - a lease naming a dead pid is rewritten by `--hook`
    - two `--hook` runs from the same process print no line
  - `--take-lease takes over a live lease`.
  - `the hook never fails on the lease`: with the workspace folder at mode 0555, `--hook` exits 0 with its usual output.
- [ ] **Step 2: Run** `node --test test/briefing.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** SKILL.md's start-up gains a step before step 1:
  - When the briefing's first line says another session is live, this session is read-only: it answers and reads, and starts nothing (no run, ledger entry, commit or edit).
  - When the owner says the other session is gone, it runs `factory-briefing --take-lease`.

  Anchor: SKILL.md holds `this session is read-only` and `factory-briefing --take-lease`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: a lease marks the live coordinator session, and a second one is read-only`.

---

## Milestone 3: The guard and the plan reader

When this milestone is done, a report's quotes of its own run's base pass the guard, a seat report's quotes of its own brief pass the brief check, ordinary words stop refusing briefs, and the factory reads its own plans.

### Task 10: A report's quotes of its own run's base, and a seat report's of its own brief (spec 4.1, 13.4)

**Files:**
- Modify: `src/guard/patterns.ts`, its callers (`src/guard/cli.ts`, `src/run/setup.ts`, `test/trial/check-trial.ts`), `templates/workspace/.gitignore` (`.cache/`)
- Test: `test/guard.test.ts`, `test/run.test.ts`

**Interfaces:**
- `loadPatterns(workspace: string, c: Effective, env: NodeJS.ProcessEnv = process.env): PatternSet`.
- For a report named `<run-id>-…` (`REPORT_RUN`), its own runs are dropped when they are found in any of these, before they join `reportShingles`:
  - its run's `input/`, as today
  - the tracked tree at its run's `base` (`runs/<id>/run.json`), through `baseText(repo, [base], env)` and the cache (R68)
  - for a report under `reviews/decisions/`, `runs/<id>/brief.md` (R69)
- Produces `CACHE_DIR = ".cache/guard"`.

- [ ] **Step 1: Write the failing tests** in `test/guard.test.ts`:
  - `a report that restates a design sentence at its run's base passes main..work/x`, the review's reproduction:
    - A design commit on `work/x`; `runs/r0002/run.json` with `base` that commit.
    - `reviews/design/r0002-design-reviewer.md` restates a design sentence in prose.
    - `g.scan()` on `main..work/x` is `[]`.
  - `the same sentence in a scenario still hits`: a scenario's `Sees:` line holding it gives a `scenario-text` hit.
  - `a report filed by hand, or whose run has no record, hits as before`: the same report as `reviews/design/notes.md`, then as `r0003-…` with no `runs/r0003/`, each gives `report-text`.
  - `the base is read once per report: the next guard run reads the cache`: after a clean run, `.cache/guard/` holds one file. Overwriting it with `[]` makes the next run hit, which shows that the cache was read.
  - `test/run.test.ts`, `a builder brief that states a board's chosen option in that board brief's own words passes; a seat report's new prose still refuses it`:
    - `runs/r0005/brief.md` holds the option's sentence O. `reviews/decisions/D0001/r0005-board-risk.md` holds O and a new sentence N.
    - `builder --dry-run` with a brief holding O exits 0. With N, it exits 65 `brief-leak`.
    - The same files as `reviews/design/r0005-design-reviewer.md` make O refuse too (R69).
- [ ] **Step 2: Run** `node --test test/guard.test.ts test/run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Read each distinct base once per call, memoized, through the cache.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the guard lets through a report's quotes of its own run's base, and a seat report's quotes of its own brief`.

### Task 11: Ordinary words: `scenario` leaves the brief phrases, and `factory-guard --words` (spec 4.2)

**Files:**
- Modify: `src/guard/text.ts` (`BRIEF_PHRASES`), `src/guard/scan.ts`, `src/guard/cli.ts`, `skills/factory-coordinator/references/runs.md` (the `brief-leak` row), `README.md` (usage)
- Test: `test/guard.test.ts`, `test/preflight.test.ts`, `test/skills.test.ts`

**Interfaces:**
- `BRIEF_PHRASES` loses `scenario` and `scenarios`. `hidden scenario` and `acceptance scenario` stay in `HIDDEN_PHRASES`.
- Produces `wordsIn(text: string, c: Effective): string[]`: `baseWords([text], c).words`, less what `guard.allow` lets through (R70).
- `GuardArgs` gains `{ words: string; workspace: string }`. `USAGE = "usage: factory-guard <range>|--base-words <commit>|--words <file> [--workspace <dir>]"`. A file that can't be read is `bad-file` (65).

- [ ] **Step 1: Write the failing tests:**
  - `test/preflight.test.ts`, `the bare word scenario no longer refuses an open brief; acceptance scenario still does`: `in the scenario where the service is down` passes, and `each acceptance scenario` gives `brief-leak`.
  - `test/guard.test.ts`, `--words lists the hidden and brief-only phrases a file holds, less guard.allow`:
    - the settings hold `guard.extra-phrases: nightly bake` and `guard.allow: triage`
    - a file holding `triage`, `Verifier` and `Nightly-Bake` gives stdout exactly `word verifier\nword nightly bake\n`, exit 0
    - `parseGuardArgs(["main..x", "--words", "f"])` throws `usage`
  - `test/skills.test.ts`: runs.md's `brief-leak` row no longer names "a scenario" among the plainer names.
- [ ] **Step 2: Run** `node --test test/guard.test.ts test/preflight.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the bare word scenario passes open briefs, and factory-guard --words lists a draft's hidden words`.

### Task 12: `factory-plan`, the factory's own plan reader (spec 6.4)

**Files:**
- Create: `src/plan/read.ts`, `src/plan/cli.ts`, `bin/factory-plan`, `test/plan.test.ts`
- Modify:
  - `src/guard/patterns.ts` (`fenceLines`, which `prosePieces` uses)
  - `skills/factory-coordinator/references/briefs.md` ("The builder", step 2) and `references/milestones.md` ("Each task", step 1)
  - `README.md` (usage), `test/skills.test.ts` (`PARSERS`; `SAMPLES` gains `integration: "/samples/worktrees/sample-app/integration"` and `n: "3"`)

**Interfaces:**
- Produces `fenceLines(lines: string[]): { inFence: boolean[]; unclosed: number[] }`, in `patterns.ts`: the fence reading `prosePieces` uses today, whose behaviour is unchanged. `unclosed` lists the line indexes of openers with no closer.
- Produces `readPlan(text: string): Plan`, in `read.ts`:
  - `interface PlanTask { n: number; title: string; from: number; to: number }` (line indexes, `to` exclusive)
  - `interface Plan { milestones: { n: number; title: string; tasks: PlanTask[] }[] }`
  - It throws R71's refusals (65), each naming its line.
- Produces `taskText(text: string, n: number): string`: from `### Task <n>` to the next heading of level 3 or less outside a fence, or the end.
- The CLI:
  - `USAGE = "usage: factory-plan check <plan> | task <plan> <n> --out <file>"`
  - `check` prints R71's outline, and 0
  - `task` writes the file, prints `task <n>: <lines> lines`, and 0
  - 65 on a refusal, 64 on usage

- [ ] **Step 1: Write the failing tests** in `test/plan.test.ts`, each plan a string in the test:
  - `check prints a two-milestone plan's outline`: Milestone 1 holds Tasks 1–2 and Milestone 2 holds Task 3. Stdout is exactly `M1 Setup\n  T1 One\n  T2 Two\nM2 More\n  T3 Three\nplan: 2 milestone(s), 3 task(s)\n`.
  - `a number used twice is task-duplicate`: exit 65, and stderr names `task-duplicate` and Task 1's second line.
  - `a fence that never closes is fence-unclosed`; `a task before the first milestone is task-outside-milestone`; `a plan with no task is no-tasks`.
  - `task stops at the next milestone heading`: Task 2's text ends before `## Milestone 2`, which is the superpowers defect of spec 6.4.
  - Review Focus 5:
    - the plan in CRLF gives the same outline
    - `### Task 9` inside a ```` ``` ```` fence and inside a `~~~` fence is no task
    - a ```` ```` ```` fence holding a ```` ``` ```` line ends where the four-backtick fence closes
  - `task <plan> 7 --out f` is `task-missing`, and `task <plan> x --out f` exits 64.
- [ ] **Step 2: Run** `node --test test/plan.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In briefs.md and milestones.md, the `task-brief` steps become:

  ```sh
  factory-plan check <integration>/docs/plans/<slug>.md
  factory-plan task <integration>/docs/plans/<slug>.md <n> --out briefs/<milestone>-T<n>-task.md
  ```

  A refusal is the plan's defect: it goes back to the architect, or a ruling. The `<superpowers>` lines go. Update `briefs.md says how a brief is made` (its name drops `task-brief`) and the anchors that named `task-brief`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-plan checks a plan's numbering and fences, and extracts one task's text`.

---

## Milestone 4: Versions and upgrades

When this milestone is done, the version lives in five agreeing fields, a workspace records its migrations, the tools refuse a mismatched workspace, `factory-upgrade` brings one up to date, setup writes the coordinator's permissions and checks the tools, and `0001-coordinator-settings` upgrades a 0.1.0 workspace.

### Task 13: The version in five fields, and the release steps (spec 3.2, 3.3, 12.3)

**Files:**
- Modify: `test/plugin.test.ts`, `CONTRIBUTING.md`
- Test: `test/plugin.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes `pluginVersion` (Task 4).

- [ ] **Step 1: Write the failing tests:**
  - `test/plugin.test.ts`, `the five version fields, the changelog heading and the README's Status line agree`:
    - `plugin.json`, the marketplace entry, `package.json`, and `package-lock.json`'s `version` and `packages[""].version` are equal
    - `CHANGELOG.md` has a line matching `^## <v>( \(|$)`
    - the README's `## Status` section starts with `Version <v>.`
  - `test/skills.test.ts`, `CONTRIBUTING gives the release steps and the guard's rule`: it holds `npm version <v> --no-git-tag-version`, `claude plugin tag .`, `src/upgrade/migrations/`, `**Upgrade**`, `no new guard pattern or hidden phrase without a trial finding`, and `a migration step for the workspace copies`.
- [ ] **Step 2: Run** `node --test test/plugin.test.ts test/skills.test.ts`. Expected: FAIL on the CONTRIBUTING test only. The fields agree at 0.1.0 already.
- [ ] **Step 3: Write** CONTRIBUTING's "Making a release" as spec 3.3's six steps. Under Conventions, add spec 12.3's rule and 3.8's rule for later releases: a change to a template whose format a tool or the skill reads ships with a migration step for the workspace copies (Task 18's drift test).
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the release steps, a test that the five version fields agree, and the rule against new guard patterns`.

### Task 14: `factory-version`, the migrations' ids, and the mismatch refusals (spec 3.4, 3.5)

**Files:**
- Create: `src/upgrade/state.ts`, `src/upgrade/migrations/.gitkeep`, `test/upgrade.test.ts`
- Modify:
  - `src/run/setup.ts` (`prepare`), `src/guard/cli.ts` (range scans)
  - `src/init/plan.ts` (writes `factory-version`; the values gain `version`)
  - `templates/workspace/ledger/progress.md` (`- result: the workspace and the product repo are ready (plugin {{version}})`)
  - `bin/factory-briefing` (the upgrade lines)
  - `test/helpers/factory.ts` and the guard tests' `setup` (`writeCurrentVersion`)
- Test: `test/upgrade.test.ts`, `test/run.test.ts`, `test/guard.test.ts`, `test/briefing.test.ts`, `test/init.test.ts`

**Interfaces:**
- Produces `MIGRATIONS_DIR = "src/upgrade/migrations"`, `MIGRATION_FILE = /^(\d{4}-[a-z0-9-]+)\.ts$/` and `pluginMigrations(pluginRoot: string): string[]` (sorted ids, R56).
- Produces `interface FactoryVersion { madeBy: string; upgradedBy?: string; migrations: string[] }`, with:
  - `readFactoryVersion(workspace: string): FactoryVersion | undefined` (R58)
  - `writeFactoryVersion(workspace: string, v: FactoryVersion): void`, atomic, in the order `made-by`, `upgraded-by`, then the `migration:` lines
  - `currentFactoryVersion(pluginRoot: string): FactoryVersion`: `made-by` and `upgraded-by` are `pluginVersion`, with every plugin migration
- Produces `type UpgradeState = { kind: "same" } | { kind: "pending"; pending: string[]; lastBy: string } | { kind: "newer"; unknown: string[]; by: string }` and `upgradeState(workspace: string, pluginRoot: string): UpgradeState`.
- Produces `checkUpgradeState(workspace: string, pluginRoot: string): void`. It throws `upgrade-pending` (65), whose message names the count and `factory-upgrade --dry-run`, or `workspace-newer` (65), whose message names the version.
- `prepare` and `factory-guard`'s range scan call it (R57).
- `factory-init` writes `factory-version` as `currentFactoryVersion`.
- Test helper: `writeCurrentVersion(workspace: string): void`, in `test/helpers/factory.ts`, called by `factory()` and the guard tests' `setup`.
- The briefing:
  - It globs `<plugin>/src/upgrade/migrations/[0-9][0-9][0-9][0-9]-*.ts` and reads `factory-version`'s lines.
  - Under "Needs attention" it prints the Global Constraints' two upgrade lines, each with a `  ` prefix. `<v>` is `upgraded-by`, else `made-by`, else `unrecorded`.

- [ ] **Step 1: Write the failing tests:**
  - `test/upgrade.test.ts`:
    - `upgradeState compares sets of ids, never versions`. With temp plugin roots holding `0001-a.ts` and `0002-b.ts`:
      - a workspace with `0001-a` is `pending` `["0002-b"]`
      - one with `0003-c` too is `newer`
      - one with both, `made-by: 0.1.9`, is `same`
      - one with no file is `pending` both, with `lastBy` `unrecorded`
    - Review Focus (R58), `factory-version reads CRLF, blank lines and a repeated migration the same, and refuses any other line`: `migration 0001-a` with no colon is `bad-factory-version`.
  - `test/run.test.ts`, `a workspace upgraded by a newer plugin is refused, and --close, --stop and --leftovers still work`:
    - `factory-version` adds `migration: 9999-future`
    - `builder --dry-run` exits 65 `workspace-newer`
    - `--close` of a failed run exits 0, `--stop r0001` gives its own refusal (not `workspace-newer`), and `--leftovers` exits 0
  - `test/guard.test.ts`: the same workspace gives `factory-guard main..x` 65 `workspace-newer`, and `--base-words main` 0.
  - `test/briefing.test.ts`: `upgrade: this workspace was upgraded by 9.9.9, newer than this plugin` under "Needs attention".
  - `test/init.test.ts`: a new workspace's `factory-version` equals `currentFactoryVersion(root)` written out, and its ledger's first result line ends `(plugin <v>)`.
- [ ] **Step 2: Run** `node --test test/upgrade.test.ts test/run.test.ts test/guard.test.ts test/briefing.test.ts test/init.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: a workspace records its migrations, and runs and the guard refuse a workspace that needs an upgrade or is newer`.

### Task 15: `factory-upgrade` (spec 3.6, 3.7)

**Files:**
- Create: `src/upgrade/migration.ts`, `src/upgrade/cli.ts`, `bin/factory-upgrade`
- Modify: `skills/factory-coordinator/SKILL.md` (the tools; start-up: the `upgrade:` lines), `README.md` (usage), `test/skills.test.ts` (`PARSERS`)
- Test: `test/upgrade.test.ts`

**Interfaces:**
- Consumes `upgradeState`, `readFactoryVersion` and `writeFactoryVersion` (Task 14), `runMayLive` (Task 7), `withLock`, and `pluginVersion`.
- Produces, in `migration.ts`:

  ```ts
  export interface UpgradeContext { workspace: string; pluginRoot: string; c: Effective; l: Layout; env: NodeJS.ProcessEnv }
  export interface Change { how: "write" | "merge" | "add-lines"; path: string }
  export interface Migration {
    id: string;
    introducedIn: string;
    summary: string;
    notes: readonly string[];
    /** Workspace template paths this migration refreshes (Task 18's drift test). */
    templates: readonly string[];
    /** True when it can't run while a piece of work is in flight. */
    blockedByWork?: (u: UpgradeContext) => boolean;
    check(u: UpgradeContext): Change[];
    /** Owner notes: config the upgrade leaves alone (the profile). */
    ownerNotes(u: UpgradeContext): string[];
    repoNotes(u: UpgradeContext): string[];
    /** Idempotent: acts on what the files hold. */
    apply(u: UpgradeContext): void;
  }
  ```

- Produces `loadMigrations(pluginRoot: string): Promise<Migration[]>`. It imports each file's default export, in id order; a module whose `id` isn't its file's is `bad-migration` (70).
- `USAGE = "usage: factory-upgrade [--dry-run] [--workspace <dir>]"`. Produces `main(argv: string[], env?: NodeJS.ProcessEnv, o?: { pluginRoot?: string }): Promise<number>`; tests pass a temp plugin root.
- **The dry run** prints, for each pending migration:
  - `migration <id>: <summary>`
  - `  <how> <path>` per change
  - `note: <note>` per note and owner note
  - `repo note: <text>` per repo note

  With nothing pending it prints `nothing to do`. It changes nothing.
- **A `check` that throws** refuses the upgrade with its code (65) before anything is changed. The dry run prints it as `refused: <code>: <message>`, under its migration.
- **The run** takes these steps:
  1. Under `withLock(<workspace>/runs)`, it refuses `workspace-newer`, then `run-live` (R59), then `work-in-flight`, then any pending migration whose `check` throws.
  2. If the workspace has uncommitted changes, it commits them as `upgrade: pending work before <from> → <to>`.
  3. It applies each pending migration in id order, adding the id to `factory-version` (with `upgraded-by: <to>`) and printing `migration <id>: applied`.
  4. It appends R60's ledger entry and commits it as `upgrade: <from> → <to>`.
- **Exits:** 0; 1 on a failed migration, with stderr `factory-upgrade: <code>: <message>; applied: <ids>|none` (R61); 64; 65; 75 `lock-busy`.

- [ ] **Step 1: Write the failing tests** in `test/upgrade.test.ts`, with a temp plugin root whose `plugin.json` says `9.9.9` and whose two migrations are written by the test. `0001-a` writes `a.txt`, and `0002-b` adds a line to `.gitignore`.
  - `the dry run prints the plan and changes nothing`: stdout is exactly the two migrations' lines, and the workspace's `listing` and `git status` are unchanged.
  - `an upgrade commits pending work first, applies in id order, records each id, ledgers and commits`:
    - an uncommitted `notes.txt` gives the git log subjects `upgrade: pending work before unrecorded → 9.9.9` and then `upgrade: unrecorded → 9.9.9`
    - `factory-version` lists both migrations, with `upgraded-by: 9.9.9`
    - the ledger's last heading ends `— upgrade: unrecorded → 9.9.9`, and its `next:` equals the previous entry's
    - a second run prints `nothing to do`
  - `it refuses while a run is live, and while runs/.lock is held`: a `running` record with the test's pid gives 65 `run-live`; a held lock with a short wait gives 75 `lock-busy`. Nothing changes.
  - Review Focus 3, `a migration that fails leaves factory-version naming the ones applied; a rerun applies the rest`:
    - `0002-b` throws while `fail.flag` exists: exit 1, and stderr ends `applied: 0001-a`
    - the flag removed, a rerun exits 0, and the workspace is `same`
  - `a newer workspace is refused, and a migration blocked by work in flight refuses work-in-flight`.
- [ ] **Step 2: Run** `node --test test/upgrade.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** SKILL.md's start-up handles the briefing's `upgrade:` lines, with anchors `factory-upgrade --dry-run`, `install that version or a newer one` and `git revert`:
  - **Pending:** stop, run `factory-upgrade --dry-run`, show the owner its plan and notes, and run `factory-upgrade` at their yes.
  - **Newer:** stop, and tell the owner to install that version or a newer one, or to go back (the README).
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-upgrade applies a workspace's pending migrations, by their ids, with a dry run, a ledger entry and a commit`.

### Task 16: The coordinator's allow rules and its permission mode (spec 8.2)

**Files:**
- Create: `src/init/permissions.ts`, `src/lib/shell.ts` (`shellWord`, moved from `src/init/checks.ts`)
- Modify:
  - `src/init/plan.ts` (`.claude/settings.json` is written merged), `templates/workspace/.claude/settings.json` (unchanged rules; the code adds the rest)
  - `skills/factory-coordinator/SKILL.md` (paths in commands)
  - any reference whose `sh` command doesn't match a rule's form
- Test: `test/init.test.ts`, `test/permissions.test.ts` (new), `test/skills.test.ts`

**Interfaces:**
- Consumes Q18 (Task 1).
- Produces `coordinatorRules(p: { workspace: string; repo: string; integration: string }): string[]` (R62). In this order, each as `Bash(<prefix>:*)`, with `<I>` and `<R>` the `shellWord` of each path:
  - `factory-run`, `factory-config`, `factory-guard`, `factory-metrics`, `factory-briefing`, `factory-plan`, `factory-upgrade --dry-run`
  - `git add`, `git commit`, `git status`, `git log`, `git diff`, `git show`, `git rev-parse`, `git grep`
  - `git -C <I> ` + each of `switch`, `merge`, `add`, `commit`, `rev-parse`, `grep`, `show`, `diff`, `log`, `merge-base`, `branch -d`
  - `git -C <R> ` + each of `worktree add`, `symbolic-ref`, `status --porcelain`, `merge-base`, `merge --ff-only`, `branch -d`, `branch --list`, `log`, `diff`, `ls-files`
  - `wc`, `grep`, `tail`, `cat`, `diff`, `ls`, `mkdir -p`, `cp proposals/`, `cp runs/`
- Produces `mergeSettings(existing: unknown, rules: readonly string[]): { settings: Record<string, unknown>; changed: boolean }` (R63). It throws `settings-unreadable` (65).
- Produces `ruleCovers(rule: string, command: string): boolean`: `Bash(<p>:*)` covers a command equal to `<p>` or starting with `<p> `.
- `factory-init` writes `.claude/settings.json` as `mergeSettings(<the template's JSON>, coordinatorRules(…))`, followed by `JSON.stringify(…, null, 2)` and a newline. The integration path is `<worktreesRoot>/<project>/integration`.
- `OWNER_ASKS` lists the commands that ask, in `test/skills.test.ts`: commands starting `git push`, `git -C <repo> push` or `kill`, and the `/bin/ps` listing of runs.md, every part of that line included.

- [ ] **Step 1: Write the failing tests:**
  - `test/init.test.ts`, `factory-init writes the coordinator's allow rules and acceptEdits`: the workspace's `permissions.allow` equals the template's rules followed by the missing ones of `coordinatorRules` for the test's paths, and `defaultMode` is `acceptEdits`.
  - `test/permissions.test.ts`:
    - `mergeSettings keeps every entry, adds the missing rules once, and sets defaultMode only when absent`: an owner's `Bash(npm test:*)` and `"defaultMode": "default"` are kept, and a second merge has `changed: false`.
    - Review Focus 1, `invalid JSON, or allow that isn't an array, is settings-unreadable`.
    - Review Focus 2, `a path with a space or a quote is quoted in its rules`: repo `/tmp/x/My Code/app` gives `Bash(git -C '/tmp/x/My Code/app' status --porcelain:*)`, and `ruleCovers` covers `git -C '/tmp/x/My Code/app' status --porcelain -z`.
  - `test/skills.test.ts`, `the allow rules cover every command in the coordinator skill's sh blocks`:
    - for SKILL.md and each reference, `blocksOf(text, "sh")`, then `shellCommands` per line, with placeholders from `SAMPLES`
    - each command is covered by `coordinatorRules({ workspace: SAMPLES.workspace, repo: SAMPLES.repo, integration: SAMPLES.integration })`, or is on `OWNER_ASKS`
    - a failure names the file, the line and the command
- [ ] **Step 2: Run** `node --test test/init.test.ts test/permissions.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Rewrite any skill command the coverage test names into a covered form. Drop any form that Q18 shows doesn't match. SKILL.md says that `<repo>` and `<integration>` are typed as absolute paths, single-quoted when they hold a space or another shell character, as the rules hold them.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: setup writes allow rules for the coordinator's exact commands and runs it in acceptEdits`.

### Task 17: `factory-init`'s tool checks, `--scope`, and the shims' Node check (spec 8.3, 7.3)

**Files:**
- Create: `src/lib/need-node.sh`
- Modify:
  - `src/init/checks.ts`, `src/init/cli.ts`, `src/init/plan.ts`
  - every `bin/` shim but `factory-briefing`
  - `test/helpers/fake-claude-impl.ts` and `fake-claude.ts` (`FakeBehavior.version?: string`; `--version` prints `<v> (Claude Code)`)
  - `skills/factory-setup/SKILL.md` (the refusals; `--scope`), `README.md` (usage)
- Test: `test/init.test.ts`, `test/plugin.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes Q16–Q20's header version (Task 1).
- Produces `VERIFIED_CLAUDE` (the probed version) and `toolChecks(env: NodeJS.ProcessEnv): string[]`, which prints R90's lines after the existing check lines.
- `InitArgs` and `InitOptions` gain `scope?: string`, repo-relative (`isRepoRelative`).
  - With it, `factory.md`'s block gains `scope: <folder>` before its closing fence.
  - `factory-changes.md` gains `## <date> — scope named by the owner at setup`, with `- what: scope: <folder>` and `- why: the owner named this folder of the repo at setup`.
- `USAGE`'s first line is `usage: factory-init <project> --repo <path> [--workspace <dir>] [--scope <folder>] [--git-init [--accept-flagged]] [--dry-run]`.
- `repo-not-top`'s message is `<repo> is inside the git repo <top>; give the repo's top folder, with this folder as its scope: factory-init <project> --repo <top> --scope <rel>`.
- `need-node.sh` follows R89. Each shim is `here=…; . "$here/../src/lib/need-node.sh" <tool>; exec node …`.

- [ ] **Step 1: Write the failing tests:**
  - `test/init.test.ts`, `the check lines name node, git, sandbox-exec and claude against the verified version`: the fake's `version: "9.9.9"` prints `check claude: 9.9.9 (newer than the verified <VERIFIED_CLAUDE>)`, and `VERIFIED_CLAUDE` itself prints `(the verified version)`. The lines `check node: `, `check git: ` and `check sandbox-exec: present` are there.
  - `test/init.test.ts`, `--scope writes scope: and its factory-changes entry`: `factory-config get scope` prints `services/api`, and `--scope ../x` exits 64.
  - `test/init.test.ts`, `repo-not-top names --scope and the command`: a folder of a repo gives a message holding `--scope apps/web`.
  - `test/plugin.test.ts`, `a shim without a new enough node says so, exit 69`: with `PATH` holding only a fake `node` that prints `20.0.0`, `bin/factory-config show` exits 69 with `factory-config: needs Node 26.3 or newer on the PATH (found 20.0.0)`. With no `node` at all, it says `found none`.
  - `test/skills.test.ts`: the setup skill holds `repo-not-top` and `--scope <folder>`.
- [ ] **Step 2: Run** `node --test test/init.test.ts test/plugin.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The setup skill explains `repo-not-top` beside its other three refusals: the folder the owner named becomes the scope, with the printed command. Onboarding then finds the scope set.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-init checks node, git, sandbox-exec and claude, takes --scope for a monorepo's folder, and the shims check node`.

### Task 18: Migration `0001-coordinator-settings` (spec 3.8)

**Files:**
- Create:
  - `src/upgrade/migrations/0001-coordinator-settings.ts` (and remove `.gitkeep`)
  - `test/fixtures/templates-0.1.0/workspace/**`: each file is `git show f6be2a4:templates/workspace/<file>`, byte for byte (R87)
  - `test/upgrade-0001.test.ts`, `test/templates.test.ts`
- Modify: `src/upgrade/state.ts` (`RECORDS`), `templates/workspace/metrics.md` (its prose names light-lane rows: "The numbers of each milestone, and of each small piece of work.")

**Interfaces:**
- Consumes `Migration` (Task 15), `mergeSettings` and `coordinatorRules` (Task 16), `LEVEL_ALIASES` (Task 2), `writeFactoryVersion` (Task 14).
- Produces `METRICS_HEADER_0_1` (ledger.md's 0.1.0 header line) and `METRICS_HEADER` (R86's), both exported. Task 24 writes ledger.md to match.
- Produces `RECORDS = ["ledger/progress.md", "ledger/rulings.md", "factory-changes.md", "preferences.md"]`, in `src/upgrade/state.ts`.
- 0001's fields:
  - `introducedIn: "0.2.0"`
  - `summary: "the coordinator's permissions, git-ignored caches, the renamed levels and the template copies"`
  - `templates: [".gitignore", ".claude/settings.json", "metrics.md"]`
  - `notes`: spec 3.8 step 7's five items, one line each
- `check` gives, in order, only what the workspace needs:
  1. `write factory-version`, when there is none: `made-by: unknown`, and no migrations yet
  2. `merge .claude/settings.json`
  3. `add-lines .gitignore`, for `.cache/` and `coordinator.lease`
  4. `write metrics.md`: a copy identical to 0.1.0's becomes the current template; a 0.1.0 header line and its separator are rewritten, with a `—` cell put before each row's last cell
  5. `write factory.md`, then `add-lines factory-changes.md`, when the factory block holds `autonomy:` or `stages.<s>.autonomy:` with an old name
- `ownerNotes`:
  - `the profile still says autonomy: <old>, which works until 1.0; its new name is <new>`
  - `metrics.md was changed by hand: its header is left as it is`
- `check` throws `settings-unreadable` (65) for a `.claude/settings.json` that `mergeSettings` refuses, so the upgrade refuses before any change (Task 15).
- `repoNotes`:
  - `the repo's CLAUDE.md is missing, or still setup's placeholder: the next plan's first task writes it`, read with `git -C <repo> show <main-branch>:CLAUDE.md` against the rendered `templates/repo/CLAUDE.md`
  - `no toolchain probe is on record: the next intake runs one`, when no `runs/*/brief.md` holds `check the toolchain`
- The factory-changes entry is `## <date> — autonomy level renamed by the 0.2.0 upgrade`, with `- what: autonomy: <old> is now <new>` and `- why: the levels are named by how they route a decision (0.2.0)`.

- [ ] **Step 1: Write the failing tests** in `test/upgrade-0001.test.ts`, on a fixture workspace: the 0.1.0 templates rendered with `project: sample-app`, a temp repo and `{{date}}` `2026-11-24`, committed with git.
  - `0001 applied twice changes nothing the second time, and its dry run changes nothing`:
    - `factory-upgrade --dry-run` leaves the `listing` unchanged, and prints `migration 0001-coordinator-settings: …`, the changes and both repo notes
    - `factory-upgrade` exits 0, giving listing L1
    - calling `apply` again leaves L1 unchanged, and the tool prints `nothing to do`
  - `it merges the allow rules, keeping the owner's entries, and sets defaultMode only when absent`.
  - `metrics.md: an unchanged copy becomes the new template; a used one keeps its rows, with — under worker time`: a header row of `METRICS_HEADER_0_1` with two rows becomes `METRICS_HEADER`, a longer separator, and rows ending `| — | 2026-11-24 |`.
  - `it renames balanced in factory.md, with a factory-changes.md entry, and only notes the profile's guided`: the profile file is byte-identical afterwards.
  - Review Focus 1, `a settings.json that isn't JSON: the dry run prints refused: settings-unreadable, and the upgrade exits 65, changing nothing`.
  - `a workspace with no factory-version is pending 0001: factory-run and factory-guard refuse upgrade-pending, and --close, --stop and --leftovers still work`.

  In `test/templates.test.ts`, `each workspace template is the last release's, or a migration refreshes it, or it is a record`: every path that differs between `templates/workspace/` and `test/fixtures/templates-0.1.0/workspace/` is in some migration's `templates`, or in `RECORDS`.
- [ ] **Step 2: Run** `node --test test/upgrade-0001.test.ts test/templates.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS. Every test workspace is current through `writeCurrentVersion`.
- [ ] **Step 5: Commit.** Message: `feat: migration 0001 brings a 0.1.0 workspace to 0.2.0: permissions, ignored caches, renamed levels, refreshed templates`.

---

## Milestone 5: Small work and the lifecycle

When this milestone is done, the role prompts carry the change note, the repo's `CLAUDE.md`, task numbering, the toolchain check and the workers' new rules, and the coordinator runs small work through a light lane. Guard hits are handled in one place, base words are checked at the start and at merges, onboarding is sized by the repo, and the toolchain is probed.

### Task 19: The role prompts: the change note, the repo's `CLAUDE.md`, task numbering, the toolchain check and the workers' rules (spec 6.1, 6.3, 6.4, 6.5, 6.8, 10, 5.1)

**Files:**
- Modify: `roles/architect.md`, `roles/design-reviewer.md`, `roles/builder.md`, `roles/_common.md`
- Test: `test/roles.test.ts`, `test/dry-run.test.ts`, `test/skills.test.ts` (`MODE_WORDING`)

**What the prose says:**
- **`architect.md`:**
  - The intro reads "a design, a plan, a survey, a change note, or a revision".
  - The Length paragraph reads the budget as the most the document should have, "at most" (spec 6.5).
  - **`## Change note`:** the brief says "write a change note". The note is R73's file and headings, at most 60 lines. A change that isn't small says so in its first line. No design or plan follows it.
  - **The plan:**
    - Tasks are numbered once across the whole plan and never restart in a milestone (spec 6.4).
    - When the repo's `CLAUDE.md` is missing, holds only "Write this project's conventions here", or names no build and test commands, Task 1 writes it. It covers how to build, test and run the product, the layout, the conventions, and the commands the toolchain check found to work.
    - Later tasks keep it true. A check that can't run in the sandbox is listed under `## Host-only checks`, with its exact command (spec 6.3, 10).
- **`design-reviewer.md`, its plan checks:** tasks are numbered once across the plan; and when the repo's `CLAUDE.md` needs it, the plan's first task writes it.
- **`builder.md`, `## Toolchain check`:**
  - The brief says "check the toolchain". The builder commits nothing, and works in `$TMPDIR` for a new project, or on the repo.
  - For each build and test command, the report says one of four things: `worked`, `worked with` the given flags or environment, `refused by the sandbox` (the operation and the path, from the error), or `needs a service outside the sandbox`.
  - For each refusal, it says what it tried:
    - caches in the clone or `$TMPDIR`
    - a tool's own sandbox off, as `swift build --disable-sandbox`
    - `xcodebuild … -derivedDataPath` and `-clonedSourcePackagesDirPath` inside the clone, for `generic/platform=iOS Simulator`
    - `xcrun simctl list`, then `xcodebuild test` on a simulator
  - Its report section is `## Toolchain`.
- **`_common.md`:**
  - Never run in the foreground a command that waits for input or never ends (a watch mode, a server). Start a server in the background, with a time limit, and stop it afterwards.
  - A failing test is run once more before it is reported. One that passes the second time goes under a heading of its own, `Flaky`, with both outputs.
  - Build flags that keep caches in your folder or `$TMPDIR`, or that turn off a tool's own nested sandbox, are allowed, and are said in the report.
  - A check that the repo's `CLAUDE.md` lists under `Host-only checks` is reported as `Host-only`, not as a failure.

- [ ] **Step 1: Add the anchors.**
  - `test/roles.test.ts`, `the architect writes change notes, numbers tasks once, and gives a new repo its CLAUDE.md`: architect.md holds `## Change note`, `write a change note`, `.factory-output/change.md`, `60 lines`, `Not small:`, `numbered once`, `Write this project's conventions here`, `## Host-only checks` and `at most`.
  - In the same test: design-reviewer.md holds `numbered once` and `CLAUDE.md`; builder.md holds `## Toolchain check`, `check the toolchain`, `refused by the sandbox`, `--disable-sandbox` and `-derivedDataPath`; and `_common.md` holds `in the foreground`, `never ends`, `Flaky`, `Host-only` and `nested sandbox`.
  - A new test, `no open role file and no hidden role file share a 10-word run of prose`, replaces `the architect and the design reviewer share no 10-word run of prose`. It applies `prosePieces` and `shingles` over every pair.
  - `MODE_WORDING` gains `["architect", "write a change note"]` and `["builder", "check the toolchain"]`.
- [ ] **Step 2: Run** `node --test test/roles.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.** Word each new open passage on its own. It shares no 10-word run with any hidden role file, the design reviewer's new plan checks included.
- [ ] **Step 4: Run** `node --test test/roles.test.ts test/dry-run.test.ts && npm test`. Expected: PASS. No open prompt matches `HIDDEN_WORDS`, and each passes `prompt-leak`.
- [ ] **Step 5: Commit.** Message: `feat: the architect writes change notes and new repos' CLAUDE.md; the builder checks the toolchain; workers avoid hangs and report flaky tests`.

### Task 20: The light lane for small work (spec 6.1, 6.7, 7.4)

**Files:**
- Create: `skills/factory-coordinator/references/small-work.md`
- Modify:
  - `skills/factory-coordinator/SKILL.md` (the lifecycle map; the tools list gains `factory-plan` and `factory-upgrade`)
  - `references/design-phase.md` (Intake), `references/ledger.md`, `references/briefs.md` (the modes table), `references/runs.md` (command lines)
- Test: `test/skills.test.ts` (`SAMPLES` gains `size: "small"` and `scope: "services/api"`)

**Interfaces:**
- Consumes `intake.default-size` and `--size` (Task 3), `--work` (Task 4), the change note (Task 19), and `factory-plan` (Task 12).

**What the prose says:**
- **small-work.md:** spec 6.1's six steps, with these commands:

  ```sh
  factory-config get intake.default-size
  factory-config show --size <size>
  factory-run architect --brief briefs/<slug>-change.md --base <main-branch> --work <slug>
  git -C <integration> switch -c work/<slug> <main-branch>
  factory-run builder --brief <brief> --base work/<slug> --work <slug>
  factory-run task-reviewer --brief <brief> --base factory/<run-id> --work <slug> --input runs/<run-id>/report.md
  factory-guard <main-branch>..work/<slug>
  factory-run builder --brief briefs/<slug>-suite.md --base work/<slug> --work <slug>
  ```

  - **When:** a piece of work sized `small`, once the project has merged a first piece of work. Onboarding's landing doesn't count.
  - **The note:** `gates.design` applies to it. At `coordinator`, its approval is a decision against the intake. A note saying `Not small:` goes back to the owner with a larger size.
  - **No promotion:** the note stays in `proposals/<slug>/` and is appended to the builder's brief.
  - **The rest:** the task, its review and fix rounds up to `fix-rounds.cap`, the guard, one suite run in the merge check's form, then the merge by `gates.merge` and final-and-merge.md's steps, and the end-of-work message. There are no scenarios, milestone checks, final review or verifier. Every run passes `--work`, and none passes `--milestone`. There is one metrics row, keyed by the slug.
  - **The cost:** four runs, plus two per fix round.
  - **In a `critical` factory:** a change that touches what the design's security section protects is proposed as `medium`.
- **SKILL.md:** a lifecycle row `| Small work | … | [small-work.md](references/small-work.md) |`.
- **design-phase.md, Intake:**
  - Propose each piece of work's size from `factory-config get intake.default-size`, with one line on why, and confirm it in the owner's answer.
  - `maintaining` proposes the lane.
  - At each intake after an onboarding, run `git -C <repo> log --no-merges --oneline <base>..<main-branch> -- <scope>`, with `<base>` the factory's last landing. Commits that touch the scope get a one-line count and the offer of a re-survey (spec 7.4).
- **ledger.md:**
  - An intake's result line holds `size: <size>`, and `STATUS.md`'s first line is `size: <size>`, with `change-v1: under review` as the note's line.
  - A question is the entry `<where>: question to the owner`: its result line is the question, and its `next:` line starts `owner:`. The answer is the entry `<where>: the owner answered` (spec 6.7).
- **briefs.md:** the modes table gains a Change note row: architect, "write a change note".
- **runs.md:** the change note's command line.

- [ ] **Step 1: Add the anchors.**
  - `LIFECYCLE` gains `small-work.md`, holding `factory-config get intake.default-size`, `write a change note`, `--work <slug>`, `four runs`, `medium`, `onboarding's landing doesn't count`, and `factory-run builder --brief briefs/<slug>-suite.md`.
  - SKILL.md holds `| Small work |`.
  - design-phase.md holds `git -C <repo> log --no-merges` and `intake.default-size`.
  - ledger.md holds `question to the owner`, `the owner answered`, `- next: owner:` and `size: small`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS, the allow-rule coverage test included.
- [ ] **Step 5: Commit.** Message: `docs: small work after the first merge takes a light lane of about four runs`.

### Task 21: Guard hits in one place, base words at the start and at merges, and the design phase's fixes (spec 12.1, 12.2, 4.2, 6.5, 6.6, 6.8)

**Files:**
- Create: `skills/factory-coordinator/references/guard-hits.md`
- Modify: `references/design-phase.md`, `references/milestones.md`, `references/final-and-merge.md`, `references/onboarding.md`, `references/learning.md` (the factory-design conversation)
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes `--words` (Task 11) and `--work` (Task 4).

**What the prose says:**
- **guard-hits.md:** one table of each hit kind, at a promotion, at a scenario check and at a task's merge, then the steps under it. It holds the text of `design-phase.md:118-123,183-200` and `milestones.md:67-86`, which now point to it.
- **Base words** (spec 12.1):
  - The `--base-words` runs at every promotion (design-phase.md), at every milestone summary (milestones.md), and after onboarding's landing (onboarding.md, step 4) go.
  - They stay at onboarding's start, or at the first design when there was no onboarding, and after each fast-forward of a piece of work (final-and-merge.md), whose new words become one decision and one line of the end-of-work message.
- **The intake's words** (spec 4.2): run `factory-guard --words briefs/<slug>-design.md` on the drafted architect brief. At the first intake, the product's words it finds are proposed as `guard.allow` entries, with their decisions, in one question of the factory-design conversation; at a later intake, as one question there.
- **milestones.md** (old line 45): the task reviewer's findings go as written, except the words the brief check refuses, which are rephrased.
- **The scenario writer** (spec 6.6) runs at the design's promotion commit, the latest when the design was amended. The command becomes `factory-run scenario-writer --brief <brief> --base <base> --milestone <milestone> --work <slug> --input scenarios/M1.md`.
- **The last round** (spec 6.5): at a `coordinator` gate, a Major left open takes a major decision's route at the factory's level ([decisions.md](decisions.md), Task 28), and a Blocker goes to the owner. At an `owner` gate, nothing changes.
- **Flaky** (spec 6.8): at a task, a test under `Flaky` is a deferred finding; at the merge gate, a decision and a line of the end-of-work message.

- [ ] **Step 1: Add the anchors.**
  - `LIFECYCLE` gains `guard-hits.md`, holding `scenario-in-base`, `report-text`, `at a promotion`, `at a scenario check` and `at a task's merge`.
  - design-phase.md and milestones.md each link `[guard-hits.md](guard-hits.md)`.
  - design-phase.md no longer holds `factory-guard --base-words work/<slug>`, and holds `factory-guard --words briefs/<slug>-design.md` and `the design's promotion commit`.
  - milestones.md no longer holds `factory-guard --base-words work/<slug>` or `so its findings may go as written`.
  - final-and-merge.md holds `factory-guard --base-words <main-branch>` and `Flaky`.

  Adjust the anchors of `the final review's prose fixes: base words at each summary…` to the new rule.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.** The `decisions.md` link is added in Task 28, and until then this step says "a major decision's route (SKILL.md, Rulings)".
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: one reference for guard hits, base words at the start and at merges, the intake's words, the scenario writer's base and the last round`.

### Task 22: Onboarding by the repo's size, the owner's own checkout, and the toolchain probe (spec 7.1, 7.2, 10, 6.3)

**Files:**
- Modify:
  - `references/onboarding.md`, `references/design-phase.md`, `references/briefs.md`, `references/milestones.md` (summary), `references/final-and-merge.md` (the gate's evidence), `references/learning.md`
  - `skills/factory-setup/SKILL.md` (step 7; "Uncommitted changes"; the line at 191)
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes the toolchain check (Task 19), `mainCheckout` (Task 4), and `--scope` (Task 17).

**What the prose says:**
- **onboarding.md:**
  - **The start:** no "leave this checkout as it is while runs go"; the readiness check at the start stays.
  - **The size** (R74) is stated in one line next to the scope's note: "this repo is small: no separate review of the survey; say if you want one".
    - **Small:** the survey and the baseline at once, and one revision that folds in the baseline, then the owner.
    - **Medium:** as today.
    - **Large:** the scope question, then medium's flow.
  - **The baseline brief** adds the toolchain check's report items: the baseline is the probe. The survey's revision puts the commands that work into the conventions draft.
  - **A scope set at setup** (`factory-init --scope`) is found in `factory.md`, and isn't asked again.
- **design-phase.md:** for a new project, a toolchain probe once the intake has settled the platform, before the first design:

  ```sh
  factory-run builder --brief briefs/<slug>-toolchain.md --base <main-branch> --work <slug>
  ```

  Its report is an input to the design and plan briefs. It runs again when the toolchain changes.
- **briefs.md:** `## The toolchain check` brief:
  - the platform and the toolchain, in your words
  - "check the toolchain": the smallest project of that toolchain in `$TMPDIR`, built and tested
  - the four outcomes
- **learning.md:**
  - A cache that must persist becomes a `sandbox.writable` proposal to the owner, shared by every later run. A per-run cache is preferred.
  - When the product runs only in a simulator the sandbox can't drive, the factory's design points the scenarios at what can run, through a small command-line harness the plan builds, or turns them off with the owner.
- **milestones.md and final-and-merge.md:** at each milestone summary and before a merge, ask the owner to run the `Host-only checks` at the head in their own terminal. Their answer, ledgered, is that check's evidence at the merge gate. Never run product code yourself.
- **The setup skill:**
  - step 7 and "Uncommitted changes" drop "leave this checkout as it is", and say edits there no longer fail a run, while a landing waits for a clean checkout
  - the line at 191 says the coordinator comes back to `CLAUDE.md` at onboarding, or in the first plan's first task

- [ ] **Step 1: Add the anchors.**
  - onboarding.md holds `this repo is small`, `200`, `2,000` and `check the toolchain`, and no longer `leave this checkout as it is`.
  - design-phase.md holds `briefs/<slug>-toolchain.md`.
  - briefs.md holds `## The toolchain check` and `refused by the sandbox`.
  - milestones.md and final-and-merge.md hold `Host-only checks`.
  - learning.md holds `sandbox.writable`.
  - The setup skill no longer holds `main-checkout-changed`, and holds `in the first plan`.

  Update `the setup skill has its trigger, its commands…`, which wanted `main-checkout-changed`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: onboarding sized by the repo, the owner's checkout left free, and a toolchain probe before the first design`.

---

## Milestone 6: Visibility and changing course

When this milestone is done, the owner can see usage per piece of work and in total, the records carry worker time, and the skill says how to stop a run, amend a design, drop a milestone, stop work and pause.

### Task 23: `factory-metrics --work`, `--milestone` and `--all` (spec 9.1)

**Files:**
- Modify: `src/metrics/cli.ts`, `README.md` (usage)
- Test: `test/metrics.test.ts`

**Interfaces:**
- Consumes `work` and `WORK_SLUG` (Task 4).
- `USAGE = "usage: factory-metrics --work <slug> | --milestone <id> | --all [--workspace <dir>]"`. Exactly one of the three is given. `MetricsArgs = { workspace?: string } & ({ milestone: string } | { work: string } | { all: true })`.
- `metricsLines`'s `total duration:` line becomes `worker time:`.
- `--work` prints the milestone lines, then one line per milestone in id order, `milestone <m>: <n> runs, <h>h<mm>m`, then `no milestone: <n> runs, <h>h<mm>m`.
- `--all` prints `<slug>: <n> runs, <h>h<mm>m, $<x.xx>` per work in slug order, then `unrecorded: …` for runs with no `work`.

- [ ] **Step 1: Write the failing tests:**
  - `--work counts a piece of work's runs by role, with a line per milestone and one for the rest`: with records of two works across `M1` and none, the output is exact.
  - Review Focus 4, `--all gives a line per piece of work, and counts older records as unrecorded`.
  - `exactly one of --work, --milestone and --all`: none or two exits 64, and `--work Bad-1` exits 64.
- [ ] **Step 2: Run** `node --test test/metrics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-metrics counts runs and worker time per piece of work, per milestone, or for all`.

### Task 24: Worker time in the records, changing course, and runs after a timeout or a stop (spec 9.1, 9.2, 5.1, 5.2, 8.1, 9.4)

**Files:**
- Create: `skills/factory-coordinator/references/changing-course.md`
- Modify:
  - `references/ledger.md` (the metrics header), `references/milestones.md` (Metrics), `references/final-and-merge.md` (the end-of-work message), `references/learning.md` (the cost table; "Always the owner")
  - `references/runs.md`, `references/onboarding.md` and `references/design-phase.md` (`--work` on every run)
  - `skills/factory-coordinator/SKILL.md` (a "Changing course" link)
- Test: `test/skills.test.ts`

**Interfaces:**
- Consumes `METRICS_HEADER` (Task 18), `--stop` and `--leftovers` (Task 7), and `factory-metrics --work` (Task 23).

**What the prose says:**
- **ledger.md:** the metrics header is `METRICS_HEADER`, and a light-lane row puts the slug in its first column.
- **final-and-merge.md, the end-of-work message:**
  - the work's total runs and worker time, from `factory-metrics --work <slug>`
  - what waits on the owner, from `factory-run --leftovers`
- **learning.md:**
  - the factory's design states a rough cost from R75's table, with the boards at `autonomous`
  - a raise of `timeout.minutes` is "Always the owner" (R94)
- **runs.md:**
  - **After a timeout:** read the end of the run's `log.jsonl` for the command it waited on. Start it again once as a continue run whose brief adds, in your words, what it waited on and not to run a never-ending command that way. A second timeout of the same task goes to the owner.
  - **`factory-run --stop <run-id>`:** the one way to stop a live run. Ledger `<run-id> stopped: <why>`, then close it as abandoned or replaced.
  - **`running past its time limit`** in the briefing: its runner is stuck. Stop it with `factory-run --stop`.
  - **A run that fails because its model isn't available** goes to the owner, with `models.fable: none`.
- **changing-course.md:** spec 9.2's five items:
  - a live run is stopped with `factory-run --stop <run-id>`
  - an amended design: the architect revises the promoted text; the design reviewer re-reviews in its scoped mode; it is promoted as `docs: <slug> design, amended`, with its `STATUS.md` line; the plan is amended the same way, and `factory-plan check` reads it again; every later milestone reviewer's brief says the amended text is the source of truth
  - a dropped milestone's files move to `scenarios-dropped/`, and its id is never used again
  - a stopped piece of work gets its `STATUS.md` `stopped` lines, a ledger entry and the end-of-work message, and its branch stays
  - pausing
- **Every `factory-run <role>` line** in the references' `sh` blocks carries `--work <slug>`, or `--work onboarding` for onboarding's.

- [ ] **Step 1: Add the anchors.**
  - `LIFECYCLE` gains `changing-course.md`, holding `factory-run --stop <run-id>`, `docs: <slug> design, amended`, `scenarios-dropped/`, `factory-plan check` and `stopped`.
  - ledger.md holds `METRICS_HEADER`, imported from the migration.
  - final-and-merge.md holds `factory-metrics --work <slug>` and `factory-run --leftovers`.
  - learning.md holds `timeout.minutes` and `4 runs, plus 2 per fix round`.
  - runs.md holds `log.jsonl`, `a second timeout`, `factory-run --stop <run-id>`, `running past its time limit` and `models.fable: none`.
  - A new test, `every factory-run of a role in the coordinator's references names its piece of work`: each `factory-run <role>` command in an `sh` block holds `--work`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: worker time in the metrics, a rough cost up front, and the steps for changing course`.

---

## Milestone 7: Levels of independence

When this milestone is done, the owner can open a window of another level for a scope or a time, a major decision at `autonomous` goes to a board of three or five seats whose votes a tool counts, and every decision is one line of the decision log.

### Task 25: A level for a scope or a time: the window (spec 13.3)

**Files:**
- Create: `src/config/window.ts`
- Modify: `src/config/resolve.ts` (`loadConfig`), `src/config/cli.ts` (`check` reports `bad-window`), `bin/factory-briefing`
- Test: `test/config.test.ts`, `test/briefing.test.ts`

**Interfaces:**
- Consumes `loadConfig`'s `now` (Task 3) and `LEVEL_ALIASES` (Task 2).
- Produces `WINDOW_FILE = "autonomy-window"`.
- Produces `interface Window { level: string; scope?: string; until?: Date; started: string; decision: string }`, and `readWindow(workspace: string, now: Date): { window?: Window; inForce: boolean; problem?: string }` (R77).
- A window in force sets `autonomy` with source `window`, before `fillGates`. A gate line still wins.
- The briefing reads the file in bash, after the workspace line:
  - in force: `Autonomy: <level> for M3 (since 14:00), then the factory's own level`, `for work <slug>`, or `until 18:00`
  - a time window past its end: `Autonomy window ended at 18:00: digest due`

- [ ] **Step 1: Write the failing tests:**
  - `test/config.test.ts`, `a window in force shows its level and gates @window; a gate line the project set still wins; a time window past its end is no longer in force`:
    - with `autonomy: major-decisions` and a project line `gates.design: owner`, a window `level: autonomous`, `scope: milestone M3` gives `autonomy` from `window`, `gates.merge` from `autonomy:autonomous@window`, and `gates.design` `owner` from `project`
    - `until:` an hour ago gives `major-decisions` from `project`
    - a malformed window is ignored by `get`, and `check` prints `bad-window: autonomy-window:2`
  - `test/briefing.test.ts`: the three lines, for a scope window, a time window in force, and one ended.
- [ ] **Step 2: Run** `node --test test/config.test.ts test/briefing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: an autonomy window sets the level for a milestone, a piece of work or a time, and the briefing shows it`.

### Task 26: The board's three seats (spec 13.4)

**Files:**
- Create: `roles/board-product.md`, `roles/board-architecture.md`, `roles/board-risk.md`
- Modify: `src/config/resolve.ts` (`ROLES`), `defaults/factory.md` (the role lines, and the prose), `test/dry-run.test.ts` (`TABLE`)
- Test: `test/roles.test.ts`, `test/config.test.ts`, `test/dry-run.test.ts`

**Interfaces:**
- Each role file's frontmatter is `kind: reviewer`, `clearance: hidden`, `commits: false`.
- The defaults' role lines: `roles.board-product.model: opus`, `roles.board-architecture.model: fable` and `roles.board-risk.model: fable`, each with `.enabled: true` and `.effort: xhigh`.
- The report form, the same in all three:
  - `STATUS:`, then `## Options added` (`none`, or each with its label)
  - `## Position`, in the seat's own angle
  - `## Vote`, one label
  - `## Undo ranking`, every label ranked from 1, easiest to undo
  - `## What would change my mind`
  - in round 2, `## Final vote` in place of `## Vote`
- A brief that says "this is round 2" gives every round-1 report as an input.

**What the prose says:**
- **The angle:**
  - `board-product`: what the owner wants for the product, from the intake, the design and `preferences.md`
  - `board-architecture`: the architecture, and how easy the decision is to undo
  - `board-risk`: security, data and cost
- **One shared paragraph** on ranking by how easy each option is to undo, word for word in all three files. Hidden roles may share wording.
- Each judges and never implements. None names another hidden role.

- [ ] **Step 1: Add the tests.**
  - `test/roles.test.ts`, `the board's seats: hidden reviewers with one report form and one undo paragraph`: each holds `## Undo ranking`, `## Vote`, `## Final vote` and `this is round 2`, and the three share the paragraph. `no hidden prompt names another hidden role` covers them.
  - `test/config.test.ts`, `with models.fable: none, every seat resolves to Opus at xhigh`.
  - `TABLE` gains the three roles.
- [ ] **Step 2: Run** `node --test test/roles.test.ts test/config.test.ts test/dry-run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** the three files and the defaults' lines. Their prose shares no 10-word run with any open role file (Task 19's test).
- [ ] **Step 4: Run** `node --test test/roles.test.ts test/dry-run.test.ts && npm test`. Expected: PASS: every open prompt still passes `prompt-leak`.
- [ ] **Step 5: Commit.** Message: `feat: the decision board's three hidden seats: product, architecture and risk`.

### Task 27: `factory-tally`, the board's count (spec 13.4)

**Files:**
- Create: `src/board/tally.ts`, `src/board/cli.ts`, `bin/factory-tally`, `test/tally.test.ts`
- Modify: `src/init/permissions.ts` (`coordinatorRules` gains `factory-tally` after `factory-plan`), `README.md` (usage), `test/skills.test.ts` (`PARSERS`; `SAMPLES` gains `decision-id: "D0001"`)

**Interfaces:**
- Produces:

  ```ts
  export interface Seat { run: string; role: string; round1: string; round2?: string; undo: Map<string, number> }
  export interface Question { finding?: string; options: string[]; seats: Seat[] }
  export type Outcome = { winner: string; votes: number[]; dissent: string[] } | { paused: true; why: "tie" };
  export function readTally(text: string): Question[]; // throws tally-format (65), R79's form
  export function tally(q: Question): Outcome;
  ```

  `tally`'s rules, in order:
  1. A unanimous round 1 with no round 2 decides.
  2. Otherwise each seat's final vote is its round 2, which every seat must have.
  3. A majority of the final votes wins, and its dissent is the seats that voted otherwise.
  4. Without one, only the options tied for the most votes are candidates. The lowest sum of the `board-architecture` seats' undo ranks wins.
  5. A tie there too is paused.

  `readTally` needs 3 or 5 seats, and every option ranked by every seat.
- `USAGE = "usage: factory-tally <tally-file>"`. It prints, per question, `[<finding>: ]result: <label> — votes <a>–<b>[–<c>…], dissent: <roles>|none`, or `[<finding>: ]result: paused (tie)`, and exits 0.

- [ ] **Step 1: Write the failing tests** in `test/tally.test.ts`:
  - `a unanimous first round decides`: `result: B — votes 3, dissent: none`.
  - `a majority of final votes wins, with its dissent`: `votes 2–1, dissent: board-risk`.
  - `with no majority, only the tied options are candidates, and the lowest sum of the architecture seats' undo ranks wins`: five seats voting A, A, B, B, C. The two architecture seats rank A at 2+2 and B at 1+2, so B wins, although C ranks 1+1.
  - `a tie there too pauses the decision`.
  - `a malformed table is tally-format`: four seats, a missing rank, or prose in a cell.
- [ ] **Step 2: Run** `node --test test/tally.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-tally counts a decision board's votes and breaks a tie by the architecture seats' undo ranks`.

### Task 28: Decisions: the levels, what makes one major, the board's steps, the log and the digest (spec 13.1, 13.2, 13.4, 13.5, 13.6)

**Files:**
- Create: `skills/factory-coordinator/references/decisions.md`
- Modify: `skills/factory-coordinator/SKILL.md` ("Rulings" becomes "Decisions"; the floor's direction), `references/ledger.md` (the line form; `reviews/decisions/`; `tally.md`)
- Test: `test/skills.test.ts` (`RULING_FORMAT` becomes `DECISION_FORMAT`)

**Interfaces:**
- Consumes the windows (Task 25), the seats (Task 26), `factory-tally` (Task 27), and `--work`.

**What the prose says:**
- **decisions.md:**
  - **The three levels** (spec 13.1's table). A minor decision at `all-decisions` is shown at once, with what was chosen and over what. A reversed one is a new decision that `replaces D<NNNN>`.
  - **What makes a decision major:** spec 13.2's six criteria. "When unsure, it is major." Write the cost if wrong first. Spec 13.2's overrides list sets out what is major and what is minor, and `gates.scenarios` and `gates.merge` at `autonomous` stay the coordinator's.
  - **Windows** (spec 13.3), in R77's file. Opening one toward less involvement is the owner's alone. When one opens, name in one line any gate the project sets itself, which still holds. Read the level before every decision and every gate. A scope window ends at the milestone's summary or the end-of-work message, with the file removed. A decision in progress at the end follows spec 13.3.
  - **The board** (spec 13.4):
    - when it is used, and what it never takes
    - its seats and size: `factory-config get board.size`
    - the brief in `briefs/decision-<decision-id>.md`
    - round 1, every seat at once within `parallel.checks`
    - round 2, only when round 1 isn't unanimous, with `briefs/decision-<decision-id>-r2.md` and the round-1 reports as inputs
    - filing each report as soon as its run ends, as `reviews/decisions/D<NNNN>/<run-id>-<role>.md`
    - writing `tally.md` (R79), then `factory-tally reviews/decisions/<decision-id>/tally.md`, whose lines are appended to the file
    - a paused tie, or a seat that can't finish, goes to the owner
  - **Direction and the floor** (spec 13.6): at `autonomous`, a change of direction is asked in spec 6.7's form, while the work that doesn't depend on it goes on. A board never takes a floor item.
  - **The owner's own decisions are logged too:** their answers to questions, the windows they open, and their yes on a floor item.
  - **The digest** (R76): at a window's end and in the end-of-work message.
  - **Reopening** a decision by its id.
- **SKILL.md:** a `## Decisions` section in place of `## Rulings`, holding `DECISION_FORMAT`, its example, the classes and who decides, and a link to [decisions.md](references/decisions.md). The floor's direction line holds at every level. The lifecycle references list gains decisions.md.
- **ledger.md:**
  - `rulings.md`'s line form becomes `DECISION_FORMAT`, with a board's ending.
  - The `[base words]` decisions take the new form, as minor coordinator decisions.
  - Older `Ruling:` lines stay, read as unclassified.
  - The step's ledger entry names its decisions' ids.
  - `reviews/decisions/<id>/` holds each seat's report and `tally.md`.

- [ ] **Step 1: Add the anchors.**
  - `DECISION_FORMAT = "- <date> [<context>] D<NNNN> <class> <who>: <what> — <why> — <cost if wrong>"`. SKILL.md and ledger.md hold it.
  - `LIFECYCLE` gains `decisions.md`, holding:
    - `all-decisions`, `major-decisions`, `When unsure, it is major`
    - `autonomy-window`, `factory-config get board.size`
    - `briefs/decision-<decision-id>.md`, `reviews/decisions/<decision-id>/`, `factory-tally reviews/decisions/<decision-id>/tally.md`
    - `replaces D<NNNN>`, `grep -E ' D[0-9]{4} major ' ledger/rulings.md`
  - SKILL.md holds `## Decisions`, and no longer `## Rulings`.
  - ledger.md holds `— votes 2–1, dissent: board-risk` and `tally.md`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.** The `decisions.md` link in design-phase.md (Task 21's last round) goes in now.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: decisions: three levels, one definition of major, windows, a board at autonomous, and a log with ids`.

### Task 29: The board and the levels through the rest of the references (spec 13.1, 13.4, 13.5, 13.7)

**Files:**
- Modify:
  - `references/briefs.md` (`## The decision board`), `references/runs.md` (the board's command lines)
  - `references/learning.md` (the level names; "Always the owner"; the boards' cost)
  - `references/design-phase.md` (`gates.intent` at `autonomous`), `references/milestones.md` (the summary lists decisions; a window's end)
  - `references/final-and-merge.md` (the end-of-work message's "Decisions" and the digest)
- Test: `test/skills.test.ts`

**What the prose says:**
- **briefs.md:** the board's brief is the decision's id, the question, two to four options each with its cost if wrong, the major criteria it meets, the context as paths in the repo, and your leaning with its reason. The inputs are the one current proposal file, the filed reports concerned, and `preferences.md`.
- **runs.md:**

  ```sh
  factory-run board-product --brief briefs/decision-<decision-id>.md --base work/<slug> --work <slug> --input preferences.md
  factory-run board-risk --brief briefs/decision-<decision-id>.md --base work/<slug> --work <slug> --model opus --effort xhigh --input preferences.md
  ```

  The second form is seats 4 and 5. Within a milestone, every seat's run adds `--milestone <milestone>`. "Inputs, by role" gains the seats.
- **learning.md:**
  - `guided` and `balanced` become the new names.
  - "Always the owner" gains a window toward less involvement and a change of `board.size` (R94).
  - The factory's design adds the boards to its rough cost at `autonomous`.
- **design-phase.md:** at `autonomous`, `gates.intent: decide` answers what the design, the intake and `preferences.md` answer. A major question goes to the board, and a question about direction waits for the owner.
- **milestones.md:** the summary lists the decisions made since the last one. A scope window on that milestone ends there, with its digest.
- **final-and-merge.md:** "Rulings I made" becomes "Decisions", with the digest first: R76's lines.

- [ ] **Step 1: Add the anchors.**
  - briefs.md holds `## The decision board`.
  - runs.md holds both command lines.
  - learning.md holds `all-decisions`, `board.size`, and no longer `at \`guided\``.
  - design-phase.md holds `goes to the board`.
  - final-and-merge.md holds `The rest: grep -E ' D[0-9]{4} ' ledger/rulings.md`.

  Update the end-of-work and learning anchors that named rulings or the old levels.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.** `preferences.md` as a seat's input is allowed: hidden roles may be given workspace material.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the board's brief and runs, the new level names, and the digest in the end-of-work message`.

---

## Milestone 9: Narrow tools for a branch and a landing (added 2026-11-27 at the owner's request)

When this milestone is done, an unattended coordinator creates a work branch, lands it onto the main branch and, at `autonomous`, pushes the main branch to a private `push.remote` and deploys it locally with commands the owner approved, through four factory tools, each of which builds its one exact git command itself, so no git prefix rule (which git's options can widen) is needed. They are built after Task 27's fix and before Task 29, so Tasks 29–31 use them; the release stays Task 32, last.

Why: Task 16's security rulings (S1–S15, the SDD ledger) removed the `git -C <integration> switch -c` and `git -C <repo> merge --ff-only` prefixes, because `--no-create`, `-C`, `--no-ff`, `--autostash` or a free ref widen them (reproduced). The owner chose to restore unattended branch creation and landing by narrow tools ("Add to 0.2.0 now"). Branch deletes and `git log|diff|show` keep asking.

### Task 33: `factory-branch <slug>`

**Files:**
- Create: `src/branch/cli.ts` (or a shared `src/land/` module with Task 34), `bin/factory-branch`, `test/branch.test.ts`
- Modify: `src/init/permissions.ts` (`coordinatorRules` gains `factory-branch`, after `factory-tally`), the skill's `sh` blocks that create `work/<slug>` (design-phase.md, small-work.md, onboarding.md, changing-course.md as they hold it), `test/skills.test.ts` (`PARSERS`; `OWNER_ASKS` loses the `switch -c` forms), `README.md` (usage and the permission-mode paragraph)

**Interfaces:**
- `USAGE = "usage: factory-branch <slug> [--workspace <dir>]"`. One positional, the slug, checked against `WORK_SLUG`; nothing else reaches git.
- It loads the config, runs `checkRegistered` on the path `loadConfig` resolved, and `useRecordedRepo` (the recorded repo only). The integration worktree is `<worktreesRoot>/<project>/integration`; it refuses (65) `no-integration` when that isn't a worktree of the recorded repo (compare `git rev-parse --git-common-dir`, with `-c core.fsmonitor=false`), `integration-dirty` when it has changes, and `branch-exists` when `work/<slug>` exists.
- It runs exactly `git -C <I> -c core.hooksPath=<repoHooks(repo)> -c core.fsmonitor=false switch -c work/<slug> refs/heads/<main-branch>` (the `--` forms git needs, no other option), and prints `work/<slug>: created from <main-branch> at <sha7>`, exit 0. A git failure is 70.

- [ ] **Step 1: Write the failing tests:** a slug creates the branch at the main branch's head and switches the integration worktree to it; `Bad-1`, a second positional, `--force` or `-C` exits 64 and runs no git; an existing branch, a dirty integration worktree and an unregistered workspace each refuse with nothing changed; a tracked hooks folder (`core.hooksPath` into the work tree) runs no hook.
- [ ] **Step 2: Run** `node --test test/branch.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, with its shim in Task 17's form.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat: factory-branch creates work/<slug> from the main branch, as the one git command it builds`.

### Task 34: `factory-land <slug>`

**Files:**
- Create: `src/land/cli.ts`, `bin/factory-land`, `test/land.test.ts`
- Modify: `src/init/permissions.ts` (`coordinatorRules` gains `factory-land`), final-and-merge.md and small-work.md (the landing step), onboarding.md (its landing), `test/skills.test.ts` (`PARSERS`; `OWNER_ASKS` loses the `merge --ff-only` form), `README.md`

**Interfaces:**
- `USAGE = "usage: factory-land <slug> [--workspace <dir>]"`. One positional, checked against `WORK_SLUG`.
- It loads the config, `checkRegistered`, `useRecordedRepo`. It refuses (65), in this order, writing nothing:
  - `run-live` while any run may be live (`runMayLive`, as `factory-upgrade` does): a landing changes the main checkout, with no run going (spec 7.1)
  - `not-on-main` when the main checkout's `symbolic-ref` isn't `refs/heads/<main-branch>`
  - `checkout-dirty` when `git status --porcelain --untracked-files=all` (with `-c core.fsmonitor=false`) prints anything
  - `no-branch` when `refs/heads/work/<slug>` is missing
  - `not-fast-forward` when the main branch isn't an ancestor of `work/<slug>`
  - `guard-hit` when the guard's range scan of `<main-branch>..work/<slug>` finds anything (the merge gate's own check, run in-process through the guard's API)
- It then runs exactly `git -C <R> -c core.hooksPath=<repoHooks(repo)> -c core.fsmonitor=false merge --ff-only --no-edit --no-autostash refs/heads/work/<slug>` and prints `work/<slug>: landed on <main-branch>, <old7>..<new7>`, exit 0. A git failure is 70.
- It decides nothing about the gate: the coordinator's merge-gate steps (final review, suite run, owner or ruling) still come first, as final-and-merge.md says; the tool only makes the landing itself narrow.

- [ ] **Step 1: Write the failing tests:** a clean landing fast-forwards the main branch to `work/<slug>`; each refusal above, with the main checkout byte-for-byte unchanged (an untracked file and a staged change each count as dirty; a diverged main is `not-fast-forward`; a planted scenario value on the work branch is `guard-hit`); extra arguments exit 64; an unregistered workspace refuses; a tracked hooks folder runs no hook; the owner's uncommitted edit is never stashed.
- [ ] **Step 2: Run** `node --test test/land.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, with its shim in Task 17's form.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat: factory-land fast-forwards the main branch to work/<slug>, after its own checks, as the one git command it builds`.


### Task 35: `factory-push` (added 2026-11-27: "in autonomous pushing to main and remote should also happen without me")

**Files:**
- Create: `src/push/cli.ts` (or beside Task 34's module), `bin/factory-push`, `test/push.test.ts`
- Modify: `src/init/permissions.ts` (`coordinatorRules` gains `factory-push`), final-and-merge.md's push step and learning.md's factory design (propose `push.remote` once), `test/skills.test.ts` (`PARSERS`; `OWNER_ASKS` keeps `git push`, which the coordinator no longer types), `README.md` (the autonomy paragraph and usage), `defaults/factory.md` (`push.remote`'s line)

**Interfaces:**
- `USAGE = "usage: factory-push [--workspace <dir>]"`. No positional and no other option: what it pushes is fixed.
- It loads the config, `checkRegistered`, `useRecordedRepo`. It refuses (65), writing nothing:
  - `no-push-remote` when `push.remote` is empty or absent (every push then goes to the owner, as today)
  - `no-such-remote` when the recorded repo has no remote of that name (`git -C <R> config --get remote.<name>.url`, read only; the URL is never taken from `factory.md`, and is never printed)
  - `not-on-main` / `checkout-dirty` as Task 34 checks them
  - `run-live` as Task 34
- It runs exactly `git -C <R> -c core.hooksPath=<repoHooks(repo)> -c core.fsmonitor=false push --no-force-with-lease --no-follow-tags <remote> refs/heads/<main-branch>:refs/heads/<main-branch>` (never `--force`, a `+` refspec, `--tags`, `--mirror`, `--delete` or another ref). A rejected non-fast-forward push is reported as `push-rejected` (65): the owner's, since resolving it would mean a force-push or a merge they didn't see. A transport failure is 70. On success it prints `<main-branch> pushed to <remote>: <sha7>`.
- **Private remotes only, unprompted** (the owner, 2026-11-27: only "pushing to a public remote repo" needs permission; "Check + record"). The owner's profile holds `push.private-remotes`, a list of remote URLs the owner confirmed private (the profile is the owner's; the coordinator can't edit it without a prompt). `factory-push` reads the remote's URL from the recorded repo's config and refuses `public-remote` (65) unless the URL is on that list; when `gh` is on the `PATH` and the URL is a GitHub one, it also runs `gh repo view <owner/name> --json visibility` and refuses `public-remote` unless it says `PRIVATE` (a repo that turned public asks again). A `gh` failure refuses `visibility-unknown` (65). The URL is never printed or logged; refusals name the remote only.
- **When the coordinator runs it** (final-and-merge.md): after a landing, when `push.remote` names a remote and the merge gate is the coordinator's (the `autonomous` level, or a window at it) — without asking. A `public-remote` or `visibility-unknown` refusal goes to the owner, who pushes or approves the push themselves. At `all-decisions` and `major-decisions`, the push follows the merge gate: it goes to the owner with the landing. A force-push, another branch, a tag, a release or a publish stays the floor at every level.
- **The factory design** (learning.md): when the repo has a remote, the coordinator proposes `push.remote: <that remote>` once, with one line on what it means, checks its visibility (`gh repo view … --json visibility` when available), and asks the owner to confirm it and, for a private one, to add its URL to `push.private-remotes` in their profile (the coordinator proposes the line; the owner's yes to the prompt is the approval). `push.private-remotes` joins `PROFILE_ONLY` in resolve.ts, as `sandbox.writable` did (S14).

- [ ] **Step 1: Write the failing tests:** with a bare repo as the remote and its URL on a test profile's `push.private-remotes`, a landed main is pushed and the remote's main equals it; a URL not on the list is `public-remote`; a stand-in `gh` on the PATH that prints `PUBLIC` is `public-remote`, and one that fails is `visibility-unknown`; each refusal above with the remote unchanged; a diverged remote main gives `push-rejected` and the remote unchanged; any argument exits 64; a `push.remote` naming no configured remote refuses; the remote's URL never appears in stdout or stderr; a tracked hooks folder runs no `pre-push` hook from the work tree.
- [ ] **Step 2: Run** `node --test test/push.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, with its shim in Task 17's form.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat: factory-push pushes the main branch, and nothing else, to the one remote push.remote names`.

### Task 36: `factory-deploy`, a local deploy of approved commands (added 2026-11-27: "autonomous should be able to … deploy it locally"; the owner chose "Approved commands")

**Files:**
- Create: `src/deploy/cli.ts`, `bin/factory-deploy`, `test/deploy.test.ts`
- Modify: `src/init/permissions.ts` (`coordinatorRules` gains `factory-deploy`), `src/config/resolve.ts` (`deploy.local.approved`, profile-only), `roles/architect.md` (the repo's `CLAUDE.md` may hold `## Local deploy`), final-and-merge.md (a local deploy after a landing, at `autonomous`), learning.md (proposing approval), `README.md`, `defaults/factory.md`

**Interfaces:**
- **The commands** are the fenced `sh` block under `## Local deploy` in the repo's `CLAUDE.md` at the main branch's head (read with `git cat-file blob`, lazy fetch off, as 0001 reads it), one command per line. A plan task writes and keeps that section, as it does the build and test commands.
- **The approval** is the owner's: the profile's `deploy.local.approved` lists `<project>:<sha256 of the block's exact text>`. The coordinator proposes the line with the block shown in full; the owner's yes to the profile edit's prompt is the approval. A changed block has a new hash and comes back to the owner once.
- `USAGE = "usage: factory-deploy [--workspace <dir>]"`. It loads the config, `checkRegistered`, `useRecordedRepo`, and refuses (65), running nothing:
  - `no-local-deploy` when the section or its block is missing or empty
  - `deploy-unapproved` when the block's hash isn't approved for this project (it prints the block, so the owner sees exactly what would run)
  - `not-on-main` / `checkout-dirty` / `run-live` as `factory-land` checks them
- **Running:** each line runs in order through `/bin/sh -c`, in the main checkout, with the owner's environment minus the factory's own variables, each with a cap (`deploy.timeout-minutes`, default 10); a line that fails or passes its cap stops the deploy (exit 1, naming the line's number). A command that must keep running (a server) starts itself detached (`docker compose up -d`, a LaunchAgent); the section says so. Output goes to `<workspace>/runs/deploy-<YYYYMMDD-HHMM>.log` (git-ignored), never into the ledger; the ledger gets the line numbers, exits and durations only.
- **When the coordinator runs it** (final-and-merge.md): after a landing, at `autonomous` (or a window at it), when the project has an approved block — without asking. A refusal goes to the owner. A deploy to production or anything public stays the floor at every level: the section is for this Mac only, and the architect's and design reviewer's prompts say a public or production target never goes in it.

- [ ] **Step 1: Write the failing tests:** an approved block runs each line in the main checkout, in order, and logs to the run folder; a changed block is `deploy-unapproved` and runs nothing; a failing line stops the rest, exit 1; a line past its cap is stopped; each refusal above runs nothing; any argument exits 64; an approval in `factory.md` (not the profile) is `bad-config`.
- [ ] **Step 2: Run** `node --test test/deploy.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, with its shim in Task 17's form.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat: factory-deploy runs the local deploy commands the owner approved, after a landing, and nothing else`.

### Task 37: The owner's model rule as the factory's defaults (added 2026-11-27: "also make these as default for the software factory plugin")

The owner's rule (2026-11-27): "Implementers=Sonnet/high / code Rwviewers=Opus Xhigh / design and plan=Opus xhigh / Review of technical design and security review = Fable high / testers = Opus medium".

**Files:**
- Modify: `defaults/factory.md` (the role lines and the keys' prose, which says "nothing smaller, ever"), `src/config/resolve.ts` (the model floor), `src/run/setup.ts` or wherever `--model` is checked, `templates/profile.md` (its commented examples), `README.md` (the models paragraph and the requirements), `docs/verified-cli.md` only if a probed fact changes (none expected)
- Test: `test/config.test.ts`, `test/run.test.ts`, `test/dry-run.test.ts` (`TABLE`), `test/init.test.ts` if it pins a default

**The defaults, by role:**

| Role | Model | Effort |
|---|---|---|
| `builder`, `stand-in-builder` | `sonnet` | `high` |
| `architect` | `opus` | `xhigh` |
| `task-reviewer`, `final-reviewer` | `opus` | `xhigh` |
| `design-reviewer`, `design-checker`, `architecture-reviewer` | `fable` | `high` |
| `security-reviewer` | `fable` | `high` |
| `verifier`, `scenario-writer` | `opus` | `medium` |
| `board-product` / `board-architecture`, `board-risk` | unchanged (13.4): `opus` / `fable`, `xhigh` |

**The floor:** a model is `sonnet`, `opus`, `fable`, or a full `claude-sonnet-*`, `claude-opus-*` or `claude-fable-*` name. Anything else (Haiku included) is `bad-value` from any layer and refused for `--model`. Fable still never implements (`fable-implements`). `models.fable: none` still turns every Fable role into `opus` at the same effort. Nothing lowers a model on its own: a layer's line or `--model` is the only way, as today.

- [ ] **Step 1: Write the failing tests:** `factory-config get roles.<r>.model` and `.effort` give the table's values from `defaults` for every role; `roles.builder.model: sonnet` and `claude-sonnet-5-5` pass `check`; `roles.builder.model: haiku` and `claude-haiku-5-5` are `bad-value`; `factory-run builder --model sonnet --dry-run` exits 0 and `--model haiku` exits 64 or 65 as the floor refuses today; `models.fable: none` turns `design-reviewer` into `opus` at `high`; the dry-run `TABLE` holds the new models and efforts.
- [ ] **Step 2: Run** `node --test test/config.test.ts test/run.test.ts test/dry-run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The defaults' prose names the owner's rule in a line, and that any layer may change a role's model within the floor.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat: the factory's default models follow the owner's rule — Sonnet builds, Opus writes designs and reviews code, Fable reviews designs and security, Opus tests`.

## Milestone 8: Trials, documents and the release

When this milestone is done, the trial kit checks the whole lifecycle on an installed release, the README and the changelog describe 0.2.0, and 0.2.0 is released locally.

### Task 30: The trials (spec 11, 13.7)

**Files:**
- Modify: `test/trial/check-trial.ts`, `trial/runbook.md`, `trial/onboarding/runbook.md`
- Create: `trial/small-change.md`
- Test: `test/check-trial.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes `pluginVersion`, the `work` field, and R76's decision line regex.
- `CHECKS` gains `plugin-recorded`, `toolchain-probed` and `light-lane` (R88). `rulings` accepts `RULING` or `DECISION`.

**What the runbook says:**
- **trial/runbook.md:**
  - The `## The re-trial` section goes. Steps 1 to 9 run at `size: small`, on 0.2.0.
  - **Before you start:**
    - install the release
    - `claude plugin list --json` shows its `version` and `installPath` (Q16)
    - set `SF=<installPath>`
    - `diff -r -x .git -x node_modules "$SF" <checkout at software-factory--v<v>>` prints nothing
  - **Every check** runs from `"$SF"/bin/` and `node "$SF"/test/trial/check-trial.ts`, never from the checkout. The superpowers `installPath` check goes.
  - **After the merge:** paste [small-change.md](small-change.md), "fix the unit label", through the light lane: about five more runs.
  - **Step 8** expects the three new checks met.
- **trial/small-change.md:** the change in the owner's words.
- **trial/onboarding/runbook.md:**
  - At the size note, ask for the survey review.
  - In step 2, during a builder run, edit a scratch file in the checkout. The run doesn't fail, and the landing waits until the checkout is clean.

- [ ] **Step 1: Write the failing tests** in `test/check-trial.test.ts`:
  - `plugin-recorded is met when every run names this copy's version, and names the runs that don't`: Review Focus 4 gives `r0002: plugin unrecorded`.
  - `toolchain-probed needs a builder run whose brief says check the toolchain`.
  - `light-lane is met by a merged slug whose runs hold a change-note architect and none of the design or milestone checks`: unmet with a `design-reviewer` run of that work, and unmet when `work/<slug>` isn't merged.
  - `rulings reads the old and the new line form`.

  And in `test/skills.test.ts`: trial/runbook.md holds `"$SF"/bin/`, `diff -r -x .git -x node_modules`, `claude plugin list --json` and `small-change.md`, and no longer `## The re-trial` or `~/repos/software-factory/bin/`. trial/onboarding/runbook.md holds `scratch file`.
- [ ] **Step 2: Run** `node --test test/check-trial.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement and write.** Every `factory-*` command in the runbooks parses.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the trial runs the whole lifecycle on an installed release, with checks for the version, the toolchain probe and the light lane`.

### Task 31: The README, the design's pointer and the changelog (spec 3.3, 3.6, 5.5, 8, 9.3, 10, 12.4, 13.5, 14)

**Files:**
- Modify: `README.md`, `docs/design/design.md` (§15), `CHANGELOG.md` (`## Unreleased`)
- Test: `test/skills.test.ts`

**What the prose says:**
- **README:**
  - **Requirements:**
    - Opus for every role, and Fable for the four reviewers and two seats, unless the profile says `models.fable: none` (spec 8.1)
    - the workers' `auto` permission mode, which the account must offer
    - the coordinator in `acceptEdits`, with the plugin's allow rules, and a push always asks (or Q18's fallback)
  - **Updating:** spec 3.3's four steps, with Q16's check and Q17's answer: no run live, then update, then restart every coordinator session, then the briefing's upgrade line. Going back is `git revert` of the upgrade commit and the older version reinstalled.
  - **How it works:**
    - the process-listing sentence says what holds (spec 5.5)
    - the light lane and the levels
    - the decision log, with `grep -E ' D[0-9]{4} major ' ledger/rulings.md` and `grep -E ' D[0-9]{4} [a-z]+ board:' ledger/rulings.md`
  - **Configuration:** `timeout.minutes`, `models.fable`, `intake.default-size`, `board.size`, the windows, the renamed levels, and `sandbox.writable` for caches (spec 10), shared by every run.
  - **"Stopping, pausing and removing":** spec 9.3's list, each with its command, every one the owner's to run.
- **design.md §15:** an item 10, one line pointing to `2026-11-26-review-fixes-and-versioning.md` and its section 14.
- **CHANGELOG, `## Unreleased`:** one bullet each for:
  - versions and `factory-upgrade`, the time cap and `--stop`, the guard's base rule and `--words`, `factory-plan`, the light lane, the owner's checkout, onboarding by size, `--scope`, the permissions, the tool checks, `models.fable`, metrics per work, changing course, the toolchain probe, and the levels, board and decision log
  - an **Upgrade** line drafted from 0001's notes: what the upgrade does, and that `fix-rounds.cap` at `size: small` falls from 5 to 3, which checks less

- [ ] **Step 1: Add the anchors** in `the README, the changelog and the design say what 0.2.0 adds`:
  - the README holds `## Stopping, pausing and removing`, `models.fable: none`, `acceptEdits`, `factory-upgrade --dry-run`, `git revert`, `timeout.minutes`, `sandbox.writable`, `git -C <repo> worktree prune` and `grep -E ' D[0-9]{4} major '`
  - the changelog's Unreleased holds `**Upgrade**` and `fix-rounds.cap`
  - design.md holds `2026-11-26-review-fixes-and-versioning.md`
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the README, the changelog and the design describe 0.2.0`.

### Task 32: Release 0.2.0 (spec 3.3, 3.9)

Run this task only once the whole-branch review has passed (spec 3.9). It runs the real `claude` once, for `claude plugin tag .`, and pushes nothing: pushing the commit or the tag is the owner's.

**Files:**
- Modify: `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `package.json`, `package-lock.json`, `CHANGELOG.md`, `README.md` (Status)

- [ ] **Step 1: Set the version** in the five fields: `npm version 0.2.0 --no-git-tag-version` for the two package files, and the two manifests by hand.
- [ ] **Step 2: The changelog:** `## Unreleased` becomes `## 0.2.0 (<today, YYYY-MM-DD>)`, and its entry starts with the **Upgrade** line.
- [ ] **Step 3: The README's Status line:** `Version 0.2.0.` It names which trials have run on which version, and how far each got: the first trial on 0.1.0 stopped before the first builder; the re-trial and the onboarding trial are to run on 0.2.0.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS, the five-fields test included.
- [ ] **Step 5: Commit, then tag locally:**

  ```sh
  git add .claude-plugin/plugin.json .claude-plugin/marketplace.json package.json package-lock.json CHANGELOG.md README.md
  git commit -m "release: 0.2.0"
  claude plugin tag .
  git tag -l 'software-factory--v*'
  ```

  Expected: the tag `software-factory--v0.2.0`, at the release commit. If Q20 says `claude plugin tag` needs something else, do that first. If the subcommand is missing, run `git tag software-factory--v0.2.0` instead. Never push.

---

## Spec coverage

| Spec section | Findings | Tasks |
|---|---|---|
| 3.1 the version scheme, every install a release | A3, B7 | 13, 32 (R55) |
| 3.2 the five fields, the changelog, the Status line | B7 | 8, 13, 32 |
| 3.3 releasing; moving to a new version | A3 | 1 (Q16, Q17, Q20), 13, 31, 32 |
| 3.4 `factory-version`, `run.json`'s `plugin`, the briefing's version, the ledger | C5 (version) | 4, 8, 14, 15 |
| 3.5 detecting a mismatch | | 14, 18 (R56–R58) |
| 3.6 `factory-upgrade` | | 15 (R59–R61) |
| 3.7 the product repo | | 15 (repo notes), 18 |
| 3.8 migration 0001, steps 1–7 (template copies, the level rename) | | 2, 16, 18 (R86, R87) |
| 3.9 0.2.0 | B7 | 32 |
| 4.1 a report's quotes of its own base | A1 | 10 (R68) |
| 4.2 ordinary words; `--words`; `milestones.md:45` | A4 | 11, 21 (R70) |
| 5.1 the time cap, after a timeout, `CI=true`, ages, the check-in | A2 | 3, 5, 6, 8, 19, 24 (R65, R85) |
| 5.2 `factory-run --stop` | A2, B9 | 7, 24 (R66) |
| 5.3 the lease | B12 | 1 (Q19), 9 (R64) |
| 5.4 Fable never implements | B11 | 2 (R81) |
| 5.5 process listings; the profile by file | C4 | 5, 31 |
| 6.1 the light lane; the size per piece of work | B3; gold plating (full intake) | 3, 19, 20 (R72, R73) |
| 6.2 `fix-rounds.cap` by size | C5 | 3 (R82) |
| 6.3 a new repo's `CLAUDE.md` | B2 | 19, 22 |
| 6.4 `factory-plan`; numbering | A5 | 12, 19 (R71) |
| 6.5 the last round; "at most" | C2 | 19, 21, 28 |
| 6.6 the scenario writer's base | C3 | 21 |
| 6.7 questions to the owner | C5 | 20 |
| 6.8 a test that fails once | C5 | 19, 21 |
| 7.1 the owner's main checkout | B4 | 4, 22 (R84) |
| 7.2 onboarding in proportion | gold plating (one size) | 22 (R74) |
| 7.3 a monorepo's folder | B10 | 17 |
| 7.4 a stale current-system document | C5 | 20 |
| 8.1 models | B5 | 2, 24, 31 (R80) |
| 8.2 permissions | B5 | 1 (Q18), 16, 18, 31 (R62, R63) |
| 8.3 versions | B5 | 17, 31 (R89, R90) |
| 9.1 usage | B8 | 4, 23, 24 (R75) |
| 9.2 changing course | B9 | 24 (R92) |
| 9.3 stopping, pausing and removing | B6 | 31 |
| 9.4 leftovers | C5 | 7, 24 (R67) |
| 10 the toolchain | C1 | 5, 19, 22, 31 (R93) |
| 11 the trials | B1, A3 | 30, 32 (R88) |
| 12.1 base words at the start and at merges | gold plating (base words) | 21 |
| 12.2 one reference for guard hits | gold plating (three copies) | 21 |
| 12.3 what stays; no new guard pattern | gold plating (cleaner, depth) | 13 |
| 12.4 the version and the status text | B7 | 31, 32 |
| 13.1 three levels, with aliases | owner's request | 2, 18, 28, 29 (R83) |
| 13.2 what makes a decision major | owner's request | 28 |
| 13.3 a level for a scope or a time | owner's request | 25, 28 (R77, R94) |
| 13.4 the board: seats, size, rounds, tally, isolation, the guard rule | owner's request | 2, 4, 10, 26, 27, 28, 29 (R69, R78, R79) |
| 13.5 the decision log and the digest | owner's request | 28, 29, 30 (R76) |
| 13.6 direction and the floor | owner's request | 28 |
| 13.7 where it lands | | 2, 25–30 |
| 14 the approved designs it changes | | 31 |
| 15 left to the planner | | R54–R94, Task 1 |
| Review open questions 1–7 | | 30, 20, 4, 16, 2, 22, 11 |
