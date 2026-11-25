# Software Factory Implementation Plan

> This is the plan the plugin was built from.
> Section 15 of the design (`docs/design/design.md`) records later decisions.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code plugin that sets up a software factory for a project and runs the project through it. The owner talks to one coordinator session. The coordinator starts sandboxed headless worker sessions, one per role, and each worker sees only its brief, its role prompt and a private clone of the product repo.

**Architecture:** The plugin ships two skills (setup, and the coordinator's operating manual), a `/factory-setup` command, a session-start hook, a library of role prompts, `defaults/factory.md`, and small command-line tools:
- `factory-run` starts one worker. It gives the worker a neutral run id, a clone of the product repo with alternates, a `sandbox-exec` profile and a clean environment, then runs `claude -p`, writes the status files, and brings the worker's branch back through a bundle.
- `factory-guard` is the leak check.
- `factory-config` reads the layered settings.
- `factory-init` creates the workspace and the product repo.
- `factory-metrics` counts a milestone's runs.
- `factory-briefing`, in bash, is the start-up hook, and the check-ins run it too.

The coordinator skill reuses superpowers' process, but it starts every worker through `factory-run`.

**Tech Stack:**
- Node ≥ 26.3 running TypeScript by type stripping: strict ESM, no build step, no runtime dependencies. The dev-only dependencies are `typescript@7.0.2` and `@types/node@26.6.5`.
- `node:test` for the tests.
- bash 3.2 (`/bin/bash`) for the hook.
- macOS `/usr/bin/sandbox-exec`.
- git ≥ 2.40.
- Claude Code CLI 2.1.330.

**Spec:** `docs/design/design.md`. It is the authority, and "design §N" below refers to it. Where this plan departs from it, a ruling below says so and why.

## Global Constraints

**Platform and code**
- macOS only (design §2). Node ≥ 26.3 (`engines` in `package.json`). Scripts run from the repo with no build.
- TypeScript is strict ESM with erasable syntax only (no `enum`, `namespace` or parameter properties). Relative imports end in `.ts`, and type-only imports are written `import type`. No `any`.
- No runtime dependencies. Pin versions exactly. `.npmrc` holds `ignore-scripts=true`, `save-exact=true` and `min-release-age=7`.
- Each CLI parses its flags with `util.parseArgs` (`strict: true`, `allowPositionals: true`) and exports its parser (`parse<Name>Args(argv: string[]): <Name>Args`). A usage error prints the usage and exits 64.
- `bin/<tool>` is a POSIX sh shim: `here=$(cd "$(dirname "$0")" && pwd -P); exec node "$here/../src/<tool-dir>/cli.ts" "$@"`. The exception is `bin/factory-briefing`, which is bash.

**Tests**
- Tests run with `node --test`. They use temp folders and temp git repos only, with `HOME` set to a temp folder and a fake `claude` first on `PATH`.
- They never run the real `claude`, never push, and never touch the owner's real `~/.claude`, `~/factories`, `~/.factory-worktrees` or `~/.config`.
- Tests that need `sandbox-exec` skip when `process.platform !== "darwin"`.
- Fixtures are synthetic. No real personal data.

**Writing rules**
- Run records and tool output carry ids, codes, counts and durations, never the content of briefs, reports or scenarios. The one exception is `runs/<id>/log.jsonl`: it is the worker's transcript, and it lives in the workspace, which only the coordinator reads.
- Prompts and docs use they/them for people. No terms-of-service talk.

**Roles (design §5.2).** These are the defaults in `defaults/factory.md`:

| Role | Default model, effort |
|---|---|
| architect | `opus`, `xhigh` |
| design-checker | `opus`, `high` |
| design-reviewer | `fable`, `high` |
| builder | `opus`, `high` |
| task-reviewer | `opus`, `high` |
| architecture-reviewer | `fable`, `high` |
| security-reviewer | `fable`, `high` |
| scenario-writer | `opus`, `xhigh` |
| verifier | `opus`, `high` |
| stand-in-builder | `opus`, `high` |
| final-reviewer | `fable`, `high` |

- **Never downgrade.** The allowed models are `opus`, `fable`, `claude-opus-*` and `claude-fable-*`. Every other model is refused, and `--fallback-model` is never passed.
- **Effort goes in explicitly on every run.** It is one of `low|medium|high|xhigh|max`.

**Autonomy (design §8).** The default is `autonomous`. Each gate can be overridden on its own.

| Gate key | `guided` | `balanced` | `autonomous` |
|---|---|---|---|
| `gates.design` | owner | owner | coordinator |
| `gates.plan` | owner | coordinator | coordinator |
| `gates.scenarios` | owner | owner-skim | coordinator |
| `gates.intent` | ask | ask | decide |
| `gates.milestone-summary` | wait | inform | inform |
| `gates.merge` | owner | owner | coordinator |
| `gates.new-feature` | coordinator | coordinator | coordinator |

**The floor (design §8).** It holds at every autonomy level and is not learnable. These always loop the owner in:
- a push, a publish, a release, or anything else that leaves the owner's machine (unless the project's `factory.md` pre-authorizes pushes to a named remote with `push.remote`)
- sudo, system settings, accounts, credentials and secrets
- spending money beyond the AI calls
- deleting data or history (a force-push, a removed branch that holds unmerged work)
- a change of the project's direction (its platform, its main technology, its scope, or a design decision the owner made), a change of stage included
- anything the coordinator isn't sure belongs on this list

**Rulings.** Each is one line in `ledger/rulings.md`: `- <date> [<context>] Ruling: <what> — <why> — <cost if wrong>`.

**Workspace (design §5.1, with this plan's rulings).** `~/factories/<project>/` by default:
```
CLAUDE.md  factory.md  preferences.md  factory-changes.md  metrics.md  .gitignore
roles/  briefs/  proposals/<slug>/  scenarios/  reviews/<milestone>/  runs/<run-id>/
ledger/progress.md  ledger/rulings.md  .claude/settings.json
```
- `runs/<run-id>/` holds `brief.md`, `prompt.md`, `report.md`, `output/`, `log.jsonl`, `stderr.log`, `status` and `run.json`.
- `briefs/` holds briefs as the coordinator drafts them. The runner copies each into the run's folder.
- The workspace is a git repository. Its `.gitignore` holds `runs/*/log.jsonl` and `runs/*/stderr.log`.

**Progress ledger entry** (`ledger/progress.md`). The hook parses this format, and the coordinator writes it:
```
## 2026-11-22 15:04 — M1 T3: builder done
- run: r0012 builder → factory/r0012 @ 1a2b3c4
- result: DONE, 14/14 tests
- next: task review of M1 T3 on factory/r0012
```

**Scenario format** (design §7.1, ruled here). There is one file per milestone, `scenarios/<milestone>.md`, with one section per scenario. `Guard:` lists made-up values, separated by `;`, that name nothing real and that the product would never contain unless the scenario leaked:
````
## SC-M1-01: Adds a note and sees it listed
Who: someone who keeps a shopping list in the terminal
Does: adds a note, then lists their notes
Sees: the new note once, at the top of the list
Guard: Quenby oat milk

```steps
run: notes add "Quenby oat milk"
expect-exit: 0
run: notes list
expect-stdout-contains: Quenby oat milk
```
````
The steps vocabulary is `run:`, `expect-exit:`, `expect-stdout-contains:`, `expect-stdout-not-contains:`, `http: <METHOD> <path>`, `expect-status:`, `expect-body-contains:` and `note:`. The verifier interprets the steps, and no parser executes them.

**Runner** (design §10, with rulings R3–R11):
```
factory-run <role> --brief <file> --base <commit-ish> [--run rNNNN] [--input <path>]… [--model M --effort E]
            [--milestone <id>] [--workspace <dir>] [--keep] [--spike] [--dry-run] [--simulate-limit-after <s>]
```
Exit codes:

| Code | Meaning |
|---|---|
| 0 | done |
| 1 | failed |
| 2 | finished, but something outside the run changed (integrity) |
| 3 | stopped-limit |
| 4 | stopped (a signal) |
| 64 | usage error |
| 65 | refused before start |
| 75 | parallel cap reached |

- **Worktree location:** a worker's clone is `~/.factory-worktrees/<project>/<run-id>`, and its temp folder is `~/.factory-worktrees/<project>/<run-id>.tmp`. Neither is ever under the workspace. The coordinator's own linked worktree is `~/.factory-worktrees/<project>/integration`, and no worker is ever given it.
- **Owner's profile:** `~/.config/software-factory/profile.md`.
- **Settings layers, in order:** plugin `defaults/factory.md` → profile → the project's `shape` → the project's `factory.md`. Each layer's `stages.<current stage>.*` lines apply right after that layer's own lines (R15).

## Planner's rulings

Each ruling is a decision design §13 left to the builder, or a correction where a design line can't be built as written. The format is `Ruling: <what> — <why> — <cost if wrong>`.

- R1. Ruling: The scripts are Node/TypeScript. The one exception is `factory-briefing`, which is bash 3.2. — Spawning with argument arrays keeps quoting bugs out of the sandbox profile and the git calls. JSON handles the status files and claude's stream output. Pure functions test directly under `node:test`. Session-start hooks can run with a broken `PATH`, where `node` may be missing, and the briefing only reads files. — If wrong, a second language to maintain for one ~80-line script.
- R2. Ruling: The start-up hook ships in the plugin's `hooks/hooks.json` and acts only in a folder holding `factory.md` and `ledger/progress.md`. The workspace's `.claude/settings.json` enables the two plugins and allows the factory's commands. — A hook command in the workspace's settings would have to name a path inside the versioned plugin cache, and that path breaks on every plugin update. — If wrong, the hook runs, silently, at every session start.
- R3. Ruling: A worker's "worktree" is a local clone made with `git init`, an `objects/info/alternates` line pointing at the product repo, and one branch. It is not `git worktree add`. The branch comes back through a bundle that is made inside the sandbox and fetched by the runner. — A linked worktree shares the product repo's `.git`: its config, hooks, refs and remotes. The design's "per-worktree git config with no remotes" can't be built that way, because remotes live in the shared config. The sandbox would also have to allow writes to the repo's `.git`, and a worker could plant a hook there that runs unsandboxed in the coordinator's next git command. A clone has its own `.git` with no remote at all, which lets the sandbox deny every write to the product repo. — If wrong, a second or so per run to set up the clone, and branches arrive by fetch instead of by sharing.
- R4. Ruling: Workers use a Claude config folder of their own, `~/.config/software-factory/claude` (through `CLAUDE_CONFIG_DIR`), logged in once per machine by the owner. Every run passes `--no-session-persistence` and sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. The sandbox denies the owner's `~/.claude` and `~/.claude.json`. — Allowing `~/.claude` (design §10) would hand workers the coordinator's transcripts and auto-memory, the owner's prompt history (`history.jsonl`), the file history, and this plugin's reviewer prompts. This also closes the `--setting-sources` gap design §10 asked about: workers get no user `CLAUDE.md`, settings or plugins. — If wrong, the owner logs in once more. If Task 2 shows a separate folder can't hold a subscription login, fall back to the owner's config folder with read-denies on `projects/`, `history.jsonl`, `file-history/`, `plugins/`, `todos/` and `CLAUDE.md`.
- R5. Ruling: The permission mode is `--permission-mode auto --permission-prompts none`. — Auto mode's classifier catches risky actions the sandbox can't see, such as sending data out over the network. `none` turns anything left that would wait for a person into a denial instead of a hang. — If wrong, a worker may be denied a harmless action. The run then fails visibly, and the brief or role prompt gets adjusted.
- R6. Ruling: The worker environment is `HOME`, `PATH`, `LANG` and `TERM` from the parent, plus `USER` only if Task 2 shows the login needs it. The runner sets these control variables itself and never inherits them: `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `DISABLE_AUTOUPDATER=1`, and a per-run `TMPDIR`. — These are controls, not secrets. A per-run `TMPDIR` keeps one worker's temp files out of another's reach. Without the auto-updater off, a worker would be able to write where the `claude` binary lives. — If wrong, a tool that needs another variable fails, and Task 2 or the trial shows which one.
- R7. Ruling: Workers never touch the workspace. The sandbox denies both reads and writes of the whole workspace and of `~/factories`. The runner stages the role prompt, the brief and the inputs in the clone's `.factory-input/`, and copies `.factory-output/` back into `runs/<id>/` afterwards. — One deny rule is simpler and safer than path exceptions for `report.md` and `status`, and `status` is the runner's to write anyway. — If wrong, nothing visible: the report arrives at the same path.
- R8. Ruling: Run ids are neutral (`r0001`, `r0002`, …) and allocated by the runner. `--run` is accepted only in that form. — Run ids become branch names in the product repo, where a role name would leak, for example `factory/security-…`. — If wrong, the ids are less readable, and the ledger maps them to roles.
- R9. Ruling: Run states are the design's four (`running`, `done`, `failed`, `stopped-limit`) plus `stopped`, for a runner interrupted by a signal. `status` is one line, `<state> <role> <pid> <resets-at|->`. The details live in `run.json`. A `running` run whose process is gone is reported as such by the briefing. — A session that closes would otherwise leave runs marked `running` for ever. — If wrong, one more state for the coordinator to read.
- R10. Ruling: The floor is enforced in code wherever it can be:
  - the runner refuses any model outside the allowed set and always passes `--effort`
  - `factory-config` refuses `push.remote` anywhere but the project's own `factory.md`

  — Rules that code can check shouldn't depend on prose. — If wrong, a newer, stronger model alias needs a one-line change to the allowed set.
- R11. Ruling: Fix rounds and restarts after a usage limit are fresh runs: `--base factory/<previous run>`, with the previous report as an input. Workers are never resumed with `--resume`. — A resumed session is tied to a clone that has been removed and to a transcript that R4 turns off. SDD's fallback works this way too. — If wrong, a few thousand tokens per round to re-read the report.
- R12. Ruling: The reviewer that raised findings also re-reviews their fixes, in a scoped re-review mode that each reviewer's prompt has. Fix rounds 4 and 5 raise the builder's effort one step (`high` → `xhigh`) and never change the model. — Only the raising reviewer may see its own findings (design §5.3). The owner's rule keeps fable off implementation. — If wrong, a second reviewer seat for a re-check.
- R13. Ruling: Each piece of work has one work branch, `work/<slug>`, made from the main branch at the first promotion. Milestones are ranges on that branch, with their bases recorded in the ledger. The coordinator promotes and merges in its own linked worktree. The owner's main checkout is untouched until the final `--ff-only` merge. — This is design §6's "milestone branch", without a branch per milestone. It keeps the owner's checkout free and gives the runner's "main checkout unchanged" check a stable meaning. — If wrong, branch names differ from what the owner expected.
- R14. Ruling: The coordinator writes nothing into the product repo except verbatim promotion copies and merges, and it runs no product code. The evidence that tests pass comes from workers' reports at the commit being merged. Revisions of a design go back to the architect. — The coordinator knows the hidden material (as the earlier project's rule that the main session writes no product code did), and its context stays small. — If wrong, there is one extra worker run when a merge needs fresh test evidence.
- R15. Ruling: `factory.md`, the profile and the defaults are Markdown files whose settings sit in one fenced ` ```factory ` block of `key: value` lines with dotted keys. The prose around the block is for people. Layers apply in this order: defaults, its stage lines, profile, its stage lines, shape, project, its stage lines. A layer that sets `autonomy` resets the gates to that preset before its own `gates.*` lines apply. — No parser dependency, and the files read well in diffs. The shape is the project's choice, so it applies just before the project's own lines. Resetting on `autonomy` keeps "the project chose `guided`" from being undone by a profile gate. — If wrong, a layer resolves differently than the owner expected, and `factory-config show` shows where each value came from.
- R16. Ruling: The scenario format is as written in the Global Constraints, and every scenario carries at least one made-up `Guard:` value. — Ids, guard values and distinctive story text make leaks machine-detectable (design §7.1, §13). — If wrong, the scenario writer spends a few minutes inventing values.
- R17. Ruling: The guard matches these patterns:
  - the workspace path, written out in full and in `~/` form
  - a fixed list of hidden phrases
  - scenario ids (`SC-<m>-<nn>`)
  - `Guard:` values
  - finding ids (`ARCH-`, `SEC-`, `VER-`, `FINAL-`, `DREV-` followed by `<m>-<n>`)
  - 10-word runs of text from scenario stories and from report findings

  It drops any 10-word run that already occurs in the design and plan folders at the range's base. Matching works on lowercase word tokens. False positives go in `guard.allow`, each recorded as a ruling. — Design §13 leaves the patterns to the builder. Dropping text already in the base design avoids false hits on sentences the design and the scenarios share. — If wrong, a paraphrased leak gets through. The coordinator's brief rules and the role prompts stay the first line of defense.
- R18. Ruling: The coordinator watches runs through background Bash completion notices, with no watcher process. The briefing and the check-ins cover a lost notice or a new session. — This is the simplest of design §13's two options. — If wrong, a run that ends while no session is open waits for the next session start.
- R19. Ruling: The coordinator creates the check-ins at the start of every session in the workspace, not only at setup. — CronCreate check-ins end with the session (design §11), so the ones setup creates would die with the setup session. — If wrong, nothing is lost: a session without the tool falls back to the hook and the notices.
- R20. Ruling: The runner enforces `parallel.builders` (default 1, for the builder and stand-in-builder roles) and `parallel.checks` (default 3, for every other role) under a lock in `runs/`. — The workers share one usage pool (design §10), and a cap in prose drifts. — If wrong, a run waits and gets started again.
- R21. Ruling: For open-clearance roles, the runner refuses a brief that the guard flags. It also refuses these inputs:
  - anything under `scenarios/`, `reviews/` or `ledger/`
  - output of a run whose role has hidden clearance
  - anything outside the workspace and the product repo

  — This puts anti-goal 1 (a worker learning what it shouldn't) into structure, not discipline (goal 3). — If wrong, the coordinator rephrases a brief that hit a false positive.
- R22. Ruling: Clearance:
  - open: architect, design-checker, builder, task-reviewer, stand-in-builder
  - hidden: design-reviewer, architecture-reviewer, security-reviewer, scenario-writer, verifier, final-reviewer

  — The architect is open because its plans go to builders. Design §5.3 hides the rest from builders. — If wrong, one role's prompt and inputs get narrower than needed.
- R23. Ruling: `factory-run` takes a trial-only flag, `--simulate-limit-after <s>`. — The trial must show that a usage-limit stop resumes (design §12), and a real limit can't be provoked on demand. — If wrong, one flag nobody uses outside trials.
- R24. Ruling: The runner refuses to start when a `CLAUDE.md` or `CLAUDE.local.md` exists in any folder above the worktrees root. — A session loads `CLAUDE.md` files from every parent folder. — If wrong, the owner moves a stray file.
- R25. Ruling: Promotion paths are `docs/design/<slug>.md` and `docs/plans/<slug>.md`, unless `promote.design-dir` or `promote.plan-dir` say otherwise. — This is design §5.1's "wherever the project's convention puts it", with a default. — If wrong, a one-line setting changes it.
- R26. Ruling: The coordinator extracts a plan task's text with superpowers' `task-brief` script (given `-C <integration worktree>` and an explicit output file). Reviewers compute their own diffs in their clones, so there are no review packages. — This reuses superpowers rather than rewriting it (design §2), and the clone already has every commit. — If wrong, the factory carries a coupling to the script's usage line.
- R27. Ruling: The merge to the main branch is `git merge --ff-only work/<slug>` in the main checkout. If the main branch moved, the coordinator merges it into the work branch, a builder run re-runs the suite and reports, and then the fast-forward happens. — The commit that lands is then exactly the commit that was tested (R14). — If wrong, one extra builder run when the owner commits to main mid-work.
- R28. Ruling: `factory-init` only reports whether superpowers is installed and whether the workers' login exists. The setup skill runs `claude plugin install superpowers@claude-plugins-official` and tells the owner the login command. — Tests never run `claude`, and the login is the owner's to do (design §3, credentials). — If wrong, nothing: the outcome is the same.
- R29. Ruling: Builders verify the plugin with `claude --plugin-dir`. The persistent install, from the repo as a local marketplace, is a step in the owner's trial runbook. — The build never changes the owner's Claude configuration. — If wrong, nothing.
- R30. Ruling: Accepted residual risk, recorded in the README. A worker that deliberately reads another app's token from the login Keychain through `/usr/bin/security` could push with it. Claude Code needs that program for its own login, so the sandbox can't deny it. The layers that remain:
  - no remotes in the clone
  - a pre-push hook that refuses
  - credential helpers can't be run
  - `~/.ssh`, `~/.git-credentials`, `~/.config/gh` and `~/.netrc` can't be read
  - auto mode's classifier

  — The rule is proportionate security with a trusted owner. Closing it would cost the subscription login. — If wrong, an unwanted push. A push is reversible on a private remote.
- R31. Ruling: The runner's "workspace unchanged" check (design §10, step 5) covers only the workspace's control files: `CLAUDE.md`, `factory.md`, `preferences.md`, `factory-changes.md`, `roles/` and `.claude/`. A change there is reported in `run.json` and exits 2. It doesn't fail the work. — The coordinator writes the ledger, reviews and proposals while runs are live, so an exact check would always fire. The control files are the ones whose tampering would change what the coordinator does, and the sandbox already denies all workspace writes. — If wrong, a stray write to an uncontrolled workspace file goes unreported, behind a sandbox rule that denies it anyway.

## File structure

```
.claude-plugin/plugin.json, marketplace.json   manifest; the repo is its own local marketplace
package.json, package-lock.json, tsconfig.json, .npmrc, .gitignore
commands/factory-setup.md                      thin command → the setup skill
skills/factory-setup/SKILL.md                  setup conversation
skills/factory-coordinator/SKILL.md            the coordinator's manual (core rules, map)
skills/factory-coordinator/references/         runs.md briefs.md ledger.md design-phase.md milestones.md final-and-merge.md learning.md
hooks/hooks.json                               SessionStart → bin/factory-briefing --hook
roles/_common.md, roles/<role>.md              role prompts (frontmatter + body)
defaults/factory.md                            role table, presets, shapes, stages, standing rules
templates/workspace/…, templates/repo/CLAUDE.md, templates/profile.md
bin/factory-run|guard|config|init|metrics      sh shims;  bin/factory-briefing (bash)
src/lib/errors.ts      FactoryError(code, exitCode)
src/lib/paths.ts       Layout from HOME; ~ expansion; realpaths
src/lib/proc.ts        run(cmd, args, opts) with argv arrays
src/config/            parse.ts resolve.ts cli.ts
src/run/               args.ts roles.ts env.ts claude.ts status.ts lock.ts profile.ts clone.ts integrity.ts preflight.ts main.ts cli.ts
src/guard/             text.ts patterns.ts scan.ts cli.ts
src/init/              plan.ts apply.ts checks.ts cli.ts
src/metrics/cli.ts
test/helpers/          tmp.ts fake-claude.ts fake-claude-impl.ts cli.ts
test/*.test.ts, test/fixtures/, test/trial/check-trial.ts
trial/                 intake.md planted-bug.md runbook.md
docs/verified-cli.md   Task 2's findings
README.md
```

## Review Focus

1. **Paths with spaces, quotes or symlinks.** A workspace or repo under a name with a space or a `"`, or a `HOME` under `/var` that resolves to `/private/var`, still gets exactly the profile's allows and denies. The test goes in Task 4.
2. **The coordinator's session ends in the middle of a run.** A SIGHUP or SIGTERM to the runner, or the runner killed outright, never leaves a phantom `running`. No `claude` process is orphaned, and committed work is kept. The tests go in Tasks 8 and 12.
3. **A product repo in an unusual state.** The owner's uncommitted edits, a detached HEAD, a branch other than main checked out, no commits yet, or `--base` given as a branch name: each gets a clear refusal or the right resolution, and the owner's edits stay byte-identical. The test goes in Task 7.
4. **Two runs started at the same moment** (the three milestone checks) get distinct ids, the cap holds, and no status file is overwritten. The tests go in Tasks 6 and 8.
5. **Guard false positives from shared wording.** A design sentence reused in a scenario, or an honest "security review" in a design doc, can be handled through the base-doc exclusion and `guard.allow`. A hidden phrase wrapped across two lines still hits. The test goes in Task 9.

---

## Milestone 1: The plugin format, verified

### Task 1: Plugin skeleton and structure test

**Files:**
- Create: `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `package.json`, `tsconfig.json`, `.npmrc`, `.gitignore`, `test/helpers/tmp.ts`, `test/plugin.test.ts`

**Interfaces:**
- Produces:
  - `tempDir(t: TestContext): string`, realpathed and removed after the test
  - `tempHome(t): string`, with `.gitconfig` setting `user.name=Test`, `user.email=test@example.invalid`
  - `tempRepo(t, home): string`, made with `git init -b main` and holding one commit
- Produces `npm test` (`node --test --test-reporter=spec "test/**/*.test.ts"`) and `npm run typecheck` (`tsc --noEmit -p .`). The tsconfig uses: `nodenext`, `strict`, `noUncheckedIndexedAccess`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `types: ["node"]`.

- [ ] **Step 1: Write `test/plugin.test.ts`.** Each of these tests loops over whatever exists, so it grows with the repo:
  - `manifest names the plugin`: `name === "software-factory"`, and `version` matches `/^\d+\.\d+\.\d+$/`
  - `marketplace lists the plugin from the repo root`: `name === "software-factory"`, and `plugins[0]` equals `{name: "software-factory", source: "./", …}`
  - `every skill has a SKILL.md with name and description frontmatter`
  - `every file in bin/ is executable and starts with #!`
  - `every command in hooks/hooks.json names a file that exists`
  - `every references/*.md a SKILL.md links to exists`
- [ ] **Step 2: Run** `node --test test/plugin.test.ts`. Expected: FAIL (no manifest).
- [ ] **Step 3: Create the manifest files.** In `plugin.json`, set `version` to `0.1.0` and the author to the repo's `git config user.name`. `marketplace.json` follows the shape of superpowers' `.claude-plugin/marketplace.json`. Install the two dev dependencies with `npm install --save-dev --save-exact typescript@7.0.2 @types/node@26.6.5`. Add `node_modules/` to `.gitignore`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: plugin skeleton and structure checks`. The commit message records why the two dev dependencies are there: type checking only.

### Task 2: Verify the Claude Code facts the build depends on

This task runs the real `claude` for short probes on `--model opus --effort low`, about ten turns in all. Write nothing outside the repo and temp folders. Don't install anything persistently: use `--plugin-dir` only.

**Files:**
- Create: `test/fixtures/probe-plugin/` (`.claude-plugin/plugin.json` named `sf-probe`; `skills/probe/SKILL.md`; `commands/probe-cmd.md`; `hooks/hooks.json` with a SessionStart hook `bash "${CLAUDE_PLUGIN_ROOT}/hooks/start"`; `bin/sf-probe-bin`), `test/fixtures/draft.sb`, `docs/verified-cli.md`

**Interfaces:**
- Produces `docs/verified-cli.md`, with sections Q1–Q13. Each section has the command, the relevant output (names and shapes, no transcript text) and the consequence for the build. Later tasks cite it as "verified Qn".

- [ ] **Step 1: Write the probe plugin.**
  - The skill's body holds a probe word and the line `Plugin root: ${CLAUDE_PLUGIN_ROOT}`.
  - The hook emits JSON, as superpowers' `hooks/session-start` does, with `additionalContext` naming a canary word.
  - `bin/sf-probe-bin` prints `OK`.
- [ ] **Step 2: Run the probes and record each answer.** Each runs from a temp folder, with `C="claude -p --model opus --effort low --setting-sources project --strict-mcp-config --no-session-persistence --permission-mode auto --permission-prompts none --output-format stream-json --verbose --plugin-dir <repo>/test/fixtures/probe-plugin"`.
  - Q1. Does the plugin load? Record the init event's `plugins`, `skills` and `slash_commands` fields: the names under which a plugin skill and a plugin command are invoked (`/sf-probe:probe-cmd` or `/probe-cmd`).
  - Q2. Does a SessionStart hook run under `-p`, and does its `additionalContext` reach the model? Ask for the canary word.
  - Q3. Is `${CLAUDE_PLUGIN_ROOT}` substituted in SKILL.md, and is the skill's base folder announced when the skill loads?
  - Q4. Is the plugin's `bin/` on the Bash tool's `PATH`? Ask the model to run `command -v sf-probe-bin`.
  - Q5. Is `--append-system-prompt-file <file>` accepted? (It is hidden from `--help`.) Use a file that says to end every reply with a marker word. If it is refused, try `--append-system-prompt "<text>"` and record that as the fallback.
  - Q6. Which fields does the final `result` event of `stream-json` carry? Expected: `type`, `subtype`, `is_error`, `result`, `session_id`, `num_turns`, `total_cost_usd`, `duration_ms`.
  - Q7. Does `--permission-mode auto --permission-prompts none` work with `-p`?
  - Q8. What does a `-p --no-session-persistence` run still write under the config folder? Run `touch mark`, then a probe, then `find ~/.claude -newer mark -type f`, and list the paths in `~/` form. Name any file that holds conversation content.
  - Q9. Does a separate config folder have separate credentials? Run `CLAUDE_CONFIG_DIR=<tmp> claude auth status` and `claude auth --help`. Record the exact login command for the workers' folder, and how `auth status` reports logged in versus logged out (exit code and text).
  - Q10. Which environment does the login need? Run Q1's probe under `env -i HOME PATH LANG TERM`. If it fails, add `USER` and run it again.
  - Q11. What does Claude Code need to write under the draft sandbox? Write `test/fixtures/draft.sb` by hand from Task 4's rule list, using the owner's paths, with `~/.claude` writable (the workers' folder isn't logged in yet). Run Q1's probe under `env -i … sandbox-exec -f draft.sb`. While it runs, `log stream --style compact --predicate 'sender == "Sandbox"'` lists the denials. Record each denied path, and whether the run succeeded.
  - Q12. What does the usage-limit message say? Run `strings ~/.local/share/claude/versions/2.1.330 | grep -i -E 'usage limit|limit reached|hit your limit|resets'`, and check it against the Claude Code docs. Record the exact phrases and the forms the reset time takes.
  - Q13. Does the `tools` list in the init event contain `CronCreate`? Does `strings` on the binary show it? Record the command forms for a local-marketplace install from `claude plugin --help` and `claude plugin marketplace --help`, without running them.
- [ ] **Step 3: Write the Consequences section of `docs/verified-cli.md`.** For each answer, say what the build uses:
  - the invocation names (Task 14)
  - bare commands on `PATH` or `<plugin root>/bin/…` (Tasks 11, 14, 17)
  - the prompt flag (Task 6)
  - the limit and not-logged-in patterns (Task 6)
  - the environment keys (Task 6)
  - the extra writable paths (Task 4)
  - the files to clean after a run, if Q8 found content (Task 8)
  - CronCreate (Task 17)
  - the R4 fallback, if Q9 shows a shared login
- [ ] **Step 4: Commit.** Message: `docs: what this Claude Code version does, verified`.

---

## Milestone 2: Settings and the runner

### Task 3: Layered settings and `factory-config`

**Files:**
- Create: `src/lib/errors.ts`, `src/lib/paths.ts`, `src/config/parse.ts`, `src/config/resolve.ts`, `src/config/cli.ts`, `bin/factory-config`, `defaults/factory.md`, `test/config.test.ts`

**Interfaces:**
- Produces:
  - `class FactoryError extends Error { code: string; exitCode: number }`
  - `interface Layout { home; pluginRoot; configRoot; profileFile; workerClaudeDir; factoriesRoot; worktreesRoot }` (all realpathed strings), and `layout(env = process.env): Layout`. The paths are `~/.config/software-factory`, `…/profile.md`, `…/claude`, `~/factories` and `~/.factory-worktrees`.
  - `expandHome(p: string, home: string): string`
- Produces:
  - `type Layer = { source: string; entries: Map<string, string> }`
  - `parseFactoryBlock(text: string, source: string): Layer`
  - `loadConfig(workspace: string, l: Layout): Effective`, where `Effective = { values: Map<string, { value: string; source: string }>; workspace: string }`
  - `validate(c: Effective, knownRoles: string[]): string[]`
  - `roleConfig(c: Effective, role: string): { name: string; enabled: boolean; model: string; effort: Effort }`
  - `gates(c: Effective): Record<Gate, string>`
  - `ALLOWED_MODEL: RegExp`, which is `/^(opus|fable|claude-(opus|fable)-[a-z0-9-]+)$/`
  - `parseConfigArgs`
- Produces the CLI `factory-config show|get <key>|check [--workspace <dir>]`. It reads `factory.md` from `--workspace` or the current folder. `show` prints sorted `key = value  (source)` lines. `check` exits 0 when clean, and 1 with one problem per line.

The keys, and the layers each may appear in (a layer outside its column is an error):

| Key | Values | Layers |
|---|---|---|
| `project` | `^[a-z0-9][a-z0-9-]{0,40}$` | project |
| `repo` | absolute or `~/` path | project |
| `stage` | `exploring` `building` `hardening` `maintaining` | project |
| `shape` | `prototype` `tool` `product` `critical` `unset` | project |
| `push.remote` | remote name, or empty | project |
| `main-branch` | branch name (default `main`) | any |
| `autonomy` | `guided` `balanced` `autonomous` | any |
| `gates.*` | as in the Global Constraints | any |
| `roles.<role>.enabled` / `.model` / `.effort` | `true`/`false`; `ALLOWED_MODEL`; effort | any |
| `parallel.builders`, `parallel.checks`, `fix-rounds.cap` | 1–9 | any |
| `scenarios.depth` | `none` `standard` `deep` | any |
| `security.review-designs` | `true` `false` | any |
| `sandbox.writable`, `sandbox.deny-read` | `,`-separated paths | any |
| `guard.extra-phrases`, `guard.allow` | `;`-separated phrases | any |
| `promote.design-dir`, `promote.plan-dir` | repo-relative path | any |
| `presets.<preset>.gates.<gate>`, `shapes.<shape>.<key>` | as above | defaults |
| `stages.<stage>.<key>` | any key above but the project-only ones | any |

- [ ] **Step 1: Write `test/config.test.ts`.** Use a temp HOME, a temp workspace, and the real `defaults/factory.md`.
  - `reads only the first factory block`: `#` lines and blank lines are skipped, and values are trimmed
  - `refuses a duplicate key`: `config-duplicate`, naming `project:<line>`
  - `refuses a line without ": "`: `config-syntax`
  - `project beats profile beats defaults`: `show` names each value's source
  - `role defaults match the role table`: table-driven over all 11 roles. Model and effort as in the Global Constraints, and `enabled` true under `shape: product`.
  - `shape prototype disables the milestone reviewers`: `roles.security-reviewer.enabled` is `false`, from `shape:prototype`. An explicit project line `true` wins.
  - `a layer's stage lines apply right after it`: `stage: hardening` gives `roles.security-reviewer.effort = xhigh` from `stage:hardening@defaults`. The project's plain `scenarios.depth: standard` beats the defaults' hardening `deep`.
  - `autonomy presets`: under the defaults, `gates.design` is `coordinator`. The project's `autonomy: guided` makes all six gates `owner`, `ask` or `wait`. A profile `gates.merge: coordinator` plus the project's `autonomy: balanced` gives `owner`. The project's `autonomy: balanced` plus the project's `gates.plan: owner` gives `owner`.
  - `floor`: `roles.builder.model: sonnet` → `model-below-floor`. So do `haiku` and `opus-lite`. `claude-opus-5-5` and `fable` pass.
  - `push.remote outside the project`: a profile line → `project-only-key`
  - `unknown key`: `rolse.builder.model` → `unknown-key`
  - `custom role`: `roles.privacy-reviewer.model` is accepted only when the workspace holds `roles/privacy-reviewer.md`
  - `a missing profile is fine`
  - `repo` with `~/` expands against the temp HOME
  - `CLI`: `show`, `get roles.builder.model` → `opus`, and `check` with exit 0 and exit 1. A workspace with no `factory.md` exits 64.
- [ ] **Step 2: Run** `node --test test/config.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write `defaults/factory.md`.**
  - **Prose:** what each key means; the standing rules of design §3; the gate table; the shape table of design §8a.
  - **The block:** every role's `enabled: true`, `model` and `effort` per the table; `autonomy: autonomous`; `main-branch: main`; `parallel.builders: 1`; `parallel.checks: 3`; `fix-rounds.cap: 5`; `scenarios.depth: standard`; `security.review-designs: false`; `sandbox.deny-read: ~/repos/software-factory`; `promote.design-dir: docs/design`; `promote.plan-dir: docs/plans`.
  - **Presets:** the 21 `presets.*` lines from the gate table.
  - **Shapes**, as `enabled: false` lines:
    - `prototype`: design-reviewer, architecture-reviewer, security-reviewer, scenario-writer, verifier, final-reviewer and stand-in-builder off, plus `scenarios.depth: none`
    - `tool`: security-reviewer, scenario-writer, verifier and stand-in-builder off, plus `scenarios.depth: none`
    - `product`: nothing off
    - `critical`: `security.review-designs: true` and `scenarios.depth: deep`
  - **Stages:**
    - `exploring`: `scenarios.depth: none`, `roles.architecture-reviewer.enabled: false`
    - `hardening`: `roles.security-reviewer.effort: xhigh`, `scenarios.depth: deep`, `gates.new-feature: owner`
    - `maintaining`: `scenarios.depth: standard`
- [ ] **Step 4: Implement the parser, resolver, validator and CLI**, with the signatures above. The resolver walks the layers as R15 orders them.
- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit.** Message: `feat: layered factory settings and factory-config`.

### Task 4: The sandbox profile

**Files:**
- Create: `src/run/profile.ts`, `test/profile.test.ts`, `test/sandbox.test.ts`

**Interfaces:**
- Consumes `Layout` (Task 3).
- Produces `interface SandboxPaths { clone; runTmp; workerClaudeDir; repo; workspace; factoriesRoot; worktreesRoot; home; pluginRoot; extraWritable: string[]; extraDenyRead: string[] }`, `sandboxProfile(p: SandboxPaths): string`, `sbplString(s: string): string` (escapes `\` and `"`), and `claudeWritable(home: string): string[]`. `claudeWritable` returns `~/Library/Keychains` and `~/Library/Caches`, plus Q11's paths. It never returns where the `claude` binary lives.

The profile realpaths every path first (an absent tail is resolved against its nearest existing parent), and orders its rules exactly like this, because in SBPL later rules win. Below, `~` stands for `p.home`; the profile itself holds absolute paths only:
```
(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath CLONE) (subpath RUN_TMP) (subpath WORKER_CLAUDE)
  (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "~/.npm") (subpath "~/.cache")
  <claudeWritable> <extraWritable>
  (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper")
  (regex #"^/dev/tty") (regex #"^/dev/fd/") (literal "/dev/ptmx"))
(deny file-read* file-write* (subpath WORKSPACE) (subpath FACTORIES_ROOT) (subpath WORKTREES_ROOT)
  (subpath "~/.claude") (literal "~/.claude.json") (literal "~/.claude.json.backup")
  (subpath "~/.config/software-factory") (subpath PLUGIN_ROOT) <extraDenyRead>
  (subpath "~/.ssh") (literal "~/.git-credentials") (subpath "~/.config/git/credentials")
  (subpath "~/.config/gh") (literal "~/.netrc"))
(allow file-read* file-write* (subpath CLONE) (subpath RUN_TMP) (subpath WORKER_CLAUDE))
(deny file-write* (subpath REPO))
(deny process-exec (regex #"/git-credential-[^/]*$"))
```

- [ ] **Step 1: Write `test/profile.test.ts`**, which checks the profile as a string:
  - `escapes quotes and backslashes in paths`
  - `realpaths a symlinked path`: a symlink to a temp folder appears as its target
  - `rule order`: the indices of the blocks above increase in order
  - `the workers' config folder is allowed after the deny`
- [ ] **Step 2: Write `test/sandbox.test.ts`.** It runs the real `/usr/bin/sandbox-exec -p <profile> /bin/sh -c <probe>`. Every path is inside one temp HOME, which sits under the otherwise-writable `/private/var/folders`.
  - `writes inside the clone, run temp and workers' config: allowed`
  - `a write elsewhere in HOME: denied`
  - `the workspace: read denied, write denied; listing the factories root: denied`
  - `another run's clone under the worktrees root: read denied`
  - `the product repo: reading a file allowed; writing a file and .git/config denied`
  - `~/.claude/history.jsonl, ~/.claude.json, ~/.ssh/id_x, ~/.config/gh/hosts.yml, ~/.git-credentials, ~/.config/software-factory/profile.md: read denied`
  - `the plugin root and a sandbox.deny-read path: read denied; a sandbox.writable path: write allowed`
  - `executing a program named git-credential-fake: denied`
  - `a workspace named "my \"odd\" space": still denied` (Review Focus 1)
- [ ] **Step 3: Run** `node --test test/profile.test.ts test/sandbox.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement `sandboxProfile`**, with the rule list above and Q11's paths in `claudeWritable`.
- [ ] **Step 5: Run the tests.** Expected: PASS.
- [ ] **Step 6: Commit.** Message: `feat: the workers' sandbox profile`.

### Task 5: The worker clone lifecycle

**Files:**
- Create: `src/lib/proc.ts`, `src/run/clone.ts`, `test/clone.test.ts`

**Interfaces:**
- Produces:
  - `run(cmd: string, args: string[], o?: { cwd?: string; env?: Record<string, string>; input?: string }): { status: number | null; stdout: string; stderr: string }`
  - `runOk(...)`: the same, but throws `FactoryError` on a non-zero exit
- Produces:
  - `createClone(o: { repo: string; dir: string; branch: string; base: string }): void`
  - `stageInputs(clone: string, rolePrompt: string, brief: string, inputs: string[]): void`, which writes `.factory-input/role.md` and `brief.md`, and puts each input there by its basename
  - `collectOutputs(clone: string, runDir: string): void`, which moves `.factory-output/report.md` to `runDir/report.md` and everything else to `runDir/output/`
  - `bringBranchBack(o: { repo; clone; branch; base; sandboxPrefix: string[]; env; bundlePath }): { head: string } | null`
  - `removeClone(dir: string, tmp: string): void`
- `createClone` does this, in order:
  1. `git init -q <dir>`
  2. writes `<repo>/.git/objects` (realpathed) to `.git/objects/info/alternates`
  3. `update-ref refs/heads/<branch> <base>`, then `checkout -q <branch>`
  4. sets in the local config: `commit.gpgsign=false`, `tag.gpgsign=false`, `credential.helper=` (empty, which resets the list), `push.default=nothing`, `core.hooksPath=<dir>/.git/hooks`
  5. writes a `pre-push` hook that prints `pushing is not allowed here` and exits 1
  6. writes `.factory-input/` and `.factory-output/` into `.git/info/exclude`
- `bringBranchBack` runs `git -C <clone> bundle create <bundlePath> <branch> ^<base>` under `sandboxPrefix`, then, unsandboxed, `git -C <repo> fetch -q <bundlePath> refs/heads/<branch>:refs/heads/<branch>`. When there are no new commits, it returns `null` and makes no ref. The runner never runs git in the main repo with the clone as a remote.

- [ ] **Step 1: Write `test/clone.test.ts`.**
  - `clone shares objects through alternates and has one branch at base`: no remotes; the repo's refs are unchanged
  - `clone config resets credential helpers and refuses push`: `git push <file:// temp bare repo> HEAD` fails with the hook's message, and the bare repo stays empty
  - `inputs land in .factory-input and git status stays clean`
  - `two inputs with one basename → input-collision`
  - `outputs: report.md to runDir/report.md, the rest under output/; no output folder is fine`
  - `a committed branch comes back as factory/r0001 at the clone's head`: uses an empty `sandboxPrefix`, plus one variant with the real profile from Task 4
  - `no new commits → null, no ref`
  - `removeClone removes both folders and is idempotent`
- [ ] **Step 2: Run** `node --test test/clone.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, as specified above.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: private clones for workers, with branches brought back by bundle`.

### Task 6: Runner building blocks

**Files:**
- Create: `src/run/args.ts`, `src/run/roles.ts`, `src/run/env.ts`, `src/run/claude.ts`, `src/run/status.ts`, `roles/_common.md` (a placeholder; its content comes in Task 15), `test/runner-parts.test.ts`

**Interfaces:**
- Produces `parseRunArgs(argv: string[], cwd: string): RunArgs`, where `RunArgs = { role; brief; base; run?; inputs: string[]; model?; effort?; workspace; milestone?; keep; spike; dryRun; simulateLimitAfter?: number }`. `--run` must match `/^r\d{4,}$/`, and paths come back absolute.
- Produces `interface RolePrompt { name; path; kind: "builder" | "reviewer" | "writer"; clearance: "open" | "hidden"; commits: boolean; body: string }`, `parseRoleFile(text, path): RolePrompt`, and `resolveRole(role, workspace, pluginRoot): RolePrompt`. The workspace's `roles/` wins over the plugin's. A missing file throws `unknown-role` (exit 65).
- Produces `composePrompt(common: string, role: RolePrompt): string`, which is the common text, a blank line, then the role body.
- Produces `workerEnv(parent: NodeJS.ProcessEnv, o: { workerClaudeDir: string; runTmp: string }): Record<string, string>`. Its keys are exactly `PASSED_ENV` (plus `USER` if verified Q10 requires it) and the R6 controls.
- Produces `claudeArgs(o: { model: string; effort: string; promptFile: string }): string[]`. It returns exactly `-p --model <m> --effort <e> --permission-mode auto --permission-prompts none --setting-sources project --strict-mcp-config --no-session-persistence --append-system-prompt-file <promptFile> --output-format stream-json --verbose`, and ends with the prompt `Your brief is .factory-input/brief.md. Read it first; it is your task.` If verified Q5 refused the file flag, it uses `--append-system-prompt <text>` instead.
- Produces `classify(exit: number | null, logLines: string[], stderr: string, now: Date): Outcome`. `Outcome = { state: "done" | "failed" | "stopped-limit"; reason: string; resetsAt?: string; sessionId?: string; numTurns?: number; costUsd?: number }`.
- Produces `LIMIT_PATTERNS` and `NOT_LOGGED_IN` (from verified Q12 and Q9), and `parseReset(text: string, now: Date): string | undefined` (an ISO 8601 time with an offset).
- Produces:
  - `type RunState = "running" | "done" | "failed" | "stopped-limit" | "stopped"`
  - `interface RunRecord { id; role; model; effort; milestone?; base; branch; head?; clone; startedAt; endedAt?; durationMs?; pid; exitCode?; state: RunState; reason?; workerStatus?: "DONE" | "DONE_WITH_CONCERNS" | "NEEDS_CONTEXT" | "BLOCKED" | "missing"; resetsAt?; sessionId?; numTurns?; costUsd?; fetched: boolean; integrity: string[] }`
- Produces these status functions:
  - `writeStatus(runDir, r)`: writes `status` (the R9 line) and `run.json`, each through a temp file and a rename
  - `readRun(runDir): RunRecord`
  - `allocateRunId(runsDir): string`, which uses `mkdir` and takes the next number on `EEXIST`
  - `liveRuns(runsDir, isAlive = pidAlive): RunRecord[]`
  - `workerStatusOf(report: string | undefined)`: the first line that matches `/^STATUS: (DONE_WITH_CONCERNS|DONE|NEEDS_CONTEXT|BLOCKED)\b/`

- [ ] **Step 1: Write `test/runner-parts.test.ts`.**
  - `args: --run sec-review → usage error; --run r0007 ok; repeated --input kept in order`
  - `role file frontmatter parsed; workspace override wins; missing → unknown-role`
  - `composePrompt puts the common text first`
  - `workerEnv drops everything else`: a parent `SECRET_TOKEN` is absent, and the keys equal the expected set exactly
  - `claudeArgs`: deep-equals the expected array for `opus`/`high`, with no `--fallback-model` anywhere
  - `classify: exit 0 + success result → done, carrying session id, turns and cost`
  - `classify: is_error result → failed with its subtype; no result line → failed no-result`
  - `classify: sandbox_apply in stderr → failed nested-sandbox`
  - `classify: each verified limit phrase → stopped-limit`
  - `classify: not-logged-in text → failed not-logged-in`
  - `parseReset`: the epoch form (`…|1764000000`) gives the ISO time. `resets 3pm` gives the next 15:00 local time after `now`. `resets 3pm (America/Los_Angeles)` is computed in that zone. Text with no time gives `undefined`.
  - `allocateRunId: 20 concurrent child processes get 20 distinct ids` (Review Focus 4)
  - `writeStatus writes one status line and parseable run.json`
  - `liveRuns skips a running record whose pid is dead`
  - `workerStatusOf: DONE_WITH_CONCERNS is not read as DONE; no report → missing`
- [ ] **Step 2: Run** `node --test test/runner-parts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, using the signatures above.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: runner arguments, roles, environment, claude invocation and run records`.

### Task 7: `factory-run` end to end

**Files:**
- Create: `src/run/main.ts`, `src/run/cli.ts`, `bin/factory-run`, `test/helpers/fake-claude.ts`, `test/helpers/fake-claude-impl.ts`, `test/helpers/cli.ts`, `test/run.test.ts`

**Interfaces:**
- Consumes Tasks 3–6.
- Produces `factoryRun(argv: string[], io: { env: NodeJS.ProcessEnv; cwd: string; stdout: Writable; stderr: Writable }): Promise<number>`. Its first stdout line is `run <id> <role>`, and its last is `run <id>: <state>, worker <workerStatus>, report runs/<id>/report.md`.
- Produces `installFakeClaude(t, b: FakeBehavior): string`, which returns a bin folder holding `claude`, a sh shim that runs `fake-claude-impl.ts`, and `behavior.json`.
  - `FakeBehavior = { exit?: number; result?: object | null; report?: string | null; commit?: { path: string; content: string }; sleepMs?: number; waitFor?: string; stderr?: string; probes?: { op: "read" | "write"; path: string }[]; authStatus?: { exit: number; out: string } }`
  - The fake writes `.factory-output/fake-record.json` with `{ argv, env, cwd, inputs, probes: [{ op, path, ok }] }`.
- Produces `runBin(name: string, args: string[], o: { env; cwd }): { status; stdout; stderr }`.
- The order of `factoryRun`:
  1. Parse the arguments, then load the config and validate it.
  2. Resolve the role. Check that it is enabled and that its model is allowed.
  3. Resolve `--base` with `git rev-parse --verify <base>^{commit}`. Failure → `bad-base` (65).
  4. Check for a `CLAUDE.md` above the worktrees root (R24).
  5. Snapshot the integrity state (Task 8 fills this in).
  6. Allocate the id, then write `runs/<id>/brief.md`, `prompt.md`, and `status` as `running`.
  7. Create the clone and stage the inputs.
  8. Spawn `sandbox-exec -p <profile> claude <claudeArgs>` with `detached: true`, stdin ignored, stdout to `log.jsonl` and stderr to `stderr.log`, and the clone as the working folder.
  9. Classify the outcome, then collect the outputs.
  10. For a role with `commits: true`, bring the branch back (branch `factory/<id>`, or `spike/<id>` with `--spike`).
  11. Write the final status, then remove the clone unless `--keep`.
- `--dry-run` prints the id it would take, the role, model, effort, base sha, clone path, branch, inputs, the environment, the claude argv and the profile. It creates nothing.

- [ ] **Step 1: Write `test/run.test.ts`.** Use a temp HOME, a temp repo, and a temp workspace with a minimal `factory.md` and `ledger/progress.md`. Test roles go in the workspace's `roles/`: `builder` (open, commits) and `verifier` (hidden, no commits).
  - `dry run prints the plan and creates nothing`: no `runs/`, no clone folder, no branch
  - `builder happy path`: the fake writes `STATUS: DONE` and commits. The run exits 0, and `status` is `done builder <pid> -`. `run.json` has `workerStatus: DONE`, the base and head shas, `fetched: true` and the fake's session id. The repo has `factory/r0001` at head. The clone and the temp folder are gone, and `runs/r0001/{brief.md,prompt.md,report.md,log.jsonl,stderr.log}` exist.
  - `what the worker got`: the fake's argv equals `claudeArgs(...)`, its env keys equal `workerEnv`'s, its cwd is the clone, and `role.md` equals the composed prompt
  - `--model fable --effort xhigh override; --model sonnet → 65 model-below-floor, nothing created`
  - `ids: second run r0002; --run r0009 honored`
  - `a no-commits role that commits: no branch, fetched false`
  - `missing report → done with workerStatus missing`
  - `worker failure → exit 1 failed; limit text → exit 3, status stopped-limit verifier <pid> <iso>`
  - `--keep keeps the clone and temp folder`
  - `refusals before start`: `--base nope` → 65 `bad-base`. A repo with no commits → 65. Unknown role → 65. `roles.verifier.enabled: false` → 65 `role-disabled`. `<home>/CLAUDE.md` exists → 65 `ancestor-claude-md`. Each creates nothing.
  - `repo in an unusual state (Review Focus 3)`: the main checkout is on a detached HEAD, with an uncommitted edit and an untracked file. `--base main` resolves to the main branch. The run succeeds, and the checkout's HEAD and `git status --porcelain=v1 --untracked-files=all` are byte-identical before and after.
  - `--input is staged; --milestone stored; --spike names spike/r0001`
- [ ] **Step 2: Run** `node --test test/run.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `main.ts`, `cli.ts` and the shim.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-run starts one sandboxed worker`.

### Task 8: Interruptions, integrity, caps, simulated limit

**Files:**
- Create: `src/run/integrity.ts`, `src/run/lock.ts`, `test/run-lifecycle.test.ts`
- Modify: `src/run/main.ts`

**Interfaces:**
- Produces:
  - `snapshot(repo: string, workspace: string): Snapshot`, which takes the main checkout's HEAD, its symbolic ref and its porcelain status, plus the sha256 of each of the workspace's `CLAUDE.md`, `factory.md`, `preferences.md`, `factory-changes.md`, `roles/**` and `.claude/**`
  - `compare(a: Snapshot, b: Snapshot): string[]`, which returns `main-checkout-changed` and `workspace-changed:<relative path>` entries
- Produces `withLock<T>(runsDir: string, fn: () => T): T`. It uses `runs/.lock`, created with O_EXCL, holding the pid, and takes over a lock whose pid is dead.
- Changes to `factoryRun`:
  - The cap check, id allocation and `running` status all happen inside `withLock`. When the role's class is at its cap, the runner exits 75 `parallel-cap` and creates nothing.
  - SIGINT, SIGTERM and SIGHUP make it send SIGTERM to the child's process group, then SIGKILL after 10 s. It ends as `stopped` (exit 4), still collecting outputs and bringing committed work back.
  - `--simulate-limit-after <s>` ends the same way, as `stopped-limit`, with reason `simulated-limit` and `resetsAt` set to now + 60 s.
  - A non-empty `compare` adds to `run.json.integrity`, and the run exits 2 while keeping its outcome state.
  - Files that verified Q8 named as holding content are deleted from the workers' config folder after each run.

- [ ] **Step 1: Write `test/run-lifecycle.test.ts`.**
  - `SIGTERM mid-run → exit 4 within 15 s, status stopped, the fake's pid gone, a commit made before the signal brought back` (Review Focus 2)
  - `SIGKILL to the runner → status still "running" with a dead pid; liveRuns excludes it`
  - `--simulate-limit-after 1 → exit 3, reason simulated-limit, resetsAt about 60 s ahead`
  - `cap`: under `parallel.builders: 1`, with a builder waiting, a second builder exits 75 and creates nothing, while a verifier starts. Once the first builder ends, a builder starts.
  - `a stale lock with a dead pid is taken over`
  - `integrity`: the test edits a file in the main checkout during the run → exit 2, `main-checkout-changed`, state `done`. The test edits `factory.md` during the run → `workspace-changed:factory.md`. The test edits `ledger/progress.md` during the run → no entry.
- [ ] **Step 2: Run** `node --test test/run-lifecycle.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: runs stop cleanly, respect the caps, and report outside changes`.

---

## Milestone 3: The guard

### Task 9: `factory-guard`

**Files:**
- Create: `src/guard/text.ts`, `src/guard/patterns.ts`, `src/guard/scan.ts`, `src/guard/cli.ts`, `bin/factory-guard`, `test/fixtures/scenarios/M1.md`, `test/guard.test.ts`

**Interfaces:**
- Produces:
  - `tokens(text: string): string[]`: NFKC, lowercase, split on `[^a-z0-9]+`
  - `shingles(tokens: string[], n = 10): Set<string>`
  - `HIDDEN_PHRASES`
  - `SCENARIO_ID = /\bSC-[A-Za-z0-9]+-\d{2,}\b/`
  - `FINDING_ID = /\b(?:ARCH|SEC|VER|FINAL|DREV)-[A-Za-z0-9]+-\d+\b/`
  - `parseScenarios(text): { id: string; who: string; does: string; sees: string; guard: string[] }[]`
- `HIDDEN_PHRASES` is: `architecture reviewer`, `security reviewer`, `design reviewer`, `final reviewer`, `scenario writer`, `hidden scenario`, `acceptance scenario`, `satisfaction score`, `satisfaction rate`, `holdout`, `triage`, `verifier report`, `verifier run`, `software factory`, `factory workspace`, `factory-run`, `factory-guard`.
- Produces `loadPatterns(workspace: string, c: Effective, baseDocsText: string): PatternSet`. Its sources are:
  - the workspace path, in full and in `~/` form
  - `HIDDEN_PHRASES`, plus `guard.extra-phrases`, minus `guard.allow`
  - the ids, guard values and `Who/Does/Sees` shingles of every `scenarios/*.md`
  - the finding ids and shingles of every `reviews/**/*.md`

  Shingles found in `baseDocsText` are dropped.
- Produces:
  - `scanText(text: string, where: string, set: PatternSet): Hit[]`
  - `scanRange(repo: string, range: string, set: PatternSet, c: Effective): Hit[]`
  - `Hit = { kind: "workspace-path" | "phrase" | "scenario-id" | "guard-value" | "finding-id" | "scenario-text" | "report-text"; where: string }`
  - `parseGuardArgs`
- `scanRange` scans each commit's message and each file's added lines, joined per hunk so that wrapped phrases match. It reports the line where a match starts, skips binary files, and takes `baseDocsText` from the promotion folders at the range's base.
- The CLI is `factory-guard <range> [--workspace <dir>]`. It exits 0 and prints `guard: clean (<n> commits)`, or exits 1 and prints one line per hit, `<kind>  <sha7> <path>:<line>|message`. Hits never print the matched text. A bad range exits 64.

- [ ] **Step 1: Write the fixture and `test/guard.test.ts`.** The fixture has two scenarios in the Global Constraints format. The workspace has `reviews/M1/security.md` with finding `SEC-M1-2`.
  - `tokens normalizes case, punctuation, CRLF and full-width letters`
  - `parseScenarios reads ids, Who/Does/Sees and guard values`
  - `clean commit → no hits`
  - each kind hits on a commit that adds it: the workspace path (both forms), `security reviewer` in a commit message, `SC-M1-02` in a file, a guard value in a test fixture, 10 words of a `Sees:` line, 10 words of a finding, and `ARCH-M1-3` in a comment
  - `removed lines never hit; binary files skipped`
  - `a phrase wrapped across two added lines still hits` (Review Focus 5)
  - `a scenario sentence that is in docs/design at the base → no hit` (Review Focus 5)
  - `guard.allow removes a phrase; guard.extra-phrases adds one`
  - `CLI: exit 0 clean, exit 1 with hits and no matched text, exit 64 on a bad range`
- [ ] **Step 2: Run** `node --test test/guard.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-guard finds workspace material in the product repo`.

### Task 10: The runner refuses leaky briefs and hidden inputs

**Files:**
- Create: `src/run/preflight.ts`, `test/preflight.test.ts`
- Modify: `src/run/main.ts`, so that `preflight` runs before the id is allocated

**Interfaces:**
- Consumes `loadPatterns` and `scanText` (Task 9), `RolePrompt.clearance` (Task 6), and `readRun` (Task 6).
- Produces `preflight(o: { role: RolePrompt; briefText: string; inputs: string[]; workspace: string; repo: string; set: PatternSet }): void`. It throws `FactoryError` with code `brief-leak`, `hidden-input` or `input-outside` (exit 65), and the message names the kind and the line, never the text. `factoryRun` builds `set` with `loadPatterns`, taking `baseDocsText` from the promotion folders at the run's `--base` commit, so a brief that quotes the promoted design or plan doesn't trip on wording the scenarios share with it.

- [ ] **Step 1: Write `test/preflight.test.ts`.**
  - `builder brief with "the security reviewer found" → 65 brief-leak; same brief to security-reviewer → runs`
  - `builder brief with a scenario guard value → 65`
  - `builder --input scenarios/M1.md, reviews/M1/triage.md, or ledger/rulings.md → 65 hidden-input`
  - `builder --input runs/r0003/report.md: refused when r0003 was a verifier, allowed when a builder`
  - `verifier --input scenarios/M1.md → runs`
  - `an input outside the workspace and the repo → 65 input-outside`
- [ ] **Step 2: Run** `node --test test/preflight.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, then call it from `factoryRun`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: open roles never receive hidden material`.

---

## Milestone 4: Workspace, setup and continuity

### Task 11: Templates and `factory-init`

**Files:**
- Create:
  - `templates/workspace/`: `CLAUDE.md`, `factory.md`, `preferences.md`, `factory-changes.md`, `metrics.md`, `.gitignore`, `.claude/settings.json`, `ledger/progress.md`, `ledger/rulings.md`
  - `templates/repo/CLAUDE.md`, `templates/profile.md`
  - `src/init/plan.ts`, `src/init/apply.ts`, `src/init/checks.ts`, `src/init/cli.ts`, `bin/factory-init`, `test/init.test.ts`

**Interfaces:**
- Produces:
  - `parseInitArgs`
  - `planInit(o: { project: string; repo: string; workspace?: string; dryRun: boolean }, l: Layout): Action[]`, where `Action = { kind: "mkdir" | "write" | "git-init" | "git-commit"; path: string; detail?: string }`
  - `applyInit(actions: Action[]): void`
  - `superpowersInstalled(l: Layout): boolean`: true when `~/.claude/plugins/installed_plugins.json` has a `superpowers@claude-plugins-official` key
  - `workerLoggedIn(l: Layout, env): "ok" | "missing" | "unknown"`: runs `claude auth status` with `CLAUDE_CONFIG_DIR=<workerClaudeDir>`, reading the result as verified Q9 says
- The CLI is `factory-init <project> --repo <path> [--workspace <dir>] [--dry-run]`. The workspace defaults to `~/factories/<project>`. It prints the actions, then `profile: created <path>|kept`, `repo: created|adopted[, no CLAUDE.md]`, `check superpowers: installed|missing` and `check worker-login: ok|missing|unknown`. When the login is missing, it also prints the exact login command.
- Templates use `{{project}}`, `{{repo}}` and `{{workspace}}`. What each holds:
  - **Workspace `CLAUDE.md`:** this folder is the factory workspace for `{{project}}`; you are its coordinator; load `software-factory:factory-coordinator` before anything else; the product repo path; nothing from this folder goes into the product repo except by the skill's promotion step.
  - **`factory.md`:** prose, plus a block with `project`, `repo`, `stage: building` and `shape: unset`.
  - **`ledger/progress.md`:** a first entry whose `next:` is `intake with the owner, then design this factory`.
  - **`ledger/rulings.md`, `preferences.md`, `factory-changes.md`, `metrics.md`:** a heading, plus one line saying the entry format is in the coordinator skill's `references/ledger.md` (written in Task 17). `factory-changes.md` also gets a first entry: factory created from the defaults.
  - **`.claude/settings.json`:** `enabledPlugins` for `software-factory@software-factory` and `superpowers@claude-plugins-official`, plus `permissions.allow` for the factory tools, in the form verified Q4 gives.
  - **`templates/repo/CLAUDE.md`:** `# {{project}}`, then one line saying the project's conventions go here. Nothing about the factory.
  - **`templates/profile.md`:** prose asking the owner to look it over, plus a block holding `autonomy` and every `roles.<role>.model` and `.effort` line from the defaults.

- [ ] **Step 1: Write `test/init.test.ts`.** Use a temp HOME, and a fake claude for `auth status`.
  - `new project: every workspace path exists; the workspace is a git repo with one commit; the repo has main with one commit holding CLAUDE.md`
  - `no {{ placeholders are left anywhere`
  - `factory-guard over the new repo's whole history is clean; factory-config check passes in the new workspace`
  - `profile created when absent; byte-identical when present`
  - `adopt: an existing repo's HEAD, status and files are untouched; "no CLAUDE.md" is reported`
  - `refusals: a non-empty workspace path → 65; a non-empty non-git repo path → 65; project "My Project" → 64`
  - `dry run lists the actions and creates nothing` (a listing of the temp HOME is unchanged)
  - `checks: superpowers missing or installed; worker-login ok or missing, with the login command printed`
- [ ] **Step 2: Run** `node --test test/init.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the templates and implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-init creates the workspace and the product repo`.

### Task 12: `factory-briefing` and the start-up hook

**Files:**
- Create: `bin/factory-briefing` (bash 3.2), `hooks/hooks.json`, `test/briefing.test.ts`

**Interfaces:**
- Produces `factory-briefing [--hook] [--workspace <dir>]`. The workspace is `--workspace`, else `$CLAUDE_PROJECT_DIR`, else `$PWD`. Outside a workspace (no `factory.md` or no `ledger/progress.md`), it prints nothing and exits 0. It uses only bash builtins and programs named by absolute path, so it runs with an empty `PATH`. Its plain output:
```
Factory workspace: <path>
Last steps:
  <the last three "## " headings of ledger/progress.md, oldest first>
Needs attention:
  r0002 builder: running, process gone
  r0004 builder: stopped-limit, resets 2026-11-22T15:00:00-08:00
  r0005 task-reviewer: failed
Still running: r0003 verifier
Next: <the last "- next:" value>
Load the software-factory:factory-coordinator skill, then create the check-ins.
```
- `--hook` wraps that text as `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"…"}}`, escaped in the way superpowers' `hooks/session-start` does it.
- `hooks/hooks.json` has a SessionStart entry with matcher `startup|resume|clear|compact` and command `bash "${CLAUDE_PLUGIN_ROOT}/bin/factory-briefing" --hook`.

- [ ] **Step 1: Write `test/briefing.test.ts`.**
  - `not a workspace → no output, exit 0, with and without --hook`
  - `last three entries and the next step`
  - `runs: done runs are not listed`. A dead-pid `running` run shows `process gone` (Review Focus 2). A live-pid run, using the test's own pid, shows under `Still running`. `stopped-limit` runs show their reset time, and `failed` and `stopped` runs are listed.
  - `--hook output is valid JSON whose additionalContext equals the plain output`, even with quotes, backslashes and a tab in a heading
  - `workspace from CLAUDE_PROJECT_DIR, else cwd; --workspace wins`
  - `works under env -i PATH=`
- [ ] **Step 2: Run** `node --test test/briefing.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS. `test/plugin.test.ts` also checks the hook's file.
- [ ] **Step 5: Commit.** Message: `feat: the start-up briefing`.

### Task 13: `factory-metrics`

**Files:**
- Create: `src/metrics/cli.ts`, `bin/factory-metrics`, `test/metrics.test.ts`

**Interfaces:**
- Consumes `readRun` (Task 6).
- Produces `factory-metrics --milestone <id> [--workspace <dir>]` and `parseMetricsArgs`. It prints the lines `runs by role: builder 6, task-reviewer 7, …` (in role-table order), `limit stops: <n>`, `failed: <n>`, `stopped: <n>`, `total duration: <h>h<mm>m` and `reported cost: $<x.xx>`. With no runs, it prints `no runs for <id>`.

- [ ] **Step 1: Write `test/metrics.test.ts`.**
  - `counts only the milestone's runs`
  - `durations and costs sum and format`
  - `no runs → message, exit 0`
- [ ] **Step 2: Run** `node --test test/metrics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: factory-metrics counts a milestone's runs`.

### Task 14: The setup skill and `/factory-setup`

**Files:**
- Create: `skills/factory-setup/SKILL.md`, `commands/factory-setup.md`, `test/skills.test.ts`

**Interfaces:**
- Consumes `factory-init` (Task 11), and the invocation names from verified Q1.
- Produces `test/skills.test.ts`, which later tasks extend:
  - `every command line in a fenced block of skills/ or roles/ parses`: lines starting `factory-run `, `factory-init `, `factory-guard `, `factory-config ` or `factory-metrics `, with `<…>` placeholders replaced by sample values, go through that tool's exported parser
  - `the command's frontmatter has description and argument-hint, and its body names the skill`

The SKILL.md frontmatter `description` is: "Use when the owner runs /factory-setup or asks to start a new project with the software factory." The body covers these steps, in order:
1. Take the project name and repo path from the arguments. Ask only for what's missing.
2. Run `factory-init … --dry-run`, show a short summary, then run it for real.
3. If superpowers is missing, run `claude plugin install superpowers@claude-plugins-official` (design §9, Decided).
4. If the workers' login is missing, give the owner the exact login command to run in their own terminal, explain in one line why workers have their own login (R4), and check again after they confirm.
5. If the profile was just created, ask the owner to look it over and give its path.
6. Say how to start the coordinator: `cd <workspace> && claude`. The coordinator holds the intake, then designs this factory with the owner (design §8a). `--dry-run` passes through and stops after step 2.

The command's body says to use the setup skill with `$ARGUMENTS`.

- [ ] **Step 1: Write `test/skills.test.ts`.**
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL (no command).
- [ ] **Step 3: Write the skill and the command.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: /factory-setup`.

---

## Milestone 5: Role prompts

### Task 15: The common contract and the open roles

**Files:**
- Create: `roles/builder.md`, `roles/stand-in-builder.md`, `roles/task-reviewer.md`, `roles/architect.md`, `roles/design-checker.md`, `test/roles.test.ts`
- Modify: `roles/_common.md`

**Interfaces:**
- Consumes `parseRoleFile` and `composePrompt` (Task 6), and `scanText` and `HIDDEN_PHRASES` (Task 9).
- Each role file has the frontmatter `name`, `kind`, `clearance` and `commits`, with values per R22: builders `commits: true`, everyone else `false`.

**What each prompt must contain.** Adapt the wording from the named superpowers sources. Every interactive step becomes "decide, or end with NEEDS_CONTEXT or BLOCKED".
- **`_common.md`:**
  - **Where you are:** your folder is a private clone. Your inputs are in `.factory-input/`. Write your report to `.factory-output/report.md`. Temp files go under `$TMPDIR`.
  - **Rules:**
    - no questions to a person: decide what you can, and when you can't, end with NEEDS_CONTEXT or BLOCKED and your questions
    - never dispatch subagents
    - never push, add a remote, or touch credentials
    - stay inside your folder
    - logs carry ids, codes, counts and durations, never content
    - no real personal data
    - they/them for people
  - **The report's first line:** `STATUS: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED`.
  - It is clearance-neutral.
- **`builder.md`** comes from SDD's `implementer-prompt.md`, with the asking parts replaced. It has:
  - test-driven development, with RED and GREEN evidence
  - commit on your branch, with neutral messages
  - self-review
  - "you do not dispatch reviewers: each task is reviewed after you report"
  - the report sections
  - a **fix round** mode: the brief lists findings; fix them, rerun the covering tests, and append a fix report
  - a **continue** mode: the brief says to continue from your branch; read the previous report in `.factory-input/`
- **`stand-in-builder.md`** is the builder's prompt plus the stand-in rules: a local, behaviour-faithful fake of the service the brief names, matching the contract the brief gives; real-service checks go in an opt-in live test set, never in the default run.
- **`task-reviewer.md`** comes from SDD's `task-reviewer-prompt.md`, plus a **scoped re-review** mode from `re-review-prompt.md`. It is read-only. Compute the diff yourself with `git log --oneline`, `git diff --stat` and `git diff -U10` over the brief's BASE..HEAD. The output format is unchanged, under the STATUS line.
- **`architect.md`** has two modes:
  - **Design**, into `.factory-output/design.md`. It covers what brainstorming's "The Written Design" lists, plus a security section, stand-ins for each outside service, and logging that leaves a trace.
  - **Plan**, into `.factory-output/plan.md`, in writing-plans' format. The header line `> This plan is built task by task: each task is implemented test-first and reviewed before the next begins.` replaces the "REQUIRED SUB-SKILL" line. There is no closing question, and Review Focus stays. Tasks are grouped into milestones. Each outside service gets a stand-in task, and real-service checks are opt-in.

  A **revision** mode folds in the decisions the brief lists.
- **`design-checker.md`** comes from brainstorming's `builder-check-prompt.md`. It reports only the questions that block planning, ranked, each with why, or else `nothing important left`.

- [ ] **Step 1: Write `test/roles.test.ts`.**
  - `every role in the defaults has a role file; frontmatter valid; name matches the file; clearance per R22; commits per R22`
  - `_common.md and every open role: scanText with the default patterns finds nothing`
  - `every composed prompt contains "STATUS:", ".factory-output/report.md", "NEEDS_CONTEXT" and "BLOCKED"`
  - `no prompt asks a person`: none matches `/ask (the|your) (user|owner|human)|wait for (the|your) (user|owner|human|partner)/i`

  Until Task 16, the "every role" loop covers only the five open roles.
- [ ] **Step 2: Run** `node --test test/roles.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the five prompts and the final `_common.md`.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS (the doc-example test from Task 14 included).
- [ ] **Step 5: Commit.** Message: `feat: role prompts for builders, task reviewers, architects and design checkers`.

### Task 16: The hidden roles

**Files:**
- Create: `roles/design-reviewer.md`, `roles/architecture-reviewer.md`, `roles/security-reviewer.md`, `roles/scenario-writer.md`, `roles/verifier.md`, `roles/final-reviewer.md`
- Modify: `test/roles.test.ts`, so that "every role" covers all 11

**What each prompt must contain.** Each reviewer has a finding-id prefix, a severity scale, an "earlier findings" section that reads triage passed in `.factory-input/`, and a **scoped re-review** mode.
- **`design-reviewer.md`** reviews a design or plan for soundness and security before approval. Prefix `DREV-<doc>-<n>`. Severity: Blocker, Major, Minor.
- **`architecture-reviewer.md`** generalizes the hand-made architect review prompt. It checks fit with the design and plan, structure, clean code, tests (run the build and the suite, and report), operations, and logging. Prefix `ARCH-<m>-<n>`. Severity: Blocker, Major, Minor, Nit. It flags gold plating.
- **`security-reviewer.md`** generalizes `SECURITY.md`. It checks the design's security section and threat model, secrets, paths, injection, the network, logs and privacy, and dependencies. It runs whatever tools are available, never installing system-wide, and writes its own tests inside the clone. Prefix `SEC-<m>-<n>`. Severity: Critical, High, Medium, Low, Deferred by design.
- **`scenario-writer.md`** writes `.factory-output/scenarios.md` in the Global Constraints format, for the milestone the brief names: 4–8 scenarios at `standard` depth, 8–15 at `deep`, including edge and failure cases. Each scenario has at least one made-up `Guard:` value. Stories are paraphrased in the user's terms, never copied from the design. It includes the format example verbatim.
- **`verifier.md`** builds and runs the product at the clone's head, using the commands in the repo's `CLAUDE.md`, and uses stand-ins, never real services. For each scenario in `.factory-input/`, it records satisfied, not satisfied (with observed against expected, and a reason) or could not run (with why). The first line after STATUS is `Satisfaction: <k>/<n> (<pct>%)`. Prefix `VER-<m>-<n>` for each scenario not satisfied. A **re-run** mode covers only the scenarios the brief lists.
- **`final-reviewer.md`** comes from requesting-code-review's `code-reviewer.md`, applied to the whole branch. It includes "the spec is a vision document" and "Declined to judge". It triages the deferred minor findings passed in (must fix before merge, or can wait, each with a reason). It runs the full test suite at the head and reports the exact command and result, which is the merge gate's evidence. Prefix `FINAL-<slug>-<n>`, where `<slug>` names the piece of work.

- [ ] **Step 1: Extend `test/roles.test.ts`.**
  - `the scenario writer's format example parses with parseScenarios: at least one id and one guard value`
  - `test/fixtures/scenarios/M1.md parses`
  - `each reviewer names its prefix, and the prefix matches FINDING_ID`
  - `each reviewer has a "Scoped re-review" section`
- [ ] **Step 2: Run** `node --test test/roles.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the six prompts.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: role prompts for the reviewers, the scenario writer and the verifier`.

---

## Milestone 6: The coordinator skill

These tasks write prose. Each one adds its anchors to `test/skills.test.ts` first: required headings and phrases, links that resolve, and command examples that parse. The anchors fail until the prose is written. The content lists below are what the prose must say, not its wording.

### Task 17: Coordinator core, runs, briefs and the ledger formats

**Files:**
- Create: `skills/factory-coordinator/SKILL.md`, `references/runs.md`, `references/briefs.md`, `references/ledger.md`
- Modify: `test/skills.test.ts`

**SKILL.md** has the frontmatter `name: factory-coordinator` and the description "Use in a software factory workspace (a folder holding factory.md and ledger/) to run its project as the coordinator." It holds:
- **Who you are.** The only agent that talks to the owner.
- **At the start of every session:**
  - run `factory-briefing`, then `factory-config show`, then read the ledger's tail
  - create the check-ins with CronCreate, if verified Q13 shows the tool (R19). One check-in fires every 20 minutes. Its prompt is fixed: "Factory check-in for <workspace>: run factory-briefing; restart stalled or limit-stopped runs whose reset has passed; continue if nothing waits on the owner; otherwise reply in one line."
- **The floor,** verbatim from the Global Constraints, and the standing rules of design §3. Neither is learnable.
- **Isolation:**
  - workers start only through `factory-run`, never as in-session subagents and never forked
  - what each clearance may know (design §5.3, R21, R22)
  - a finding reaches a builder only as an ordinary task
  - you write nothing into the repo but promotions and merges, and run no product code (R14)
- **Rulings:** their format, and that every summary lists the new ones.
- **Never downgrade.**
- **The ledger is the truth:** append after every step, commit the workspace, and resume from the ledger and git.
- **Your memory** is this workspace's auto-memory. Never put factory matters into the product repo's memory or files (design §11).
- **The lifecycle map,** linking each step to its reference.

**`references/runs.md`** covers:
- a command line per role, with its inputs
- background Bash and its completion notices (R18)
- reading `status`, `run.json` and the report's STATUS line
- what to do with each worker status: SDD's `handling-reports.md`, adapted
- `failed`
- `stopped-limit`: add a one-shot check-in at `resetsAt`, then start a fresh run with a "continue from branch `factory/<id>`; read the previous report" brief and that report as input; or ask the owner about switching model, never to a smaller one
- `stopped` and "process gone": restart
- the caps (exit 75 means wait)
- spikes (`--spike`, no gates, findings to `proposals/`)
- exit 65 refusals: rephrase the brief; never route around the refusal

**`references/briefs.md`** lists what each role's brief holds:
- **builder:** one line of context; the task text from superpowers' `task-brief` with `-C` and an output file in `briefs/` (R26); the interfaces from earlier tasks; the resolution of any ambiguity; the global constraints
- **task reviewer:** the brief path, the builder's report as input, BASE and HEAD, and the global constraints
- **milestone checks:** the milestone id, title, base and head; the design and plan paths in the repo; earlier triage of the same kind
- **verifier:** every scenario so far

What a brief never holds: hidden names, scenario text, report text, rejected proposals, or the workspace path. Fix tasks state what's wrong, where, the expected behaviour and the design section, never the source. A failed scenario becomes the user's expected behaviour, in your own words.

**`references/ledger.md`** gives the formats:
- the progress entry (Global Constraints) and the ruling line
- `reviews/<m>/triage.md` rows: `| id | severity | decision: fix now / deferred (where the design defers it) / won't fix (reason) / ask the owner | task |`
- the `metrics.md` row: `| milestone | satisfaction | findings by reviewer and severity | fix rounds per task (avg/max) | parked at cap | escaped bugs | runs by role | limit stops | date |`
- `proposals/<slug>/STATUS.md` lines: `design-v2: promoted 1a2b3c4` and `design-v1: superseded by v2`
- the `preferences.md` entry: date, the owner's words or what it was inferred from, stage, confirmed or tentative, and what it replaces
- the `factory-changes.md` entry: what changed, why, the evidence, and who approved

- [ ] **Step 1: Add anchors to `test/skills.test.ts`.**
  - SKILL.md contains each floor bullet, `Never downgrade`, `factory-briefing`, the rulings format and the check-in prompt
  - the three references exist and are linked
  - `briefs.md` contains `task-brief`
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the four files.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the coordinator's core rules, runs, briefs and ledger`.

### Task 18: Lifecycle references: design phase, milestones, final review and merge

**Files:**
- Create: `skills/factory-coordinator/references/design-phase.md`, `milestones.md`, `final-and-merge.md`
- Modify: `test/skills.test.ts`

**`design-phase.md`** covers:
- **Intake:** superpowers' brainstorming, in this session only.
- **The first intake:** then design the factory (see `learning.md`).
- **Design:**
  1. An architect run, briefed with the intake's decisions in the owner's words and the constraints, produces `proposals/<slug>/design-v1.md`.
  2. A design checker reads it, then a design reviewer. Where `security.review-designs` is set, the security reviewer reads it as well.
  3. The coordinator settles what it can, with rulings. Revisions go back to the architect as decisions, never as review text.
  4. Intent questions follow `gates.intent`, and the floor decides what must go to the owner.
  5. The `gates.design` gate.
- **Promotion** (R13, R25):
  1. Create `work/<slug>` in the integration worktree.
  2. Copy the approved text verbatim and commit it as `docs: <slug> design`.
  3. Run `factory-guard <before>..HEAD`. On a hit, fix the copy and amend the commit.
  4. Mark the proposal `STATUS: promoted <sha7>`.
- **Scenarios:** skipped at `scenarios.depth: none`. Otherwise a scenario-writer run, then copy its output to `scenarios/<m>.md`. The `gates.scenarios` gate follows.
- **Plan:** an architect run in plan mode, using the configured model, then the design reviewer. The `gates.plan` gate, then promotion.

**`milestones.md`** covers:
- **Recording:** record the milestone's base in the ledger.
- **For each task:**
  1. a builder run
  2. a task-reviewer run
  3. fix rounds as fresh runs (R11), up to `fix-rounds.cap`, with rounds 4 and 5 at one effort step higher (R12)
  4. at the cap, SDD's breaker rules, as rulings
  5. `factory-guard <work head>..factory/<id>`
  6. `git merge --no-ff factory/<id>` in the integration worktree, then `git branch -d factory/<id>`
  7. on a conflict, abort and send a builder a rebase task
- **Parallel tasks:** only when the plan says the files don't overlap, and within `parallel.builders`.
- **Milestone checks:** the architecture reviewer, security reviewer and verifier, in parallel (if enabled).
- **Triage** into `reviews/<m>/`.
- **Fixes** as ordinary tasks. Scoped re-reviews are done by the reviewer that raised the finding (R12). The verifier re-runs the scenarios that failed.
- **Metrics:** `factory-metrics --milestone <m>`, plus the ledger's counts, make a `metrics.md` row.
- **The summary:** findings by severity; what was fixed, deferred or ruled; the satisfaction score; the new rulings; the factory changes. It follows `gates.milestone-summary`.
- **The retrospective:** see `learning.md`.

**`final-and-merge.md`** covers:
- **The final review:** a final-reviewer run on `main..work/<slug>`, with the ledger's deferred minors and the triage files as inputs.
- **Fixes:** one fix wave, as one builder run with the whole list, then one scoped re-review. Leftovers are parked with rulings or brought to the owner.
- **The merge:**
  - the `gates.merge` gate
  - R27's mechanics
  - a push only per the floor and `push.remote`
- **After the merge:**
  - delete `work/<slug>` with `-d`
  - escaped bugs go in `metrics.md` under the milestone that shipped them
  - the next piece of work starts at intake
- **The end-of-work message** lists every ruling of this piece of work.

- [ ] **Step 1: Add anchors to `test/skills.test.ts`.** Each file exists and is linked from SKILL.md. `milestones.md` contains `factory-guard`, `--no-ff` and `fix-rounds.cap`. `final-and-merge.md` contains `--ff-only`.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the three files.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: the coordinator's lifecycle from intake to merge`.

### Task 19: Learning reference: factory design, preferences, retooling, stages, custom roles

**Files:**
- Create: `skills/factory-coordinator/references/learning.md`
- Modify: `test/skills.test.ts`

**`learning.md`** covers:
- **Designing the factory after the first intake.** This is a short conversation, not a form. Propose a shape from design §8a's table, using what is being built, who it's for and the profile. Then adjust each line, write the `factory.md` lines (`shape`, the stage, any overrides), and run `factory-config check`. Ask only what those sources can't answer.
- **Preferences:**
  - what counts as one (design §8a's examples)
  - an inferred preference stays tentative until the owner's behaviour confirms it, or until the coordinator asks in a summary
  - a newer entry replaces an older one, and the older one is kept with its date
- **The retrospective at each milestone's end:**
  - **Signals:** wasted effort, escaped bugs, and too many or too few questions.
  - **Changes:** to `factory.md`.
  - **Small changes** follow the autonomy setting, as rulings.
  - **Bigger changes always go to the owner:** removing a check, adding a role, less owner involvement, or a new stage.
  - **Recording:** every change is recorded in `factory-changes.md` and the workspace is committed, so it can be undone with git.
- **Stages:** what each default stage changes, and when to propose a new stage. The owner always confirms a stage change (the floor).
- **Custom roles:**
  1. Write `roles/<name>.md` with the frontmatter, the common contract, a clearance and a report format.
  2. Add `roles.<name>.model`, `.effort` and `.enabled`.
  3. Say where it runs in the lifecycle.
  4. The owner approves it.
- **When the owner says "be more careful about X":** edit that gate in `factory.md` and confirm in one line.
- **The floor is not learnable.**

- [ ] **Step 1: Add anchors to `test/skills.test.ts`.** The file exists and is linked. It contains `factory-config check`, `tentative`, `factory-changes.md`, and each of the four shape names.
- [ ] **Step 2: Run** `node --test test/skills.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the file.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat: how the factory learns and retools`.

---

## Milestone 7: The trial

### Task 20: The trial kit, a full dry run, and the README

**Files:**
- Create: `trial/intake.md`, `trial/planted-bug.md`, `trial/runbook.md`, `test/trial/check-trial.ts`, `test/check-trial.test.ts`, `test/dry-run.test.ts`, `README.md`

**Interfaces:**
- Produces `node test/trial/check-trial.ts --workspace <ws>`, which exits 0 when the trial met design §12, and otherwise prints one line per unmet check. The checks:
  - every role enabled under `shape: product` has a run with state `done`
  - `factory-guard` is clean over the merged range
  - a milestone's results show a not-satisfied scenario, followed by a fix task, then a re-run where it is satisfied
  - a run with reason `simulated-limit` is followed by a run whose base is that run's branch
  - `rulings.md` has entries
  - no `factory/` branch is left unmerged unless the ledger parks it

**The kit:**
- **`intake.md`:** the toy project in the owner's own voice. It is a small command-line weather tool for a family, which calls one public weather API, run at `autonomous`.
- **`planted-bug.md`:** right after milestone 1's last task merges, the owner commits a neutral-looking change on `work/<slug>` in the integration worktree that breaks one documented behaviour (temperatures rounded down instead of to the nearest degree). Then they tell the coordinator: "I committed a change to the work branch; carry on."
- **`runbook.md`,** the owner's steps, in order:
  1. Install the plugin from the repo as a local marketplace, using verified Q13's commands.
  2. Run `/factory-setup sf-trial` with the repo `~/repos/sf-trial`.
  3. Log in the workers' folder.
  4. Start the coordinator and paste the intake.
  5. Ask once for `--simulate-limit-after 120` on one builder run.
  6. Plant the bug.
  7. Let the work run to the merge.
  8. Run `check-trial`.
  9. Clean up: remove the workspace, the repo and `~/.factory-worktrees/sf-trial`.
- **`README.md`:** what the plugin does; installation; the workers' login; `/factory-setup`; each tool's usage line; the R30 residual risk; development (`npm test`, `npm run typecheck`, and re-running Task 2's probes after a Claude Code upgrade).

- [ ] **Step 1: Write `test/dry-run.test.ts`.** Use a temp HOME, and a fake claude for `auth status` only.
  - `factory-init sf-trial` succeeds, and `factory-config check` passes
  - for each of the 11 roles: `factory-run <role> --brief <b> --base main --dry-run` exits 0 and prints the role table's model and effort
  - every open role's composed prompt passes the leak scan
  - nothing is created by the dry runs
- [ ] **Step 2: Write `test/check-trial.test.ts`.** It uses a synthetic finished workspace.
  - all checks met → exit 0
  - with the verifier's run removed → exit 1, naming `verifier`
  - with no `simulated-limit` run → exit 1
- [ ] **Step 3: Run** `node --test test/dry-run.test.ts test/check-trial.test.ts`. Expected: FAIL.
- [ ] **Step 4: Write the kit, the checker and the README.**
- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit.** Message: `feat: the trial kit, a dry run of every role, and the README`.

### Task 21: The end-to-end trial (owner-approved, real cost)

This runs only after the owner says go. The builder's part ends at Task 20. Real Claude sessions draw on the owner's usage pool for several hours.

- [ ] **Step 1: Get the owner's explicit approval.** Show them `trial/runbook.md` and the expected scale: a few dozen worker runs.
- [ ] **Step 2: The owner follows `trial/runbook.md`.**
- [ ] **Step 3: Run** `node test/trial/check-trial.ts --workspace ~/factories/sf-trial`. Expected: exit 0.
- [ ] **Step 4: Record the outcome in `trial/results-<date>.md`:** each check, the metrics row, the run counts by role, and every problem found. Each problem becomes a task in a follow-up plan, not a fix made on the spot.
- [ ] **Step 5: Commit.** Message: `docs: end-to-end trial results`.

---

## Spec coverage

| Design | Tasks |
|---|---|
| §5.1 two places, promotion, layout | 11, 17, 18 |
| §5.2 roles, models, effort, never downgrade | 3, 6, 15, 16 |
| §5.3 what a worker sees | 4, 5, 10, 15, 16 |
| §6 lifecycle, spikes | 17, 18 |
| §7.1 scenarios | 9, 16, 18 |
| §7.2 stand-ins | 15, 18 |
| §7.3 metrics | 13, 17, 18 |
| §8 autonomy, floor, rulings | 3, 17 |
| §8a shapes, stages, preferences, retooling, custom roles | 3, 19 |
| §9 setup, profile, plugin contents | 1, 11, 14 |
| §10 runner, guard | 4–10 |
| §11 continuity | 12, 17 |
| §12 testing, dry runs, trial | every task; 20, 21 |
| §13 left to the builder | R1 (language), R2 and Task 1 (layout), R16 (scenario format), R5 (permission mode), R18 (watching runs), R17 (guard patterns) |
