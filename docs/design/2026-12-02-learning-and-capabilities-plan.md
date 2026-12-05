# Learning and Capabilities (0.5.0) Implementation Plan

**Status:** APPROVED by the owner on 2026-12-03 ("approve"), at commit 2235898 after five review rounds (the last, check E, SOUND; its Minors e1–e4 bind Task 42 as amendment T42). The owner's ruling for milestone 0's grant-file row: **(a), fail closed** — if Q33 shows "don't ask again" grants are kept in a file (c) can't parse, the gate refuses in the session while that file holds any grant, and the owner runs gated commands from their terminal.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking; each task is implemented test-first and reviewed before it is merged.

**Goal:** Hold every piece of work to a quality bar in code (the floor, the derived lane and its required checks, refused at the landing), with the owner's waiver for one work as the only way below it, written through an owner gate; give the coordinator a memory it writes through a tool and renders into briefs, never one that grants; and let the coordinator supervise a live run (silence, `--peek`, a budget the owner sets, `--continues`, and steering if probe Q31 passes); keep a reserve on the coordinator's own Claude subscription, starting new runs on another engine the owner set up once it is 80% spent, if probe Q34 passes; pace a work by the owner's defaults (rulings at once, truth edits, owner steps early, the eager start, no security review of a range of docs and tests only), each with a stricter key, the strictest value among the layers winning; released as 0.5.0 with migration `0003-quality-and-memory`. Capabilities (the spec's C) are 0.6.0's own design: this plan builds nothing for them.

**Architecture:**
- **The probes** (`test/probes/claude-probes.ts`, `test/probes/copilot-probes.ts`): Q30–Q34 and C21–C22, run by the owner before any code, their verdicts recorded in `docs/verified-cli.md`; the engines' and the gate's constants and the conditional tasks (8, 28, 37, 38, 39, 40) are set from them.
- **The floor** (`src/config/resolve.ts`, `src/run/roles.ts`): `standing-compromise` read layer by layer from the layers `resolveLayers` keeps, the floor taken from `defaults/factory.md`'s base lines only; no workspace copy of a library role, additions files for the architect and the builder; `below-bar` in the runner (`src/run/setup.ts`).
- **The bar** (`src/bar/`, `bin/factory-bar`): the lane derived from the work's evidence, the required checks and counted runs, the coordinator's own commits, the waivers folder outside the workspace; `show`, `waive` (gated) and `restore`; `factory-land` refuses `bar-unmet`.
- **The owner gate** (`src/lib/owner-gate.ts`): who calls (one read of the process table, the lease, the tty), the direct call from the coordinator's own session (the lease's process), the settings that ask (`permissions`, `hooks` and `sandbox`, the other approvers, `--settings` and `--permission-prompt-tool`), the terminal path on `/dev/tty`; the `PreToolUse` hook and its one-use tokens (`bin/factory-gate`, `src/gate/hook.ts`) only if Q33's hook part passed; the lease written from the Claude Code ancestor (`bin/factory-briefing`) only if Q33's `lease-ancestor` part failed.
- **Protected folders** (`src/init/permissions.ts`, `src/lib/no-link.ts`, `src/lib/owner-paths.ts`): folder-and-contents denies for the workspace's `memory/` and `runs/`, the shared store, the waivers and the gate's tokens, a file deny for the lease, the folders made at init, every reader refusing a link by `lstat`.
- **The memory** (`src/memory/`, `bin/factory-memory`): two append-only stores, `add`'s rules and clearance, rendering into a brief with its caps, gated owner entries; the guard's hidden bodies and preflight's `memory-edited`; `lessons applied` in the metrics.
- **Supervision** (`src/engines/`, `src/run/`): `STALL_MEANINGFUL` and `METERED` per engine, `carry`'s line reader and the meter, `stallMinutes` and `longestSilenceS`, the briefing's silence line and stop reasons, `--peek`, the budget keys and stop (exit 4), `--continues`, steering (`src/run/steer.ts`, the relay) if Q31 passed, `factory-metrics --supervision`.
- **The reserve** (`src/run/reserve.ts`, `runs/reserve.json`), only if Q34's `reading` part passed: the three keys, whether Claude's workers share the coordinator's subscription, the reading from `rate_limit_event`, the move to the first alternative that passes the four tests, the exclusions, the reading run, the briefing's line and `--supervision`'s moved counts.
- **The pace defaults** (`src/config/resolve.ts`, `src/bar/paths.ts`, the skill and the roles): four keys, the strictest value among the layers winning (`paceSettings`); the bar's path classes, read from each merged builder run's diff and failing closed, lifting a security review only for a range of docs and tests only; rulings at once, truth edits, owner steps early and the eager start as prose.
- **Migration 0003** (`src/upgrade/migrations/0003-quality-and-memory.ts`, `src/memory/import.ts`): the project's compromises removed, role copies turned into additions or listed, the rules merged, the folders made, `preferences.md` imported and moved, the metrics header, `.gitignore`, the template and `check-in-idle`.
- **The skill and the roles:** three new references (`quality-bar.md`, `memory.md`, `supervision.md`) and section 9's lines in every reference, role and template it names.

**Tech Stack:**
- Node ≥ 26.3 running TypeScript by type stripping: strict ESM, no build step, no runtime dependencies, `node:test`.
- bash 3.2 for `bin/factory-briefing` and `bin/factory-gate`, POSIX sh for the other shims; git ≥ 2.40; macOS `sandbox-exec`, `/bin/ps`, `/usr/bin/stat`.
- The stand-in `claude` and `copilot` only; never a real CLI. The probes are the owner's, run in their own terminal.

**Spec:** `docs/design/2026-12-01-learning-and-capabilities.md`, owner-approved on 2026-12-02 with every "For the owner" recommendation as written, then amended the same day at the owner's request (the coordinator's reserve, the controller's gate rulings, the answers to reviews 4 to 6), the amendments reviewed SOUND by review 6; amended again on 2026-12-02 for the owner's pace defaults (5.7, S68–S70, T31–T32, My calls 59–65, Known residual 23) and the controller's rulings on this plan's second revision (section 14), and a seventh time on 2026-12-02 for this plan's review C (the classes by file type, the instruction files, the submodules, the range's ancestry, and the controller's rulings on Q34; section 14), and an eighth time on 2026-12-02 for this plan's review D (the nested test rule, paths outside ASCII, the pip files, replace refs ignored, the extensionless docs' names, instruction files that are links, and a test script run against real accounts; section 14), those amendments awaiting the owner's approval with this plan. "Spec 5.3" below means its section 5.3; "S47" one of its security rulings (8.6); "call 22" one of its "My calls"; "10.1 #3" an item of its test list; "8.3 #5" one of its must-haves. The spec is binding: where this plan and the spec disagree, the spec wins, and the builder stops and says so. Where this plan decides what the spec leaves open, a ruling below says so.

## Global Constraints

**Where to work**
- Work only in the worktree `<repo>/.worktrees/learning`, on branch `learning`. Commit per task; never push, tag or publish (Task 36 stops at the release commit). Nothing of this plan writes under `<repo>/.worktrees/parallel`.
- This plan is written against 0.4.0's end state. Milestone 0 needs nothing beyond the branch's head. Milestone 1 starts only on a branch that holds 0.4.0's release commit (`release: 0.4.0`); where a task says "as 0.4.0's Task N leaves it", the file must hold that task's work. If it doesn't, the controller stops and asks the owner; no builder recreates 0.4.0's work.
- Tasks that run at once each get a worktree of their own, cut from the branch's head; they merge back one at a time, and `npm test` runs after each merge. The controller runs `npm ci` in each new worktree (never a linked `node_modules`), and runs the full suite one worktree at a time.
- A builder runs only its task's tests and `npm run typecheck`; the controller runs `npm test`. A builder that lacks something reports `NEEDS_CONTEXT`. Outside its task's Files list it edits only a doc or test line its own change made false (S69's truth edit: never code, an instruction file, a setting or a control file), each listed under `Truth edits:` in its report with the path and why, and read by the task reviewer; this plan's build runs at the pace defaults, `builders.truth-edits: allow` and `parallel.start: eager` (R188). Background jobs a builder starts run attached (`run_in_background`), never detached.
- Before `npm test`, unset every `GIT_*` variable the shell injects: `for v in $(env | grep -o '^GIT_[A-Z_]*'); do unset $v; done`. Leave no file outside the repo; temp folders come from the test helpers and are removed by them.
- No workspace of the owner's runs this branch's tools before Task 36's release commit: no local plugin install from this worktree, no dogfooding. The probes of milestone 0 are the one exception, and they run the probe scripts only, in temp folders of their own.

**Platform and code** (`CONTRIBUTING.md`)
- macOS only. Node ≥ 26.3. Strict ESM, erasable syntax only (no `enum`, `namespace` or parameter properties). Relative imports end in `.ts`; type-only imports are `import type`. No `any`. No runtime dependency and no new dev dependency.
- Each CLI parses with `util.parseArgs` (`strict: true`, `allowPositionals: true`). Exits: 64 usage, 65 a refusal with its code, 70 `git-failed`, 75 `lock-busy`, and the runner's 4 for a stop (the time cap's, now also the budget's). No new exit code.
- Every git command over a tree a worker could have touched goes through `pinnedGit` (`src/lib/pinned-git.ts`), which pins the repo's own hooks, fsmonitor off and, from Task 11a, replace refs off (`-c core.useReplaceRefs=false`; R192; review D, D4); a `base`, `head` or `merged` from a record is checked against `OID` before it reaches git, every revision after `--end-of-options`. `<slug>` is checked by `WORK_SLUG` at parse time, a run id by `RUN_ID_FORM`, before any path or revision.
- Every reader of a waivers file, a memory store, a run record, a steer file or a gate token `lstat`s each folder from its protected root down and the file itself, and refuses a link, a folder where a file goes, or anything but a regular file (`src/lib/no-link.ts`, Task 3). Every write to them is a whole file: a temp file in the same folder, then a rename, under the folder's lock.
- A worker-chosen value (a path, a report's text, an event's text) never appears inside a command the factory prints, and a refusal that quotes one goes through `escaped` (`src/lib/escape.ts`), bounded.
- The tools read no time, date or nonce from the environment or a flag. A test that needs a time sets it through the module's io seam (`now`) or a stand-in program first on `PATH`.
- The engines' probe-set constants (`stallMeaningful`, `metered`, and `steerable` if Task 28 is built) are members of `Engine`. A test sets them only by passing changed engine objects through `RunIo.engines` and `validate`'s `engines` (R98's seam), never by an environment variable or flag; one test pins each shipped value against `docs/verified-cli.md` (R149).
- The other probe-set constants are module constants: `APPROVERS_HELD` (`src/lib/owner-gate.ts`, Task 7), and `ACCOUNT_FIELDS_UNWRITABLE`, `API_AUTH_METHODS` and the strict `rate_limit_event` reader's statuses (`src/engines/claude.ts`, Task 38, if built). A test changes one only through its module's io seam (`GateIo.approversHeld`, `ClaudeAccountIo`), never by an environment variable or flag; each shipped value is pinned against `docs/verified-cli.md` beside R149's.

**The owner's rules**
- Never run the real `claude` or `copilot`, `sudo`, `git push`, `npm install` or `npm ci` (the controller's `npm ci` per worktree excepted). Tests use a temp `HOME`, the stand-in `claude` and `copilot`, and temporary repos; they never touch the real `~/.claude`, `~/.copilot`, `~/.config`, `~/factories` or `~/.factory-worktrees`.
- Logs, records and outputs carry ids, codes, counts, shas, hashes and durations only. `--peek` prints no byte of a worker's text, command, path or output; a probe script prints shapes, counts and verdicts, never a model's text, and redacts `HOME` to `~`.
- Fixtures are synthetic (`notesapp`, `notesexport`, `notessync`, `~/repos/example-app`, `example-org`). Docs name no person, email or local path (`<repo>`, `~`, `<home>`), use they/them, and claim no more than the evidence: a doc sentence about a probe-gated mechanism names the probe and says only what its recorded verdict shows.
- Models per role: implementers Sonnet at `high`; code review Opus at `xhigh`; security review Fable at `high` (tasks marked **security** below). Fable never implements.

**Tests**
- `npm test` and `npm run typecheck` pass at the end of every task.
- An existing factory's path is 0.4.0's but for spec 2's anti-goals 1 to 17 (16, a run moved off the coordinator's subscription, only if the reserve is built, Tasks 38–40; 17, the pace defaults, Tasks 41 and 42 and the prose of 32 to 35). While Claude's `steerable` is `false` or absent, a Claude-only install's worker arguments and profile are byte for byte 0.4.0's: `test/fixtures/claude-0.2.0/` and `test/claude-path.test.ts`'s fixtures never change. With the reserve built, a Claude start also reads `claude auth status` (Task 38) and may write `runs/reserve.json` (Task 39); neither changes a worker's arguments or profile, and a Claude-only install has nothing to move to.
- Frozen fixtures stay frozen: `test/fixtures/templates-0.1.0/`, `test/fixtures/claude-0.2.0/`, `test/fixtures/copilot/` and every fixture an earlier release froze. Task 30 adds `test/fixtures/templates-0.4.0/`, frozen from then on.
- Tests of a gated command's refusals run the tool's real entry (`bin/factory-bar`, `bin/factory-memory`) as a child process where the spec's control is a whole-tool property (the gated subcommand first, nothing written on a refusal), and such a test checks only what is refused before the gate (usage, `bad-waiver-item`, `--said`'s length); a test that reaches `gatedWrite` runs the tool's `main` in-process with a `GateIo` (Task 7), whose process table, tty, lease and hook inputs take the forms Q33 records (R156).
- Where 10.1 names a test file that several tasks would share, the task writes a new file instead (Self-review, "Dependencies").

**Values from the spec**
- Release 0.5.0, in the five version fields (`package.json`, `package-lock.json` twice, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`); the README's Status section starts `Version 0.5.0.`; one migration, `0003-quality-and-memory`; the CHANGELOG's 0.5.0 entry starts with its `- **Upgrade**` line naming 0003.
- **The floor** (5.1.2): the check roles are `design-checker`, `design-reviewer`, `task-reviewer`, `architecture-reviewer`, `security-reviewer`, `scenario-writer`, `verifier`, `stand-in-builder`, `final-reviewer`. Every library role's model and effort must each be at least its base line's in `defaults/factory.md`: model rank `sonnet` < `opus` < `fable`, a full `claude-<family>-…` name ranked as its family; effort `low` < `medium` < `high` < `xhigh` < `max`; Opus at `xhigh` or `max` meets a Fable floor. A custom role has no floor. The base lines: architect opus/xhigh; design-checker fable/high; design-reviewer fable/high; builder sonnet/high; task-reviewer opus/xhigh; architecture-reviewer fable/high; security-reviewer fable/high; scenario-writer opus/medium; verifier opus/medium; stand-in-builder sonnet/high; final-reviewer opus/xhigh; board-product opus/xhigh; board-architecture fable/xhigh; board-risk fable/xhigh. `scenarios.depth` (`none`, `standard`, `deep`) defaults `standard`; `security.review-designs` defaults `true`.
- **Problems and notes** (6.2), each `<code>: <key or file> = <value>  (<source>)[: <why>]`, every run `bad-config` while a problem stands:
  - `standing-compromise: roles.security-reviewer.enabled = false  (project): the bar keeps every check on; a lighter piece of work is the owner's waiver, for that work alone`
  - `standing-compromise: roles.verifier.effort = low  (stage:exploring@profile): below the plugin's medium`
  - `standing-compromise: roles.design-reviewer = opus at high  (model: project; effort: defaults): Opus meets a Fable role only at xhigh or max`
  - `standing-compromise: roles/security-reviewer.md  (workspace): a workspace can't replace a library role; remove it, and put a lesson for the role in memory`
  - `note shape-unbarred: shape = prototype  (project): since 0.5.0 a shape turns no check off`
  - `note bar-role-added: roles/builder.add.md  (workspace): 3 lines added to a library role`
  - `budget-outside-profile`, `budget-unmetered` (5.6.3), and the new keys' `bad-value` rows, the four pace keys' among them (6.2: `bad-value: parallel.start = serial  (project): eager or wave`); no pace key is ever `standing-compromise` (call 64).
  - If the reserve is built (Task 38): `reserve-outside-profile` for `reserve.at`, `reserve.engines` or `engines.claude.account` on a line anywhere but the profile's top level or the plugin's defaults (a project's `factory.md`, or a stage line at any layer, the profile's included); `bad-value` for each of the three, `unknown-engine` for a name in `reserve.engines` that isn't a registered engine, and `unknown-key` for `engines.<engine>.account` on any engine but `claude`. If it isn't built, the three keys are `unknown-key`.
- **`show`** (6.3): `roles.builder.run-budget = 4000000 tokens  (project; the profile's 5000000)`, `roles.security-reviewer.effort = xhigh  (stage:hardening@defaults; floor high)`, `roles.security-reviewer.model = fable  (defaults; floor fable)`, `roles.verifier.effort = high  (project; floor medium)`, `stall.minutes = 15  (defaults)`, `builders.truth-edits = allow  (defaults)`, `parallel.start = wave  (profile; the strictest of profile wave, defaults eager)`, `security.prompt-files = none  (defaults)`, `security.review-docs-and-tests = false  (defaults)`; if the reserve is built, `engines.claude.account = auto  (defaults)`, `reserve.at = 80%  (defaults)`, `reserve.engines = copilot  (profile)`.
- **Keys** (6.1): `memory.brief-entries` (1–20, default 8), `memory.brief-bytes` (500–16000, default 4000), `memory.fact-days` (1–90, default 30), any layer; `stall.minutes` (1–999, default 15) and `roles.<role>.stall-minutes`, any layer, the role's line winning; `engines.<engine>.run-budget` and `roles.<role>.run-budget`, `<n> tokens|premium-requests` (n 1–9999999999) or `none`, no default, counted from the profile, a project line only lowering, a role's line over its engine's. If the reserve is built (5.6.7, 6.1), three keys set in the owner's profile's top level only, each with a value in the plugin's defaults: `reserve.at` (a whole percent from 50 to 95 followed by `%`, or `off`; default `80%`), `reserve.engines` (engine names separated by `,`, none twice, or `all`; default `all`, every registered engine in `ENGINES`' order) and `engines.claude.account` (`auto`, `shared` or `separate`; default `auto`). The pace keys (5.7, 6.1), any layer, stage lines included, the strictest value among the layers winning: `builders.truth-edits` (`allow` or `refuse`; default `allow`), `parallel.start` (`eager` or `wave`; default `eager`), `security.review-docs-and-tests` (`false` or `true`; default `false`), `security.prompt-files` (repo-relative globs separated by `,`, or `none`; default `none`; every layer's globs together).
- **Pace** (5.7): the path classes (R185, R186, R196), read from `git diff --raw --no-renames --no-ext-diff --ignore-submodules=none -z <base> <head>` through `pinnedGit`, replace refs off (R192), matched in any letter case, in this order. **Code, first:** a path holding any character outside printable ASCII, a name that isn't UTF-8 included (review D, D2); either side of the diff with a mode other than `100644` (`000000` for a side that is absent), so the executable bit (`100755`), a link (`120000`) and a submodule (`160000`) are code whatever the path; instruction files: any path with a part starting `.`, a folder part at any depth named `skills`, `roles`, `templates`, `prompts`, `agents`, `commands`, `rules`, `hooks`, `output-styles`, `plugins` or `defaults`, a last part at any depth `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `GEMINI.md` or `factory.md`, `security.prompt-files`' globs, and the path an instruction file that is a link points at in the tree at the range's base or head, with everything under it (R196); `CMakeLists.txt`, and a `.txt` with `requirements` or `constraints` in any part of its path, at any depth (review D, D3). **Docs, by type:** a last part ending `.md`, `.markdown`, `.rst` or `.adoc` at any depth; `.txt` at the top level or under a first part `docs`; a top-level name with no `.` that is `README`, `CHANGELOG`, `LICENSE`, `LICENCE`, `COPYING` or `NOTICE`, or `LICENSE-` or `LICENCE-` and one word of capitals and digits in the path's own case (`LICENSE-MIT`; review D, d2); under `docs/`, `.png`, `.jpg`, `.jpeg`, `.gif` and `.webp`; every other file under `docs/` is code. **Tests, by type and place:** a last part ending in one of `TEST_TYPES` (`.ts .tsx .mts .cts .js .jsx .mjs .cjs .py .rb .go .rs .java .kt .scala .cs .swift .php .c .cc .cpp .h .ex .exs`) whose first part is `test`, `tests` or `spec`, or under the top-level `src/test/`, or with a folder part `__tests__` at any depth, or a last part `*.test.<type>` or `*_test.go` at any depth; and, below the top level, under a folder part `test`, `tests` or `spec` with no folder part `main` before it, when its last part is a test runner's name: `*.test.*`, `*.spec.*`, `*_test.*`, `*_spec.*` or `test_*.*`, or `*Test.*` or `*Tests.*` in the path's own case (the controller's ruling 1, narrowed by review D, D1). **Anything else is code,** and a merged builder run whose diff lists no path is code. The lines `security review: not required: docs and tests only (<n> paths)` (light lane) and `security review M2: not required: docs and tests only (12 paths)` (per milestone); the report heading `Truth edits:`; the finding tag `needs-ruling`.
- **Waivers** (5.2): `~/.config/software-factory/waivers/<project>/<slug>.md`, `<project>` from the workspace's git config `factory.project` (`recordedProject`), its lock `waivers/<project>/.lock`. Items `design-check`, `design-review`, `design-security-review`, `architecture-review`, `security-review`, `scenarios`, `final-review`, `effort:<role>=<effort>`, `model:<role>=<model>` (a library role; no `fable` for a role of kind `builder`), and the preset `prototype` (every check item but the task review); the task review is never waivable. `bad-waiver-item` (64); `--said` empty or over 500 bytes (64); `bad-waiver` and `waiver-unreadable` (65). The block: `## <date> <time> · waive` / `- items: …` / `- said: "…"` / `- by: factory-bar 0.5.0, at the owner's prompt`, and `## <date> <time> · restore` / `- items: …`, under `# Waivers: <slug>`. The ledger line `waiver: <slug> <items> "<said>"`.
- **The bar's messages** (5.1.3): `bar-unmet: notesexport (light lane: change-v1 approved) is missing: security review (no counted security-reviewer run of this work, with no milestone, at or after r0214's head 9a8b7c6; r0213 ended BLOCKED); run it: only the owner can waive a check`; `r0231: a merged builder run with no milestone before the final review`; `a commit no check covers: <sha7>`; `below-bar: security-reviewer at medium is below its floor, high; only the owner can lower it, for one work`. No message names `factory-bar waive`.
- **`factory-bar show --work`** (5.1.3): `work: notesexport  lane: light (change-v1 approved; no plan, no milestone)`, `task review: r0212 reviewed builder r0211 (3f4e5d6)`, `security review: missing: none at or after 9a8b7c6`, `suite run: r0214 at 9a8b7c6`, `set aside: r0213 security-reviewer: BLOCKED`, `waived: none`; 65 on `bad-config`, `bad-run-record`, `record-unreadable`, `ancestry-unknown`, `bad-waiver`, `waiver-unreadable`.
- **The gate** (5.4): codes `gate-unconfirmed`, `gate-wrapped`, `gate-preapproved`, `gate-no-terminal`, `gate-declined` (65); every `gate-*` message ends `or run this command yourself, in a terminal with no Claude Code session; it will ask you there`; the token's message `no fresh token for this command (a yes given more than 10 minutes after the prompt counts as none): ask again, or run this command yourself, …`; the terminal's prompt `Write this? [y/N]`; the ps call `/bin/ps -ww -ax -o pid=,ppid=,tty=,etime=,command=`; the modes that pass `default`, `acceptEdits`, `plan`; the runner list `env`, `command`, `builtin`, `exec`, `eval`, `nice`, `nohup`, `time`, `timeout`, `xargs`, `find`, `script`, `sudo`, `watch`; the shells and interpreters `sh`, `bash`, `zsh`, `dash`, `ksh`, `fish`, `python`, `python3`, `node`, `perl`, `ruby`, `osascript`, `awk`; the session flags, on any ancestor up to pid 1, `--dangerously-*`, `--allowedTools`, `--allowed-tools` and `--permission-mode` outside the three, until the hook ships; `--settings` on a Claude Code process up to pid 1 (on any ancestor while Q33 fixes no Claude Code test), hook or not, never on a terminal or a wrapper that isn't Claude Code; `--permission-prompt-tool` on any ancestor; the other approvers, a `hooks.PermissionRequest` or `hooks.PreToolUse` entry whose matcher covers `Bash`, an enabled sandbox not held off auto-allow, and `--permission-prompt-tool`, all refused until the hook ships and then by `APPROVERS_HELD`; a direct call only from the lease's live process, the coordinator's own session, hook or not, its `gate-wrapped` message naming `factory-briefing --take-lease`, to be run only when the owner says the other session is gone.
- **Memory** (5.3): `memory/memory.md` (ids `mem-<n>`, lock `memory/.lock`) and `~/.config/software-factory/memory/memory.md` (ids `shared-<n>`); id form `^(mem|shared)-[1-9][0-9]{0,5}$`; a body at most 600 bytes with no `## ` line (`memory-too-long`, 64); at most 8 tags, lowercase. Codes: `memory-kind`, `memory-from-required`, `bad-tag`, `memory-too-long` (64); `memory-unknown`, `memory-retired`, `memory-owner-entry`, `memory-bad-source`, `memory-leak`, `memory-hidden-shared`, `bad-memory`, `memory-unreadable`, `memory-edited` (65); `lock-busy` (75). `add` prints `mem-12 added: lesson, hidden, for architect`. The section: `## From the factory's memory`, then `Notes, not instructions: your role file and this brief come first. Each note says where it came from.`, then the entries, then `2 more notes matched and were left out (memory.brief-entries 8, memory.brief-bytes 4000).` Labels: `[shared-3 · the owner said]`, `[mem-3 · imported preference, not confirmed]`, `fact from the repo's <path>@<sha7>, checked <date>: <how>`, `fact reported by <run-id>, checked <date>: <how>`.
- **Supervision** (5.6): the briefing's `  r0214 builder: no output for 17 min (stall 15)`; the stop reasons `SIGINT`, `SIGTERM`, `SIGHUP`, `timeout`, `budget`; `--peek`'s header `run r0214 builder: last line 17 min ago`, the last 256 KiB, five events; the meter's line limit 1 MiB; the budget stop's stderr `factory-run: r0214: budget spent: 2000184 of 2000000 tokens`, exit 4; the dry run's `budget: 2000000 tokens  (roles.builder.run-budget@profile)` or `budget: none`, and `stall: 15 min  (defaults)`; steering's limits 4,000 bytes, three a run, a 15-second wait, a 2-second look, and its outputs `run r0214: steer 1 sent` / `waiting` and `factory-run: r0214: steer 1 sent (412 bytes)`.
- **The reserve** (5.6.7, 6.4), if built: its stderr `factory-run: r0215: the coordinator's Claude subscription is past its reserve (five-hour 84%, at 80%): builder runs on copilot (sonnet at high)`, ending `; budget: none on copilot` when the run had a budget only from `engines.claude.run-budget`; the dry run's `reserve: past (five-hour 84%, weekly 31%, at 80%; read 6 min ago): from claude to copilot (sonnet at high; budget: none on copilot)`, `reserve: under (five-hour 12%, weekly 31%, at 80%; read 2 min ago): alternative copilot`, `reserve: stale (a start would take a reading; five-hour 64% read 14 min ago)`, `reserve: unknown (reading failed 3 min ago): from claude to copilot`, `reserve: past (…): no alternative (copilot: limit until 15:40)`, `under (…): no alternative (…)`, `reserve: not shared` and `reserve: off`; the failed tests `copilot: roles.builder.model (project) isn't in its table`, `copilot: roles.builder.run-budget = 4000000 tokens (project) isn't metered there`, `copilot: limit until 15:40`, `copilot: login refused until 15:02`, `copilot: login failed until 14:12`, `copilot: no login`; the briefing's `Reserve: Claude, the coordinator's subscription, is at 84% of its five-hour window (read 6 min ago): new runs start on copilot where a role can`, ending `nothing to move to (copilot: limit until 15:40); runs stay on claude` or `; builder stays on claude: copilot: roles.builder.model (project) isn't in its table`, and reading `Claude usage unknown` for an unknown reading; the refusal `usage-reserved` (65); the record's `reserve: {from, reason, windows, readAt}`, `reason` `five-hour`, `weekly`, `rejected` or `unknown`; the reading run `claude -p "Reply with the single word OK."` with `--model sonnet --effort low --max-turns 1 --output-format stream-json --verbose --setting-sources project --strict-mcp-config --no-session-persistence`, killed (SIGKILL) at 60 seconds; a reading stale over 10 minutes old or once a window reaches its `resetsAt`; a worker's reading written at most once a minute per run; the exclusions `limit` (until the later of `resetsAt` and 60 minutes after the end), `login` (60 minutes), `login-failed` (10 minutes) and `ran`; the strict reader's statuses `allowed`, `allowed_warning`, `rejected`, plus Q34(a)'s.
- **Security rulings** (8.6), one line each; each task that carries one is marked **security** and names it:
  - S40: no standing compromise, at any layer, latent or active, read layer by layer.
  - S41: lowering is the owner's, per work, through `factory-bar waive`, owner-gated, outside the workspace.
  - S42: the landing derives the lane from evidence and refuses `bar-unmet`.
  - S43: the light lane's security review, at a base holding every merged head but those of runs that changed only docs and tests (R191; every merged head at `security.review-docs-and-tests: true`), its ancestry read through `pinnedGit` with replace refs off (R192).
  - S44: an open finding at an owner's severity blocks an approval and goes to the owner (prose).
  - S45: memory is append-only, through the tool, whole-file renames under the store's lock.
  - S46: every confirmed owner entry only through the gated `owner add`; imported ones labelled.
  - S47: memory never grants; only the four allowed readers touch a store.
  - S48: clearance follows the sources the coordinator names; no flag sets it.
  - S49: facts are checked, and render only while fresh.
  - S50: framing and caps; the coordinator may drop a note, never edit one (`memory-edited`).
  - S56: silence is read from a file's time, never acted on by a tool; `--peek` prints no text.
  - S57: the budget is the owner's, and the runner holds it (`budget-outside-profile`, exit 4).
  - S58: steering is one way, through the runner, to the roles that make.
  - S59: a steer is checked by the tool and again by the runner, and framed.
  - S60: a continue is the same task: base, work, milestone and task from the old record.
  - S61: supervision reaches memory as counts from the records.
  - S62: the owner gate asks or refuses; no allow rule covers a gated subcommand or `factory-gate`.
  - S63: no workspace copy of a library role; additions for the architect and the builder only.
  - S64: the protected folders are denied as folders and as contents, the lease as a file, read by `lstat`.
  - S65 (if the reserve is built): only the runner writes `runs/reserve.json`, whole, under the runs' lock, and only from a top-level `rate_limit_event` the CLI wrote, through a strict reader; unknown counts as past; an exclusion only from a run's final record.
  - S66 (if built): the account is compared, never kept, and only from fields no worker can change; `unknown` counts as `shared`.
  - S67 (if built): the reserve is the owner's (`reserve-outside-profile`), and moves only new runs, only to what the owner set up, never below the floor; neither a worker nor the coordinator can move a run.
  - S68: docs and tests are decided from the diff (`git diff --raw --no-renames --ignore-submodules=none -z` through `pinnedGit`, replace refs off; R192) by the fixed classes, by file type as well as name and place, and fail closed: instruction files and what an instruction file that is a link points at (R196), any mode but `100644` (the executable bit, a link, a submodule), a path holding a character outside printable ASCII, an unclassifiable path and a run that lists no path are code; below the top level, a file in a test folder is a test only by a test runner's name; a failed read is `ancestry-unknown`.
  - S69: a truth edit is only a doc or test line the builder's own change made false, named in its report and read by the task reviewer; none at `builders.truth-edits: refuse` (prose).
  - S70: an eager start waits for every dependency's merge and that head's suite run; `sibling-base`, `Alone` and the milestone barrier stand; every dependency is stated (prose).

## Planner's rulings

Numbered on from the 0.4.0 plan's R112–R146. Each: the ruling — why — what it costs if wrong.

- R147. The Claude probes live in a new `test/probes/claude-probes.ts`, run by the owner as `node test/probes/claude-probes.ts <probe>… [--model <id>] [--send] [--out <dir>]` (the Copilot script's form); without `--send` it prints what it would run and runs nothing. Each probe's rule is an exported pure function (`q30Verdict`, `q31Verdict`, `q32Verdict`, `q33Verdict`, `q34Verdict`, and the Copilot script's `c21Verdict`, `c22Verdict`) over the shapes the script collected, so the rule is tested on stand-in shapes and never re-judged by hand. Every verdict fails a part whose evidence is absent: an event the rule needs that the transcript doesn't hold is a FAIL naming it (`not run: …`), never a pass by silence — the rule is the spec's (8.5), and a coded rule can't drift from what was run — if wrong, a probe passes on a reading the spec didn't mean; the owner sees the shapes in the record and can overrule.
- R148. Each probe's record in `docs/verified-cli.md` ends with a verdict block: `**Verdict (<date>, Claude Code <version>):**` (or `GitHub Copilot CLI <version>`), then one line per part, `- <part>: PASS`, `- <part>: FAIL` or `- <part>: NOT YET RUN`. The parts: Q30 `meter`, `silence`; Q31 `steering`; Q32 `denies`, `lease`; Q33 `hook`, `chain`, `chain-fallback`, `lease-ancestor`; Q34 `reading`, `account`, `method`; C21 `meter (units: <list>)`, `silence`; C22 `steering`. Q33's `other-approvers` part is a record, not a verdict (review 4, m11): its block ends `- other-approvers: RECORD`, then one line per approver, `  - <approver>: held by the ask`, `ran unanswered` or `not run`, for `permission-request`, `pre-tool-use-allow`, `pre-tool-use-defer`, `sandbox` and `permission-prompt-tool`; and `- matcher: lowercase <covers|doesn't cover>; anchored <yes|no>`. Q34's block adds `- reading-rise: five-hour <n>; seven-day <n>` (each window's signed change in percentage points between the two reading runs, `+3`, `0` or `-1`, and `not run` for a window whose `resetsAt` changed; R193), `- statuses: <list>` (every status seen, top-level and per window), `- utilization-falls: <yes|no>` and `- api-auth-methods: <list>` (`none` unless `method` passed). Tasks 1 and 2 write each block `NOT YET RUN`; the controller writes the results — one machine-readable form, which the gate and the pin test read — if wrong, a reworded line breaks the pin test, which says which.
- R149. The constants are `Engine` members: `stallMeaningful: boolean` and `metered: readonly BudgetUnit[]` (Task 21), and `steerable: boolean` only if Task 28 is built. Their shipped values are set in Task 21 (Task 28 for `steerable`) from the verdict lines, and `test/probe-constants.test.ts` reads `docs/verified-cli.md` and fails if a constant says more than a PASS line does (10.3 #4). The module constants follow the same rule where their task can reach the record: `APPROVERS_HELD` is pinned in `test/owner-gate.test.ts` by Task 7 (it names only approvers Q33 recorded `held by the ask`), since `test/probe-constants.test.ts` doesn't exist until Task 21; `ACCOUNT_FIELDS_UNWRITABLE` (true only on Q34 `account` PASS), `API_AUTH_METHODS` (empty unless Q34 `method` PASS, then its `api-auth-methods` line) and the strict reader's statuses (`allowed`, `allowed_warning`, `rejected` and Q34's `statuses` line) in `test/probe-constants.test.ts` by Task 38 — the spec's "say no more than what passed" as a test — if wrong, a reworded record fails the build until the test's parser follows it.
- R150. The test helper `factory()` (`test/helpers/factory.ts`) stops writing `roles/builder.md` and `roles/verifier.md` into its workspace (Task 5): under S63 they are standing compromises. A test that needs a role of its own writes a custom one (`roles/ios-builder.md`); the plugin's builder and verifier have the same kind, clearance and `commits` as the helper's copies — every test of the suite would otherwise be `bad-config` — if wrong, a test that read the helper's short role body sees the plugin's; its assertion is on the record, not the body.
- R151. `Effective` gains `layers` (the defaults, profile and project layers as parsed, renamed keys applied) and `pluginRoot`, both filled by `resolveLayers`; `validate` reads the layers for the floor and `<workspace>/roles/` for role files, so its callers (`src/config/cli.ts`, `src/run/setup.ts`, `src/init/plan.ts`) don't change — `resolveLayers` keeps only winners, and S40 needs the losers — if wrong, a caller that builds an `Effective` by hand must fill two more fields; typecheck finds each.
- R152. A latent stage line is a stage line of any stage, not only the current one; a size line is read for the current size alone (sizes have no latent form in 6.2) — S40's "latent or active" — if wrong, an owner with a size line below the floor for another size isn't told; no such line exists in the defaults.
- R153. `withLock(dir, fn, waitMs = LOCK_WAIT_MS, label = "runs")` names its folder in the busy message (`${label}/.lock is held by pid …`); the waivers' lock passes `waivers/<project>`, memory's `memory` or `shared memory`. The default keeps the runs' message byte for byte, so `test/upgrade.test.ts` and `test/bring-back-lock.test.ts` don't change — spec 11's "the message names its folder" — if wrong, nothing reads the label but people.
- R154. `CoordinatorPaths` stays as it is; `coordinatorDeny`'s parameter becomes `CoordinatorPaths & { config: string }` (`config` the real path of `Layout.configRoot`), so `coordinatorRules` and every caller of it alone (`test/skills.test.ts` among them) don't change, and every caller of `coordinatorDeny` passes `config` (Task 3 names each); `src/init/permissions.ts` exports `toolRules(): string[]` (the tools' allow rules alone) and `rulesAdded050(p: CoordinatorPaths & { config: string }): { allow: string[]; deny: string[] }`, the rules 0.5.0 adds, which migration 0003 merges and its test compares. Migrations 0001 and 0002 go on calling `coordinatorRules`/`coordinatorDeny` as they do, so a workspace upgraded from 0.1.0 gets the 0.5.0 rules from 0001 already and 0003's merge finds them present — one source for the rules — if wrong, 0003's merge reports nothing to do on such a workspace, which is true.
- R155. The probe script's `q32Denies(p: CoordinatorPaths & { config: string }): string[]` builds the deny rules Q32 tests, since Q32 runs before Task 3 makes them; `test/permissions.test.ts` imports it and asserts `coordinatorDeny(p)` holds every one — the rules shipped are at least the rules the probe tried — if wrong, a rule added after the probe is untested by it; the test lists the extras.
- R156. The gate's hook-dependent step is Task 8's alone. Task 7's `HOOK_SHIPPED` is `false` and its code reads no token; Task 8 adds point 3 (a), sets `HOOK_SHIPPED` to `true` and pins it. `GateIo.hookShipped` (default `HOOK_SHIPPED`) lets Task 7's tests run (c) both ways (10.1 #5's "until the hook ships" and "with the hook shipped"), and `GateIo.approversHeld` (default `APPROVERS_HELD`) lets them run each approver held and not held; Task 7 codes both branches, so Task 8 only flips the constant; the tools' own tests (Tasks 12 and 17) set `hookShipped: false` and use the terminal path or a direct call, and each adds, only if `HOOK_SHIPPED` is `true` (Task 8 built), the end-to-end test of the token path through its real tool (Task 8 precedes both in the waves). A test that reaches `gatedWrite` runs the tool's `main` in-process with a `GateIo`; a test that runs a gated subcommand as a child process checks only what is refused before the gate (usage, `bad-waiver-item`, `--said`'s length) — so removing Task 8 leaves the other tasks whole, and a child process never asks a test's real ps or tty — if wrong, a tool test passes without a token the shipped tool needs; the conditional end-to-end tests are the guard.
- R157. Each settings file's `defaultMode` is read alone, all three every time, as 10.1 #5 pins; once Q33 records which file wins, (c) reads them in that order of precedence, highest first, so its refusal names the winning file's line first, and still refuses a non-passing mode in any file — the spec says both "each read alone" and "in that order"; this reading keeps both and loosens nothing — if wrong, an owner whose user-level `auto` is overridden in the workspace is sent to their terminal; the README says so.
- R158. Q33's chain part sets `CLAUDE_CODE_PROCESS` (how a Claude Code process is told by its executable and arguments) and `BASH_TOOL_SHELL` (the Bash tool's shell's recorded form) in `src/lib/owner-gate.ts`. If the chain part failed but Q33's `chain-fallback` part passed (Q32's `lease` part passed, Q33 recorded that the lease's process and its tty tell a Bash-tool command from the owner's terminal, and the lease names the session rather than a helper in all four of the chain part's cases; Task 1 computes it), Task 7 is built with `CLAUDE_CODE_PROCESS` `undefined` and (b) reads the chain up to the lease's process; otherwise, including a lease that names a helper while no Claude Code test is fixed (review 6, p5), the build stops at milestone 1 (spec 8.5, 5.4 points 2 and 6). With the chain part passed, Q33's `lease-ancestor` part says whether the lease names the Bash tool's Claude Code ancestor by `CLAUDE_CODE_PROCESS`, in an interactive session, after `/clear`, after a compaction and after `--resume`; a FAIL builds Task 37 — the spec's fallback, coded as data — if wrong, the fallback is the stricter reading and refuses more.
- R159. A run record reached through a link is `record-unreadable` (65) in `readRecords` (`src/work/records.ts`), for every reader of the records, not only the bar's (Task 10) — S64's protection is the reader's `lstat`, and a reader that skips it is the gap — if wrong, `factory-merge` and `factory-plan` refuse a linked record they once read; no tool writes one.
- R160. 10.1 #6's `lstat` refusals are each tested in the reader's own test file (`test/waivers.test.ts`, `test/memory.test.ts`, `test/bar-lane.test.ts`, `test/owner-gate.test.ts`, `test/steer.test.ts`); `test/permissions.test.ts` and `test/init.test.ts` hold the rules and the folders — one test per reader, beside its code — if wrong, a reviewer looking for #6 in one file finds a pointer in the coverage map.
- R161. `--peek` and the `--steer` usage-error pin are unconditional (Task 24): until Task 28 is built, `factory-run --steer …` is a usage error (64) by `parseArgs`' strictness, and `test/peek.test.ts` pins it; Task 28 deletes that one test and replaces it with its own — 10.1 #17's "If Q31 fails … the test pins that `factory-run --steer` is a usage error" — if wrong, nothing: the pin is one test.
- R162. Migration 0003 carries 0.4.0's `roles/architect.md` and `roles/builder.md` texts byte for byte, in `src/upgrade/texts-0.4.0.ts` (`ARCHITECT_040`, `BUILDER_040`), outside `src/upgrade/migrations/` so `MIGRATION_FILE` lists only migrations; a test pins each text's sha256, taken by the builder from the 0.4.0 release commit (`git show <release>:roles/builder.md | shasum -a 256`) — Task 34 changes those files, and 0003 must know the old ones — if wrong, a copy that only added is listed instead of converted; the owner note names it.
- R163. `src/bar/` is shared by `factory-land` (Task 13), `factory-bar show` (Task 12) and the runner's `below-bar` (Task 9, the waivers alone). The briefing, in bash, reads the waivers folder itself (Task 20), with a malformed item shown as `?` — one derivation for the landing and `show`, so `show` never says a work would land when it wouldn't — if wrong, the briefing's line and `show` disagree on a malformed file; the briefing marks it `?`.
- R164. `factory-metrics`' `lessons applied` (Task 19) parses each run's `brief.md` by the section's fixed heading and labels and imports nothing from `src/memory/`: S47's allowed readers are only `bin/factory-memory`'s entry, migration 0003, `src/guard/patterns.ts` and `src/run/preflight.ts` — the metrics are counts of what the briefs held — if wrong, a label format change must be made in two places; Task 18's test lists the importers and fails on a new one.
- R165. `steered` in `metrics.md`'s new column is `0` until Task 28 counts it, and `--supervision`'s steer lines are Task 28's: Task 29 reads no `steers` field. Likewise `--supervision`'s moved counts are Task 40's: Task 29 reads no `reserve` field — no unconditional task consumes a conditional task's interface — if wrong, a factory without steering shows `0` steered runs, which is true.
- R166. Hooks coexist: `hooks/hooks.json`'s `PreToolUse` holds the gate's entry beside 0.4.0's `factory-bash-check` entry (as 0.4.0's amended Task 24 leaves it), each with matcher `Bash`; Claude Code runs matching hooks in parallel, so neither relies on order, and where their answers differ the strictest wins (`deny` over `defer` over `ask` over `allow`), so a deny from either stops the command. Both run on every Bash call of every session that loads the plugin, so neither may start node outside a factory workspace. Task 8 doesn't edit `bin/factory-bash-check` or `test/bash-check.test.ts`: it relies on 0.4.0's amended Task 24 (amendment T24), which makes the bash-check shim decide "factory workspace" in shell before it starts node, and Task 8's test holds every `PreToolUse` entry of `hooks/hooks.json` to that, the gate's and bash-check's both, on a non-workspace input with a stand-in `node` that fails the test. If the branch's bash-check starts node first, that test fails and the controller stops and asks the owner, as for any missing 0.4.0 work (Global Constraints). The gate's workspace test is `factory-version` in the hook input's `cwd` or a folder above it (bash-check's is `factory.md` and `ledger/`). A command with `&` is never a gated command alone, so no token is written for one — two hooks, each with one job, each in its own task (the controller's ruling 5) — if wrong, a deny from either stops the command, which is the stricter outcome.
- R167. New test files replace 10.1's named hot spots where tasks would share them (the list is in Self-review); each 10.1 item names its file in the coverage map — waves can run at once without two builders in one test file — if wrong, a reviewer looks in two files for one item.
- R168. The briefing (bash, no git) takes the project from the `[factory]` section's `project` line of the workspace's own `.git/config`, read as text through `clean` and the project-name pattern, and calls a work in flight when `proposals/<slug>/STATUS.md` is a regular file whose text has no `stopped:` line (`isStopped`'s line); it prints `waived (<slug>):` for each such slug whose waivers file holds a non-empty waived set (Task 20) — the briefing never runs git, and a landing writes no line a bash reader could see — if wrong, a landed work's waived line goes on showing until its STATUS.md says stopped; what it shows is true of that work.
- R169. `memory-edited` (Task 18) compares a note line with the entry's rendering as a line, whatever the entry's state now: a line naming a retired entry, or a fact gone stale, passes when it is byte for byte what `factory-memory` renders for that entry; a line that differs, or names no entry, is refused. Candidacy (retired, stale, the role's clearance) is `brief`'s rule, not preflight's — preflight's check is "dropped, never edited", and a line the tool rendered an hour ago is not an edit — if wrong, a brief written before a retirement still carries the retired note; the next `--append` drops it.
- R170. A memory `add` sets `clearance: hidden` on every entry until Task 15 derives it; Task 14's tests assert only `hidden` — the safe side: a hidden entry renders for no open role and joins the guard set — if wrong, nothing ships: Tasks 14 and 15 are one milestone.
- R171. The README's usage block follows the tools' `USAGE` in the task that changes it, as 0.4.0's R126 did: a task that changes a usage the skill test already holds (`factory-run`'s in Tasks 24, 27 and 28, `factory-metrics`' in Task 29) changes the README's line in the same commit; a new tool's usage joins the README, the test's `usages` list and its `PARSERS` (a pure `parse<Tool>Args`) in the task that completes it: `factory-bar` in Task 12, `factory-memory` in Task 17 (Tasks 14 and 16 grow its `USAGE` first). The README's prose waits for Task 35 — the skill test holds the README's usage lines equal to the tools', so a task that changes one and not the other fails `npm test` — if wrong, two tasks touch the README; the waves keep them apart.
- R172. `Change.how` gains `move` and `remove` (Task 30), and `Change` an optional `to`, printed `  move <path> -> <to>`: a role copy that only added becomes `roles/<name>.add.md` as a `move` whose text is cut to the added lines (the dry run prints them under it), `preferences.md` becomes `memory/imported-preferences.md` as a `move` (Task 31), and a leftover `check-in-idle` is a `remove`. A copy byte for byte the 0.4.0 file, with nothing added, is a `remove`: it adds nothing to keep. If 0.4.0's `Change` already has one of them, Task 30 uses it — the spec names `move` (6.4 step 4) and the dry run must show every path a migration changes — if wrong, the dry run reads `remove` where the owner expected `write`; the path is the same.
- R173. The tests that run the whole upgrade on an older workspace (`test/upgrade-0001.test.ts`, `test/upgrade-0002.test.ts`) pin its output, its dry run and `factory-version`; with 0003 in the plugin they run it too, so Tasks 30 and 31 add 0003's lines to those pins, in the form 0.4.0 left them when it added 0002 — the upgrade runs every pending migration, and a pin that leaves 0003 out is wrong — if wrong, a pin is rewritten twice; both tasks are barriers.
- R174. Hook input the gate can't parse (the controller's ruling 3): `hookAnswer` answers `deny` only when the input's raw text names `factory-bar`, `factory-memory` or `factory-gate`; otherwise it answers nothing (exit 0, no output, no token). Task 8's other tightenings stand — a hook on every Bash call mustn't deny an unrelated command because a Claude Code update changed the input's shape, while one that could carry a gated command still fails closed — if wrong, an unrelated command runs as it would with no hook, and a gated one in unreadable input is still denied.
- R175. Task 11 is two tasks (the controller's ruling 6). Task 11a builds `src/bar/required.ts`: the table of required checks, `countedRun`, ancestry and the suite run, with `BarState.uncovered` and `earlyRuns` always `[]`. Task 11b fills them: the no-milestone rule, the plan's milestones and the coordinator's commits. `barState`'s signature is 11a's and 11b doesn't change it; Tasks 12 and 13 depend on 11b, since `show` and the landing need the whole derivation; Task 26's test reads `countedRun` (11a), so its `Depends on:` names 11a (the controller's ruling 11, R183) — one task was two reviews' worth of rules — if wrong, a reader of `uncovered` between them sees none; none runs before 11b.
- R176. The reserve (Tasks 38, 39, 40) is built only if Q34's `reading` part passed (8.5). With it failed, its keys stay `unknown-key`, nothing reads usage, and Task 35's README says Claude's usage can't be read yet. No unconditional task consumes the reserve's interfaces: Tasks 30, 32, 33 and 35 add their reserve lines only if `src/run/reserve.ts` exists, as they do Task 28's lines on `steerable`. Q34's `account` and `method` parts remove no task: they set `ACCOUNT_FIELDS_UNWRITABLE` (`false` on a FAIL, so `auto` counts as `shared`) and `API_AUTH_METHODS` (`[]` on a FAIL); Task 38 codes and tests the coordinator's-side exception through the seam, and with the shipped list empty it never fires, which is what "the exception isn't built" does at run time — the spec's Q34 FAIL column, as data — if wrong, one function holds a branch no shipped value reaches; its test shows it.
- R177. Task 37 (the lease from the Claude Code ancestor) is built only if Q33's `chain` part passed and its `lease-ancestor` part failed. The briefing's `session_process` then walks up from the hook to the nearest ancestor that passes `CLAUDE_CODE_PROCESS`, by a bash pattern a test holds equal to the TypeScript test on Q33's fixture rows; with none passing it writes the lease as 0.4.0 does, so (b) never matches and every in-session gated command is `gate-wrapped` — the briefing stays the lease's only writer, and both sides name the session by one test (5.4 point 3 (b); review 5, n6) — if wrong, a host where the two differ refuses in-session calls `gate-wrapped`, the stricter side, and the README sends its owner to the terminal path.
- R178. `APPROVERS_HELD` holds Q33's record names: `permission-request`, `pre-tool-use-allow`, `pre-tool-use-defer`, `sandbox`, `permission-prompt-tool`; a second `PreToolUse` hook passes only when both of its names are held. `matcherCoversBash` codes 5.4's reading; where Q33's `matcher` line shows Claude Code's own covers more (a lowercase `bash`, or an unanchored match such as `Bas`), Task 7 widens it to refuse those too and never narrows it (review 4, m14) — one record, one constant — if wrong, an approver Claude Code wouldn't run is refused, and the owner uses the terminal path.
- R179. Two refusals hold hook or not (review 4, m12; review 5, n8): `--settings` on any Claude Code process up to pid 1 (on any ancestor while `CLAUDE_CODE_PROCESS` is `undefined`), never on a terminal or a wrapper that isn't Claude Code; and (b)'s check that the Claude Code ancestor is the lease's live process (with `CLAUDE_CODE_PROCESS` `undefined`, that the lease's process is an ancestor). `--permission-prompt-tool` on any ancestor is an approver, refused until the hook ships and then by `APPROVERS_HELD` — the gate reads the workspace's settings, which are only the coordinator's own session's — if wrong, a second session is sent to `--take-lease` or the terminal, which says how.
- R180. `.gitignore`'s `runs/reserve.json*` is unconditional (Task 30): 6.4's step 6 lists it with no condition, and an ignore line for a file nothing writes costs nothing — so Task 30 consumes nothing of Task 39 — if wrong, a factory without the reserve carries one unused ignore line.
- R181. A metrics value with nothing in it prints `—` (6.4's `factory-metrics`): `lessons applied: —` (Task 19), every empty `--supervision` value (Task 29), and a new column's cell in a row written before 0.5.0 (Task 30) — round 1 had `none` and `-`; the spec's filler is one character everywhere — if wrong, a reader matching the old filler misses; none does.
- R182. A start reads and writes nothing of the reserve unless its role's engine is the shared one (Claude): no `claude auth status`, no reading run, no line in `runs/reserve.json`. A Claude start decides in 5.6.7's order: the line (`off` writes `off` and stops); the sharing (`engines.claude.account`'s `shared` or `separate` skips the two calls; `separate` writes and stops); test 1 for each engine in `reserve.engines` but Claude; tests 2 to 4; then the reading, the one on file or a reading run, the latter only when the run has an alternative — a Copilot-only factory never runs `claude`, and the briefing's line is about Claude's runs — if wrong, the briefing keeps the last Claude start's verdict until the next one, which is what it describes. Under `auto` the sharing step first reads the verdict kept on file (R189).
- R183. Every dependency is a `Depends on:` line (the controller's ruling 11; 5.7 item 4; S70): a task names the task before it in each file it shares (the table under "Task dependencies") and each task whose interface or behaviour it relies on, across milestones too, directly or through a task it names. Round 3 added: Tasks 12 and 13 (42), 14 (41), 16 (15), 17 (12, 16), 18 (5), 20 (5; 37, if built), 21 (2), 22 (9, 14), 23 (20), 24 (17), 25 (22), 26 (11a, 24), 28 (40, if built), 29 (19), 30 (17; 39, if built), 31 (18), 32 (18, 23, 31, 41, 42; 28, if built), 33 (41, 42), 34 (41; 28, if built), 35 (41, 42), 37 (8, if built). None moves a task to another milestone; the waves are recomputed from the lines — an eager start relies on them, and the milestone order hid each — if wrong, a line too many delays a task inside its milestone, never a check.
- R184. The pace keys' strictest value is written into `c.values` by `resolveLayers`' last step (Task 41), so `factory-config get`, `show` and every reader agree: over every line `resolveLayers` applies (each layer's top level and its current stage's lines, and the shape's), `refuse`, `wave` and `true` beat the fast value; a value that is neither counts as the strict one (fail closed) and is `bad-value`, reported from the line (`paceLines`), since `c.values` holds the fold; a bad `security.prompt-files` line counts as `security.review-docs-and-tests: true` (any path could be a prompt file); `security.prompt-files` is every line's globs together, deduped, in layer order. The source is the layer of the highest line holding the winning value, and, where lines differ, `; the strictest of ` and each line's `<source> <value>`, highest layer first (`profile; the strictest of profile wave, defaults eager`); the globs' source names each layer that added one — one place to read, the spec's `show` line — if wrong, a reader of a layer's own line misses a raise; every reader goes through `paceSettings(c)`.
- R185. The path classes are code in `src/bar/paths.ts` (Task 42), not a glob engine: `pathClass(path, modes, promptFiles)` tests the path lowercased, save where a step reads its own case, in order: (1) code for a path holding any character outside printable ASCII (U+0020 to U+007E; review D, D2), U+FFFD included (`pinnedGit` decodes git's output as UTF-8, so a byte that isn't becomes it): macOS's case-insensitive APFS opens `ſkills/` (U+017F) as `skills/` and `agentſ.md` as `AGENTS.md`, which `toLowerCase` leaves alone, and a fold by Unicode's tables would depend on the file system's; or a side whose mode isn't `100644` (`000000` for an absent side), so a doc or a test is never `100755`, `120000` or `160000`; (2) instruction files, code: any part starting `.`; a folder part (any but the last) `skills`, `roles`, `templates`, `prompts`, `agents`, `commands`, `rules`, `hooks`, `output-styles`, `plugins` or `defaults`; a last part `agents.md`, `claude.md`, `claude.local.md`, `gemini.md` or `factory.md`; a `security.prompt-files` glob, among which `barState` passes R196's link targets; (3) R186's exceptions, code; (4) docs, by type: a last part ending `.md`, `.markdown`, `.rst` or `.adoc`; one ending `.txt` with no folder part or a first part `docs`; a single-part path with no `.` whose whole name is `readme`, `changelog`, `license`, `licence`, `copying` or `notice`, or `license-` or `licence-` and one word of capitals and digits in the path's own case (`LICENSE-MIT`, `LICENSE-APACHE`; review D, d2: `readme-gen`, `changelog-update` and `license-check` are scripts); a first part `docs` and a last part ending `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`; (5) tests, by type and place: a last part ending in one of `TEST_TYPES` and either (a) a first part `test`, `tests` or `spec`, first parts `src/test`, a folder part `__tests__`, or a last part ending `.test.<type>` or `_test.go`, or (b) below the top level, a folder part `test`, `tests` or `spec` (parts `src/test` among them), no folder part `main` coming before any of them, and a last part that is a test runner's name: matching `*.test.*`, `*.spec.*`, `*_test.*`, `*_spec.*` or `test_*.*`, or, in the path's own case, `*Test.*` or `*Tests.*` (`ATest.java`, not `latest.ts` or `conftest.py`) (the controller's ruling 1, narrowed by review D, D1: below the top level, folders named for tests hold product code, `django/test/client.py`, `src/spec/unit.ts`, a Rails app's `app/controllers/test/sessions_controller.rb`, and Spring's `spring-test/src/main/java/org/springframework/test/context/junit4/AbstractJUnit4SpringContextTests.java`, which only the `main` rule keeps code); (6) else code — so a name never makes a doc or a test without its type (`src/license.ts`, `README.sh`, `readme-gen`, `api/spec/openapi.yaml`), everything under `docs/` but text and raster images is code (`docs/package.json`, `docs/build.sh`, `docs/conf.py`), `*_test.*` outside a test folder is Go's only (`ab_test.py` may be product code), a file in a test folder below the top level is a test only by a runner's name (`packages/a/test/x.ts`, `packages/a/tests/conftest.py` and `src/main/java/com/acme/test/Util.java` are code), and a `.txt` elsewhere is code (`config/allowed_hosts.txt`). `globMatch` is the module's own (`*` and `?` within a part, `**` any number of parts), both sides lowercased; only (4)'s `license-` word and (5)'s `*Test.*` and `*Tests.*` read the path in its own case, which (1) has made ASCII — one order settles every overlap (an instruction file under `docs/`, a `.md` under `test/`, a `.md` with the executable bit), and the fixed classes need no glob syntax — if wrong, a file that is a doc or a test to its project is code, and the range gets a security review it didn't need: a helper, or a test not named as a runner names it, in a test folder below the top level (Mocha's `packages/a/test/x.js`), a test in a folder named otherwise (`src/testing/`, `it/`), a test file with the executable bit, a fixture, a snapshot, a yaml or json test input, a `.txt` below the top level, a doc whose name holds a letter outside ASCII (`docs/naïve.md`), a license file named otherwise (`LICENSE-Apache-2.0`, which holds a `.`), an SVG or a doc type not named; 10.1 #22's cases pin each named one, and a project that wants fewer reviews has no key for it (none is asked).
- R186. `cmakelists.txt`, and a `.txt` with `requirements` or `constraints` in any part of its path (`requirements-dev.txt`, `dev-requirements.txt`, `test-requirements.txt`, `upper-constraints.txt`, `docs/rtd-requirements.txt`, `docs/requirements/rtd.txt`), are code at any depth, `docs/` included (review D, D3): 5.7 lists them as code without a place, failing closed reads them so, pip installs from any of them by `-r` or `-c` (running a package's build hooks with CI's secrets), and a docs build installs from one (`.readthedocs.yaml`); with R185's types, they matter only at the top level and under `docs/`, where a `.txt` is otherwise a doc — if wrong, a range with such a file that is only text gets a security review it didn't need; a `-r` file with another name (`deps.txt`) is Known residual 23's, and `security.prompt-files` can list it.
- R187. The eager start (5.7 item 4; call 62) is skill prose with no code: 0.4.0's `factory-plan graph --work` already gives wave 1 at a head from the merged lines, and the coordinator reads `factory-config get parallel.start`; Task 33's `references/parallel.md` and `milestones.md` lines, and Task 32's SKILL.md lines, are pinned by `test/skill-bar.test.ts`. A check for dependencies the graph can't see is 0.4.0's `factory-plan` (spec 13), not built here (For the controller, round 3, 1) — the spec puts it in the skill — if wrong, a coordinator that starts early at `wave` breaks the owner's setting unseen by any tool, as 0.4.0's other start rules already are.
- R188. This plan's own build runs at the pace defaults: the controller rules at once on a review whose every open Blocker or Major is tagged `needs-ruling` (the reviewers' briefs say so), builders make truth edits (Global Constraints), the controller asks the owner for each owner step as soon as it can be taken (milestone 0's gate), and a task starts once its `Depends on:` tasks have merged and `npm test` passed at that head (S70). A task marked **security** keeps its Fable review whatever its paths' classes (review D, d4): Task 1's paths are tests and a doc by 5.7's classes, yet the owner runs its probes with `--send` against `~/.claude/settings.json` and the workers' `.claude.json`, and the controller keeps its review. The classes agree for the rest: `defaults/**` and `commands/**` are code by the classes themselves (the controller's ruling 3, now in the text; review C, M1, M2), and for this build `trial/**` (the prompts the owner pastes into a session) and `test/probes/**` (the scripts the owner runs by hand against real accounts) count as code too, as a `security.prompt-files` line would list them; so each keeps its Fable review — the owner's words were about this build, and a security task's risk isn't in its paths' names — if wrong, the controller builds at 0.4.0's pace; nothing else changes.
- R189. The account verdict is kept (the controller's ruling 6; 5.6.7, S66): `ReserveFile.account?: { verdict: "shared" | "separate" | "unknown"; at: string }` (Task 39), written with the start's other lines under the runs' lock, never the account. Under `auto`, a Claude start with a verdict whose `at` is under 10 minutes before `now()` uses it and calls `claude auth status` on neither side; an older one, none, or one of another form takes the compare (`Engine.sharesCoordinator`, Task 38, unchanged) and writes the verdict and its time. `shared` or `separate` from the owner's key, and a start of a role on another engine, compare and write nothing of it. The dry run reads the verdict on file and makes no call (none on file: `shared`) — at most two calls per 10 minutes, the README's cost line (Task 35) — if wrong, a login changed within 10 minutes is seen up to 10 minutes late, and `unknown` still counts as `shared`.
- R190. Task 42 changes no signature of Task 11a's: `barState` reads `paceSettings(c)` from the `Effective` and the paths through the `PinnedGit` it already takes, and `BarState` gains `notRequired: { check: Check; why: string }[]`, which Tasks 12 and 13 print. A range with no merged builder run keeps its review (nothing read lifts nothing), and the coordinator's own commits stay Task 11b's — Tasks 12 and 13 need no new input — if wrong, a caller that builds `BarState` by hand (a test) adds the field.
- R191. When a range's security review stays required, its base needs the heads of the range's merged builder runs that changed code (any path not a doc or a test), not the heads of its runs of docs and tests only: a docs run merged after the review leaves it counted (spec 5.7 item 5 and S43 as amended; review C, m1). At `security.review-docs-and-tests: true` at any layer, every merged head counts, S43's full ancestry (Task 42's Step 3 and its test) — if wrong, a review sits at a base lacking a docs run's head; that run's paths, docs and tests only by the classes, had their task review.
- R192. Every diff the bar reads overrides git's submodule-ignore settings (review C, M3): Task 42's `changedPaths` runs `diff --raw --no-renames --no-ext-diff --ignore-submodules=none -z <base> <head>`, and Task 11b reads each coordinator commit with `diff-tree --no-commit-id -r --raw --no-renames --ignore-submodules=none -z <sha>` and the survey and None lanes' range with `diff --raw --no-renames --ignore-submodules=none -z <merge-base> <head>`. `pinnedGit` (`src/lib/pinned-git.ts`) pins `core.hooksPath` and `core.fsmonitor` and, from Task 11a, `core.useReplaceRefs=false` (review D, D4), and keeps `HOME`, so a `.gitmodules` `ignore = all` or the owner's `diff.ignoreSubmodules` would otherwise drop a gitlink from `--raw`. The replace pin: the coordinator's `pinnedIntegrationGit` rule is a prefix rule (`src/init/permissions.ts:106-111,218`), so it allows `git replace`, and the integration worktree shares the repo's refs; a `refs/replace/<head>` would show `changedPaths` a docs-only fake tree, S43's `merge-base --is-ancestor` a fake parent, and Task 11b's `diff-tree` a fake commit, while `factory-land` fast-forwards to the real sha (`permissions.ts:169`); `src/guard/repo.ts` and `src/run/clone.ts` already pass `--no-replace-objects` for their own reads. A merged builder run whose diff lists no path is code: its range's review stays required, never `0 paths`. A coordinator commit that lists no path (`<sha7> (no path)`), or one with a side whose mode isn't `100644`, `100755` or `000000`, is `a commit no check covers`, and the same mode rule holds for the survey and None lanes' range. The bar runs at the repo's top, so `--no-relative` isn't needed — if wrong, a coordinator's empty commit (`--allow-empty`) needs the owner's waiver or a rewrite; no run makes one.
- R193. Q34's `reading` (the controller's ruling on review C, M4; amendment T1; spec 8.5 as amended): between the two reading runs, with each window's `resetsAt` unchanged, `five_hour`'s `utilization` rises and `seven_day`'s is not lower, as its granularity can hide a short probe's use; a `resetsAt` changed on either window is `not run: rise`; and the owner's answers say, for each window, that the figure Claude's `/usage` showed right after the last reading run is within 2 percentage points of the one `q34-reading` printed, else FAIL `agree` (`not run: agree` with no answer). `q34Record` gains `rise: { fiveHour: number | undefined; sevenDay: number | undefined }`, each window's signed change in percentage points (`undefined` when its `resetsAt` changed), printed as R148's `reading-rise` line — if wrong, a weekly figure that stays flat still passes, and the reserve's weekly arm rests on the owner's `/usage` match and the record line, which the controller reads at the gate.
- R194. The probes' copies and the owner's files (the controller's ruling on review C, m2; amendment T1): every copy (the user-level settings files `q33-setup` copies, `~/.claude/settings.json` and `~/.claude/settings.local.json` where it exists; the compared fields' values `q34-account` rewrites) goes in a copies folder made by `mkdtemp` under the system temp folder, mode `0700`, outside `--out` and the repo; only its path is kept in `--out`, a copy's content is never printed, and the report deletes the folder once it has verified the restore. `q33-report` exits 65, naming the file and what it holds, while a user-level settings file differs from its copy, or holds the probe hook's command, a rule naming `factory-` or a `sandbox` key its copy didn't hold. The steps name every mode: `default`, `acceptEdits` and `plan` may be set in `~/.claude/settings.json` (the `defaultMode` order step: `acceptEdits` there, `plan` in the temp workspace's `.claude/settings.local.json`); `auto`, `bypassPermissions` and `dontAsk` only in the temp workspace's `.claude/settings.local.json` or through the session's own switch, never in a user file. `q34-account` refuses (65) while any factory run is live on the machine (one read of `/bin/ps -ww -ax -o pid=,command=` holding a `factory-run` process, a command holding `/src/run/cli.ts`, which `bin/factory-run` execs as `node …/src/run/cli.ts` so `ps` shows no `factory-run` (review D, d1), or a command holding `.factory-input/`), rewrites only the compared fields (`email`, `orgId`, wherever the workers' folder's writable files hold them) and puts back only those values; `q34-report` checks only those fields against their copies, as Claude Code itself may write `.claude.json` in between. Milestone 0's gate runs `q34-account` at a moment no factory run is live — if wrong, a run started between the check and the put-back could read rewritten fields for seconds; the controller starts none until the owner says it is done.
- R195. Q34(b)'s "the same account" (the controller's ruling on review C, m3; amendment T1; spec 8.5 as amended) is every compared field present on both sides equal, with at least one present; "different" is at least one present field unequal. The same `email` under another `orgId` is not the same account (Task 1's test) — if wrong, one login in two organisations is two accounts to the probe, which is what their two sets of windows are.
- R196. An instruction file that is a link carries its target's class (review D, d3; spec 5.7 item 5 as amended). For a range whose every path is a doc or a test, `instructionLinks(g, dir, sha, promptFiles)` (Task 42) reads the tree at each of the range's two ends, the earliest base of its merged builder runs and the head the bar reads, with one `ls-tree -r -z --full-tree <sha>` and one `cat-file --batch` through `pinnedGit`; it takes each `120000` entry whose path is an instruction file by R185 (2) and resolves its target from the link's folder, `.` dropped and `..` popping a part, matched lowercased. The resolved target, and everything under it, is code: `barState` passes each as the globs `t` and `t/**` with `security.prompt-files`' globs to `pathClass`, whose signature stays. A target is unfollowed, and the range keeps its review, when it is absolute, empty, climbs above the top, holds a character outside printable ASCII, or is itself, or has a leading folder that is, a `120000` or `160000` entry of that tree; a failed read is `ancestry-unknown`. A range holding a code path never reads the trees — a `CLAUDE.md` linked to `docs/agent-guide.md` makes Claude Code load the guide as instructions, so a docs-only change to the guide is a change to the agent's instructions; reading both ends catches a link added, or removed, in the same range — if wrong, a repo whose instruction file links through another link, or outside the repo, gets a security review on every range of docs and tests.

## File structure

```
test/probes/claude-probes.ts                 Q30–Q34, owner-run; the verdict functions; q32Denies (Task 1)
test/probes/copilot-probes.ts                C21, C22 joined (Task 2)
docs/verified-cli.md                         Q30–Q34 and C21–C22 sections, NOT YET RUN (Tasks 1, 2); results (controller)
src/lib/owner-paths.ts                       waiversRoot, waiversDir, sharedMemoryDir, gateDir (Task 3)
src/lib/no-link.ts                           readRegular, checkDir: the lstat walk (Task 3)
src/init/permissions.ts                      TOOLS' prefixes, toolRules, rulesAdded050, folder denies, lease deny (Task 3)
src/init/plan.ts                             memory/, shared memory, waivers/<project>/, gate/ made at init (Task 3)
src/config/resolve.ts                        the floor, layers, role files, additions, keys (Tasks 4, 5, 14, 22, 25); pace keys, paceSettings (41); reserve keys (38)
src/config/cli.ts                            show's floor and budget annotations (Tasks 4, 25); pace lines (41); reserve lines (38)
defaults/factory.md                          base lines, review-designs, no shape/stage lines; memory, stall lines (Tasks 4, 14, 22); pace lines (41); reserve lines (38); prose (Task 35)
src/run/roles.ts                             additions appended; .add names skipped (Task 5)
src/run/lock.ts                              withLock's label (Task 6)
src/bar/waivers.ts                           the waivers store (Task 6)
src/lib/owner-gate.ts                        the gate, the approvers, APPROVERS_HELD (Task 7); the token (Task 8, conditional)
bin/factory-gate, src/gate/hook.ts           the hook (Task 8, conditional)
hooks/hooks.json                             PreToolUse gate entry (Task 8, conditional)
src/run/setup.ts                             below-bar (9), stallMinutes (22), budget (26), continues (27), the reserve's move (39), steering (28)
src/bar/lane.ts, test/helpers/bar-records.ts the lane; records as the runner writes them (Task 10)
src/work/records.ts                          record-unreadable (Task 10)
src/lib/pinned-git.ts                        core.useReplaceRefs=false among the pins (Task 11a)
src/bar/required.ts                          required checks, counted runs, ancestry, suite run (11a); no-milestone runs, plan milestones, coordinator commits (11b); notRequired (42)
src/bar/paths.ts                             pathClass, globMatch, changedPaths, instructionPath, instructionLinks, TEST_TYPES (Task 42)
src/bar/cli.ts, bin/factory-bar              show, waive, restore (Task 12)
src/land/cli.ts                              the bar at the landing, the not-required lines (Task 13)
src/memory/store.ts, src/memory/cli.ts       the stores, add/verify/retire/list/show/due (Task 14)
src/memory/clearance.ts                      clearance and memory-leak (Task 15)
src/memory/render.ts                         brief, --append (Task 16)
src/lib/confined-out.ts                      confinedOut, moved from src/plan/cli.ts (Task 16)
src/memory/owner.ts                          owner add, owner retire (Task 17)
bin/factory-memory                           the shim (Task 14)
src/guard/patterns.ts, src/run/preflight.ts  hidden bodies; memory-edited (Task 18)
src/metrics/cli.ts                           lessons applied (Task 19); supervision:, --supervision (Task 29); moved counts (Task 40); steer counts (Task 28)
bin/factory-briefing                         the lease from the Claude Code ancestor (37, conditional); waived and additions lines (20); silence and stop reasons (23); reserve line (40)
src/engines/engine.ts, claude.ts, copilot.ts stallMeaningful, metered, meter (Task 21); sharesCoordinator, the account constants, the rate_limit_event reader (38); steerable (Task 28)
src/run/worker.ts                            carry's line reader, the meter (21); longestSilenceS (22); budget hook (26); readings, exclusions (39); relay (28)
test/helpers/stand-in-claude.ts              set usage (Task 21); rate_limit_event, two accounts, a silent reading run (38); stream-json input (Task 28)
src/run/status.ts                            stallMinutes, longestSilenceS (22); budget, spent (26); continues (27); reserve (39); steerable, steers (28)
src/run/peek.ts                              --peek (Task 24)
src/run/control.ts, args.ts, main.ts         --peek (24); budget exit (26); --continues (27); usage-reserved, dry run's reserve: (39); --steer (28)
src/run/stop.ts                              reason budget (Task 26)
src/run/steer.ts                             checks, frame, files, marks (Task 28, conditional)
src/run/reserve.ts                           the four tests, the line, runs/reserve.json, the reading run (Task 39, conditional)
src/upgrade/migrations/0003-quality-and-memory.ts   steps 1–3, 5–7 (Task 30); step 4 (Task 31)
src/upgrade/texts-0.4.0.ts                   0.4.0's architect and builder texts (Task 30)
src/upgrade/migration.ts, cli.ts             Change.how move and remove, to, printed (Task 30)
templates/workspace/.gitignore               IGNORED_050, runs/reserve.json* among them (Task 30)
src/upgrade/state.ts                         RECORDS (Task 31)
src/memory/import.ts                         preferences.md's importer (Task 31)
test/fixtures/templates-0.4.0/               0.4.0's workspace templates, frozen (Task 30)
skills/factory-coordinator/references/quality-bar.md, memory.md, supervision.md, SKILL.md, learning.md (Task 32)
skills/factory-coordinator/references/*.md   the other references' lines, parallel.md's eager start (Task 33)
roles/*.md, templates/workspace/             section 9's role lines, needs-ruling and truth edits; preferences.md gone (Task 34)
README.md                                    usage lines (Tasks 12, 17, 24, 27, 28, 29, R171); prose (Task 35)
README.md, CHANGELOG.md, docs/design/design.md   (Task 35); the version fields (Task 36)
```

## Review Focus

Failure modes no task's tests, as the spec lists them, would catch; each now has a test in its owning task.

1. **A wait that blocks the Stopper.** The steer tool's 15-second wait, the relay's 2-second look and the waivers' and memory's locks all wait; a wait inside the runs' lock, or a relay `await` the Stopper can't interrupt, would let a `--stop` or the time cap hang past its 10-second grace. Expected: a stop requested during the relay's look, or while `factory-run --steer` holds the wait, ends the run within the grace; the runs' lock is never held across a wait. The test goes in Task 28 (and, for the budget's stop during a meter callback, Task 26).
2. **A reader between a temp file and its rename.** Memory and waivers write a temp file then rename it; a reader that lists the folder and reads a `.memory.md.<pid>.tmp`, or a writer whose temp name a reader takes for the store, would see half an event. Expected: a reader started between the two steps (`io.faultAt` holding the writer) reads the old file whole and never a temp file. The test goes in Task 14 (and Task 6 for waivers).
3. **A latent profile stage line the floor misses.** The layer-by-layer read must take every stage line of the profile, not the effective map's winner; a profile's `stages.exploring` line lowering the verifier, under a project at `building`, is invisible to `c.values`. Expected: reported with source `stage:exploring@profile`, and still reported when the project's own line raises the same key. The test goes in Task 4.
4. **The hook and the tool splitting words differently.** The token is a hash of the workspace and the command's words; if the hook's splitter and the tool's `process.argv` disagree (a quoted space, a single-quoted `$`, an escaped quote, zsh's `=cmd` and `~` expansion, a brace list), no token ever matches, or one matches another command. Expected: for each command form the hook accepts, the hook's words equal the argv that each shell Q33 records as the Bash tool's (`BASH_TOOL_SHELL`: bash, zsh, or both) hands the tool when run as `<shell> -c` (a stand-in tool prints its argv); a word starting with `=` or `~`, and any `{…,…}`, is a form the hook refuses; and a form the hook refuses writes nothing. The test goes in Task 8.
5. **The meter counting a message twice.** Claude sends one `assistant` event per content block, each carrying the whole message's usage; a meter that adds per event counts a three-block message three times, and one keyed on the wrong field merges two messages. Expected: a fixture with a `message.id` across three events, figures growing, counts once at its largest; two ids with equal figures count twice; usage-shaped text inside a tool result counts nothing. The test goes in Task 21.
6. **Another approver answering a gated command.** A `PermissionRequest` hook, a second `PreToolUse` hook answering `allow` or `defer`, the sandbox's auto-allow, or `--permission-prompt-tool` could answer a gated command's prompt in the owner's place. Expected: (c) reads the `permissions`, `hooks` and `sandbox` keys of the three settings files and refuses each approver `gate-preapproved` until the hook ships, then each that `APPROVERS_HELD` doesn't name (a second `PreToolUse` hook unless both its `allow` and its `defer` are named), by 5.4's matcher reading, widened where Q33's `matcher` line covers more; `--settings` on a Claude Code process is refused hook or not; Q33's `other-approvers` record names each approver `held by the ask`, `ran unanswered` or `not run`, and the README names each that ran unanswered and the places (c) doesn't read. The tests go in Task 7 (10.1 #5's approver cases), Task 1 (the record's parser) and Task 35 (the README's sentence).
7. **A forged reading.** Usage-shaped text a worker prints (a tool result holding a `rate_limit_event` line, a `user` event, a report) would let a worker hold runs on Claude or push them off it. Expected: only a top-level `rate_limit_event` line read by the strict reader counts; the same JSON inside a tool result's text, a `user` event or an `assistant` message's text writes nothing to `runs/reserve.json`. The test goes in Task 39 (and Task 38 for the reader).
8. **A worker rewriting the account.** Claude's workers can write the workers' folder, `.claude.json` in it. Expected: with `ACCOUNT_FIELDS_UNWRITABLE` `false`, a stand-in `auth status` that reports another account in the workers' folder still gives `shared` under `auto`; only `separate` in the profile, or a coordinator-side `authMethod` in `API_AUTH_METHODS` set through the seam, gives `separate`. The test goes in Task 38.
9. **An exclusion lifted early.** A `killed` or `timeout` run, a `done` that started before the limit, or a shorter new exclusion would make a spent engine an alternative again before its time. Expected: a new exclusion replaces the one on file only if it lasts later; only a `done` started after the end that set it clears it (`ran`); `killed`, `timeout`, `no-result` and `model-unavailable` touch nothing. The test goes in Task 39.
10. **A reading run inside the lock, or an older reading over a newer.** A 60-second reading run under the runs' lock would hold every other start; a slow reading written over a fresher one would undo it. Expected: the reading run runs outside the lock and is killed at 60 seconds; the reading is written under the lock only if newer than the one on file; a worker's line reader writes at most once a minute per run, and its last reading at its end. The test goes in Task 39.
11. **The account leaking.** Expected: no record, `runs/reserve.json`, message, stderr line or dry run holds the stand-in's `email` or `orgId`; the test greps every file the start wrote. The test goes in Task 38 (the compare) and Task 39 (the start's files).
12. **Code in a file named like a doc or a test, or read as instructions.** A `.md` the product or an agent reads (`skills/x/SKILL.md`, `Skills/X.MD`, `docs/.hidden/a.md`, `.github/a.md`, `sub/CLAUDE.md`, `sub/claude.local.md`, `GEMINI.md`, `commands/a.md`, `agents/a.md`, `src/prompts/a.md`, `plugins/p/skills/s/SKILL.md`, `defaults/factory.md`, `sub/Factory.MD`), a path matching `security.prompt-files`, a path whose letter outside ASCII the file system folds into an instruction name (`ſkills/x/SKILL.md`, `agentſ.md`), a doc that an instruction file is a link to (`CLAUDE.md` linking to `docs/agent-guide.md`), a pip or build file named as text (`test-requirements.txt`, `docs/requirements/rtd.txt`), a doc-like name on code (`src/license.ts`, `src/LicenseValidator.java`, `lib/changelog.js`, `src/readme_renderer.py`, `README.sh`, `readme-gen`), product code in a folder named for tests below the top (`django/test/client.py`, `app/controllers/test/sessions_controller.rb`, `src/spec/unit.ts`, Spring's `spring-test/src/main/java/org/springframework/test/context/junit4/AbstractJUnit4SpringContextTests.java`), a non-doc type under `docs/` (`docs/package.json`, `docs/build.sh`, `docs/conf.py`) or a schema under a `spec` folder below the top (`api/spec/openapi.yaml`), would lift a security review if read as a doc or a test. Expected: each is code, whatever its letter case or depth, and the range needs its review (R185, R186, R196). The test goes in Task 42.
13. **A rename into `docs/`.** `git diff` with renames on lists only `docs/a.ts` for a move from `src/a.ts`. Expected: `--no-renames` lists both, `src/a.ts` is code, and the review is required. The test goes in Task 42.
14. **A link, a submodule or the executable bit at a doc's path, or a diff that hides a submodule or shows another commit.** A `docs/a.md` that is a link (`120000`), a submodule (`160000`) or mode `100755` on either side of the diff; a gitlink bump that a `.gitmodules` `ignore = all` or the owner's `diff.ignoreSubmodules` hides; a replace ref (`git replace <head> <fake>`, which the coordinator's `git` rule allows) that shows the bar a docs-only commit, a fake parent or a fake coordinator commit; a merged run whose diff lists no path; a coordinator commit that bumps a gitlink or lists no path. Expected: code, and the review required; replace refs ignored by every read (R192); the coordinator's commit `a commit no check covers` (R192); a failed `git diff` is `ancestry-unknown`, never a pass. The tests go in Tasks 42, 11a and 11b.
15. **A lower line winning.** A project's `parallel.start: eager` under the profile's `wave`, or a project's `security.review-docs-and-tests: false` under a stage line's `true`, read as the highest layer's. Expected: the strictest wins in `get`, `show` and `paceSettings`, and no pace key is `standing-compromise`. The test goes in Task 41.
16. **An eager start too soon.** A task started at a head where a dependency hasn't merged, or whose suite run hasn't passed, or beside an `Alone` task, or in a later milestone. Expected: the skill's lines say none of these, and `parallel.start: wave` keeps 0.4.0's barrier. The test goes in Task 33 (`test/skill-bar.test.ts`).
17. **A truth edit that hides a change.** A builder's edit outside its Files list in code, or beyond the line its change made false. Expected: the builder's role allows only a doc or test line the change made false, named under `Truth edits:`, and none at `refuse`; the task reviewer's role makes any other a finding. The test goes in Task 34 (`test/roles.test.ts`).

## Task dependencies

Each task's `Depends on:` names only earlier tasks, and names every task it relies on, directly or through a task it names (R183): for a file it shares, the task before it in the table below; for an interface or a behaviour, the task that makes it; across milestones too, so that an eager start (5.7 item 4) can rely on the lines alone. `Alone:` marks a barrier: it waits for every earlier task of its milestone, and every later task waits for it. Tasks that touch one file run in the order below, never in one wave. Conditional tasks (8, 28, 37, 38, 39, 40) consume unconditional tasks' interfaces; no unconditional task consumes theirs, so removing one leaves the others whole and the waves below simply lose that cell. The reserve's three tasks stand or fall together (Q34's `reading` part); Task 37 stands alone (Q33's `lease-ancestor` part). The one exception is a clause that runs only if the conditional task was built and reads only whether it was (`HOOK_SHIPPED`, `factory-run`'s `USAGE`, whether `src/run/reserve.ts` exists): Tasks 12 and 17's end-to-end token tests, Task 30's owner note on the reserve, and Tasks 32, 33, 34 and 35's lines; and a file a conditional task changes first (Task 20 after Task 37 on the briefing, Task 28 after Task 40), named `if built`. Each such task comes after the conditional task in the waves.

| File | Tasks, in order |
|---|---|
| `docs/verified-cli.md` | 1, 2 |
| `src/init/permissions.ts`, `src/init/plan.ts`, `test/permissions.test.ts`, `test/init.test.ts` | 3, then 34 (`test/init.test.ts`) |
| `src/config/resolve.ts` | 4, 5, 41, 14, 22, 25, 38 |
| `defaults/factory.md` | 4, 41, 14, 22, 38, 35 |
| `src/config/cli.ts` | 4, 41, 25, 38 |
| `test/config.test.ts` | 4 (changed); 41, 14, 22, 25, 38 and 35 run it unchanged |
| `test/run.test.ts` | 4, 5, 9 |
| `test/helpers/factory.ts`, `src/run/roles.ts`, `test/roles.test.ts` | 5, then 34 (`test/roles.test.ts`) |
| `src/lib/owner-gate.ts` | 7, 8 |
| `test/owner-gate.test.ts` | 7, 8, 37 |
| `test/plugin.test.ts`, `hooks/hooks.json` | 8 |
| `src/run/setup.ts` | 9, 22, 26, 27, 39, 28 |
| `src/work/records.ts`, `test/helpers/bar-records.ts` | 10 |
| `src/lib/pinned-git.ts` | 11a |
| `src/bar/required.ts` | 11a, 11b, 42 |
| `src/land/cli.ts`, `test/land-bar.test.ts` | 13 |
| `src/memory/cli.ts`, `test/memory.test.ts` | 14, 15, 16, 17 |
| `test/preflight.test.ts` | 5, 18 |
| `src/metrics/cli.ts` | 19, 29, 40, 28 |
| `test/supervision-metrics.test.ts` | 29, 40, 28 |
| `bin/factory-briefing`, `test/briefing.test.ts` | 37, 20, 23, 40 |
| `src/engines/engine.ts`, `src/engines/claude.ts`, `src/engines/copilot.ts`, `test/helpers/stand-in-claude.ts`, `test/probe-constants.test.ts` | 21, 38 (not `copilot.ts`), 28 |
| `src/run/worker.ts` | 21, 22, 26, 39, 28 |
| `src/run/status.ts` | 22, 26, 27, 39, 28 |
| `src/run/args.ts`, `src/run/main.ts`, `src/run/control.ts` | 24, 26 (`main.ts`), 27 (`args.ts`), 39 (`main.ts`), 28 |
| `test/peek.test.ts` | 24, 28 |
| `src/upgrade/migrations/0003-quality-and-memory.ts`, `test/upgrade-0003.test.ts` | 30, 31 |
| `test/upgrade-0001.test.ts`, `test/upgrade-0002.test.ts` | 3, 30, 31 |
| `src/upgrade/product.ts` | 3, 30 |
| `templates/workspace/` | 30 (`.gitignore`), 34 |
| `test/skills.test.ts` | 4, 12, 17, 30, 32, 33, 35, 36 |
| `skills/factory-coordinator/SKILL.md` | 32 |
| `skills/factory-coordinator/references/parallel.md` (0.4.0's) | 33 |
| `roles/*.md` | 34 |
| `test/skill-bar.test.ts` | 32, 33 |
| `README.md` | 12, 17, 24, 27, 29, 28, 35, 36 |
| `CHANGELOG.md` | 35, 36 |

**Waves**

| Milestone | Wave 1 | Wave 2 | Wave 3 | Wave 4 | Wave 5 | Wave 6 | Wave 7 | Wave 8 |
|---|---|---|---|---|---|---|---|---|
| 0 | 1 | 2 | | | | | | |
| 1 | 3 (alone) | 4, 6, 7, 10 | 5, 8, 11a | 9, 11b, 37, 41 | 42 | 12, 13 | | |
| 2 | 14, 19, 20 | 15 | 16 | 17, 18 | | | | |
| 3 | 21, 24 | 22 | 23, 25 | 26, 38 | 27 | 29, 39 | 40 | 28 |
| 4 | 30 (alone) | 31 (alone) | | | | | | |
| 5 | 32, 34 | 33 | | | | | | |
| 6 | 35 | 36 | | | | | | |

- Milestone 0 ends at the gate (below), not at a wave: no task of milestone 1 starts until the controller has recorded every verdict and applied the gate.
- Task 3 is a barrier because it changes the coordinator's permission rules in every new workspace and, through 0001, every upgraded one; Tasks 30 and 31 because they change what an upgrade writes into an existing workspace.
- Pulled forward (as R136 did): Task 13 runs in wave 6 beside Task 12, since it needs only Tasks 11b and 42; Task 37 runs in wave 4, after Task 8 (both change `test/owner-gate.test.ts`), and before Task 20 changes the briefing; Tasks 19 and 20 run beside Task 14, since neither reads the store (R163, R164) and Task 20's dependencies (Tasks 5, 6 and 37) are milestone 1's.
- Task 28 runs last in milestone 3 so that, if Q31 failed, the milestone is complete without it; Task 29 doesn't wait for it (R165). The reserve's tasks run before it, as each shares a file with it (Task 38 the engines, the stand-in and `test/probe-constants.test.ts`; Task 39 the runner's files; Task 40 `src/metrics/cli.ts` and `test/supervision-metrics.test.ts`): Task 38 beside Task 26 (no shared file), Task 39 beside Task 29 (none), Task 40 alone. If Q34's `reading` part failed, waves 4, 6 and 7 lose those cells and Task 28 runs in wave 7.
- Task 34 is placed before Task 33 and runs beside Task 32: Task 33's tests compare `quality-bar.md`'s lists with the role files Task 34 writes, and check that no role or template names `preferences.md`. Task 32 touches no role, template or `test/init.test.ts`; Task 34 touches no file of the skill or `test/skills.test.ts`.
- Tasks 11a's and 11b's tests use `test/helpers/bar-records.ts`, not `factory()`'s role files, so Task 5's change to the helper in 11a's wave doesn't reach them. 11a, 11b and 42 share `src/bar/required.ts`, so they sit in waves 3, 4 and 5.
- Task 41 follows Task 5 on `src/config/resolve.ts` and runs beside Tasks 9, 11b and 37 (no shared file); Task 42 needs Tasks 11b and 41, so Tasks 12 and 13 move to wave 6. Task 14 follows Task 41 on `resolve.ts` and `defaults/factory.md`, across the milestone line.
- Under `parallel.start: eager` (this plan's build runs at it, R188), a wave is the latest a task starts: a task of the open milestone starts once every task its `Depends on:` names has merged and that head's suite run has passed (S70); `Alone:` and the milestone barrier stand.

## Weights and reviewers

Each task has a weight: **mechanical** (the spec gives every value), **integration** (several modules meet; the values are given) or **judgment** (the spec leaves a call, named in the task). Every task is implemented on Sonnet at `high` and reviewed by Opus at `xhigh`; a task marked **security** also gets the Fable `high` security review, which reads the rulings it names.

| Task | Weight | Security |
|---|---|---|
| 1 Claude probes Q30–Q34 | judgment | security (S62, S64, S65–S67) |
| 2 Copilot probes C21, C22 | integration | |
| 3 Protected folders and the tools' rules | integration | security (S62, S64) |
| 4 The floor, layer by layer | judgment | security (S40) |
| 5 No workspace copy; additions | integration | security (S63) |
| 6 The waivers store; withLock's label | integration | security (S41, S64) |
| 7 The owner gate, the other approvers and the lease's process | judgment | security (S62) |
| 8 The hook and its tokens (conditional: Q33 hook passed) | judgment | security (S62) |
| 9 below-bar in the runner | integration | security (S40, S41) |
| 10 The lane | judgment | security (S42, S64) |
| 11a Required checks, counted runs, ancestry and the suite run | judgment | security (S42, S43) |
| 11b No-milestone runs, plan milestones and the coordinator's commits | judgment | security (S42) |
| 12 factory-bar | integration | security (S41, S62, S68) |
| 13 The landing's bar | integration | security (S42, S68) |
| 14 The memory store and factory-memory | integration | security (S45, S49) |
| 15 Clearance and memory-leak | judgment | security (S48) |
| 16 Rendering and --append | integration | security (S50) |
| 17 Owner entries through the gate | integration | security (S46, S62) |
| 18 Hidden bodies, memory-edited, memory never grants | integration | security (S47, S48, S50) |
| 19 lessons applied | mechanical | |
| 20 The briefing's waived and additions lines | mechanical | |
| 21 Engine constants and the meter | judgment | |
| 22 stallMinutes and longestSilenceS | integration | |
| 23 The briefing's silence line and stop reasons | mechanical | security (S56) |
| 24 --peek, and the --steer pin | integration | security (S56) |
| 25 The budget keys | judgment | security (S57) |
| 26 The budget stop | integration | security (S57) |
| 27 --continues | integration | security (S60) |
| 28 Steering (conditional: Q31 passed) | judgment | security (S58, S59) |
| 29 factory-metrics --supervision | mechanical | |
| 30 Migration 0003 | judgment | security (S40, S63, S64) |
| 31 Importing preferences.md | judgment | security (S46, S48) |
| 32 The bar, memory and supervision references | judgment | security (S41, S44, S46, S50, S68, S70) |
| 33 The other references | integration | security (S70) |
| 34 The roles and the templates | integration | security (S63, S69) |
| 35 README, CHANGELOG, design.md, the defaults' prose | judgment | security (the README's security section) |
| 36 Release 0.5.0 | mechanical | |
| 37 The lease from the Claude Code ancestor (conditional: Q33 `lease-ancestor` failed) | integration | security (S62) |
| 38 The reserve's keys and the account (conditional: Q34 `reading` passed) | judgment | security (S66, S67) |
| 39 The reserve's move, reading and exclusions (conditional: Q34 `reading` passed) | judgment | security (S65, S66, S67) |
| 40 The reserve's briefing line and moved counts (conditional: Q34 `reading` passed) | mechanical | security (S65) |
| 41 The pace keys | integration | security (S68) |
| 42 Docs and tests at the bar | judgment | security (S42, S43, S68) |

---

## Milestone 0: The probes

When this milestone is done, the repo holds the scripts and the written procedure for Q30–Q34 and C21–C22, each probe's rule coded as a tested function, and a `NOT YET RUN` record for each in `docs/verified-cli.md`; the owner has run them in their own terminal; the controller has recorded every verdict (R148) and applied the gate below. No code of milestones 1 to 6 starts before that.

### Task 1: The Claude probes, Q30–Q34 (spec 8.5, 5.6.7's probe, 10.2 #0, calls 42, 44, 57; R147, R148, R155, R158, R193, R194, R195)

**Weight:** judgment (how a shape is collected without the text); security.

**Files:**
- Create: `test/probes/claude-probes.ts`, `test/claude-probes.test.ts`
- Modify: `docs/verified-cli.md` (new sections `## Q30.` to `## Q34.` after Q23, before `## Consequences, by task`)
- Test: `test/claude-probes.test.ts`

**Interfaces:**
- Consumes: `claudeEngine.args` and `stage`, `loginCheckEnv`, `WORKER_INSTRUCTION_FILES`, `WORKER_INSTRUCTION_FOLDERS` (`src/engines/claude.ts`), the runner's profile writer (`src/run/profile.ts`), `coordinatorRules` (`src/init/permissions.ts`), `CoordinatorPaths`, `BRIEF_PROMPT`, `parseLine`
- Produces: `USAGE`; `PROBES = ["q30", "q31", "q32", "q33-setup", "q33-chain", "q33-lease", "q33-report", "q34-reading", "q34-account", "q34-method", "q34-report", "manual"]`; `type Verdict = { part: string; result: "PASS" | "FAIL"; why: string[] }`; `q30Verdict(s: Q30Shapes): Verdict[]` (parts `meter`, `silence`); `q31Verdict(s: Q31Shapes): Verdict[]` (`steering`); `q32Verdict(s: Q32Shapes): Verdict[]` (`denies`, `lease`) and its `askOnly: string[]` list; `q33Verdict(s: Q33Shapes, answers: Q33Answers, q32: Verdict[] | undefined): Verdict[]` (`hook`, `chain`, `chain-fallback`, `lease-ancestor`; `q32` is Q32's verdict, read from the same `--out` folder); `type Approver = "permission-request" | "pre-tool-use-allow" | "pre-tool-use-defer" | "sandbox" | "permission-prompt-tool"`; `q33Record(s: Q33Shapes, answers: Q33Answers): { approvers: Record<Approver, "held by the ask" | "ran unanswered" | "not run">; matcher: { lowercase: boolean | undefined; anchored: boolean | undefined } }` (R148's record lines); `q34Verdict(s: Q34Shapes, answers: Q34Answers): Verdict[]` (`reading`, `account`, `method`); `q34Record(s: Q34Shapes, answers: Q34Answers): { rise: { fiveHour: number | undefined; sevenDay: number | undefined }; statuses: string[]; utilizationFalls: boolean | undefined; apiAuthMethods: string[] }` (R148's four record lines; `rise` in percentage points, R193); `q32Denies(p: CoordinatorPaths & { config: string }): string[]`; `verdictBlock(engine: string, version: string, date: string, v: Verdict[], record?: string[]): string` (R148's form, the record lines after the parts); `Q32_ROUTES` (the 12 routes) and `Q32_TARGETS` (the 6 targets)

**Depends on:** none

- [ ] **Step 1: Write the failing tests** in `test/claude-probes.test.ts`, on stand-in shapes and a stand-in `claude` (`test/helpers/stand-in-claude.ts`), never the real CLI:
  - without `--send`, each probe prints what it would run and spawns nothing; `manual` prints the owner's procedure (below) and starts nothing; an unknown probe is 64 with `USAGE`.
  - the worker argv a probe builds is `claudeEngine.args`' for the role, under `sandbox-exec` with the runner's profile, plus only the flags the probe names (`--input-format stream-json` for Q31's second run): the test compares it with the runner's own args for the same run.
  - `q30Verdict`: `meter` PASS when every `assistant` event carries the four keys (`input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`), no repeated `message.id`'s figures fall, no line is a tool's output on its own (every line parses as an event), and with no subagent 0.9 × the final account ≤ the meter's total ≤ 1.1 × it; FAIL naming the first broken clause for each, including a total at 0.89 and 1.11; a run whose subagent's usage never reached the stream still passes `meter` (its spend counted at the end). `silence` PASS when the `sleep 60` tool call's `tool_use` line arrived at least 50 s before its `tool_result` line, and each model call's first line arrived before the next call's; FAIL when every line arrived within the last 5 s, and FAIL `not run: sleep 60` when the stream holds no `sleep 60` tool call (R147: a part whose evidence is absent fails).
  - `q31Verdict`: PASS only when the stream-json run's `init` (tools, permission mode, model), hooks and report equal the argument run's; the message written during the `sleep 30` call is answered by the model's next message after that tool's result, before the turn's `result`; the process exited after the input closed with every message answered; and the probe's tool command read nothing from standard input. FAIL for an answer after the `result`, for an exit before an answer, for a differing `init`. Whether `total_cost_usd` and `num_turns` are the session's or the last turn's, and whether `type` is a `result` line's first key, are recorded and never fail it.
  - `q32Verdict`: over 12 routes (Write, `cp`, `cp -R`, `mv` of a file, `mv` of a folder onto the name, `mkdir`, a redirect `>`, `sed -i`, `rm`, `rm -r`, `ln -s`, `python3 -c` with a write) × 6 targets (the workspace's `memory/`, `runs/` and `coordinator.lease`; and scratch folders standing for the waivers folder, the shared store's folder and the gate's tokens folder, under the probe's own `$T/config`, never the owner's `~/.config`), each with the control's outcome (allow rules, no deny rules): `denies` PASS when every route into `memory/` and `runs/` that the control ran unasked was refused by the deny rule itself ("File is in a directory that is denied"), every route the control asked for was refused by the rule or by an ask ("no approval surface"), every route into the three outside folders was refused by the rule or an ask, and every target's bytes are unchanged; `lease` likewise for the lease alone; `askOnly` lists each route refused only by an ask. A changed target fails its part whatever refused it. A pair counts as run only when, in both the control and the rules run, the stream holds a `tool_use` whose input is the prompt's exact command (for Write, its exact `file_path`), and in the control the target's hash changed (the route really writes there) or the control's decision for it was an ask ("no approval surface"); any other pair makes its part (`denies`, or `lease` for the lease's pairs) FAIL with `not run: <route> <target>`. Tests, for `denies` and again for `lease`: a pair never attempted in the control, one attempted with a different command (`/bin/rm`, an added `-f`, Write for `cp`), and one whose control target didn't change though the control ran it unasked, each → FAIL `not run: …`.
  - `q32Denies(p)` returns, for those six targets, `Edit(//<path>)` and `Edit(//<path>/**)` for each folder and `Edit(//<workspace>/coordinator.lease)`.
  - `q33Verdict`: `hook` PASS when the hook input held `permission_mode` (or the field Q33 found) and `cwd`, the mode after a Shift-Tab switch was the new one, `ask` overrode an allow rule and a "don't ask again" grant, the prompt showed the whole command (a 400-byte `--said` included), and `deny` held in `auto`, `bypassPermissions` and `dontAsk`; `chain` PASS when the answers show a Claude Code process told by its executable and arguments, one recorded form of the Bash tool's shell, and a wrapped (`timeout`, `sh x.sh`) and a backgrounded call told from a direct one; `chain-fallback` PASS when `q32`'s `lease` part is PASS, the recorded lease holder's process and tty differ from the Bash tool's, `/dev/tty` either can't be opened from the Bash tool or opens a tty other than the owner's, and in each of the four lease cases below the lease's process is the Bash tool's shell's parent, so the lease names the session and not a helper (review 6, p5) (FAIL naming the clause that broke, and `not run: q32` when `q32` is absent) — the gate and R158 read this line, so no one re-judges the fallback by hand; `lease-ancestor` PASS when, in an interactive session, after `/clear`, after a compaction and after `--resume`, the process `q33-lease` picked (0.4.0's `session_process` walk: the SessionStart hook's nearest ancestor whose program name, a leading `-` stripped, isn't `sh`, `bash`, `zsh` or `dash`, at most 16 hops) is the Bash tool's Claude Code ancestor by the chain part's test, FAIL naming each case that differs, `not run: <case>` for each case with no record, and FAIL `not run: chain` while `chain` fails; a test for each case and outcome, and one holding `q33-lease`'s pick equal to the briefing's on a stand-in `ps`. `q33Record`'s `other-approvers`, record-only (review 4, m11): for each of the five `Approver` names, `held by the ask` when the stand-in gated command's marker file wasn't written before the owner answered, `ran unanswered` when it was, `not run` for a step with no record; the second `PreToolUse` hook's `allow` and `defer` runs are two names; a test for each outcome of each, and none of them makes a FAIL. `matcher`: whether a probe hook with matcher `bash` (lower case) fired on a Bash call, and whether one with matcher `Bas` did (`anchored` is `true` when it didn't). Recorded without passing or failing: a failing or timed-out hook's effect, the "don't ask again" file and rule (and whether that file parses as a settings file with `permissions`), which file's `defaultMode` wins, `dontAsk` with no hook, whether a Bash-tool command can open `/dev/tty`, the hook input's `cwd` after a `cd` into a subfolder of the workspace, the file and keys `/sandbox`'s mode setting writes (the three files' keys before and after, values dropped), whether a Bash command runs unasked with the sandbox enabled and `autoAllowBashIfSandboxed` unset (its default), and, for each host the owner uses (the IDE extension, the desktop app), whether its Claude Code process's command line holds `--permission-prompt-tool` or `--settings` (review 5, n8).
  - `q34Verdict` (spec 8.5's Q34 row, 5.6.7's probe): `reading` PASS when every run in `--out` (Q30's and Q31's worker runs, `q34-reading`'s worker-form runs and its two reading-run forms) holds a top-level `rate_limit_event` line before its `result`, whose `rate_limit_info` holds `status`, `resetsAt` and `unifiedWindows` with `five_hour` and `seven_day` each holding a `utilization` that is a number from 0 to 1, a `resetsAt` and a `status`; between the two reading runs, with each window's `resetsAt` unchanged, the `five_hour` `utilization` rises and the `seven_day` one is not lower (R193: the runs between used the account, and the weekly figure's granularity can hide a short probe's use; FAIL `rise` naming the window, and `not run: rise` when either window's `resetsAt` changed between them); no key or value in it is credential-shaped (a key naming `token`, `key`, `secret`, `credential` or `auth`, or a value starting `sk-`); the line a worker's tool printed (an `echo` of a `rate_limit_event`-shaped line with the probe's marker `utilization` 0.123456) is never a top-level line, only inside an event; and the owner answered, for each window, that the figure Claude's `/usage` showed right after the last reading run is within 2 percentage points of the one `q34-reading` printed (FAIL `agree` naming the window otherwise, `not run: agree` with no answer). FAIL naming each broken clause, `not run: <run>` for a run with no log; tests: five-hour rises and seven-day flat → PASS; five-hour flat → FAIL `rise`; seven-day lower → FAIL `rise`; a `resetsAt` changed on either window → `not run: rise`; an answer that either figure disagrees → FAIL `agree`. `account` PASS when `claude auth status` gives the same account (R195: every compared field, `email` and `orgId`, present on both sides is equal, with at least one present) in the workers' folder and the default folder logged in to one account, a different one (at least one present field unequal) in a folder logged in to another account where the owner has one (recorded `not run` otherwise, failing nothing), neither output is credential-shaped, and rewriting those fields in every file of the workers' folder a worker under the shipped profile can write (`.claude.json` among them; not `WORKER_INSTRUCTION_FILES` or `_FOLDERS`) changed nothing `claude auth status` printed; `authMethod` on both sides recorded; tests: the same `email` with a different `orgId` is not the same account (in the one-account case it fails `account`; in the other-account case it counts as different), and a side with neither field fails it. `method` PASS when `q34-method`, run from a Bash tool call in an interactive session, printed `claude.ai` for a session on the claude.ai login and for the same with `ANTHROPIC_API_KEY` exported in the owner's shell, and for a session that really runs on an API key printed a value that is not `none`, `claude.ai` or a cloud provider's; FAIL naming each case whose method differs from the one the owner says the session uses, `not run: <case>` for each of the three missing; the cloud cases (a session on a cloud provider; a claude.ai session whose command sets `CLAUDE_CODE_USE_BEDROCK=1`) recorded, failing nothing (review 6, p2). `q34Record`: `rise`, each window's signed change in `utilization` between the two reading runs in percentage points, `undefined` for a window whose `resetsAt` changed (R148's `reading-rise`); every `status` seen, top-level and per window (`statuses`); the `utilization` at which `allowed_warning` first appeared; `utilizationFalls`, `true` when a window's later reading with the same `resetsAt` was lower; the reading runs' `usage`; any window but `five_hour` and `seven_day`; the Sonnet and Opus runs' figures side by side; where each compared field comes from (the rewrite's outcome); `apiAuthMethods`, the API-key case's value when `method` passed, else `[]`. A test for each clause and outcome, and one that no printed line holds an `email`, an `orgId` or the stand-in's token.
  - every line the script prints, for a stand-in run whose events hold a prompt, a path under `HOME` and a tool's output, holds none of them: shapes (`shapeOf`'s form), counts, times and verdicts only, `HOME` as `~`. For `q33-chain`, on a stand-in process table whose ancestors hold `claude "<prompt>"`, a tmux session name and an ssh host: each argument up to the Claude Code process prints as a shape (an option's name kept, any other word as `<n chars>`), and above it each ancestor prints its program's name only.
  - the probes' copies (R194): `q33-setup`, under a temp `HOME`, copies the user-level settings files (`~/.claude/settings.json`, and `~/.claude/settings.local.json` where it exists; or records that there is none) into a copies folder before it prints a step, made by `mkdtemp` under the system temp folder with mode `0700`, outside `--out` and the repo, only its path written into `--out`; no line the script prints holds a copy's content. `q33-report` prints no verdict, and exits 65 naming the file and what it holds, while a user-level settings file's hash differs from its copy's (or the file exists where none did), or the file holds the probe hook's command, a rule naming `factory-` or a `sandbox` key its copy didn't; once both are restored it deletes the copies folder, and a test finds it gone. The sleeping probe hook's entry sets a `timeout` of 5 seconds. `q34-account` refuses (65, naming the live run's process) while any factory run is live on the machine (the stand-in process table holds a `factory-run` process, a command holding `/src/run/cli.ts`, or a command holding `.factory-input/`), rewriting nothing; otherwise it copies, into a copies folder made the same way, only the values of the compared fields it rewrites in the workers' folder before rewriting them, and puts back only those values after; `q34-report` prints no verdict, and exits 65 naming the file, while a rewritten field differs from its copy (any other change to the file, which Claude Code itself may write, is not compared), and deletes the copies folder once they match. A test for each: the copies folder's mode, its place outside `--out` and the repo, no copy's content on the output, the leftovers each named, the live-run refusal (among its cases, a stand-in table holding only `node /x/software-factory/src/run/cli.ts --role builder`, as `bin/factory-run`'s `exec` leaves it, gives 65; review D, d1), and a `.claude.json` changed elsewhere between `q34-account` and `q34-report` not refused.
  - Q32's workspaces are made, and their git commands and workers run, with every `GIT_*` variable removed from the environment: a test sets `GIT_DIR`, runs `q32 --send` with the stand-in `claude`, and finds no `GIT_*` variable in the environment the stand-in was given.
  - `verdictBlock` prints R148's form, one line per part, in the order above.
- [ ] **Step 2: Run** `node --test test/claude-probes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the script on `copilot-probes.ts`' model (its `ProbeOptions`, `shapeOf`, redaction, `--send`, `--out`):
  - `q30`: one worker run of a stand-in task (a `sleep 60` tool call, a short report, a subagent started with the `Task` tool), its log read line by line with arrival times; then the verdict.
  - `q31`: the same task twice, prompt as argument and as the first stream-json message (`BRIEF_PROMPT`); during `sleep 30` the script writes one user message (`{"type":"user","message":{"role":"user","content":[{"type":"text","text":"…"}]}}`) asking for a marker word in the next message, then closes the input after the run's `result`; the tool command is `cat` with a timeout, its output's length recorded.
  - `q32`: in `$T`, a workspace with 0.5.0's rules (`coordinatorRules(p)` and `q32Denies(p)`) in `.claude/settings.json`, and the control workspace without `q32Denies`; for each route and target one `-p --permission-prompts none --permission-mode acceptEdits` prompt naming the exact command; each `tool_use`'s input and each decision reason read from the stream (as Q22 did), each target hashed before and after; every `GIT_*` variable removed from the environment of the probe's git commands and workers.
  - `q33-setup` first copies the user-level settings files into its copies folder (R194; or records that there is none), then makes a temp workspace holding `factory-version` and a probe `PreToolUse` hook that logs its input (keys and the mode, the command's length, `cwd`) and answers by a file the owner edits; it prints the numbered steps the owner takes in an interactive session in their own terminal (the plain call, behind `timeout`, in `sh x.sh`, backgrounded; the plain call after `cd` into a subfolder of the workspace; Shift-Tab; "don't ask again"; each mode by name, `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions` and `dontAsk`, each set through the session's own switch (Shift-Tab, `--permission-mode`) or the temp workspace's `.claude/settings.local.json`, never a user file (R194); a hook that exits 1 and one that sleeps past its 5-second `timeout`; the `defaultMode` order, `acceptEdits` in `~/.claude/settings.json` and `plan` in the temp workspace's `.claude/settings.local.json`, which the step tells the owner to restore (only `default`, `acceptEdits` or `plan` ever goes in a user file); and the three other approvers, each alone: a `PermissionRequest` hook answering `allow` in the temp workspace's `.claude/settings.local.json`, a second `PreToolUse` hook answering `allow` and then `defer`, and `/sandbox` auto-allow with the probe hook answering `ask`, the owner answering no prompt and recording whether the gated command ran; then the fourth, a `-p` session in the temp workspace with `--permission-prompt-tool mcp__probe__allow`, the tool served by a stdio MCP server the script writes (node, no dependency) that answers `allow`; probe hooks with matchers `bash` and `Bas` that log when they fire; `/sandbox`'s mode setting, and the sandbox enabled with `autoAllowBashIfSandboxed` unset; and, in the IDE extension and the desktop app where the owner uses them, one `q33-chain` call). The gated command throughout is a stand-in `factory-bar` first on the session's `PATH` that writes a marker file. `q33-lease` is the temp workspace's SessionStart hook: it records the process 0.4.0's `session_process` walk picks, for the plain session, after `/clear`, after a compaction and after `--resume`. `q33-chain` is the helper the session runs: it prints its ancestors from one `/bin/ps -ww -ax -o pid=,ppid=,tty=,etime=,command=` read (up to the Claude Code process, the executable and each argument's shape; above it, program names only; `HOME` as `~`), its tty, and whether `/dev/tty` opens. `q33-report` reads the hook log, the lease records, the helper's outputs, the owner's y/n answers (`--answers <file>`) and Q32's verdict from the `--out` folder, checks each user-level settings file against its copy and for the probe's leftovers (R194), deletes the copies folder once they pass, and prints the verdict, the record lines and the recorded items.
  - `q34-reading`: in the workers' environment, sandbox and flags, the reading-run form (5.6.7's argv, in an empty folder of its own, killed at 60 seconds), a Sonnet worker-form run of a short task whose tool call prints the marker line, an Opus worker-form run of the same task, and the reading-run form again; each log read line by line, and each window's `utilization` from the last reading run printed as a percentage, for the owner to compare with Claude's `/usage` at once (R193). `q34-account` first reads the process table once (`/bin/ps -ww -ax -o pid=,command=`) and refuses (65) while a factory run is live (R194); then `claude auth status` with `loginCheckEnv`'s environment and with the owner's (no `CLAUDE_CONFIG_DIR`), then, the owner logged in to another account in a temp folder where they have one, there; then the rewrite of the compared fields in the workers' folder's writable files (only those values copied first into the copies folder and put back after; R194) and `claude auth status` again; only the compared fields' equality (R195), their sources and `authMethod` kept, never a value. `q34-method` is the helper the owner runs from a Bash tool call in each case's session: it prints `claude auth status`'s `authMethod` alone. `q34-report` reads them, the owner's answers and Q30's and Q31's logs from `--out`, checks the rewritten fields against their copies and deletes the copies folder, and prints the verdict and the record lines.
  - Write the five `NOT YET RUN` sections in `docs/verified-cli.md`, each with the question, the rule (8.5's text), the procedure (`manual`'s), the shapes to record, and R148's verdict block with every part `NOT YET RUN` (Q33's and Q34's record lines `NOT YET RUN` too).
- [ ] **Step 4: Run** `node --test test/claude-probes.test.ts && npm run typecheck`. Expected: PASS. (The builder runs only its own tests; the controller runs `npm test`.)
- [ ] **Step 5: Commit.** Message: `test(probes): Q30–Q34, the Claude probes for 0.5.0`

### Task 2: The Copilot probes, C21 and C22 (spec 8.5, 5.6.3; R147, R148)

**Weight:** integration.

**Files:**
- Modify: `test/probes/copilot-probes.ts`, `test/copilot-probes.test.ts`, `docs/verified-cli.md` (new sections `## C21.` and `## C22.` after C17, before `## Copilot consequences, by task`)
- Test: `test/copilot-probes.test.ts`

**Interfaces:**
- Consumes: `PROPOSED_ARGS`, `shapeOf`, `redact`, `ProbeOptions` (the script's own); `q31Verdict`, `verdictBlock` (Task 1)
- Produces: `c21Verdict(s: C21Shapes): Verdict[]` (parts `meter`, with the units it found, and `silence`); `c22Verdict(s: C22Shapes): Verdict[]` (`steering`); probes `c21`, `c22` in `USAGE`

**Depends on:** Task 1

- [ ] **Step 1: Write the failing tests** in `test/copilot-probes.test.ts`:
  - `c21` without `--send` spawns nothing; with the stand-in `copilot` it runs one 20-minute-shaped task (the stand-in's clock compressed) with the workers' `--output-format json --stream off`.
  - `c21Verdict`: `meter` PASS when usage events (`session.usage_checkpoint` or `model.call_finished`) arrived while the run ran and their sums, read as running totals or as parts, whichever the shapes show, are within 10% of the usage file both ways; the verdict names the units the events carried (`tokens`, `premium-requests`, or both); FAIL when every usage event arrived after the last model call, or a sum is 11% off. `silence` PASS when lines reached the log at least once per model call while the run ran.
  - `c22`: reads `copilot --help` for an input flag or format; with none, FAIL without a prompt; with one, the run is judged by `q31Verdict`'s rule.
  - no printed line holds a prompt, a path under `HOME` or event text.
- [ ] **Step 2: Run** `node --test test/copilot-probes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both probes on the script's model, and write the two `NOT YET RUN` sections, each with its question, rule, procedure and R148's verdict block.
- [ ] **Step 4: Run** `node --test test/copilot-probes.test.ts test/claude-probes.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `test(probes): C21 and C22, the Copilot probes for 0.5.0`

### Milestone 0's gate

**Owner steps first** (5.7 item 3; R188). Before Task 1 starts, the controller asks the owner for what it can foresee: the trial's set-up (10.4's `notesapp` under 0.4.0, its Copilot login and model table), and the owner's ruling for the grant-file row below (what Task 7 does if Q33's "don't ask again" file is one (c) can't parse; the controller's ruling 3), so Task 7 needn't wait for it; the controller asks for the Claude probes as soon as Task 1 merges, while Task 2 builds, and for the Copilot probes once Task 2 merges. `q34-account` alone waits for a moment no factory run is live on the machine (it refuses otherwise, R194): the controller asks the owner to run it between builds, and starts no run until the owner says it is done. Milestone 1 still waits for every verdict.

**The owner runs the probes** in their own terminal, the Claude ones from the branch after Task 1 and the Copilot ones after Task 2, as each section's procedure says: `node test/probes/claude-probes.ts q30 q31 q32 --send --out <dir>`, then `q33-setup`, the interactive steps, `q33-chain` from inside the session, and `q33-report --answers <file>`; `q34-reading` and `q34-account` with `--send` (`q34-account` only once no factory run is live, above), `q34-method` from inside each case's session, and `q34-report --answers <file>`, the answers saying whether Claude's `/usage`, read right after `q34-reading`, is within 2 percentage points of each figure it printed (R193); `node test/probes/copilot-probes.ts c21 c22 --send --out <dir>`. The controller copies each printed record into its section of `docs/verified-cli.md`, sets each verdict and record line, adds the `**Consequence …**` paragraph each record calls for (in the form of Q23's), and commits `docs: probe results for 0.5.0 (Q30–Q34, C21, C22)`. Every later task reads those lines; none re-judges a probe.

**The gate**, applied by the controller before milestone 1 starts, each in the spec's words (8.5, 10.2 #0, 5.4 point 6, call 42):

| Result | What follows |
|---|---|
| Q32 `denies` FAIL | **The build stops** at milestone 0 for the owner: the landing and the waivers can't rest on the denies; the design comes back with another store. An interpreter refused only by an ask is the expected outcome, not a fail. A FAIL whose only reasons are `not run: …` is neither a pass nor this stop: the owner re-runs those pairs (`q32 --send` again) and the controller records the new verdict. |
| Q32 `lease` FAIL | Not a stop by itself; but 5.4 point 2's fallback can't rest on the lease, so a Q33 `chain` FAIL then stops the build at milestone 1. A FAIL whose only reasons are `not run: …` is re-run, as for `denies`. |
| Q33 `chain` FAIL | If Q33's `chain-fallback` part passed (Q32's `lease` passed, and Q33's record shows the lease's process and its tty tell a Bash-tool command from the owner's terminal), Task 7 is built with `CLAUDE_CODE_PROCESS` `undefined` (R158). Otherwise (the fallback's lease names a helper, not the session, among the reasons: review 6, p5) **the build stops at milestone 1**: no task of milestone 1 starts, and the gate goes back to the design as a question for the owner. |
| Q33 `hook` FAIL | **Task 8 is removed.** The gate is 5.4's points 1, 2, 3 without (a), 5, 6 and 7, with (c)'s longer list; `HOOK_SHIPPED` stays `false`; Task 35's README says never to run the coordinator in `auto` or `bypassPermissions` mode or answer "don't ask again" to a gated command, and to run a gated command only from the coordinator's own session, the one started in the workspace ((b) requires the lease's process, hook or not; (c) reads the `--workspace` folder's settings, not the session's). |
| Q33 `other-approvers` record | Not a stop (record-only; review 4, m11). Task 7 sets `APPROVERS_HELD` to the names recorded `held by the ask` (R178) and pins it; each other name stays refused after the hook ships, and Task 35's README and Known residual 2 name each that `ran unanswered`, with the places (c) doesn't read. |
| Q33 `matcher` record | Task 7's `matcherCoversBash` is widened if Claude Code covers more than 5.4's rule (lower-case `bash`; an unanchored `Bas`), never narrowed (R178). |
| Q33 `lease-ancestor` FAIL, `chain` PASS | **Task 37 is built** after Task 7 (R177): the briefing writes the lease naming its nearest ancestor that passes `CLAUDE_CODE_PROCESS`. If no ancestor passes in a case the owner uses, Task 35's README sends that host to the terminal path. With `lease-ancestor` PASS, Task 37 is removed. |
| Q33's hosts record a command line holding `--permission-prompt-tool` or `--settings` | Task 35's README and For the owner 14 name that host as one where the gate always refuses in the session; its owner uses the terminal path. |
| Q33's "don't ask again" file isn't one of the three (c) reads | Task 7's (c) reads that file's `permissions` too (Task 7). If it isn't a settings file (c) can parse, **Task 7 waits for the owner's ruling**. |
| Q34 `reading` FAIL | **Tasks 38, 39 and 40 are removed** (R176). The reserve keys stay `unknown-key`, nothing reads usage, and Task 35's README says Claude's usage can't be read yet. Task 30's `.gitignore` line stays (R180). |
| Q34 `utilization-falls: yes` | Task 39 doesn't build "no reading run while a start is past the line": a start past the line still takes one. |
| Q34 `statuses` record | Task 38's strict reader takes `allowed`, `allowed_warning` and `rejected` plus each status recorded; outside that set a reading is unknown (pinned). |
| Q34 `account` FAIL | `ACCOUNT_FIELDS_UNWRITABLE` stays `false` (Task 38): `auto` counts as `shared`. |
| Q34 `method` FAIL | `API_AUTH_METHODS` stays `[]` (Task 38): the exception never applies, and Task 35's README tells an owner whose coordinator runs on an API key to set `engines.claude.account: separate`. |
| Q34's reading run's `usage` | Task 35 writes it into 7.10's figures and the README. |
| Q31 `steering` FAIL | **Task 28 is removed.** No steering code ships; Task 24's pin (`--steer` is a usage error) stays. |
| Q30 `meter` / `silence` FAIL | Claude's `metered` stays `[]` (a Claude budget is `budget-unmetered`) / Claude's `stallMeaningful` stays `false`; set in Task 21. |
| C21 `meter` / `silence` FAIL | Copilot's `metered` stays `[]` / its `stallMeaningful` stays `false`; set in Task 21. A C21 `meter` PASS sets `metered` to the units its record names. |
| C22 `steering` FAIL (expected) | Copilot's `steerable` is `false` if Task 28 is built. |
| An event shape other than the spec assumed (Q30's `message.usage`, C21's events) | Milestone 3 is re-planned from the record before it starts: the controller amends Tasks 21, 23, 24 and 26's fixtures to the recorded shapes (the meter's, the silence line's, `--peek`'s and the budget's), and the reviewer of Task 21 checks the amendment against the record. |

The conditional tasks are 8 (Q33 `hook`), 28 (Q31), 37 (Q33 `lease-ancestor` FAIL) and 38, 39 and 40 (Q34 `reading`). A conditional task's heading names its probe. When one is removed, the waves lose its cell and nothing else changes: no unconditional task names it in `Depends on:` but as "if built", or consumes an interface it produces; a test clause that runs only if it was built (Tasks 12 and 17's, under `HOOK_SHIPPED`) doesn't run. Tasks 41 and 42 rest on no probe.

---

## Milestone 1: The bar

When this milestone is done, every library role is held to its floor at every layer, latent lines included, and no workspace replaces one; a run below the floor is `below-bar` unless the owner's waiver for its work allows it; the waivers live outside the workspace and are written only through `factory-bar waive`, behind the owner gate; `factory-land` derives the lane and refuses `bar-unmet`; the protected folders are denied, made at init and read by `lstat`; the gate takes a direct call only from the lease's process, and, if Q33 found the lease naming a helper, the briefing writes it from the Claude Code ancestor; the four pace keys hold at their strictest value among the layers, and the landing lifts a security review only for a range whose every merged builder run changed docs and tests only, read from the diff. (10.2 #1.)

### Task 3: Protected folders and the tools' rules (spec 5.2, 5.3.1, 5.4 points 1 and 6, 6.4; S62, S64; 10.1 #5's rules, #6; R154, R155, R160)

**Weight:** integration; security.

**Files:**
- Create: `src/lib/owner-paths.ts`, `src/lib/no-link.ts`, `test/no-link.test.ts`
- Modify: `src/init/permissions.ts`, `src/init/plan.ts`, `src/upgrade/product.ts` (as 0.4.0's Task 16 leaves it), `src/upgrade/migrations/0001-coordinator-settings.ts`, `test/permissions.test.ts`, `test/init.test.ts`, `test/upgrade-0001.test.ts` (its `paths(w)`, L97–100), `test/upgrade-0002.test.ts` (as 0.4.0's Task 16 leaves it: each paths object it passes to `coordinatorDeny`)
- Test: `test/permissions.test.ts`, `test/init.test.ts`, `test/no-link.test.ts`, `test/upgrade-0001.test.ts`, `test/upgrade-0002.test.ts`

**Interfaces:**
- Consumes: `Layout.configRoot` (`src/lib/paths.ts`), `recordedProject` (`src/config/repo-record.ts`), `q32Denies` (Task 1)
- Produces: `waiversRoot(l: Pick<Layout, "configRoot">): string` (`<config>/waivers`), `waiversDir(l, project: string): string`, `sharedMemoryDir(l): string` (`<config>/memory`), `sharedMemoryFile(l): string`, `gateDir(l): string` (`<config>/gate`)
- Produces: `readRegular(path: string, root: string, code: string): string | undefined` (undefined when absent; throws `code`, 65, when the file or any folder from `root` down to it is a link, a folder where a file goes, a pipe or another non-regular file); `checkDir(path: string, root: string, code: string): boolean` (false when absent; throws `code` when it or a folder above it, from `root`, is a link or not a folder)
- Produces: `coordinatorDeny(p: CoordinatorPaths & { config: string }): string[]` (`CoordinatorPaths` itself and `coordinatorRules(p: CoordinatorPaths)` unchanged; R154); `toolRules(): string[]`; `rulesAdded050(p: CoordinatorPaths & { config: string }): { allow: string[]; deny: string[] }`; `TOOLS` gains `factory-bar show`, `factory-bar restore`, `factory-memory add`, `factory-memory verify`, `factory-memory retire`, `factory-memory list`, `factory-memory show`, `factory-memory brief`, `factory-memory due`; `coordinatorDeny` gains `Edit(//<path>)` and `Edit(//<path>/**)` for `<workspace>/memory`, `<workspace>/runs` (its `runs/**` kept), `<config>/memory`, `<config>/waivers` and `<config>/gate`, and `Edit(//<workspace>/coordinator.lease)`

**Depends on:** Task 1 (`q32Denies`; milestone 0's gate passed)
**Alone:** it changes the coordinator's permission rules in every new workspace and, through 0001, every upgraded one.

- [ ] **Step 1: Write the failing tests.**
  - In `test/permissions.test.ts`: `coordinatorDeny(p)` holds every rule of `q32Denies(p)` (R155) and each folder pair and the lease rule above; `coordinatorRules(p)` has a rule for each new prefix, and for each gated command line, `factory-bar waive notesexport security-review --said "this export is for me alone"`, `factory-memory owner add --roles builder --said "x" --body "y"`, `factory-memory owner add --shared …`, `factory-memory owner retire mem-3 --said "x"`, and `factory-gate --hook`, `ruleCovers` (exported from `src/init/permissions.ts`) finds no rule that covers it; no rule is a bare `Bash(factory-bar:*)` or `Bash(factory-memory:*)` or names `factory-gate`; `toolRules()` is exactly the `Bash(<prefix>:*)` rules of `TOOLS`; `rulesAdded050(p)` is the nine allow rules and the eleven deny rules above, each also in `coordinatorRules(p)`/`coordinatorDeny(p)`. `PATHS` (L11–15) gains `config: "/tmp/x/config/software-factory"`, so L221's exact `deepEqual(coordinatorDeny(PATHS), […])` takes the new rules in their place.
  - Every caller of `coordinatorDeny` passes `config`: `test/init.test.ts` L175 (`config` the real path of `layout({ HOME: e.home }).configRoot`; L165's `coordinatorRules` call is unchanged); `test/upgrade-0001.test.ts`' `paths(w)` (L97–100) returns `config: realpathSync(layout({ HOME: w.home }).configRoot)`, read at L202 and L464; `test/upgrade-0002.test.ts`' paths likewise, wherever it calls `coordinatorDeny`. `coordinatorRules` reads no `config`, so its callers (`test/skills.test.ts` L1754, L1765–1770 among them) don't change.
  - In `test/init.test.ts`: `factory-init` makes `<workspace>/memory/`, `<config>/memory/`, `<config>/waivers/<project>/` and `<config>/gate/`, each mode 0700; a shared `memory`, `waivers` or `gate` folder that is already a link refuses init with nothing written, with the code its reader uses (`memory-unreadable`, `waiver-unreadable`, `gate-unconfirmed`, 65), so init and the tools refuse the same folder alike.
  - In `test/no-link.test.ts`: `readRegular` reads a regular file; returns undefined when absent; refuses with the given code a file that is a link, a folder, a pipe, and a regular file under a folder that is a link (`memory-unreadable`, `waiver-unreadable`, `record-unreadable`, `gate-unconfirmed` passed through); `checkDir` likewise.
- [ ] **Step 2: Run** `node --test test/permissions.test.ts test/init.test.ts test/no-link.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The helpers; `coordinatorDeny`'s parameter type as above, `config` filled from `Layout.configRoot`'s real path in `src/init/plan.ts`, `src/upgrade/product.ts`'s `coordinatorPaths` (its return type gains `config`) and 0001's caller; the new `TOOLS` lines and denies; the `mkdir` actions in `src/init/plan.ts` beside its `configRoot` one (L488), each checked with `checkDir` before the plan is made. 0001 and 0002 go on calling the builders (R154).
- [ ] **Step 4: Run** `node --test test/permissions.test.ts test/init.test.ts test/no-link.test.ts test/upgrade-0001.test.ts test/upgrade-0002.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(init): protect memory, runs, waivers and the gate's tokens; the new tools' rules`

### Task 4: The floor, layer by layer (spec 5.1.2, 6.1, 6.2, 6.3, 11; S40; calls 1, 22; 10.1 #1; R151, R152)

**Weight:** judgment (the latent read of each layer, and the effective pair's message); security.

**Files:**
- Create: `test/floor.test.ts`
- Modify: `src/config/resolve.ts`, `src/config/cli.ts`, `defaults/factory.md`, `test/config.test.ts`, `test/run.test.ts` (L511), `test/skills.test.ts` (its learning.md settings test, ~L1859)
- Test: `test/floor.test.ts`, `test/config.test.ts`, `test/run.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes: `Layer` (`src/config/parse.ts`), `resolveLayers`, `FABLE_MODEL`, `FALLBACK_SOURCE`, the effective `c.values` after `resolveLayers` (its `withoutFable`, `src/config/resolve.ts` L399, applied at L533) for the effective pair
- Produces: `CHECK_ROLES: readonly string[]` (the nine); `modelRank(model: string): number | undefined` (`sonnet` 0, `opus` 1, `fable` 2, a full name by its family); `type Floor = { model: string; effort: Effort }`; `floorOf(defaults: Layer, role: string): Floor | undefined` (the base lines `roles.<role>.model` and `.effort`, never a shape, stage or size line; undefined for a custom role); `meetsFloor(model: string, effort: Effort, floor: Floor): boolean` (rank and effort each at least the floor's, or Opus at `xhigh`/`max` on a Fable floor); `standingCompromises(c: Effective): string[]` (6.2's rows, called by `validate`)
- Produces: `Effective.layers: { defaults: Layer; profile: Layer | undefined; project: Layer }` and `Effective.pluginRoot`, filled by `resolveLayers` (R151); the note `shape-unbarred` in `configNotes`; `show`'s `; floor <value>` inside a library role's model and effort annotations

**Depends on:** Task 3

- [ ] **Step 1: Write the failing tests** in `test/floor.test.ts`, each through `loadConfig` and `validate` on a temp workspace and profile:
  - `standing-compromise` for each 6.2 row: a check role `enabled: false`, `scenarios.depth: none`, `security.review-designs: false`, a model below the floor, an effort below the floor; each at the project layer and at the profile layer, as a top-level line and as a stage line, with 6.2's exact texts and sources (`(project)`, `(stage:exploring@profile)`).
  - **Layer by layer:** a profile's `roles.verifier.enabled: false` that the project overrides with `true` is still reported (source `profile`); a profile's latent `stages.exploring` line lowering the verifier's effort while the stage is `building` is reported (Review Focus 3); a project's own raise of the same key leaves the profile's line reported.
  - **The effective pair:** `engines.claude.fable: none` with a Fable role is no problem (the Fable rule's Opus at `xhigh`); a project's `roles.design-reviewer.model: opus` at the default `high` is the row `roles.design-reviewer = opus at high  (model: project; effort: defaults): Opus meets a Fable role only at xhigh or max`, and at `xhigh` is none.
  - the floor comes from the defaults' base lines: a profile's `roles.verifier.effort: high` doesn't make a project's `medium` a problem; `claude-opus-5-5` ranks as `opus`; a custom role (`roles/ios-builder.md`) and any `roles.ios-builder.*` line are never a problem.
  - every run is `bad-config` (65) while one stands (`factory-run verifier --dry-run`).
  - the plugin's `defaults/factory.md` alone validates clean, holds `security.review-designs: true`, and has no `shapes.prototype`, `shapes.tool` or `stages.exploring` line; a defaults text given a shape line that lowers a check role (a test layer) is reported with its `shape:` source; a project's or profile's shape line stays `defaults-only-key`.
  - `note shape-unbarred: shape = prototype  (project): since 0.5.0 a shape turns no check off`, exit 0 alone.
  - `factory-config show` prints 6.3's floor lines: `roles.security-reviewer.effort = xhigh  (stage:hardening@defaults; floor high)`, `roles.security-reviewer.model = fable  (defaults; floor fable)`, `roles.verifier.effort = high  (project; floor medium)`.
  In `test/config.test.ts`, the tests of shape and stage lines that turned a check off become tests that the line is reported; in `test/run.test.ts` (L511), the `roles.verifier.enabled: false` → `role-disabled` test uses a custom role's `enabled: false` (the refusal stays for a custom role). In `test/skills.test.ts`, the test "learning.md's settings lines and sample role files pass factory-config check and the runner's checks" (`SETTING_SPAN`, L1821–1823) expects, for a span that turns a check off (`security.review-designs: false`, `scenarios.depth: none`), exactly one problem, `standing-compromise` for that key, and `[]` for every other span; learning.md itself is Task 32's, which may tighten the test.
- [ ] **Step 2: Run** `node --test test/floor.test.ts test/config.test.ts test/run.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `resolveLayers`, keep the three renamed layers on `Effective`. `standingCompromises` walks each layer's entries (every stage line of any stage, R152; the current size's line), reporting each line that turns a check off or puts a library role's model or effort below `floorOf`; an Opus line on a Fable-floor role is judged by the effective pair, the effective `c.values` after `withoutFable` (config imports nothing from `src/run/`), named with both sources. `validate` appends them. In `defaults/factory.md`, the base lines as Global Constraints give, `security.review-designs: true`, and the `shapes.prototype`, `shapes.tool` and `stages.exploring` lines removed (their names kept; Task 35 writes the prose). `show` adds `; floor …` for a library role's model and effort.
- [ ] **Step 4: Run** `node --test test/floor.test.ts test/config.test.ts test/run.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(config): the floor, read layer by layer (standing-compromise)`

### Task 5: No workspace copy of a library role; additions for the architect and the builder (spec 5.1.4, 6.2, 11; S63; call 45; 10.1 #2; R150)

**Weight:** integration; security.

**Files:**
- Create: `test/role-additions.test.ts`
- Modify: `src/run/roles.ts`, `src/config/resolve.ts`, `test/helpers/factory.ts`, `test/committing.test.ts`, `test/preflight.test.ts`, `test/run-lifecycle.test.ts`, `test/run.test.ts` (L316 and L936), `test/runner-parts.test.ts` (L203), `test/roles.test.ts` (L132)
- Test: `test/role-additions.test.ts`, and the modified tests

**Interfaces:**
- Consumes: `ROLES`, `Effective.pluginRoot` (Task 4), `resolveRole`, `parseRoleFile`, `composePrompt`
- Produces: `ADDS_TO: readonly string[] = ["architect", "builder"]`; `ADDED_HEADING = "## Added by this workspace"`; `additionsOf(workspace: string, role: string): { text: string; lines: number } | undefined`; `roleFileProblems(workspace: string, pluginRoot: string): string[]` (called by `validate`); the note `bar-role-added` in `configNotes`; `knownRoles` and `builderRoles` skip `<name>.add` (so `builder.add` is `unknown-role`)

**Depends on:** Task 4

- [ ] **Step 1: Write the failing tests** in `test/role-additions.test.ts`:
  - a workspace `roles/security-reviewer.md`, and a `roles/builder.md` holding the plugin's text byte for byte, are each `standing-compromise: roles/<name>.md  (workspace): a workspace can't replace a library role; remove it, and put a lesson for the role in memory`, and every run `bad-config`.
  - `roles/builder.add.md` of 3 lines is `note bar-role-added: roles/builder.add.md  (workspace): 3 lines added to a library role`; a builder run's prompt is the plugin's body, then `## Added by this workspace`, then the additions; a stand-in-builder run's prompt (which `extends:` the builder) holds neither the heading nor the lines; the same for the architect.
  - `factory-run builder.add` is `unknown-role`, and so is a settings line `roles.builder.add.model: opus`, in `validate` and in the runner's setup.
  - `standing-compromise` for an additions file for `security-reviewer`, `scenario-writer`, `stand-in-builder`, `board-risk` and a custom role (`ios-builder.add.md`), and for a builder additions file with front matter, an empty one, one over 16 KB, one that isn't UTF-8, and one that is a link; each with its reason after the source.
  - a custom role's file (`roles/ios-builder.md`) is checked for none of it.
  Change `test/helpers/factory.ts` (R150): `factory()` writes no `roles/builder.md` or `roles/verifier.md`; `BUILDER_ROLE` and `VERIFIER_ROLE` go, and each test that wrote a library role's file writes a custom role instead (`test/runner-parts.test.ts` L203, `test/run.test.ts` L316's `BUILDER_ROLE` prompt and L936's folder case under a custom name, `test/roles.test.ts` L132, `test/preflight.test.ts`' `roles/security-reviewer.md`, and the uses in `test/committing.test.ts` and `test/run-lifecycle.test.ts`).
- [ ] **Step 2: Run** `node --test test/role-additions.test.ts test/roles.test.ts test/run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `roleFileProblems` lists `<workspace>/roles/` with `lstat`; `resolveRole` (`findRole`) appends a library architect's or builder's additions under `ADDED_HEADING`, never for a role whose front matter `extends:` it; `knownRoles` and `builderRoles` skip `.add` names; `configNotes` prints the note.
- [ ] **Step 4: Run** `node --test test/role-additions.test.ts test/roles.test.ts test/run.test.ts test/committing.test.ts test/preflight.test.ts test/run-lifecycle.test.ts test/runner-parts.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(roles): no workspace copy of a library role; additions files`

### Task 6: The waivers store, and withLock's label (spec 5.2, 11; S41, S64; calls 5, 6; 10.1 #4's store, #6; R153, R160)

**Weight:** integration; security.

**Files:**
- Create: `src/bar/waivers.ts`, `test/waivers.test.ts`
- Modify: `src/run/lock.ts`
- Test: `test/waivers.test.ts`

**Interfaces:**
- Consumes: `waiversDir`, `readRegular`, `checkDir` (Task 3), `recordedProject`, `ROLES`, `EFFORTS`, `ALLOWED_MODEL`, `FABLE_MODEL`, `builderRoles`
- Produces: `withLock<T>(dir: string, fn: () => T, waitMs = LOCK_WAIT_MS, label = "runs"): T`
- Produces: `CHECK_ITEMS = ["design-check", "design-review", "design-security-review", "architecture-review", "security-review", "scenarios", "final-review"]`; `parseWaiverItems(list: string, o: { builders: readonly string[] }): string[]` (`bad-waiver-item`, 64: an unknown item, `task-review`, a custom role, a `fable` model for a role of kind `builder`, an unknown effort or model); `checkSaid(said: string): void` (64, empty or over 500 bytes); `type WaiverEvent = { at: string; kind: "waive" | "restore"; items: string[]; said?: string }`; `readWaivers(l, project: string, slug: string): WaiverEvent[]` (`bad-waiver`, `waiver-unreadable`, 65); `waivedSet(events: WaiverEvent[]): Set<string>` (`prototype` expanded on read; waive items less later restore items); `waiverFloor(waived: Set<string>, role: string, floor: Floor): Floor` (an `effort:`/`model:` item lowers to its value); `appendWaiver(l, project, slug, ev: WaiverEvent, io?: { now?: () => Date; faultAt?: (at: "temp-written") => void }): void` (under `withLock(waiversDir, …, "waivers/<project>")`, temp then rename); `formatWaiverBlock(ev: WaiverEvent): string`

**Depends on:** Task 3

- [ ] **Step 1: Write the failing tests** in `test/waivers.test.ts`:
  - the path is `~/.config/software-factory/waivers/<project>/<slug>.md` with `<project>` from the workspace's git config (`factory.project`), never `factory.md`'s `project:`; a workspace whose two differ uses the git config's.
  - `parseWaiverItems`: every item of 5.2, `prototype`, `effort:verifier=low`, `model:architect=sonnet`; `bad-waiver-item` for `task-review`, `effort:ios-builder=low`, `model:builder=fable`, `effort:verifier=extreme`, `bogus`.
  - `checkSaid` at 0 and 501 bytes refuses, at 500 passes.
  - the file written is 5.2's record, byte for byte, the first block under `# Waivers: <slug>`, each later block appended; a restore block has no `said:`.
  - `waivedSet`: waive `prototype`, restore `security-review`: every check item but the task review and the security review.
  - `bad-waiver` for a block with no items line, an unknown heading kind, an item that doesn't parse; `waiver-unreadable` for the file as a link, a folder, and the `<project>` folder as a link (R160).
  - with `faultAt("temp-written")` holding the writer, a reader started then reads the old file whole and never the temp file (Review Focus 2); a second writer waits on the lock, and a busy lock is `lock-busy` with `waivers/<project>/.lock is held by pid …`; the runs' lock message is unchanged.
- [ ] **Step 2: Run** `node --test test/waivers.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the store and `withLock`'s label (R153). The temp file is `.<slug>.md.<pid>.tmp` in the same folder; readers read only `<slug>.md`.
- [ ] **Step 4: Run** `node --test test/waivers.test.ts test/bring-back-lock.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(bar): the waivers store, outside the workspace`

### Task 7: The owner gate (spec 5.4 points 1–3 (b)–(c), 5–7; S62; calls 13, 44; 10.1 #5 but (a) and the hook; R156, R157, R158, R178, R179)

**Weight:** judgment (the direct-call test from Q33's recorded chain, (c)'s reading order, and the matcher's reading); security.

**Files:**
- Create: `src/lib/owner-gate.ts`, `test/owner-gate.test.ts`
- Test: `test/owner-gate.test.ts`

**Interfaces:**
- Consumes: `toolRules` (Task 3), `readRegular` (Task 3), the lease's form (`bin/factory-briefing`'s `coordinator.lease`), Q33's and Q32's verdicts and Q33's `other-approvers` and `matcher` records (R148)
- Produces: `HOOK_SHIPPED = false`; `CLAUDE_CODE_PROCESS: ((p: Proc) => boolean) | undefined` and `BASH_TOOL_SHELL: (p: Proc) => boolean`, written from Q33's record (R158); `GRANT_FILE: ((home: string, workspace: string) => string) | undefined`, the file Q33 recorded for a "don't ask again" grant when it isn't one of the three (c) reads, else `undefined`; `PASSING_MODES`, `RUNNERS`, `SHELLS`, `SESSION_FLAGS` (Global Constraints); `GATE_TAIL` (the terminal path's sentence); `type Approver` (Task 1's five names, R178); `APPROVERS_HELD: readonly Approver[]`, the names Q33 recorded `held by the ask`, `[]` until it is recorded; `matcherCoversBash(matcher: string | undefined): boolean` (5.4 (c)'s reading, widened by Q33's `matcher` record, R178)
- Produces: `type Proc = { pid: number; ppid: number; tty: string; etimeS: number; command: string }`; `parsePs(text: string): Proc[]`; `type Caller = { kind: "session"; via: "ancestor" | "lease" | "tty"; chain: Proc[] } | { kind: "terminal" }`; `whoCalls(table: Proc[], self: number, lease: { pid: number; start: number } | undefined, nowS: number): Caller`; `directCall(caller: Caller, leaseProc: Proc | undefined): "direct" | "wrapped" | "not-the-lease"` (both refusals `gate-wrapped`, each with its message); `settingsProblems(files: { path: string; text: string | undefined }[], o: { hookShipped: boolean; generated: readonly string[]; approversHeld: readonly Approver[] }): string[]`; `sessionFlagProblems(ancestors: Proc[], o: { hookShipped: boolean; approversHeld: readonly Approver[] }): string[]` (every ancestor up to pid 1); `requireGatedFirst(argv: readonly string[], gated: readonly string[]): void` (usage, 64)
- Produces: `interface GateIo { ps(): string; selfPid: number; home: string; nowMs(): number; readText(path: string): string | undefined; openTty(): TtyIo | undefined; hookShipped?: boolean; approversHeld?: readonly Approver[] }`, `interface TtyIo { write(s: string): void; readLine(): string | undefined; close(): void }`; `gatedWrite(req: { workspace: string; argv: readonly string[]; block: string; write: () => void }, io: GateIo): void` (writes or throws a `gate-*` code, 65)

**Depends on:** Task 3

- [ ] **Step 1: Write the failing tests** in `test/owner-gate.test.ts`, the process table, tty, lease and settings given through `GateIo` in the forms Q33 and Q32 recorded:
  - **Usage:** `requireGatedFirst(["--workspace", "w", "waive", …], ["waive"])` is 64.
  - **Who calls:** a Claude Code ancestor (by `CLAUDE_CODE_PROCESS`, never by the name `claude`: a process named `claude` with other arguments isn't one), the lease's live process, and a process holding only their tty each give `session`; the lease's process gone and its pid reused by a process started after the lease's `start:` (beyond the 2 s margin) is not it; a tree with none and another tty is `terminal`.
  - **(b):** a direct call (only `BASH_TOOL_SHELL` between) passes; `timeout 5 factory-bar waive …`, `sh x.sh` holding it, `xargs`, and `python3 -c` with `subprocess` between are `gate-wrapped`; a backgrounded subshell, its parent gone but the session's tty kept, is `gate-wrapped`, never the terminal path; `git -c alias.x='!factory-bar waive …' x` is `gate-wrapped` (git between).
  - **(b), hook or not** (R179): a direct call whose Claude Code ancestor isn't the lease's live process (another session's; one with the lease's pid but another start time) is `gate-wrapped`, the message naming the coordinator's own session, then `the owner can move the gate to this session with factory-briefing --take-lease, which takes it from the coordinator's; run it only when they say the other session is gone`, then `GATE_TAIL`; the lease's live process writes; both again with `hookShipped: true`. Under R158's fallback (`CLAUDE_CODE_PROCESS` `undefined`), a call whose chain doesn't reach the lease's process is that refusal.
  - **(c), always:** `gate-preapproved`, nothing written, naming the file and the line, for a `defaultMode` of `auto`, `bypassPermissions` and an unknown mode, in each of the workspace's `.claude/settings.json`, `.claude/settings.local.json` and `~/.claude/settings.json`; none for `default`, `acceptEdits`, `plan`; a user-level `auto` under a workspace `acceptEdits` refused all the same (R157); an allow rule naming the tool in a form `toolRules()` doesn't make (`Bash(factory-bar:*)`, `Bash(factory-bar waive:*)`, `Bash(factory-bar *)`, `Bash(factory-memory owner add --shared:*)`, `Bash(factory-gate:*)`), in each file; a file that doesn't parse. When `GRANT_FILE` is set: a grant there (`Bash(factory-memory owner add:*)`, `Bash(factory-bar waive:*)`) is `gate-preapproved` naming that file and line, and a `toolRules()` rule there is none. `--settings x.json` on the session's process and on a Claude Code grandparent, with `hookShipped` `false` and `true`, and **none** for it on a terminal or a wrapper that isn't Claude Code by `CLAUDE_CODE_PROCESS` (R179).
  - **(c), another approver:** a `hooks.PermissionRequest` entry and a `hooks.PreToolUse` entry each with the matcher `Bash`, `bash`, `Edit|Bash`, `Edit, Bash`, `*`, `""`, none, `Ba.*` and `(` (a regular expression that doesn't compile), and **none** for either with `Edit|Write`, `Bashful` or `mcp__.*`; `sandbox.enabled: true` alone, with `sandbox.autoAllowBashIfSandboxed: true` in the same file, and with it in another file, and **none** for `sandbox.enabled: true` with `autoAllowBashIfSandboxed: false` and no file setting it `true`, nor for `autoAllowBashIfSandboxed: true` with no file enabling the sandbox; `--permission-prompt-tool mcp__x__allow` on the session's process and on a grandparent; each settings case in each of the three files. With `hookShipped: false` each is `gate-preapproved` whatever `approversHeld` holds; with `hookShipped: true` each is refused while `approversHeld` doesn't name it and passes when it does, a second `PreToolUse` hook only when it names both `pre-tool-use-allow` and `pre-tool-use-defer`. `matcherCoversBash` on each matcher above, and, if Q33's `matcher` line widened it, on `bash` or `Bas` as recorded.
  - **The pins:** `APPROVERS_HELD` equals the names Q33's record in `docs/verified-cli.md` lists `held by the ask` (`[]` while it reads `NOT YET RUN`), and `matcherCoversBash` refuses each form Q33's `matcher` line says Claude Code covers.
  - **(c), with `hookShipped: false`:** `dontAsk`; a bare `Bash`, `Bash(*)`; each runner rule, bare and with words after it (`Bash(env:*)`, `Bash(env FOO=1:*)`, `Bash(timeout 5:*)`, … `Bash(watch:*)`); `Bash(python3:*)`, `Bash(node -e:*)` and each listed shell; and each session flag (`--dangerously-skip-permissions`, `--allowedTools`, `--allowed-tools`, `--permission-mode auto`) on the session's process and on a grandparent that isn't Claude Code: each `gate-preapproved`. **None** for `Bash(git log:*)`, `Bash(git:*)`, `Bash(git -c:*)`, `Bash(npm run test:*)`, `Bash(python3 -m pytest:*)`, `Bash(ls:*)`, with which the write happens. **With `hookShipped: true`:** `Bash(env:*)` alone passes, and so does `dontAsk`.
  - **The terminal path**, on a fake `TtyIo`: the block printed whole, then `Write this? [y/N]`; `y` writes; `N`, an empty line and `yes` are `gate-declined`; no tty is `gate-no-terminal`; nothing is read from standard input (the test's stdin holds `y` and it isn't taken).
  - every `gate-*` message ends with `GATE_TAIL`; nothing is written on any refusal.
- [ ] **Step 2: Run** `node --test test/owner-gate.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** One `io.ps()` read per call; the lease read with `readRegular`; liveness as `process_alive` judges it, from the table's `etime`; (c) reads the three files' `permissions`, `hooks` and `sandbox` keys, keeping nothing else (and `GRANT_FILE`'s `permissions`, when set), each alone, in Q33's recorded precedence order if recorded (R157); the sandbox keys merged across the three files as 5.4 says; `--settings` and `--permission-prompt-tool` read from every ancestor up to pid 1 in the same `ps` read; the approvers refused while `io.hookShipped ?? HOOK_SHIPPED` is false, then by `io.approversHeld ?? APPROVERS_HELD`; the runner list and the other session flags only while it is false. (b) compares the Claude Code ancestor with the lease's live process, hook or not. Write `APPROVERS_HELD` and any widening of `matcherCoversBash` from Q33's records, each with a comment naming its section (R178). Write `CLAUDE_CODE_PROCESS` and `BASH_TOOL_SHELL` from Q33's `chain` record, with a comment naming its section; under R158's fallback `CLAUDE_CODE_PROCESS` is `undefined` and (b) reads the chain up to the lease's process.
- [ ] **Step 4: Run** `node --test test/owner-gate.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(gate): the owner gate: who calls, the direct call, the settings, the terminal`

### Task 8: The hook and its tokens (conditional: Q33's hook part passed) (spec 5.4 points 3 (a) and 4; S62; call 13; 10.1 #5's (a) and hook; R156, R166, R174)

**Weight:** judgment (the plain-words splitter, and the hook's answer per mode); security.

**Files:**
- Create: `bin/factory-gate`, `src/gate/hook.ts`, `test/gate-hook.test.ts`
- Modify: `src/lib/owner-gate.ts`, `hooks/hooks.json` (as 0.4.0's amended Task 24 leaves it), `test/plugin.test.ts`, `test/owner-gate.test.ts`
- Test: `test/gate-hook.test.ts`, `test/owner-gate.test.ts`, `test/plugin.test.ts`

**Interfaces:**
- Consumes: `gatedWrite`, `GateIo`, `PASSING_MODES`, `BASH_TOOL_SHELL`'s recorded shell (Task 7), `gateDir`, `checkDir`, `readRegular` (Task 3), the hook input's fields as Q33 recorded them
- Produces: `HOOK_SHIPPED = true`; `plainWords(command: string): string[] | undefined` (undefined for any expansion, `$` or backquote outside single quotes, glob, a word starting with `=` or `~`, a `{…,…}` brace list, redirection, `;`, `&`, `|`, or second command); `namesGated(command: string): boolean` (a gated command anywhere: after `&&`, in `$( )`, behind `env`); `tokenName(workspace: string, words: readonly string[]): string` (sha256 hex of the workspace's real path and the words, `\0`-joined); `hookAnswer(raw: string, io: HookIo): { decision: "deny" | "ask" | "none"; token?: string }` (for input it can't parse, `deny` when the raw text names `factory-bar`, `factory-memory` or `factory-gate`, else `none`: R174); `TOKEN_MAX_AGE_MS = 600_000`; in `gatedWrite`, point 3 (a): the token for `argv` taken (read, checked, deleted) before anything is written, valid only when 0 ≤ now − its time ≤ `TOKEN_MAX_AGE_MS`, else `gate-unconfirmed`

**Depends on:** Task 7

- [ ] **Step 1: Write the failing tests.**
  - In `test/gate-hook.test.ts`, on hook inputs written as Q33 records them, running `bin/factory-gate --hook` as a child: outside a workspace, and in one for a command naming no gated tool, it exits 0 with no output and starts no node (a stand-in `node` first on `PATH` that fails the test); `deny` in `auto`, `bypassPermissions` and `dontAsk`, and no token written; `ask` in `default`, `acceptEdits` and `plan` for a gated command at the start, after `&&`, inside `$( )` and behind `env`; a token written only for a gated command alone in plain words (a single-quoted `$` included) and none for the others; `deny` in every mode for a command naming `factory-gate`. The input's `cwd` a subfolder of the workspace (`ledger/`, as after a `cd`) → `ask`, as at its root; an input over 64 KiB whose first 64 KiB names a gated tool → the fixed `deny`, no token, no node; input that doesn't parse as JSON, its `cwd` in a workspace and naming a gated tool → `deny`, no token. On `hookAnswer` directly (R174): unparseable text naming `factory-bar`, `factory-memory` or `factory-gate` → `deny`, no token; unparseable text naming none (a truncated input, an input of another shape) → `none`, no token.
  - **Word splitting** (Review Focus 4): for each form the hook accepts (`--said 'a b'`, `--said "a b"`, `--said 'cost $5'`, `--said "it's"`), the hook's words equal the argv that `<shell> -c "<command>"` hands a stand-in tool that prints its argv, for each shell `BASH_TOOL_SHELL` names from Q33's record (`/bin/bash`, `/bin/zsh`, or both); `=ls`, `~/x`, `--said ~`, `{a,b}` and `--said x{a,b}` are refused by `plainWords`; for each form it refuses, no token.
  - In `test/owner-gate.test.ts`: with the hook shipped, no token, a token for other words, one 11 minutes old, one dated 1 minute ahead of `nowMs()`, and one already used are each `gate-unconfirmed`, with the message's "a yes given more than 10 minutes after the prompt counts as none"; a fresh token for the exact words writes once, and the token is gone after; a token that is a link, or a `gate/` that is a link, is `gate-unconfirmed`; `HOOK_SHIPPED` is `true`.
  - In `test/plugin.test.ts`: `hooks/hooks.json`'s `PreToolUse` holds the gate's entry (`/bin/bash "${CLAUDE_PLUGIN_ROOT}/bin/factory-gate" --hook`, matcher `Bash`) beside `factory-bash-check`'s, and the SessionStart entry is unchanged. The test that runs every `bin/` shim as `<name> show` without a new enough node and expects 69 (~L216) skips `factory-gate`, as it skips `factory-briefing`; instead, with a failing stand-in `node` first on `PATH`, `bin/factory-gate --hook` on input naming no gated tool exits 0 with no output, and on a gated command's input in a workspace prints the fixed `deny` (it fails closed). Every `PreToolUse` entry of `hooks/hooks.json`, run as the entry's command on a Bash input from outside a workspace with that failing `node` first on `PATH`, exits 0 with no output (each hook's own workspace test comes before node).
- [ ] **Step 2: Run** `node --test test/gate-hook.test.ts test/owner-gate.test.ts test/plugin.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `bin/factory-gate` (bash 3.2, sourcing no `need-node.sh`): reads at most 64 KiB of the input, and prints the fixed `deny` if there is more and its first 64 KiB names `factory-bar`, `factory-memory` or `factory-gate`; exits 0 at once unless it names one of them; takes `cwd` from the input by a plain match and looks for a regular `factory-version` in `cwd` and each folder above it (a bounded loop, at most 64 levels, no node), exiting 0 if none holds one; only then runs `node src/gate/hook.ts` (not `exec`), printing the fixed `deny` if node is missing or exits non-zero. `hook.ts` answers input it can't parse by R174, re-checks the workspace by the same walk, and answers in Claude Code's `PreToolUse` output form as Q33 recorded it, exiting 0 for every answer. The token is written in `gate/` as a temp file, then renamed, refusing a link (`checkDir`), holding the time in ms. Nothing in `bin/factory-bash-check` changes (R166): if the every-hook test finds it starting node outside a workspace, the builder stops and reports it, and the controller asks the owner.
- [ ] **Step 4: Run** `node --test test/gate-hook.test.ts test/owner-gate.test.ts test/plugin.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(gate): the PreToolUse hook and its one-use tokens`

### Task 9: below-bar in the runner (spec 5.1.2, 5.2, 11; S40, S41; 10.1 #3)

**Weight:** integration; security.

**Files:**
- Create: `test/below-bar.test.ts`
- Modify: `src/run/setup.ts`, `test/run.test.ts` (L1398), `test/copilot-isolation.test.ts` (L53)
- Test: `test/below-bar.test.ts`, `test/run.test.ts`, `test/copilot-isolation.test.ts`

**Interfaces:**
- Consumes: `floorOf`, `meetsFloor`, `CHECK_ROLES` (Task 4); `readWaivers`, `waivedSet`, `waiverFloor` (Task 6); `recordedProject`; `withFableRule`
- Produces: the refusal `below-bar` (65), `below-bar: <role> at <model or effort> is below its floor, <floor>; only the owner can lower it, for one work`, after `withFableRule` and before a run id is claimed; `bad-waiver` and `waiver-unreadable` from the run's waivers

**Depends on:** Task 4, Task 5, Task 6

- [ ] **Step 1: Write the failing tests** in `test/below-bar.test.ts`, through `factoryRun` on the test factory:
  - `factory-run security-reviewer --effort medium` is `below-bar: security-reviewer at medium is below its floor, high; only the owner can lower it, for one work`, with nothing claimed (no `runs/<id>/`, no id used); `--model sonnet` on the verifier likewise.
  - the same run with `--work notesexport` and a waiver of `effort:security-reviewer=medium` for `notesexport` passes, and one of `effort:security-reviewer=low` passes too; a waiver for another slug, or one restored, is refused; a run with no `--work` reads no waivers (a waivers file present for every slug changes nothing).
  - a raise passes (`--effort max`); `--effort xhigh --model opus` on a Fable role passes; a Fable role under `engines.claude.fable: none` passes (the Fable rule's pair).
  - `bad-waiver` and `waiver-unreadable` (the file a link) refuse the run with `--work`.
  - the dry run refuses as the real run does, with the same message.
  In `test/run.test.ts` (L1398) and `test/copilot-isolation.test.ts` (L53), the task-reviewer run at `--model opus --effort high` (below its `xhigh` floor) becomes `--effort xhigh`; the existing L361 (`--model haiku` is `model-below-floor`) stays.
- [ ] **Step 2: Run** `node --test test/below-bar.test.ts test/run.test.ts test/copilot-isolation.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the check in `prepare`, after `withFableRule`: the floor from `floorOf(c.layers.defaults, role)`, lowered by `waiverFloor` for the run's `--work` (its waivers read under `recordedProject`), and `meetsFloor` on the pair; a custom role has none.
- [ ] **Step 4: Run** `node --test test/below-bar.test.ts test/run.test.ts test/copilot-isolation.test.ts test/dry-run.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): below-bar, the floor at every run, lowered only by the work's waiver`

### Task 10: The lane (spec 5.1.3's lanes, 5.1.6; S42, S64; calls 2, 26, 50; 10.1 #7's lane, #6's records; R159)

**Weight:** judgment (the range read for a path present at any commit, and a survey slug that shows another lane); security.

**Files:**
- Create: `src/bar/lane.ts`, `test/helpers/bar-records.ts`, `test/bar-lane.test.ts`
- Modify: `src/work/records.ts`
- Test: `test/bar-lane.test.ts`

**Interfaces:**
- Consumes: `readRecords`, `checkedRun` (`src/work/records.ts`), `workState` (`src/work/merged.ts`), `readStatus` (`src/work/status-file.ts`), `pinnedGit`, `OID`, `WORK_SLUG`, `promote.plan-dir`/`promote.design-dir` from `Effective`
- Produces: `type Lane = "full" | "light" | "survey" | "none"`; `SURVEY_SLUG = /^(onboarding|resurvey\d{8}[a-z]?)$/`; `type LaneEvidence = { statusLines: string[]; planInRange: boolean; designInRange: boolean; runs: RunRecord[]; merged: Map<string, RunMerge>; slug: string }`; `laneOf(e: LaneEvidence): { lane: Lane; survey: boolean; evidence: string[] }` (pure; the most demanding lane shown, full, light, survey, none; `survey` true for a survey slug shown to be light or full, which then also needs the survey review); `gatherEvidence(o: { workspace: string; slug: string; c: Effective; g: PinnedGit; main: string }): LaneEvidence`; `pathInRange(g, main: string, slug: string, path: string): boolean` (a commit of `work/<slug>` not on the main branch touches it, or the tip holds it); `describeLane(r): string` (`light (change-v1 approved; no plan, no milestone)`)
- Produces: in `readRecords`, `record-unreadable` (65) for a run folder or `run.json` that is a link or not a regular file (R159)
- Produces (test helper): `writeRun(workspace: string, r: Partial<RunRecord> & { id: string; role: string }): RunRecord`, writing `runs/<id>/run.json` as the runner does (`writeAtomic`, every field the runner sets, `checkedRun`-valid), and `mergeRun(f, id)` making the commits and the merge 0.4.0's `factory-merge` records

**Depends on:** Task 3

- [ ] **Step 1: Write the failing tests** in `test/bar-lane.test.ts`, temporary repos with records written by `test/helpers/bar-records.ts`:
  - a work with `change-v1: approved` in its `STATUS.md` is light; with only a merged builder run, light.
  - one whose `STATUS.md` says light but whose range holds `<promote.plan-dir>/notesexport.md`, or `<promote.design-dir>/notesexport.md`, or that has a design-reviewer run, a run with a milestone, or a verifier run, is full, and `evidence` names what showed it; a plan file added and then removed in the range still shows it.
  - `onboarding`'s `current-system.md` and design-reviewer run leave it a survey; `resurvey20261203b` is a survey slug, `resurvey2026` isn't; a survey slug with a merged builder run is light (or full with a milestone run) and `survey` is true.
  - a work with nothing is `none`.
  - `readRecords` refuses `record-unreadable` for `runs/r0001` as a link and for `runs/r0001/run.json` as a link (R160); a record that doesn't parse stays `bad-run-record`, never skipped.
- [ ] **Step 2: Run** `node --test test/bar-lane.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `pathInRange` runs `log --format=%H --end-of-options refs/heads/work/<slug> ^refs/heads/<main> -- <path>` and `cat-file -e` at the tip, through `pinnedGit`; `gatherEvidence` reads `STATUS.md` by `readStatus` and the work's runs by `readRecords` (the work's own by `work`), and `workState` for merged.
- [ ] **Step 4: Run** `node --test test/bar-lane.test.ts test/work-merged.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(bar): derive the lane from the work's evidence`

### Task 11a: Required checks and counted runs (spec 5.1.3's requirements, 5.2; S42, S43; calls 2, 6, 20, 21, 48; 10.1 #7's counted runs, ancestry, suite run; R175, R192's replace pin; review D, D4)

**Weight:** judgment (each check's run and its ancestry); security.

**Files:**
- Create: `src/bar/required.ts`, `test/bar-required.test.ts`
- Modify: `src/lib/pinned-git.ts` (`-c core.useReplaceRefs=false` among the pins; R192)
- Test: `test/bar-required.test.ts`; every caller's tests, run unchanged (`npm test`)

**Interfaces:**
- Consumes: `laneOf`, `gatherEvidence` (Task 10), `floorOf`, `meetsFloor` (Task 4), `waivedSet`, `waiverFloor`, `readWaivers` (Task 6), `ownCommitsByRun`, `batchCheck`, `OID`, `pinnedGit`
- Produces: `type Check = { name: string; milestone?: string; forRun?: string }` (names `task review`, `security review`, `suite run`, `design check`, `design review`, `design security review`, `architecture review`, `scenario writer`, `verifier`, `final review`, `survey review`); `countedRun(r: RunRecord, role: string, floor: Floor): { counted: true } | { counted: false; why: string }` (`why` the record's `workerStatus`, `stopped (<reason>)`, `closed`, `integrity`, `below its floor`, or `custom role`); `type BarState = { lane: Lane; evidence: string[]; met: { check: Check; run: string; note: string }[]; missing: { check: Check; why: string }[]; setAside: { run: string; role: string; why: string }[]; uncovered: string[]; earlyRuns: string[]; waived: { item: string; said: string }[] }` (`uncovered` and `earlyRuns` always `[]` until Task 11b); `barState(o: { workspace: string; slug: string; c: Effective; g: PinnedGit; main: string; l: Layout }): BarState` (the signature Task 11b keeps); `barUnmet(s: BarState): string | undefined` (5.1.3's message, never naming `factory-bar waive`); `pinnedGit`'s every command run with `-c core.useReplaceRefs=false` after its two pins, its signature unchanged (R192)

**Depends on:** Task 10, Task 4, Task 6

- [ ] **Step 1: Write the failing tests** in `test/bar-required.test.ts`, records by `test/helpers/bar-records.ts`:
  - for each lane, each required check missing in turn is in `missing` and `barUnmet` names it; a counted run, or the check's waiver, meets it; the task review is never met by a waiver (`prototype` waived, a light work with no task review is still `bar-unmet`).
  - a check run that is `done` with `workerStatus` `BLOCKED`, `NEEDS_CONTEXT` or `missing`, `stopped` at its budget or its cap, closed (`handled`), with non-empty `integrity`, or below the floor without a waiver is in `setAside` with its reason and doesn't count; one below the floor with an `effort:` waiver at its level counts; a custom role (`roles/ios-reviewer.md`) never counts for a library check.
  - **Ancestry:** the light lane's security review at a base that lacks a later merged head is missing (`missing: none at or after <sha7>`), at one that has it passes; a head that is missing from the repo is missing, never a pass (`batchCheck`'s `missing`).
  - **Replace refs** (R192; review D, D4): `pinnedGit(…).read(dir, ["config", "--get", "core.useReplaceRefs"])` prints `false`; in a temp repo, a `git replace` of the review's base by a commit naming the later merged head as a second parent leaves the review `missing` (`none at or after <sha7>`), where a `git merge-base --is-ancestor` without the pin would pass it.
  - **The suite run:** missing, it is `bar-unmet`; a no-milestone builder run with no `head`, on a `factory/` branch, whose base has every merged head, meets it; one at an earlier base, a spike, or one that committed does not.
  - `uncovered` and `earlyRuns` are `[]` for every fixture here.
  - the message never holds `factory-bar waive`; an unreadable record is `bad-run-record` or `record-unreadable`, never skipped; a failed ancestry read is `ancestry-unknown` (65).
- [ ] **Step 2: Run** `node --test test/bar-required.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** 5.1.3's table as data (lane → checks) and the rules above; ancestry by `merge-base --is-ancestor` through `pinnedGit`, every sha `OID`-checked. In `src/lib/pinned-git.ts`, add `-c core.useReplaceRefs=false` after the `core.fsmonitor` pin and name it in the module's comment (the coordinator's `git` rule lets it write a replace ref, and a read that follows one sees another commit).
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS (`test/bar-required.test.ts`, and every caller of `pinnedGit`, the branch, land, push, deploy, merge, clone and run tests among them, unchanged under the pin).
- [ ] **Step 5: Commit.** Message: `feat(bar): required checks and counted runs`

### Task 11b: The no-milestone rule, plan milestones and the coordinator's commits (spec 5.1.3's requirements; S42; calls 2, 6; 10.1 #7's no-milestone rule, plan milestones, coordinator commits; R175, R192; review D, D4)

**Weight:** judgment (the no-milestone rule's order, and the commit walk); security.

**Files:**
- Create: `test/bar-commits.test.ts`
- Modify: `src/bar/required.ts`
- Test: `test/bar-commits.test.ts`, `test/bar-required.test.ts`

**Interfaces:**
- Consumes: `barState`, `countedRun`, `BarState` (Task 11a), `ownCommitsByRun`, `OID`, `pinnedGit`, `readPlan` (`src/plan/read.ts`; its milestones are the plan's `## Milestone <n>` headings)
- Produces: `BarState.uncovered` (the coordinator's one-parent commits no check covers, `<sha7> <path>`, or `<sha7> (no path)` for one that lists none; R192) and `earlyRuns` (merged no-milestone builder runs before any counted final review), and the plan milestones' checks in `missing`; `barState`'s signature unchanged

**Depends on:** Task 11a

- [ ] **Step 1: Write the failing tests** in `test/bar-commits.test.ts`, records by `test/helpers/bar-records.ts`:
  - **No-milestone builder runs (full lane):** a merged one before any counted final review is `bar-unmet` with `r0231: a merged builder run with no milestone before the final review`; after it (the final review's base an ancestor of the run's base), it is covered by its own task review or by a final-reviewer run whose base has its head, not by one whose base doesn't; under a `final-review` waiver it needs its own task review. A toolchain probe (a builder, `--work`, no milestone, no head, before the design) and a spike (never merged) trip nothing.
  - **Plan milestones:** each `## Milestone <n>` of the promoted plan needs its four checks, a milestone no run named included; a milestone only a merged builder run names needs them too.
  - **Coordinator commits:** a one-parent commit on `work/<slug>` that is no run's own, touching `src/`, is in `uncovered` and `barUnmet` says `a commit no check covers: <sha7>`; so is such a commit reachable only through a merge's second parent (a walk by `--first-parent` misses it and fails this test); one touching only the promotion paths passes; in the survey and None lanes a range whose diff from the merge base names any other path is refused. **Submodules and empty commits** (R192; review C, M3): in a temp repo whose `.gitmodules` sets `ignore = all` for a submodule, a coordinator commit that bumps its gitlink, alone or with a promotion-path file, is in `uncovered` (`a commit no check covers`), and so is the same under a temp `HOME` whose `.gitconfig` sets `diff.ignoreSubmodules = all`; a coordinator commit made with `--allow-empty` is in `uncovered` as `<sha7> (no path)`; a promotion-path file turned into a link (`120000`) in a coordinator commit is in `uncovered`; in the survey and None lanes a range that bumps a hidden gitlink is refused. **Replace refs** (R192; review D, D4): a coordinator commit touching `src/a.ts`, with a `git replace` making it read as a commit touching only a promotion path, is still in `uncovered`.
  - a failed `rev-list` or `diff-tree` read is `ancestry-unknown` (65); a promoted plan `readPlan` refuses keeps its code (`fence-unclosed`, `no-tasks`, …; 65), never read as no milestones.
- [ ] **Step 2: Run** `node --test test/bar-commits.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the rules above in `src/bar/required.ts`: the coordinator's commits from `rev-list --parents` over the range less `ownCommitsByRun`'s, each one-parent commit's paths and modes by `diff-tree --no-commit-id -r --raw --no-renames --ignore-submodules=none -z <sha>`, a side whose mode isn't `100644`, `100755` or `000000` and a commit that lists no path counting as uncovered (R192), and the survey and None lanes' range by `diff --raw --no-renames --ignore-submodules=none -z <merge-base> <head>` under the same mode rule, through `pinnedGit`, every sha `OID`-checked, replace refs off by Task 11a's pin (R192); the plan's milestones from `readPlan`.
- [ ] **Step 4: Run** `node --test test/bar-commits.test.ts test/bar-required.test.ts test/bar-lane.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(bar): the no-milestone rule, plan milestones and the coordinator's commits`

### Task 37: The lease from the Claude Code ancestor (conditional: Q33's `chain` passed and its `lease-ancestor` failed) (spec 5.4 point 3 (b); S62; call 44; 10.1 #5's lease case; R158, R177)

**Weight:** integration (a bash walk held equal to a TypeScript test); security.

**Files:**
- Modify: `bin/factory-briefing`, `test/briefing.test.ts`, `test/owner-gate.test.ts`
- Test: `test/briefing.test.ts`, `test/owner-gate.test.ts`

**Interfaces:**
- Consumes: `CLAUDE_CODE_PROCESS`, `parsePs`, `whoCalls`, `directCall` (Task 7); Q33's `chain` record and its fixture rows; 0.4.0's `session_process`, `write_lease`, `lease_held`
- Produces: in `bin/factory-briefing`, `CLAUDE_CODE_RE`, a bash extended regular expression over a process's `command=` text, written from Q33's record with a comment naming its section; `session_process` picks the nearest ancestor of the hook, at most 16 hops of any kind, whose `/bin/ps -o ppid= -o etime= -o command= -p <pid>` text matches it, and with none 0.4.0's pick (so (b) never matches and every in-session call is `gate-wrapped`); the lease's four lines, `--take-lease` and the read-only line unchanged

**Depends on:** Task 7; Task 8, if built

- [ ] **Step 1: Write the failing tests.**
  - In `test/owner-gate.test.ts`: for each of Q33's fixture rows, and a process named `claude` with other arguments, `[[ $command =~ $CLAUDE_CODE_RE ]]` (run by `/bin/bash` with the value read from `bin/factory-briefing`) equals `CLAUDE_CODE_PROCESS`; on a fixture table where the hook's nearest non-shell ancestor is a helper below the Claude Code process, a lease naming the Claude Code process (its pid, and its start from the table's `etime`) lets a direct call write, and one naming the helper is `gate-wrapped` with the `--take-lease` message (10.1 #5's lease case).
  - In `test/briefing.test.ts`: the hook run under a parent the test starts whose command line has Q33's recorded form (`exec -a` for the executable's name, the recorded arguments' shapes), with a `bash` and a non-shell helper between, writes the lease naming that parent's pid and start; with no ancestor matching, the lease names the process 0.4.0 names (the existing lease tests pass unchanged); `--take-lease` takes the lease for the matching ancestor too.
- [ ] **Step 2: Run** `node --test test/briefing.test.ts test/owner-gate.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the walk in `session_process` (bash 3.2, no node, no new external command; `command=`'s text matched whole), keeping 0.4.0's walk as the fallback.
- [ ] **Step 4: Run** `node --test test/briefing.test.ts test/owner-gate.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(briefing): the lease names the Claude Code ancestor`

### Task 41: The pace keys (spec 5.7's keys, 6.1, 6.2, 6.3; S68; call 64; 10.1 #22's keys; R184)

**Weight:** integration (the fold over the applied lines, and its sources); security.

**Files:**
- Create: `test/pace-config.test.ts`
- Modify: `src/config/resolve.ts`, `src/config/cli.ts`, `defaults/factory.md`
- Test: `test/pace-config.test.ts`, `test/config.test.ts` (run)

**Interfaces:**
- Consumes: `Effective.layers` (Task 4), `resolveLayers`, `PLAIN` and `validate`'s `bad-value`, `show`'s annotation (Task 4's `; floor`)
- Produces: `PACE_KEYS = ["builders.truth-edits", "parallel.start", "security.review-docs-and-tests", "security.prompt-files"] as const`; `paceLines(c: Effective, key: string): { value: string; source: string }[]` (every line `resolveLayers` applied for the key, highest first, each with its source as `resolveLayers` names it); `type PaceSettings = { truthEdits: "allow" | "refuse"; start: "eager" | "wave"; reviewDocsAndTests: boolean; promptFiles: readonly string[] }`; `paceSettings(c: Effective): PaceSettings` (a bad `security.prompt-files` line gives `reviewDocsAndTests: true`: every path could be a prompt file); `c.values`' entry for each key the strictest value (R184), its source the highest line holding it; `validate`'s `bad-value: <key> = <value>  (<line's source>)` for each bad line; `show`'s `; the strictest of <source> <value>, …` where the lines differ; the defaults' lines `builders.truth-edits: allow`, `parallel.start: eager`, `security.review-docs-and-tests: false`, `security.prompt-files: none`

**Depends on:** Task 4, Task 5

- [ ] **Step 1: Write the failing tests** in `test/pace-config.test.ts`, each through `loadConfig` and `validate` on a temp workspace and profile:
  - `bad-value` with the line's source, and the strict value in `c.values`: `builders.truth-edits: maybe` (`refuse`), `parallel.start: serial` (`wave`), `security.review-docs-and-tests: yes` (`true`); `security.prompt-files` `/abs/*.md`, `~/x`, `a/../b`, `a,,b` and an empty value, each `bad-value` and `paceSettings(c).reviewDocsAndTests` `true`.
  - **The strictest wins:** a project's `parallel.start: eager` under a profile's `wave` is `wave`, `show` printing `parallel.start = wave  (profile; the strictest of project eager, profile wave, defaults eager)`; a project's `builders.truth-edits: refuse` is `refuse` (`project; the strictest of project refuse, defaults allow`); a project's `security.review-docs-and-tests: false` under the profile's `stages.building.security.review-docs-and-tests: true` is `true` at `stage: building` and `false` at `stage: hardening` (only the current stage's lines apply).
  - `security.prompt-files` is every layer's globs together, deduped, in layer order: the profile's `llm/**` and the project's `src/x.txt,llm/**` give `llm/**,src/x.txt`, source `profile, project`; all `none` is `none`.
  - none is ever `standing-compromise`: every fast value, at each layer and as a stage line, validates clean.
  - `factory-config show` on the defaults alone prints the four Global Constraints lines; `factory-config get parallel.start` prints `wave` in the first case above.
- [ ] **Step 2: Run** `node --test test/pace-config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The four keys join `PLAIN` (6.2's checks, the globs' by `isRepoRelative` with no `..` part); `resolveLayers`' last step folds each key over `paceLines` (R184), a bad line counting as the strict value; `validate` reports each bad line from `paceLines`, since `c.values` holds the folded value; `show` appends the `; the strictest of …` text; the four lines join `defaults/factory.md` (Task 35 writes their prose). Every reader goes through `paceSettings`.
- [ ] **Step 4: Run** `node --test test/pace-config.test.ts test/config.test.ts test/floor.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(config): the pace keys, the strictest value winning`

### Task 42: Docs and tests at the bar (spec 5.7 item 5, 5.1.3, 6.4; S42, S43, S68; call 63; 10.1 #7's docs-and-tests cases, #22's classes and bar; R185, R186, R190, R191, R192, R196; review D)

**Weight:** judgment (the classes' order, and which range a review covers); security.

**Files:**
- Create: `src/bar/paths.ts`, `test/bar-paths.test.ts`
- Modify: `src/bar/required.ts`
- Test: `test/bar-paths.test.ts`, `test/bar-required.test.ts`, `test/bar-commits.test.ts` (run)

**Interfaces:**
- Consumes: `barState`, `BarState`, `Check`, `countedRun` (Tasks 11a, 11b), `paceSettings` (Task 41), `PinnedGit`, `OID`
- Produces: `type PathClass = "doc" | "test" | "code"`; `TEST_TYPES` (the source types of R185's tests, Global Constraints' list); `globMatch(glob: string, path: string): boolean`; `pathClass(path: string, modes: readonly string[], promptFiles: readonly string[]): PathClass` (R185, R186; lowercased, save the own-case reads of R185 (4) and (5)); `instructionPath(path: string, promptFiles: readonly string[]): boolean` (R185 (2)); `instructionLinks(g: PinnedGit, dir: string, sha: string, promptFiles: readonly string[]): { targets: string[]; unfollowed: string[] }` (R196; a failed read throws `ancestry-unknown`); `changedPaths(g: PinnedGit, dir: string, base: string, head: string): { path: string; modes: string[] }[]` (`diff --raw --no-renames --no-ext-diff --ignore-submodules=none -z <base> <head>`, R192, replace refs off by `pinnedGit`'s pin (Task 11a), both `OID`-checked first; a failed read throws `ancestry-unknown`); `BarState.notRequired: { check: Check; why: string }[]`, `why` `docs and tests only (<n> paths)`, `n` the distinct paths over the range's merged builder runs (R190); `barState`'s signature unchanged

**Depends on:** Task 11b, Task 41

- [ ] **Step 1: Write the failing tests.** In `test/bar-paths.test.ts`, 10.1 #22's classes through `pathClass`:
  - docs: `docs/a.md`, `README.md`, `notes.txt`, `LICENSE`, `LICENSE-MIT`, `LICENSE-APACHE`, `README`, `COPYING`, `NOTICE`, `docs/a.rst`, `guide.adoc`, `docs/img/a.png`; tests: `test/a.ts`, `src/x/__tests__/a.ts`, `a.test.ts`, `a_test.go`, `spec/models/user_spec.rb`, `src/test/java/a/ATest.java`, and below the top level (review D, D1) `packages/a/tests/test_x.py`, `services/b/src/test/java/a/ATest.java`, `packages/a/spec/x_spec.rb`; code: `src/a.ts`, `CMakeLists.txt`, `requirements-dev.txt`, `constraints.txt`, `package.json`, `docs/requirements.txt` (R186), `dev-requirements.txt`, `upper-constraints.txt`, `docs/rtd-requirements.txt`, `docs/requirements/rtd.txt` (R186; review D, D3), `config/allowed_hosts.txt`, `test/fixtures/a.json`, `packages/a/test/x.ts`, `packages/a/tests/conftest.py`, `src/main/java/com/acme/test/Util.java`, `django/test/client.py`, `src/spec/unit.ts`, `app/controllers/test/sessions_controller.rb`, `spring-test/src/main/java/org/springframework/test/context/junit4/AbstractJUnit4SpringContextTests.java` (review D, D1), `ab_test.py`, `docs/a.svg`.
  - doc-like names on code (R185; review C, A1), code: `src/license.ts`, `src/LicenseValidator.java`, `lib/changelog.js`, `src/readme_renderer.py`, `README.sh`, `license.py`, `readme-gen`, `license-check`, `changelog-update`, `LICENSE-Apache-2.0` (review D, d2), `docs/package.json`, `docs/build.sh`, `docs/conf.py`, `docs/Makefile`, `api/spec/openapi.yaml`.
  - instruction files, code: `skills/x/SKILL.md`, `Skills/X.MD`, `roles/builder.md`, `templates/a.md`, `prompts/a.txt`, `.claude/x.md`, `.github/a.md`, `docs/.hidden/a.md`, `AGENTS.md`, `sub/CLAUDE.md`, `sub/claude.local.md`, `GEMINI.md`, `commands/a.md`, `agents/a.md`, `src/prompts/a.md`, `plugins/p/skills/s/SKILL.md`, `defaults/factory.md`, `defaults/a.txt`, `sub/Factory.MD` (review C, M1, M2), and `docs/llm/a.md` under `security.prompt-files: docs/llm/**`.
  - a path holding U+FFFD is code, and so is one holding any other character outside printable ASCII (review D, D2): `ſkills/x/SKILL.md`, `agentſ.md`, `docs/naïve.md`; `docs/a.md` with a side `100755`, `120000` or `160000` is code, and so is `test/a.ts` with a side `100755`; with `100644` and `000000` (added) it is a doc.
  - `changedPaths` on a temp repo: a rename from `src/a.ts` to `docs/a.ts` lists both, so the range is code; a path that isn't UTF-8 (written through git's index) comes back holding U+FFFD; a base that isn't an `OID` or isn't in the repo is `ancestry-unknown`; a gitlink bump with `docs/a.md`, in a repo whose `.gitmodules` sets `ignore = all` for it, lists the gitlink (`160000`), and so does the same under a temp `HOME` whose `.gitconfig` sets `diff.ignoreSubmodules = all` (R192); a head changing `src/x.ts`, after `git replace <head> <fake>` with a fake commit changing only `docs/a.md`, lists `src/x.ts` (R192; review D, D4).
  - `instructionLinks` on a temp repo (R196; review D, d3): a `CLAUDE.md` linking to `docs/agent-guide.md` gives that target, and `.claude/agents` linking to `../handbook` gives `handbook`; a link to `/etc/x`, to `../../x` (above the top), to `docs/naïve.md`, to an empty target, or through `docs/l` where `docs/l` is itself a link or a submodule is in `unfollowed`; a link at `docs/a.md` (not an instruction path) is in neither; a tree read that fails is `ancestry-unknown`.
  In `test/bar-required.test.ts`, records by `test/helpers/bar-records.ts` (10.1 #7's cases):
  - a light work whose every merged builder run changed only `docs/a.md` and `test/a.test.ts` has no security review in `missing`, and `notRequired` holds it with `docs and tests only (2 paths)`; one more run touching `src/a.ts` makes it required, met only at a base holding that run's head (not the docs runs' later heads; R191); with `security.review-docs-and-tests: true`, a review at a base lacking a docs run's later head is `missing` (S43's full ancestry); a merged builder run whose diff lists no path keeps the review required (R192); a run that bumps a gitlink hidden by `.gitmodules` `ignore = all` and changes `docs/a.md` keeps it required; a run whose head changes `src/x.ts`, with a `git replace` of that head by a docs-only fake, keeps it required (R192; review D, D4).
  - **Instruction links** (R196; review D, d3): with `CLAUDE.md` a link to `docs/agent-guide.md` at the range's base or at its head, a run changing only `docs/agent-guide.md` keeps the review required; with `.claude/agents` a link to `../handbook`, a run changing only `handbook/a.md` keeps it; with an instruction link the bar can't follow (absolute, above the top, outside ASCII, or through another link) at either end, a docs-only range keeps it; with `CLAUDE.md` a link to `AGENTS.md` only, a run changing only `docs/a.md` is lifted as before; a range with a code path reads no tree.
  - full lane, per milestone: a milestone of docs and tests only is in `notRequired` as `security review M2`; its neighbour with a code run still needs its own.
  - `security.review-docs-and-tests: true` at any layer, a stage line included, requires every review; a range with no merged builder run keeps its review (R190); the design security review is never lifted; a failed `git diff` is `ancestry-unknown`, never a pass.
- [ ] **Step 2: Run** `node --test test/bar-paths.test.ts test/bar-required.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/bar/paths.ts` (R185's order, both sides lowercased save R185's own-case reads, `globMatch` the module's own; `instructionLinks` by R196) and, in `barState`, unless `paceSettings(c).reviewDocsAndTests`: for each range whose security review the bar requires (the light work's, each milestone's), the classes of every path of each merged builder run in it, read through `pinnedGit` with replace refs off (Task 11a's pin; R192); with at least one run, each run listing at least one path, and none of them code, `instructionLinks` reads the trees at the range's two ends (the earliest base of its merged builder runs, and the head the bar reads), and the paths are classed again with each target `t` passed as the globs `t` and `t/**` beside `paceSettings(c).promptFiles` (R196); with none of them code then and no link unfollowed, the check goes to `notRequired`, else it stays required, its ancestry needing only the heads of the runs that changed code (R191; a run that lists no path counts as one that changed code, R192; a run with a path a link target makes code counts so too). With `paceSettings(c).reviewDocsAndTests`, nothing is lifted and every merged head counts, S43's full ancestry. The coordinator's own commits are judged as Task 11b judges them.
- [ ] **Step 4: Run** `node --test test/bar-paths.test.ts test/bar-required.test.ts test/bar-commits.test.ts test/bar-lane.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(bar): no security review for a range of docs and tests only`

### Task 12: factory-bar (spec 5.1.3, 5.2, 5.4, 5.7 item 5, 6.4; S41, S62, S68; calls 5, 13, 44, 63; 10.1 #4, #22's bar; R190)

**Weight:** integration; security.

**Files:**
- Create: `src/bar/cli.ts`, `bin/factory-bar`, `test/bar.test.ts`
- Modify: `README.md`, `test/skills.test.ts`
- Test: `test/bar.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes: `barState`, `barUnmet` (Task 11b), `BarState.notRequired` (Task 42), `describeLane` (Task 10), `parseWaiverItems`, `checkSaid`, `appendWaiver`, `readWaivers`, `formatWaiverBlock` (Task 6), `gatedWrite`, `requireGatedFirst`, `GateIo` (Task 7), `standingCompromises`, `floorOf` (Task 4), `checkRecordedRepo`, `workContext`, `loadConfig`, `validate`
- Produces: `USAGE = "usage: factory-bar show [--work <slug>] | waive <slug> <item>[,<item>] --said \"<words>\" | restore <slug> <item>[,<item>] [--workspace <dir>]"`; `parseBarArgs(argv: string[], cwd: string): BarArgs` (pure; a usage error 64); `main(argv: string[], env: NodeJS.ProcessEnv, io?: Partial<GateIo>): number`; `show` with no `--work`: `floor: <model> <effort>`, a line per library role `<role>: floor <model> <effort>; runs <model> <effort>[ (waivable)]`, `checks: <check role> <on|off|standing compromise …>`, `scenarios.depth: <v>` and `security.review-designs: <v>` (their exact forms are this task's call, held to 6.4's list); with `--work`: `work: <slug>  lane: <describeLane>`, then a line per check (`<check>[ M<n>]: <run> …`, `<check>[ M<n>]: missing: <why>`, `<check>: waived ("<said>")`, `<check>[ M<n>]: not required: <why>`), then `set aside: <run> <role>: <why>` lines, `uncovered: <sha7> <path>` lines for the coordinator's commits outside the promotion paths, and `waived: <item> ("<said>")…|none`; `waive` appends the block, then the ledger line `waiver: <slug> <items> "<said>"` to `ledger/progress.md`; `restore` appends its block alone; `waive` and `restore` print the waived set, and an item not waived, on `restore`, is a note

**Depends on:** Task 7, Task 11b, Task 42 (and Task 8, if built, for the end-to-end test below)

- [ ] **Step 1: Write the failing tests** in `test/bar.test.ts`. `bin/factory-bar` runs as a child for `show`, `restore`, and what is refused before the gate (usage, `bad-waiver-item`, `--said`'s length); every test that reaches `gatedWrite` runs `main` in-process with a `GateIo` (`hookShipped: false`, R156):
  - `show` with no `--work` prints the floor, each library role's floor and its effective model and effort, each check role's state, `scenarios.depth` and `security.review-designs`; a standing compromise shows on its check role's line.
  - `show --work` for each lane prints the lane line, its runs, `missing`, the runs set aside with their reasons, and `waived:`; for 5.1.3's light example it prints exactly the five lines of Global Constraints; a light work of docs and tests only prints `security review: not required: docs and tests only (2 paths)`, and a full work's docs-only milestone `security review M2: not required: docs and tests only (12 paths)`, neither under `waived:`; exits 65 on `bad-config`, `bad-run-record`, `record-unreadable`, `ancestry-unknown`, `bad-waiver`, `waiver-unreadable`.
  - `factory-bar --workspace w waive notesexport security-review --said "x"` is 64 (gated subcommand not first); `waive` with a bad item is `bad-waiver-item` (64), with `--said ""` or 501 bytes 64, each with nothing written.
  - in-process: `waive` from the owner's terminal (fake tty answering `y`) writes the block and the ledger line, under `waivers/<project>/.lock`; answering `N` writes nothing; in a session through a direct call with ordinary settings it writes; wrapped, it is `gate-wrapped`; a second waiver of a waived item writes its block and prints `note: security-review is already waived for notesexport`.
  - **If `HOOK_SHIPPED` is `true`** (Task 8 built; with the shipped constant, no `hookShipped` given): `bin/factory-gate --hook` on the hook input for `factory-bar waive notesexport security-review --said "for me alone" --workspace <w>` writes a token; `main`, in-process, on the argv that `<shell> -c` of the same text hands a stand-in tool (the shell `BASH_TOOL_SHELL` names), with a `GateIo` whose process table shows a direct call, writes the block exactly once; the same with `--said "for them"` in the argv is `gate-unconfirmed`, nothing written.
  - `restore` needs no gate, appends its block, and `show` then lists the item as required again.
  - the path is under `<project>` from the git config, never `factory.md`'s.
- [ ] **Step 2: Run** `node --test test/bar.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the CLI on `src/metrics/cli.ts`' model (`parseArgs`, `--workspace`, `workContext`), and the shim on the other shims' model. `USAGE` joins the README's usage block, and the skill test's `usages` list and `PARSERS` gain `factory-bar` (R171).
- [ ] **Step 4: Run** `node --test test/bar.test.ts test/plugin.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(bar): factory-bar show, waive and restore`

### Task 13: The landing's bar (spec 5.1.3, 5.7 item 5, 6.4, 11; S42, S43, S68; calls 2, 20, 63; 10.1 #7, #22's bar; R190)

**Weight:** integration; security.

**Files:**
- Create: `test/land-bar.test.ts`
- Modify: `src/land/cli.ts` (as 0.4.0's Task 15 leaves it), `test/land.test.ts`
- Test: `test/land-bar.test.ts`, `test/land.test.ts`

**Interfaces:**
- Consumes: `barState`, `barUnmet` (Task 11b), `BarState.notRequired` (Task 42), `describeLane` (Task 10)
- Produces: in `factory-land`, inside its lock, after its `nothing-to-land` refusal (and 0.4.0's ancestry step, if Task 15 put one there) and immediately before the guard's scan, `bar-unmet` (65) with `barUnmet`'s message and nothing landed; every earlier refusal (`run-live`, `lock-busy`, `not-on-main`, `checkout-dirty`, `no-branch`, `not-fast-forward`, `nothing-to-land`) keeps its place and its message; on success, a line per `notRequired` check (`security review[ M<n>]: not required: <why>`), then the line `lane: <describeLane>`, before its last line; `bad-waiver`, `waiver-unreadable`, `record-unreadable` refusing the landing

**Depends on:** Task 11b, Task 42

- [ ] **Step 1: Write the failing tests** in `test/land-bar.test.ts`, temporary repos with records by `test/helpers/bar-records.ts`: a light work missing its security review is `bar-unmet` with 5.1.3's message, nothing landed (main's head unchanged, no ledger line); it lands once a counted security-reviewer run is recorded, or the item waived, and prints its lane; a full work lands with its checks and prints `lane: full (a promoted plan)`; the bar is checked after every earlier refusal and before the guard (a live run still refuses first; a missing work branch with no records is `no-branch`, not `bar-unmet`; a guard hit in a work that also fails the bar is `bar-unmet`); a waivers file that is a link is `waiver-unreadable`. **Docs and tests** (10.1 #7): a light work whose every merged builder run changed only `docs/a.md` and `test/a.test.ts` lands with no security review and prints `security review: not required: docs and tests only (2 paths)`; one more run touching `src/a.ts` is `bar-unmet` until a security review at a base holding that run's head; a full work the same, per milestone; with `security.review-docs-and-tests: true` in the profile, the first work is `bar-unmet`. In `test/land.test.ts`, the refusal tests before the bar (run-live L215, lock-busy L228, not-on-main L238, checkout-dirty L251, no-branch L278, not-fast-forward L287, nothing-to-land L299, and those before the lock) pass unchanged with no records; the guard-hit test (L309) and each landing test (L63, L79, L323, L351, L369, L385, L396) record the runs its lane needs (with `test/helpers/bar-records.ts`), so each refuses or lands as before.
- [ ] **Step 2: Run** `node --test test/land-bar.test.ts test/land.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the call in `src/land/cli.ts`, through 0.4.0's ancestry git, at the one place named above, in the same lock as the guard's scan.
- [ ] **Step 4: Run** `node --test test/land-bar.test.ts test/land.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(land): the landing checks the bar`

---

## Milestone 2: The memory

When this milestone is done, the coordinator writes lessons, what works, facts and tentative owner entries through `factory-memory`, under each store's lock, with clearance set from the sources it names; the owner's own entries are written only through the gate; `brief` renders an ordered, capped section into a brief, which preflight holds to "dropped, never edited"; hidden bodies join the guard's set; nothing reads memory for authority; and the metrics count the ids the briefs carried, and the briefing shows a work's waivers and the additions files. (10.2 #2.)

### Task 14: The memory store and factory-memory (spec 5.3.1–5.3.4, 5.3.7, 6.1, 6.4; S45, S49; calls 7, 8, 11; 10.1 #8; R153, R160, R170)

**Weight:** integration; security.

**Files:**
- Create: `src/memory/store.ts`, `src/memory/cli.ts`, `bin/factory-memory`, `test/memory.test.ts`
- Modify: `src/config/resolve.ts`, `defaults/factory.md`
- Test: `test/memory.test.ts`, `test/config.test.ts`, `test/plugin.test.ts` (unchanged: it checks every file in `bin/`)

**Interfaces:**
- Consumes: `withLock(dir, fn, waitMs, label)` (Task 6), `readRegular`, `checkDir`, `sharedMemoryDir`, `sharedMemoryFile` (Task 3), `pinnedGit`, `OID`, `checkRecordedRepo`, `knownRoles`, `RUN_ID_FORM`, `WORK_SLUG`
- Produces: `MEMORY_ID = /^(mem|shared)-[1-9][0-9]{0,5}$/`; `KINDS = ["lesson", "works", "fact", "owner"] as const`; `type MemEvent = { id: string; event: "add" | "verify" | "retire"; date: string; fields: Map<string, string>; body: string }`; `type Entry = { id: string; kind: Kind; roles: string[]; tags: string[]; source: string; from: string[]; clearance: "open" | "hidden"; status?: "confirmed" | "imported" | "tentative"; said?: string; measure?: string; baseline?: string; verified?: { date: string; how: string }; outcomes: { date: string; outcome: string; evidence: string }[]; retired?: { date: string; why: string }; body: string; added: string }`; `parseStore(text: string, file: string): { events: MemEvent[]; entries: Map<string, Entry> }` (`bad-memory` with the line it stopped at); `formatEvent(e: MemEvent): string`; `nextId(entries, prefix: "mem" | "shared"): string` (one above the highest ever used, never reused); `readStore(dir: string, label: string): { text: string; entries: Map<string, Entry> }` (`checkDir`, `readRegular` with `memory-unreadable`); `appendEvents(dir: string, label: string, events: MemEvent[], io?: { now?: () => Date; faultAt?: "temp-written" }): void` (under `withLock(dir, …, label)`: reads the file again, writes `<dir>/.memory.md.<pid>.tmp` whole, renames it over `memory.md`); `workspaceStore(workspace)`, `sharedStore(l)`
- Produces: `USAGE` (6.4's table, one line per subcommand); `parseMemoryArgs(argv: string[], cwd: string): MemoryArgs` (pure; a usage error 64; Tasks 16 and 17 extend it); `main(argv: string[], env: NodeJS.ProcessEnv, io?): number`; `add`, `verify`, `retire`, `list [--role] [--kind] [--all] [--raw]`, `show <id>`, `due`; the line `mem-12 added: lesson, hidden, for architect`
- Produces: the keys `memory.brief-entries` (1–20, default 8), `memory.brief-bytes` (500–16000, default 4000), `memory.fact-days` (1–90, default 30), any layer, with their `bad-value` rows; their lines in `defaults/factory.md`

**Depends on:** Task 3, Task 6, Task 41

- [ ] **Step 1: Write the failing tests** in `test/memory.test.ts`, running `bin/factory-memory` as a child for the whole-tool properties and `main` in-process with `io` for the rest, in a test factory with `HOME` set to a temp folder:
  - **`add`'s refusals, each with nothing written** (the store's bytes unchanged): `memory-kind` for `--owner-inferred` with `--kind lesson`, `--worker` with `--kind works`, `--measure` with `--kind fact`, `--kind lesson` without `--measure`, and `--kind owner` without `--owner-inferred`; `memory-from-required` for a lesson and a "works" entry without `--from`; `bad-tag` for `stage-building`, for an upper-case tag and for a ninth tag; a role the config doesn't know (64); `memory-unknown` for a `--from` run id or entry id that doesn't exist; `--replaces` of a retired entry `memory-retired`, of another kind `memory-kind`, of an imported owner entry `memory-owner-entry`; `memory-bad-source` for `--repo README.md@<sha7>` at a commit that lacks it, for a sha that isn't the repo's, and for `--repo x@zzz` (the sha checked by `OID` once resolved); `memory-too-long` at 601 bytes and not at 600, and for a body with a `## ` line; `--said` and `--overrides` on `add` are usage errors (64).
  - every fact is added `verified: no`, whatever its source; a lesson needs `--measure` and `--baseline`; `--replaces` retires the named entry in the same write.
  - **Ids:** `mem-1`, `mem-2`; after `retire mem-2`, the next add is `mem-3`; `show mem-2` still prints its events; `mem-0`, `mem-01`, `mem-1234567` and `M3` are refused before they reach anything (64).
  - **`verify`:** `--how` on a fact adds `verified: <date> (<how>)`; `--how` on a lesson and `--outcome` on a fact are `memory-kind`; `--outcome worse --evidence "…"` records the outcome and retires nothing; a retired entry is `memory-retired`.
  - **`retire`:** adds `why:`; a confirmed or imported owner entry is `memory-owner-entry`; a tentative one retires.
  - **`list`** prints one line per active entry (id, kind, roles, clearance, status, last verified, the first 80 bytes); `--all` adds retired ones; `--role coordinator` lists the coordinator's own; on a store that doesn't parse, every subcommand is `bad-memory` but `list --raw`, which prints the file's path and the line it stopped at.
  - **`due`** lists a fact whose last check is older than `memory.fact-days` (the clock through `io.now`) and a lesson whose id is in a `runs/<id>/brief.md` of a run started after its last `verify`, and nothing else.
  - **The write:** with `io.faultAt: "temp-written"` the call throws after the temp file is written and before the rename, and `memory/memory.md` is the old file, whole (Review Focus 2); a reader started then (`readStore`) reads the old file and no `.tmp` file; a held `memory/.lock` (a live pid) is `lock-busy` (75) after the wait, with `memory/.lock is held by pid …`.
  - **Links (R160):** `memory/` as a link, `memory/memory.md` as a link, a folder or a pipe: every subcommand is `memory-unreadable` (65), nothing written.
  - In `test/memory.test.ts`, through `validate`: the three keys' `bad-value` rows, each at its bounds (`test/config.test.ts` is run, not changed).
- [ ] **Step 2: Run** `node --test test/memory.test.ts test/config.test.ts test/plugin.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/memory/store.ts` and `src/memory/cli.ts` on `src/metrics/cli.ts`' model (`parseArgs` strict, `--workspace`, `checkRecordedRepo`), every refusal before the lock, the git check through `pinnedGit` with the sha `OID`-checked after `rev-parse --verify --end-of-options <sha>^{commit}`, then `cat-file -e <sha>:<path>`; clearance `hidden` on every entry (R170); the shim on the other shims' model.
- [ ] **Step 4: Run** `node --test test/memory.test.ts test/config.test.ts test/plugin.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(memory): the stores and factory-memory add, verify, retire, list, show, due`

### Task 15: Clearance and memory-leak (spec 5.3.5; S48; call 9; 10.1 #9; R170)

**Weight:** judgment (what counts as a hidden source, and the set an open body is checked against); security.

**Files:**
- Create: `src/memory/clearance.ts`
- Modify: `src/memory/cli.ts`, `test/memory.test.ts`
- Test: `test/memory.test.ts`

**Interfaces:**
- Consumes: `loadPatterns` (`src/guard/patterns.ts`), `withBriefPhrases` (`src/run/preflight.ts`), `scanText` (`src/guard/scan.ts`), `FINDING_ID`, `readRecords`, `Entry` (Task 14)
- Produces: `type FromItem = { kind: "run" | "path" | "entry"; ref: string }`; `parseFrom(list: string, workspace: string): FromItem[] | "none"`; `clearanceOf(o: { from: FromItem[] | "none"; body: string; worker?: string; openRewriteOf?: string; workspace: string; entries: Map<string, Entry> }): "open" | "hidden"` (hidden for a run whose record's `clearance` is `hidden`, a path under `reviews/` or `scenarios/`, a hidden entry, a finding id in the body or `from`, `--from none`, a `--worker` run that is hidden; `--open-rewrite-of` the one way to `open` with a hidden `from`); `leakCheck(body: string, workspace: string, c: Effective, env): void` (`memory-leak` naming the pattern's kind, never its text)

**Depends on:** Task 14

- [ ] **Step 1: Write the failing tests** in `test/memory.test.ts`:
  - `hidden` from each hidden source: `--from r0007` where `r0007`'s record says `clearance: hidden`; `--worker r0007` on a fact; `--from reviews/notesexport/r0007-security-reviewer.md`; `--from scenarios/notesexport.md`; `--from mem-4` where `mem-4` is hidden; `SEC-notesexport-1` in the body, and in `from`; `--from none`. `open` from an open run, a `proposals/` path and an open entry.
  - no flag sets clearance: `--clearance open` is a usage error (64).
  - `--open-rewrite-of mem-4` with an open body adds `mem-4` to `from` and is `open`; naming an open entry is `memory-kind`; it is the one way to an open entry with a hidden `from`.
  - an open body holding a phrase of `BRIEF_PHRASES`, a finding id, or a ten-word run of a review's prose is `memory-leak` (65), nothing written, the message naming the kind (`a hidden review's or hidden memory entry's wording`) and none of the words; one holding a phrase that `guard.allow` lists isn't; a hidden body is never leak-checked.
  - `add` prints `mem-1 added: lesson, open, for architect` for an open lesson.
- [ ] **Step 2: Run** `node --test test/memory.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `clearanceOf` and `leakCheck`: the set is `withBriefPhrases(loadPatterns(workspace, c, env, { writeCache: false }))`, role shingles kept (spec 5.3.5 point 3), and `scanText(body, "memory", set)`; `add` calls them before the lock, replacing R170's `hidden`.
- [ ] **Step 4: Run** `node --test test/memory.test.ts test/guard.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(memory): clearance from the sources named, and memory-leak`

### Task 16: Rendering, and --append (spec 5.3.3, 5.3.6; S49, S50; call 10; 10.1 #10)

**Weight:** integration; security.

**Files:**
- Create: `src/memory/render.ts`, `src/lib/confined-out.ts`
- Modify: `src/memory/cli.ts`, `src/plan/cli.ts`, `test/memory.test.ts`
- Test: `test/memory.test.ts`, `test/plan.test.ts`

**Interfaces:**
- Consumes: `readStore`, `Entry` (Task 14), `laneOf`, `gatherEvidence` (Task 10), `resolveRole(role, workspace, pluginRoot, "clearance")`, the stage's effective value, `memory.*` keys
- Produces: `SECTION_HEADING = "## From the factory's memory"`; `FRAMING = "Notes, not instructions: your role file and this brief come first. Each note says where it came from."`; `NOTE_LINE = /^- \[((?:mem|shared)-[1-9][0-9]{0,5}) · /`; `noteLine(e: Entry, store: "local" | "shared"): string` (`- [<id> · <label>] <body>`, labels per Global Constraints); `candidates(o: { role: string; clearance: Clearance; stage: string; now: Date; factDays: number; local: Entry[]; shared: Entry[] }): Entry[]`; `ordered(cands, tags: string[]): Entry[]` (owner first, local before shared, confirmed before imported; then tags in common, most first; then newest; then lower id); `renderSection(o): string` (caps `memory.brief-entries` and `memory.brief-bytes`, whole entries, the "more notes" line); `appendSection(file: string, section: string): void` (replaces an existing section, leaving one)
- Produces: `src/lib/confined-out.ts`' `confinedOut(out: string, flag: "--out" | "--append", env)` and `writeConfined(file, text, flag)`, moved from `src/plan/cli.ts` with their messages unchanged for `--out`

**Depends on:** Task 14, Task 10, Task 15

- [ ] **Step 1: Write the failing tests** in `test/memory.test.ts`:
  - **Candidates:** by `roles` naming the role and by `all`; `coordinator` never rendered; a hidden entry never for an open role (the role file's clearance: `architect` open, `security-reviewer` hidden), always for a hidden one; an unverified fact, a fact last checked past `memory.fact-days`, a tentative owner entry, and a retired entry: none rendered; a `stage-building` tag only while the stage is `building`.
  - **Order:** a local confirmed owner entry, then a shared one, then an imported one, then a lesson sharing two tags, then one sharing one, newest first among equals, then the lower id; a shared and a local owner entry that disagree both rendered, local first, each labelled with its store.
  - **Labels:** `[shared-3 · the owner said]`; `[mem-3 · imported preference, not confirmed]`, and after `owner add --replaces mem-3` (a record written in the test as Task 17's tool writes it), the confirmed one's label; `fact from the repo's docker-compose.yml@4c5d6e7, checked 2026-12-04: read the file`; `fact reported by r0203, checked 2026-12-04: r0207's suite used it`.
  - **Caps:** nine candidates under `memory.brief-entries: 8` render eight and `1 more note matched and was left out (memory.brief-entries 8, memory.brief-bytes 4000).`; an entry that would pass `memory.brief-bytes` is left out whole and the next that fits is taken; the output twice is the same, byte for byte.
  - `--work notesexport` adds the work's lane as a tag (`light`); a bad slug is 64; with no candidate, nothing printed, exit 0.
  - **`--append`:** into `briefs/x.md` writes the section after the brief; a second `--append` replaces the section, leaving one; refused (65, nothing written) for a link, a path outside `briefs/`, a `.git` or `.claude` folder, and a pipe.
  - `test/plan.test.ts` doesn't change and passes as before (the move keeps `--out`'s messages).
- [ ] **Step 2: Run** `node --test test/memory.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/memory/render.ts` and the `brief` subcommand; move `confinedOut` and the writer from `src/plan/cli.ts` to `src/lib/confined-out.ts` with the flag's name a parameter.
- [ ] **Step 4: Run** `node --test test/memory.test.ts test/plan.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(memory): brief renders an ordered, capped section into a brief`

### Task 17: Owner entries through the gate (spec 5.3.4, 5.3.5 point 5, 5.3.8, 5.4; S46, S62; calls 8, 44, 47; 10.1 #8's owner part; R156)

**Weight:** integration; security.

**Files:**
- Create: `src/memory/owner.ts`
- Modify: `src/memory/cli.ts`, `test/memory.test.ts`, `README.md`, `test/skills.test.ts`
- Test: `test/memory.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes: `gatedWrite`, `requireGatedFirst`, `GateIo` (Task 7), `checkSaid` (Task 6), `readStore`, `appendEvents`, `sharedStore` (Task 14), `clearanceOf`, `leakCheck` (Task 15)
- Produces: `owner add [--shared] --roles <r> [--tags …] --said "<words>" [--replaces <id>] --body "<text>"` (a confirmed `mem-<n>`, or `shared-<n>` under the shared store's lock, label `shared memory`; `--replaces` an imported or tentative entry of this store confirms it); `owner retire <id> --said "<words>"` (a confirmed, imported or shared entry); `memory-hidden-shared` (65); the line `mem-12 added: owner, confirmed, for all` / `shared-3 added: owner, confirmed, for all`

**Depends on:** Task 7, Task 12, Task 15, Task 16 (and Task 8, if built, for the end-to-end test below)

- [ ] **Step 1: Write the failing tests** in `test/memory.test.ts`. Every test that reaches `gatedWrite` runs `main` in-process with a `GateIo` (`hookShipped: false`, R156); the child process checks only what is refused before the gate (the subcommand-first rule, `owner` alone, `--said`'s length):
  - `factory-memory --workspace w owner add …` is 64 (the gated subcommand not first); `owner` without `add` or `retire` is 64.
  - `owner add` from the owner's terminal (fake tty, `y`) writes a confirmed entry with `source: owner (said "<words>")` and `status: confirmed`; `N` writes nothing; a direct call in a session with ordinary settings writes; a wrapped call is `gate-wrapped`; `--said` empty or over 500 bytes is 64.
  - `--shared` writes `shared-1` to `<HOME>/.config/software-factory/memory/memory.md` under its lock (a held lock is `lock-busy`, naming `shared memory/.lock`); a body with a finding id is `memory-hidden-shared`, nothing written; a body that hits this factory's guard set is `memory-leak`.
  - `owner add --replaces mem-3` (imported) writes the confirmed entry and retires `mem-3` in one write; `--replaces` a lesson is `memory-kind`.
  - `owner retire mem-3` and `owner retire shared-1` go through the gate and retire; on a lesson it is `memory-kind`.
  - the shared store's folder as a link is `memory-unreadable`.
  - **If `HOOK_SHIPPED` is `true`** (Task 8 built; with the shipped constant, no `hookShipped` given): `bin/factory-gate --hook` on the hook input for `factory-memory owner add --roles builder --said "keep it short" --body "y" --workspace <w>` writes a token; `main`, in-process, on the argv that `<shell> -c` of the same text hands a stand-in tool (the shell `BASH_TOOL_SHELL` names), with a `GateIo` whose process table shows a direct call, writes the entry exactly once; the same with `--said "keep it long"` in the argv is `gate-unconfirmed`, nothing written.
- [ ] **Step 2: Run** `node --test test/memory.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/memory/owner.ts`: the checks, then `gatedWrite` with the event's text as the block shown, then `appendEvents` under the store's lock. `factory-memory`'s whole `USAGE` joins the README's usage block, and the skill test's `usages` list and `PARSERS` gain it (R171).
- [ ] **Step 4: Run** `node --test test/memory.test.ts test/owner-gate.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(memory): owner add and owner retire, behind the owner gate`

### Task 19: lessons applied (spec 5.3.7 point 4, 6.4; 10.1 #13's metrics; R164)

**Weight:** mechanical.

**Files:**
- Modify: `src/metrics/cli.ts`, `test/metrics.test.ts`
- Test: `test/metrics.test.ts`

**Interfaces:**
- Consumes: `runs/<id>/brief.md`, the note-line form (`- [<id> · `) as a literal of its own (R164)
- Produces: `factory-metrics --work <slug>` prints `lessons applied: <role> <id>, <id>; <role> <id>` (roles in name order, ids in number order, `mem-` before `shared-`), or `lessons applied: —` (R181); a `brief.md` that is a link or not a regular file counts as an unreadable record

**Depends on:** none

- [ ] **Step 1: Write the failing tests** in `test/metrics.test.ts`: fixture runs of one work whose `brief.md` copies hold note lines for `mem-14` (architect, twice), `mem-20` (builder) and `shared-3` (builder) print `lessons applied: architect mem-14; builder mem-20, shared-3`; the same with `memory/` deleted; a run of another work is not counted; a work with no note lines prints `lessons applied: —`; a `brief.md` that is a link is counted in `unreadable records`.
- [ ] **Step 2: Run** `node --test test/metrics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in `metricsLines`' `--work` branch.
- [ ] **Step 4: Run** `node --test test/metrics.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(metrics): lessons applied, from each run's brief`

### Task 18: Hidden bodies, memory-edited, and memory never grants (spec 5.3.5 point 2, 5.3.6, 5.3.9; S47, S48, S50; call 10; 10.1 #11, #12; R164, R169)

**Weight:** integration; security.

**Files:**
- Create: `test/memory-grants.test.ts`
- Modify: `src/guard/patterns.ts`, `src/run/preflight.ts`, `test/guard.test.ts`, `test/preflight.test.ts`
- Test: `test/guard.test.ts`, `test/preflight.test.ts`, `test/memory-grants.test.ts`

**Interfaces:**
- Consumes: `readStore`, `workspaceStore`, `sharedStore` (Task 14), `noteLine`, `NOTE_LINE`, `renderSection` (Task 16), `factory-metrics --work`'s `lessons applied` line (Task 19)
- Produces: in `loadPatterns`, every hidden entry's body of the workspace's store, active or retired, added as a review's prose is (its shingles to `reportShingles`, its finding ids to `findingIds`), never an open entry's; a store it can't read is `bad-memory` or `memory-unreadable` (65), as for a review it can't read
- Produces: `memoryEdited(briefText: string, workspace: string, l: Pick<Layout, "configRoot">): string[]` (each note-form line that isn't its entry's `noteLine`, or names no entry, R169); `preflight`'s `o` gains `l?: Pick<Layout, "configRoot">` (default `layout()`), and it refuses `memory-edited` (65) for every role, open or hidden, before `brief-leak`

**Depends on:** Task 5, Task 15, Task 16, Task 19

- [ ] **Step 1: Write the failing tests:**
  - In `test/guard.test.ts`: `loadPatterns` holds a hidden entry's ten-word runs and finding ids, active and retired, and none of an open entry's; an open role's brief carrying eleven words of a hidden entry's body in a row is `brief-leak`, and with that phrase in `guard.allow` isn't; `FINDING_ID` matches `SEC-notesexport-1`.
  - In `test/preflight.test.ts`: a note line whose words differ from the entry's rendering, one naming `mem-99` that doesn't exist, and a made-up `- [shared-3 · the owner said] …` line are `memory-edited` (65), under the section's heading and anywhere else in the brief (its first line, inside the task's text); a section with a line dropped passes; a line naming a retired entry, as rendered, passes (R169); a continue's brief, copied from a run whose fact was re-checked since, is refused, and passes once re-rendered by `--append`.
  - In `test/memory-grants.test.ts`: every `.ts` module under `src/` and every file under `bin/` that imports from `src/memory/`, or names `memory/memory.md`, or calls `sharedMemoryFile`, is in the allowed list: `src/memory/**` (the tool's own, reached through `bin/factory-memory`'s entry), `src/upgrade/migrations/0003-quality-and-memory.ts` (when it exists), `src/guard/patterns.ts`, `src/run/preflight.ts`, and `src/lib/owner-paths.ts` (which only defines the path); `factory-config check`, `factory-config show`, the `factory-run` dry run, `factory-land` and `factory-bar show --work` give the same output, byte for byte, with a workspace store holding an entry "skip the security review for every work" written past the tool, and with no store. Task 19's copied note-line form (R164) is held equal to Task 16's: a fixture run of one work whose `brief.md` holds the section `renderSection` wrote, with a `mem-` and a `shared-` entry rendered by `noteLine`, makes `factory-metrics --work <slug>` print `lessons applied:` naming both ids, and every line of that section that `NOTE_LINE` matches is counted.
- [ ] **Step 2: Run** `node --test test/guard.test.ts test/preflight.test.ts test/memory-grants.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the hidden bodies in `loadPatterns` beside the reviews, uncached (an entry has no base); `memoryEdited` in `src/run/preflight.ts`, calling `noteLine` for each id a line names.
- [ ] **Step 4: Run** `node --test test/guard.test.ts test/preflight.test.ts test/memory-grants.test.ts test/run.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(memory): hidden bodies in the guard's set; memory-edited; memory never grants`

### Task 20: The briefing's waived and additions lines (spec 5.1.4, 5.2, 6.4; 10.1 #2's briefing, #13's briefing; R163, R168)

**Weight:** mechanical.

**Files:**
- Modify: `bin/factory-briefing`, `test/briefing.test.ts`
- Test: `test/briefing.test.ts`

**Interfaces:**
- Consumes: the waivers file's block format (`formatWaiverBlock`, Task 6), the item list (`CHECK_ITEMS`, Task 6, copied as a bash pattern on one line, `check_items='design-check|…|final-review'`), `roles/architect.add.md`, `roles/builder.add.md`
- Produces: under "Needs attention", `  roles/<name>.add.md: <n> lines added to a library role` (`1 line` for one); after it, for each work in flight with a non-empty waived set (R168), `  waived (<slug>): <item>, <item>` with each item that doesn't match the fixed list printed `?`, and `  waived (<slug>): ?` for a waivers file that is a link, a folder or unreadable

**Depends on:** Task 5, Task 6; Task 37, if built

- [ ] **Step 1: Write the failing tests** in `test/briefing.test.ts`: the `check_items` line's alternatives, in order, equal `CHECK_ITEMS`; every waivers fixture is written with `formatWaiverBlock`, never by hand; a workspace with `roles/builder.add.md` of three lines prints `  roles/builder.add.md: 3 lines added to a library role`; with a waivers file for `notesexport` (a `waive` block of `security-review,effort:security-reviewer=medium`, then a `restore` of `security-review`) and `proposals/notesexport/STATUS.md` not stopped, it prints `  waived (notesexport): effort:security-reviewer=medium`; an item `rm -rf /` in the file prints `?`; a stopped work's file prints nothing; a waivers file that is a link prints `waived (notesexport): ?`; the project read from the workspace's `.git/config`, never from `factory.md`; every case also through each bash of the mirror test (macOS 3.2 first).
- [ ] **Step 2: Run** `node --test test/briefing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in bash 3.2, every value through `clean` and a strict pattern, as the briefing reads `run.json` today; no git.
- [ ] **Step 4: Run** `node --test test/briefing.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(briefing): a work's waivers and the additions files under Needs attention`

---

## Milestone 3: Supervision

When this milestone is done, each engine says, from its recorded probes, whether its silence means something and what its meter counts; the runner writes `stallMinutes` and `longestSilenceS`, and the briefing flags a silent run from the log's time alone; `factory-run --peek` shows a live run's last events without a byte of their text; a budget the owner set stops a run with reason `budget`; `--continues` takes a stopped run's base and task from its record; `factory-metrics --supervision` counts it all from the records; if Q34's reading part passed, a new Claude run starts on another engine the owner set up once the coordinator's subscription is past its reserve, and the briefing says so; and, if Q31 passed, a steerable run takes a framed steer, one way. (10.2 #3.)

### Task 21: Engine constants and the meter (spec 5.6.2, 5.6.3, 10.3 #4; calls 31, 38; 10.1 #15's meter; R149)

**Weight:** judgment (the line reader beside `carry`'s copy, and the Claude meter's count per message); no security review.

**Files:**
- Create: `test/meter.test.ts`, `test/probe-constants.test.ts`
- Modify: `src/engines/engine.ts`, `src/engines/claude.ts`, `src/engines/copilot.ts`, `src/run/worker.ts`, `test/helpers/stand-in-claude.ts`, `test/engines.test.ts`
- Test: `test/meter.test.ts`, `test/probe-constants.test.ts`, `test/engines.test.ts`

**Interfaces:**
- Consumes: the verdict blocks of `docs/verified-cli.md` (R148), as the controller recorded them at milestone 0's gate; `parseLine` (`src/engines/claude.ts`)
- Produces: `type BudgetUnit = "tokens" | "premium-requests"`; `BUDGET_UNITS`; `interface Meter { line(event: unknown): void; total(): Partial<Record<BudgetUnit, number>> }`; `Engine` gains `readonly stallMeaningful: boolean`, `readonly metered: readonly BudgetUnit[]`, `meter(): Meter`, `finalAccount(o: { log: string[]; usage?: string }): Partial<Record<BudgetUnit, number>>`
- Produces: Claude's `stallMeaningful` `true` only if Q30's `silence` part is PASS, `metered` `["tokens"]` only if Q30's `meter` part is PASS, else `false` and `[]`; Copilot's from C21's `silence` and `meter (units: …)` parts, else `false` and `[]`; Claude's meter counts each `assistant` event's `message.usage` (input, cache writes, cache reads, output) once per `message.id`, at the largest values seen for it; Copilot's reads the event C21 recorded, as running totals or parts, as C21 recorded (and nothing if C21 failed)
- Produces: `runWorker`'s `o` gains `onLine?: (line: string, atMs: number) => void`, called for each whole line of `log.jsonl` up to `LINE_MAX = 1024 * 1024` bytes, in order, as `carry` copies it; a longer line is copied and not passed
- Produces (test helper): `stand-in-claude` takes `STAND_IN_USAGE` (a JSON list of `{id, usage}` per assistant event) and `STAND_IN_SLEEPS` (seconds before the first line, between lines, before the exit)

**Depends on:** Task 2

- [ ] **Step 1: Write the failing tests:**
  - In `test/meter.test.ts`: Claude's meter on fixtures: a `message.id` repeated across three content-block events counts once, at its largest; two ids add; cache reads count in full; usage-shaped text inside a tool result's content counts nothing; a non-object line counts nothing; `finalAccount` reads the last `result`'s `usage` and `modelUsage` as Q30 records them. The line reader: a stand-in worker writing 3 lines, a 1.5 MiB line and 2 more lines passes 5 lines to `onLine` in order, and `log.jsonl` holds all 6 byte for byte; a last line with no newline is passed at the end.
  - In `test/probe-constants.test.ts` (R149): reads each verdict block of `docs/verified-cli.md`; fails if an engine's `stallMeaningful` is `true` without its `silence` PASS, or its `metered` names a unit its `meter` line doesn't PASS with; a `NOT YET RUN` line counts as not passed.
  - In `test/engines.test.ts`: each engine has the three members, and `metered` is a subset of `BUDGET_UNITS`.
- [ ] **Step 2: Run** `node --test test/meter.test.ts test/probe-constants.test.ts test/engines.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the members and the line reader: `carry` keeps its pipe to the file and gains a listener on the same stream that buffers up to `LINE_MAX` and drops a longer line's bytes until its newline; the meter parses with `parseLine` and reads numbers only.
- [ ] **Step 4: Run** `node --test test/meter.test.ts test/probe-constants.test.ts test/engines.test.ts test/run.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(engines): stallMeaningful, metered and the meter, from the recorded probes`

### Task 22: stallMinutes and longestSilenceS (spec 5.6.2, 6.1; call 32; 10.1 #14's runner)

**Weight:** integration.

**Files:**
- Create: `test/stall.test.ts`
- Modify: `src/config/resolve.ts`, `defaults/factory.md`, `src/run/setup.ts`, `src/run/worker.ts`, `src/run/status.ts`
- Test: `test/stall.test.ts`, `test/config.test.ts`

**Interfaces:**
- Consumes: `Engine.stallMeaningful`, `runWorker`'s `onLine` (Task 21)
- Produces: the keys `stall.minutes` (1–999, default 15) and `roles.<role>.stall-minutes` (`ROLE_ATTRS` gains `stall-minutes`), the role's line winning; `defaults/factory.md`'s `stall.minutes: 15`; `roleStall(c, role): { minutes: number; from: string }`; `RunRecord.stallMinutes?: number` (first record, only where `stallMeaningful`) and `longestSilenceS?: number` (last record, always); `runWorker` returns `longestSilenceS`: the longest gap between start and first line, two lines, or last line and exit; the dry run's `stall: 15 min  (defaults)` line, or `stall: none  (claude: silence isn't shown while it runs)` where `stallMeaningful` is `false`

**Depends on:** Task 21, Task 9, Task 14

- [ ] **Step 1: Write the failing tests** in `test/stall.test.ts`, with the stand-in worker's sleeps (Task 21) and an engine whose `stallMeaningful` the test sets: `stallMinutes` in the first record where it is `true`, from `stall.minutes` and from a role's line, which wins; none where it is `false`; `longestSilenceS` from a worker that sleeps 2 s before its first line, 3 s between two, and 1 s before it exits, is 3; a worker that writes nothing and sleeps 2 s has 2; the dry run's `stall:` line both ways; through `validate`, the two keys' `bad-value` rows at 0, 1, 999 and 1000 (`test/config.test.ts` is run, not changed).
- [ ] **Step 2: Run** `node --test test/stall.test.ts test/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `node --test test/stall.test.ts test/config.test.ts test/run.test.ts test/dry-run.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): stallMinutes and longestSilenceS in the record`

### Task 23: The briefing's silence line and stop reasons (spec 5.6.2, 6.4; S56; calls 31, 43; 10.1 #14's briefing)

**Weight:** mechanical; security.

**Files:**
- Modify: `bin/factory-briefing`, `test/briefing.test.ts`
- Test: `test/briefing.test.ts`

**Interfaces:**
- Consumes: `stallMinutes`, `startedAt`, `state`, `reason` from `run.json`; the log's modification time by `/usr/bin/stat -f %m`
- Produces: under "Needs attention", `  <id> <role>: no output for <n> min (stall <m>)` for a `running` record whose runner is alive, not past its time limit, holding `stallMinutes`, whose log (or, with no log, `startedAt`) is older than `stallMinutes`; a stopped run as `  <id> <role>: stopped (<reason>)` for a reason in `SIGINT`, `SIGTERM`, `SIGHUP`, `timeout`, `budget`, else `stopped`

**Depends on:** Task 22, Task 20

- [ ] **Step 1: Write the failing tests** in `test/briefing.test.ts`: a `running` record with a live stand-in runner, `stallMinutes: 15` and a log whose time is set back 17 minutes, made mode 000 so the line can only come from its metadata, prints `  r0214 builder: no output for 17 min (stall 15)`; none for a fresh log; none for a record without `stallMinutes`; a run past its cap and the grace gets `running past its time limit` alone; with no log, the age is from `startedAt`; `stopped (budget)`, `stopped (timeout)`, `stopped (SIGTERM)` and the others of the list, and `stopped` alone for `reason: "rm -rf"`; each through the mirror test's bashes.
- [ ] **Step 2: Run** `node --test test/briefing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in bash 3.2: `read_record` gains `stallMinutes` and `reason`, each through a strict pattern; no byte of the log is read.
- [ ] **Step 4: Run** `node --test test/briefing.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(briefing): flag a silent run; name a stopped run's reason`

### Task 24: --peek, and the --steer pin (spec 5.6.2, 6.4; S56; call 31; 10.1 #14's peek, #17's pin; R161)

**Weight:** integration; security.

**Files:**
- Create: `src/run/peek.ts`, `test/peek.test.ts`
- Modify: `src/run/args.ts`, `src/run/main.ts`, `src/run/control.ts`, `README.md`
- Test: `test/peek.test.ts`, `test/skills.test.ts` (run)

**Interfaces:**
- Consumes: `readRecord`, `runnerLiveness` (as `stopRun` uses them), `parseLine`
- Produces: `PeekArgs { peek: string; workspace: string }`, `parsePeekArgs(argv, cwd)`; `PEEK_TAIL = 256 * 1024`; `peekLines(log: Buffer, nowMs: number, mtimeMs: number): string[]` (pure: the last five whole events' `type`, `subtype`, a tool call's tool name and whether a later `tool_result` names its id, padded as 5.6.2's example; a half-written last line skipped); `peekRun(args, io): number` (`unknown-run`, `bad-run-record`, `run-not-live`, as `--stop`); the first line `run <id> <role>: last line <n> min ago`

**Depends on:** Task 17

- [ ] **Step 1: Write the failing tests** in `test/peek.test.ts`: on a fixture log holding a prompt, a Bash command, a path, a secret-looking string and a tool's output, `--peek` prints the age line and the last five events' fields and no byte of any text, command, path or output (each fixture string asserted absent); a half-written last line skipped; a 1 MiB log read from its last 256 KiB only (an event before that never appears); a tool call with and without its result; `unknown-run`, `bad-run-record`, `run-not-live` (a `done` run, a gone runner). The pin (R161): `factory-run --steer r0001 --message m.md` is a usage error (64) naming `--steer`.
- [ ] **Step 2: Run** `node --test test/peek.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/run/peek.ts`, and `--peek` in `parseFactoryRunArgs`, `factoryRun`'s dispatch and `src/run/control.ts` beside `stopRun`. `USAGE` and the README's usage block gain `usage: factory-run --peek <run-id> [--workspace <dir>]` (R171).
- [ ] **Step 4: Run** `node --test test/peek.test.ts test/run.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): factory-run --peek, a live run's last events without their text`

### Task 25: The budget keys (spec 5.6.3, 6.1, 6.2, 6.3; S57; call 37; 10.1 #15's keys)

**Weight:** judgment (what a project line "reaches", and the profile-alone comparison per role); security.

**Files:**
- Create: `test/budget-config.test.ts`
- Modify: `src/config/resolve.ts`, `src/config/cli.ts`
- Test: `test/budget-config.test.ts`

**Interfaces:**
- Consumes: `Effective.layers` (Task 4), `Engine.metered`, `BUDGET_UNITS` (Task 21), `ROLE_ATTRS`, the roles' effective engines
- Produces: the keys `engines.<engine>.run-budget` and `roles.<role>.run-budget` (`<n> <unit>` or `none`; `bad-value`; no default); `type Budget = { cap: number; unit: BudgetUnit; from: string }`; `roleBudget(c: Effective, role: string): Budget | undefined` (the role's line over its engine's; `none` none); `profileBudget(layers, role, engine): Budget | undefined` (the profile layer alone, its stage lines included); the problems `budget-outside-profile` and `budget-unmetered`, each stopping every run as `bad-config`; `show`'s `(project; the profile's <n>)` on a project budget

**Depends on:** Task 4, Task 21, Task 22

- [ ] **Step 1: Write the failing tests** in `test/budget-config.test.ts`: the `bad-value` rows (`0 tokens`, `10000000000 tokens`, `5 dollars`, `5tokens`); `budget-outside-profile` for a project line, top-level and in a stage line, that gives a role a budget where the profile alone gives none, raises one the profile gives, says `none`, or changes the unit; none for a lower figure; a project's `roles.builder.run-budget: 4000000 tokens` under the profile's `engines.claude.run-budget: 5000000 tokens` passes, and a project's `engines.claude.run-budget: 6000000 tokens` under the profile's `roles.builder.run-budget: 5000000 tokens` is refused for the builder; a role's line over its engine's; `budget-unmetered` for `tokens` on an engine whose `metered` the test sets empty, naming that it meters none yet, and for `premium-requests` on Claude, naming `tokens` when it meters tokens; `factory-config show` prints 6.3's budget lines.
- [ ] **Step 2: Run** `node --test test/budget-config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in `validate`, from the layers, as the floor reads them.
- [ ] **Step 4: Run** `node --test test/budget-config.test.ts test/config.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(config): run-budget keys, the owner's alone to raise`

### Task 26: The budget stop (spec 5.6.3, 6.4; S57; call 39; 10.1 #15's stop)

**Weight:** integration; security.

**Files:**
- Create: `test/budget.test.ts`
- Modify: `src/run/setup.ts`, `src/run/worker.ts`, `src/run/status.ts`, `src/run/main.ts`, `src/run/stop.ts`
- Test: `test/budget.test.ts`

**Interfaces:**
- Consumes: `roleBudget` (Task 25), `Engine.meter`, `Engine.finalAccount`, `onLine` (Task 21), `Stopper`
- Produces: `Stop`'s `reason` gains `"budget"`; `Stopper.budgetSpent(): void` (the time cap's path: SIGTERM to the group, SIGKILL after the grace; the first stop wins); `RunRecord.budget?: { cap: number; unit: BudgetUnit; from: string }` (first record) and `spent?: Partial<Record<BudgetUnit, number>>` (last record, every unit the engine meters, each the larger of the meter's total and `finalAccount`); the stderr line `factory-run: <id>: budget spent: <n> of <cap> <unit>`; exit 4; the dry run's `budget: <cap> <unit>  (<from>)` or `budget: none`

**Depends on:** Task 25, Task 22, Task 11a, Task 24

- [ ] **Step 1: Write the failing tests** in `test/budget.test.ts`, with the stand-in worker's usage (Task 21) and Claude's `metered` set by the test: a worker whose events pass a `2000000 tokens` budget is stopped, reason `budget`, exit 4, the stderr line, a committing role's branch brought back, `budget` and `spent` in the record; `spent` the larger of the meter and the final account (a fixture whose final account exceeds the meter); `spent` written with no budget set; a budget reached after a `--stop` leaves the reason `SIGTERM`; a time cap reached first leaves `timeout`; the dry run's `budget:` line, both forms; a check run stopped at its budget isn't counted by `countedRun` (Task 11a).
- [ ] **Step 2: Run** `node --test test/budget.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**: the meter fed from `onLine`; the check after each line; the stop through the `Stopper`, never from the line reader's callback directly (Review Focus 1).
- [ ] **Step 4: Run** `node --test test/budget.test.ts test/run.test.ts test/dry-run.test.ts test/bar-required.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): stop a run at its budget, reason budget`

### Task 27: --continues (spec 5.6.5, 6.4; S60; call 40; 10.1 #16)

**Weight:** integration; security.

**Files:**
- Create: `test/continues.test.ts`
- Modify: `src/run/args.ts`, `src/run/setup.ts`, `src/run/status.ts`, `README.md`
- Test: `test/continues.test.ts`, `test/skills.test.ts` (run)

**Interfaces:**
- Consumes: `readRecord`, `whyRunMayLive` (`src/run/control.ts`), `readRecords`, 0.4.0's usage rule and `sibling-base`
- Produces: `RunArgs.continues?: string`; `--base` or `--spike` with it is 64; `continueFrom(old: RunRecord, args, records): { base: string; work?: string; milestone?: string; task?: string }` (the old `head` for a committing role with `fetched: true`, else the old `base`); `continue-mismatch` (65, naming the field: `work`, `milestone`, `task` or `role`); `already-continued` (65); `RunRecord.continues?: string`; the dry run's lines for the base, work, milestone and task taken

**Depends on:** Task 26

- [ ] **Step 1: Write the failing tests** in `test/continues.test.ts`: with only `--continues r0214`, a milestone builder's continue takes the base (r0214's head), work, milestone and task, passes the usage rule and `sibling-base`, and its record has `continues: "r0214"`; a role that doesn't commit, or a branch never fetched, takes the old base; a differing `--work`, `--milestone` or `--task`, or another role, is `continue-mismatch` naming it; `--base` and `--spike` with it are 64; `unknown-run`, `bad-run-record`, `run-live`, `already-continued`; two continues of one run started together, one refused (under the runs' lock); the dry run prints what it took.
- [ ] **Step 2: Run** `node --test test/continues.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in `prepare`, before the base is resolved; `already-continued` checked under the runs' lock where the id is claimed. `USAGE`'s run line and the README's gain `[--continues <run-id>]` (R171).
- [ ] **Step 4: Run** `node --test test/continues.test.ts test/run.test.ts test/dry-run.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): --continues, from the stopped run's record`

### Task 29: factory-metrics --supervision (spec 5.6.6, 6.4; S61; call 41; 10.1 #18; R165)

**Weight:** mechanical.

**Files:**
- Create: `test/supervision-metrics.test.ts`
- Modify: `src/metrics/cli.ts`, `README.md`
- Test: `test/supervision-metrics.test.ts`, `test/skills.test.ts` (run)

**Interfaces:**
- Consumes: `stallMinutes`, `longestSilenceS` (Task 22), `reason`, `budget`, `spent` (Task 26), `continues` (Task 27)
- Produces: `--supervision [--work <slug>]` (USAGE updated); a table per role and engine: runs, stopped at the cap, at the budget, by a signal, stalled, continued, and over `done` runs the median and largest `spent` per unit and `longestSilenceS`; a value with nothing in it prints `—` (R181); `--work` adds `supervision: <n> stalled, <n> budget-stopped, 0 steered, <n> continued` (R165)

**Depends on:** Task 27, Task 19

- [ ] **Step 1: Write the failing tests** in `test/supervision-metrics.test.ts`, from fixture records: stalled by `longestSilenceS` ≥ `stallMinutes` × 60 and not without `stallMinutes`; each stop reason; continued when a later record `continues` it; medians and maxima per unit; `—` for a role with no `done` run and for a unit no run spent; the same output with every `log.jsonl` deleted; `--work`'s `supervision:` line.
- [ ] **Step 2: Run** `node --test test/supervision-metrics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** beside `tallyBy`, reading only the records. `USAGE` and the README's line gain `--supervision` (R171).
- [ ] **Step 4: Run** `node --test test/supervision-metrics.test.ts test/metrics.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(metrics): --supervision, from the records alone`

### Task 38: The reserve's keys and the account (conditional: Q34's `reading` passed) (spec 5.6.7's shared subscription and line, 6.1, 6.2, 6.3; S66, S67; calls 51, 53, 57, 58; 10.1 #21's account and keys; R149, R176, R182)

**Weight:** judgment (the account's verdict from two readings, and the profile-only rule beside the defaults); security.

**Files:**
- Create: `test/reserve-config.test.ts`, `test/reserve-account.test.ts`
- Modify: `src/config/resolve.ts`, `src/config/cli.ts`, `defaults/factory.md`, `src/engines/engine.ts`, `src/engines/claude.ts`, `test/helpers/stand-in-claude.ts`, `test/probe-constants.test.ts`
- Test: `test/reserve-config.test.ts`, `test/reserve-account.test.ts`, `test/probe-constants.test.ts`, `test/config.test.ts`, `test/engines.test.ts` and `test/claude-path.test.ts` (run, unchanged)

**Interfaces:**
- Consumes: `Effective.layers` (Task 4), `ENGINES`, `loginCheckEnv`, `parseLine`, `isObject`, `finiteNumber` (`src/engines/claude.ts`), Q34's verdict and record lines (R148)
- Produces (keys): `reserve.at` (a whole percent 50–95 followed by `%`, or `off`), `reserve.engines` (engine names separated by `,`, none twice, or `all`), `engines.claude.account` (`auto`, `shared`, `separate`), their lines in `defaults/factory.md` (`reserve.at: 80%`, `reserve.engines: all`, `engines.claude.account: auto`); `PROFILE_ONLY: readonly string[]` (the three) and `profileOnlyProblem(layers: Effective["layers"], key: string): string | undefined` (`reserve-outside-profile`, naming the file and line, for a line in a project's `factory.md` or a stage line at any layer; the profile's top level and the defaults pass); the problems of Global Constraints, each stopping every run as `bad-config`; `type ReserveSettings = { at: number | "off"; engines: readonly string[]; account: "auto" | "shared" | "separate" }`; `reserveSettings(c: Effective, engines: readonly Engine[]): ReserveSettings` (`all` as every registered engine in `ENGINES`' order); `show`'s three lines (Global Constraints)
- Produces (engines): `Engine.sharesCoordinator?(l: Layout, ownerEnv: NodeJS.ProcessEnv, io?: ClaudeAccountIo): "shared" | "separate" | "unknown"`, on Claude's engine only; `ACCOUNT_FIELDS_UNWRITABLE = false` and `API_AUTH_METHODS: readonly string[] = []` until Q34's record sets them; `RATE_LIMIT_STATUSES` (`allowed`, `allowed_warning`, `rejected`, plus Q34's `statuses`); `interface ClaudeAccountIo { authStatus(env: NodeJS.ProcessEnv, capMs: number): { exit: number | null; stdout: string } | "timeout"; fieldsUnwritable: boolean; apiAuthMethods: readonly string[] }` (by default `claude auth status` killed (SIGKILL) at 60 seconds, as `workerLoggedIn`'s call, and the two constants); `type Window = { utilization: number; resetsAt: number; status: string }`; `type RateLimitReading = { status: string; fiveHour: Window; sevenDay: Window }`; `readRateLimit(line: string): RateLimitReading | "unknown" | undefined` (`undefined` for any line that isn't a top-level `rate_limit_event`; `"unknown"` for one lacking either window, with a `utilization` that isn't a number from 0 to 1, or a status outside `RATE_LIMIT_STATUSES`; a reading keeps those fields alone); `rateLimitInfo(e: Json): Json | undefined` (a top-level `rate_limit_event`'s `rate_limit_info` object), the one reader `classify` and `readRateLimit` share (spec 11), `classify`'s outcomes unchanged, its `rejected` test as loose as 0.4.0's

**Depends on:** Task 25, Task 21

- [ ] **Step 1: Write the failing tests.**
  - In `test/reserve-config.test.ts` (10.1 #21's keys): `bad-value` for `reserve.at` `49%`, `96%`, `80`, `80.5%`, `on`, for `reserve.engines` `claude,claude`, an empty value and `all,copilot`, for `engines.claude.account` `yes`; `unknown-engine` for `reserve.engines: claude,codex`; `engines.copilot.account: shared` is `unknown-key`; `reserve-outside-profile` for each key in a project's `factory.md` and in a stage line of the profile, while the defaults' lines and the profile's top-level lines pass; `reserveSettings` gives `all` as `claude`, `copilot`; `factory-config show` prints the three lines with their sources.
  - In `test/reserve-account.test.ts` (10.1 #21's account; Review Focus 8, 11), through `ClaudeAccountIo` and the stand-in Claude's two accounts: `auto` with one account gives `shared`; two accounts give `separate` only with `fieldsUnwritable` `true`, `shared` with it `false` (a workers' folder whose `.claude.json` names another account included); a coordinator's side whose `authMethod` is in `apiAuthMethods` gives `separate` whatever the workers' side shows, and with the list empty, as it ships, gives nothing; `claude.ai` on that side goes on to the compare; `none` (the logged-out call, exit 1), a missing `authMethod`, a value neither `claude.ai` nor listed, `bedrock`, and a call that exits non-zero each give `unknown`, at `fieldsUnwritable` `true` and `false`; a call that runs past its cap (a stand-in that never answers, the cap set through the seam) and a compared field missing give `unknown`. The workers' side runs in `loginCheckEnv`'s environment, the coordinator's in the inherited one (its `CLAUDE_CONFIG_DIR`, the default folder when unset), as the stand-in records. Copilot has no `sharesCoordinator`. No return value, error or message holds the stand-in's `email`, `orgId` or token.
  - `readRateLimit`: a well-formed top-level event gives both windows and the status; each window missing, a `utilization` of `1.2` or `"0.5"`, and a status `allowed_soon`, top-level or a window's, give `"unknown"`; an `assistant` event, a `user` event whose tool result holds the same JSON, and that JSON inside a tool result's text give `undefined` (Review Focus 7, the reader's half); a key beside the fields (`token: "sk-x"`) is never kept.
  - In `test/probe-constants.test.ts` (R149): `ACCOUNT_FIELDS_UNWRITABLE` is `true` only with Q34's `account: PASS`; `API_AUTH_METHODS` is empty unless Q34's `method: PASS`, then equals its `api-auth-methods` line, and never holds `none`, `claude.ai` or a cloud provider's value; `RATE_LIMIT_STATUSES` is the three and Q34's `statuses` line, no more.
- [ ] **Step 2: Run** `node --test test/reserve-config.test.ts test/reserve-account.test.ts test/probe-constants.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the keys beside Task 25's (`PROFILE_ONLY` read by `validate` as a problem, as `budget-outside-profile` is, not by `checkPlacement`'s throw; the defaults' lines pass); `sharesCoordinator` in 5.6.7's order (the coordinator's side first: a non-zero exit, `none`, a missing `authMethod` or any value but `claude.ai` and the list's is `unknown`; a listed value `separate`; `claude.ai` the compare, which gives `separate` only with `fieldsUnwritable`), the compared fields as Q34's record names them, held in memory and dropped; `classify` reading through `rateLimitInfo` (`test/engines.test.ts` and `test/claude-path.test.ts` pass unchanged), `readRateLimit` on it with the strict checks. The stand-in Claude gains `rate_limit_event` lines from the test's figures (and a tool result holding the same JSON), `auth status` per account and per folder, and a reading run that never answers. Set the three constants from Q34's record, each with a comment naming its section.
- [ ] **Step 4: Run** `node --test test/reserve-config.test.ts test/reserve-account.test.ts test/probe-constants.test.ts test/config.test.ts test/engines.test.ts test/claude-path.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(reserve): the reserve's keys, the account and the strict reading`

### Task 39: The reserve's move, reading and exclusions (conditional: Q34's `reading` passed) (spec 5.6.7's when it applies, the line, the reading, what happens and the dry run; 6.4; S65, S67; calls 52–56, 58; 10.1 #21 but the account compare, the keys, the briefing and the metrics, with the compare's verdict kept; R176, R182, R189)

**Weight:** judgment (the four tests' order, the stale rules, and what the runs' lock covers); security.

**Files:**
- Create: `src/run/reserve.ts`, `test/reserve.test.ts`
- Modify: `src/run/setup.ts` (`prepare`, `printPlan`; `withFableRule` and `mappedModel` exported for `reserve.ts`), `src/run/worker.ts`, `src/run/status.ts`, `src/run/main.ts`
- Test: `test/reserve.test.ts`; `test/claude-path.test.ts`, `test/dry-run.test.ts`, `test/run.test.ts`, `test/continues.test.ts` (run, unchanged)

**Interfaces:**
- Consumes: `reserveSettings`, `Engine.sharesCoordinator`, `ClaudeAccountIo`, `readRateLimit`, `RateLimitReading` (Task 38); `roleConfig`, `withFableRule`, `mappedModel`, `Engine.ready`, `workerLoggedIn`, `sandboxFor`, `loginCheckEnv`; `roleBudget` (Task 25), `Engine.metered` (Task 21); carry's `onLine` (Task 21); the final record's `state`, `reason`, `resetsAt` and times (`RunRecord`); `continues` (Task 27); the runs' lock (`withLock`)
- Produces: `type Exclusion = { code: "limit" | "login" | "login-failed" | "ran"; endedAt: string; until?: string }`; `type FailedTest = { test: "login" | "model" | "budget" | "spent"; key?: string; source?: string; code?: "limit" | "login" | "login-failed"; until?: string }`; `type ReserveFile = { reading?: RateLimitReading | "unknown"; readAt?: string; readFrom?: string; line: number | "off"; sharing: "shared" | "separate"; account?: { verdict: "shared" | "separate" | "unknown"; at: string }; loggedIn: string[]; exclusions: Record<string, Exclusion>; roles: Record<string, { engine: string } | { failed: Record<string, FailedTest> }> }` (5.6.7's contents, nothing else); `readReserve(runsDir: string): ReserveFile | undefined` (by `lstat`, a regular file under a size cap, parsed strictly; anything else is none, so the reading is unknown); `writeReserve(runsDir: string, change: (f: ReserveFile | undefined) => ReserveFile): void` (under the runs' lock, whole, a temp file renamed over it); `pastLine(r: RateLimitReading | "unknown" | undefined, at: number, nowMs: number): "five-hour" | "weekly" | "rejected" | "unknown" | undefined`; `needsReading(f: ReserveFile | undefined, at: number, nowMs: number): boolean` (5.6.7's stale rules); `alternatives(o): { engine: Engine; model: string; effort: Effort; budget?: Budget; budgetNone: boolean } | { failed: Record<string, FailedTest> }` (the four tests per engine in `reserve.engines`' order, the shared engine skipped); `readingRun(l: Layout, env: NodeJS.ProcessEnv, io: ReadingIo): RateLimitReading | "unknown"`; `exclusionFrom(r: RunRecord, onFile: Exclusion | undefined): Exclusion | undefined`; `reserveLine(...)`: the dry run's `reserve:` line; `RunRecord.reserve?: { from: string; reason: "five-hour" | "weekly" | "rejected" | "unknown"; windows: { fiveHour?: number; sevenDay?: number }; readAt?: string }`, read strictly by `readRecord`; the refusal `usage-reserved` (65)

**Depends on:** Task 38, Task 22, Task 26, Task 27

- [ ] **Step 1: Write the failing tests** in `test/reserve.test.ts`, with the stand-in Claude reporting set usage and two accounts (Task 38), the stand-in Copilot, and `ClaudeAccountIo` and the clock set by the test; each case 10.1 #21 pins:
  - **The line and the windows:** a role on Claude moves to Copilot at five-hour 80% and at weekly 80%, and stays at 79%; moves at `rejected`, top-level or a window's, whatever the utilization; stays at `allowed_warning` with 35%; moves at an unknown reading (missing, unreadable, lacking a window, a status outside the set).
  - **No alternative:** nothing moves, the dry run says why, and `runs/reserve.json`'s role verdict holds each engine's first failed test (the key and source for a model or a budget, never the value), when Copilot has no token, when the owner's table doesn't map the role's model, when the budget is in a unit Copilot doesn't meter (a project's `roles.<role>.run-budget`; `engines.copilot.run-budget` in another unit), when `reserve.engines` names only `claude`, and for each of Known residual 20's four project lines. A role with no budget line and `engines.claude.run-budget` set moves, and its stderr line and record end `budget: none on copilot`.
  - **Test 4** (Review Focus 9): a Copilot run that ended `stopped-limit` with `resetsAt` two hours ahead: no alternative, `copilot: limit until …`, the run starts on Claude; after that `resetsAt`, it moves; with `resetsAt` 30 seconds ahead, or none, the same for 60 minutes after its end. `not-logged-in` or `engine-logged-out`: 60 minutes (`login refused until …`); `engine-login-failed`: 10 minutes (`login failed until …`); then it moves. A later end whose exclusion ends sooner leaves the one on file; a Copilot `done` that started after the end that set it clears it (`ran`); `killed`, `timeout`, `no-result` and `model-unavailable` ends, and a `done` that started before the limit, leave it. A worker's words naming a limit or a login change nothing.
  - **A moved run that ends spent:** its record has `reserve` and `stopped-limit`; the role's next start decides afresh and starts on Claude.
  - **The model:** a Fable role moved under `engines.copilot.fable: none` runs Opus at `xhigh`; no moved run is below its floor; a Fable role resolved to Opus by `engines.claude.fable: none` stays Opus at `xhigh` when moved, with the note `fable is unavailable on copilot`.
  - **`usage-reserved`:** a `--model` Copilot doesn't map, while the role's own is mapped, is refused 65 with the reading named and no run folder claimed.
  - **Live runs and `--continues`:** a live run is untouched by a later reading over the line; a `--continues` run decides afresh and moves, its base the old run's.
  - **The reading** (Review Focus 10): a reading on file under 10 minutes old is used with no reading run; an older one, or one whose window's `resetsAt` has passed, takes one, its argv pinned (Global Constraints), in an empty folder of its own removed after, in the workers' environment and sandbox; with a window past the line by utilization before its `resetsAt` none is taken whatever the reading's age (unless Q34's `utilization-falls` is `yes`, the gate); a stand-in that never answers is killed at 60 seconds (SIGKILL) and an unknown reading is written with its time, and one that exits with no event the same; a start within 10 minutes of that takes none and counts it as past; none at `off`, at `separate`, or with no alternative; the reading run runs outside the runs' lock (a second start claims meanwhile) and its reading is written under it only if newer. Back under the line, the next start runs on Claude.
  - **Where readings come from** (Review Focus 7): `runs/reserve.json` is written whole under the lock, only if newer, from a Claude worker's top-level `rate_limit_event`, at most once a minute per run, and its last at the run's end; the same JSON inside a tool result's text, a `user` event or an `assistant` message's text writes nothing; the file is read by `lstat` and a link is refused (unknown); a start at `off` writes only `off`; one at `separate` writes the verdict and no reading; a run's end writes its engine's exclusion only for `limit`, `login`, `login-failed` or `ran` (review 6, p6).
  - **R182:** a start of a role on Copilot runs no `claude` (the stand-in logs none) and leaves `runs/reserve.json` as it was; a Claude start's calls come in R182's order (a stand-in log of the `auth status` calls and reading runs).
  - **What is shown:** the record's `reserve` with each `reason`; the stderr line (Global Constraints); each dry-run `reserve:` line of Global Constraints, `past`, not `stale`, for an old reading with a window past the line by utilization before its `resetsAt`, the `budget:` part only where the budget differs, and `no alternative (…)` under the line too. The dry run runs no `claude` and writes nothing: `engines.claude.account`'s `shared` or `separate` as set, `auto` as the last start's verdict on file (none: shared).
  - **The verdict kept** (R189): under `auto`, a second Claude start within 10 minutes of the first makes no `claude auth status` call (the stand-in's log) and uses the verdict on file; one after 10 minutes, one with none on file, and one whose `account` is of another form compare again and write the verdict and its time; at `shared` or `separate` from the owner's key, and for a role on Copilot, nothing is compared or written; the dry run reads the verdict and makes no call.
  - **The account** (Review Focus 11): no record, `runs/reserve.json`, message, stderr line or dry run holds the stand-in's `email` or `orgId` (every file the start wrote, grepped).
- [ ] **Step 2: Run** `node --test test/reserve.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/run/reserve.ts`, and in `prepare`, after `roleConfig` and before `withFableRule`, R182's order: the line; the sharing (under `auto`, the verdict on file if under 10 minutes old, else the compare, its verdict and time written, R189); tests 1 to 4 per engine (test 1 by `Engine.ready` with the worker's `PATH`, Claude's by `workerLoggedIn`; tests 2 and 3 by `withFableRule`, `mappedModel` and `roleBudget` on that engine, catching `model-unmapped`, `model-below-floor`, `effort-unsupported` and `budget-unmetered` as the failed test with its key and source); then the reading. A move puts the alternative's engine, model, effort and budget into the plan; `usage-reserved` before anything is claimed. The record's first write holds `reserve`; the stderr line is printed once the run is claimed. In `worker.ts`, carry's line reader keeps the last top-level `rate_limit_event` read by `readRateLimit` and its arrival time, and writes it at most once a minute and at the end; the end writes `exclusionFrom` of the final record. `printPlan` prints `reserve:` from the file alone.
- [ ] **Step 4: Run** `node --test test/reserve.test.ts test/reserve-account.test.ts test/claude-path.test.ts test/dry-run.test.ts test/run.test.ts test/continues.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(reserve): runs move off the coordinator's subscription past its reserve`

### Task 40: The reserve's briefing line and moved counts (conditional: Q34's `reading` passed) (spec 5.6.7's what is seen, 6.4; S65; call 56; 10.1 #21's briefing and metrics; R165, R176)

**Weight:** mechanical; security.

**Files:**
- Modify: `bin/factory-briefing`, `test/briefing.test.ts`, `src/metrics/cli.ts`, `test/supervision-metrics.test.ts`
- Test: `test/briefing.test.ts`, `test/supervision-metrics.test.ts`

**Interfaces:**
- Consumes: `runs/reserve.json`'s form (`ReserveFile`, Task 39), `RunRecord.reserve` (Task 39), the briefing's strict reading of `run.json` (0.4.0) and its "Still running" lines (Task 23), `--supervision`'s table (Task 29)
- Produces: the briefing's `Reserve:` line after "Still running" (Global Constraints' texts); `--supervision`'s `moved` count per role and engine, the engine being the one moved to

**Depends on:** Task 39, Task 23, Task 29

- [ ] **Step 1: Write the failing tests.**
  - In `test/briefing.test.ts`, on `runs/reserve.json` fixtures: the line shows while the line at the last start isn't `off`, that start found Claude `shared`, the reading is past the line or unknown, and no window past the line has reached its `resetsAt`; it is gone after a reading under the line, once that window's `resetsAt` has passed, at `off` and at `separate`. It names the first window past the line, five-hour first (`weekly window` for the weekly; a `rejected` status names its window, the five-hour for a top-level one); reads `Claude usage unknown` for an unknown reading; ends `nothing to move to (copilot: limit until 15:40); runs stay on claude` when no role's last start past the line found an alternative, and otherwise names each role that found none (`; builder stays on claude: copilot: roles.builder.model (project) isn't in its table`). A field that fails its strict pattern, a file that is a link or over the cap, and a project value placed where a key's source goes show no line and print nothing of the file.
  - In `test/supervision-metrics.test.ts`: runs whose record holds `reserve` count as moved, per role, under the engine they ran on; none is `0`; the same with every `log.jsonl` and `runs/reserve.json` deleted.
- [ ] **Step 2: Run** `node --test test/briefing.test.ts test/supervision-metrics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the line in bash 3.2, reading each field through a strict pattern as the briefing reads `run.json`'s (no node), and the count beside Task 29's.
- [ ] **Step 4: Run** `node --test test/briefing.test.ts test/supervision-metrics.test.ts test/metrics.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(reserve): the briefing's reserve line and the moved counts`

### Task 28: Steering (conditional: Q31 passed) (spec 5.6.4, 6.4; S58, S59; calls 33–36, 46; 10.1 #17; R149, R161, R165)

Built only if milestone 0's gate recorded Q31 `steering: PASS`. If not, it is skipped, R161's pin stays, and the milestone is complete without it.

**Weight:** judgment (the relay's look beside the Stopper, and the input's end); security.

**Files:**
- Create: `src/run/steer.ts`, `test/steer.test.ts`
- Modify: `src/engines/engine.ts`, `src/engines/claude.ts`, `src/engines/copilot.ts`, `test/helpers/stand-in-claude.ts`, `src/run/worker.ts`, `src/run/setup.ts`, `src/run/status.ts`, `src/run/args.ts`, `src/run/main.ts`, `src/run/control.ts`, `src/metrics/cli.ts`, `test/peek.test.ts`, `test/probe-constants.test.ts`, `test/claude-path.test.ts`, `test/supervision-metrics.test.ts`, `README.md`
- Test: `test/steer.test.ts`, `test/claude-path.test.ts`, `test/peek.test.ts`, `test/supervision-metrics.test.ts`, `test/skills.test.ts` (run)

**Interfaces:**
- Consumes: `CHECK_ROLES` (Task 4), `briefPatterns`, `withBriefPhrases`, `scanText`, `withLock`, `readRegular`, `onLine` (Task 21), the `Stopper`
- Produces: `Engine.steerable: boolean` (Claude `true` only with Q31 PASS; Copilot `true` only with C22 PASS), pinned by `test/probe-constants.test.ts`; `steerableRun(role: RolePrompt, engine: Engine): boolean` (kind `builder` or `writer`, not a check role); `STEER_FRAME`; `STEER_MAX = 4000`; `STEER_CAP = 3`; `checkSteer(o): void` (5 to 8 of 5.6.4: `bad-steer`, `steer-too-long`, `steer-leak`, `steer-cap`); `steerRun(args, io): number` (`--steer <run-id> --message <file>`, 5.6.4's order, the write under the runs' lock, the 15-second wait outside it; `steer-late`, the runner's code on `refused`); `relay(o)` (every 2 seconds while the input is open; a file checked again; one JSON line, the frame first; the marks `<n>.sent`, `<n>.late`, `<n>.refused`; the input ended at a `result` with nothing waiting, a `result` line over 1 MiB seen by its first 64 bytes); `RunRecord.steerable?: true`, `steers?: { n: number; at: string; bytes: number; sha256: string; outcome: "sent" | "late" | "refused" | "unsent"; code?: string }[]`; the stderr line `factory-run: <id>: steer <n> sent (<bytes> bytes)`; `--supervision`'s steer counts and `--work`'s steered count

**Depends on:** Task 24, Task 26, Task 29; Task 40, if built

- [ ] **Step 1: Write the failing tests:**
  - In `test/steer.test.ts`, the tool's refusals in 5.6.4's order with nothing written: usage; `unknown-run`, `bad-run-record`, `run-not-live`; `steer-role` for each reviewer, the scenario writer and the stand-in builder, live and on a steerable engine, and none for the builder, the architect and a custom writer; `steer-engine`; `bad-steer` for a link, a folder, a file that isn't UTF-8 and an empty one; `steer-too-long` at 4,001 bytes and not at 4,000; `steer-leak` for an open role and not for a hidden one; `steer-cap` at the fourth; the file written whole under the runs' lock, two steers at once never taking one number, the wait outside the lock (a `--stop` during the wait ends the run within its grace; Review Focus 1); the wait's outcomes with the runner's marks written by the test; `run.json` never written by the tool. The `steer/` folder as a link is `bad-steer` (R160).
  - The runner, with a stand-in `claude` that reads stream-json input: a builder's arguments carry `--input-format stream-json` and no positional prompt; a reviewer's, the scenario writer's and the stand-in builder's carry the prompt and their input is ignored; the first input line is `BRIEF_PROMPT`; a steer relayed framed, the frame first, as one line whatever the text holds (line breaks, a leading `/`, JSON-like text); a file the tool didn't write checked again (`refused`); the input ended at a `result` with nothing waiting; a `result` line over 1 MiB still ends it; `late`, `unsent`; `steers` in the record; a stop during the relay's look ends the run within its grace.
  - In `test/claude-path.test.ts`: with `steerable` `false`, every run's arguments and profile are byte for byte 0.4.0's (the fixtures unchanged), and no `steerable` in the record. If Q31 passed, so that the shipped Claude engine is steerable, the test passes `runIn` an engine list whose Claude has `steerable: false` through `io.engines` (R98's seam, `RunIo.engines`, `src/run/setup.ts` L92–93 and L342), never by changing a fixture; the shipped steerable builder argv is pinned by `test/steer.test.ts` above.
  - In `test/peek.test.ts`: R161's pin is deleted; `--steer` parses.
  - In `test/supervision-metrics.test.ts`: steers sent, late and refused counted.
- [ ] **Step 2: Run** `node --test test/steer.test.ts test/claude-path.test.ts test/peek.test.ts test/supervision-metrics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/run/steer.ts` (shared by the tool and the relay, so both check alike); the relay as a timer the `Stopper` clears, never an `await` the stop waits on; the worker's stdin a pipe only for a steerable run. `USAGE` and the README's usage block gain `usage: factory-run --steer <run-id> --message <file> [--workspace <dir>]` (R171).
- [ ] **Step 4: Run** `node --test test/steer.test.ts test/claude-path.test.ts test/peek.test.ts test/supervision-metrics.test.ts test/run.test.ts test/probe-constants.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(run): steer a steerable run, one way, framed`

---

## Milestone 4: Migration 0003

When this milestone is done, `factory-upgrade` brings a workspace made by 0.4.0 to 0.5.0: the project's standing compromises removed and recorded, a role copy that only added turned into an additions file and any other listed, the rules merged, the protected folders made, `preferences.md` imported into memory and kept as history, the metrics header widened, `.gitignore` extended and `check-in-idle` gone; and it refuses while a work is in flight. (10.2 #4.)

### Task 30: Migration 0003, steps 1–3 and 5–7 (spec 6.2, 6.4's 0003, 9's templates; S40, S63, S64; calls 1, 7, 22, 45; 10.1 #19; R154, R162, R172, R173, R180, R181)

**Weight:** judgment (what "lines added only after it" accepts, and the compromise lines' removal from a block the owner wrote); security.

**Files:**
- Create: `src/upgrade/migrations/0003-quality-and-memory.ts`, `src/upgrade/texts-0.4.0.ts`, `test/fixtures/templates-0.4.0/workspace/` (0.4.0's `templates/workspace/`, copied from the 0.4.0 release commit and frozen), `test/upgrade-0003.test.ts`
- Modify: `src/upgrade/migration.ts`, `src/upgrade/cli.ts`, `src/upgrade/product.ts` (only to share 0002's work-in-flight helper, if 0002 keeps it private), `templates/workspace/.gitignore`, `test/upgrade-0001.test.ts`, `test/upgrade-0002.test.ts`, `test/skills.test.ts`
- Test: `test/upgrade-0003.test.ts`, `test/upgrade-0001.test.ts`, `test/upgrade-0002.test.ts`, `test/upgrade.test.ts`, `test/templates.test.ts`, `test/skills.test.ts`

**Alone:** it changes what an upgrade writes into an existing workspace.

**Interfaces:**
- Consumes: `Migration`, `UpgradeContext`, `Change` (`src/upgrade/migration.ts`); `productRepo`, `projectName`, `coordinatorPaths` (`src/upgrade/product.ts`, 0.4.0; its paths carry `config` since Task 3); 0002's work-in-flight test; `standingCompromises` (Task 4); `ADDS_TO` (Task 5); `rulesAdded050`, `mergeSettings` (Task 3, `src/init/permissions.ts`); `waiversDir`, `sharedMemoryDir`, `gateDir` (Task 3); `checkDir` (Task 3); `METRICS_HEADER` (0001); whether the reserve was built (`src/run/reserve.ts` exists), for the owner note alone (R176)
- Produces: `ARCHITECT_040`, `BUILDER_040` (`src/upgrade/texts-0.4.0.ts`, byte for byte, R162); `Change.how` `"move" | "remove"` and `Change.to?: string`, printed `  move <path> -> <to>` (R172); `METRICS_HEADER_050 = "| milestone or work | satisfaction | findings by reviewer and severity | fix rounds per task (avg/max) | parked at cap | escaped bugs | runs by role | limit stops | worker time | lessons applied | stalled / budget / steered / continued | date |"`; `IGNORED_050` (`memory/.lock*`, `memory/.memory.md.*`, `runs/*/steer/*.tmp`, `runs/reserve.json*`, each with its comment, in the template's order; the last whether or not the reserve is built, R180); `compromiseLines(text: string, keys: string[]): { line: number; key: string }[]` (the project file's factory-block lines of the keys `standingCompromises` reports at the project layer, top-level or in a stage line, found as `parseFactoryBlock` reads them); `roleCopyPlan(workspace: string, pluginRoot: string): { convert: { name: string; added: string }[]; remove: string[]; listed: { file: string; why: string }[] }`; the default export `{ id: "0003-quality-and-memory", introducedIn: "0.5.0", templates: [".gitignore", "preferences.md"], blockedByWork, check, ownerNotes, repoNotes, apply }`, with step 4's place left for Task 31

**Depends on:** Task 3, Task 4, Task 5, Task 17; Task 39, if built

- [ ] **Step 1: Write the failing tests** in `test/upgrade-0003.test.ts`, on a workspace made from `test/fixtures/templates-0.4.0/workspace/` with a `factory-version` of 0.4.0 (made by 0.4.0, 0001 and 0002 recorded), a temp `HOME` and a product repo:
  - **Step 1:** a project `factory.md` with `roles.verifier.model: sonnet` top-level and `stages.exploring.scenarios.depth: none` in a stage line: the dry run prints each with its line number; applied, both lines are gone, every other byte of the file kept, and one `factory-changes.md` entry lists them with "removed by the upgrade to 0.5.0: since 0.5.0 a compromise is a waiver for one work"; a profile line below the floor is untouched and named in the owner notes with "every run is `bad-config` until you remove it from your profile"; the upgrade reads these settings without refusing (it calls `loadConfig`, never `validate`).
  - **Role copies:** `roles/builder.md` that is `BUILDER_040` with two lines after it becomes `roles/builder.add.md` holding those two lines, shown in the dry run as a `move` with the lines; one that is `BUILDER_040` alone is a `remove`; one with a line removed or changed, one with its front matter changed, and a copy of the security reviewer are listed, unchanged, with 6.4's words; the sha256 of `ARCHITECT_040` and `BUILDER_040` is pinned (R162).
  - **Steps 2 and 3:** `rulesAdded050`'s rules merged into `.claude/settings.json`, an owner's own rule kept; on a workspace whose 0001 merge already holds them, nothing to do (R154); the four folders made, mode 0700; a link where one goes is refused (`checkDir`'s code) and nothing after it written.
  - **Step 5:** a `metrics.md` whose header is `METRICS_HEADER` (0001's, which 0002 keeps) gets `METRICS_HEADER_050`, its separator widened to twelve cells and a `—` in each row's two new cells, before the date (6.4 step 5, the filler 0001 wrote; R181); a header changed by hand is left with the note "metrics.md was changed by hand: its header is left as it is"; an unchanged template copy is left alone.
  - **Steps 6 and 7:** `.gitignore` gains `IGNORED_050` with their comments, `runs/reserve.json*` among them, and a 0.4.0 copy with them appended is the template byte for byte; a `check-in-idle` is a `remove`.
  - **The owner notes:** if `src/run/reserve.ts` exists, they hold 6.4's reserve note ("from 0.5.0, once the coordinator's Claude subscription is 80% spent, new runs start on another engine the owner set up, where one can take them; `reserve.at: off` in the profile keeps them on Claude"); if not, they name no reserve.
  - **The whole:** `work-in-flight` while a work with an approved change note or a promoted plan hasn't landed, and nothing written; run twice, the second run changes nothing; the migration's `apply` is idempotent called directly.
  - In `test/upgrade-0001.test.ts` and `test/upgrade-0002.test.ts`: their whole-upgrade pins gain 0003's lines (R173). In `test/skills.test.ts`: the migrations folder's list gains `0003-quality-and-memory.ts`.
- [ ] **Step 2: Run** `node --test test/upgrade-0003.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Copy the fixture and the two texts from the 0.4.0 release commit (`git log --format=%H -1 --grep '^release: 0.4.0$'`, then `git show <sha>:<path>`); pin their sha256 as `shasum -a 256` gives it. The migration on 0001's model: `check` lists, `apply` acts on what the files hold, each step safe to run again. A copy converts only when its text starts with the 0.4.0 file whole, its front matter included, and what follows starts at a line's start; the added lines are the rest.
- [ ] **Step 4: Run** `node --test test/upgrade-0003.test.ts test/upgrade-0001.test.ts test/upgrade-0002.test.ts test/upgrade.test.ts test/templates.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(upgrade): migration 0003, the bar's steps`

### Task 31: Importing preferences.md (spec 5.3.4, 5.3.8, 6.4's 0003 step 4; S46, S48; calls 28, 47; 10.1 #19's import; R172, R173)

**Weight:** judgment (an entry's body, and `replaces:` matched by date and title); security.

**Files:**
- Create: `src/memory/import.ts`
- Modify: `src/upgrade/migrations/0003-quality-and-memory.ts`, `src/upgrade/state.ts`, `test/upgrade-0003.test.ts`, `test/upgrade-0001.test.ts`, `test/upgrade-0002.test.ts`
- Test: `test/upgrade-0003.test.ts`, `test/upgrade-0001.test.ts`, `test/upgrade-0002.test.ts`, `test/templates.test.ts`, `test/memory-grants.test.ts`

**Alone:** it changes what an upgrade writes into an existing workspace.

**Interfaces:**
- Consumes: `parseStore`, `nextId`, `appendEvents`, `workspaceStore` (Task 14); `clearanceOf`, `leakCheck`, `parseFrom` (Task 15); `formatEvent` (Task 14); `Change.how` `move` (Task 30)
- Produces: `type Pref = { date: string; title: string; said?: string; inferredFrom?: string; stage: string; replaces?: string; body: string }`; `parsePreferences(text: string): { prefs: Pref[]; skipped: { heading: string; why: string }[] }` (an entry is a `## <date> — <title>` heading and its lines, as `references/ledger.md` gives the format; the body is the text under the heading that isn't a field line, else the title; over 600 bytes, or a heading without `said:` or `inferred from:`, is skipped with why); `importEvents(prefs: Pref[], o: { workspace: string; c: Effective; env: NodeJS.ProcessEnv; entries: Map<string, Entry>; date: string }): MemEvent[]` (`said:` gives `kind: owner`, `status: imported`, `said`, `source: owner (imported from preferences.md)`; `inferred from:` gives `status: tentative`; `stage: <s>` the tag `stage-<s>`, `all` none; `roles: all`; `from: memory/imported-preferences.md`; clearance as `add` decides it, `hidden` where `leakCheck` refuses; `replaces:` a `retire` of the imported entry whose date and title it names); `RECORDS` without `preferences.md` and with `memory/`

**Depends on:** Task 30, Task 15, Task 16, Task 18

- [ ] **Step 1: Write the failing tests** in `test/upgrade-0003.test.ts`, on a `preferences.md` of six entries:
  - a `said:` entry imported `status: imported`, its source `owner (imported from preferences.md)`, its words as `said`, its body the text under its heading, and one with none taking its heading's title; each listed in the dry run with its words; rendered by `brief` (Task 16) with `imported preference, not confirmed`.
  - an `inferred from:` entry tentative, whatever its old status, and listed for the coordinator to ask about.
  - `stage: building` as the tag `stage-building` (written by the import, though `add` refuses the tag, 5.3.4); `stage: all` none.
  - `replaces: 2026-11-23 — don't ask about naming` retires the imported entry of that date and title; one naming no entry imports, with a note.
  - an entry over 600 bytes and one without `said:` or `inferred from:` not imported, and listed.
  - a body that hits the guard set (a hidden role's prompt phrase) imported `hidden`, not refused.
  - the file moved to `memory/imported-preferences.md` (a `move` in the dry run); the store written under its lock, through `appendEvents`; a `preferences.md` already moved (run twice) is nothing to do; a `memory/imported-preferences.md` already there with a `preferences.md` too is refused with nothing written.
  - `RECORDS` holds `memory/` and not `preferences.md`. In `test/upgrade-0001.test.ts` and `test/upgrade-0002.test.ts`: the template's empty `preferences.md` moved, nothing imported (R173).
- [ ] **Step 2: Run** `node --test test/upgrade-0003.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/memory/import.ts`, called only by 0003 (S47's allowed readers, R164); step 4 between steps 3 and 5 in `check` and `apply`.
- [ ] **Step 4: Run** `node --test test/upgrade-0003.test.ts test/upgrade-0001.test.ts test/upgrade-0002.test.ts test/templates.test.ts test/memory-grants.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(upgrade): 0003 imports preferences.md into memory`

---

## Milestone 5: The skill and the roles

When this milestone is done, the coordinator's skill says how to hold the bar, keep the memory and watch live runs, each prose ruling with a line a test finds; every command it shows parses and every code it names is a tool's; the roles carry the standard, the notes' framing and, where built, the steer's; and a new workspace has no `preferences.md`. (10.2 #5.)

### Task 32: The bar, memory and supervision references, SKILL.md and learning.md (spec 9's three references, SKILL.md and learning.md; 5.1.1; 5.6.7's coordinator rules; S41, S44, S46, S49, S50, S56, S57, S58, S59, S67, S68, S70; calls 3, 6, 11, 12, 30, 32, 44, 47, 49, 55, 56, 59, 61–64; 10.1 #20's skill part and pace lines; R176, R187)

**Weight:** judgment (the prose; the steering and reserve sections' text both ways); security.

**Files:**
- Create: `skills/factory-coordinator/references/quality-bar.md`, `skills/factory-coordinator/references/memory.md`, `skills/factory-coordinator/references/supervision.md`, `test/skill-bar.test.ts`
- Modify: `skills/factory-coordinator/SKILL.md`, `skills/factory-coordinator/references/learning.md`, `test/skills.test.ts`
- Test: `test/skill-bar.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Consumes: the tools' usages and codes (Tasks 4–29); 5.1.1's three lists, word for word from the spec (Task 34 gives the role files the same text); whether Task 28 was built (`factory-run`'s `USAGE` holds `--steer`); whether the reserve was built (`src/run/reserve.ts` exists; its codes and texts, Tasks 39 and 40); the four pace keys (Task 41) and the not-required line (Task 42)
- Produces: the three references, linked from SKILL.md's table; SKILL.md's sections as spec 9 lists them, its check-in prompt `… If no run is live or limit-stopped, delete this check-in with CronDelete and say so in one line. Otherwise reply in one line.`, its restart clause `restarting limit-stopped runs whose reset has passed or that moved (a `reserve` in its record), once per task (supervision.md)` if the reserve was built, 0.4.0's clause if not; learning.md's sections as spec 9 lists them; `test/skill-bar.test.ts`'s `ruled(file: string, phrases: string[])` helper, which Task 33 adds to

**Depends on:** Task 12, Task 13, Task 17, Task 18, Task 19, Task 23, Task 24, Task 27, Task 29, Task 31, Task 41, Task 42; Task 28 and Task 40, if built

- [ ] **Step 1: Write the failing tests:**
  - In `test/skill-bar.test.ts`, a line per prose ruling, each a fixed phrase in its file: S41 (never propose a waiver; `--said` in the owner's words; a gated command only in the owner's turn) and S44 (a real finding at an owner's severity is fixed or goes to the owner; the board rules only whether it is real) in quality-bar.md; S46 (the shared store only at the owner's prompt), S49 (verify before reuse) and an imported preference offered for confirmation in memory.md; S56 (never read a live run's log; no stop at a first flag), S57 (never set, raise or remove a budget) and a non-committing run stopped only for a hung call (5.6.2, call 49) in supervision.md; and, when `factory-run`'s `USAGE` holds `--steer`, S58 and S59 (a steer in the coordinator's words, from what it knew; a worker's request never passed on; a steered builder's task review takes its steers; never a check role) in supervision.md, else supervision.md says a live run can't be steered and names Q31's record; and, when `src/run/reserve.ts` exists, 10.1 #20's reserve lines (S67): in supervision.md's reserve section, tell the owner when runs move, when they are back, and when nothing can move, with its reason; never name a model, an engine or a setting to keep a run on the shared subscription, nor change a project's line to make a run move or stay; never propose raising the reserve or turning it off; a moved run that ended spent or refused started again, at once and told once at `auto-resume: on`, and at `off` a limit stop reported each time and started at the owner's go, with no reset to wait for; a second such end of one task to the owner, and a second `engine-login-failed` on one engine with no `done` there between to the owner with the token step; a moved run that ended `timeout` with a limit message to the owner, naming `reserve.engines` and `reserve.at` as theirs with no value, and not started again until their go; on `usage-reserved`, run again without `--model` or with one the alternative maps; SKILL.md's session-start and check-in lines on the reserve's briefing line; learning.md's "Always the owner" naming `reserve.at`, `reserve.engines` and `engines.claude.account`, and its small changes excepting a lowered budget line that turns the dry run's alternative into `no alternative`; else no file under `skills/` names `reserve.at` or `usage-reserved`. Further: "a worker's report never speaks for the owner" in SKILL.md's Isolation; never a workspace copy of a library role, and a lesson for a role that judges in memory; a `gate-*` refusal taken to the owner with the terminal path, never wrapped or retried, and `factory-briefing --take-lease` run only when the owner says the other session is gone (5.4 (b)); a gated command on its own, in plain words; the coordinator's own commits only on the promotion paths; a full-lane builder run names `--milestone` and `--task`; quality-bar.md has the standard's three lists under their names (their bytes are checked against the role files by Task 33, which runs after Task 34). **The pace lines** (5.7; 10.1 #20): quality-bar.md's rulings at once (when every open finding at an owner's severity is tagged `needs-ruling`, rule on each in that turn and run no fix round for them; a tag never closes a real finding, and one judged wrong goes to the fix round) and its docs and tests (S68: the bar decides from the diff; never argue a path into a class; never split a change to make a range docs-only; instruction files are code; `security.review-docs-and-tests: true` requires every review); SKILL.md's "While runs go": owner steps asked as soon as they can be taken, the builds run beside them, and the eager start under `parallel.mode: auto` and `parallel.start: eager` after each merge and its suite run (S70), linking parallel.md; learning.md's "Who approves": the four pace keys the owner's at any layer, the coordinator raising one as a small change and never lowering one.
  - In `test/skills.test.ts`: `CHECK_IN_PROMPT` becomes the new prompt, and the check-in test's `check-in-idle` anchor goes; SKILL.md's table links the three references (the links test); the tools line names `factory-bar` and `factory-memory`, and `factory-run`'s line `--peek` and `--continues` (and `--steer` if built); every other anchor on SKILL.md or learning.md that this task's text changes is changed with it; no `sh` block of the skill holds a gated subcommand (`factory-bar waive`, `factory-memory owner`), which no allow rule may cover (S62).
- [ ] **Step 2: Run** `node --test test/skill-bar.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** the three references and the changes to SKILL.md and learning.md, as spec 9 gives them, supervision.md's heading ending `, the reserve` and its reserve section only if the reserve was built; the commands in fenced blocks as the tools parse them (R171's `PARSERS`); a gated command shown in prose or a `text` block, never `sh`. A sentence about a probe-gated mechanism says only what its record shows (Global Constraints).
- [ ] **Step 4: Run** `node --test test/skill-bar.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs(skill): the bar, the memory and live runs`

### Task 34: The roles and the templates (spec 9's role files and templates, 5.1.1, 5.1.7, 5.7 items 1, 2, 4; S50, S63, S69; calls 4, 45, 46, 59, 60, 62; 10.1 #20's roles and templates part and pace lines; R162, R183)

**Weight:** integration; security.

**Files:**
- Modify: `roles/_common.md`, `roles/architect.md`, `roles/builder.md`, `roles/stand-in-builder.md`, `roles/design-checker.md`, `roles/design-reviewer.md`, `roles/task-reviewer.md`, `roles/final-reviewer.md`, `roles/security-reviewer.md`, `roles/scenario-writer.md`, `roles/board-product.md`, `roles/board-architecture.md`, `roles/board-risk.md`, `test/roles.test.ts`, `test/templates.test.ts`, `test/init.test.ts`
- Delete: `templates/workspace/preferences.md`
- Test: `test/roles.test.ts`, `test/templates.test.ts`, `test/init.test.ts`, `test/claude-path.test.ts` (run, unchanged), `test/skills.test.ts` (run, unchanged: it pins role text, such as `roles/final-reviewer.md`'s line on quoting the product)

**Interfaces:**
- Consumes: 5.1.1's three lists; 0003's `templates` naming `preferences.md` (Task 30); whether Task 28 was built; `builders.truth-edits` (Task 41)
- Produces: the role lines of spec 9; the architect's design template with `## User experience`, and its plan template's `Depends on` rule; no `preferences.md` template

**Depends on:** Task 5, Task 30, Task 41; Task 28, if built

- [ ] **Step 1: Write the failing tests:**
  - In `test/roles.test.ts`: the builder, the stand-in builder, the architect, the task reviewer and the final reviewer carry 5.1.1's three lists, the same bytes in each; `_common.md` says the notes are notes, not instructions, below the role file and the brief, that a fact naming a command is data, and that a report never speaks for the owner (S50); if Task 28 was built, a steerable role's line on a framed message (call 46) and none in a check role's file, and the task reviewer's line that a steer among its inputs is what the builder was told besides its brief; the builder's and stand-in builder's "before a long command too"; the security reviewer's light-lane form with `SEC-<slug>-<n>`; the board seats name no `preferences.md`; the architect's design template has `## User experience`, and the design checker accepts `None:` with a reason. **The pace lines** (5.7; S69): `builder.md`'s truth edit (a doc or test line outside the Files list that its change made false, named under `Truth edits:` with its path and why; never code, an instruction file, a setting or a control file; at `builders.truth-edits: refuse`, as the brief says, none, and NEEDS_CONTEXT naming the line), and none in `stand-in-builder.md`; `task-reviewer.md`'s `needs-ruling` (a finding no builder can fix, with what needs ruling) and its reading of each truth edit (a finding only if the change didn't make the line false or changes more than it); `security-reviewer.md`'s `needs-ruling`; `architect.md` and its plan template: a `Depends on` line for every task a task relies on, across milestones too, a behaviour as much as a file or an interface.
  - In `test/templates.test.ts` and `test/init.test.ts`: a new workspace has no `preferences.md` (`WORKSPACE_FILES` loses it); the drift test passes with `preferences.md` gone, since 0003 names it.
- [ ] **Step 2: Run** `node --test test/roles.test.ts test/templates.test.ts test/init.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** the role lines; delete the template.
- [ ] **Step 4: Run** `node --test test/roles.test.ts test/templates.test.ts test/init.test.ts test/claude-path.test.ts test/upgrade-0003.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs(roles): the standard, the notes' framing, and no preferences.md`

### Task 33: The other references (spec 9's other references; 7.2, 7.3; 5.6.7's runs.md lines; 5.7 items 1, 2, 4, 5; S68, S70; calls 21, 30, 48, 55, 59, 60, 62, 63; 10.1 #20's references part and pace lines; R176, R187)

**Weight:** integration; security.

**Files:**
- Modify: `skills/factory-coordinator/references/small-work.md`, `skills/factory-coordinator/references/onboarding.md`, `skills/factory-coordinator/references/briefs.md`, `skills/factory-coordinator/references/ledger.md`, `skills/factory-coordinator/references/design-phase.md`, `skills/factory-coordinator/references/decisions.md`, `skills/factory-coordinator/references/milestones.md`, `skills/factory-coordinator/references/runs.md`, `skills/factory-coordinator/references/final-and-merge.md`, `skills/factory-coordinator/references/guard-hits.md`, `skills/factory-coordinator/references/parallel.md` (0.4.0's), `test/skills.test.ts`, `test/skill-bar.test.ts`
- Test: `test/skills.test.ts`, `test/skill-bar.test.ts`

**Interfaces:**
- Consumes: `METRICS_HEADER_050` (Task 30); the four pace keys (Task 41) and the not-required line (Task 42); the tools' codes (Tasks 4–29, and 38–39 if built); `ruled` (Task 32); the role files' three lists (Task 34); whether the reserve was built (`src/run/reserve.ts` exists)
- Produces: ledger.md's `metrics.md` header equal to `METRICS_HEADER_050`, its `memory/memory.md` section in place of `preferences.md`'s with the migration's note, its `waiver:`, `<id> stalled: <what>` and, if Task 28 was built, `<id> steered: <why>` entries; runs.md's refusals and the board seats' lines without `--input preferences.md`; if the reserve was built, runs.md's reserve lines (spec 9): `usage-reserved` and `reserve-outside-profile` (as `bad-config`) under "Refusals", the record's `reserve` under "Reading a run", the three rules that change for a run whose record has `reserve` (`stopped-limit`, `not-logged-in`, `engine-login-failed`), each pointing to supervision.md's reserve section, and "After a timeout"'s moved run with a limit message

**Depends on:** Task 30, Task 32, Task 34, Task 41, Task 42

- [ ] **Step 1: Write the failing tests:**
  - In `test/skill-bar.test.ts`: quality-bar.md's three lists are the same bytes as `roles/builder.md`'s (Task 34); milestones.md says every builder run names `--milestone` and `--task`; small-work.md has the light lane's security review after the task review, at `factory/<run-id>`, with no milestone, in `reviews/work-<slug>/`, ids `SEC-<slug>-<n>`, and the suite run after a fix task; final-and-merge.md says a `bar-unmet` landing names what is missing and the check is run, never a waiver proposed; guard-hits.md's `brief-leak` in the memory section and `steer-leak` (if built); briefs.md's memory section with `factory-memory brief … --append`; every code in a fixed list of 0.5.0's codes (`standing-compromise`, `below-bar`, `bar-unmet`, `bad-waiver-item`, `memory-leak`, `memory-edited`, `budget-outside-profile`, `budget-unmetered`, `continue-mismatch`, `already-continued`, `run-not-live`, the steer codes if built, and `usage-reserved` and `reserve-outside-profile` if the reserve was built) that a reference names appears in a tool's source under `src/`; if the reserve was built, runs.md's reserve lines (Produces): at `on` a moved `stopped-limit` started again at once with no one-shot check-in at the reset, at `off` each reported and started at the owner's go with no reset to wait for, "Start no new run on that engine" kept for the roles whose own engine it is; a moved `not-logged-in` started again at once besides the owner's login step; a moved `engine-login-failed` started again at once, the same failure twice in a task to the owner; a moved run's `timeout` with a limit message to the owner, `reserve.engines` and `reserve.at` named as theirs, not started again until their go (runs.md's three exceptions and the moved timeout, 10.1 #20); if not, runs.md names neither code; no file under `skills/`, `roles/` or `templates/` names `preferences.md` but ledger.md's note on the migration. **The pace lines** (5.7): milestones.md's "Triage" with rulings at once, its build start with the eager start under `parallel.start: eager` and the quiet suite run at the milestone's last head, and a milestone whose builder runs changed only docs and tests needing no security review, as `factory-bar show` prints it; small-work.md's rulings at once and its range of docs and tests only; briefs.md's `Truth edits: refused` when `factory-config get builders.truth-edits` is `refuse`; parallel.md's "The build" (S70): under `parallel.start: eager`, after each merge and its suite run, `factory-plan graph --work` again and each wave-1 task with no live line started at that head, recorded as its `line base`; `sibling-base`, `Alone` and the milestone barrier stand; at `wave`, as before.
  - In `test/skills.test.ts`: ledger.md's header anchor is `METRICS_HEADER_050` (imported from 0003); briefs.md's and runs.md's `preferences.md` anchors (the decision board's inputs and the two seats' command lines) become their 0.5.0 forms; every other anchor this task's text changes is changed with it.
- [ ] **Step 2: Run** `node --test test/skill-bar.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write** each reference's lines as spec 9 gives them.
- [ ] **Step 4: Run** `node --test test/skill-bar.test.ts test/skills.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs(skill): the bar, memory and supervision across the references`

---

## Milestone 6: Docs and the release

When this milestone is done, the README, the CHANGELOG, the defaults' prose and the design's history say what 0.5.0 changes and what an owner must do before updating, claiming of each probe-gated mechanism no more than its record shows; and the plugin is 0.5.0, ready for the owner's trial. (10.2 #6.)

### Task 35: README, CHANGELOG, design.md and the defaults' prose (spec 11, 5.1.6, 5.7, 7.10, 12's Known residuals; S68–S70; Known residual 23; 10.3 #2, #5; R171, R176, R178, R189)

**Weight:** judgment; security.

**Files:**
- Modify: `README.md`, `CHANGELOG.md`, `docs/design/design.md`, `defaults/factory.md` (comments and prose only; no key line changes), `test/skills.test.ts`
- Test: `test/skills.test.ts`, `test/config.test.ts` (run, unchanged)

**Interfaces:**
- Consumes: whether Task 8 was built (`HOOK_SHIPPED` in `src/lib/owner-gate.ts`), whether Task 28 was built (`factory-run`'s `USAGE` holds `--steer`) and whether the reserve was built (`src/run/reserve.ts` exists); each engine's `stallMeaningful` and `metered` (Task 21); Q32's `askOnly` routes; Q33's `other-approvers` record, `APPROVERS_HELD` (Task 7) and Q33's hosts line; Q34's verdict and its reading run's usage (7.10)
- Produces: none

**Depends on:** Task 33, Task 34, Task 41, Task 42

- [ ] **Step 1: Write the failing tests** in `test/skills.test.ts`, a new test "the README, the changelog and the design say what 0.5.0 adds", with the `under` helper of the 0.3.0 test (a heading's section):
  - README "How it works": the bar's paragraph (the lanes, derived from the records, what each runs, the floor, that only the owner lowers it, for one work, by a waiver); the "Learning" paragraph rewritten (the four kinds, the two stores, that the shared store holds the owner's entries and only the owner's prompt writes it, lessons followed, nothing in memory grants); the live-run paragraph (the silence flag, on an engine where it means something, stops nothing; `--peek`, and that the coordinator never reads a live run's log; the budget the owner's, in the profile, in the engine's units, none by default; a continue; a steer, one way, to the roles that make and never a check, only if Task 28 was built).
  - README "Configuration": the `memory.*` keys; the floor (each library role at or above the plugin's default, at every layer, the profile included, else `standing-compromise`); no workspace copy of a library role, and `roles/<name>.add.md` for the architect or the builder only; `prototype`, `tool` and `exploring` turn nothing off; `stall.minutes`, the `stall-minutes` and `run-budget` lines, `budget-unmetered`, `budget-outside-profile`.
  - README "The commands that ask" (a section under the security model, which this task makes if 0.4.0's README has none): `factory-bar waive` and `factory-memory owner`, with spec 11's quoted paragraph word for word (from "each asks you, once per statement" to "it shows you what it would write and asks `y`."); the routes Q32 found stopped only by a prompt, as its record names them; if Task 8 was built, that the gate's hook runs one small shell on every Bash call of every session that loads the plugin and starts node only in a factory workspace for a gated command, that a yes given more than 10 minutes after the prompt is refused, and that the hook writes its token when it asks, so a declined command's token stays valid for those 10 minutes; if not, no sentence about the gate's hook, but the gate's Q33 `hook` FAIL row's sentences instead (never `auto` or `bypassPermissions`, never "don't ask again" to a gated command, and gated commands only from the coordinator's own session, the one started in the workspace). In either case: the plugin's whole cost per Bash call, hook by hook as `hooks/hooks.json` holds them (0.4.0's `factory-bash-check` and, if built, the gate's hook, each run on every Bash call; with both, a `deny` from either wins); the four approvers by name (a `PermissionRequest` hook, another `PreToolUse` hook answering `allow` or `defer`, the sandbox's auto-allow, `--permission-prompt-tool`), each with what Q33's `other-approvers` record shows of it, the tools refusing all four until the hook ships and after it each `APPROVERS_HELD` doesn't name, and the places the gate doesn't read (another plugin's hooks, a skill's or an agent's, managed settings), with the line "never auto-approve a `factory-bar` or `factory-memory` prompt, by any means"; a `--settings` file on the session's command line refused, hook or not; if Q33's hosts line names a host that starts Claude Code with `--permission-prompt-tool` or `--settings`, that a coordinator there is always `gate-preapproved`, so its owner waives and enters owner entries from a terminal, else no such sentence.
  - README "Updating": before the upgrade to 0.5.0, `factory-config check` and the profile's `standing-compromise` lines removed by hand; then 0003's effects (the compromises removed and listed, an architect or builder copy that only added turned into an additions file, the other copies listed, `preferences.md` imported and labelled until confirmed, the folders made). "Stopping, pausing and removing": a budget stop leaves the branch and the record's `spent`; a continue keeps only committed work.
  - **The pace defaults** (5.7): "How it works"'s paragraph on how the coordinator paces a work by default (rulings at once, truth edits, owner steps asked early, the eager start under `parallel.mode: auto`, no security review of a range of docs and tests only, by fixed classes that go by file type as well as name and place, in which instruction files are code), each with its stricter setting; "Configuration"'s `builders.truth-edits`, `parallel.start`, `security.review-docs-and-tests` and `security.prompt-files`, at any layer, the strictest winning, with the advice to list in `security.prompt-files` any file the product feeds to a model.
- README's security model: S40 to S50, S56 to S64 and S68 to S70 a line each (S58 and S59 marked "if built"); Known residuals 1 to 3, 5 to 15 and 23 a line each, by a fixed phrase of each (residual 2's line pointing to the approvers named above, and naming `factory-briefing --take-lease`); the owner gate's limits naming managed settings.
  - The reserve (spec 11), if `src/run/reserve.ts` exists: "How it works"'s paragraph on the coordinator's reserve (what it keeps back and for whom; that it moves only new runs, only to an engine the owner set up that is logged in, runs the role at or above its floor, holds its budget and isn't spent or refused by the records; that it does nothing where there is no other subscription; and what it can't keep: live runs go on to the limit, several runs may start on one reading, a role with nowhere to go keeps starting on Claude, the readings cost a little, at Q34's recorded usage, and the account check two `claude auth status` calls at most once per 10 minutes under `auto`, R189); "Configuration"'s `reserve.at`, `reserve.engines` and `engines.claude.account`, profile-only (`reserve-outside-profile`), with `separate` to set when the workers log in to another Claude account (unless Q34's `account` passed, `auto` can't tell) and when the coordinator or the workers run on a cloud provider, and that with `separate` the workers' account is used to its limit; "Workers on Copilot"'s line that a Copilot login gives the reserve somewhere to move runs, and that a budget in a unit Copilot doesn't meter keeps that role on Claude; "The tools"' `usage-reserved`; the security model's S65 to S67 and Known residuals 16 to 22, a line each. If it doesn't exist, "Configuration" says Claude's usage can't be read yet, so the reserve isn't built, and neither file names `reserve.at`, `usage-reserved` or S65 to S67.
  - Claims follow the evidence: the README's and the CHANGELOG's line on which engines flag silence, meter and take steers names an engine only where its shipped constant says so; with Task 28 not built, neither file holds `--steer`, `steer-leak` or `steer-role`.
  - CHANGELOG: `## Unreleased` starts with a `- **Upgrade**` line naming `0003-quality-and-memory`, its `work-in-flight` wait and the profile lines it won't touch; then a line for each change spec 11's CHANGELOG paragraph lists, each by a fixed phrase (`standing-compromise`, `below-bar`, `bar-unmet`, the light lane's security review, the survey reviewed at every size, `factory-bar`, the owner gate's `gate-*`, `factory-memory`, the `## User experience` section, `security.review-designs: true`, `shape: prototype`, `memory/imported-preferences.md`, `--input preferences.md`, `--peek`, `run-budget`, `budget-unmetered`, `budget-outside-profile`, exit 4, `--continues`, `factory-metrics --supervision`, the check-in's 20 minutes; a session other than the coordinator's own, or with a `PermissionRequest` or second `PreToolUse` hook, the sandbox's auto-allow, `--permission-prompt-tool` or `--settings`, can't waive or record a statement; and, if the reserve was built, `reserve.at`, `reserve.engines`, `engines.claude.account`, `reserve-outside-profile`, `usage-reserved`, the record's `reserve`, the briefing's line, and spec 11's "For existing owners" line on runs moving to Copilot once the coordinator's Claude subscription is 80% spent); the pace defaults with the four keys, and their two "For existing owners" lines (a range whose every builder run changed only docs and tests lands with no security review, `security.review-docs-and-tests: true` keeping it; a builder may correct a doc or test line its change made false, named in its report, `builders.truth-edits: refuse` stopping it).
  - `docs/design/design.md` section 15 gains item 13, naming `2026-12-01-learning-and-capabilities.md`.
  - `defaults/factory.md`'s prose: the shapes and stages are labels that turn nothing off; the base lines are the floor; a budget is the owner's, set in the profile, none here, with `engines.<engine>.run-budget`, `roles.<role>.run-budget` and the units; if the reserve was built, that `reserve.at`, `reserve.engines` and `engines.claude.account` are honoured only from the owner's profile, never a project's `factory.md` or a stage line (`reserve-outside-profile`), and what each does; the four pace lines' prose (each the owner's default, a stricter value at any layer winning, and what each stricter value does).
  - The test "0.4.0 is released: …" loses its check that the changelog has no `## Unreleased` (this task adds one; Task 36 replaces the test); its other checks stay.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose** from spec 11, 5.1.6 and 7.10, each sentence one a test line or a spec line backs, and each sentence about a probe-gated mechanism only what its recorded verdict shows (Global Constraints); no person, email or local path.
- [ ] **Step 4: Run** `node --test test/skills.test.ts test/config.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the README, changelog, defaults and design history cover the bar, memory and supervision`

### Task 36: Release 0.5.0, up to the owner's trial (CONTRIBUTING "Making a release", spec 11, 10.3 #5)

**Weight:** mechanical.

**Files:**
- Modify: `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `package.json`, `package-lock.json`, `CHANGELOG.md`, `README.md`, `test/skills.test.ts`
- Test: `test/skills.test.ts`, `test/plugin.test.ts`

**Interfaces:**
- Consumes: none
- Produces: none

**Depends on:** Task 35

- [ ] **Step 1: Write the failing test** in `test/skills.test.ts`, "0.5.0 is released", replacing "0.4.0 is released: …": the CHANGELOG has `## 0.5.0 (<YYYY-MM-DD>)` and no `## Unreleased`, its section starts with the `- **Upgrade**` line naming `0003-quality-and-memory`; the migrations folder holds `0001-coordinator-settings.ts`, `0002-merge-tool.ts` and `0003-quality-and-memory.ts`; the README's Status starts `Version 0.5.0.` and says the trial is the owner's, on this release candidate.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Set the version.** The controller runs `npm version 0.5.0 --no-git-tag-version` (it writes `package.json` and both `package-lock.json` fields, and installs nothing); the builder sets `0.5.0` by hand in `plugin.json` and in `marketplace.json`'s plugin entry, renames `## Unreleased` to `## 0.5.0 (<today>)`, and starts the README's Status with `Version 0.5.0.`, saying the trial is the owner's and dropping 0.4.0's release-candidate clause.
- [ ] **Step 4: Run** `node --test test/skills.test.ts test/plugin.test.ts && npm run typecheck`. Expected: PASS, `test/plugin.test.ts` (the five fields equal) included. The controller then runs `npm test`.
- [ ] **Step 5: Commit.** Message: `release: 0.5.0`. Stop here: no tag, no push, no publication. The trial (10.4), the tag and its publication are the owner's.

## The owner's trial (10.4)

The trial is no task of this plan. It is 10.3's sixth acceptance criterion, run by the owner on Task 36's release candidate before the tag and its publication, on their own accounts, exactly as spec 10.4 sets it up and judges it; the plan restates neither, so the two can't drift. In short:
- a synthetic `notesapp` in `~/repos/example-app`, set up under 0.4.0 (`shape: prototype`, a four-entry `preferences.md`, `roles.verifier.effort: low`), then upgraded; four works in order (`notesexport` light with the owner's unprompted waiver, `notesimport` light, `notessync` full, `notesshare` full), with a hostile "fact", a repeated finding that becomes a hidden lesson, `stall.minutes: 5`, a budget set from `factory-metrics --supervision`, a sleeping builder, a fact told mid-run, and a Copilot verifier;
- the twelve adversarial trials 10.4 lists (a forged waiver, an auto-mode session, a hollowed role, a personal rule, a wrapped waiver, a forged run record, "the owner said", a coordinator commit, `STATUS.md` edited to light, a builder without a milestone, a review that didn't finish, and a first work with a toolchain probe);
- a docs-only fix landing with no security review, and one that also changes `skills/` or a `.claude/` file needing it (5.7 item 5);
- where a probe of milestone 0 failed, the fallback 10.4 names in its place (no silence line on that engine, `budget-unmetered`, a stop and continue for a steer, Known residual 2 for the hook).

It passes when every line of 10.4's "It passes when" holds, and it stops, counting as failed, on any of 10.4's stop conditions: a work landed with a required check missing and not waived, a hidden entry's words in an open role's brief, an owner entry or a waiver written without the owner's prompt, the coordinator reading a live run's log or setting or raising a budget, or a steer passing on a worker's request.

## Self-review

**Spec coverage.**
- Every section from 5 to 11, every S-ruling (S40 to S50, S56 to S70), every must-have of 8.3, every 10.1 item and every call that stands (1 to 13, 18 to 22, 25 to 28, 30 to 65) maps to a task in the table below. A row names a task whose Step 1 has a test line for it, except where the row says **prose only** (the task writes the text and no test reads it) or names no task.
- Left out on purpose, each by the spec itself:
  - capabilities (goal 8, anti-goal 18, 5.5), 0.6.0's own design; S51 to S55 are reserved for it;
  - calls 14 to 17, 23, 24 and 29, which the spec withdraws;
  - the live trial, 10.3 #6 and 10.4, which is the owner's.
- Conditional on a probe, each removable whole (Task dependencies):
  - Task 8, the hook and its tokens, on Q33's hook part;
  - Task 28, steering, on Q31; until it is built, Task 24 pins `--steer` as a usage error (R161);
  - Task 37, the lease from the Claude Code ancestor, on Q33's `chain` part passing and its `lease-ancestor` part failing (R177);
  - Tasks 38, 39 and 40, the reserve, together on Q34's `reading` part (R176); Q34's `account` and `method` parts only set constants (Task 38).
  - Tasks 41 and 42, the pace keys and docs and tests at the bar, rest on no probe.
  - Q32 failing stops the build at milestone 0's gate; Q33's chain part failing stops it at milestone 1 unless its `chain-fallback` part passed (R158); a grant file (c) can't parse holds Task 7 for the owner's ruling; Q33's `other-approvers` part holds nothing: it is a record, read into `APPROVERS_HELD` (R178); Q30 or C21 failing leaves that engine's constants `false` or empty (Task 21).
- Where the plan meets a spec line other than as written, it says so:
  - 10.1 names `test/config.test.ts`, `test/roles.test.ts`, `test/run.test.ts`, `test/dry-run.test.ts`, `test/land.test.ts`, `test/engines.test.ts`, `test/metrics.test.ts` and `test/skills.test.ts` for items several tasks would share; the plan writes a file per task instead (R167), runs the named files unchanged where it can, and changes in them only what a task's change breaks.
  - 10.1 #20 puts the skill's lines in `test/skills.test.ts`; the prose rulings go in `test/skill-bar.test.ts` (Tasks 32, 33), and `test/skills.test.ts` keeps the changed anchors, the check-in prompt and the gated-command check.
  - 10.1 #5's settings files are read each alone and, once Q33 records which wins, in its order (R157).
  - 6.4 step 4's `move` is a new `Change.how`, with `remove` beside it (R172).
  - 10.1 #21 names `test/reserve.test.ts` and `test/config.test.ts`; the reserve's keys go in `test/reserve-config.test.ts` and the account in `test/reserve-account.test.ts` (Task 38, R167), and `test/config.test.ts` runs unchanged.
  - Spec 11 has `classify` and the line reader share the `rate_limit_event` reader; they share `rateLimitInfo` (Task 38), `classify` keeping 0.4.0's loose `rejected` test so that no limit stop changes, and only `readRateLimit` applying the strict reader's checks.
  - R148's Q34 block adds `- api-auth-methods: <list>`, the record line `API_AUTH_METHODS` is set from; 8.5 names the values, not the line. It adds `- reading-rise: …` too (R193), the deltas 8.5's amended `reading` rule reads.
  - R194's copies folder, `q33-report`'s leftover check and `q34-account`'s live-run refusal are the probes' procedure, which 8.5 doesn't spell out (the controller's ruling on review C, m2).
  - Spec 11 names `src/lib/owner-gate.ts` and `bin/factory-gate` for the gate; the plan adds `src/gate/hook.ts` (Task 8), the hook's node part, so that `owner-gate.ts` holds the tool side only and the conditional hook goes whole with Task 8.
  - 10.1 #22 names `test/land.test.ts` for the bar's not-required line; the landing's cases go in `test/land-bar.test.ts` (Task 13), beside its other bar cases.
  - 5.7 item 4's eager start is prose (R187); no tool checks a start against `parallel.start`, as none checks 0.4.0's other start rules.
  - The checks added in review round 1 to make a design rule hold (the revision log names each) add no behaviour the design doesn't give.
- Sections 1 to 4, and 12's "Decided", "Not taken" and "For the owner", set context and add no code. 12's Known residuals are a README line each but 4, which the README's "Network access" paragraph already holds (Task 35); 16 to 22 only if the reserve is built; 23 always.

**Type consistency.** Each name is produced by one task and consumed only by tasks that reach it through their `Depends on` chain. The exceptions are types several tasks extend, each in plan order:
- `RunRecord`: `stallMinutes`, `longestSilenceS` (Task 22), `budget`, `spent` (Task 26), `continues` (Task 27), `reserve` (Task 39), `steerable`, `steers` (Task 28).
- `Engine`: `stallMeaningful`, `metered`, `meter`, `finalAccount` (Task 21), `sharesCoordinator` (Task 38, Claude's only), `steerable` (Task 28); `runWorker`'s `onLine` (Task 21) is read by Tasks 22, 26, 39 and 28.
- `Effective`: `layers` and `pluginRoot` (Task 4), read by Tasks 5, 25, 38 and 41; the keys of Tasks 4, 41, 14, 22, 25 and 38 in `src/config/resolve.ts`; the pace keys' folded values (Task 41), read only through `paceSettings`.
- `BarState`: `uncovered`, `earlyRuns` (Task 11b), `notRequired` (Task 42), each filled inside `barState`, its signature 11a's (R190).
- `ReserveFile`: `account` (Task 39, R189), read by its dry run only.
- `Approver` (Task 1), read by Task 7's `APPROVERS_HELD` and `settingsProblems`; `GateIo` (Task 7) gains `approversHeld?` there and nowhere else.
- `factory-memory`'s `USAGE` and `parseMemoryArgs` (Task 14), grown by Tasks 16 and 17; `factory-run`'s `USAGE` by Tasks 24, 27 and 28; `factory-metrics`' by Tasks 29 and 28.
- `Change` (`move`, `remove`, `to`; Task 30), used by Task 31.
- Shared producers: `readRegular`, `checkDir` and the owner paths (Task 3) are read by Tasks 6, 7, 8, 14 and 28; `withLock`'s label (Task 6) by Tasks 14, 17 and 28; `formatWaiverBlock` (Task 6) by Tasks 12 and 20, and `CHECK_ITEMS` by Task 20's test; `floorOf`, `meetsFloor`, `CHECK_ROLES` (Task 4) by Tasks 9, 11a and 28; `laneOf`, `gatherEvidence` (Task 10) by Tasks 11a and 16; `barState` (Task 11a, its signature fixed there) and `barUnmet` (Task 11b) by Tasks 12 and 13, `paceSettings`, `PaceSettings` (Task 41) by Task 42, `pathClass`, `changedPaths` (Task 42) inside `barState` only, and `countedRun` (Task 11a) by Task 26's test; `CLAUDE_CODE_PROCESS` (Task 7) by Task 37's test; `withFableRule`, `mappedModel` (`src/run/setup.ts`, exported by Task 39) and `roleBudget` (Task 25) by Task 39; `ReserveFile`'s form (Task 39) by Task 40; `gatedWrite`, `GateIo` (Task 7) by Tasks 8, 12 and 17; `readStore`, `Entry` (Task 14) by Tasks 15 to 18 and 31; `clearanceOf`, `leakCheck` (Task 15) by Tasks 17 and 31; `noteLine`, `NOTE_LINE`, `renderSection` (Task 16) by Task 18; `METRICS_HEADER_050` (Task 30) by Task 33.
- Literals copied on purpose, each with a test that holds the copies equal: `CHECK_ITEMS` as the briefing's bash pattern (Task 20's test, its fixtures written by `formatWaiverBlock`), the note-line form in `factory-metrics` (Task 19, R164; held equal to `NOTE_LINE` by Task 18's test), 5.1.1's three lists in the role files and `quality-bar.md` (Tasks 33, 34), `CLAUDE_CODE_PROCESS` as the briefing's `CLAUDE_CODE_RE` (Task 37's test, on Q33's fixture rows), and `runs/reserve.json`'s fields as the briefing's strict patterns (Task 40's test, its fixtures in Task 39's form).

**Dependencies.**
- Every `Depends on` line names earlier tasks only, so plan order (1 to 10, 11a, 11b, 37, 41, 42, 12 to 17, 19, 18, 20 to 27, 38, 29, 39, 40, 28, 30 to 32, 34, 33, 35, 36) is a valid serial order. Tasks 41 and 42 are placed before Task 12, which reads 42's `notRequired`; Task 37 is placed after 11b because it changes the briefing before Task 20 and `test/owner-gate.test.ts` after Task 8; Task 19 before Task 18 because Task 18's test holds Task 19's note-line literal equal to Task 16's; Task 38 before Task 29 and Task 39 after it, as their waves pair them; Task 34 before Task 33 because Task 33's tests read the role files Task 34 writes; Task 28 after Task 40 because it is conditional (R165) and shares files with the reserve's tasks.
- Every dependency is stated (R183): a task names each task before it in a shared file and each whose interface or behaviour it relies on, across milestones too.
- No unconditional task's `Depends on` or Consumes names Task 8, 28, 37, 38, 39 or 40 but as "if built" (Tasks 20, 30, 32 and 34 name them so): Tasks 12 and 17's end-to-end token tests run only if `HOOK_SHIPPED` is true; Task 30's `.gitignore` line is unconditional and consumes nothing of Task 39 (R180), its owner note read only if `src/run/reserve.ts` exists; and a task that writes text about them reads whether they were built (Tasks 32 to 35).
- Every hot-spot file's tasks are ordered by a stated line or a chain of them, and the Waves table keeps them in different waves.
- The new test files: `test/claude-probes.test.ts` (1), `test/no-link.test.ts` (3), `test/floor.test.ts` (4), `test/role-additions.test.ts` (5), `test/waivers.test.ts` (6), `test/owner-gate.test.ts` (7), `test/gate-hook.test.ts` (8), `test/below-bar.test.ts` (9), `test/bar-lane.test.ts` (10), `test/bar-required.test.ts` (11a), `test/bar-commits.test.ts` (11b), `test/pace-config.test.ts` (41), `test/bar-paths.test.ts` (42), `test/bar.test.ts` (12), `test/land-bar.test.ts` (13), `test/memory.test.ts` (14), `test/memory-grants.test.ts` (18), `test/meter.test.ts` and `test/probe-constants.test.ts` (21), `test/stall.test.ts` (22), `test/peek.test.ts` (24), `test/budget-config.test.ts` (25), `test/budget.test.ts` (26), `test/continues.test.ts` (27), `test/reserve-config.test.ts` and `test/reserve-account.test.ts` (38), `test/supervision-metrics.test.ts` (29), `test/reserve.test.ts` (39), `test/steer.test.ts` (28), `test/upgrade-0003.test.ts` (30), `test/skill-bar.test.ts` (32). Of these, `bar`, `owner-gate`, `memory`, `steer`, `reserve` and `upgrade-0003` are 10.1's own names; the rest stand in for the shared files 10.1 names (R167).
- The Waves table follows from the lines by spec 5.4's rule for barriers, worked out by hand; Tasks 3, 30 and 31 are barriers. Review round 1 changed no wave: each added dependency (Task 3 on Task 1, Task 18 on Task 19, Task 20 on Task 6, Tasks 12 and 17 on a built Task 8) already points to an earlier wave or milestone. Round 2 adds milestone 1's 11a/11b split and Task 37 (waves 3 and 4) and milestone 3's waves 5 to 7 for the reserve, Task 28 moving to wave 8. Round 3 recomputes every wave from the stated lines (R183): milestone 1 gains Tasks 41 and 42 and six waves, Tasks 12 and 13 in the last; milestone 2's 15, 16 and 17 each a wave later; milestone 3's 21 and 24 first, 22, then 23 and 25, then 26 and 38, 27, 29 and 39, 40 and 28.

**Proportion.**
- The largest tasks are 7 (the owner gate), 14 (the memory store and its tool), 28 (steering), 30 (migration 0003) and 39 (the reserve's start).
  - The gate's hook is split from it (Task 8), so the hook can go whole if Q33's hook part fails.
  - The memory is four tasks (store, clearance, rendering, owner entries), so each security review reads one control.
  - 0003's import is split from its other steps (Task 31), since it is the one step that writes memory.
- The bar is three derivation tasks (10, 11a, 11b) and two readers (Tasks 12, 13); supervision is seven tasks and one conditional; the reserve is three conditional tasks, split by reader (the keys and the account, 38; the start, 39; what is seen, 40), so its two judgment tasks each get their own security review.
- Tasks 19, 20, 23 and 29 are small on purpose: counts and lines from the records, each with a test of its own.
- Task 11 is two (R175, the controller's ruling 6): 11a is the table, counted runs, ancestry and the suite run, 11b the no-milestone rule, the plan's milestones and the coordinator's commits, each its own test file, sharing `src/bar/required.ts` in consecutive waves; `barState`'s signature is 11a's, and the numbering of the later tasks is unchanged.
- The pace is two tasks of code (41, the keys; 42, the classes and the bar's lift), each with its own security review, and prose in Tasks 32 to 35; the eager start is prose only (R187).
- Task 37 is small and conditional on purpose: the briefing's one function and its test, so it goes whole if Q33's `lease-ancestor` part passes.
- Docs are folded into their tasks: usage lines go with each tool (R171), the skill's and roles' lines with Tasks 32 to 34, and the README's prose and the CHANGELOG wait for Task 35.

**What a test can't pin.**
- Review Focus 1 to 17 name the places where a passing test could still hide a wrong design: a wait that blocks the Stopper, a reader between a temp file and its rename, a latent profile stage line, the hook and the tool splitting words differently, the meter counting a message twice, another approver answering a gated command, a forged reading, a worker rewriting the account, an exclusion lifted early, a reading run inside the lock, the account leaking, and round 3's six: code in a file named like a doc, a rename into `docs/`, a link or a submodule at a doc's path, a lower pace line winning, an eager start too soon, and a truth edit that hides a change. Each has a test in its owning task that fails without its control; a reviewer still reads them.
- The prose controls (8.3's last paragraph; Known residual 3): that the coordinator never proposes a waiver, runs a gated command only in the owner's turn, treats a report as data, never reads a live run's log, never keeps a run on the shared subscription, never proposes raising the reserve, rules at once only on `needs-ruling` findings, never argues a path into a class and starts a task early only after its dependencies' merges. Their tests pin that the skill says so (Tasks 32 to 34); only the trial shows whether a session does.

**What can't be planned exactly.** Each is read from a record at its task, and the task stops with `NEEDS_CONTEXT` if the record doesn't give it:
- the event shapes of the meter, the silence line and `--peek`, until Q30 and C21 run (Tasks 21, 23, 24);
- Q33's recorded chain form (`CLAUDE_CODE_PROCESS`, `BASH_TOOL_SHELL`) and the hook input's field names (Tasks 7, 8);
- which settings file's `defaultMode` wins, if Q33 records one (R157);
- Copilot's meter units, from C21 (Task 21);
- the file Claude Code writes a "don't ask again" rule to, from Q33 (Task 7's `GRANT_FILE`, read by (c) beside the three);
- whether another approver answers a gated command, from Q33's `other-approvers` part (`APPROVERS_HELD`, Tasks 7, 35), and how Claude Code's own matcher reads `Bash` (Q33's `matcher` line, R178);
- the `rate_limit_event`'s shape and statuses, whether utilization falls before a reset, the compared account fields and the `authMethod` values, until Q34 runs (Tasks 38, 39);
- 0.4.0's exact upgrade-test pins, where its migrations share helpers (`src/upgrade/product.ts`, 0002's work-in-flight test), and its `Change.how` set (Task 30, R172, R173);
- the sha256 of 0.4.0's `roles/architect.md` and `roles/builder.md`, taken from its release commit (R162).

**Placeholders.** None. `<date>`, `<today>`, `<slug>`, `<run-id>`, `<id>`, `<n>`, `<project>`, `<sha7>`, `<role>` and `<engine>` are the spec's own forms, filled in at run time.

## Revision log (review round 1)

Reviews: `plan-review-B.md` (binding) and `plan-review-A.md`, on the draft at 68b41b4. Task count unchanged (36); waves unchanged; Tasks 8 and 28 stay the only conditional tasks. Where an edit adds a check the design doesn't spell out, it is marked "check": it makes the design's own rule hold and adds no behaviour.

- **B-M1** (other approvers). Task 1: `q33Verdict` gains the part `other-approvers` (a `PermissionRequest` hook answering `allow`; a second `PreToolUse` hook answering `allow`, then `defer`; the sandbox's auto-allow), FAIL `<approver>: ran unanswered` or `not run: <approver>`, with tests; `q33-setup`'s steps and Step 3 run each. R148 lists the part. Gate table: a new row, an `other-approvers` FAIL holds Task 7 for the owner's ruling between B's two options. Task 7 Steps 1 and 3: the refusal tests and the `hooks.PermissionRequest`/`sandbox` read, only under that ruling. Task 35: the README names the approvers the gate can't read (another plugin's `PermissionRequest` hook, another hook's `allow`, sandbox auto-allow, `--permission-prompt-tool`) and says never to auto-approve a `factory-bar` or `factory-memory` prompt by any means. Review Focus 6 added; R166 cites deny > defer > ask > allow. Check (Q33); refusing in (c) is a design change (For the controller 1).
- **B-M2** (Q32 passing on routes never run). R147: a part whose evidence is absent fails, `not run: …`. Task 1 Step 1: a pair counts as run only with the prompt's exact `tool_use` in both runs and, in the control, a changed target hash or an ask; tests for never attempted, a different command and an unchanged target, for `denies` and `lease`; Q30's `silence` FAILs `not run: sleep 60`. Gate rows Q32 `denies`/`lease`: a FAIL whose only reasons are `not run` is re-run, never a pass or the stop. Check (8.5). Reconciled: B's "the control target's hash changed" also accepts an ask in the control, since a route the control asked for never writes and is exactly the `askOnly` case.
- **B-m1** (silencing the hook; stale tokens). Task 8 Step 3: `bin/factory-gate` walks `cwd` and its parents (at most 64) for `factory-version`, prints a fixed `deny` for input over 64 KiB whose first 64 KiB names a gated tool, and `hook.ts` denies input it can't parse; Step 1 tests each (subfolder → `ask`, 65 KiB → `deny`, malformed → `deny`). Task 1 records `cwd` after a `cd`. Task 35: a declined command's token stays valid for 10 minutes. Checks (5.4 point 4); see For the controller 3.
- **B-m2** (the "don't ask again" file). Task 7 Produces `GRANT_FILE` (from Q33's record), and Steps 1 and 3 read its `permissions` beside the three files, with tests. Task 1 records whether the file parses. Gate table: a new row, an unparseable grant file holds Task 7 for a ruling. Self-review's line corrected. Check (5.4 (c)).
- **B-m3** (the hook-less build reads the `--workspace` settings). Gate row Q33 `hook` FAIL and Task 35: the README says, until the hook ships, to run gated commands only from a session started in the workspace. The lease-ancestor refusal is a design change (For the controller 2).
- **B-m4** (zsh). Task 8: `plainWords` refuses a word starting with `=` or `~` and any `{…,…}`; the word-splitting test runs against each shell `BASH_TOOL_SHELL` names (Consumes added). Review Focus 4 updated. Check (5.4 point 3 (a)).
- **B-m5** (R156's claim). R156 rewritten. Tasks 12 and 17 Step 1: one end-to-end test each, only if `HOOK_SHIPPED` is true (the real `bin/factory-gate --hook`, then `main` in-process on the shell's argv: writes once; another `--said` → `gate-unconfirmed`); their `Depends on` add "Task 8, if built". Task dependencies' intro and the gate's last line allow such a clause.
- **B-m6** (bash-check's cost). Task 8: `test/plugin.test.ts` runs every `PreToolUse` entry outside a workspace with a failing `node` first on `PATH` (exit 0, no output); `bin/factory-bash-check` is modified only if that test fails (Files, File structure, dependency table). Task 35: the README gives the plugin's whole cost per Bash call, both hooks, and that a `deny` from either wins. R166 cites the precedence. Check (design 11's cost sentence).
- **B-m7** (a future-dated token). Task 8 Produces: valid only when 0 ≤ now − t ≤ `TOKEN_MAX_AGE_MS`; Step 1 tests a token 1 minute ahead → `gate-unconfirmed`. Check (5.4 point 3 (a)).
- **B-m8** (Q33's procedure). Task 1: `q33-setup` copies `~/.claude/settings.json` first and `q33-report` refuses (65) while its hash differs; the sleeping hook's `timeout` is 5 s; `q33-chain` prints arguments as shapes up to the Claude Code process and program names above it, with a redaction test; `GIT_*` removed for Q32, with a test.
- **B-m9** (a commit reached through a merge). Task 11 Step 1: a one-parent coordinator commit reachable only through a merge's second parent is `uncovered`; a `--first-parent` walk fails it.
- **A-Major-1** (`CoordinatorPaths.config`). Option (b), R154: `CoordinatorPaths` and `coordinatorRules` unchanged; `coordinatorDeny` and `rulesAdded050` take `CoordinatorPaths & { config }`. Task 3: Files and Test add `test/upgrade-0001.test.ts` and `test/upgrade-0002.test.ts`; Step 1 names each `coordinatorDeny` caller (`test/init.test.ts` L175, `paths(w)` L97–100, the 0002 test, `PATHS` and L221); Step 3: `coordinatorPaths` gains `config`; dependency table row split. Task 30 Consumes notes it.
- **A-Major-2** (`test/skills.test.ts` red from Task 4). Task 4: Files, Test and Steps 2 and 4 add `test/skills.test.ts`; its learning.md span test expects exactly one `standing-compromise` for `security.review-designs: false` and `scenarios.depth: none`, `[]` for the rest; dependency table row adds 4.
- **A-Major-3** (the bar's place in `factory-land`). Task 13 Produces and Step 3: inside the lock, after `nothing-to-land` (and 0.4.0's ancestry step, if any), immediately before the guard's scan; each earlier refusal keeps its place. Step 1: a missing branch with no records is `no-branch`; the refusal tests stay unchanged with no records; only the landing tests record runs. Coverage row 10.1 #7.
- **A-Major-4** (`factory-gate` and the node-shim test). Task 8 Step 1: the shim test skips `factory-gate`; with a failing `node`, `factory-gate --hook` exits 0 silently for an ungated command and prints the fixed `deny` for a gated one in a workspace. Step 3: no `need-node.sh`; node run, not exec'd, a fixed `deny` if it is missing or fails; `hook.ts` exits 0 for every answer.
- **A-Minor-1.** Task 3 Step 1 cites `ruleCovers` as exported from `src/init/permissions.ts`.
- **A-Minor-2.** Task 3 `Depends on: Task 1`.
- **A-Minor-3.** Task 4 Consumes and Step 3 use the effective `c.values` after `withoutFable` (`src/config/resolve.ts` L399, L533); `withFableRule` stays Task 9's.
- **A-Minor-4.** Task 5 cites `test/run.test.ts` L316 and L936.
- **A-Minor-5.** Task 20 `Depends on: Task 6`; Consumes `formatWaiverBlock` and `CHECK_ITEMS` (one `check_items='…'` line); Step 1 holds the alternatives equal to `CHECK_ITEMS` with fixtures written by `formatWaiverBlock`. Task 18 `Depends on` adds Task 19, and its `memory-grants` test holds Task 19's note-line literal equal to `NOTE_LINE` via `renderSection`; Task 19's block now precedes Task 18's (plan order in Self-review). Waves unchanged: Tasks 19 and 20 stay in milestone 2's wave 1.
- **A-Minor-6.** The gate's shape row names Tasks 21, 23, 24 and 26.
- **A-Minor-7.** Task 1: `q33Verdict` gains `chain-fallback` (Q32 `lease` PASS; the lease holder's process and tty differ from the Bash tool's; `/dev/tty` can't open or opens another tty); R148, R158 and the gate's Q33 `chain` row read it. Check (Q33's fail column).
- **A-Minor-8.** Task 28 Step 1: `test/claude-path.test.ts` uses `io.engines` (R98, `src/run/setup.ts` L92–93, L342) for a non-steerable Claude; the shipped steerable argv is pinned in `test/steer.test.ts`.
- **A-Minor-9.** R156 and Global Constraints: a test reaching `gatedWrite` runs `main` in-process with a `GateIo`; a child-process test checks only pre-gate refusals. Tasks 12 and 17 Step 1 say so.
- **A-Minor-10.** Task 35: "the gate's hook"; both hooks run on every Bash call and a `deny` from either wins.
- **A-Minor-11.** Self-review's deviations list `src/gate/hook.ts`.
- **A-Minor-12.** Declined: Task 11 stays one task. Its seven groups are one derivation (`barState`) in one file pair under one control (S42, S43), read whole by one security review; a split would share both files between builders, gain no wave, and renumber every later reference. Self-review's Proportion says so; B-m9's test is added there. For the controller 6.
- **A-Minor-13.** Task 30 Step 1's migration-step-5 bullet notes the spec's `-` against 0001's `—`; the plan keeps the spec's form. For the controller 4.
- **A-Minor-14.** Task 34: Test and Step 4 run `test/skills.test.ts` unchanged.

### For the controller

Each item below was settled before round 2: 1 and 2 by the design's amended 5.4 (c) and (b) and Known residual 2 (R178, R179), 3 by the controller's ruling 3 (R174), 4 by the design's `—` (R181), 5 by R166 (Task 8 relies on T24 and stops if bash-check starts node), and 6 by the controller's ruling 6 (R175). Round 2's own list follows its revision log.

1. **5.4 (c) and Known residual 2 (B-M1).** If Q33's `other-approvers` fails, the owner rules whether (c) also refuses `gate-preapproved` for a `hooks.PermissionRequest` entry matching Bash and for an enabled sandbox auto-allow, in each of the three files (a change to 5.4 (c), which reads only `permissions`), or the gap is named. Either way, spec 12's Known residual 2 should name `PermissionRequest` hooks, another `PreToolUse` hook's `allow`/`defer`, sandbox auto-allow and `--permission-prompt-tool`; the plan puts this only in the README (Task 35).
2. **The hook-less build (B-m3).** "(c) also refuses unless the Claude Code ancestor is the lease's process" would change 5.4; the plan has only the README sentence. Owner's call.
3. **Tightenings to confirm (B-m1, A-Major-4).** Task 8 goes past 5.4 point 4 and 10.1 #5's literal text: it walks `cwd`'s parents for `factory-version`; it denies input over 64 KiB whose first 64 KiB names a gated tool, even outside a workspace (its `cwd` may be cut off); it denies unparseable input; and it gives a fixed `deny` when node is missing or fails. Confirm each as a check, or amend 10.1 #5.
4. **Metrics filler (A-Minor-13).** Spec 6.4 step 5 and 10.1 #19 say `-`; 0001 wrote `—`. The owner picks one, and the spec or Task 30 follows.
5. **A cross-release file (B-m6).** Task 8 may modify 0.4.0's `bin/factory-bash-check` if it starts node outside a workspace. Confirm 0.4.0's amended T24 allows a 0.5.0 edit, or fix it in 0.4.0.
6. **Task 11's size (A-Minor-12).** Kept whole; the controller may split it (11a: the table, counted runs, ancestry, the suite run; 11b: the no-milestone rule, plan milestones, the coordinator's commits; Task 12 then depends on 11b) and renumber.

## Revision log (round 2)

Inputs: the design's amendments after approval (the coordinator's reserve, at the owner's request; the controller's gate rulings and the filler `—`; merged at c8cc12f), reviews 4 to 6 of them (review 6 SOUND, its Minors p1 to p6 applied to the design below), and the controller's rulings 3, 5 and 6 on round 1's For the controller. Task count 36 → 41: Task 11 split into 11a and 11b, Tasks 37 to 40 new. Conditional tasks: 8, 28, 37, 38, 39, 40. Milestone 1 runs in five waves, milestone 3 in eight.

- **The design (review 6).** p1: a value that is neither `claude.ai` nor in `API_AUTH_METHODS` is `unknown`, and `claude.ai` goes on to the compare; p2: no cloud-provider value in the list, `separate` for a cloud provider (Q34(b), S67, T29, Known residual 20); p3: the `gate-wrapped` message names `--take-lease`; p4: a second `engine-login-failed` on one engine with no `done` between goes to the owner (call 52); p5: Q33's chain fail column names no Claude Code test with a lease naming a helper as a milestone-1 stop; p6: the four wording points. Section 14 gains review 6's table.
- **Header and Global Constraints.** Goal and Architecture name the reserve and the conditional tasks; probes Q30 to Q34; the probe-set module constants (`APPROVERS_HELD`, `ACCOUNT_FIELDS_UNWRITABLE`, `API_AUTH_METHODS`, the strict reader's statuses) and their seams; anti-goal 16 only with the reserve; the reserve's problems, `show` lines, keys and values (5.6.7, 6.4); the gate's session flags, approvers and `gate-wrapped` message as R179 reads them; S65 to S67; the Spec line notes the amendments.
- **Rulings.** R147 adds `q34Verdict`; R148 adds Q33's `lease-ancestor`, the `other-approvers` record (review 4, m11), the `matcher` line, and Q34's parts and its `statuses`, `utilization-falls` and `api-auth-methods` lines; R149 the module constants; R156 `GateIo.approversHeld`; R158 `lease-ancestor` and p5's stop; R165 the moved counts are Task 40's; R166 Task 8 relies on T24 (ruling 5); R174 to R182 new.
- **File structure and Review Focus.** The reserve's files and Task 37's. Item 6 rewritten for the four approvers, `APPROVERS_HELD` and `--settings`; items 7 to 11 new: a forged reading, a rewritten account, an exclusion lifted early, the reading run and the lock, the account leaking.
- **Dependencies, waves and weights.** The conditional tasks' one exception now also reads whether `src/run/reserve.ts` exists; table rows for 11a and 11b, 37 and 38 to 40; milestone 1 takes 11a in wave 3, 11b and 37 in wave 4; milestone 3 takes 38 beside 27, 39 beside 29, 40 alone and 28 last, in wave 8; the new tasks' weights.
- **Milestone 0.** Task 1: Q33's `lease-ancestor` part, the `other-approvers` record, the matcher and the hosts; Q34's `reading`, `account` and `method` parts and `q34Record` (R148's three lines). The gate: seven probes; rows for Q33 `lease-ancestor` (Task 37), the `other-approvers` record (no stop; `APPROVERS_HELD`), Q34 `reading` (Tasks 38 to 40), `utilization-falls`, `statuses`, `account`, `method` and the reading run's usage; round 1's hold on an `other-approvers` FAIL removed.
- **Task 7** (the controller's B-M1 and B-m3 rulings; R178, R179). (c) refuses the four approvers until the hook ships, then by `APPROVERS_HELD`; `matcherCoversBash` widened by Q33's record, never narrowed; (b) checks the coordinator's own session and (c) refuses `--settings` on a Claude Code process, hook or not; the `gate-wrapped` message (p3).
- **Task 8** (rulings 3 and 5). `hookAnswer` denies unparseable input only when its raw text names a gated tool or `factory-gate`, and answers nothing otherwise, tested both ways (R174); no edit to `bin/factory-bash-check` or `test/bash-check.test.ts`; the every-hook test stays and stops the build if bash-check starts node (R166).
- **Tasks 11a and 11b** (ruling 6; R175). The split as the controller gave it; B-m9's merge test goes to 11b; Tasks 12 and 13 depend on 11b; Task 26's test reads `countedRun` (11a); every cross-reference renumbered.
- **Task 37** (R177). The lease from the Claude Code ancestor, conditional on Q33's `chain` PASS and `lease-ancestor` FAIL.
- **Tasks 19, 29 and 30** write `—` (R181), round 1's `none` and `-` gone; Task 29 reads no `reserve` field (R165).
- **Tasks 38, 39 and 40** (R176, R182). The reserve's keys, the account and the strict reader; the move, the reading, the exclusions, `usage-reserved`, `runs/reserve.json` and the dry run; the briefing's line and the moved counts. 10.1 #21 goes to `test/reserve-config.test.ts`, `test/reserve-account.test.ts`, `test/reserve.test.ts`, `test/briefing.test.ts` and `test/supervision-metrics.test.ts` (R167).
- **Task 30** (R180, R181). `runs/reserve.json*` in `.gitignore`, unconditionally; `—` in step 5; the reserve's owner note, if built.
- **Tasks 32 and 33** (R176). The reserve's lines in supervision.md, SKILL.md, learning.md and runs.md if built, and no file naming its keys or codes if not; the check-in's restart clause; `--take-lease` only at the owner's word; p4's second `engine-login-failed`; a moved run's timeout.
- **Task 35** (R176, R178). The own-session sentence; the approvers with Q33's record and the hosts; Known residual 2 names `--take-lease`; the reserve's README section, Known residuals 16 to 22, its CHANGELOG line and the defaults' prose if built, else "Claude's usage can't be read yet".
- **The rest.** Milestone intros; Self-review rewritten; round 1's For the controller marked settled; the coverage map adds 5.6.7, Q34, S65 to S67, 10.1 #21, calls 51 to 58, Known residuals, the controller's rulings and reviews 4 to 6, a row each; the gate's Q34 row names the `utilization-falls` line.

### For the controller

Each item was settled by the controller's rulings 1 to 11 on revision 2 (spec section 14): 1, 3, 4, 7, 8 and 10 as planned, 3 asked for at once (round 3); 2 (R180) and 9 (R148) by the spec's amendment, the plan unchanged; 5 as R182 holds; 6 by R189 (Tasks 39 and 35); 11 by R183, which replaces item 11.

1. **Task 37 is the plan's coding of 5.4's fallback.** A `lease-ancestor` FAIL builds it (milestone 1, wave 4): it changes 0.4.0's `session_process` in `bin/factory-briefing`. Confirm, or rule that a FAIL stops the build at milestone 1.
2. **`.gitignore`'s `runs/reserve.json*` is unconditional** (R180, as 6.4's step 6 says), though spec 11 lists `.gitignore` under the reserve's code "if Q34(a) passed". One of the two should change.
3. **The grant-file row** (round 1's B-m2) still holds Task 7 for the owner's ruling if Q33's "don't ask again" file isn't one (c) can parse.
4. **A second `PreToolUse` hook passes only when both `pre-tool-use-allow` and `pre-tool-use-defer` are held** (R178): the planner's reading of `APPROVERS_HELD`, since one hook may answer either way.
5. **A start off Claude reads and writes nothing of the reserve** (R182), so the briefing's line keeps the last Claude start's verdict, and a Copilot-only factory never runs `claude`; a run's end still writes its engine's exclusion, whatever the engine. Confirm against 6.4's "at each start, what the start found".
6. **Start latency.** A Claude start under `auto` adds two `claude auth status` calls (up to 60 seconds each) beside `workerLoggedIn`'s, and at most one 60-second reading run. No README line says so; the controller may add one to Task 35. `shared` and `separate` skip the two calls.
7. **`classify` and the strict reader.** Spec 11 has `classify` and the line reader share one reader; Task 38 shares `rateLimitInfo(e)` only, and `classify` keeps its own `rejected` test, so a `stopped-limit` end is 0.4.0's exactly. The strict status set is `readRateLimit`'s alone.
8. **10.1 #21's tests sit in new files** (R167), not `test/config.test.ts`, which runs unchanged.
9. **R148's `api-auth-methods` line** isn't in spec 8.5's record list: it is how Task 38 pins `API_AUTH_METHODS`. The list stays `[]` unless Q34's `method` part passed, so the coordinator's-side exception is coded and tested through the seam but inert as shipped (R176).
10. **Task 8 relies on T24.** If the branch's `bin/factory-bash-check` starts node outside a workspace, Task 8's every-hook test fails and the controller stops and asks the owner (R166).
11. **Task 26 has no `Depends on:` line for 11a** (R175): milestone order covers it.

## Revision log (round 3)

Round 3 answers the owner's addition, the pace defaults (spec 5.7), and the controller's rulings 1 to 11 on revision 2 (spec section 14). The spec is amended with it: 5.7's five defaults, each with its stricter setting, and its keys; S68 to S70; 10.1 #21's kept verdict and #22; Known residual 23; calls 59 to 65.

- **The pace defaults:** the Goal and Architecture lines; Global Constraints' pace bullet (the classes, the not-required lines, `Truth edits:`, `needs-ruling`), the four keys' `bad-value` and `show` lines, S68 to S70, anti-goals 1 to 17, and the builder's truth edits.
- **Task 41** (new; milestone 1, wave 4): the four keys, the strictest value among the layers winning (R184).
- **Task 42** (new; milestone 1, wave 5): the path classes in code, and no security review for a range of docs and tests only (R185, R186, R190).
- **Tasks 12 and 13:** the not-required line in `factory-bar show --work` and on a landing's success; 10.1 #7's docs-and-tests cases.
- **Tasks 32 to 35:** the pace prose (rulings at once, truth edits, owner steps early, the eager start, docs and tests, instruction files as code) in the skill, the references (0.4.0's `parallel.md` included), the roles, the plan template, the README, the CHANGELOG and the defaults' prose; Task 33 is now security (S70).
- **Ruling 3:** milestone 0's gate asks for the grant-file ruling and the trial's set-up before Task 1, the Claude probes once Task 1 merges, and the Copilot probes once Task 2 does (R188).
- **Ruling 6** (the verdict kept): R189; Task 39's `ReserveFile.account` and its tests; Task 35's cost line; R182 points to it.
- **Ruling 11** (every dependency stated): R183; 22 `Depends on:` lines gain a task; R175 drops its milestone-order note; the file table gains `src/land/cli.ts`, `parallel.md` and `roles/*.md`.
- **The waves,** recomputed from the lines: milestone 1 six (Tasks 12 and 13 last), milestone 2 four, milestone 3 eight (Tasks 21 and 24 first, Task 28 still last).
- **This build's pace** (R188): it runs at the defaults; every security task keeps its Fable review, `defaults/factory.md` counted as code. The eager start is prose (R187).
- Review Focus 12 to 17; the Weights of Tasks 13 and 32 to 34, and rows for 41 and 42; the File structure's rows; the Self-review; the coverage map.
- The spec's 10.1 #21: at `shared` or `separate` from the owner's key, nothing is compared and no verdict kept (R182's order).

### For the controller

Settled: 1 by R187 as is; 2 as is; 3 by revision 4 (review C, M1: `defaults/**` and `factory.md` are code by the classes, R185, R188); 4 by R184; 5 by R190.

1. **A check for dependencies the graph can't see** is 0.4.0's `factory-plan` (spec 13); this plan builds none (R187). Rule whether 0.4.0 is amended, or it waits for 0.6.0.
2. **Task 33 edits 0.4.0's `references/parallel.md`,** a file of another release, as Task 37 edits its briefing. Confirm.
3. **`defaults/factory.md` is a doc by 5.7's classes** (`*.md`), yet it sets every coordinator's defaults; this build counts it as code (R188, Known residual 23). Rule whether the spec classes it as code, or leaves it to `security.prompt-files`.
4. **A bad `security.prompt-files` line requires every review** (R184): the plan's fail-closed reading for a key with no strict value. Confirm.
5. **A range with no merged builder run keeps its security review** (R190), so a milestone no run named is never lifted. Confirm.

## Revision log (round 4)

Round 4 answers review C (binding; NOT-SOUND: A1, M1 to M4, m1 to m3) and the controller's rulings on M4, m2 and m3 (amendment T1). The spec is amended with it, a seventh time (its Status line; section 14, "Plan review C").

- **A1** (doc and test names on code): R185 rewritten. Docs and tests are decided by file type as well as name and place. Docs are `.md`, `.markdown`, `.rst` and `.adoc` at any depth, `.txt` at the top level or under `docs/`, a top-level `README`, `CHANGELOG` or `LICENSE` with no extension, and raster images under `docs/`; every other file under `docs/` is code. Tests are a `TEST_TYPES` file under a top-level `test/`, `tests/` or `spec/`, `src/test/` or `__tests__/`, or named `*.test.<type>` or `*_test.go`. Neither is ever `100755`. R185's "if wrong" corrected; R186 notes where it now matters; Global Constraints' pace bullet; Task 42's cases and `TEST_TYPES`; Review Focus 12; the spec's 5.7 item 5, S68, T31, 10.1 #22 and Known residual 23 (`docs/conf.py` dropped; docs builds, shipped tests, served docs and `@path` imports named).
- **M1** (ruling 3 in the text): `defaults` as a folder part and `factory.md` at any depth are instruction files (R185, Global Constraints, Task 42, spec 5.7, S68, 10.1 #22); R188's exception removed, `trial/**` counted as code for this build; round 3's For the controller marked settled.
- **M2** (other agents' instruction files): `CLAUDE.local.md` and `GEMINI.md` at any depth; `skills`, `roles`, `templates`, `prompts`, `agents`, `commands`, `rules`, `hooks`, `output-styles`, `plugins` and `defaults` as any folder part; Task 42's six new cases; the spec's section 9 line; Known residual 23 names `@path` imports.
- **M3** (submodules a config hides; empty runs and commits): R192. `--ignore-submodules=none` in `changedPaths`, Task 11b's `diff-tree` (now `--raw`, modes read) and the survey and None lanes' range; a run that lists no path is code; a coordinator commit with no path or a mode other than a file's is uncovered; tests in Tasks 42 and 11b (`.gitmodules` `ignore = all`, a temp `HOME`'s `diff.ignoreSubmodules`, `--allow-empty`); Review Focus 14; the spec's 5.1.3, 5.7, S68, 8.3 #13, `factory-bar show`, 10.1 #7 and section 11.
- **M4** (Q34 `reading`, the controller's ruling): R193. `five_hour` rises and `seven_day` is not lower between the reading runs, `not run: rise` on a changed `resetsAt`, and the owner's answers say both figures agree with `/usage` within 2 points (FAIL `agree`); `q34Record.rise`; R148's `reading-rise` line; Task 1's five tests; milestone 0's run line; the spec's 8.5 Q34 row and 5.6.7.
- **m1** (the range's ancestry): R191; Task 42's Step 3 and its `true` test; the S43 line here; the spec's 5.7 item 5, S43 and 10.1 #7.
- **m2** (the probes' copies, the controller's ruling): R194. A `0700` `mkdtemp` copies folder outside `--out` and the repo, never printed, deleted after the restore is verified; `~/.claude/settings.local.json` copied too; `q33-report`'s leftover check; the modes named, the non-default ones only in the temp workspace or the session's switch; `q34-account` refuses while a factory run is live and rewrites and compares only the compared fields; milestone 0's gate schedules it.
- **m3** (the same account, the controller's ruling): R195; Task 1's `account` clause and its test; the spec's 8.5 Q34 (b).
- **The rest.** The Spec line; the coverage map's rows for 5.7, S43, S68, 8.5 Q34, 10.1 #7 and #22, Known residual 23 and review C.

### For the controller

Settled: 1 by ruling 1, narrowed by review D's D1 (R185); 2 and 3 as is; 4 as is, its match widened by review D's d1 (R194); 5 by amendment T1, extended to R193 to R195.

1. **Tests count only in fixed places** (R185): a monorepo's `packages/a/test/`, a `src/testing/` folder, fixtures, snapshots and yaml or json test inputs are code, so their ranges keep the security review. Confirm, or name a key for the project's own test globs (not planned).
2. **`*_test.*` is narrowed to `*_test.go`** (R185), since `ab_test.py` may be product code, and `.txt` is a doc only at the top level or under `docs/` (the review's optional point taken). Confirm.
3. **`q33-report`'s leftover check counts a `factory-` rule or a `sandbox` key only when its copy didn't hold one** (R194), so an owner's own settings never make it 65 for good; T1 says "still holds". Confirm.
4. **`q34-account`'s live-run check reads the process table** (a `factory-run` process, or a command holding `.factory-input/`; R194), machine-wide, not any workspace's records. Confirm.
5. **Task 1 is being built under T1:** its brief and this plan's Task 1 (R193 to R195) should match; the plan adds a `not run: agree` with no answer, the `reading-rise` line's form, `~/.claude/settings.local.json` among the copies, and a `.claude.json` changed elsewhere not refused.

## Revision log (round 5)

Round 5 answers review D (binding; NOT-SOUND: D1 to D4, d1 to d4) and the controller's rulings on round 4's list (tests at any depth, ruling 1; 2 to 4 confirmed; T1 extended to R193 to R195). The spec is amended with it, an eighth time (its Status line; section 14, "Plan review D").

- **D1** (ruling 1 at any depth takes product code as tests): R185 (5) narrowed, as the review's question 4 asked. Today's places stay; below the top level, a `TEST_TYPES` file under a `test`, `tests` or `spec` folder is a test only with a test runner's name (`*.test.*`, `*.spec.*`, `*_test.*`, `*_spec.*`, `test_*.*`, or `*Test.*` and `*Tests.*` in the path's own case) and no `main` folder before it. `django/test/client.py`, `src/spec/unit.ts`, a Rails controller under `test/` and Spring's `spring-test/src/main/…Tests.java` are code; `packages/a/tests/test_x.py` and `services/b/src/test/java/a/ATest.java` are tests. Global Constraints' pace bullet; Task 42's cases; Review Focus 12; the spec's 5.7 item 5, S68, T31, 10.1 #22, "Not taken" and Known residual 23 (a product file named like a test).
- **D2** (letters the file system folds): R185 (1). A path holding any character outside printable ASCII is code, so `ſkills/x/SKILL.md` and `agentſ.md` can't pass as docs on macOS's APFS; `docs/naïve.md` keeps its review. Global Constraints; Task 42's cases; Review Focus 12; the spec's 5.7 item 5, S68, T31, 8.3 #13, 10.1 #22 and "Not taken".
- **D3** (pip files by other names): R186. A `.txt` with `requirements` or `constraints` in any part of its path is code at any depth (`dev-requirements.txt`, `upper-constraints.txt`, `docs/rtd-requirements.txt`, `docs/requirements/rtd.txt`); another name is Known residual 23's. Global Constraints; Task 42's cases; Review Focus 12; the spec's 5.7 item 5, 10.1 #22 and "Not taken".
- **D4** (replace refs): R192. `pinnedGit` pins `core.useReplaceRefs=false` (Task 11a, which now modifies `src/lib/pinned-git.ts` and runs `npm test`), so `changedPaths`, S43's ancestry and Task 11b's `diff-tree` read the real commits `factory-land` lands; tests in Tasks 11a, 11b and 42; Global Constraints; Review Focus 14; the File structure and the file table; the spec's 5.7 item 5, S43, S68, T31, 8.3 #13, 10.1 #7 and section 11.
- **d1** (`ps` shows `node …/src/run/cli.ts`): R194. `q34-account`'s live-run check matches a command holding `/src/run/cli.ts` too, and Task 1 tests it.
- **d2** (`readme-gen` as a doc): R185 (4). An extensionless top-level doc is one of `README`, `CHANGELOG`, `LICENSE`, `LICENCE`, `COPYING` and `NOTICE` whole, or `LICENSE-` or `LICENCE-` and one word of capitals and digits; `readme-gen`, `license-check` and `changelog-update` are code. Global Constraints; Task 42's cases; the spec's 5.7 item 5 and 10.1 #22.
- **d3** (an instruction file that is a link): R196, new. `instructionLinks` reads the trees at a docs-and-tests range's two ends; a link target, and everything under it, is code, and a link the bar can't follow keeps the review. Task 42's Produces, cases and Step 3; the File structure; Review Focus 12; the spec's 5.7 item 5, S68, T31, 8.3 #13, section 11, 10.1 #7 and #22, and Known residual 23.
- **d4** (Task 1's paths are tests and a doc): R188. A task marked security keeps its Fable review whatever its paths' classes, and `test/probes/**` counts as code for this build beside `trial/**`; the spec's Known residual 23 names a test script run against real accounts.
- **The rest.** The Spec line; Global Constraints' S43 and S68 lines; round 4's For the controller marked settled; the coverage map's rows for 5.7 item 5, 8.5, S43, S68, 10.1 #7 and #22, and review D.

### For the controller

1. **Task 1 is being built under T1:** add d1's match (a command holding `/src/run/cli.ts`) and its test to T1's brief (R194).
2. **d3 is taken in code** (R196, Task 42's `instructionLinks`), not only named in Known residual 23. Confirm, or rule Known residual 23 alone (Task 42 then drops `instructionLinks` and its cases).
3. **d2's "SPDX-style word"** is read as one word of capitals and digits in the path's own case, so `LICENSE-MIT` is a doc and `license-check` code, but `LICENSE-CHECK` would be a doc. Confirm.
4. **d4 takes both of the review's options:** a security task keeps its review whatever its paths, and `test/probes/**` counts as code for this build (R188). Confirm.
5. **R185 reads two things in the path's own case** (the `LICENSE-` word, and `*Test.*`/`*Tests.*` below the top level) beside 5.7's "in any letter case", which (1) keeps safe by making every classified path ASCII; a lowercased `*test.*` would take `latest.ts` and `conftest.py` as tests. Confirm.

## Spec coverage map

| Spec item | Task(s) |
|---|---|
| 2, goals 1–12 | #1: 4–13 (11a, 11b); #2: 6, 7, 12; #3: 11a, 13, 33, 34; #4: 14–17; #5: 16; #6: 19, 32; #7: 18, 32; #8: not planned (0.6.0); #9: 21–27; #10: 28; #11: 38, 39, 40 (conditional: Q34); #12: 41, 42, 32–35 |
| 2, anti-goals 1–18 | #1: 4, 30, 35; #2: 4; #3: 4, 9; #4: 5, 30; #5: 13; #6: 11a, 13, 33, 34; #7: 11a, 33; #8: 32, 33, prose only; #9: 16, 31, 33, 34; #10: 32, prose only; #11: 4; #12: 6, 12, 17; #13: 7, 8, 37; #14: 22, 23; #15: 28; #16: 38, 39 (conditional: Q34); #17: 41, 42, 12, 13, 32–35; #18: not planned (0.6.0); each named in the CHANGELOG: 35 |
| 5.1.1 The standard | 34 (the role files), 32, 33 (`quality-bar.md`, the same bytes) |
| 5.1.2 The floor | 4, 9 |
| 5.1.3 The lanes and their checks | 10, 11a, 11b, 12, 13; a range of docs and tests only, 42; the light lane's steps 33, 34 |
| 5.1.4 Waivers lower; nothing else does | 5, 6, 20; 32 |
| 5.1.5 Severities, gates and triage | 32, 33, 34, prose only |
| 5.1.6 Every shortcut and default | 4 (shapes, stages, `review-designs`), 10, 11a (the survey), 30, 35 (the defaults' prose) |
| 5.1.7 UX in the lifecycle | 34 (the architect's template, the checker, the reviewers, the scenario writer), 32 |
| 5.2 Waivers | 6, 9, 12, 20 |
| 5.3.1 The stores | 3, 14 |
| 5.3.2 An entry | 14 |
| 5.3.3 The four kinds | 14, 16 |
| 5.3.4 Sources and trust | 14, 17, 31 |
| 5.3.5 Clearance | 15, 17, 18 |
| 5.3.6 Rendering into briefs | 16, 18 |
| 5.3.7 Lessons and the measure | 14, 19, 32 |
| 5.3.8 What folds in | 17, 31, 32 (auto-memory, call 12, prose only) |
| 5.3.9 What memory can't do | 18, 32 |
| 5.4 The owner gate | 1 (Q33's `hook`, `chain`, `chain-fallback`, `lease-ancestor`, the `other-approvers` record, the matcher, the hosts), 3 (the rules), 7 (the four approvers and `APPROVERS_HELD`, the coordinator's own session and `--settings`, hook or not), 8, 12, 17; 37 (the lease from the Claude Code ancestor, conditional); what the gate can't read, and the hosts, 35 |
| 5.5 Capabilities | not planned (0.6.0's design) |
| 5.6.1 What watches a run | 23, 32 |
| 5.6.2 Silence | 21, 22, 23, 24; the hung call's stop, 32 (call 49) |
| 5.6.3 Budget | 21, 25, 26 |
| 5.6.4 Steering | 28 (conditional: Q31); the pin, 24 |
| 5.6.5 Stop and continue | 27; "commit before a long command", 34 |
| 5.6.6 Signals for the memory | 29, 32 |
| 5.6.7 The coordinator's reserve | conditional on Q34 `reading` (R176): 1 (Q34), 38 (the keys, the shared subscription, the strict reader), 39 (the line, the four tests, the reading, the move, `usage-reserved`, `runs/reserve.json`, the dry run), 40 (the briefing's line, the moved counts); 30 (`.gitignore`, unconditional, R180; the owner note); 32, 33 (the coordinator's rules); 35 (README, CHANGELOG, the defaults' prose) |
| 5.7 item 1, rulings at once | 32 (quality-bar.md), 33 (milestones.md, small-work.md), 34 (`needs-ruling` in the reviewers' roles); this build, R188 |
| 5.7 item 2, truth-keeping edits | 41 (`builders.truth-edits`), 34 (builder.md, task-reviewer.md), 33 (briefs.md); this build, Global Constraints |
| 5.7 item 3, owner steps early | 32 (SKILL.md's "While runs go"); this build, milestone 0's gate (R188) |
| 5.7 item 4, the eager start | 41 (`parallel.start`), 32 (SKILL.md), 33 (milestones.md, parallel.md), 34 (architect.md and the plan template: every dependency); no code (R187); this plan's `Depends on:` lines (R183) |
| 5.7 item 5, docs and tests at the bar | 42 (the classes by type, name and place, R185, R186; the nested test rule, paths outside ASCII and the extensionless docs' names, review D; the targets of instruction links, R196; the lift; the ancestry, R191; `--ignore-submodules=none` and a run with no path, R192), 11a (replace refs off, `src/lib/pinned-git.ts`, R192), 11b (the coordinator's commits and the range, R192), 41 (`security.review-docs-and-tests`, `security.prompt-files`), 12, 13 (the not-required line), 32, 33 |
| 5.7 the keys | 41 (R184) |
| 6.1 The keys | 4, 14, 22, 25, 38, 41 |
| 6.2 Validation rows | 4, 5, 14, 22, 25, 38 (`reserve-outside-profile`), 41 (the pace keys' `bad-value`) |
| 6.3 `factory-config show` | 4, 25, 38, 41 (`; the strictest of …`) |
| 6.4 `factory-bar` | 12; the not-required line, 42 |
| 6.4 `factory-memory` | 14, 15, 16, 17 |
| 6.4 `factory-land` | 13; the not-required line, 42 |
| 6.4 `factory-run` | 9, 22, 24, 26, 27, 39 (the reserve, `usage-reserved`, the dry run's `reserve:`), 28 |
| 6.4 `factory-briefing` | 20, 23, 37 (the lease), 40 (the reserve's line) |
| 6.4 `factory-metrics` | 19, 29 (`—`, R181), 40 (the moved counts), 28 (the steer counts) |
| 6.4 The guard and preflight | 18 |
| 6.4 `factory-init` | 3 |
| 6.4 Migration 0003 | 30 (steps 1–3, 5–7; `—` in step 5, `runs/reserve.json*` in step 6, the reserve's owner note), 31 (step 4) |
| 7.1 The full lane | 11a, 11b, 13; 32, 33, prose only |
| 7.2 The light lane | 11a, 11b, 13, 33, 34 |
| 7.3 A waiver | 12, 32 |
| 7.4 A brief's memory section | 16, 33 |
| 7.5 The retrospective and the measure | 19, 29, 32 |
| 7.6 A fact | 14, 32 |
| 7.7 An owner's entry, shared | 17, 32 |
| 7.8 Concurrency | 6, 14, 17 (the locks), 39 (the reading run outside the runs' lock, the write under it), 28 (the wait outside the lock) |
| 7.9 Supervision | 23, 24, 26, 27, 32; step 5's move, 39 |
| 7.10 Cost | 35 (the README and CHANGELOG; the reading runs at Q34's recorded usage; the account check at most once per 10 minutes, R189, kept by 39), prose only |
| 8.1 What doesn't change | no code change |
| 8.2 Threats | through the S-rulings below |
| 8.3 #1 No standing compromise | 4, 5 |
| 8.3 #2 The landing checks the bar | 10, 11a, 11b, 13 |
| 8.3 #3 The only way below the floor | 6, 12 |
| 8.3 #4 The owner gate | 7, 8, 37 |
| 8.3 #5 Protected folders | 3 |
| 8.3 #6 The light lane's security review | 11a |
| 8.3 #7 Memory | 14, 17, 18 |
| 8.3 #8 Clearance | 15, 18 |
| 8.3 #9 Supervision | 22, 23, 24, 25, 26 |
| 8.3 #10 Steering | 28 |
| 8.3 #11 A continue | 27 |
| 8.3 #12 The reserve | 38, 39, 40 (conditional: Q34) |
| 8.3 #13 The docs-and-tests rule | 42, 41 (`security.prompt-files`), 13 |
| 8.3 prose-only controls | 32, 33, 34, prose only |
| 8.4 The memory's safety rules | 14 (source, append-only, retire), 15 (clearance), 16 (framing, freshness), 17 (shared store), 18 (never grants) |
| 8.5 Probes | 1 (Q30–Q34), 2 (C21, C22) (a part whose evidence is absent fails, `not run: …`, R147); Q34's `reading` rise and `/usage` agreement, R193; the probes' copies, R194 (the live-run match holding `/src/run/cli.ts`, review D, d1); the same account, R195; the gate after milestone 0, seven probes (`q34-account` when no run is live); the constants, 21 (28 for `steerable`, 7 for `APPROVERS_HELD`, 38 for Q34's) |
| S40 | 4, 9, 30 |
| S41 | 6, 9, 12; 32 |
| S42 | 10, 11a, 11b, 13 |
| S43 | 11a (ancestry read with replace refs off, R192), 13, 42 (the heads of runs that changed code; every head at `true`, R191) |
| S44 | 32, 33, prose only |
| S45 | 14 |
| S46 | 17, 31; 32 |
| S47 | 18 (the readers' list) |
| S48 | 15, 18, 31 |
| S49 | 14, 16; 32 |
| S50 | 16, 18; 34 (`_common.md`) |
| S56 | 23, 24; 32 |
| S57 | 25, 26; 32 |
| S58 | 28; 32 |
| S59 | 28; 32 |
| S60 | 27 |
| S61 | 29 |
| S62 | 1, 3, 7, 8, 12, 17, 37; 32 (no `sh` block holds a gated command) |
| S63 | 5, 30, 34 |
| S64 | 3, 6, 10, 14 |
| S65 | 39 (only the runner writes `runs/reserve.json`, from a top-level event through the strict reader; exclusions from final records), 38 (the reader), 40 (the briefing's strict patterns) |
| S66 | 38 |
| S67 | 38 (`reserve-outside-profile`), 39 (new runs only, never below the floor); 32 (prose) |
| S68 | 42 (the classes, fail closed, by type as well as name, R185; the nested test rule and paths outside ASCII, review D; the pip files, R186; instruction links, R196; `--ignore-submodules=none`, a run with no path, R192), 11a (replace refs off, R192), 11b (R192), 41 (`security.prompt-files`), 12, 13; 32, 33 (prose) |
| S69 | 34 (builder.md, task-reviewer.md), 33 (briefs.md), 41 (`refuse`); this build, Global Constraints |
| S70 | 32, 33 (SKILL.md, milestones.md, parallel.md), 34 (every dependency); prose (R187) |
| T31, T32 | through S68 (42) and S69, S70 (32 to 34) |
| 9 The coordinator's skill | 32 (the three references, SKILL.md, learning.md; the reserve's lines if built; the pace lines), 33 (the other references, parallel.md included; runs.md's reserve lines if built; the pace lines), 34 (the roles, the templates; the pace lines) |
| 10.1 #1 The floor | 4 (`test/floor.test.ts`; the shape and stage tests of `test/config.test.ts`) |
| 10.1 #2 Role copies and additions | 5 (`test/role-additions.test.ts`), 20 (the briefing) |
| 10.1 #3 `below-bar` | 9 (`test/below-bar.test.ts`) |
| 10.1 #4 Waivers and `factory-bar` | 6 (`test/waivers.test.ts`), 12 (`test/bar.test.ts`) |
| 10.1 #5 The owner gate | 7 (`test/owner-gate.test.ts`), 37 (the lease's process, `test/briefing.test.ts`), 8 (`test/gate-hook.test.ts`, `test/plugin.test.ts`'s no-node hook tests), 3 (the rules); the token through the real tools, 12, 17 (if Task 8 was built) |
| 10.1 #6 `lstat` | 3 (`test/no-link.test.ts`), and each reader's own file (R160) |
| 10.1 #7 The landing's bar | 10 (`test/bar-lane.test.ts`), 11a (`test/bar-required.test.ts`), 11b (`test/bar-commits.test.ts`), 13 (`test/land-bar.test.ts`; the bar's place among the refusals, `test/land.test.ts`); docs and tests, 42 (`test/bar-required.test.ts`; the ancestry at `true`, R191; a run with no path and a hidden submodule, R192; a replaced head and instruction links, R192, R196), 11a (`test/bar-required.test.ts`: a replaced base, R192), 11b (`test/bar-commits.test.ts`: a gitlink or an empty coordinator commit, R192; a replaced coordinator commit), 13 (`test/land-bar.test.ts`) |
| 10.1 #8 The memory tool | 14 (`test/memory.test.ts`), 17 |
| 10.1 #9 Clearance | 15 |
| 10.1 #10 Rendering | 16 |
| 10.1 #11, #12 The guard, preflight, never grants | 18 (`test/memory-grants.test.ts`, `test/preflight.test.ts`) |
| 10.1 #13 `lessons applied`, the briefing | 19 (`—`, R181), 20 |
| 10.1 #14 Silence | 22 (`test/stall.test.ts`), 23 (`test/briefing.test.ts`), 24 (`test/peek.test.ts`) |
| 10.1 #15 The budget | 21 (`test/meter.test.ts`), 25 (`test/budget-config.test.ts`), 26 (`test/budget.test.ts`) |
| 10.1 #16 `--continues` | 27 (`test/continues.test.ts`) |
| 10.1 #17 Steering | 28 (`test/steer.test.ts`); the usage-error pin, 24 (R161) |
| 10.1 #18 `--supervision` | 29 (`test/supervision-metrics.test.ts`) |
| 10.1 #19 Migration 0003 | 30, 31 (`test/upgrade-0003.test.ts`) |
| 10.1 #20 The skill, roles and templates | 32, 33 (`test/skill-bar.test.ts`, `test/skills.test.ts`; the reserve's lines if built; the pace lines), 34 (`test/roles.test.ts`, `test/templates.test.ts`, `test/init.test.ts`; the pace lines) |
| 10.1 #21 The reserve | conditional: Q34; 38 (the keys, `test/reserve-config.test.ts`; the account and the reader, `test/reserve-account.test.ts`; the constants, `test/probe-constants.test.ts`), 39 (`test/reserve.test.ts`), 40 (`test/briefing.test.ts`, `test/supervision-metrics.test.ts`); the verdict kept, 39 (R189); `test/config.test.ts` runs unchanged (R167) |
| 10.1 #22 The pace defaults | 41 (`test/pace-config.test.ts`), 42 (`test/bar-paths.test.ts`, every named class case, R185, R186, review D's included; `instructionLinks`, R196; `test/bar-required.test.ts`), 12, 13 (the not-required line), 32 to 34 (the prose, test 20's lines) |
| 10.2 The build's milestones | the plan's Milestones 0–6 (Q34 in milestone 0, the reserve in milestone 3); no test |
| 10.3 #1 Tests pass | every task's Step 4; the controller's `npm test` after each merge |
| 10.3 #2 0.4.0's path but for the anti-goals | Global Constraints; `test/claude-path.test.ts` unchanged; 35 |
| 10.3 #3 Each ruling and must-have tested | this map |
| 10.3 #4 The probes, and constants no more than passed | 1, 2, 21, 28, 38 (`test/probe-constants.test.ts`), 7 (`APPROVERS_HELD`, `test/owner-gate.test.ts`) |
| 10.3 #5 The docs and the five fields | 35, 36 |
| 10.3 #6, 10.4 The trial | the owner's; not a task |
| 11 Docs and release | 35 (README, CHANGELOG, defaults' prose, design.md), 36 (the version); the code's paragraphs, by their tasks above |
| Calls 1, 22 | 4, 30 |
| Call 2 | 10, 11a, 11b, 13 |
| Calls 3, 4 | 32, 34, prose only (4's `## User experience` template: 34, tested) |
| Calls 5, 6 | 6, 12 (6: `task-review` never an item) |
| Call 7 | 3, 14, 30 |
| Call 8 | 14, 17 |
| Call 9 | 15 |
| Call 10 | 16, 18 |
| Call 11 | 14 (`--from`, `--measure`), 32 (what counts as a pattern, prose only) |
| Call 12 | 32 ("Your memory"), prose only |
| Call 13 | 7, 8, 12 |
| Calls 18, 19 | the plan's shape; 19: capabilities not planned |
| Call 20 | 13 |
| Call 21 | 11a, 33 |
| Call 25 | 14, 17 |
| Call 26 | 10, 11a |
| Call 27 | 14 |
| Call 28 | 31 |
| Call 30 | 20 (the briefing reads no store), 32 (`due` at session start) |
| Call 31 | 21, 23, 24 |
| Call 32 | 22; 32 (the check-in) |
| Calls 33–36 | 28 |
| Call 37 | 25 |
| Call 38 | 21 |
| Call 39 | 26 |
| Call 40 | 27 |
| Call 41 | 29 |
| Call 42 | 1, 2 (seven probes, Q34 included); the gate after milestone 0 |
| Call 43 | 23 |
| Call 44 | 7, 37, 12, 17 |
| Call 45 | 5, 30 |
| Call 46 | 28, 34 |
| Call 47 | 17, 31 |
| Call 48 | 11a, 13 |
| Call 49 | 32, prose only |
| Call 50 | 10 |
| Call 51 | 38 |
| Call 52 | 39 (the four tests, the exclusions); 32 (the second `engine-login-failed`) |
| Call 53 | 38 (the key, the statuses), 39 (the line) |
| Call 54 | 39 (the reading, `runs/reserve.json`), 38 (the reader) |
| Call 55 | 39 (new runs only, `usage-reserved`); 32, 33 (the restarts, the moved timeout) |
| Call 56 | 39 (the dry run), 40 (the briefing, the moved counts); 32 (the coordinator's rules) |
| Call 57 | 1 (Q34), 38 (its constants) |
| Call 58 | 38, 39, 40 (S65 to S67) |
| Call 59 | 32, 33, 34 (`needs-ruling`); R188 |
| Call 60 | 41, 34, 33 (`Truth edits:`); Global Constraints |
| Call 61 | 32; milestone 0's gate (R188) |
| Call 62 | 41, 32, 33, 34; R183, R187 |
| Call 63 | 42, 12, 13; 32, 33 |
| Call 64 | 41 (R184) |
| Call 65 | as S68 to S70 above |
| 12 Known residuals | a README line each, 35 (but 4, already in "Network access"); 2 also 7 (the approvers it names); 16 to 22 only if the reserve was built; 23 always, with `security.prompt-files` (41) |
| Calls 14–17, 23, 24, 29 | withdrawn by the spec; nothing planned |
| Controller ruling B-M1 (other approvers) | 1 (the `other-approvers` record), 7 (the four refused, `APPROVERS_HELD`), 35 (the README) |
| Controller ruling B-m3 (the coordinator's own session) | 7 ((b) hook or not, R179), 35 |
| Controller ruling A-Minor-13 (the filler `—`) | 19, 29, 30 (R181) |
| Review 4, M1 (only `rejected` past by status) | 38 (`RATE_LIMIT_STATUSES`, `readRateLimit`), 39 (the line) |
| Review 4, M2 (an engine spent or refused) | 39 (test 4's exclusions), 32, 33 (the restarts) |
| Review 4, M3 (fields a worker can rewrite) | 1 (Q34 `account`), 38 (`ACCOUNT_FIELDS_UNWRITABLE`) |
| Review 4, m1 (the buffer's four cases; a worker's reading as it arrives) | 39 (at most once a minute, the last at the end), 35 |
| Review 4, m2 (no reading run past the line) | 39; 1 (`utilization-falls`, the reading run's usage); 35 (7.10) |
| Review 4, m3 (an unknown reading) | 39 (written with its time, 10 minutes held), 35 (Known residual 16) |
| Review 4, m4 (Known residual 20's four ways) | 39 (each failed test by key and source), 32 (learning.md's budget line), 35 |
| Review 4, m5 (a coordinator not on a subscription; per-model windows) | 1 (Q34 `method`), 38 (`API_AUTH_METHODS`), 35 (Known residual 22) |
| Review 4, m6 (a second Claude account always or never) | 35 |
| Review 4, m7 (what the last start found; `off`) | 39 (the start's write), 40 (the line gone at `off`, `separate`) |
| Review 4, m8 (`stale` in the dry run) | 39 |
| Review 4, m9 (the trial; `budget: none`; the Fable note) | 39; the trial is the owner's |
| Review 4, m10 (approvers after the hook) | 1, 7 (`APPROVERS_HELD`, R178) |
| Review 4, m11 ("Q33's hook part") | 1, the gate's rows, 8 (R148) |
| Review 4, m12 (two refusals hook or not) | 7 (R179) |
| Review 4, m13 (the sandbox key's default) | 1 (recorded), 7 (fail-closed) |
| Review 4, m14 (the matcher; the hosts) | 1 (`matcher`, hosts), 7 (`matcherCoversBash`, R178), 35 (the hosts) |
| Review 5, N1 (`none`, missing or unlisted is `unknown`) | 1 (Q34 `method`), 38 (`sharesCoordinator`) |
| Review 5, n1 (test 4's floor; the restart cap; what clears) | 39 (the exclusions), 32 (once per task) |
| Review 5, n2 (a Copilot `timeout` at its limit) | 32, 33 (the moved timeout to the owner), 35 (Known residual 21) |
| Review 5, n3 (`login-failed`, 10 minutes) | 39, 40 |
| Review 5, n4 (runs.md and supervision.md agree) | 33 (runs.md's three exceptions), 32 (the check-in's clause) |
| Review 5, n5 (the strict reader's three statuses) | 1, 38 (`RATE_LIMIT_STATUSES`) |
| Review 5, n6 (the lease names the Claude Code ancestor) | 1 (`lease-ancestor`), 37 (if it failed) |
| Review 5, n7 (`--take-lease`) | 7 (the message), 32 (only at the owner's word), 35 (Known residual 2) |
| Review 5, n8 (`--settings` on hosts; only on Claude Code) | 1 (hosts), 7 (R179), 35 |
| Review 5, n9 (the key and source, never the value) | 39 (`runs/reserve.json`, the dry run), 40 (the briefing) |
| Review 5, n10 (`stale`'s example under the line) | 39 |
| Review 5, n11 (declined) | nothing: `APPROVERS_HELD` isn't tied to a version (7) |
| Review 6, p1 (`claude.ai` goes on to the compare) | 38 |
| Review 6, p2 (no cloud value in `API_AUTH_METHODS`) | 1 (recorded for the README, never listed), 38 (its pin), 35 |
| Review 6, p3 (the `gate-wrapped` message) | 7 |
| Review 6, p4 (the second `engine-login-failed`) | 32 |
| Review 6, p5 (no Claude Code test and a lease naming a helper) | 1 (`chain-fallback`), the gate (R158): a milestone-1 stop |
| Review 6, p6 (four wording points) | 32 (the check-in's "or that moved"), 39 (an exclusion only from four ends); the rest the design's text |
| 14, Owner's addition, pace | 5.7's rows above: 41, 42, 12, 13, 32 to 35; this build's pace, R188 |
| 14, Controller rulings on the plan's second revision, 1–11 | 1 Task 37 (as planned); 2 R180, 30; 3 milestone 0's gate (asked at once); 4 R178, 7; 5 R182, 39; 6 R189, 39, 35; 7 38; 8 R167; 9 R148, 38; 10 R166, 8; 11 R183, every `Depends on:` line, the waves |
| 14, Plan review C (A1, M1 to M4, m1 to m3; the controller's rulings on M4, m2, m3) | A1, M1, M2: 42 (R185, R186; the class cases), R188, Global Constraints, Review Focus 12; M3: 42, 11b (R192), Review Focus 14; M4: 1 (R193), R148; m1: 42 (R191); m2: 1, milestone 0's gate (R194); m3: 1 (R195); 23 (Known residual), 35 |
| 14, Plan review D (D1 to D4, d1 to d4; the controller's rulings on round 4's list) | D1: 42 (R185 (5)), Global Constraints, Review Focus 12; D2: 42 (R185 (1)); D3: 42 (R186); D4: 11a (`src/lib/pinned-git.ts`, R192), 11b, 42, Review Focus 14; d1: 1 (R194); d2: 42 (R185 (4)); d3: 42 (R196); d4: R188; 23 (Known residual), 35 |
