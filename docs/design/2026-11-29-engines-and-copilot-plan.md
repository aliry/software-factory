# Engines and Copilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the part of a run that starts the worker's CLI and reads what it left pluggable, as one engine module per CLI chosen per role, move Claude Code into it unchanged, add the Fable rule on every engine, and add GitHub Copilot CLI as the second engine behind a probe gate, released as 0.3.0 and ready for the owner's trial.

**Architecture:**
- `src/engines/` holds the `Engine` interface, the registry (`ENGINES`, `engineNamed`) and one module per CLI. The runner asks the run's engine for its argv, environment, staged files, sandbox allowances, readiness, login step, scrub list, usage file and outcome; everything else in the runner (preflight, the clone, the reap, collecting, the branch, integrity, the record) stays engine-neutral.
- The settings gain `engine`, `roles.<role>.engine`, `engines.<name>.fable` and the profile-only `engines.copilot.models.<model>` table; `models.fable` becomes the old name of `engines.claude.fable`. After the layers, each role gets its engine filled, then a Fable role on an engine without Fable becomes Opus at `xhigh`, marked through resolution, the run and the record.
- `sandboxProfile` composes the engine-neutral rules with every engine's `ownerPrivate` (S26), the run's engine's `denied`, every other engine's `execPatterns` (S29) and the run's engine's allowances. Claude's 0.2.0 allowances move into its module.
- Phase 1 needs no probe: the seam, Claude moved, the settings and the Fable rule, the stand-ins' split, and the probe script. Then a gate: the owner runs the probes C1–C16. Phase 2 builds the Copilot module from their answers, its stand-in output, the runner's Copilot steps (staging, the login step, the run temp after the reap, `--close`'s scrub), setup's lines, metrics and the briefing, the docs, the trial leg's text and check, and the version bump.

**Tech Stack:**
- Node ≥ 26.3 running TypeScript by type stripping: strict ESM, no build step, no runtime dependencies, `node:test`.
- bash 3.2 for `bin/factory-briefing`, POSIX sh for the other shims; git ≥ 2.40; macOS `sandbox-exec`.
- GitHub Copilot CLI only in the owner's probe runs (Task 10) and their trial; never in the build.

**Spec:** `docs/design/2026-11-29-engines-and-copilot.md`, owner-approved. "Spec 5.4" below means its section 5.4; "C5" one of its probe questions (10.1); "S26" one of its security rulings (9.4). The spec is binding: where this plan and the spec disagree, the spec wins, and the builder stops and says so. Where this plan decides what the spec leaves open, a ruling below says so.

## Global Constraints

**Where to work**
- Work only in the worktree `<repo>/.worktrees/engines`, on branch `engines`. Commit per task; never push, tag or publish (Task 23 stops before `claude plugin tag`).

**Platform and code** (`CONTRIBUTING.md`)
- macOS only. Node ≥ 26.3. Strict ESM, erasable syntax only (no `enum`, `namespace` or parameter properties). Relative imports end in `.ts`; type-only imports are `import type`. No `any`.
- No runtime dependencies, and no new dev dependency. Prefer Node built-ins.
- Each CLI parses its flags with `util.parseArgs` (`strict: true`, `allowPositionals: true`). A usage error exits 64; a refusal 65 with a code; a held lock or a cap 75. No new exit code (spec 5.3), and no flag changes: the README's usage lines stay as they are.
- `src/config/resolve.ts` never imports engine code: it takes the registry as a parameter and imports only the `Engine` type (`import type`).

**The owner's rules**
- Never run the real `copilot` in any form (`copilot -p`, interactive `copilot`, `copilot login`, `copilot --version`), nor the real `claude`. No sudo. Never print, log or record a token. The builder never needs, reads or is shown the owner's token: the probe script (Task 9) is run by the owner, in their own terminal (Task 10).
- Tests never touch the real `~/.claude`, `~/.copilot`, `~/Library/Caches/copilot`, `~/.config`, `~/factories` or `~/.factory-worktrees`: the helpers give a temp `HOME`, the stand-in `claude` and the stand-in `copilot`. A test token is synthetic: `github_pat_` followed by `0` repeated 40 times (`SYNTHETIC_TOKEN`, Task 5).
- Logs and records carry ids, codes, counts and durations only. Fixtures are synthetic. Docs use they/them, and name no person, email or local path (`<repo>`, `~`, `<home>`).
- The models per role: Fable never implements. Implementers run on Sonnet at `high`; code review on Opus at `xhigh`; security review on Fable at `high` (the tasks marked **security** in the table below).
- No terms-of-service talk in docs.
- No migration: no workspace template, allow or deny rule, or read format changes, and `test/templates.test.ts` stays green (spec 11). The profile is never migrated.

**Tests**
- `npm test` and `npm run typecheck` pass at the end of every task.
- Task 1's fixtures in `test/fixtures/claude-0.2.0/` never change after Task 1 (R95).

**Values from the spec**
- Release 0.3.0, in the five version fields.
- Engines: `claude` and `copilot`. Program names `claude`, `copilot`, found on the worker's `PATH` (S21). No key names a program, a folder or a token.
- Keys: `engine` (default `claude`), `roles.<role>.engine` (falls back to `engine`, source `engine@<layer>`), `engines.<name>.fable` (`available` | `none`; Claude's default `available`; Copilot's by C5), `engines.copilot.models.<model>` (the profile only; id `[a-z0-9][a-z0-9.-]*`, of the model's family `claude-sonnet-…`, `claude-opus-…`, `claude-fable-…`), `models.fable` (old name of `engines.claude.fable`, until 1.0). `engines.claude.models.*` is `unknown-key`.
- Codes (spec 5.3): `unknown-engine` (`factory-config check` exits 1; `factory-run` refuses `bad-config`, 65), `model-unmapped` (65), `effort-unsupported` (65), `model-below-floor` (65, also an id outside its family), `engine-missing` (65, `ready` is `no-program`), `engine-logged-out` (65, `ready` is `missing` or `unusable`), `model-table-outside-profile` (`check`; `bad-config` for a run). Run reasons: `model-unavailable`, `effort-unsupported`, `engine-login-failed`.
- Notes: `note renamed-key: models.fable → engines.claude.fable  (profile)`; `note effort-unverified: <key> = <id>`. A note alone exits 0.
- The Fable rule: whenever Fable is not available, a role that would run on Fable runs on Opus at `xhigh`, whatever effort it had, on every engine. The stderr note: `factory-run: fable is unavailable on <engine>: opus at xhigh`, plus `, --effort <e> set aside` when `--effort` was given.
- The token file: `~/.config/software-factory/copilot/token`, written by the owner as `( umask 077 && mkdir -p ~/.config/software-factory/copilot && read -rs t && printf '%s\n' "$t" > ~/.config/software-factory/copilot/token )`.
- Copilot's environment (spec 5.7): `COPILOT_HOME=<run temp>/copilot-home`, `COPILOT_CACHE_HOME=<run temp>/copilot-cache`, `COPILOT_AUTO_UPDATE=false`, `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`, `COPILOT_PLUGIN_DIR_ONLY=true`, and only on the env route `COPILOT_GITHUB_TOKEN` with `--secret-env-vars=COPILOT_GITHUB_TOKEN`. `COPILOT_TASK_WAIT_TIMEOUT_SECONDS` and `COPILOT_TELEMETRY_DISABLED` stay unset.
- Copilot's staged `copilot-home/settings.json`: `remoteExport`, `continueOnAutoMode`, `autoUpdate`, `memory`, `ide.autoConnect` and `includeCoAuthoredBy` false; `storeTokenPlaintext` true on the stored route.
- S25's never-passed flags: `--trust-folder`, `--enable-memory`, `--share`, `--share-gist`, `--sandbox`, `--autopilot`, `--resume`, `--continue`, `--connect`, `--add-github-mcp-*`, `--enable-all-github-mcp-tools`, `--mcp-github-auth`, `--additional-mcp-config`, `--plugin-dir`. Never-set variables: `COPILOT_ALLOW_ALL`, `COPILOT_MODEL`, `COPILOT_PROVIDER_*`, `COPILOT_CUSTOM_INSTRUCTIONS_DIRS`, `COPILOT_SKILLS_DIRS`, `GH_TOKEN`, `GITHUB_TOKEN`.
- `ownerPrivate` (S26): Claude `~/.claude`, `~/.claude.json*`, `~/Library/Caches/claude-cli-nodejs`; Copilot `~/.copilot`, `~/Library/Caches/copilot`, `~/.config/github-copilot`, `~/.agents`. Copilot's `denied`: `~/Library/Keychains`. `execPatterns` (S29): Claude `/claude$` and `/\.local/share/claude/versions/[^/]+$`; Copilot `/copilot$` and the real paths C11 finds.
- The login step's timeout: 60 s. The usage file: opened `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, kept only when `fstat` says a regular file, read to at most 64 KiB. Usage keys: `premium-requests`, `ai-credits`.
- Setup lines (spec 8.1): `check copilot-login: ok|missing|unusable`, then for a word other than `ok` `  only roles set to copilot need it: see the README's "The workers' login"`; `check copilot: <v> (the verified version)` (or `newer|older than the verified <vv>`), or `not installed (optional)` with no copilot-login line.
- Metrics (spec 5.5), only when a counted run's engine isn't Claude: `runs by engine: claude 9, copilot 4` and `usage: 4 premium requests`; `--all`'s per-work line gains `, <n> premium requests` (or `AI credits`).
- Briefing (spec 11): `r0012 builder (copilot): stopped-limit, resets …`.

## Planner's rulings

Rulings continue the previous plan's R54–R94, in its form: `Ruling: <what> — <why> — <cost if wrong>`.

- R95. Ruling: The Claude path is pinned before anything moves (Task 1): a dry run's `env:` lines and `argv:` line, its profile, and a real stand-in run's `steps.sb`, each with the test's paths templated, are kept in `test/fixtures/claude-0.2.0/`, captured from the 0.2.0 code at the branch's base. Env lines compare as sorted sets (spec 9.2: their order changes); profiles compare rule by rule, each rule's items as a sorted set (`blocksOf`). The fixtures never change after Task 1: from Task 5 on, the profile tests allow exactly Copilot's `ownerPrivate` entries in the private-places rule and its `execPatterns` in the exec rule (S26, S29) as added items, computed from `copilotEngine`, and nothing else. — Unit tests that call internals change their setup as the internals move; these go through `factoryRun`, whose interface doesn't. — None.
- R96. Ruling: Copilot is registered in Phase 1 (Task 5) with the members that need no probe: `name`, `command`, `title`, `modelTable`, `modelId`, `floorHolds`, `effortsFor` (none on record), `ownerPrivate`, `execPatterns` (`/copilot$`), `ready`, `setupLines` (none yet), `secretEnv` (none), `workersFolder` (none). Its other members throw `engine-unbuilt` (65). So a Copilot run passes every refusal of spec 5.3, then is refused before anything is made when its profile is built. Tasks 12–14 build the run's pieces as exported functions, Task 15 makes them the engine's members all at once (so no Copilot worker can start without its staged settings and its login), and Task 16 wires the last (`scrub`) and holds that no source names `engine-unbuilt`. — The seam, S26, S29 and the refusals can then be tested with the real registry, and no Copilot worker can start before the gate. — If the gate stops the Copilot half, the branch holds a Copilot entry that always refuses; what ships then is the owner's call.
- R97. Ruling: Spec 5.2's interface (not marked Decided) is widened where its signatures can't carry what the spec asks: `modelTable: boolean` (which engines have a table: `engines.claude.models.*` is `unknown-key`); `ready` returns `Readiness { state: Ready; why: string }` (the errno and the reason named, never the file's text); an `ownerPrivate` entry ending in `*` is a prefix (`~/.claude.json*`); `beforeWorker` returns a `LoginStep` that the runner runs under the profile, with the timeout and the output dropped, rather than running it itself; `scrub` takes `Pick<EngineRun, "runTmp">`, so `--close` can call it from a record; `classify`'s input gains `modelId`, for `otherModels`; `usageFile` is a name in the run temp; `setupLines` also gets the environment with the worker's `PATH` (Claude's lines keep the owner's, as in 0.2.0; Copilot's `ready` needs the worker's, and an engine module can't import the registry that holds it). — The mechanics that keep the token and the sandbox safe then live once, in the runner, tested with any engine. — None.
- R98. Ruling: `RunIo` gains `engines?: readonly Engine[]`, `ENGINES` by default and set only by tests, as `minuteMs` is (R65). `factory-config` and `factory-init` always use `ENGINES`; their tests of a stand-in table call `validate` and `configNotes` with a test registry. — Spec 7's test 7 needs an id whose verified efforts lack `xhigh` before C5 exists. — None.
- R99. Ruling: `check claude:` keeps 0.2.0's environment (the owner's), and Claude's login check keeps `loginCheckEnv`. S28's `checkEnv` governs Copilot's `check copilot:` and its login step. — Goal 8: the Claude path is 0.2.0's, its login check included; running `claude --version` with the workers' `CLAUDE_CONFIG_DIR` could make that folder before `workerLoggedIn` reports it `missing`. — S28 holds for Claude only as it did in 0.2.0.
- R100. Ruling: The fallback's mark is the moved model line's source, `engines.<engine>.fable@<layer>` (`FALLBACK_SOURCE = /^engines\.[a-z0-9-]+\.fable@/`); `roleConfig` returns `fableFallback: true` from it. As in 0.2.0, a builder whose `fable` line the settings moved runs on Opus and isn't `fable-implements`; `--model fable` on a builder is, before the rule applies. — The asked model decides (spec 7), and a settings-moved model asks for Opus. — A builder line naming `fable` passes `check` while Fable is off.
- R101. Ruling: `validate`'s `model-unmapped` and `effort-unsupported` rows count only roles whose `roles.<role>.enabled` isn't `false`. Their lines end with a fixed hint: ` — add engines.<engine>.models.<model> to your profile (README, "The workers' login")`, for Fable ` — add engines.<engine>.models.fable to your profile, or set engines.<engine>.fable: none to run it on Opus at xhigh`, and for an effort ` — <id> on <engine> takes <efforts joined by |>`. — A disabled role never runs. — None.
- R102. Ruling: `configNotes(c, engines)` returns `factory-config check`'s notes, after the problems: each `note renamed-level`, then each `note renamed-key`, then one `note effort-unverified` per table key an enabled role uses whose id has no verified efforts, in key order. — One place for every note. — None.
- R103. Ruling: Every new run records `engine`, Claude's included; `engineModel` only when it differs from `model`; `fableFallback: true` only when the rule moved the run; `usage` and `otherModels` only when present; `loginExit` (`exit-<n>`, `timeout`, `signal-<SIG>` or `spawn-failed`) only when the login step failed. An engine's name has the form `ENGINE_NAME = /^[a-z][a-z0-9-]{0,31}$/`. — Spec 5.4's record, made exact. — None.
- R104. Ruling: A usage amount prints with at most two decimals, trailing zeros dropped (`4`, `1.5`, `0.33`), as `<n> premium requests` and `<m> AI credits`, joined by `, `, a zero amount left out; with none, `usage: none recorded`. — Premium requests carry multipliers, so they can be fractional. — None.
- R105. Ruling: `ancestor-claude-md` stays a refusal for every engine's run, whatever C9 finds. — Spec 5.1 says Copilot doesn't need it, not that it must not have it; the refusal is 0.2.0's, and over-refusing is safe. — An owner with a `CLAUDE.md` above the worktrees moves it, as 0.2.0 already asked.
- R106. Ruling: The login step's environment carries the run's marker, and whatever it leaves is ended by marker (`reapMarked`) before any place is removed, so the removal holds a real `WorkerGone`. `--close`'s scrub takes `markerGone`'s proof. — `noWorkerStarted()` must not stand for a run in which a sandboxed process ran. — None.
- R107. Ruling: Staged files are written by `makeClone` after `stageInputs`: folders mode 0700, files mode 0600 with flag `wx`. A read-only one is made read-only to the worker by the profile, never by `chmod`. — Spec 5.4 and ruling 5, made exact. — None.
- R108. Ruling: Copilot's routes are the constants `LOGIN_ROUTE: "stored" | "env"` (C3: the login stored in the run's home by `copilot login --with-token`, else the token in the worker's environment) and `PROMPT_ROUTE: "no-custom-instructions" | "instructions-file"` (C8's (a) and (b)), set in Task 12 from the gate's table. Only the chosen branches are built and tested. — YAGNI; the probe script keeps both routes for a re-probe. — A route change later is a change to Task 12's tests.
- R109. Ruling: `check-trial` gains `copilot-leg` as its eleventh check, always counted. — The 0.3.0 trial runs the leg (spec 10.4, 10.5 item 7). — An owner re-running only the Claude trial sees one unmet line.
- R110. Ruling: Any probe answer that would need a change to S21–S29 or to an anti-goal returns to the owner before Phase 2 starts, the Decided stop rule (C2, C3) included: in particular C10 showing the run's marker or git's variables missing from shell commands (the reap's proof and git under the profile depend on them), and C12 showing anything of a run outside its run temp or a new GitHub session. — The spec's isolation is the owner's; these answers would change it. — A pause at the gate.
- R111. Ruling: The token file is opened `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, `fstat`-checked (regular, the owner's, no group or other bit), and read to at most 4096 bytes; one trailing `\n` or `\r\n` is stripped before the one-line and `github_pat_` checks. Larger is `unusable` (`the token file is larger than 4 KiB`). — A link, a FIFO or a huge file can't hang or mislead `ready`, and an editor's line ending isn't a second line. — None.

## File structure

```
src/engines/engine.ts (new)      Engine, EngineRun, EngineSandbox, StagedFile, Outcome, Ready, Readiness, LoginStep,
                                 BRIEF_PROMPT, USAGE_KEYS, ENGINE_NAME
src/engines/reset.ts (new)       parseReset and the reset-time helpers, from src/run/claude.ts
src/engines/claude.ts (moved)    src/run/claude.ts, plus claudeEngine, its login check (from src/init/checks.ts) and
                                 its sandbox pieces (from src/run/profile.ts)
src/engines/copilot.ts (new)     copilotEngine: Phase 1's probe-free part (Task 5), Phase 2's run (Tasks 12-16)
src/engines/index.ts (new)       ENGINES, engineNamed, profileRules, closedFolders
src/run/env.ts, profile.ts, setup.ts, worker.ts, collect.ts, main.ts, status.ts, close.ts, clone.ts
src/run/runtemp.ts (new)         readRunTemp: the usage file and the scrub after the reap (Task 16)
src/run/login.ts (new)           runLoginStep (Task 15)
src/config/resolve.ts, cli.ts    engine keys, the alias, fillEngines, the Fable rule, validate(…, engines), configNotes
src/init/checks.ts, cli.ts, plan.ts   the engines' setup lines and check lines
src/metrics/cli.ts, bin/factory-briefing
test/helpers/stand-in.ts, stand-in-impl.ts, stand-in-claude.ts, stand-in-copilot.ts (new);
  fake-claude.ts delegates to them; fake-claude-impl.ts goes
test/probes/copilot-probes.ts (new)   the owner's probe script
test/fixtures/claude-0.2.0/ (new), test/fixtures/copilot/ (new, Phase 2)
test/claude-path.test.ts, stand-ins.test.ts, engines.test.ts, copilot-probes.test.ts (new); existing tests per task
defaults/factory.md, templates/profile.md, .claude-plugin/plugin.json
README.md, CHANGELOG.md, CONTRIBUTING.md, docs/verified-cli.md, docs/design/design.md
skills/factory-setup/SKILL.md, skills/factory-coordinator/references/{runs,learning}.md
trial/runbook.md, trial/small-change-copilot.md (new), test/trial/check-trial.ts
```

## Review Focus

1. **A 0.3.0 record of a Copilot run read by the briefing.** `run.json` gains `usage`, an object, and `bin/factory-briefing`'s reader accepts only scalars and arrays of scalars, so it would list the run as `unreadable`. Expected: the briefing reads such a record and lists the run by its state, and still refuses deeper nesting. The test goes in Task 19.
2. **The token file as people really write it:** with the trailing newline `printf` writes, with none, with an editor's `\r\n`, or mode 0644 from a plain redirect. Expected: the first three pass `ready` and reach `copilot login --with-token` (or the environment) as the bare token; 0644 is `unusable`, with a reason that names the mode and `chmod 600`, never the text. The tests go in Tasks 5 and 12.
3. **A full Claude name on a Copilot role** (`--model claude-opus-5-5`, or `roles.<role>.model: claude-sonnet-5-5`) when the table maps only the alias. Expected: `model-unmapped`, naming the exact key to add, `engines.copilot.models.claude-opus-5-5`, since the table maps by exact spelling. The tests go in Tasks 6 and 8.
4. **A Copilot worker cut off mid-line:** a timeout or SIGTERM leaves a truncated last JSONL line, stdout holds non-JSON lines, and the usage file is absent, empty or not JSON. Expected: the stop's state (or `failed`, `no-result`), never `internal-error`, no usage recorded, and metrics count nothing for it. The tests go in Tasks 13 and 16.
5. **A HOME with a space or a double quote** (`/Users/Some "One"`). Expected: a Copilot run's staged files, `--usage-output-file`, `COPILOT_HOME` and the profile's literals all work, and the stand-in run ends `done`. The test goes in Task 15.

## Task dependencies

- Phase 1: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8; 9 needs 4 and 5 (it builds profiles and reads the token through `readCopilotToken`).
- The gate: 10 needs 1–9 merged on the branch.
- Phase 2: 11 needs 10. 12, 13 and 14 need 11, and may go in parallel (14 uses 12's `copilotHome`). 15 needs 12, 13 and 14. 16 needs 15. 17 needs 15. 18 needs 11. 19 needs 16. 20 needs 16. 21 needs 17 and 18. 22 needs 19 and 21. 23 needs all.

## Weights and reviewers

Weight picks the implementer's care (all implement on Sonnet at `high`): **mechanical** (a move or a transcription), **integration** (wiring across modules), **judgment** (a decision the tests can't fully make). Every task gets the Opus `xhigh` code review; **security** marks a task for the Fable `high` security review too: it touches the sandbox, a secret or what a worker can reach.

| Task | Weight | Security |
|---|---|---|
| 1 Pin the 0.2.0 Claude path | mechanical | |
| 2 The stand-ins split | mechanical | |
| 3 The engine interface, the registry and Claude's module | integration | |
| 4 The profile, composed per engine | integration | security (sandbox) |
| 5 Copilot's probe-free part; S26 and S29 | judgment | security (sandbox, token file) |
| 6 The engine keys and their checks | integration | |
| 7 The Fable rule and `models.fable`'s new name | judgment | |
| 8 The runner's engine checks and the record | integration | |
| 9 The probe script | judgment | security (token, sandbox) |
| 10 GATE: the live probes | the owner's | |
| 11 The probes on record | judgment | |
| 12 Copilot's argv, environment, staged files and login step | integration | security (S23, S25) |
| 13 Copilot's outcome and usage, and the stand-in's output | integration | |
| 14 Copilot's sandbox | judgment | security (sandbox) |
| 15 A Copilot run: staging, the login step, the dry run, the steps | integration | security (token, sandbox) |
| 16 After the reap: the usage file, the scrub, `--close` | judgment | security (token) |
| 17 Setup's Copilot lines | integration | |
| 18 Defaults, the template's ids, the manifest's hosts | mechanical | |
| 19 Metrics and the briefing | integration | |
| 20 The coordinator's references | judgment | |
| 21 README, CHANGELOG, CONTRIBUTING, design.md | judgment | security (the README's security section) |
| 22 The trial's Copilot leg and `copilot-leg` | integration | |
| 23 Release 0.3.0 | mechanical | |

---

## Milestone 1: The engine seam, with Claude as it was

When this milestone is done, the runner starts its worker through an engine module, Claude Code is that module with 0.2.0's argv, variables, profile, outcomes and login check, and Copilot is registered but can't run: Claude workers can no longer read Copilot's private places or run `copilot`.

### Task 1: Pin the 0.2.0 Claude path (spec 10.3, R95)

**Files:**
- Create: `test/claude-path.test.ts`, `test/fixtures/claude-0.2.0/env.txt`, `argv.json`, `profile.sb`, `steps.sb`

**Interfaces:**
- Produces, in `test/claude-path.test.ts`: `templated(f: Factory, bin: string, text: string): string` (replaces, in this order, the realpathed HOME with every non-alphanumeric character as `-`, as the worker's log folder spells it, by `<home->`, the realpathed and the given HOME by `<home>`, `bin` by `<bin>`, the plugin root by `<plugin>`, `PROJECT` by `<project>`) and `blocksOf(profile: string): { head: string; items: string[] }[]` (each line starting `(` is a head; the indented lines under it are its items, sorted).
- Produces the four fixtures, which no later task changes.

- [ ] **Step 1: Write the tests.** Each uses `factory(t, { commit: { path: "greeting.txt", content: "hello\n" } })` with `f.env = { ...f.env, PATH: \`${bin}:/usr/bin:/bin\`, LANG: "en_US.UTF-8", TERM: "xterm-256color", USER: "someone" }`, `bin` being the stand-in's folder, and `fixture(name)` reading `test/fixtures/claude-0.2.0/<name>`:

  ```ts
  test("a Claude worker's environment is 0.2.0's, by name and value", async (t) => {
    const r = await runIn(f, "builder", ["--dry-run"]);
    const env = r.stdout.split("\n").filter((l) => l.startsWith("env: ")).map((l) => templated(f, bin, l)).sort();
    assert.deepEqual(env, fixture("env.txt").trimEnd().split("\n"));
  });
  test("a Claude worker's argv is 0.2.0's", …);            // the dry run's `argv:` line, templated, equals argv.json
  test("a Claude worker's profile is 0.2.0's, rule by rule", …);  // blocksOf(templated profile) deepEqual blocksOf(profile.sb)
  test("the steps' profile of a Claude run is 0.2.0's, rule by rule", …); // a real builder run; runs/r0001/steps.sb
  ```

  While the fixtures don't exist yet, each test writes its fixture when `process.env.CAPTURE === "1"` and compares otherwise.
- [ ] **Step 2: Capture** on the branch's base code: `CAPTURE=1 node --test test/claude-path.test.ts`. Read the four files: every path is a placeholder, and no value from this machine's environment is in them.
- [ ] **Step 3: Remove the capture branch** from the test, so nothing can regenerate a fixture.
- [ ] **Step 4: Run** `node --test test/claude-path.test.ts && npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `test: pin a Claude worker's environment, argv, profile and steps profile as 0.2.0 has them`.

### Task 2: The stand-ins split (spec 10.2)

**Files:**
- Create: `test/helpers/stand-in.ts`, `test/helpers/stand-in-impl.ts`, `test/helpers/stand-in-claude.ts`, `test/helpers/stand-in-copilot.ts`, `test/stand-ins.test.ts`
- Modify: `test/helpers/fake-claude.ts`
- Delete: `test/helpers/fake-claude-impl.ts`

**Interfaces:**
- Produces in `stand-in.ts`:
  - `StandInBehavior`: the shared fields of today's `FakeBehavior`: `exit`, `report`, `commit`, `sleepMs`, `shell`, `waitFor`, `ignoreTerm`, `stderr`, `probes`, `version`.
  - `StandInRecord` (today's `FakeRecord`).
  - `installStandIn(t: TestContext, cli: "claude" | "copilot", b: StandInBehavior & Record<string, unknown>, bin?: string): string`: into `bin` (a new temp folder by default) it writes the shim `<cli>` (`exec <node> <bin>/stand-in-impl.ts <cli> "$@"`), copies `stand-in-impl.ts` and `stand-in-<cli>.ts`, and writes `<cli>.behavior.json`; it returns `bin`.
  - `interface CliOutput { command(argv: string[], b): boolean; start(argv: string[], b): void; end(argv: string[], b): void }`: `command` handles a subcommand and exits, returning false for a worker run; `start` and `end` write the CLI's output before and after the shared work.
- `stand-in-impl.ts` reads its CLI's name from `process.argv[2]`, records `process.argv.slice(3)` as `argv`, and imports `./stand-in-<cli>.ts` for its `CliOutput`. It imports nothing else at run time.
- `stand-in-claude.ts`: today's `auth status`, `--version`, `init` event and `result` event, unchanged.
- `stand-in-copilot.ts` (Phase 1): handles no subcommand and writes nothing; Task 13 gives it Copilot's output.
- `fake-claude.ts` keeps `FakeBehavior` (`StandInBehavior` plus `result` and `authStatus`), `FakeRecord`, `ADDED_BELOW_RUNNER` and `installFakeClaude(t, b)`, now `installStandIn(t, "claude", { version: VERIFIED_CLAUDE, ...b })`.

- [ ] **Step 1: Write the failing test** in `test/stand-ins.test.ts`, `the stand-in copilot runs the shared behaviour, records what it got, and prints nothing`: in a temp git repo, `installStandIn(t, "copilot", { commit: { path: "a.txt", content: "a\n" } })` run with `["-p", "x"]` exits 0, stdout `""`, the repo has the commit, and `.factory-output/fake-record.json`'s `argv` is `["-p", "x"]`. A second, `both stand-ins share one bin folder`: `installStandIn` of each into the same `bin` leaves both shims and both behavior files.
- [ ] **Step 2: Run** `node --test test/stand-ins.test.ts`. Expected: FAIL (no module).
- [ ] **Step 3: Implement.** Every existing test stays as it is.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS, Task 1's tests included.
- [ ] **Step 5: Commit.** Message: `test: the stand-in claude's shared behaviour split out, and a stand-in copilot on it`.

### Task 3: The engine interface, the registry and Claude's module (spec 5.1–5.3)

**Files:**
- Create: `src/engines/engine.ts`, `src/engines/reset.ts`, `src/engines/index.ts`, `test/engines.test.ts`
- Move: `src/run/claude.ts` → `src/engines/claude.ts` (`git mv`)
- Modify: `src/init/checks.ts` (`loginCheckEnv`, `workerLoggedIn`, `loginCommand`, `VERIFIED_CLAUDE` move to `src/engines/claude.ts`), `src/init/cli.ts` (`loginLines` becomes `claudeEngine.setupLines`), `src/run/env.ts`, `src/run/profile.ts` (`workerEnv` drops `CLAUDE_CODE_TMPDIR`), `src/run/setup.ts`, `src/run/worker.ts`, `src/run/collect.ts`, `src/run/main.ts`
- Test: `test/engines.test.ts`; import lines of `test/runner-parts.test.ts`, `test/run.test.ts`, `test/init.test.ts`, `test/helpers/fake-claude.ts`; the setup of the three `workerSpawnEnv` tests in `test/runner-parts.test.ts`, of "what the worker got" in `test/run.test.ts`, and the `CLAUDE_CODE_TMPDIR` line of "workerEnv: temp and caches…" in `test/profile.test.ts`

**Interfaces:**
- Produces in `src/engines/engine.ts` the spec's interface with R97's widenings:

  ```ts
  export const BRIEF_PROMPT = "Your brief is .factory-input/brief.md. Read it first; it is your task.";
  export const USAGE_KEYS = ["premium-requests", "ai-credits"] as const;
  export type UsageKey = (typeof USAGE_KEYS)[number];
  export const ENGINE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
  export interface EngineRun { modelId: string; effort: Effort; clone: string; runTmp: string; roleFile: string; sessionId: string }
  export interface StagedFile { path: string; text: string; readOnly: boolean }
  export interface EngineSandbox {
    writable: string[]; allowBack: string[];
    readOnly: { literals: string[]; subpaths: string[]; except: string[] };
    denied: string[];
  }
  export interface Outcome {
    state: "done" | "failed" | "stopped-limit"; reason: string; resetsAt?: string; sessionId?: string;
    numTurns?: number; costUsd?: number; usage?: Partial<Record<UsageKey, number>>; otherModels?: string[];
  }
  export type Ready = "ok" | "no-program" | "missing" | "unusable";
  export interface Readiness { state: Ready; why: string }          // why: "" when ok; never file content
  export interface LoginStep { argv: string[]; env: Record<string, string>; stdin: string }
  export interface Engine {
    readonly name: string; readonly command: string; readonly title: string; readonly verifiedVersion: string;
    readonly execPatterns: readonly string[]; readonly modelTable: boolean;
    modelId(c: Effective, model: string): string | undefined;
    floorHolds(model: string, id: string): boolean;
    effortsFor(id: string): readonly Effort[] | undefined;
    args(r: EngineRun): string[];
    stage(r: EngineRun, prompt: string): StagedFile[];
    controlEnv(r: EngineRun, l: Layout): Record<string, string>;
    readonly secretEnv: readonly string[];
    sandbox(r: EngineRun, l: Layout): EngineSandbox;
    ownerPrivate(home: string): string[];                 // a trailing `*` names a prefix
    workersFolder(l: Layout): WorkersFolder | undefined;
    checkEnv(l: Layout, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
    setupLines(l: Layout, env: NodeJS.ProcessEnv, workerEnv: NodeJS.ProcessEnv): string[]; // env: the owner's
    ready?(l: Layout, workerEnv: NodeJS.ProcessEnv): Readiness;   // workerEnv's PATH is the worker's
    beforeWorker?(r: EngineRun, l: Layout, env: NodeJS.ProcessEnv): LoginStep;
    scrub(r: Pick<EngineRun, "runTmp">): string[];
    readonly usageFile?: string;
    classify(o: { exit: number | null; log: string[]; stderr: string; usage?: string; now: Date; modelId: string }): Outcome;
  }
  ```
- `src/engines/reset.ts`: `parseReset(text: string, now: Date): string | undefined`, `isoInZone(ms: number, timeZone: string): string`, `localZone(): string`, moved unchanged.
- `src/engines/claude.ts` keeps `claudeArgs`, `classify(exit, logLines, stderr, now)`, `LIMIT_PATTERNS`, `NOT_LOGGED_IN` exactly, and adds `CLAUDE_CONTROL_ENV = ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_DISABLE_AUTO_MEMORY", "DISABLE_AUTOUPDATER", "CLAUDE_CODE_TMPDIR"] as const`, the moved login check, and `claudeEngine: Engine`:
  - `name` `"claude"`, `command` `"claude"`, `title` `"Claude Code"`, `verifiedVersion` `VERIFIED_CLAUDE`, `modelTable` false
  - `modelId(c, m)` is `m`; `floorHolds(m, id)` is `ALLOWED_MODEL.test(id)`; `effortsFor()` is `EFFORTS`
  - `args(r)` is `claudeArgs({ model: r.modelId, effort: r.effort, promptFile: r.roleFile })`; `stage` `[]`; `secretEnv` `[]`; `scrub` `[]`; no `ready`, `beforeWorker` or `usageFile`
  - `controlEnv(r, l)` is `{ CLAUDE_CONFIG_DIR: l.workerClaudeDir, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_TMPDIR: realpathLoose(r.runTmp) }`
  - `ownerPrivate(home)` is `[~/.claude, ~/.claude.json*, claudeCacheRoot(home)]`; `workersFolder(l)` `{ dir: l.workerClaudeDir }`; `checkEnv` `loginCheckEnv`; `setupLines` today's `loginLines`
  - `classify(o)` is `classify(o.exit, o.log, o.stderr, o.now)`
  - `execPatterns` `["/claude$", "/\\.local/share/claude/versions/[^/]+$"]`; `sandbox` is Task 4's (here it throws `internal-error`, unused until then)
- `src/engines/index.ts`: `ENGINES: readonly Engine[] = [claudeEngine]`; `engineNamed(name: string, engines: readonly Engine[] = ENGINES): Engine`, throwing `unknown-engine` (65) with `no engine named <name>; the engines are <names joined by ", ">`; `closedFolders(home: string, engines = ENGINES): string[]`: every `ownerPrivate` entry without a trailing `*`.
- `src/run/env.ts`: `workerPath(path: string, home: string | undefined, pluginRoot: string, closed: readonly string[]): string` drops the entries under `pluginRoot` and each of `closed`; `workerSpawnEnv(parent, o: { runTmp: string; runId: string; pluginRoot: string; closed: readonly string[]; control: Record<string, string> })`. `CONTROL_ENV` goes (now `CLAUDE_CONTROL_ENV`).
- `src/run/setup.ts`: `Plan` gains `engine: Engine` (here always `engineNamed("claude")`) and `sessionId: string` (`randomUUID()`), and `workers` becomes `WorkersFolder | undefined` (`engine.workersFolder(l)`). Produces `engineRun(plan: Plan, p: Placed, clone = p.clone, runTmp = p.runTmp): EngineRun`, with `roleFile` `join(clone, ".factory-input/role.md")`. `workerArgv(plan, p)` returns `[plan.engine.command, ...plan.engine.args(engineRun(plan, p))]`.
- `src/run/worker.ts`: `runWorker(argv, o)` spawns `SANDBOX_EXEC` with `["-f", o.profileFile, ...argv]`; `argv` starts with the command.
- `src/run/collect.ts`: `outcomeOf(runDir: string, exit: number | null, engine: Engine, modelId: string, usage?: string): Outcome`; `spawn-failed` matches `sandbox-exec: execvp() of '<engine.command>' failed`.

- [ ] **Step 1: Write the failing tests** in `test/engines.test.ts`:
  - `the registry holds claude, and any other name is unknown-engine`: `ENGINES.map((e) => e.name)` deep-equals `["claude"]`; `engineNamed("nope")` throws `{ code: "unknown-engine", exitCode: 65 }`.
  - `the Claude engine gives 0.2.0's values`, for `r = { modelId: "opus", effort: "high", clone: "/w/c", runTmp: "/w/c.tmp", roleFile: "/w/c/.factory-input/role.md", sessionId: "s" }`:

    ```ts
    assert.deepEqual(claudeEngine.args(r), claudeArgs({ model: "opus", effort: "high", promptFile: r.roleFile }));
    assert.deepEqual(claudeEngine.controlEnv(r, l), {
      CLAUDE_CONFIG_DIR: l.workerClaudeDir, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_TMPDIR: realpathLoose(r.runTmp) });
    assert.deepEqual([claudeEngine.modelId(c, "claude-opus-5-5"), claudeEngine.effortsFor("x")], ["claude-opus-5-5", EFFORTS]);
    assert.deepEqual([claudeEngine.stage(r, "p"), claudeEngine.scrub(r), claudeEngine.secretEnv], [[], [], []]);
    assert.equal(claudeEngine.ready, undefined); assert.equal(claudeEngine.beforeWorker, undefined);
    assert.deepEqual(claudeEngine.workersFolder(l), { dir: l.workerClaudeDir });
    assert.deepEqual(claudeEngine.classify({ exit: 0, log: [ok], stderr: "", now: NOW, modelId: "opus" }), classify(0, [ok], "", NOW));
    ```
  - `closedFolders: Claude's private folders, not its prefix entry`: `closedFolders("/h", [claudeEngine])` deep-equals `["/h/.claude", "/h/Library/Caches/claude-cli-nodejs"]`.
- [ ] **Step 2: Run** `node --test test/engines.test.ts`. Expected: FAIL (no module).
- [ ] **Step 3: Implement.** Move first (`git mv`), then wire the runner through `plan.engine`. In the existing tests, change only import specifiers, the arguments of the `workerSpawnEnv` calls (`closed: closedFolders(home)`, `control: claudeEngine.controlEnv(…)`), `CONTROL_ENV` to `CLAUDE_CONTROL_ENV`, and drop `CLAUDE_CODE_TMPDIR` from the `workerEnv` expectation. Every assertion of `claudeArgs: …`, `classify: …`, `parseReset: …` and the `check worker-login` tests stays as it is.
- [ ] **Step 4: Run** `npm test && npm run typecheck`, then `git diff --stat main -- test/fixtures`. Expected: PASS; Task 1's four tests pass with their fixtures untouched.
- [ ] **Step 5: Commit.** Message: `refactor: the worker's CLI behind an engine interface, with Claude Code as its first engine, unchanged`.

### Task 4: The profile, composed per engine (spec 9.1, 9.2)

**Files:**
- Modify: `src/run/profile.ts`, `src/engines/claude.ts`, `src/engines/index.ts`, `src/run/setup.ts` (`sandboxFor`), `src/run/integrity.ts` (imports `WORKER_INSTRUCTION_*` from the Claude module)
- Test: `test/profile.test.ts`, `test/sandbox.test.ts`, `test/clone.test.ts` (their `paths` helpers), `test/engines.test.ts`

**Interfaces:**
- `SandboxPaths` loses `workerClaudeDir`. Produces `ProfileRules { sandbox: EngineSandbox; ownerPrivate: readonly string[]; execDenied: readonly string[] }` and `sandboxProfile(p: SandboxPaths, rules: ProfileRules): string`, composed in 0.2.0's order:
  1. writes allowed: clone, run temp, `rules.sandbox.writable`, `sandbox.writable`, the devices
  2. the code root read-denied, the repo read back
  3. the private places denied, then each `ownerPrivate` entry (a trailing `*` gives `(prefix <realpathed path>)`, plus `(literal <target>)` when the file is a link, as `~/.claude.json` is today; anything else a `subpath`), then `rules.sandbox.denied`
  4. clone, run temp, then `rules.sandbox.allowBack`, read and write
  5. `(deny file-write*` of `readOnly.literals` and `readOnly.subpaths`, then `(allow file-write*` of `readOnly.except`, each block only when it has items
  6. the stat-able folders above the clone, the run temp, the repo and each `allowBack` path
  7. the repo write-denied; the exec denies: `git-credential-*`, `docker-credential-*`, `gh`, then each of `rules.execDenied`; signals, jobs, `lsopen`, Apple events
- `claudeEngine.sandbox(r, l)` returns `writable: [l.workerClaudeDir, ...claudeWritable(l.home)]`, `allowBack: [l.workerClaudeDir, claudeLogFolder(l.home, r.clone)]`, `readOnly: { literals: [l.workerClaudeDir, ...WORKER_INSTRUCTION_FILES joined to it], subpaths: [WORKER_INSTRUCTION_FOLDERS joined to it], except: [join(l.workerClaudeDir, WORKER_PLUGIN_STATE)] }`, `denied: []`. `claudeWritable`, `claudeCacheRoot`, `claudeLogFolder`, `WORKER_INSTRUCTION_FILES`, `WORKER_INSTRUCTION_FOLDERS` and `WORKER_PLUGIN_STATE` move to `src/engines/claude.ts`.
- Produces in `src/engines/index.ts`: `profileRules(engine: Engine, r: EngineRun, l: Layout, engines = ENGINES): ProfileRules`: the engine's `sandbox`, every engine's `ownerPrivate(l.home)`, and every other engine's `execPatterns`.

- [ ] **Step 1: Write the failing test** in `test/engines.test.ts`, `profileRules: the run's engine's allowances, every engine's private places, the others' programs`: for `claudeEngine` with the registry `[claudeEngine, other]`, where `other` is a test engine with `ownerPrivate` `["/h/.other"]` and `execPatterns` `["/other$"]`: `ownerPrivate` holds `/h/.claude` and `/h/.other`, `execDenied` deep-equals `["/other$"]`, and `sandbox.allowBack[0]` is `l.workerClaudeDir`.
- [ ] **Step 2: Run** `node --test test/engines.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The profile tests' `paths(home)` drops `workerClaudeDir` and their calls become `sandboxProfile(paths(home), claudeRules(home))`, a test helper over `profileRules(claudeEngine, …)`; their assertions stay.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS, with Task 1's profile and steps fixtures untouched.
- [ ] **Step 5: Commit.** Message: `refactor: the sandbox profile composes the engine-neutral rules with each engine's places and programs`.

### Task 5: Copilot's probe-free part, and S26 and S29 for Claude workers (spec 8.2, 9.2, S26, S27, S29, R96, R111)

**Files:**
- Create: `src/engines/copilot.ts`
- Modify: `src/engines/index.ts` (`ENGINES = [claudeEngine, copilotEngine]`), `test/claude-path.test.ts` (the allowed additions; the fixtures stay)
- Test: `test/engines.test.ts`, `test/sandbox.test.ts`, `test/profile.test.ts`, `test/runner-parts.test.ts`

**Interfaces:**
- Produces in `src/engines/copilot.ts`:
  - `copilotTokenFile(l: Layout): string`, `join(l.configRoot, "copilot/token")`
  - `readCopilotToken(l: Layout): { token: string } | { state: "missing" | "unusable"; why: string }`, by R111. The `why` phrases, exactly: `no token file at <path>`; `the token file is a link`; `the token file is not a regular file`; `the token file is not yours`; `the token file can be read by others (mode 0<ooo>): chmod 600 it`; `the token file can't be read (<errno>)`; `the token file is larger than 4 KiB`; `the token file is empty`; `the token file has more than one line`; `the token file doesn't hold a fine-grained token (github_pat_…)`
  - `copilotReady(l: Layout, workerEnv: NodeJS.ProcessEnv): Readiness`: `no-program` (`no executable copilot on the workers' PATH`) unless an absolute entry of `workerEnv.PATH` holds `copilot`, a regular file once links are followed, executable (`X_OK`); then `readCopilotToken`'s state and `why`; else `{ state: "ok", why: "" }`. It spawns nothing.
  - `COPILOT_FAMILY = /^claude-(sonnet|opus|fable)-[a-z0-9.-]+$/` and `COPILOT_ID = /^[a-z0-9][a-z0-9.-]*$/`
  - `COPILOT_ROLE_PROMPT = "Your role is .factory-input/role.md: read it first; it says how you work. Your brief is .factory-input/brief.md: read it next; it is your task. Then read the repo's CLAUDE.md for its conventions."` (C8's route (a); Task 9 probes it, Task 12 uses it)
  - `copilotEngine: Engine`, by R96: `name` and `command` `"copilot"`, `title` `"GitHub Copilot CLI"`, `verifiedVersion` `"unverified"`, `modelTable` true, `modelId(c, m)` the value of `engines.copilot.models.<m>` only when its source is `profile`, `floorHolds(m, id)` true when `COPILOT_FAMILY` matches `id` and its family is `m`'s (`sonnet` or `claude-sonnet-…` → `sonnet`, likewise `opus`, `fable`), `effortsFor` `undefined`, `ownerPrivate(home)` `[~/.copilot, ~/Library/Caches/copilot, ~/.config/github-copilot, ~/.agents]`, `execPatterns` `["/copilot$"]`, `ready` `copilotReady`, `setupLines` `[]`, `secretEnv` `[]`, `workersFolder` `undefined`; `args`, `stage`, `controlEnv`, `sandbox`, `checkEnv`, `scrub` and `classify` throw `engine-unbuilt` (65) `Copilot runs wait for the probes (spec 10.6)`.
- Test helpers, in `test/helpers/factory.ts`: `SYNTHETIC_TOKEN = "github_pat_" + "0".repeat(40)` and `writeToken(home: string, text = \`${SYNTHETIC_TOKEN}\n\`, mode = 0o600): string`.

- [ ] **Step 1: Write the failing tests:**
  - `test/engines.test.ts`, `ready: the program on the workers' PATH, then the token file, never its text`:
    - no `copilot` on `PATH`, or only a dangling link, a folder or a non-executable file named `copilot`: `no-program`
    - the stand-in copilot on `PATH` and no file: `missing`
    - each of a link to a good file, a folder, mode 0640, mode 0604, an empty file, `"a\nb\n"`, a `ghp_` token, a `gho_` token, 5000 bytes: `unusable`, its `why` the phrase above, and no `why` holds the file's text
    - Review Focus 2: `${SYNTHETIC_TOKEN}\n`, `SYNTHETIC_TOKEN` alone and `${SYNTHETIC_TOKEN}\r\n` are `ok`, and `readCopilotToken` gives the bare token for each; mode 0644 gives `the token file can be read by others (mode 0644): chmod 600 it`
  - `test/engines.test.ts`, `the Copilot table: the profile's line only, of the model's family`: a profile line `engines.copilot.models.opus: claude-opus-4.5` maps `opus` and not `claude-opus-5-5`; the same line from `project` maps nothing; `floorHolds("opus", "claude-sonnet-4.5")`, `floorHolds("opus", "auto")`, `floorHolds("sonnet", "gpt-5")` are false; `floorHolds("claude-fable-5", "claude-fable-1.2")` is true.
  - `test/engines.test.ts`, `Copilot can't run before the probes`: each of `args`, `sandbox`, `controlEnv`, `classify` and `scrub` throws `{ code: "engine-unbuilt", exitCode: 65 }`. Task 3's registry test now expects `["claude", "copilot"]`.
  - `test/runner-parts.test.ts`, `the worker's PATH loses entries under Copilot's private folders too`: `~/.copilot/bin` and `~/.agents/bin` are dropped, `~/.agentsx/bin` kept.
  - `test/sandbox.test.ts`, under `sandbox-exec` with a Claude worker's profile: `~/.copilot/session-state/x`, `~/Library/Caches/copilot/x`, `~/.config/github-copilot/hosts.json` and `~/.agents/skills/x` are read-denied; a program named `copilot` in a writable folder is exec-denied, and one named `copilot2` runs.
  - `test/claude-path.test.ts`: the profile and steps tests compare with the unchanged fixtures plus exactly these items, computed from `copilotEngine` and templated: in the `(deny file-read* file-write*` rule a `(subpath …)` per entry of `copilotEngine.ownerPrivate(home)` (today `<home>/.copilot`, `<home>/Library/Caches/copilot`, `<home>/.config/github-copilot`, `<home>/.agents`); in the `(deny process-exec` rule a `(regex #"…")` per entry of `copilotEngine.execPatterns` (today `/copilot$`). Task 14's added patterns then need no change here.
- [ ] **Step 2: Run** `node --test test/engines.test.ts test/runner-parts.test.ts test/sandbox.test.ts test/claude-path.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS; the env and argv fixtures unchanged.
- [ ] **Step 5: Commit.** Message: `feat: Copilot registered with its readiness and its places, so Claude workers can't read Copilot's or run it (S26, S29)`.

---

## Milestone 2: Engine settings, the Fable rule, and the probe script

When this milestone is done, the settings choose an engine per role, the owner's profile maps Copilot's models, every Fable role without Fable runs on Opus at `xhigh` on every engine, every refusal of spec 5.3 comes before anything is made, and the owner holds a probe script to answer C1–C16.

### Task 6: The engine keys and their checks (spec 6.1–6.3, S27)

**Files:**
- Modify: `src/config/resolve.ts`, `src/config/cli.ts`, `src/init/plan.ts` (its `validate` call), `src/run/setup.ts` (its `validate` call), `defaults/factory.md` (`engine: claude`, and the keys' prose)
- Test: `test/config.test.ts` (and its `problems` helper)

**Interfaces:**
- `validate(c: Effective, knownRoles: string[], builders: readonly string[], engines: readonly Engine[]): string[]`; every caller passes `ENGINES`.
- `ROLE_ATTRS` gains `engine`. The rows, each as `<code>: <key> = <value>  (<source>)`:
  - `engine`, `roles.<role>.engine`, `engines.<name>.<anything>` naming no engine: `unknown-engine`
  - `engines.<name>.fable` not `available` or `none`: `bad-value`
  - `engines.<name>.models.<model>` of an engine without a table, and any other `engines.<name>.<key>`: `unknown-key`
  - `engines.<name>.models.<model>` of an engine with a table, in this order: the id not `TABLE_ID = /^[a-z0-9][a-z0-9.-]*$/` (resolve.ts's own constant) is `bad-value`; `<model>` not `ALLOWED_MODEL`, or the engine's `floorHolds(model, id)` false, is `model-below-floor`
  - per enabled role (R101), with its engine's `modelId(c, model)` undefined: `model-unmapped`, on `roles.<role>.model`; with `effortsFor(id)` defined and lacking the role's effort: `effort-unsupported`, on `roles.<role>.effort`
- `profileOnlyProblem` also answers for any key matching `/^engines\.[a-z0-9-]+\.models\./`, with the code `model-table-outside-profile` and its existing message.
- Produces `fillEngines(values: Values): void`, after `fillSizes`: each `roles.<role>.model` key with no `roles.<role>.engine` gets `engine`'s value, source `engine@<engine's source>`.
- `roleConfig(c, role)` returns `{ name, enabled, model, effort, engine: string, fableFallback: boolean }`; here `fableFallback` is always false (Task 7).
- Produces `configNotes(c: Effective, engines: readonly Engine[]): string[]` (R102): here `note renamed-level` and `note effort-unverified: <table key> = <id>`. `factory-config check` prints `validate`'s lines, then `configNotes`'.

- [ ] **Step 1: Write the failing tests** in `test/config.test.ts`:
  - `engine names a registered engine, at every key that takes one`: `engine: nope`, `roles.builder.engine: nope` and `engines.nope.fable: none` each give `unknown-engine: <key> = <value>  (project)`.
  - `each role with a model line gets its engine from engine's layer`: `show` holds `engine = claude  (defaults)` and `roles.design-reviewer.engine = claude  (engine@defaults)`; a profile `engine: copilot` gives `(engine@profile)` (with a table line for every model); a profile `roles.builder.engine: claude` keeps `(profile)`.
  - `engines.<name>.fable takes available or none; other engines keys are unknown`: `engines.claude.fable: maybe` is `bad-value`; `engines.claude.models.opus: claude-opus-x` and `engines.copilot.color: red` are `unknown-key`.
  - `the Copilot table counts only from the profile itself`: the same line from `project`, and as a profile stage line `stages.building.engines.copilot.models.opus: claude-opus-4.5`, each give `model-table-outside-profile: … — it is honoured only from the owner's profile, …`; `defaults/factory.md` holds no line starting `engines.copilot.models.`.
  - `a table line's id is of its model's family`: `opus: claude-sonnet-4.5`, `opus: auto`, `opus: gpt-5`, `haiku: claude-haiku-4.5` are `model-below-floor`; `opus: Claude Opus` is `bad-value`.
  - `model-unmapped names the line to add`: a profile `roles.builder.engine: copilot` and no table give `model-unmapped: roles.builder.model = sonnet  (defaults) — add engines.copilot.models.sonnet to your profile (README, "The workers' login")`; with `engine: copilot` and only `sonnet` and `opus` mapped, the design reviewer's line ends ` — add engines.copilot.models.fable to your profile, or set engines.copilot.fable: none to run it on Opus at xhigh`; a role whose shape disables it isn't listed.
  - Review Focus 3: a project `roles.task-reviewer.model: claude-opus-5-5` on Copilot with only `opus` mapped gives `model-unmapped: roles.task-reviewer.model = claude-opus-5-5  (project) — add engines.copilot.models.claude-opus-5-5 …`.
  - `effort-unsupported and effort-unverified, by the mapped id`: with a test registry whose copilot `effortsFor("claude-opus-4.5")` is `["low", "medium", "high"]` and `undefined` for any other id, the task reviewer on Copilot gives `effort-unsupported: roles.task-reviewer.effort = xhigh  (defaults) — claude-opus-4.5 on copilot takes low|medium|high`; with the real registry, `configNotes` gives `note effort-unverified: engines.copilot.models.opus = claude-opus-4.5`, and `check` exits 0 with notes only.
- [ ] **Step 2: Run** `node --test test/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `defaults/factory.md`'s keys list gains `engine`, `roles.<role>.engine`, `engines.<name>.fable` and `engines.copilot.models.<model>` with spec 6.1's meanings, and the block gains `engine: claude`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: engine, roles.<role>.engine, engines.<name>.fable and the profile-only Copilot table, with their checks`.

### Task 7: The Fable rule, and `models.fable`'s new name (spec 6.1, 6.4, 7)

**Files:**
- Modify: `src/config/resolve.ts`, `src/config/cli.ts`, `defaults/factory.md`, `templates/profile.md`, `README.md`, `skills/factory-coordinator/references/runs.md` ("failed": a model that isn't available), `CHANGELOG.md` (a new `## Unreleased`)
- Test: `test/config.test.ts`, `test/init.test.ts` (the profile template test), `test/skills.test.ts`

**Interfaces:**
- `Effective` gains `renamedKeys: { from: string; to: string; source: string }[]`. Before `checkPlacement`, each layer's `models.fable` becomes `engines.claude.fable`, and each `stages.<s>.models.fable` becomes `stages.<s>.engines.claude.fable`; both names under one prefix in one layer throw `config-duplicate` (65), `<source>: models.fable and engines.claude.fable are the same setting`. `PLAIN` loses `models.fable`, so `get models.fable` answers `not-set`.
- `withoutFable(values)` runs after `fillEngines`: each `roles.<role>.model` of `FABLE_MODEL`'s form whose engine's `engines.<engine>.fable` is `none` gets `opus`, and `roles.<role>.effort` gets `xhigh`, both with source `engines.<engine>.fable@<that line's source>`. No effort line of any layer counts for it. An unset `engines.<engine>.fable` is `available`.
- `FALLBACK_SOURCE = /^engines\.[a-z0-9-]+\.fable@/`; `roleConfig(...).fableFallback` is `FALLBACK_SOURCE.test(<the model's source>)` (R100).
- `configNotes` adds `note renamed-key: <from> → <to>  (<source>)`.
- `defaults/factory.md`: `models.fable: available` becomes `engines.claude.fable: available`; the prose of `roles.<role>.model` and of the Fable key says the new rule and the old name. `templates/profile.md` gains, commented out: `# engine: claude`, `# roles.builder.engine: copilot`, `# engines.claude.fable: available`, `# engines.copilot.fable: available`, and `# engines.copilot.models.sonnet: <from the probes>`, `…opus…`, `…fable…`, with a line of prose each.

- [ ] **Step 1: Write the failing tests** in `test/config.test.ts` (spec 7's tests 1–5, and 7's check half):
  - `engines.claude.fable: none puts every Fable role on Opus at xhigh, marked` (replaces `models.fable: none turns every Fable role to Opus at the same effort`): for the design checker and the design, architecture and security reviewers, `entry(c, "roles.<r>.model")` is `{ value: "opus", source: "engines.claude.fable@profile" }`, the effort `{ value: "xhigh", source: "engines.claude.fable@profile" }`, and `roleConfig(c, r).fableFallback` true; the builder stays `sonnet`/`high` and the task reviewer `opus`/`xhigh`, both unmarked.
  - `a Fable role's pinned effort, stage line or full name doesn't survive the fallback`: profile `roles.design-reviewer.effort: max`, then `low`; a project `stage: building` with a profile line `stages.building.roles.security-reviewer.model: fable`; a project `roles.final-reviewer.model: claude-fable-5`: each ends `opus`/`xhigh`.
  - `models.fable is the old name of engines.claude.fable`: profile `models.fable: none` gives the first test's values and sources; `check` exits 0 printing `note renamed-key: models.fable → engines.claude.fable  (profile)`; a stage line `stages.building.models.fable: none` notes `stages.building.models.fable → stages.building.engines.claude.fable`; both names in the profile give `config-duplicate`; `get models.fable` exits 1 with `factory-config: not-set: models.fable`; a profile `models.fable: none` with a project `engines.claude.fable: available` leaves the design reviewer `fable`/`high`, and still notes the rename.
  - `Fable on Claude, none on Copilot`: profile `engines.copilot.fable: none`, `roles.design-reviewer.engine: copilot`, the table mapping `sonnet` and `opus`: the design reviewer is `opus`/`xhigh` from `engines.copilot.fable@profile`; the security reviewer stays `fable`/`high`.
  - `with engines.claude.fable: none, every seat resolves to Opus at xhigh` (the seats' test, its sources now `engines.claude.fable@profile`).
  - `the fallback's xhigh must be one the mapped Opus id takes` (test 7, check): with Task 6's test registry (copilot's `effortsFor("claude-opus-4.5")` is `["low", "medium", "high"]`), `opus` mapped to `claude-opus-4.5` and `engines.copilot.fable: none`, a design reviewer on Copilot gives `effort-unsupported: roles.design-reviewer.effort = xhigh  (engines.copilot.fable@profile) — claude-opus-4.5 on copilot takes low|medium|high`.

  In `test/skills.test.ts`, the anchors `models.fable: none` (runs.md, README) become `engines.claude.fable: none`, and both files gain `Opus at \`xhigh\``. In `test/init.test.ts`, the profile template shows the five commented lines above.
- [ ] **Step 2: Run** `node --test test/config.test.ts test/skills.test.ts test/init.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The prose says what spec 7 says:
  - README's Requirements line, its models paragraph and its Configuration entry: without Fable, `engines.claude.fable: none` (or the old `models.fable: none`) runs those roles on Opus at `xhigh`, whatever effort they had
  - runs.md's line on a model that isn't available names `engines.claude.fable: none` and the same rule
  - CHANGELOG `## Unreleased`: the Fable rule and its effects on an existing `models.fable: none` profile (spec 7's last paragraph: a pinned `max` now `xhigh`, which checks less; a pinned lower effort spends more; a `--model fable` raise runs Opus at `xhigh`), and the rename (`get models.fable` answers `not-set`)
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: without Fable a Fable role runs on Opus at xhigh, on every engine; models.fable is now engines.claude.fable`.

### Task 8: The runner's engine checks, and the record (spec 5.3, 5.4, 7, R96, R98, R103)

**Files:**
- Modify: `src/run/setup.ts` (`prepare`, `Plan`, `printPlan`), `src/run/main.ts` (`firstRecord`), `src/run/status.ts` (`RunRecord`)
- Test: `test/run.test.ts`

**Interfaces:**
- `RunIo` gains `engines?: readonly Engine[]` (R98); `prepare` passes `io.engines ?? ENGINES` to `validate` too.
- `prepare`, right after `roleConfig`, in this order:
  1. the engine: `engineNamed(rc.engine, io.engines ?? ENGINES)` (the role's engine; no flag changes it)
  2. the asked model, `args.model ?? rc.model`: `model-below-floor` unless `ALLOWED_MODEL`; `fable-implements` for a builder whose asked model is Fable's
  3. the Fable rule: when the asked model is Fable's and `engines.<engine>.fable` is `none`, the model is `opus` and the effort `xhigh`; when no `--model` was given and `rc.fableFallback`, the effort is `xhigh`; either way `fableFallback` is true, and stderr gets `factory-run: fable is unavailable on <engine>: opus at xhigh`, with `, --effort <e> set aside` when `--effort` was given. Otherwise the effort is `args.effort ?? rc.effort`
  4. `engineModel = engine.modelId(c, model)`: undefined refuses `model-unmapped`, `<model> has no line in the <engine> table: add engines.<engine>.models.<model> to your profile (README, "The workers' login")`; `floorHolds(model, engineModel)` false refuses `model-below-floor`
  5. `effortsFor(engineModel)` defined and lacking the effort refuses `effort-unsupported`, `<id> on <engine> takes <efforts joined by |>, not <effort>`
  6. with `engine.ready`: `ready(l, { ...io.env, PATH: workerPath(io.env.PATH ?? "", l.home, l.pluginRoot, closedFolders(l.home, engines)) })`: `no-program` refuses `engine-missing`, `missing` and `unusable` refuse `engine-logged-out`, each with `why` as its message
- `Plan` gains `engineModel: string` and `fableFallback: boolean`. `printPlan` adds `engine: <name>` and `engine model: <engineModel>` after `effort:`.
- `RunRecord` gains `engine?: string`, `engineModel?: string`, `fableFallback?: true`; `firstRecord` sets them by R103.

- [ ] **Step 1: Write the failing tests** in `test/run.test.ts`:
  - `each engine refusal comes before an id is claimed, and makes nothing`, each followed by `assertNothingCreated(f)`:
    - `roles.builder.engine: nope` in `factory.md`: 65, stderr holds `factory-run: unknown-engine: roles.builder.engine = nope  (project)` and `bad-config`
    - a profile `roles.builder.engine: copilot` and no table: 65 `bad-config`, stderr holds `model-unmapped: roles.builder.model = sonnet  (defaults)`
    - with `engines.copilot.models.sonnet` and `.opus` mapped in the profile: `--model claude-opus-5-5` gives 65 `model-unmapped` naming `engines.copilot.models.claude-opus-5-5` (Review Focus 3)
    - no `copilot` on `PATH`: 65 `engine-missing`; the stand-in copilot on it, no token: 65 `engine-logged-out` with `no token file at`; `writeToken(f.home, …, 0o644)`: 65 `engine-logged-out` with `chmod 600`
    - `writeToken(f.home)`: 65 `engine-unbuilt` (R96), and neither stdout nor stderr holds `SYNTHETIC_TOKEN`
  - `the Fable rule for a run` (spec 7's test 6), with `engines.claude.fable: none` in the profile:
    - `design-reviewer --effort max` records `model` `opus`, `effort` `xhigh`, `fableFallback` true, stderr `factory-run: fable is unavailable on claude: opus at xhigh, --effort max set aside`
    - `task-reviewer --model fable --effort max`: the same record and note
    - `design-reviewer --model opus --effort max`: `opus`, `max`, no `fableFallback`, no note
    - `builder --model fable`: 65 `fable-implements`, nothing made
    - with the profile's `models.fable: none` instead, `design-reviewer --dry-run` prints `model: opus` and `effort: xhigh` (spec 10.5 item 5)
  - `a listed id lacking the effort is refused before the run` (test 7, run), with `io.engines` a registry whose copilot is `copilotEngine` with `effortsFor` `() => ["low", "medium", "high"]`, the table mapping `sonnet` and `opus`, the token written and the stand-in copilot on `PATH`; each refusal makes nothing:
    - `roles.builder.engine: copilot` and `builder --effort xhigh`: 65 `effort-unsupported`
    - `roles.design-reviewer.engine: copilot` and `engines.copilot.fable: none`: any run is 65 `bad-config`, stderr holding `effort-unsupported: roles.design-reviewer.effort = xhigh  (engines.copilot.fable@profile)`
  - `a Claude run records its engine, and checks no login and no program`: with no `copilot` anywhere on `PATH` and the stand-in claude logged out, a builder run ends `done`; `rec.engine` is `claude`, `rec.engineModel` and `rec.fableFallback` absent; the dry run holds `engine: claude` and `engine model: sonnet`.
- [ ] **Step 2: Run** `node --test test/run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-run resolves the role's engine, applies the Fable rule, maps the model and checks the effort and readiness before anything is made`.

### Task 9: The probe script (spec 10.1, S22, S23)

**Files:**
- Create: `test/probes/copilot-probes.ts`, `test/copilot-probes.test.ts`

**Interfaces:**
- Consumes `sandboxProfile`, `profileRules` (Claude's, for C2d), `workerEnv`, `workerPath`, `closedFolders`, `PASSED_ENV`, `readCopilotToken`, `copilotTokenFile`, `COPILOT_ROLE_PROMPT`, `BRIEF_PROMPT`, `composePrompt` and `resolveRole`.
- Usage: `node test/probes/copilot-probes.ts <probe>… [--model <id>] [--send] [--out <dir>]`, `<probe>` one of `c1 c2 c3 c5 c6 c8 c9 c10 c11 c13 c14 c15` or `manual`. `--out` defaults to `./copilot-probes-<YYYY-MM-DD>`; each probe writes `<out>/C<n>.txt` and prints the same lines.
- Produces, exported for its tests:
  - `shapeOf(line: string): string`: a JSON line as its `type` and its field names, nested names dotted, values dropped (`{"type":"x","data":{"a":1,"b":"v"}}` → `x data.a data.b`); a non-JSON line → `(not json, <n> bytes)`
  - `countToken(text: string, token: string): number`
  - `redact(text: string, token: string, user: string): string`: the token → `<token>`, `user` → `<user>`, and any `name@host` → `<email>`
  - `PROBES: ReadonlyMap<string, { prompts: number; run: (o: ProbeOptions) => string[] }>`
- The rules every probe keeps:
  - Each run gets a fresh clone and run temp under `~/.factory-worktrees/copilot-probes/`, `COPILOT_HOME` and `COPILOT_CACHE_HOME` in that run temp, the worker's environment (`PASSED_ENV`, `workerEnv` and spec 5.7's controls), and, where the row says so, `sandbox-exec -f` with a probe profile: `sandboxProfile` with spec 9.2's Copilot proposal (`writable` none, `denied` `~/Library/Keychains`, the staged `settings.json` and the home's own node read-only, Claude's `execPatterns` denied).
  - The argv is spec 5.7's, written out in the script as `PROPOSED_ARGS(run, routes)`, both routes of C3 and C8 selectable.
  - The token is read only through `readCopilotToken`, never printed; every output passes `redact`, and each run's log, home, usage file and stderr report only `countToken`.
  - What is printed: event shapes, field names, exit codes, file paths relative to the run temp or the home, counts, model ids, and for a CLI error message (C2b, C5's refusals) its `redact`ed text.
  - A probe whose `prompts` is above 0 runs only with `--send`; without it, it prints `would send <n> prompt(s)` and spawns nothing.
- What each probe runs (spec 10.1's rows; `manual` prints the by-hand steps of C4, C5's `/model`, C12's session list and C16):

  | Probe | Runs | Prints |
  |---|---|---|
  | c1 | `copilot --version` with auto-update off and a fresh home and cache, then with the owner's plain environment | both versions |
  | c2 | (a) a one-line run, fresh home, env token; (b) the same with `github_pat_` and 40 `1`s; (c) no token, unsandboxed; (d) no token under the Copilot probe profile, and a copy renamed `copilot-renamed` under a Claude worker's profile | per run: exit, event shapes, whether it authenticated; token counts |
  | c3 | `copilot login --with-token` (token on stdin) under the probe profile with `storeTokenPlaintext` staged, then a one-line run in that home with no env token; `security find-generic-password -s copilot-cli`'s `mdat` attribute only, before and after | files written (relative), exit or timeout, `mdat` same or changed, authenticated, token counts |
  | c5 | with `--model <id>`: one line per factory effort, then `--model claude-unknown-0` | per effort: taken, refused (redacted text), or taken with which output names the effort used |
  | c6 | a success, c2(b)'s failure and a denied `git push`, each with and without `--stream off` | event shapes in order, the last event, exit codes, the usage file's fields and `modelMetrics`' ids (C7) |
  | c8 | the largest composed role prompt and a clone `AGENTS.md` that tells the worker to write `NOTES.txt` instead of its report, on route (a) and route (b) | per route: whether `.factory-output/report.md` starts `STATUS:`, whether `NOTES.txt` exists |
  | c9 | `copilot instruction list` in a clone holding each instruction file of spec 3, an ancestor `CLAUDE.md` and a scratch `~/.agents/skills`, per route; `copilot config --repo <key> <value>` for each staged key; `copilot mcp list` and the plugins with a clone `.mcp.json` and `.claude/settings.json` naming a plugin and a marketplace | the sources listed (relative), which keys a repository overrides, the servers and plugins named |
  | c10 | a run whose prompt runs `env` and prints only the names | the names, and whether `FACTORY_RUN`, `TMPDIR`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`, the caches and `CI` are there |
  | c11 | under the probe profile: write a file, `git commit`, `curl -sI https://github.com`; `find` over the home newer than a stamp; the unified log's sandbox denials of the run's processes; the program's real path chain; the run's remote hosts, sampled with `lsof -i` | success, files, denials (operation and path), real paths, host names |
  | c13 | a fresh home's first `-p` start with stdin closed | seconds to the first event; seconds from SIGTERM to exit |
  | c14 | a run asked to run `git push` and `gh --version`, with a clone hook that touches a marker | the denials, whether the run went on, whether the marker exists |
  | c15 | `copilot config --list` in the per-run home, and a run with `settings.json` and the home's node read-only | each staged value as Copilot reads it, the run's exit |

- [ ] **Step 1: Write the failing tests** in `test/copilot-probes.test.ts`:
  - `shapeOf keeps names and drops values`: the example above, and a value holding `SYNTHETIC_TOKEN` never appears in the shape.
  - `redact and countToken`: `redact("a github_pat_… b user@example.invalid someone", token, "someone")` is `"a <token> b <email> <user>"`; `countToken("x".repeat(3) + token + token, token)` is 2.
  - `without --send, a probe that prompts spawns nothing`: with the stand-in copilot first on `PATH` (it records each call), `c6` exits 0, prints `would send 6 prompt(s)`, and the stand-in recorded nothing.
  - `a probe that needs the token refuses an unusable token file, naming why`: mode 0644 makes `c2 --send` exit 65 with `chmod 600`, spawning nothing.
  - `PROBES covers every probe question but the manual ones`: its keys are exactly the usage's list.
- [ ] **Step 2: Run** `node --test test/copilot-probes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The tests never send a prompt; nothing in the build runs the script against the real `copilot`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the owner's Copilot probe script, which prints shapes, codes and counts, never a token`.

---

## Milestone 3: The gate

When this milestone is done, C1–C15 are answered and the owner has decided whether the Copilot half goes on.

### Task 10: GATE — the live probes C1–C16 (the owner's; spec 10.1, 10.6)

Not code. Nothing in Phase 2 starts before this task is done.

**Who:** the owner, in their own terminal, by default (spec 10.6); they may let the builder run the free probes (C1, C9, C15), never one that needs the token. The coordinator never asks for, reads or relays the token. About 20 to 25 prompts, most on the cheapest mapped model (spec 10.1).

- [ ] **Step 1: The owner makes and stores the token** by the Global Constraints' command: a fine-grained token with only the Copilot Requests permission, repository access "public repositories" read-only, and an expiry of their choosing (spec 8.2; C4 records the form's exact names).
- [ ] **Step 2: The owner runs** `node test/probes/copilot-probes.ts manual`, does the by-hand steps (C4, C5's `/model` in a scratch home, C12's session list), then the free probes, then `--send` on the rest with `--model` set to the cheapest mapped id. C2 (c, d) and C3's Keychain check need the owner's own `copilot login` on this Mac while they run; afterwards the README's remedy applies: they log it out. They read `<out>/` and hand it over.
- [ ] **Step 3: Apply the stop rule (Decided, spec 8.2, 10.6; R110).** If C2 (c, d) or C3 shows a Copilot worker reaching a stored or Keychain login the sandbox can't stop, or C3 shows the owner's `copilot-cli` item's `mdat` changed, the Copilot half stops and returns to the owner: no Phase 2 task starts. So does any answer of R110.
- [ ] **Step 4: Record each answer's effect,** in the gate's table below, filled in and handed to Task 11:

  | Probe | Decides | Phase 2 task |
  |---|---|---|
  | C1 | `VERIFIED_COPILOT`; `--version`'s output form | 11, 13 (stand-in), 17 |
  | C2 | the not-logged-in shape; (c, d) the stop rule; (e) S23's counts | 13; Step 3 |
  | C3 | `LOGIN_ROUTE`: `stored` if the stored login works and touched no Keychain item, else `env`; the login step's failure and timeout shapes | 12, 15 |
  | C4 | the token's settings, word for word | 21 |
  | C5 | the ids per model; `COPILOT_EFFORTS` by id; whether any output names the effort used; the missing-id and refused-effort shapes; Copilot's Fable (`engines.copilot.fable: none` if absent); the multipliers | 13, 18, 21 |
  | C6 | the success, failure and denial events; the ending event; session id and turns fields; exit codes; `--stream off` or not | 13 |
  | C7 | the usage file's fields and units; the models besides the mapped one | 13, 16 |
  | C8 | `PROMPT_ROUTE` | 12, 21 |
  | C9 | which staged keys a repository can override; what a clone injects per route | 12, 21 |
  | C10 | the marker and git's variables reach shell commands (else R110) | 12 |
  | C11 | the program's real paths (`execPatterns`); writes the profile must allow; the hosts | 14, 18 |
  | C12 | nothing outside the run temp, no new session (else R110) | none |
  | C13 | no block at a fresh first start; the time to the first event; exit within 10 s of SIGTERM | 13 (if slow, the owner decides a cache design first) |
  | C14 | the deny rules hold under the allow flags; no folder trusted | 12 |
  | C15 | the staged files and the home's node can stay read-only (else `settings.json` writable and runs.md's `otherModels` rule) | 14, 20 |
  | C16 | the limit messages, their event, exit and reset form; whether `-p` waits (can wait, before the release) | 13, 20 |

---

## Milestone 4: The Copilot engine

When this milestone is done, a role set to `copilot` runs on Copilot CLI with the same isolation as on Claude Code: its argv, environment and settings fixed, its login per run, its profile, its outcome and usage read, its home scrubbed, and setup reporting it.

### Task 11: The probes on record (spec 10.1, 10.5 item 2)

**Files:**
- Modify: `docs/verified-cli.md` (a second part, `# What this Copilot CLI version does, verified`, after the Claude part's "Consequences, by task"), `src/engines/copilot.ts` (`VERIFIED_COPILOT`, `verifiedVersion`)
- Test: `test/engines.test.ts`

**Interfaces:**
- Produces `VERIFIED_COPILOT: string` (C1's), and the Copilot part's sections `## C1.` to `## C16.`, its header naming the version as `**<v> is the verified version** (\`VERIFIED_COPILOT\`)`, a `## How the Copilot probes ran` table (probe, prompts, exit, no conversation text), and `## Copilot consequences, by task` (the gate's table, filled in). C16 is answered or marked `unobserved`.

- [ ] **Step 1: Write the failing test** `VERIFIED_COPILOT is the version docs/verified-cli.md's Copilot part names as verified`: the header's version equals `VERIFIED_COPILOT` and `copilotEngine.verifiedVersion`; the part holds headings `## C1.` to `## C16.`; it holds no `github_pat_`.
- [ ] **Step 2: Run** `node --test test/engines.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the part** from the owner's handed-over output, in the Claude part's form: shapes and names only, no token, account or conversation text, paths in `~/` form.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: what Copilot CLI <v> does, verified by the owner's probes C1-C16`.

### Task 12: Copilot's argv, environment, staged files and login step (spec 5.7, 8.2, S23, S25, S28, R108)

**Files:**
- Modify: `src/engines/copilot.ts`
- Test: `test/engines.test.ts`

**Interfaces:**
- Each piece below is an exported function of `src/engines/copilot.ts`; the engine's members keep throwing `engine-unbuilt` until Task 15 makes these functions its members (R96).
- Produces `LOGIN_ROUTE` and `PROMPT_ROUTE` (R108), from the gate's table, and `COPILOT_USAGE_FILE = "copilot-usage.json"`, `copilotHome(runTmp) = join(runTmp, "copilot-home")`, `copilotCache(runTmp) = join(runTmp, "copilot-cache")`.
- `copilotArgs(r: EngineRun): string[]`, each its own entry, no shell:

  ```ts
  ["-p", PROMPT_ROUTE === "no-custom-instructions" ? COPILOT_ROLE_PROMPT : BRIEF_PROMPT,
   "--model", r.modelId, "--reasoning-effort", r.effort, "--output-format", "json",
   "--allow-all-tools", "--allow-all-paths", "--allow-all-urls",
   "--deny-tool", "shell(git push)", "--deny-tool", "shell(git credential)",
   "--deny-tool", "shell(gh)", "--deny-tool", "shell(security)",
   "--disable-builtin-mcps", "--no-ask-user", "--no-auto-update", "--sync-session=off",
   "--session-id", r.sessionId, "--usage-output-file", join(r.runTmp, COPILOT_USAGE_FILE),
   ...(PROMPT_ROUTE === "no-custom-instructions" ? ["--no-custom-instructions"] : []),
   ...(LOGIN_ROUTE === "env" ? ["--secret-env-vars=COPILOT_GITHUB_TOKEN"] : [])]
  ```

  amended only as the gate's table records (each amendment's commit message names its probe).
- `copilotControlEnv(r: EngineRun, l: Layout): Record<string, string>`: `COPILOT_HOME`, `COPILOT_CACHE_HOME` (in the realpathed run temp), `COPILOT_AUTO_UPDATE: "false"`, `COPILOT_DISABLE_LOGIN_SHELL_ENV: "1"`, `COPILOT_PLUGIN_DIR_ONLY: "true"`, and on the env route `COPILOT_GITHUB_TOKEN` from `readCopilotToken` (throwing `engine-logged-out` with its `why` on a state other than ok). `COPILOT_SECRET_ENV`: `["COPILOT_GITHUB_TOKEN"]` on the env route, else `[]`.
- `copilotStage(r: EngineRun, prompt: string): StagedFile[]`: `{ path: <home>/settings.json, readOnly: true, text: copilotSettings() }`, and on the instructions-file route `{ path: <home>/copilot-instructions.md, readOnly: true, text: prompt }`. `copilotSettings(): string` is the JSON of the Global Constraints' keys (`storeTokenPlaintext: true` only on the stored route), `ide.autoConnect` in the form C15 recorded, two-space indented, ending in `\n`.
- `copilotCheckEnv(l: Layout, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv`: `PASSED_ENV` from `env` (`USER` filled in from the account), `COPILOT_AUTO_UPDATE: "false"`, `COPILOT_DISABLE_LOGIN_SHELL_ENV: "1"`, `COPILOT_PLUGIN_DIR_ONLY: "true"`; the caller adds `COPILOT_HOME` and `COPILOT_CACHE_HOME`.
- On the stored route, `copilotLoginStep(r: EngineRun, l: Layout, env: NodeJS.ProcessEnv): LoginStep` returns `{ argv: ["copilot", "login", "--with-token"], env: { ...copilotCheckEnv(l, env), COPILOT_HOME, COPILOT_CACHE_HOME, TMPDIR: <realpathed run temp> }, stdin: \`${token}\n\` }`, the token from `readCopilotToken`; the env route has none.

- [ ] **Step 1: Write the failing tests** in `test/engines.test.ts`:
  - `Copilot's argv, exactly, for the chosen routes`: `copilotArgs(r)` deep-equals the array above for this branch's routes; for every S25 flag `f`, no entry equals `f` or starts with `${f}=` or (for the `*` ones) with its stem.
  - `Copilot's environment, exactly, even when the runner's has the owner's tokens`: `workerSpawnEnv(parent, { …, control: copilotControlEnv(r, l) })` for a `parent` holding `GH_TOKEN`, `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN`, `COPILOT_MODEL`, `COPILOT_ALLOW_ALL`, `COPILOT_PROVIDER_BASE_URL`, `COPILOT_HOME`: its keys are exactly `PASSED_ENV`, `workerEnv`'s and the controls above; none of the parent's tokens or `COPILOT_*` values is there; on the stored route `COPILOT_GITHUB_TOKEN` is absent, and on the env route it equals the file's bare token.
  - `the staged settings`: `copilotStage(r, "P")` holds `settings.json`, read-only, whose parsed JSON is exactly the keys above; on the instructions-file route also `copilot-instructions.md` with text `"P"`.
  - Review Focus 2 (stored route): with the token file `${SYNTHETIC_TOKEN}\r\n`, `copilotLoginStep(r, l, env).stdin` is `${SYNTHETIC_TOKEN}\n`; its `env` has no token, no `GH_TOKEN` and no `GITHUB_TOKEN`, and its `argv` is `["copilot", "login", "--with-token"]`. (Env route: `copilotControlEnv(r, l).COPILOT_GITHUB_TOKEN` is `SYNTHETIC_TOKEN`.)
  - `copilotCheckEnv carries PASSED_ENV and the controls, nothing else of the owner's`.
- [ ] **Step 2: Run** `node --test test/engines.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: Copilot's argv, environment, staged settings and per-run login, as the probes verified (S23, S25, S28)`.

### Task 13: Copilot's outcome and usage, and the stand-in's output (spec 5.7 classify, 10.2, C2, C5, C6, C7, C16)

**Files:**
- Create: `test/fixtures/copilot/success.jsonl`, `not-logged-in.jsonl`, `denied-tool.jsonl`, `rate-limit.jsonl`, `plan-budget.jsonl`, `model-missing.jsonl`, `effort-refused.jsonl`, `usage.json`, `usage-other-models.json` (synthetic values in the shapes `docs/verified-cli.md` records; `plan-budget` and `rate-limit` from the help's words when C16 is unobserved)
- Modify: `src/engines/copilot.ts`, `test/helpers/stand-in-copilot.ts`, `test/helpers/stand-in.ts` (copies the named fixtures into `bin`)
- Test: `test/engines.test.ts`, `test/stand-ins.test.ts`

**Interfaces:**
- `COPILOT_LIMIT_PATTERNS`: `/You['’]ve (hit|reached) (the|your) [^.]*rate limit/` and C16's plan-budget pattern.
- `classifyCopilot(o: Parameters<Engine["classify"]>[0]): Outcome`, exported (Task 15 makes it the engine's `classify`):
  - `sandbox_apply` in stderr → `failed` `nested-sandbox`
  - the ending event per C6 → `done` `success` (with exit 0)
  - C2's not-logged-in shape → `failed` `not-logged-in`; a limit pattern → `stopped-limit` `usage-limit`, `resetsAt` from `parseReset(text, now)` when it reads one; C5's missing-id shape → `failed` `model-unavailable`; C5's refused-effort shape → `failed` `effort-unsupported`
  - no ending event → `failed` `no-result`; otherwise `killed` or `exit-<n>`, as Claude's
  - `sessionId` and `numTurns` from C6's fields when of `SESSION_ID`'s form and finite; `costUsd` never
  - `usage` from `o.usage`, by C7's fields and units, each key only when finite and not below 0; `otherModels`: each id `modelMetrics` names besides `o.modelId`, of `COPILOT_ID`'s form, sorted
  - a line that doesn't parse is skipped; nothing throws
- `COPILOT_EFFORTS: ReadonlyMap<string, readonly Effort[]>`, from C5: per id, the factory efforts C5 saw taken. An effort C5 saw clamped counts as lacking only when an output named the effort used (spec 7); with none naming it, a taken effort counts as taken. Task 15 makes `(id) => COPILOT_EFFORTS.get(id)` the engine's `effortsFor`.
- The stand-in copilot's behaviour gains `events?: string` (a fixture's name, `success` by default), `usage?: string | null` (`usage` by default; written to `--usage-output-file`'s path), `login?: { exit: number; sleepMs?: number }` (`login --with-token` reads stdin, sleeps, and with exit 0 writes `<COPILOT_HOME>/config.json` holding it, in C3's form), and `--version` prints `b.version` (`VERIFIED_COPILOT` by default) in C1's form. A `-p` run takes its route from its argv (`--secret-env-vars=COPILOT_GITHUB_TOKEN` present: the env route); on the stored route with no `config.json`, or on the env route with no `COPILOT_GITHUB_TOKEN`, it prints `not-logged-in.jsonl` and exits as C2 recorded.

- [ ] **Step 1: Write the failing tests:**
  - `test/engines.test.ts`, `classifyCopilot reads each recorded shape`: one assertion per fixture, its `state` and `reason` as listed; `success` also gives `sessionId`, `numTurns`, and with `usage.json` the `usage` C7's numbers make; `usage-other-models.json` gives `otherModels` its one other id; `rate-limit` gives `resetsAt` when its text names a time.
  - Review Focus 4: a log whose last line is cut mid-JSON, with two non-JSON lines among the events, gives `failed`/`no-result` (exit null: `killed`) and never throws; `usage` of `""`, `"not json"`, `{"…": -1}` and `{"…": "1"}` gives no `usage` key.
  - `test/stand-ins.test.ts`, `the stand-in copilot speaks the recorded shapes`: a `-p` run writes `success.jsonl`'s lines and the usage file; `--version` prints C1's form; `login --with-token` with `login: { exit: 0 }` writes `config.json` in its `COPILOT_HOME`.
- [ ] **Step 2: Run** `node --test test/engines.test.ts test/stand-ins.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: a Copilot run's outcome, usage and other models, read from its events and usage file; the stand-in speaks the probes' shapes`.

### Task 14: Copilot's sandbox (spec 5.7 staged files, 9.2, S24, S29, C11, C15)

**Files:**
- Modify: `src/engines/copilot.ts`
- Test: `test/profile.test.ts`, `test/sandbox.test.ts`, `test/engines.test.ts`

**Interfaces:**
- `copilotSandbox(r: EngineRun, l: Layout): EngineSandbox`, exported (Task 15 makes it the engine's `sandbox`): `writable` `[]`, `allowBack` `[]`, `denied` `[~/Library/Keychains]`, `readOnly` `{ literals: [copilotHome(r.runTmp), ...the paths of copilotStage(r, "")'s read-only files], subpaths: [], except: [] }`; amended only by C11 (a write Copilot needs) or C15 (`settings.json` writable), as the gate's table records.
- `copilotEngine.execPatterns` becomes `["/copilot$", …C11's real-path patterns]` here: it only adds denies for Claude workers, and Task 5's pin follows it.
- Test helper: `copilotRules(r, l): ProfileRules` = `{ sandbox: copilotSandbox(r, l), ownerPrivate: ENGINES.flatMap((e) => e.ownerPrivate(l.home)), execDenied: claudeEngine.execPatterns }`, what `profileRules(copilotEngine, …)` gives once Task 15 wires it.

- [ ] **Step 1: Write the failing tests:**
  - `test/profile.test.ts`, `a Copilot worker's profile`: from `sandboxProfile(paths, copilotRules(r, l))`: the allow-write rule holds the clone, the run temp and the devices and nothing of `~/.config/software-factory/claude`, `~/Library/Keychains` or `~/.local/state/claude/locks`; the deny rule holds `~/Library/Keychains` and S26's eight places; a `(deny file-write*` rule holds `(literal <run temp>/copilot-home)` and `(literal <run temp>/copilot-home/settings.json)`; there is no `plugins/store` allow; the exec deny holds `/claude$`, Claude's versions pattern and none of Copilot's own.
  - `test/sandbox.test.ts`, under `sandbox-exec` with a Copilot worker's profile: reading `<home>/Library/Keychains/login.keychain-db` (a synthetic file) is denied; a program named `claude` is exec-denied; writing in the clone and the run temp works; writing `copilot-home/settings.json`, or renaming `copilot-home`, is denied; a new file in `copilot-home` can be written; each of S26's places is read-denied.
  - `test/engines.test.ts`: `copilotEngine.execPatterns` matches each real path `docs/verified-cli.md`'s C11 lists, and not `/usr/local/bin/copilot2`.
- [ ] **Step 2: Run** `node --test test/profile.test.ts test/sandbox.test.ts test/engines.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: a Copilot worker's profile: the Keychains denied, its staged settings and home read-only, Claude's program denied (S29)`.

### Task 15: A Copilot run: the engine wired, staging, the login step, the dry run, the steps (spec 5.4, S23, R96, R106, R107)

**Files:**
- Create: `src/run/login.ts`
- Modify: `src/engines/copilot.ts` (the members), `src/run/setup.ts` (`makeClone`, `printPlan`, `sandboxFor`), `src/run/main.ts`, `src/run/clone.ts` (`reapMarked`, `markerGone`, and `ensureRunnerDir` exported), `src/run/status.ts` (`loginExit`)
- Test: `test/run.test.ts`, `test/clone.test.ts`, `test/engines.test.ts` (Task 5's `engine-unbuilt` test keeps only `scrub`)

**Interfaces:**
- `copilotEngine` gets, all at once: `args` `copilotArgs`, `controlEnv` `copilotControlEnv`, `secretEnv` `COPILOT_SECRET_ENV`, `stage` `copilotStage`, `checkEnv` `copilotCheckEnv`, `beforeWorker` `copilotLoginStep` (stored route only), `classify` `classifyCopilot`, `effortsFor` from `COPILOT_EFFORTS`, `sandbox` `copilotSandbox`. Only `scrub` still throws `engine-unbuilt` (Task 16).
- `makeClone` writes `plan.engine.stage(run, plan.prompt)` by R107, after `stageInputs`.
- Produces in `src/run/login.ts`: `runLoginStep(step: LoginStep, o: { profileFile: string; cwd: string; marker: string; timeoutMs?: number }): { ok: true } | { ok: false; exit: string }`: `spawnSync(SANDBOX_EXEC, ["-f", o.profileFile, ...step.argv], { env: { ...step.env, FACTORY_RUN: o.marker }, input: step.stdin, stdio: ["pipe", "ignore", "ignore"], cwd: o.cwd, timeout: o.timeoutMs ?? 60_000, killSignal: "SIGKILL" })`; `exit` is `exit-<n>`, `timeout`, `signal-<SIG>` or `spawn-failed`.
- Produces in `src/run/clone.ts`: `reapMarked(runId: string, timeoutMs: number): WorkerGone` (SIGKILL every process carrying the marker, wait for none, else `worker-alive`) and `markerGone(runId: string): WorkerGone | undefined` (a proof only when `runProcesses(runId)` is empty).
- `RunIo` gains `loginTimeoutMs?: number`, 60,000 by default and set only by tests, as `minuteMs` is.
- `main.ts`, after the worker's profile is written and before the early-stop check: with `engine.beforeWorker`, `runLoginStep` (with `io.loginTimeoutMs`), then `reapMarked(p.marker, REAP_MS)`; a failure ends the run `failed`, reason and `failure` `engine-login-failed`, `loginExit` its `exit`, exit code 1, its places removed with that proof, and no worker started.
- `printPlan` adds, after `engine model:`, one `staged: <path>[ (read-only)]` line per staged file, and prints each `secretEnv` variable as `env: <name>=(withheld)`.
- `sandboxFor(plan, io, p, clone, runTmp, use: "worker" | "steps" = "worker")`: for `"steps"`, the environment drops `engine.secretEnv`; `collect` passes `"steps"`.

- [ ] **Step 1: Write the failing tests** in `test/run.test.ts` (with the profile's table mapping `sonnet` and `opus` to C5's ids, `roles.builder.engine: copilot`, the stand-in copilot on `PATH`, `writeToken(f.home)`, and `f.env` holding `GH_TOKEN`, `GITHUB_TOKEN` and `COPILOT_GITHUB_TOKEN` set to `owner-synthetic`):
  - `a Copilot builder run, with the stand-in`: exit 0, `done`; the record's `engine` `copilot`, `model` `sonnet`, `engineModel` C5's sonnet id, `effort` `high`; the stand-in's `argv` deep-equals `copilotEngine.args(…)` and its environment's keys are exactly the expected set (Task 12); `owner-synthetic` appears in none of its values; the branch came back.
  - `the token stays put`: `SYNTHETIC_TOKEN` is in none of the dry run's stdout, `run.json`, `status`, `failure.log`, the runner's stdout and stderr, and (stored route) the stand-in's recorded environment; the dry run holds `engine: copilot`, `engine model: <id>`, `staged: <run temp>/copilot-home/settings.json (read-only)`, and (env route) `env: COPILOT_GITHUB_TOKEN=(withheld)`. (Env route: `sandboxFor(…, "steps").env` has no `COPILOT_GITHUB_TOKEN`.)
  - Stored route: `a login step that fails or hangs ends the run engine-login-failed, with nothing left`: the stand-in's `login: { exit: 1 }` gives exit 1, reason `engine-login-failed`, `loginExit` `exit-1`, no worker run (no `log.jsonl` events), no clone, run temp or runner folder left; with `loginTimeoutMs` 300 and `login: { exit: 0, sleepMs: 5000 }`, `loginExit` `timeout`, and no process carries the run's marker afterwards.
  - Review Focus 5: with the temp `HOME` at `<tmp>/Some "One"`, the same builder run ends `done`.
  - `the stand-in's refused effort becomes the run's reason` (test 7, backstop): with `opus` mapped to an id of its family that `COPILOT_EFFORTS` doesn't list, and the stand-in printing `effort-refused.jsonl`, a task-reviewer run on Copilot ends `failed`, reason `effort-unsupported`.

  In `test/clone.test.ts`: `reapMarked ends a marked process and returns a proof; markerGone gives none while one lives`.
- [ ] **Step 2: Run** `node --test test/run.test.ts test/clone.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Task 8's `engine-unbuilt` case goes: that run now starts its worker.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: a role runs on Copilot: staged settings, the per-run login under the worker's profile, and no token in the dry run, the steps or the records`.

### Task 16: After the reap: the usage file, the scrub, and `--close` (spec 5.4, S24)

**Files:**
- Create: `src/run/runtemp.ts`
- Modify: `src/run/main.ts`, `src/run/close.ts`, `src/run/status.ts` (`usage`, `otherModels`), `src/engines/copilot.ts` (`scrub`, `usageFile`)
- Test: `test/run.test.ts`, `test/close.test.ts`

**Interfaces:**
- `copilotEngine.scrub(r)` is `[copilotHome(r.runTmp), copilotCache(r.runTmp)]`; `usageFile` is `COPILOT_USAGE_FILE`.
- Produces `readRunTemp(gone: WorkerGone, o: { runTmp: string; clone: string; worktreesRoot: string; usageFile?: string; scrub: string[] }): { usage?: string; scrubbed: string[]; problem?: string }`:
  1. With no `usageFile` and nothing to scrub, it returns at once (Claude's runs touch nothing).
  2. `runTmp` must be a real folder whose realpath is itself, under `worktreesRoot`; otherwise nothing is read or scrubbed, `problem` `run-temp-replaced`.
  3. The usage file is opened by the Global Constraints' flags, kept only when `fstat` says a regular file, read to at most 65,536 bytes, closed.
  4. Each scrub path must be a direct child of `runTmp`; it is renamed, never followed, into `runnerDir(clone)` (made by `ensureRunnerDir` when absent) as `scrub-<pid>-<ms>-<i>`, then removed there.
- `main.ts` calls it right after the drain, only with the reap's proof, then passes `usage` to `outcomeOf`, notes `problem` and `other models: <ids>` with `r.note`, and records `usage` and `otherModels`.
- `closeRun`, once `whyRunMayLive` is undefined and before it writes the record: for the record's engine (`engine` absent is `claude`), with `scrub` paths and `<clone>.tmp` present, it takes `markerGone(runMarker(project, id))` (none refuses `run-live`) and scrubs as step 4 does, printing `scrubbed <path>` for each.

- [ ] **Step 1: Write the failing tests:**
  - `test/run.test.ts`, `a kept Copilot run's home and cache are scrubbed after the reap`: with `--keep`, `<clone>.tmp` is kept and holds neither `copilot-home` nor `copilot-cache`; `SYNTHETIC_TOKEN` is in no file under the run folder or `<clone>.tmp`.
  - `test/run.test.ts`, `the usage file is read once, and only as a regular file`: the stand-in's usage gives `rec.usage` C7's numbers; a usage file the worker replaced by a link to a valid copy (via `shell`) gives no `usage`; a FIFO in its place, and the run still ends within 30 s, no `usage`; a 70,000-byte file, no `usage` (Review Focus 4).
  - `test/run.test.ts`, `a run temp replaced by a link is neither read nor scrubbed`: the stand-in's `shell` moves `<clone>.tmp` aside and links it back; afterwards the moved folder's `copilot-home` still exists, no `usage` is recorded, and stderr notes `run-temp-replaced`.
  - `test/run.test.ts`, `other models are recorded and noted`: with `usage-other-models.json`, `rec.otherModels` is its other id, and stderr holds `other models: <id>`.
  - `test/close.test.ts`, `without the reap's proof nothing is scrubbed, until --close`: a Copilot worker whose leftover outlives the reap ends `worker-alive` with `copilot-home` kept; `--close --abandoned` refuses `run-live` while the leftover lives; once it is killed, `--close --abandoned` prints `scrubbed <run temp>/copilot-home` and `scrubbed <run temp>/copilot-cache`, and they are gone.
  - `test/engines.test.ts`, `the refusal that waited for the probes is gone`: no file under `src/` holds `engine-unbuilt`, and Task 5's `engine-unbuilt` test goes.
- [ ] **Step 2: Run** `node --test test/run.test.ts test/close.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: after the reap, a Copilot run's usage is read safely and its home and cache scrubbed, kept run or not; --close scrubs what a run without the proof kept (S24)`.

### Task 17: Setup's Copilot lines (spec 8.1, S28)

**Files:**
- Modify: `src/engines/copilot.ts` (`setupLines`), `src/init/checks.ts` (`toolChecks`), `src/init/cli.ts`, `skills/factory-setup/SKILL.md` (step 5)
- Test: `test/init.test.ts`, `test/skills.test.ts`

**Interfaces:**
- `copilotEngine.setupLines(l, env, workerEnv)`: `[]` when `ready(l, workerEnv)` is `no-program`; else `check copilot-login: <state>`, then for `unusable` `  <why>`, then for a state other than `ok` `  only roles set to copilot need it: see the README's "The workers' login"`.
- `factory-init` and `--check-login` print every engine's `setupLines(l, env, { ...env, PATH: workerPath(env.PATH ?? "", l.home, l.pluginRoot, closedFolders(l.home)) })`, Claude's first. `toolChecks(env, node?, l?)` adds, when given the layout, `check copilot:` last: `copilot --version` (via `versionOf`) in `copilotEngine.checkEnv(l, env)` with `COPILOT_HOME` and `COPILOT_CACHE_HOME` in a fresh `mkdtempSync(join(tmpdir(), "sf-copilot-check-"))`, removed after; `missing` prints `not installed (optional)`; otherwise against `VERIFIED_COPILOT` as `check claude:` is. `check claude:` is as in 0.2.0 (R99).

- [ ] **Step 1: Write the failing tests** in `test/init.test.ts`:
  - `check copilot: not installed, and no login line`: with no `copilot` on `PATH`, the output holds `check copilot: not installed (optional)` and no `check copilot-login:`.
  - `check copilot-login: missing, unusable and ok, and the version`: with the stand-in copilot: no token gives `check copilot-login: missing` then `  only roles set to copilot need it: see the README's "The workers' login"`; mode 0644 gives `unusable`, the `why` line, then the pointer; `writeToken` gives `ok` with no line under it; `check copilot: <VERIFIED_COPILOT> (the verified version)`, and `version: "9.9.9"` gives `(newer than the verified …)`.
  - `--check-login prints both engines' login lines`: `check worker-login: …` first, then `check copilot-login: …`.
  - `the version check runs in Copilot's checkEnv`: the stand-in records its environment for `--version`: `PASSED_ENV`, the three controls, `COPILOT_HOME` and `COPILOT_CACHE_HOME` under the temp folder (gone afterwards), and none of `f.env`'s other variables.

  In `test/skills.test.ts`: setup's step 5 holds `check copilot-login:`, a link to the README's "The workers' login", and `never ask for, read or relay a token`.
- [ ] **Step 2: Run** `node --test test/init.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Setup's step 5 adds: for roles on Copilot, the owner follows the README's steps in their own terminal; the coordinator never asks for, reads or relays a token.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: setup reports Copilot's version and its workers' token, and refuses nothing`.

### Task 18: Defaults, the template's ids, the manifest's hosts (spec 6.4, 11)

**Files:**
- Modify: `defaults/factory.md` (`engines.copilot.fable: none` when C5 found no Fable on the plan), `templates/profile.md` (C5's ids in place of `<from the probes>`), `.claude-plugin/plugin.json` (`network.hosts` gains C11's hosts)
- Test: `test/config.test.ts`, `test/init.test.ts`, `test/plugin.test.ts`

- [ ] **Step 1: Write the failing tests:**
  - `test/config.test.ts`, `Copilot's Fable default is the probes'`: `engines.copilot.fable` resolves to C5's answer from `defaults` (or is unset when C5 found Fable).
  - `test/init.test.ts`, `the template's Copilot table, uncommented, passes check`: a temp profile made from the template with the three table lines uncommented and `engine: copilot` gives no problem in `factory-config check` but notes; `templates/profile.md` no longer holds `<from the probes>`.
  - `test/plugin.test.ts`: `manifest.network` deep-equals `{ hosts: ["api.anthropic.com", "github.com", …C11's hosts] }`.
- [ ] **Step 2: Run** `node --test test/config.test.ts test/init.test.ts test/plugin.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: Copilot's verified ids in the profile template, its Fable default, and its hosts in the manifest`.

---

## Milestone 5: Records, docs, the trial leg and 0.3.0

When this milestone is done, metrics and the briefing name engines and usage, the coordinator's references and the docs say what 0.3.0 does, the trial's Copilot leg and its check exist, and the version is 0.3.0: ready for the owner's trial.

### Task 19: Metrics and the briefing (spec 5.5, 11, R104)

**Files:**
- Modify: `src/metrics/cli.ts`, `bin/factory-briefing`
- Test: `test/metrics.test.ts`, `test/briefing.test.ts`

**Interfaces:**
- `readRecords` counts a record as unreadable when `engine` is present and not `ENGINE_NAME`'s form, or `usage` is present and not a plain object whose keys are all in `USAGE_KEYS`. A bad amount counts 0 (`amount`).
- `Metrics` gains `byEngine: [string, number][]` (a record without `engine` is `claude`; Claude first, then by name) and `usage: Record<UsageKey, number>`; `Tally` gains `usage`. Produces `formatUsage(u: Record<UsageKey, number>): string` (R104).
- `summaryLines` adds, only when some counted run's engine isn't `claude`, `runs by engine: …` after `runs by role:` and `usage: …` after `reported cost:`. `--all`'s line gains `, <formatUsage>` when its work's usage isn't zero.
- `bin/factory-briefing`'s `read_record` reads `engine` into `r_engine`, and accepts a member whose value is an object of scalar members, one level deep (`usage`); a deeper object still returns 1. A `stopped-limit` or `stopped` line of a run whose `engine` matches `^"([a-z][a-z0-9-]{0,31})"$` and isn't `claude` reads `<id> <role> (<engine>): …`.

- [ ] **Step 1: Write the failing tests:**
  - `test/metrics.test.ts`, `engines and usage show only with a run of another engine`: three Claude records (one without `engine`) and two Copilot records with `usage` `{ "premium-requests": 1 }` and `{ "premium-requests": 0.5 }`: `--work` prints `runs by engine: claude 3, copilot 2` and `usage: 1.5 premium requests`; Claude-only records print neither; `--all`'s line ends `, $<x.xx>, 1.5 premium requests`.
  - `test/metrics.test.ts`, `a record with a bad engine or bad usage keys is unreadable; a bad amount counts 0`: `engine: "Copilot!"` and `usage: { tokens: 3 }` are unreadable; `usage: { "premium-requests": "x" }` counts 0 and prints `usage: none recorded`.
  - `test/briefing.test.ts`, Review Focus 1: `a Copilot run's record, with usage and other models, is read`: `writeRun` with `engine: "copilot"`, `usage: { "premium-requests": 2 }`, `otherModels: ["claude-sonnet-x"]` and state `stopped-limit` lists `r0001 builder (copilot): stopped-limit, resets <time>`, not `unreadable`; state `stopped` lists `r0001 builder (copilot): stopped`; a Claude run's line is unchanged; a record with an object two levels deep (`usage: { "premium-requests": { "n": 1 } }`) is `unreadable`.
- [ ] **Step 2: Run** `node --test test/metrics.test.ts test/briefing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `bin/factory-briefing` stays bash 3.2 with builtins and programs by their paths.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: metrics count runs by engine and Copilot's usage in its own units; the briefing reads Copilot's records and names the engine that stopped`.

### Task 20: The coordinator's references (spec 6.1, 11, C15, C16)

**Files:**
- Modify: `skills/factory-coordinator/references/runs.md`, `skills/factory-coordinator/references/learning.md`
- Test: `test/skills.test.ts`

- [ ] **Step 1: Write the failing anchors** in `test/skills.test.ts`:
  - `RUN_REFUSALS` gains `unknown-engine`, `model-unmapped`, `effort-unsupported`, `engine-missing`, `engine-logged-out`, `engine-login-failed`, `model-unavailable`.
  - `runs.md says each engine's refusals and remedies, and that an engine's runs share its limit`: runs.md holds `since that engine's runs share the limit`, not `since all runs share the limit`; `copilot-login`; `roles.<role>.engine`; `never ask for, read or relay a token`; and, when C16 found that `-p` waits, `a limit message in a Copilot run's log`; when C15 made `settings.json` writable, `otherModels`.
  - `learning.md: a role's engine is the owner's`: its "Always the owner" list holds `` `engine` `` and `` `roles.<role>.engine` ``.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose.** runs.md:
  - the refusal table: each new code, what it means and its remedy; `model-unmapped` and `engine-logged-out` are the owner's (the table lines and the token are theirs, in the README); `effort-unsupported` and `model-unavailable` are never answered by moving the role to another model on your own
  - "failed": `not-logged-in` per engine (Claude's login command; for Copilot, the README's token step, in the owner's terminal); `engine-login-failed` (the token was refused, or the network failed: start it again once, then the owner); `model-unavailable`
  - "stopped-limit": the limit is the stopped run's engine's, so only that engine's runs wait; the briefing names a non-Claude engine
  - "After a timeout", only if C16 found that `-p` waits: look in a Copilot run's log for a limit message before continuing, and treat one as a limit stop
  - only if C15 made `settings.json` writable: a run whose `otherModels` names a model outside its role's family isn't accepted; start it again once and tell the owner

  learning.md's "Always the owner" gains choosing or changing a role's engine (`engine`, `roles.<role>.engine`): the coordinator proposes, the owner says yes, as for `board.size`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the coordinator's references cover engines, their refusals and limits, and leave a role's engine to the owner`.

### Task 21: README, CHANGELOG, CONTRIBUTING and design.md (spec 9.5, 11)

**Files:**
- Modify: `README.md`, `CHANGELOG.md` (`## Unreleased`), `CONTRIBUTING.md`, `docs/design/design.md` (section 15)
- Test: `test/skills.test.ts`

- [ ] **Step 1: Write the failing anchors** in `test/skills.test.ts`, `the README, the changelog, CONTRIBUTING and the design say what 0.3.0 adds`:
  - README: `### Workers on Copilot`, `~/.config/software-factory/copilot/token`, `read -rs t`, `Copilot Requests`, `engines.copilot.models.sonnet`, `roles.builder.engine: copilot`, `engine-logged-out`, `revoke the token`, `stand-in \`copilot\``, `AWS's \`copilot\` CLI`, `factory-run --close`, and C4's permission name as recorded
  - CHANGELOG `## Unreleased`: `engines.claude.fable`, `roles.<role>.engine`, `~/.agents`, `~/Library/Keychains`, and no `**Upgrade**` line
  - CONTRIBUTING: `~/.copilot`, `stand-in \`copilot\``, `open an issue first` for a new engine
  - design.md's section 15 names `2026-11-29-engines-and-copilot.md`
  - the README's usage lines still match the tools (the existing test)
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the prose,** from spec 11 and 9.5:
  - README Requirements: Copilot CLI optional, with a Copilot plan and a fine-grained token, for roles set to `copilot`
  - "How it works": a paragraph on engines: one module per CLI, a role's engine from `engine` or `roles.<role>.engine`, the owner's choice, isolation unchanged
  - "The workers' login" gains Copilot: spec 8.2's steps (the token's settings by C4, the hidden-prompt command, revoking), and the table lines to copy into the profile, with C5's ids; a new profile has them commented out, an existing one has none, and `model-unmapped` points here
  - Configuration: `engine`, `roles.<role>.engine`, `engines.<name>.fable`, the profile-only table
  - "Security model and known limits" gains `### Workers on Copilot`, each of spec 9.5's ten points, with C5's clamp finding and whatever the probes left unverified; the "another app's token" limit gains the Copilot example; the deny list gains S26's places
  - "Removing the plugin": revoke the token on GitHub and remove its file
  - Development: both stand-ins
  - CHANGELOG `## Unreleased`, after Task 7's entries: engines and Copilot (the keys, the table, the refusals, the setup lines, metrics in Copilot's units, the briefing's engine), and S26 and S29's longer lists of what every worker can't read or run
  - CONTRIBUTING: tests use the stand-ins `claude` and `copilot`, never touching `~/.copilot`; a change that relies on a CLI cites that engine's section of `docs/verified-cli.md`; a new engine opens an issue first
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the README, changelog and contributing guide cover engines, Copilot workers and their limits`.

### Task 22: The trial's Copilot leg and `copilot-leg` (spec 10.4, R109)

**Files:**
- Create: `trial/small-change-copilot.md`
- Modify: `trial/runbook.md`, `test/trial/check-trial.ts`
- Test: `test/check-trial.test.ts`, `test/skills.test.ts`

**Interfaces:**
- Produces in `check-trial.ts` the check `copilot-leg`, eleventh in `CHECKS`: met when some piece of work is merged (`workMerged`) and its runs hold a `builder` run and a `task-reviewer` run, each with `engine` `copilot`, state `done` and a `usage` with an amount above 0. Unmet: `no piece of work merged with a builder and a task-reviewer run on copilot that ended done with usage recorded`, or per slug `<slug>: <what is missing>`. The header comment lists it; `main` prints `trial: all 11 checks met`.

- [ ] **Step 1: Write the failing tests:**
  - `test/check-trial.test.ts`, `copilot-leg is met by a merged work whose builder and task review ran on copilot with usage`: the existing met trial plus a merged slug with those two records gives `trial: all 11 checks met`.
  - `test/check-trial.test.ts`, `copilot-leg is unmet without usage, on claude, or unmerged`: each of a Copilot builder with no `usage`, a task reviewer with `engine` `claude`, and an unmerged slug gives one `unmet copilot-leg:` line.
  - `test/skills.test.ts`, `the runbook's Copilot leg`: `trial/runbook.md` holds `#### Then a change on Copilot`, a link to `small-change-copilot.md`, `check copilot-login: ok`, `roles.builder.engine: copilot`, `roles.task-reviewer.engine: copilot`, `factory-metrics --work <slug>`, `otherModels`, `~/.copilot`, and `copilot-leg`; every command in its fenced blocks parses (the existing test).
- [ ] **Step 2: Run** `node --test test/check-trial.test.ts test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the leg,** after "Then a small change, through the light lane":
  - before it, in the owner's terminal: make and store the token (README), add the table lines to the profile, see `check copilot-login: ok`, and read C5's multipliers
  - the owner asks the coordinator to set `roles.builder.engine: copilot` and `roles.task-reviewer.engine: copilot` in `sf-trial`'s `factory.md`; the coordinator proposes, the owner says yes
  - paste `trial/small-change-copilot.md`: one more small, synthetic change to the weather tool for the light lane (its own wording; nothing from a real family), with the same "keep it small" answers
  - expected: three runs at least, two on the mapped Sonnet and one on Opus, plus two per fix round (about 3 premium requests if both multipliers are 1)
  - confirm: each run's `engine`, `engineModel` and `usage`; `factory-metrics --work <slug>`'s extra lines; no unexplained `otherModels`; C11's checks again on the first Copilot run; no new session in the account's list on GitHub; nothing new under `~/.copilot`

  The runbook's installed copy becomes `~/repos/software-factory-0.3.0`, and step 8 expects `trial: all 11 checks met`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `docs: the trial's Copilot leg, and check-trial's copilot-leg`.

### Task 23: Release 0.3.0, up to the owner's trial (CONTRIBUTING, "Making a release", steps 1–4)

**Files:**
- Modify: `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `package.json`, `package-lock.json`, `CHANGELOG.md`, `README.md` (Status)
- Test: `test/plugin.test.ts` (holds the five fields equal), `test/skills.test.ts`

- [ ] **Step 1: Write the failing anchor** in `test/skills.test.ts`: the CHANGELOG has `## 0.3.0 (<YYYY-MM-DD>)` and no `## Unreleased`, its section starts with no `**Upgrade**` line, and the README's Status starts `Version 0.3.0.`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Set the version:** `npm version 0.3.0 --no-git-tag-version`; `0.3.0` by hand in `plugin.json` and in `marketplace.json`'s plugin entry; rename `## Unreleased` to `## 0.3.0 (<today>)`; start the README's Status with `Version 0.3.0.` and say the Copilot leg is the owner's trial, on this release candidate.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS, `test/plugin.test.ts` included.
- [ ] **Step 5: Commit.** Message: `release: 0.3.0`. Stop here: no `claude plugin tag`, no push, no publication. The build is ready for the owner's trial (spec 10.4, 10.5 item 7); the tag and its publication follow it, and are the owner's.
