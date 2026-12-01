# Engines, and Copilot CLI as the second: design

- **Date:** 2026-11-29
- **Status:** draft for the owner's approval, revised after a technical and security review and a builder check (Review log, at the end)
- **Builds on:** the approved design, [design.md](design.md), as amended by [2026-11-26-review-fixes-and-versioning.md](2026-11-26-review-fixes-and-versioning.md) (security rulings S1–S20, section 18), and the plugin at `main` 56d5580 (0.2.0).
- **Release:** 0.3.0, a minor release, as the owner set it. CONTRIBUTING's rule agrees: a setting the owner uses, `models.fable`, is renamed.

How to read this: **Decided** is the owner's, from the conversation that asked for this design, or a ruling of the session that led it, told to the owner; it binds. **My call** is mine; the owner can change it, and the builder may settle the minor ones. **For the owner** marks the points that need their answer before the build. **C1–C16** are the questions about Copilot CLI that only a live probe can settle (10.1). The build has two phases with a gate between them (10.6).

Everything said here about Copilot CLI comes from `copilot --help`, `copilot help <topic>` and `copilot <command> --help` of version 1.0.117, read on 2026-11-29, and from the reviewer's tests where named. No prompt was sent.

## 1. Why

The plugin is public now, and its workers run only on Claude Code. An owner who also pays for another AI subscription can't use it for the factory's work, and the whole workload lands on one usage pool: when it hits its limit, every role waits.

**Decided:** a worker may run on another CLI, an **engine**, so a project's workload can be spread across subscriptions. GitHub Copilot CLI is first, because the owner can test it live. Codex CLI may come later: a third engine must be one more module, and nothing of it is built now. **Decided:** one engine module per CLI, assigned per role, as `roles.builder.engine: copilot`, with a default in the owner's profile.

**Decided:** what makes the factory safe stays, because it sits outside the CLI: the macOS sandbox, the clean environment, the private clone with no remotes, the reviews, the hidden scenarios and the guard, the decision board and the levels. Only the part that starts the worker's CLI, and reads what it left, becomes pluggable.

## 2. Goals, non-goals, anti-goals

**Goals**

1. A role runs on Copilot CLI by one settings line, with the same isolation as on Claude Code.
2. The owner spreads roles across engines in their profile, and a project may set its own spread.
3. A third engine is one module, plus its verified answers, its stand-in and its docs.
4. The model rule holds on every engine: the role names and defaults (Sonnet `high` builds; Opus `xhigh` for the architect and code reviewers; Fable `high` for the design checker and the design, architecture and security reviewers; Opus `medium` for the verifier and scenario writer), the floor, and Fable never implements.
5. **Decided:** whenever Fable isn't available, a role that would run on Fable runs on Opus at `xhigh`, whatever effort it had, on every engine. No fallback is silent.
6. A Copilot run whose program or token is missing or unusable, whose model isn't mapped, or whose effort the mapped id is on record as not taking, is refused before anything is made; an effort refused only at the CLI's start is a recorded run reason, at no cost.
7. Run records, the status line and `factory-metrics` stay engine-neutral; Copilot's usage is shown in its own units, and USD stays Claude's.
8. An owner who never uses Copilot sees three changes only: the Fable rule, `models.fable`'s new name (the old one still works in settings files), and a longer list of what workers can't read or run. **Decided:** the Claude run path is otherwise 0.2.0's, its login check included.

**Non-goals**

- **Automatic spill-over** to another engine at a usage limit (the seam: 5.6). **Codex** (section 13). A coordinator on another engine.
- Copilot's own model providers (`COPILOT_PROVIDER_*`), its `auto` model, autopilot, fleet and workflow modes.
- A parallel cap per engine: `parallel.builders` and `parallel.checks` count every engine's runs together (my call).
- A per-run spending cap (`--max-ai-credits`): the time cap bounds a run (my call).

**Anti-goals**

- A worker, of either engine, that can do on GitHub what a Claude worker in 0.2.0 couldn't: push, open a pull request, read a private repo, through a token or a login it can reach.
- Hidden material that outlives its run in an engine's state where a later worker can read it: a transcript, a memory, a synced session.
- A model that changes without a line saying so: a switch to Auto, a fallback, a subagent on another model.
- Gold plating: spill-over, BYOK, Copilot's assisted-approval judge, an engine setting for every flag.

## 3. Constraints

- **Copilot CLI's flags** (help): `-p` runs one prompt with no terminal and exits; `--model <id|auto>`; `--reasoning-effort none|minimal|low|medium|high|xhigh|max`, "supported levels depend on the model"; `--output-format json` (JSONL); `--allow-all-tools`, `--allow-all-paths`, `--allow-all-urls`; `--deny-tool` rules, which "win over every allow, even --allow-all and --yolo"; in `-p`, "a tool permission request that would prompt is denied"; `--disable-builtin-mcps` (GitHub's MCP server and `githubiq`); `--no-custom-instructions`; `--no-ask-user`; `--no-auto-update`; `--secret-env-vars`; `--session-id`; `--sync-session=off`; `--usage-output-file`; never-wanted ones such as `--trust-folder`, `--enable-memory`, `--sandbox`, `--share`.
- **No system-prompt file and no off switch for sessions.** Copilot keeps every session's full event log in `$COPILOT_HOME/session-state/<id>/`, unencrypted, and "nothing expires them" (`copilot help sessions`).
- **Its home and cache.** `COPILOT_HOME` (default `~/.copilot`) holds settings, state (`config.json`: trusted folders, signed-in accounts), personal instructions, agents, skills, hooks, MCP servers, plugins, sessions and logs. `COPILOT_CACHE_HOME` (default `~/Library/Caches/copilot`) holds downloaded CLI versions, which a later launch runs unless auto-update is off.
- **Its login.** `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or `GITHUB_TOKEN`, in that order, win over a stored login. `copilot login` stores a token in the system credential store (the reviewer found the item `copilot-cli` in the login Keychain), or in plain text under the home (`storeTokenPlaintext`); `--with-token` reads one from stdin. Accepted: fine-grained tokens with the "Copilot Requests" permission, and OAuth tokens of the Copilot CLI app or of `gh`; classic tokens (`ghp_`) are not.
- **What a clone can inject:** instructions in `CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.claude/rules/`, `.github/instructions/` and `.github/copilot-instructions.md` (repo root and working folder); skills, agents and commands under `.claude/` and `.github/`; repository settings in `.github/copilot/settings.json` and `settings.local.json` ("only the settings a repository can override"); hooks, plugins and marketplaces in `.claude/settings.json`; MCP servers in `.mcp.json` and `.github/mcp.json`. A `-p` run in an untrusted folder "skips its workspace MCP servers and repository hooks". Personal skills also load from `~/.agents/skills/`.
- **Shell commands' environment.** By default Copilot runs `bash -l` once and gives every shell command what a login shell exports (`COPILOT_DISABLE_LOGIN_SHELL_ENV` turns it off). `COPILOT_ALLOW_ALL` set to exactly `true` also trusts the working folder.
- **Every process's environment is readable** by any process of the same account, a sandboxed worker included (`sysctl` `kern.procargs2`; the reviewer tested it).
- **Billing** is in premium requests (one per prompt, times the model's multiplier) or AI credits, never USD; a plan with additional paid usage keeps working past its budget.
- **The plugin's rules:** macOS and `sandbox-exec`; no runtime dependency; erasable TypeScript; tests never run a real CLI or touch `~/.claude`, `~/.copilot` or `~/.config`; logs and records hold ids, codes, counts and durations only; the coordinator never handles a credential; a template format change ships with its migration.

## 4. Approaches

- **(Chosen by the owner) One engine module per CLI, assigned per role.** The differences between CLIs stay visible in one file each; a third engine is one more file.
- **Automatic spill-over** at a usage limit. Not chosen: it would spend another subscription on its own. The seam is left (5.6).
- **A fake `claude` binary wrapping Copilot.** Rejected: it hides the real differences (the prompt route, persistence, the login, limits, cost) where they can't be handled or tested.

## 5. The engine interface

### 5.1 What is Claude-specific today

| Place | What it assumes |
|---|---|
| `src/run/claude.ts` | `claudeArgs`, `BRIEF_PROMPT`, `classify`, `LIMIT_PATTERNS`, `NOT_LOGGED_IN`, `parseReset` |
| `src/run/setup.ts` | `workerArgv` calls `claudeArgs`; `printPlan` writes `claude`; `prepare` checks the model against `ALLOWED_MODEL` and `FABLE_MODEL` and passes it as is; `ancestorClaudeMd` refuses a `CLAUDE.md` above the worktrees (`ancestor-claude-md`), which Copilot, reading only the repo root and the working folder, doesn't need (C9 checks) |
| `src/run/worker.ts` | `runWorker` spawns `sandbox-exec -f <profile> claude` |
| `src/run/collect.ts` | `outcomeOf` calls `classify`; `EXEC_FAILED_TEXT` names `'claude'`; the steps' profile (`steps.sb`) is built by `sandboxFor`, so it carries the Claude allowances today |
| `src/run/env.ts` | `CONTROL_ENV`, `workerSpawnEnv`; `workerPath` drops only `PATH` entries under the plugin root and `~/.claude` |
| `src/run/profile.ts` | `workerEnv`'s `CLAUDE_CODE_TMPDIR`; `sandboxProfile`'s Claude folder, `claudeWritable`, `claudeLogFolder`, `WORKER_INSTRUCTION_FILES`/`_FOLDERS`, `WORKER_PLUGIN_STATE`, and the `~/.claude`, `~/.claude.json*` and `claudeCacheRoot` denies |
| `src/run/integrity.ts` | `snapshot` compares the Claude folder's instruction files (`WorkersFolder`) |
| `src/run/status.ts` | `RunRecord.costUsd`, `sessionId`, `numTurns` |
| `src/init/checks.ts`, `cli.ts` | `workerLoggedIn`, `loginCheckEnv`, `loginCommand`, `VERIFIED_CLAUDE`, `toolChecks`, `loginLines` |
| `src/config/resolve.ts` | `withoutFable`, the `models.fable` row; `validate` has three callers: `src/run/setup.ts`, `src/config/cli.ts` and `src/init/plan.ts` |
| `src/lib/paths.ts`, `src/metrics/cli.ts` | `Layout.workerClaudeDir`; `costUsd` summed as `reported cost` |

The rest of the runner (preflight, the clone, staging, the reap, the stop, collecting outputs, bringing the branch back, the workspace's integrity check, the record) is engine-neutral.

### 5.2 The interface

A new folder `src/engines/` holds the interface, the registry and one module per engine. `src/run/claude.ts` moves to `src/engines/claude.ts`; `BRIEF_PROMPT` and `Outcome` to `src/engines/engine.ts`; the reset-time helpers to `src/engines/reset.ts`.

```ts
// src/engines/engine.ts
import type { Effective, Effort } from "../config/resolve.ts";
import type { Layout } from "../lib/paths.ts";
import type { WorkersFolder } from "../run/integrity.ts";

/** One run, as an engine sees it. Paths are absolute and realpathed. */
export interface EngineRun {
  modelId: string;   // the engine's id for the run's model, floor-checked
  effort: Effort;    // the effort sent, after the Fable rule (section 7)
  clone: string;     // the worker's working folder
  runTmp: string;    // `<clone>.tmp`: the worker's TMPDIR, worker-written
  roleFile: string;  // `<clone>/.factory-input/role.md`, as staged today
  sessionId: string; // a fresh UUID
}

export interface StagedFile { path: string; text: string; readOnly: boolean }

/** What the profile needs for this engine's workers; `sandboxProfile` composes it (section 9). */
export interface EngineSandbox {
  writable: string[];  // beyond the clone, the run temp and `sandbox.writable`
  allowBack: string[]; // read and write, after every worker's denies
  readOnly: { literals: string[]; subpaths: string[]; except: string[] };
  denied: string[];    // read and write, for this engine's workers only (Copilot: ~/Library/Keychains)
}

export interface Outcome {
  state: "done" | "failed" | "stopped-limit";
  reason: string;                 // a code, never content
  resetsAt?: string;
  sessionId?: string;
  numTurns?: number;
  costUsd?: number;               // Claude Code's
  usage?: Partial<Record<"premium-requests" | "ai-credits", number>>;
  otherModels?: string[];         // ids the engine reported besides the mapped one
}

/** Copilot's readiness, before a run is claimed. Claude has none, as in 0.2.0. */
export type Ready = "ok" | "no-program" | "missing" | "unusable";

export interface Engine {
  readonly name: string;            // `claude`, `copilot`
  readonly command: string;         // found by this name on the worker's PATH (S21)
  readonly title: string;
  readonly verifiedVersion: string;
  /** SBPL regexes on this engine's program's real path, exec-denied to every other engine's workers (S29). */
  readonly execPatterns: readonly string[];

  modelId(c: Effective, model: string): string | undefined;
  floorHolds(model: string, id: string): boolean;     // S27
  effortsFor(id: string): readonly Effort[] | undefined; // verified efforts of a mapped id; undefined: none on record

  args(r: EngineRun): string[];                       // no prompt text but a fixed sentence, no secret
  stage(r: EngineRun, prompt: string): StagedFile[];
  controlEnv(r: EngineRun, l: Layout): Record<string, string>;
  readonly secretEnv: readonly string[];              // withheld from the dry run and the steps
  sandbox(r: EngineRun, l: Layout): EngineSandbox;
  ownerPrivate(home: string): string[];               // denied to every worker of every engine (S26)
  workersFolder(l: Layout): WorkersFolder | undefined;

  checkEnv(l: Layout, env: NodeJS.ProcessEnv, scratch: string): NodeJS.ProcessEnv; // S28
  setupLines(l: Layout, env: NodeJS.ProcessEnv): string[];         // `factory-init`'s check lines
  ready?(l: Layout, env: NodeJS.ProcessEnv): Ready;
  /** Under the worker's own profile, after staging, before the worker, synchronous: Copilot's per-run login (C3). */
  beforeWorker?(r: EngineRun, l: Layout, env: NodeJS.ProcessEnv): void;
  /** Paths in the run temp the runner moves aside and removes after the reap, kept run or not. */
  scrub(r: EngineRun): string[];

  readonly usageFile?: string;                        // in the run temp
  classify(o: { exit: number | null; log: string[]; stderr: string; usage?: string; now: Date }): Outcome;
}
```

`checkEnv` takes `scratch`, a fresh absolute folder of the check's own that the caller makes and removes after, so that a check cannot be run without one: Copilot puts `HOME`, `TMPDIR`, its home, its cache and the XDG folders there, never the owner's.

The Claude module returns its 0.2.0 values: identity `modelId`, the five efforts for any id, no `ready`, no `beforeWorker`, nothing to scrub, its folder as `workersFolder`, `setupLines` from `workerLoggedIn` and `loginCommand`.

### 5.3 The registry, and refusals

`src/engines/index.ts` exports `ENGINES` (`claude`, `copilot`) and `engineNamed`, which throws `unknown-engine` (65). `validate` takes the registry as a parameter, as it takes `knownRoles` and `builders`; its three callers pass it, and `resolve.ts` never imports engine code.

All refusals come before anything is made; no new exit code, so `runs.md`'s handling of exit codes stays:

| Code | Where | When |
|---|---|---|
| `unknown-engine` | `factory-config check` (1); `factory-run` as `bad-config` (65) | `engine`, `roles.<role>.engine` or `engines.<name>.*` names no registered engine |
| `model-unmapped` | `check`; `factory-run` (65) | the role's model, from a setting or `--model`, has no line in its engine's table |
| `effort-unsupported` | `check`; `factory-run` (65) | the mapped id's verified efforts (`effortsFor`) lack the effort to be sent, the Fable fallback's `xhigh` included. An id with none on record passes, with `check`'s `note effort-unverified: <key> = <id>` |
| `model-below-floor` | as today | also an id outside its family (S27) |
| `engine-missing` | `factory-run` (65) | Copilot's `ready` is `no-program`: no executable `copilot` in an absolute entry of the worker's `PATH` |
| `engine-logged-out` | `factory-run` (65) | Copilot's `ready` is `missing` or `unusable` |

New run reasons, in `run.json` like today's: `model-unavailable`, when the engine says the plan doesn't offer the id; `effort-unsupported`, the backstop when the CLI refuses an effort at the run's start (an id with no verified efforts, or a list gone stale), so a refusal before the run is the aim, not a promise; and `engine-login-failed`, when `beforeWorker` fails. The others keep their meaning on every engine.

### 5.4 The runner, step by step

- **`prepare`**: resolves the role's engine; applies the Fable rule (section 7); checks `fable-implements` and the floor on the factory name; maps the id (`model-unmapped`); checks the effort (`effort-unsupported`); for an engine with `ready`, checks it (`engine-missing`, `engine-logged-out`). The `Plan` gains `engine`, `engineModel` and `fableFallback`.
- **`makeClone`** writes the engine's staged files into the run temp, mode 0600; then the runner calls `beforeWorker`, if the engine has one. It runs synchronously under the worker's profile, bounded by a timeout (60 s, my call), so a stop asked meanwhile waits that long at most. A failure ends the run `failed`, reason `engine-login-failed` (a timeout or a network failure isn't a credentials problem), with its exit code or `timeout` recorded and its output dropped, since it names the account; no worker starts, and the places are removed as for any failure before the worker.
- **The worker** gets the engine-neutral environment plus `controlEnv`, and `sandbox-exec -f <profile> <command> <args>`. `printPlan` prints `engine:`, `engine model:`, each staged file by path, and each `secretEnv` value as `(withheld)`.
- **The steps that bring the branch back** keep 0.2.0's construction, with the run's engine: the same profile, and the worker's environment less `secretEnv`. For a Claude run that is 0.2.0's `steps.sb` plus S26 and S29's additions.
- **After the reap, and only with its proof** (`WorkerGone`): the run temp is still at `<clone>.tmp`, worker-written and unchecked (`takeClone` moves only the clone, and makes a fresh `<clone>.runner/tmp` for the bundle). So the runner first checks that `<clone>.tmp` is a real folder whose realpath is itself, as `takeClone` checks the clone. Then it opens the engine's `usageFile` with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` (a link refuses; a FIFO can't hang the runner), keeps it only if `fstat` says a regular file, reads at most 64 KiB, and hands the text to `classify`. Then it moves each `scrub` path aside into `<clone>.runner/` by rename, never following it, and removes it, whether or not the run is kept. Without the proof, nothing is read or scrubbed, and the run's folders are kept, as today: on C3's route the kept `<clone>.tmp/copilot-home/config.json` then holds the token in plain text, under the worktrees folder every worker is denied, until `factory-run --close` scrubs it the same way, once no process carries the run's marker.
- **The record** gains `engine` (absent in older records: Claude), `engineModel` when it differs from `model`, `fableFallback: true` when the rule moved the run, `usage`, and `otherModels`. `model` and `effort` are what was sent. The status line and every line `factory-run` prints stay.

### 5.5 Records and metrics

`factory-metrics` keeps its lines for Claude-only workspaces. With a run of another engine among those counted, it adds `runs by engine: claude 9, copilot 4` and `usage: 4 premium requests`, and `--all`'s line per piece of work gains `, <n> premium requests` (or AI credits). `reported cost: $…` stays Claude's `costUsd`. `readRecords` treats a record as unreadable when its `engine` isn't of a name's form, or its `usage` isn't an object with only the keys `premium-requests` and `ai-credits`; a bad amount counts 0, as `amount()` already does for a cost. `metrics.md`'s columns stay.

### 5.6 The seam for spill-over (nothing built)

Today the owner moves a role by hand, with a settings line. Spill-over would add: per-engine limit state from the records' `engine` and `resetsAt`; a per-run `--engine` override in `prepare`; an owner setting, off by default; the coordinator's rule and a decision-log line per move; and auto-resume counting each engine's reset.

### 5.7 The Copilot module, as proposed (pending C1–C15)

```text
copilot -p <fixed prompt> --model <id> --reasoning-effort <effort> --output-format json
  --allow-all-tools --allow-all-paths --allow-all-urls
  --deny-tool shell(git push) --deny-tool shell(git credential) --deny-tool shell(gh) --deny-tool shell(security)
  --disable-builtin-mcps --no-ask-user --no-auto-update --sync-session=off --session-id <uuid>
  --usage-output-file <run temp>/copilot-usage.json
  [--no-custom-instructions]  [--secret-env-vars=COPILOT_GITHUB_TOKEN]
```

Each argument is its own argv entry, with no shell between.

- **The allow flags** are written out. The sandbox is the boundary for paths and the network, as for Claude workers, which have general network access by the owner's decision; Copilot's path check would only turn reads outside the clone into silent denials.
- **The environment** adds `COPILOT_HOME=<run temp>/copilot-home`, `COPILOT_CACHE_HOME=<run temp>/copilot-cache`, `COPILOT_AUTO_UPDATE=false`, `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`, `COPILOT_PLUGIN_DIR_ONLY=true`, and, only on the fallback login route (8.2), `COPILOT_GITHUB_TOKEN` with `--secret-env-vars`. `COPILOT_TASK_WAIT_TIMEOUT_SECONDS` and `COPILOT_TELEMETRY_DISABLED` stay unset, so Copilot's defaults apply (background work waited on up to 600 s, inside the time cap; its telemetry as for any user, as with Claude Code).
- **Staged, read-only** inside the sandbox (ruling 5): `copilot-home/settings.json`, with `remoteExport`, `continueOnAutoMode`, `autoUpdate`, `memory`, `ide.autoConnect` and `includeCoAuthoredBy` false (and `storeTokenPlaintext` true on C3's route); and, on the personal-instructions route only, `copilot-home/copilot-instructions.md`. The profile also denies writes to the run temp's own node and the `copilot-home` folder's own node, so neither can be moved aside and replaced, as for the Claude folder. C15 confirms Copilot runs with them read-only. If it must write `settings.json`, it stays writable, and a worker could change its own run's settings; the flags still hold for what they cover, but `continueOnAutoMode` has no flag, so a switch to Auto would show only in `otherModels`. `runs.md` then says: a run whose `otherModels` names a model outside its own family isn't accepted as that role's run; the coordinator starts it again once and tells the owner. Copilot's own background models that C7 lists are noted only.
- **The role prompt** never goes on a command line, where any process of the owner could read a hidden role's prompt. By C8, one of two routes: **(preferred if C8 shows it holds)** `--no-custom-instructions` with a fixed prompt that names `.factory-input/role.md`, then the brief, then the repo's `CLAUDE.md` for its conventions, so no clone instruction file loads by itself; or the per-run `copilot-instructions.md`, which has the same standing as the clone's `AGENTS.md`. On Claude the role prompt is the system prompt; on Copilot it is not, on either route, and the README says so (9.5).
- **`classify`** follows C6, with C2's not-logged-in shape and C16's limit words (`/You['’]ve (hit|reached) (the|your) [^.]*rate limit/` and the plan's budget message), reads C7's usage fields, and lists in `otherModels` every model `modelMetrics` names besides `engineModel`, which the runner also notes on stderr.

## 6. Configuration

### 6.1 The keys

| Key | Values | Default | Layers |
|---|---|---|---|
| `engine` | a registered engine | `claude` | where a role's model is: defaults, profile, shape, project, their stage lines |
| `roles.<role>.engine` | a registered engine | `engine`'s value | the same |
| `engines.<name>.fable` | `available`, `none` | `available` for Claude; for Copilot, by C5 | the same |
| `engines.copilot.models.<model>` | a Copilot id | none | **the profile only** (S27) |
| `models.fable` | as before | — | old name of `engines.claude.fable`, in settings files, until 1.0 |

- **`roles.<role>.engine` falls back to `engine`**, as `roles.<role>.timeout-minutes` falls back to `timeout.minutes` (`roleTimeout`). After the layers, each role with a `roles.<role>.model` line gets its engine filled from `engine` where no line sets one, with the source `engine@<layer>`, as `fillGates` fills the gates.
- **Why the engine keys sit where a model line sits:** a project may want its own spread. A coordinator-edited line can only send a role to the owner's own login on that engine, and to an id the owner mapped in their profile, so it can't reach a model or a cost the owner didn't choose. **Decided:** choosing a role's engine is still the owner's, by the skill's rule (`learning.md`, `runs.md`): the coordinator proposes and the owner says yes, as for `board.size`.
- **The model table** is the owner's alone. Role models stay `sonnet`, `opus`, `fable` or a full `claude-*` name. `engines.copilot.models.<model>` maps one, by exact spelling, to Copilot's id; it counts only from the profile itself, like `sandbox.writable`, and a line elsewhere is `model-table-outside-profile` in `check` and `bad-config` for a run, through the existing `PROFILE_ONLY` rule (`profileOnlyProblem`), extended from exact keys to this key prefix. The defaults can hold no such line; they document the key. The Claude engine has no table (`engines.claude.models.*` is `unknown-key`).
- **No key names a program, a folder or a token** (S21): a CLI path or folder setting would let a `factory.md` line choose what the checks run outside the sandbox, or open a folder to workers.
- **`models.fable`** in a settings file, at any layer or stage line, reads as `engines.claude.fable` of that layer, and `check` notes it (`note renamed-key: models.fable → engines.claude.fable  (profile)`, exit 0 with notes only). Both in one layer: `config-duplicate` (65). `factory-config show` and `get` speak the new name: `get models.fable` answers `not-set`, which the changelog says.
- **The window** sets only the level.

### 6.2 Validation rows

Each a problem line in today's form, `<code>: <key> = <value>  (<source>)`:

| Key | Problem | When |
|---|---|---|
| `engine`, `roles.<role>.engine`, `engines.<name>.*` | `unknown-engine` | no such engine |
| `engines.<name>.fable` | `bad-value` | not `available` or `none` |
| `engines.claude.models.*`, other `engines.<name>.<key>` | `unknown-key` | |
| `engines.copilot.models.<model>` | `model-table-outside-profile` | set anywhere but the profile |
| `engines.copilot.models.<model>` | `model-below-floor` | `<model>` isn't a factory model name, or the id isn't of its family (S27) |
| `engines.copilot.models.<model>` | `bad-value` | the id isn't `[a-z0-9][a-z0-9.-]*` |
| a role, across rows | `model-unmapped` | its engine's table has no line for its model (for `fable`, the message adds that `engines.copilot.fable: none` falls back to Opus) |
| a role, across rows | `effort-unsupported` | its mapped id's verified efforts lack its effort (no verified list: `note effort-unverified`) |

### 6.3 What `factory-config show` prints

```text
engine = claude  (defaults)
engines.claude.fable = none  (profile)
engines.copilot.models.opus = <id>  (profile)
roles.builder.engine = copilot  (profile)
roles.design-reviewer.effort = xhigh  (engines.claude.fable@profile)
roles.design-reviewer.engine = claude  (engine@defaults)
roles.design-reviewer.model = opus  (engines.claude.fable@profile)
```

### 6.4 Defaults and the profile template

`defaults/factory.md` replaces `models.fable: available` with `engine: claude` and `engines.claude.fable: available`, and its prose gains the keys and the new Fable rule. `templates/profile.md` gains, commented out, `engine`, a `roles.builder.engine: copilot` example, both Fable lines and the Copilot table, its ids left as `<from the probes>` until Phase 2 fills them from C5 (ruling 4). The defaults never hold the table, since it is profile-only; Phase 2 adds `engines.copilot.fable: none` to them if C5 finds no Fable on Copilot.

## 7. The Fable rule

**Decided:** whenever Fable is not available, a role that would run on Fable runs on Opus at `xhigh`, not `max`, whatever effort it had, on every engine. It replaces 0.2.0's "Opus at the same effort" (README, `defaults/factory.md`, `withoutFable`). Fable is unavailable on an engine whose `engines.<engine>.fable` is `none`.

- **In the settings.** After the engines are filled, each role whose resolved model is of Fable's form (`FABLE_MODEL`), on an engine with no Fable, gets `opus` and `xhigh`, with the source `engines.<engine>.fable@<the layer of that line>`, and a mark that it was Fable (`roleConfig` returns `fableFallback: true`). No effort line, from any layer, a stage line or a pinned profile line, counts for it.
- **For a run**, the asked model decides: `--model` if given, else the role's resolved model with its mark. If the asked model is Fable's and the engine has no Fable, the run is Opus at `xhigh`, and `--effort` is set aside, with a stderr note before the run is claimed: `factory-run: fable is unavailable on <engine>: opus at xhigh` (and `, --effort <e> set aside`). **My call, since the runner can't tell the owner's `--effort` from the coordinator's** (both run the same unprompted `factory-run`): no flag beats the fallback. An owner who wants Opus at another effort sets the role's model to `opus` with that effort, which is no fallback. `--model opus --effort <e>` on a Fable role (as the board's fourth and fifth seats run) is not a fallback either, and keeps its effort: the rule defines the fallback, it is no cap, so `--model opus --effort max` still runs at `max` (test 6).
- **`fable-implements`** is checked first, on the asked model.
- **On Copilot**, the fallback needs `xhigh` on the mapped Opus id. If that id's verified efforts lack it, every fallback role on Copilot is `effort-unsupported` in `check` and refused before the run. An id with no verified list passes with a note, and a refusal then shows as the run reason `effort-unsupported`, at the run's start. A level the CLI clamps counts as lacking only if C5 finds an output that names the effort used; if none does, a clamp can't be seen, and the README says so.
- **Recorded:** `run.json`'s `model`, `effort` and `fableFallback`; `show`'s source; the dry run.

**Existing profiles with `models.fable: none`** keep working, with the rename noted. Then: the design checker and the design, architecture and security reviewers move from Opus at `high` to Opus at `xhigh` (deeper reviews, more usage); `board-architecture` and `board-risk` stay Opus at `xhigh`; a Fable role pinned at `max` runs at `xhigh`, which checks less, and one pinned lower runs at `xhigh`, which spends more; a `--model fable` run (a raise) runs Opus at `xhigh` instead of failing on a model the account lacks.

**Tests**, in `test/config.test.ts` and `test/run.test.ts`:

1. `engines.claude.fable: none`: every default Fable role is `opus`/`xhigh` from `engines.claude.fable@profile`, marked; non-Fable roles untouched (replaces "models.fable: none turns every Fable role to Opus at the same effort").
2. A Fable role pinned at `max`, at `low`, by a stage line, or with a full `claude-fable-*` name: `xhigh`.
3. `models.fable: none` gives the same, with `note renamed-key` and exit 0; both names in one layer: `config-duplicate`; `get models.fable`: `not-set`.
4. Fable on Claude, none on Copilot: the design reviewer on Copilot is `opus`/`xhigh`, on Claude `fable`/`high`.
5. The board's seats with Fable off: Opus at `xhigh`.
6. A run of a settings-moved role with `--effort max`, and `--model fable --effort max`: both record `opus`, `xhigh`, `fableFallback: true`, with the note; `--model opus --effort max` on a Fable role: `opus`, `max`, no mark; `--model fable` on a builder: `fable-implements`.
7. A stand-in Copilot whose mapped Opus id's verified efforts lack `xhigh`: a fallback role on it is `effort-unsupported` in `check` and in a run, before anything is made; an id with none on record gets the note, and the stand-in's refusal becomes the run reason `effort-unsupported`.

## 8. Setup and login

### 8.1 What setup prints

```text
check worker-login: ok
check copilot-login: missing
  only roles set to copilot need it: see the README's "The workers' login"
…
check claude: 2.1.332 (the verified version)
check copilot: 1.0.117 (the verified version)
```

`check worker-login:` is Claude's 0.2.0 line, unchanged. `check copilot:` runs `copilot --version` in Copilot's `checkEnv` (auto-update off; `HOME`, `TMPDIR`, a home and cache in a scratch folder that is also its cwd; absolute `PATH` entries only), so it reports what a worker runs, and only the form `GitHub Copilot CLI <x.y.z>.` is a version (else `unknown`); it is `not installed (optional)` when there is no program, and then no login line is printed. `check copilot-login:` prints `ready`'s word (`ok`, `missing`, `unusable`). `--check-login` prints both login lines; its usage doesn't change. They inform and refuse nothing. The setup skill's step 5 points an owner who wants Copilot roles to the README's steps; the coordinator never asks for, reads or relays a token.

### 8.2 The Copilot worker's login

**Why not one logged-in workers' home, like Claude's.** Copilot keeps every session's transcript in its home with no off switch, so in a shared home a builder could read a verifier's session, hidden scenarios and all; it would also carry forward whatever a worker plants: instructions, skills, hooks, MCP servers, trusted folders, approvals. **My call, for the owner:** each run gets a fresh home and cache in its run temp, scrubbed after the reap (S24), and its login comes from a token file the runner reads.

**The token (owner-attested).** The owner makes a fine-grained personal access token on GitHub with only the Copilot Requests permission, repository access "public repositories" read-only, and an expiry they choose (C4 confirms the exact names before the README's text). They store it in their own terminal, never as a `!` command, typing it at a hidden prompt:

```sh
( umask 077 && mkdir -p ~/.config/software-factory/copilot && read -rs t && printf '%s\n' "$t" > ~/.config/software-factory/copilot/token )
```

`read -s` doesn't echo, and `printf` is a builtin, so the token is in no command line or history. Every worker's sandbox denies `~/.config/software-factory`. The tool can't check the token's scope: `ready` sees only the file and the `github_pat_` prefix. The scope is the boundary that matters, so the README's step asks the owner to confirm those settings, and S22 says so.

**How it reaches the run** (C2, C3):

1. **Preferred, if C3 shows it works:** `beforeWorker` runs `copilot login --with-token` under the worker's own profile, `~/Library/Keychains` denied, in `checkEnv` with `COPILOT_HOME` set to the run's fresh home, `storeTokenPlaintext` staged, and the token on stdin. `copilot login --help` says the token goes to the system credential store, and to plain text under the home only if no store is found or it fails; the deny makes it fail, so the owner's own `copilot-cli` item can't be replaced and no new item lands where Claude workers reach it. The token then sits only in that home's `config.json`, readable by that run's worker alone (other runs' temp folders are denied), in no process's environment, and is scrubbed with the home after the reap.
2. **Otherwise:** the token in the worker's `COPILOT_GITHUB_TOKEN`, stripped from its shell commands (`--secret-env-vars`). Every process of the owner, every worker included, can read it there while the run lives (`kern.procargs2`), so the token's scope is then the only boundary.

**The owner's own Copilot login on this Mac.** If the owner ran `copilot login`, the Keychain holds it, and a worker that starts `copilot` itself, with no token and GitHub's MCP server on, could use it. A Copilot worker is denied `~/Library/Keychains` (the reviewer tested that the lookup then fails and HTTPS still answers 200; C11 confirms Copilot still starts), and each engine's program is exec-denied to the other engine's workers (S29). A Claude worker keeps the Keychain, which Claude Code needs, so a copy of `copilot` under another name could still reach that login: the README's existing limit on another app's Keychain token, now with this example (9.5). In 0.2.0 a Claude worker could run `copilot` by name. **Decided:** if C2's nested run shows a Copilot worker can still use a stored or Keychain login despite the deny, the Copilot half stops and returns to the owner; no such fallback is accepted without them.

**`ready`, exactly** (no spawn, no secret read out): `no-program` when no executable `copilot` is on an absolute `PATH` entry; `missing` when the token file doesn't exist; `unusable` when it is a link, not a regular file, not the owner's, has any group or other permission bit, is empty, has more than one line, doesn't start `github_pat_` (so `ghp_` and `gho_` tokens are refused), or can't be read (its errno named, never its text); `ok` otherwise. It never returns `unknown`: everything it needs is in the file. An expired or revoked token passes and fails the run at its start as `not-logged-in` (C2's shape), at no cost.

**Removing it:** the README's "Removing the plugin" adds revoking the token on GitHub.

## 9. The sandbox, and what a worker can reach

### 9.1 What doesn't change

0.2.0's rules and their order stay for every engine (`sandboxProfile`'s steps 1–8): writes denied, then allowed in the clone, the run temp, `sandbox.writable` and the devices; the code root denied, the repo read back read-only; the private places denied; the stat-able folders above; `git-credential-*`, `docker-credential-*` and `gh` not runnable; signals within the sandbox only; no job creation, `lsopen` or Apple events. `workerEnv`'s engine-neutral part stays, and `PASSED_ENV` stays `HOME`, `PATH`, `LANG`, `TERM`, `USER`, so no `GH_TOKEN`, `GITHUB_TOKEN` or `COPILOT_*` of the owner's reaches a worker.

### 9.2 What changes per engine

`sandboxProfile` composes, in the existing order: the engine-neutral rules; every engine's `ownerPrivate`, denied to every worker; the run's engine's `denied`; every other engine's `execPatterns` as process-exec denies; then the run's engine's allowances. `workerPath` also drops `PATH` entries under any `ownerPrivate`.

- **Claude** keeps its 0.2.0 allowances, moved into its module. `CLAUDE_CODE_TMPDIR` moves into its `controlEnv`: a Claude worker gets the same variables and values as in 0.2.0 (only a `PATH` entry under a newly denied folder is dropped, and the order of the dry run's `env:` lines changes). Its `ownerPrivate`: `~/.claude`, `~/.claude.json*`, `claudeCacheRoot`. Its `execPatterns`: `/claude$` and the real path of its versions (`/\.local/share/claude/versions/[^/]+$`).
- **Copilot** gets nothing writable beyond the clone, the run temp and `sandbox.writable`; its staged files read-only (5.7); `denied`: `~/Library/Keychains`; `ownerPrivate`: `~/.copilot`, `~/Library/Caches/copilot`, `~/.config/github-copilot`, `~/.agents`; `execPatterns`: `/copilot$` and the real paths C11 finds for a Homebrew or npm install. The Claude folder, its Keychain write and its locks aren't open to it.
- **The integrity check** compares the run's engine's `workersFolder`: Claude's folder; none for Copilot.

### 9.3 What a Copilot worker could reach, and what closes it

GitHub's MCP server acting with a token (`--disable-builtin-mcps`; the token's scope); a token in its environment or home (C3's route, else scope); session transcripts for later workers (a home per run, scrubbed); session sync to GitHub (`--sync-session=off`, `remoteExport: false`); repository memories on GitHub (never `--enable-memory`); sharing (never `--share`, `--share-gist`); the owner's login-shell exports (`COPILOT_DISABLE_LOGIN_SHELL_ENV=1`); repo hooks and workspace MCP servers (no folder trust: never `--trust-folder` or `COPILOT_ALLOW_ALL`); a downloaded CLI the owner's own `copilot` would run (a cache per run, auto-update off, the owner's cache denied); a switch to Auto (`continueOnAutoMode: false`); its own sandbox, which would nest (never `--sandbox`); the owner's Keychain login (the `~/Library/Keychains` deny). What every worker could read until now, the owner's Copilot sessions, cache, editor-plugin tokens and personal skills, S26 now denies.

The guard, preflight's check of what an open role is handed, the clearances, the output collection (`NEVER_COLLECTED`) and the workspace's integrity check sit outside the CLI and hold unchanged. A builder that writes `CLAUDE.md`, `AGENTS.md`, `.github/copilot/settings.json` or skills into the repo reaches later workers on either engine, as `CLAUDE.md` does today, and the guard still checks what lands.

### 9.4 Security rulings (continuing 18.1's numbering)

- **S21.** No engine setting names a program, a folder or a credential. Programs are found by fixed name on the worker's `PATH`; places are fixed (`~/.config/software-factory/<engine>`, or the run temp).
- **S22.** A Copilot worker logs in only from `~/.config/software-factory/copilot/token`, which every worker's sandbox denies, written by the owner at a hidden prompt in their own terminal. The token is meant to have only the Copilot Requests permission and read-only public repository access; the runner can check only the file and the `github_pat_` prefix (`unusable` otherwise), so that scope is the owner's attested step, and the README makes it one.
- **S23.** The token reaches the run, by preference, as a login stored in the run's own home by `copilot login --with-token`, run under the worker's profile with the Keychain denied, in no process's environment (C3); without the reap's proof it stays in a kept run's home until `--close` scrubs it. On the fallback route it is in the worker's environment, which every process of the owner, every worker included, can read while the run lives: the token's scope is then the only boundary. On either route it is never on a command line, in the dry run (`(withheld)`), a record, a log, a Claude worker's environment, or the steps' environment, and C2, C3 and C6 count its occurrences in the log, the home and the usage file.
- **S24.** Each Copilot run has its own `COPILOT_HOME` and `COPILOT_CACHE_HOME` in its run temp. After the reap, with its proof, the runner moves the home and cache aside without following them and removes them, kept run or not, so no transcript, stored login, instruction, skill, hook, MCP server, trusted folder, approval, log or downloaded version carries to another run. Without the proof nothing is scrubbed, and `factory-run --close` scrubs the home once no process carries the run's marker. The staged files and the home's own node are read-only to the worker where the profile allows (5.7).
- **S25.** A Copilot worker runs with 5.7's arguments, environment and settings, and never with `--trust-folder`, `--enable-memory`, `--share`, `--share-gist`, `--sandbox`, `--autopilot`, `--resume`, `--continue`, `--connect`, `--add-github-mcp-*`, `--enable-all-github-mcp-tools`, `--mcp-github-auth`, `--additional-mcp-config` or `--plugin-dir`, nor `COPILOT_ALLOW_ALL`, `COPILOT_MODEL`, `COPILOT_PROVIDER_*`, `COPILOT_CUSTOM_INSTRUCTIONS_DIRS` or `COPILOT_SKILLS_DIRS`. Its deny rules are a layer, as Claude Code's auto mode is, not a boundary. Tests pin the exact argv and environment.
- **S26.** Every worker of every engine is denied, read and write, each engine's `ownerPrivate`: `~/.claude`, `~/.claude.json*` and Claude Code's cache as today, and now `~/.copilot`, `~/Library/Caches/copilot`, `~/.config/github-copilot` and `~/.agents`.
- **S27.** A Copilot role's model goes only through the owner's table, which counts only from the profile, and each id must be of its family (`claude-sonnet-…`, `claude-opus-…`, `claude-fable-…`): no line the coordinator can edit, and no table line at all, puts a role on Haiku, `auto`, another vendor's model or an id the owner didn't map. An unmapped model is `model-unmapped`; a plan with no Opus or Sonnet leaves that line unset, and roles needing it are refused at `check`.
- **S28.** An engine's checks outside the sandbox (`--version`) and its per-run login, which runs under the worker's profile, use its `checkEnv`: `PASSED_ENV` plus its controls, never the owner's whole environment. Copilot's version check replaces `PASSED_ENV`'s `HOME` with one in its scratch folder, and adds a `TMPDIR` there.
- **S29** (replaces the draft's exec-only rule). A Copilot worker is denied `~/Library/Keychains`, read and write, so neither its own `copilot` nor `/usr/bin/security` reaches the owner's Keychain login items. Each engine's program is exec-denied to every other engine's workers by its real-path patterns, as `gh` is; a copy under another name still runs, and for a Claude worker, which keeps the Keychain, the owner's own Copilot login is then one more Keychain token within reach (the README's existing limit). If C2 shows a Copilot worker reaching a stored or Keychain login despite the deny, the Copilot half stops and goes to the owner.

### 9.5 The README's new section

"Security model and known limits" gains **Workers on Copilot**, written from these points:

- The token's scope is yours to set and the factory can't check it: only Copilot Requests, public repositories read-only. On the fallback route it sits in the worker's environment, readable by every process of yours, every worker included, while the run lives.
- The token file is plain text, readable by your own programs, the coordinator's session included (its read commands need no prompt). Never ask the coordinator to read it.
- On Copilot, the role prompt doesn't outrank the clone's own instruction files, as Claude Code's system prompt does: a builder's `AGENTS.md` or repository settings could argue with it. The sandbox and the guard are what hold.
- If you ran `copilot login` on this Mac, a Claude worker that runs a renamed copy of `copilot` could use that login through the Keychain, as with any other app's Keychain token above; a copy probably gets no Keychain prompt (untested). Copilot workers can't. The remedy: keep no `copilot login` on the Mac the factory runs on.
- Claude workers can't run a program whose path ends `/copilot`, AWS's `copilot` CLI included.
- On a kept Copilot run whose runner couldn't prove its worker gone, the run's temp folder holds the token in plain text until `factory-run --close` removes it.
- Copilot may clamp an effort a model lacks without saying so, unless the probes found an output that names it.
- Copilot's deny rules are a layer, not a boundary; it has no classifier like Claude Code's auto mode.
- A plan with additional paid usage keeps spending past its budget: set a budget on GitHub. An organization policy that requires Copilot's own sandbox likely stops every run: `nested-sandbox` when Copilot fails before any event; otherwise a failed run whose stderr.log names `sandbox_apply` (unverified).
- Whatever the probes leave unverified.

## 10. Testing and the build

### 10.1 What only a probe can settle

These become the Copilot part of `docs/verified-cli.md`, with its own header and "How the probes ran". The probe script (Phase 1) runs each with a worker's environment and controls, a fresh home, and the sandbox profile where the question says so; it reads the token file itself and prints only event types, field names, exit codes, paths, and counts of the token's occurrences. **Before:** answered before the Copilot module is written (the gate, 10.6). **Can wait:** before the release.

| | Question | When | Prompts |
|---|---|---|---|
| C1 | The version a worker runs: `copilot --version` with auto-update off and a fresh home and cache, against the owner's plain one (a launch can run a newer downloaded version). Sets `VERIFIED_COPILOT`. | before | 0 |
| C2 | Login and fallbacks, on a Mac where `copilot login` was done: (a) a fresh home with only the env token runs; (b) an invalid token: exit, events, stderr, no cost, no browser; (c) no token, outside the sandbox: does it use the Keychain login (expected yes); (d) a nested `copilot -p` started from inside a Copilot worker's profile (Keychain denied), and from a Claude worker's profile by a renamed copy: does either authenticate; (e) token occurrences in log, home, usage file, stderr. | before | 3–4 |
| C3 | The per-run stored login: `copilot login --with-token` under the worker's profile with `~/Library/Keychains` denied, `storeTokenPlaintext` staged, token on stdin: it writes only the home's `config.json`; the owner's `copilot-cli` Keychain item's modification date is the same before and after (its attributes only, never its secret); how a failure and a timeout show; a `-p` run in that home, with no token in its environment, authenticates; occurrences counted. Decides 8.2's route. | before | 1–2 |
| C4 | The token's settings: the permission's exact name and the least repository access GitHub's form allows, that Copilot accepts (with C2a). | before | 0 |
| C5 | Models and efforts: the owner opens `/model` by hand in an interactive session in a scratch home, no prompt sent (not part of the script), for the ids, multipliers and which of Sonnet, Opus and Fable the plan offers. The script then makes a one-line run per id; for each factory effort per id, taken, refused or clamped, and whether any output (event, usage file) names the effort used; a missing id's shape. Sets `effortsFor`'s table by id and the template's ids. | before | 3 + about 5 |
| C6 | The output: JSONL events of a success, C2's failure and a denied tool, with and without `--stream off`; the ending event; session id, turns, usage; exit codes; token occurrences. | before | 2–3 |
| C7 | Usage: `--usage-output-file`'s fields (`totalNanoAiu`, `totalPremiumRequestCost`, `modelMetrics`, `agentMetrics`); which models appear besides the mapped one (subagents, compaction). | before | 0 extra |
| C8 | The role prompt: with the largest composed role prompt and a clone `AGENTS.md` that contradicts it, does the worker follow the role on (a) `--no-custom-instructions` with the fixed prompt naming `role.md`, and (b) the per-run `copilot-instructions.md`? (a) wins if it holds. | before | 2–3 |
| C9 | What a clone injects, with no prompt: `copilot instruction list` with each instruction file, an ancestor `CLAUDE.md` and `~/.agents/skills`, for route (a) with `--no-custom-instructions` (nothing of the clone's should load) and for route (b); `copilot config --repo <key> <value>` for each staged key in a clone, set the other way, to see which a repository may override (`copilot config --list` reads only the user's file); `copilot mcp list` and plugins with a clone `.mcp.json` and a `.claude/settings.json` naming a plugin and marketplace, under `COPILOT_PLUGIN_DIR_ONLY=true`. | before | 0 |
| C10 | Shell commands' environment (names only): `FACTORY_RUN`, `TMPDIR`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`, the caches and `CI` present; no token, no login-shell export. Without the marker the reap loses a worker's leftovers; without git's variables git dies under the profile. | before | 1 |
| C11 | Under the profile, with `~/Library/Keychains` denied: a small task (a file written, git run) succeeds and HTTPS works; what it writes (`find -newer` over the home); each denial in the unified log; the real paths of the program for `execPatterns`; the hosts it reaches, for the manifest's informational `network.hosts`. | before | 1 |
| C12 | Persistence: after C11, nothing of the run outside its run temp, and no new session in the account's list on GitHub. | before | 0 |
| C13 | A fresh home's first start under `-p` with no terminal or stdin: nothing blocks; time to the first event with a fresh cache (if too slow, a read-only package cache filled outside the sandbox is designed then); it ends on SIGTERM within the runner's 10-second grace. | before | 0 extra |
| C14 | The deny rules hold under the three allow flags, the run goes on, and the flags trust no folder (a clone hook doesn't run). | before | 1 |
| C15 | The staged settings take effect from the per-run home, and Copilot runs with them, and the home's node, read-only. | before | 0 |
| C16 | Limits in `-p`: the help's messages ("You've hit the rate limit for this model.", "…your session rate limit.", "…your weekly rate limit.", "Plan: 100% used, resets <date>"), their event, exit code and reset time, and whether `-p` waits and retries. If it waits, the run ends `stopped` with reason `timeout`, never `stopped-limit`: `runs.md`'s timeout section then tells the coordinator to look in a Copilot run's log for a limit message before continuing, and to treat one as a limit stop. Can't be provoked; the parser starts from the help's words. | can wait | 0 |

About 20 to 25 prompts, most on the cheapest mapped model: on premium-request billing, that many times each model's multiplier (about 25 if every multiplier were 1); on AI-credit billing, a few one-line prompts and one small task.

### 10.2 The stand-ins

The stand-in `claude` (`installFakeClaude`, `FakeBehavior`) splits into a shared part (exit, commit, sleep, `waitFor`, `ignoreTerm`, stderr, probes of reads and writes, the record) and its Claude output, in Phase 1; Phase 2 adds `copilot`'s output: C6's events (a fixture of field names and synthetic values), the usage file, `--version`, `login --with-token`, and the failure shapes C2, C5 and C16 recorded. It never calls a model or reads a real token.

### 10.3 What the unit tests pin

- **The Claude path is 0.2.0's:** `claudeArgs`' exact argv; a Claude worker's variables and values; its profile and `steps.sb` but for S26 and S29's additions; no login or program check before a Claude run; `check worker-login:` unchanged.
- **The registry and refusals:** each code of 5.3 before an id is claimed, with nothing made.
- **Copilot's argv and environment, exactly,** with none of S25's forbidden flags or variables (nor `GH_TOKEN`, `GITHUB_TOKEN`), even when the runner's own environment has them; on each login route.
- **The secret stays put:** no token in the dry run, `run.json`, `status`, `failure.log`, stdout or the steps' environment; on C3's route, none in the worker's environment either.
- **`ready`'s words** for each case of 8.2; no message holds the file's text.
- **`beforeWorker`:** run under the worker's profile; a failure or a timeout ends the run `engine-login-failed` with its output dropped; `--close` scrubs a kept run's home only once no process carries its marker.
- **Efforts by id:** a listed id lacking the effort is refused before the run; an unlisted id gets the note, and a refusal from the stand-in becomes the run reason `effort-unsupported`.
- **The run temp after the reap:** a usage file that is a link or a FIFO isn't read and the runner doesn't hang; a run temp replaced by a link is neither read nor scrubbed; the home is scrubbed for a kept run; nothing is read or scrubbed without the proof.
- **The profile for a Copilot run:** nothing writable beyond the clone, run temp and `sandbox.writable`; `~/Library/Keychains` denied; `claude` exec-denied, and `copilot` exec-denied to Claude workers; S26 for both. On macOS the sandbox tests run the stand-in under the profile, as `test/sandbox.test.ts` does.
- **`classify`** on each recorded shape, usage into `usage`, extra models into `otherModels`.
- **Settings:** 6.2's rows, the profile-only table, the fill and its source, `show`, the alias, section 7's tests.
- **Metrics:** the extra lines only with a non-Claude run; older records as Claude; bad keys unreadable, bad amounts 0.
- **Docs:** the skills test's anchors follow the new Fable text; the README's usage lines match (no flag changes).

### 10.4 The trial's Copilot leg (owner-run, after the build)

**Decided:** the build ends at "ready for the owner's trial", with the runbook text and `check-trial`'s `copilot-leg` built and tested against the stand-in. The leg, in `trial/runbook.md` after the light-lane change: the token made, `check copilot-login: ok`, C5's multipliers read; the coordinator sets `roles.builder.engine: copilot` and `roles.task-reviewer.engine: copilot` in `sf-trial`'s `factory.md`; a second small change (`trial/small-change-copilot.md`, synthetic) runs its builder, task review and suite run on Copilot: three runs at least, two on the mapped Sonnet and one on Opus (about 3 premium requests if both multipliers were 1), plus two per fix round. Confirm: each run's `engine`, `engineModel` and `usage`; `factory-metrics --work <slug>`'s extra lines; no unexplained `otherModels`; C11's checks again on the first run; no new GitHub session; nothing new under `~/.copilot`. `copilot-leg` is met when that work merged with a builder run and a task-reviewer run on Copilot ended `done`, usage recorded.

### 10.5 Acceptance criteria for 0.3.0

1. `npm test` and `npm run typecheck` pass, with 10.3's tests.
2. C1–C15 are answered in `docs/verified-cli.md`, dated, on `VERIFIED_COPILOT`, and the template holds C5's ids; C16 is answered or marked unobserved.
3. The Claude path is 0.2.0's but for the Fable rule, the rename and S26/S29's additions.
4. A Copilot run with no token file is refused `engine-logged-out`, and with no program `engine-missing`, before anything is made.
5. With `engines.claude.fable: none`, and with `models.fable: none`, `show` and a dry run put every Fable role on Opus at `xhigh`.
6. The docs of section 11 are written, and the five version fields say 0.3.0.
7. The trial leg is the owner's, on the release candidate: `copilot-leg` and its confirmations, before the release is published.

### 10.6 The two phases (Decided)

- **Phase 1, no probe needed:** the `Engine` interface and registry; Claude moved into it with 0.2.0's behaviour identical where 10.3 pins it; the config keys, the profile-only table, the Fable rule; the stand-ins' split; the probe script, as a task. Nothing touching the Copilot ids in the defaults or the template merges in it.
- **The gate:** C1–C15 answered. Who runs the probe script is the owner's choice; by default the owner, in their own terminal; the builder never needs the token. If C2 or C3 shows a Copilot worker can reach a stored or Keychain login the sandbox can't stop, the Copilot half stops and returns to the owner.
- **Phase 2:** the Copilot module, its stand-in output, the template's ids, the docs, the trial leg's text and check.

## 11. Docs and release

- **README:** Status 0.3.0; Requirements (Copilot optional, a plan and a fine-grained token); the models' line with the new Fable rule; "The workers' login" gains Copilot (8.2's steps, the token's attested settings, and the table's lines to copy into the profile: a new profile has them commented out, an existing one, which setup keeps, has none, and `model-unmapped` points to this section); a paragraph on engines; Configuration's new keys and the rename; 9.5's section, and the "another app's token" limit gains the Copilot example; "Removing the plugin" adds revoking the token; Development names both stand-ins.
- **CHANGELOG** `## 0.3.0`: engines and Copilot; for existing owners, the Fable rule and its effects (a pinned `max` now `xhigh`, which checks less), the rename (`get models.fable` answers `not-set`), S26 and S29's longer deny lists. No Upgrade line: there is no migration.
- **`docs/verified-cli.md`:** the Copilot part, C1–C16.
- **CONTRIBUTING:** stand-ins for both CLIs, never touching `~/.copilot`; cite the engine's section; a new engine opens an issue first.
- **The skills:** `factory-setup` step 5; `runs.md` gains the new refusals, each engine's `not-logged-in` remedy, the new Fable line, C16's timeout advice, and its limit section's "since all runs share the limit" becomes "since that engine's runs share the limit"; `learning.md`: a role's engine is the owner's choice.
- **`bin/factory-briefing`:** a non-Claude run's `stopped-limit` and timeout lines name its engine (`r0012 builder (copilot): stopped-limit, resets …`), so the coordinator knows which pool stopped.
- **Defaults, template, manifest:** 6.4; `network.hosts` gains C11's hosts, informational.
- **No migration.** No workspace template, allow or deny rule, or read format changes (`test/templates.test.ts` stays green); records only gain fields; the profile is never migrated (`Migration.ownerNotes`), and its `models.fable` line keeps working.
- **Version 0.3.0** in the five fields.

## 12. Risks and open questions

### Decided

- The owner's: one module per CLI, per role; Copilot first; Codex later, unbuilt; no spill-over, a seam; no fake `claude`; the defaults, floor and "Fable never implements" on every engine; Opus `xhigh` without Fable, per engine; 0.3.0.
- The lead session's, told to the owner: role models keep the factory's names, mapped per engine by the owner's table; isolation machinery unchanged; Claude's login path exactly 0.2.0's; the table profile-only, engine keys where model lines are, choosing an engine the owner's by the skill's rule; two phases with a gate, the probe script a task, run by the owner by default (ruling 1); an effort the mapped id is on record as lacking refused before the run, with the run reason `effort-unsupported` as backstop, `run.json`'s `effort` the one sent (ruling 2); the family floor plus the owner's table (ruling 3); the template's Copilot ids unset until C5 (ruling 4); staged files read-only where the profile can (ruling 5); the trial leg owner-run after the build (ruling 6); Claude's login check unchanged, Copilot's states as in 8.2 (ruling 7).

### My calls (the builder may settle)

1. The key names, `models.fable` as the old name until 1.0.
2. No `--engine` flag in 0.3.0; caps count all engines together; no AI-credit cap.
3. No flag beats the Fable fallback's `xhigh` (section 7).
4. Copilot's flags as 5.7, with no assisted-approval judge and a runner-made `--session-id`.
5. Usage file in the run temp, read with the reap's proof; `otherModels` noted, not failed.
6. Metrics' extra lines only with a non-Claude run.
7. S26 and S29 apply whichever engines the owner uses.
8. No migration.
9. `beforeWorker`'s 60-second timeout.

### For the owner

1. **The Copilot login (8.2):** a home per run, and a token from a runner-only file, stored into that home by `copilot login --with-token` if C3 works, else handed in the worker's environment; not a shared logged-in home like Claude's. The token's scope is the boundary, and theirs to set; the tool can't check it.
2. **The probes (10.1):** about 20 to 25 prompts on their Copilot subscription before Phase 2, and the trial leg after it. Approve them, and say whether they run the probe script themselves (the default) or let the builder.

## 13. Where this leaves Codex

A third engine adds `src/engines/codex.ts` and a registry line; its answers in `docs/verified-cli.md` (how `codex exec` takes a prompt and a system prompt, where it keeps sessions, its login and whether it works with a home per run, its events, exit codes, limits and units, what it writes under the profile, and its own sandbox, which must stay off); its `ownerPrivate` (`~/.codex` and what its probe finds), `denied`, `execPatterns`, `controlEnv`, `stage`, `effortsFor` and `scrub`; its profile-only table, whose ids aren't Claude's, so which of its models may stand for `sonnet`, `opus` and `fable` is then the owner's decision, with `engines.codex.fable: none` likely, which the Fable rule covers; and its stand-in output, tests, trial leg and README lines. Nothing of it is built now.

## Review log

| Finding | Where it is answered |
|---|---|
| B1, the Keychain login reachable from a worker | 8.2 ("The owner's own Copilot login"); `EngineSandbox.denied` (5.2); 9.2; S29 (replacing the exec-only rule); C2 (c, d), C11; the stop rule in 8.2 and 10.6; 9.5 |
| M1, the env token readable by every worker | S22, S23 reworded; 8.2's owner-attested token and the two routes, C3's stored login preferred; C4 moved before; occurrence counts in C2, C3, C6 |
| M2, no taken run temp folder | 5.4's after-the-reap step (proof, real-folder check, `O_NOFOLLOW`, `O_NONBLOCK`, regular file, 64 KiB, scrub); fixed `usage` keys in 5.2, validated in 5.5 |
| M3, the Fable rule keyed on the model's form | Section 7: the mark through resolution and the record, the asked model decides, no flag beats `xhigh`, tests 6 and 7; Copilot's Opus without `xhigh` refused before the run |
| M4, per-run `claude auth status` | Goal 8; Claude has no `ready` (5.2, 5.3); 10.3; the draft's my call 8 dropped |
| M5, the table and engine keys at any layer | 6.1 (table profile-only, `model-table-outside-profile`; engine keys where model lines are, and why; the owner's choice by the skill); S27 |
| M6, the role prompt's standing on Copilot | §3's inventory with repository settings; 5.7's two routes; C8 with the largest prompt and a contradicting clone file; C9's settings files; 9.5's limit |
| Minors: `ancestorClaudeMd`, `workerPath`, `validate`'s callers, `steps.sb` | 5.1; 5.3; 5.4; 9.2 |
| Minors: `COPILOT_TASK_WAIT_TIMEOUT_SECONDS`, `COPILOT_TELEMETRY_DISABLED` | 5.7, left unset |
| Minors: C16 waiting as `timeout`; the briefing and `runs.md` | C16; section 11 (`runs.md`, `bin/factory-briefing`) |
| Minors: usage and `modelMetrics` before the build | C7, before; `otherModels` (5.2, 5.4, 5.7) |
| Minors: `get models.fable`, `amount()`, "byte for byte" | 6.1 and section 7's test 3; 5.5; 9.2 |
| N1, the per-run login outside the sandbox | 8.2 route 1 and 5.4 (under the worker's profile, Keychain denied, synchronous with a 60 s timeout, `engine-login-failed`, output dropped); S23, S28; C3's Keychain-date check; 10.3 |
| N2, efforts keyed by the factory model | `effortsFor(id)` (5.2), 5.3, 6.2, section 7 and its test 7; the `effort-unsupported` run reason as backstop; C5 names what shows the effort used, else clamps are unverifiable (9.5) |
| Re-review minors: C9's `config --repo`, route (a)'s instruction check; the kept home's token and `--close`; `continueOnAutoMode` and `otherModels` in `runs.md`; AWS's `copilot`; C5's `/model` by hand; the fallback no cap; existing profiles' table lines; the Keychain remedy | C9; 5.4, S23, S24, 9.5; 5.7; 9.5; C5; section 7; section 11; 9.5 |
| Builder-check rulings 1–7 | 10.6; 5.3 and section 7; S27 and 6.1; 6.4; 5.7 and S24; 10.4; 8.2 and 10.3; all listed under Decided in section 12 |
