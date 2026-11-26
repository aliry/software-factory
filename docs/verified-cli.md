# What this Claude Code version does, verified

Claude Code **2.1.330**, macOS (arm64), probed on 2026-11-22. Later tasks cite a section as "verified Qn". If the installed version changes, re-run the probes before relying on a section that names behavior seen only in the binary.

Paths are written in `~/` form. `<repo>` is this repository, `<tmp>` a fresh temp folder the probe ran from. Shapes and names only: no conversation text, tokens or account details.

## How the probes ran

The probe plugin is `test/fixtures/probe-plugin/` (plugin `sf-probe`: a skill `probe`, a command `probe-cmd`, a SessionStart hook, `bin/sf-probe-bin`). Every probe ran from its own temp folder with:

```
C="claude -p --model opus --effort low --setting-sources project --strict-mcp-config \
   --no-session-persistence --permission-mode auto --permission-prompts none \
   --output-format stream-json --verbose --plugin-dir <repo>/test/fixtures/probe-plugin"
```

| Probe | What | Turns | Cost (USD) | Exit |
|---|---|---|---|---|
| P1 | `$C --append-system-prompt-file <tmp>/append.txt "<load the skill, run the bin, report>"` (Q1–Q8) | 4 | 0.076 | 0 |
| P2 | `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 $C "/sf-probe:probe-cmd"` (Q1, Q8) | 1 | 0.053 | 0 |
| P3 | `env -i HOME PATH LANG TERM $C "/probe-cmd"` (Q10) | 1 | 0 | 1 |
| P3b | `env -i HOME PATH LANG TERM USER $C "/probe-cmd"` (Q1, Q10) | 1 | 0.062 | 0 |
| P4 | P1's probe plus a Write, under `env -i … sandbox-exec -f test/fixtures/draft.sb` (Q11) | 5 | 0.071 | 0 |

The probes ran from inside a Claude Code session, so P1 and P2 inherited that session's environment. P3, P3b and P4 ran under `env -i` and are the ones that show what a worker sees.

## Q1. Does the plugin load, and under which names?

Yes. The `system`/`init` event (P1) carries:

- `plugins`: an entry `{"name":"sf-probe","path":"<repo>/test/fixtures/probe-plugin","source":"sf-probe@inline","version":"0.0.1"}`, plus Claude Code's built-in plugins (`path: "builtin"`, source `<name>@builtin`).
- `skills`: `"sf-probe:probe"`.
- `slash_commands`: `"sf-probe:probe-cmd"` and `"sf-probe:probe"`.

The names are **namespaced only**. `/sf-probe:probe-cmd` as the prompt ran the command (P2: the command's body was obeyed, 1 turn). `/probe-cmd` was not expanded (P3b): it reached the model as plain text, and the model answered that only `/sf-probe:probe-cmd` exists. The model loads a plugin skill with the Skill tool as `{"skill":"sf-probe:probe"}`.

**Consequence (Task 14).** Invoke and document the plugin's skills and commands as `/<plugin>:<name>`, here `/software-factory:<name>` (for example `/software-factory:factory-setup`). A bare `/factory-setup` does nothing.

## Q2. Does a SessionStart hook run under `-p`, and does its `additionalContext` reach the model?

Yes to both. Before `init`, the stream carries `system`/`hook_started` and `system`/`hook_response` events (without `--include-hook-events`), with fields `hook_name` (`"SessionStart:startup"`), `hook_event`, `stdout`, `stderr`, `exit_code` (0) and `outcome` (`"success"`). The hook printed `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"…"}}`, the shape superpowers' `hooks/session-start` uses, and the model reported the canary word from it (P1, and again under `env -i` and the sandbox in P4). The hook's matcher `startup|clear|compact` matched a `-p` start.

**Consequence (Task 12).** The start-up hook works in `-p` runs too, so a worker started inside a factory workspace would get the briefing. Workers never start there (R7) and get no plugins (R4), so this only matters for the coordinator's sessions.

## Q3. Is `${CLAUDE_PLUGIN_ROOT}` substituted in SKILL.md, and is the base folder announced?

Yes to both. When the skill loads, the Skill tool's result is `Launching skill: sf-probe:probe` (`tool_use_result: {"success":true,"commandName":"sf-probe:probe"}`), followed by a synthetic user message that starts:

```
Base directory for this skill: <repo>/test/fixtures/probe-plugin/skills/probe
```

then the skill body, where `Plugin root: ${CLAUDE_PLUGIN_ROOT}` arrived as `Plugin root: <repo>/test/fixtures/probe-plugin`.

**Consequence (Tasks 11, 14, 17).** Skills can name plugin files as `${CLAUDE_PLUGIN_ROOT}/…` and get absolute paths. Relative paths such as `references/x.md` resolve against the announced base directory.

## Q4. Is the plugin's `bin/` on the Bash tool's `PATH`?

Yes. `command -v sf-probe-bin` printed `<repo>/test/fixtures/probe-plugin/bin/sf-probe-bin`, and running it printed `OK` (P1, and again under `env -i` and the sandbox in P4). The Bash tool's `PATH` was the parent's `PATH` with the plugin's `bin/` appended at the end.

**Consequence (Tasks 11, 14, 17).** Skills call the factory's tools as bare commands (`factory-run`, `factory-config`, …). Because `bin/` comes last on `PATH`, a same-named program earlier on `PATH` would win. The names are distinctive (`factory-*`), so this is accepted. Prompts may still give `${CLAUDE_PLUGIN_ROOT}/bin/<tool>` where an exact path matters.

## Q5. Is `--append-system-prompt-file <file>` accepted?

Yes. It is hidden from `claude --help` (which lists only `--append-system-prompt <prompt>`), but P1 and P4 passed `--append-system-prompt-file <tmp>/append.txt`, whose one line told the model to end every reply with a marker word, and both replies ended with it. No fallback was needed.

**Consequence (Task 6).** The runner passes the role prompt with `--append-system-prompt-file <clone>/.factory-input/role.md`, the file Task 6 stages. No prompt text goes on the command line.

## Q6. Which fields does the final `result` event carry?

All the expected ones: `type` (`"result"`), `subtype`, `is_error`, `result`, `session_id`, `num_turns`, `total_cost_usd`, `duration_ms`. Also present: `duration_api_ms`, `stop_reason`, `terminal_reason`, `api_error_status`, `usage`, `modelUsage` (keyed by model id, here `claude-opus-5-5`), `permission_denials` (an array), `uuid`, `ttft_ms`, `result_index`, `credential_expires_at`, `subagent_stats`, `safety_stops` and a few timing fields.

Two more events matter:

- `system`/`init` carries `session_id`, `model` (`claude-opus-5-5` for `--model opus`), `permissionMode`, `tools`, `plugins`, `skills`, `slash_commands`, `apiKeySource` (`"none"` on a subscription login) and `memory_paths`.
- `rate_limit_event` appears after the first API response, with `rate_limit_info: {status, resetsAt, rateLimitType, utilization, surpassedThreshold, overageStatus, overageDisabledReason, isUsingOverage, overageEnabled, unifiedWindows: {five_hour: {status, utilization, resetsAt}, seven_day: {…}}}`. `resetsAt` is in Unix seconds. `status` was `"allowed_warning"` with `rateLimitType: "seven_day"`, and the binary also tests for `"rejected"` (and `"allowed"`).

Note that `subtype` is `"success"` even when `is_error` is `true` (see Q9's not-logged-in run), so the runner must read `is_error`, not `subtype`.

**Consequence (Task 6).** The runner reads `init` (model, session id) and the last `result` (`is_error`, `result`, `num_turns`, `total_cost_usd`, `duration_ms`, `session_id`) into `run.json`, and keeps the last `rate_limit_event`'s `rate_limit_info` for the limit check (Q12).

## Q7. Does `--permission-mode auto --permission-prompts none` work with `-p`?

Yes. `init.permissionMode` was `"auto"`. Skill, Bash and Write calls all ran without a prompt (P1, P4), and `result.permission_denials` was `[]`. `--permission-prompts` is listed in `--help` with the choices `host` (default) and `none`.

**Consequence (Task 6).** R5's flags stand as written.

## Q8. What does a `-p --no-session-persistence` run still write under the config folder?

`touch mark`, a probe, then `find ~/.claude ~/.claude.json -newer mark`. Writes by the session these probes ran from were told apart by a control window with no probe, and by session id. Attributable to the probes:

| Path | What it holds |
|---|---|
| `~/.claude.json` | counters: `skillUsage.<plugin>:<name>` added, `pluginUsage.<plugin>@inline.usageCount` and `.lastUsedAt` updated (P2's key diff). No conversation text. |
| `~/.claude/plugins/store/cc-plugin-agents-md_builtin-<hash>.json` | one key, `usage-rows-queued` (a string naming the session id), from a built-in plugin |
| `~/.claude/cache/model-catalog/<id>-cc.json` | the model catalog cache |
| `~/.claude/sessions/<pid>.json` | a per-process registry entry while the run lives, removed at exit |
| `~/.claude/session-env/<session-id>/` | an empty folder per run, left behind |
| `~/.claude/projects/<cwd-slug>/memory/` | an empty auto-memory folder (P1). Not created with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` (P2). |

No transcript was written: there is no `~/.claude/projects/<cwd-slug>/<session-id>.jsonl`, and a search of `~/.claude` and `~/.claude.json` for the probes' canary, probe and marker words found them only in the transcripts of the session that ran the probes. **No file holds conversation content.**

**Consequence (Task 8).** Nothing needs cleaning after a run for privacy. `session-env/<id>/` folders pile up in the workers' config folder, one empty folder per run. A cleanup is optional and cosmetic. Keep `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` (R4, R6): without it, each clone path gets a memory folder.

## Q9. Does a separate config folder have separate credentials?

Yes. With the owner logged in, `CLAUDE_CONFIG_DIR=<tmp> claude auth status` reported logged out:

- `claude auth status` prints JSON by default (`--json`), or one line with `--text`.
- Logged out: exit **1**. JSON `{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty", "configDirectory": "<tmp>", "projectsDirectory": "<tmp>/projects", "loginExpiresAt": null, …}`. Text: `Not logged in. Run claude auth login to authenticate.`
- Logged in (the owner's folder): exit **0**. JSON with `"loggedIn": true`, `"authMethod": "claude.ai"`, `subscriptionType`, `email`, `orgId`, `orgName`, `loginExpiresAt` and more. Text: `Login method: …`, `Organization: …`, `Email: …`, `Sign-in ends: …` lines.
- `claude auth --help` lists `login`, `logout` and `status`. `claude auth login` takes `--claudeai` (the default, a subscription), `--console`, `--sso` and `--email <email>`.
- A `CLAUDE_CONFIG_DIR` folder keeps its own `.claude.json` **inside the folder** (`<tmp>/.claude.json`), not in `~`.
- From the binary: the Keychain item is `Claude Code-credentials-<first 8 hex of sha256(config dir)>` when `CLAUDE_CONFIG_DIR` is set (plain `Claude Code-credentials` otherwise), with the account `$USER`.

The login command for the workers' folder:

```
CLAUDE_CONFIG_DIR=~/.config/software-factory/claude claude auth login --claudeai
```

**Consequence (Tasks 6, 11, 14).** R4 stands: a separate folder holds its own subscription login, so R4's fallback (the owner's folder with read-denies) isn't needed. `factory-init` reports the workers' login with `CLAUDE_CONFIG_DIR=<that folder> claude auth status` (exit 0 means logged in, exit 1 logged out), and the setup skill tells the owner the command above. The runner's not-logged-in pattern is in Q10.

## Q10. Which environment does the login need?

`USER`. Under `env -i HOME PATH LANG TERM` the run failed (P3): exit **1**, one assistant message and `result` with `is_error: true`, `subtype: "success"`, `terminal_reason: "api_error"`, `total_cost_usd: 0`, `result: "Not logged in · Please run /login"`. Adding `USER` made it work (P3b: exit 0). `claude auth status` under `env -i HOME PATH` also says not logged in. The Keychain lookup uses `$USER` as the account (Q9).

**Consequence (Task 6).** The worker environment is `HOME`, `PATH`, `LANG`, `TERM` **and `USER`**, plus the runner's own controls (R6). The not-logged-in pattern: `result` starts with `Not logged in` (with `is_error: true` and exit 1). The runner reports it as `failed` with a clear reason, never as a limit.

## Q11. What does Claude Code need to write under the draft sandbox?

`test/fixtures/draft.sb` follows Task 4's rule order, with the owner's paths passed as `sandbox-exec -D` parameters (so the file holds no machine-specific path), and the owner's `~/.claude` and `~/.claude.json*` standing in for the workers' folder (allowed after the deny). P4 ran under:

```
env -i HOME PATH LANG TERM USER CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 DISABLE_AUTOUPDATER=1 TMPDIR=<tmp>.tmp \
  sandbox-exec -D HOME=~ -D CLONE=<tmp> -D RUN_TMP=<tmp>.tmp -D REPO=<repo> -f test/fixtures/draft.sb $C …
```

The run **succeeded**: logged in, hook ran, skill loaded, `sf-probe-bin` ran, and the Write tool created a file in the clone. Exit 0, 5 turns.

The denials were read from the unified log with `/usr/bin/log show --last 6m --style compact --predicate 'sender == "Sandbox"'`. (`log stream` was the plan, but zsh's builtin `log` shadowed `/usr/bin/log`, so use the full path.) Denials from the probe's processes:

| Process | Operation | Path |
|---|---|---|
| `2.1.330` (claude) | `file-write-create` | `~/.local/state/claude/locks/2.1.330#<pid>.lock.tmp.<hex>` |

That is the only one. Nothing else that Claude Code, its hook, the Bash tool or the Write tool did was denied. The Keychain read worked (`~/Library/Keychains` is writable in the draft). The `locks/` folder holds one `<version>#<pid>.lock` per running process (observed in Q11). That it marks a version as in use, so that another process's updater doesn't remove it, is inferred from the name and wasn't verified. The denial didn't stop the run.

**Consequence (Task 4).** `claudeWritable(home)` includes **`~/.local/state/claude/locks`**, from the denial observed here. That is not where the binary lives (`~/.local/share/claude/versions/`, which stays read-only). If the lock does what its name suggests (inferred, not verified), a worker without it would run unlocked, and the owner's updater could remove the version mid-run.

Task 4's profile goes past what this probe covered:

- It allows no owner-wide temp folder or cache.
- In Claude Code's cache, it allows only the worker's own log folder (Q14).
- It allows only `file-read-metadata` on the folders above the clone, the workers' folder and the repo. This exists because the probe's clone sat outside every denied folder. Under the real layout, git, Node's realpath and `cd` failed without it.
- It read-denies the owner's code root, except the product repo, plus `~/.gitconfig` and the shell histories.
- It denies background jobs, opening apps and Apple events (`job-creation`, `lsopen`, `appleevent-send`).

So **Q11 is re-run during the trial** with the clone at its real location (`~/.factory-worktrees/<project>/<run-id>`), the generated profile, `workerEnv`, and `CLAUDE_CONFIG_DIR` set to the workers' folder. The re-run reads the unified log for denials and checks these in particular:

- that the worker's log folder is the one `sandboxProfile` allows (`claudeLogFolder`: named after the clone, with the hash for a long name)
- whether Claude Code writes anywhere else in `~/Library/Caches/claude-cli-nodejs`
- whether anything it does needs `/private/var/folders`, `/dev/ttys*`, `~/.gitconfig`, a background job, `lsopen` or an Apple event
- that the login still refreshes with only `~/Library/Keychains` writable

## Q12. What does the usage-limit message say?

`strings ~/.local/share/claude/versions/2.1.330 | grep -i -E 'usage limit|limit reached|hit your limit|resets'`, then the code around the matches, checked against the docs' error reference (code.claude.com/docs/en/errors, "You've hit your session limit").

The message is built as `You've hit your <limit>` + ` · resets <time>` (when a reset time is known), sometimes followed by more ` · …` clauses (`· progress saved`, `· out of usage credits`, a hint to raise the limit). The separator is U+00B7 `·`.

- `<limit>` in the binary is one of `5-hour limit`, `weekly limit`, `Opus limit`, `Sonnet limit`, `Fable limit`, `usage credit limit`, `monthly spend limit`. The code also matches `You've hit your session limit` for the 5-hour window, and the docs show `session limit`, `weekly limit`, `Opus limit` and `Sonnet limit`.
- Related phrases: `Usage limit reached`, `You've reached your Fable limit for this week. Switch models?` (an interactive prompt), `You're out of usage credits`.
- Docs examples:
  ```
  You've hit your session limit · resets 3:45pm
  You've hit your weekly limit · resets Mon 12:00am
  You've hit your Opus limit · resets 3:45pm
  ```
- The time forms, from the binary's formatter: within 24 hours a 12-hour time in en-US, `3pm` or `3:45pm`. Further out, `Nov 25, 3pm` or `Nov 25, 3:45pm`, with the year added when it differs. Optionally a ` (<IANA zone>)` suffix, such as `3pm (Europe/London)`. The docs also show `Mon 12:00am`.
- In `-p`, the retry watchdog waits for a reset only when `CLAUDE_CODE_RETRY_WATCHDOG` is set. The runner never sets it, so a limit ends the run.

The `result` event of a real limit stop wasn't observed, since a limit can't be provoked on demand. Expect `is_error: true` with the message in `result`.

**Consequence (Task 6).** The limit check uses two signals:

1. The structured one. The last `rate_limit_event` has `rate_limit_info.status == "rejected"`, and `resetsAt` (Unix seconds) gives `resets-at`.
2. The text, as a fallback. `result` matches `/You['’]ve hit your [^·]*limit/` or `/Usage limit reached/`. The reset time comes from `/· resets ([^·]+)/`, and `resets-at` is `-` when it can't be parsed.

Either signal with `is_error: true` means `stopped-limit` (exit 3). Never parse the time text as the primary source.

## Q13. CronCreate, and the local-marketplace install commands

- `init.tools` contains `CronCreate`, `CronDelete` and `CronList` (P1–P4, under `-p`). Note that `Glob`, `Grep` and `WebFetch` weren't in `init.tools`: they are deferred or absent in this version.
- `strings` on the binary shows `CronCreate` (19 matches), `CronCreateTool`, and the variable `CLAUDE_CODE_DISABLE_CRON`.
- The install commands, from `claude plugin --help`, `claude plugin marketplace --help` and the two subcommands' `--help` (not run):
  ```
  claude plugin marketplace add <path> [--scope user|project|local]
  claude plugin install <plugin>@<marketplace> [--scope user|project|local]
  claude plugin install <plugin> --marketplace <path>     # adds the marketplace first, in user settings
  claude plugin marketplace list | remove <name> | update [name]
  claude plugin list | enable | disable | uninstall <plugin> | validate <path>
  ```
  For this repo: `claude plugin marketplace add <repo>`, then `claude plugin install software-factory@software-factory`.

**Consequence (Task 17).** The coordinator creates its check-ins with CronCreate at session start (R19). The tool exists in `-p` sessions too, unless `CLAUDE_CODE_DISABLE_CRON` is set. The fallback (hook plus notices) stays for sessions without it. **(Task 20/21)** The trial runbook uses the two commands above, and `claude plugin validate <repo>` is a cheap structure check.

## Q14. How does Claude Code reach its Keychain login, and where are its temp files and caches?

These answers come from `strings` on the 2.1.330 binary and the code around each match. Claude Code itself wasn't run. Harmless commands were also run under Task 4's profile.

- **The Keychain, through the `security` program.** Claude Code reads its login with `security find-generic-password -a "<user>" -w -s "<service>"`. It writes with `security -i`, feeding `add-generic-password -U -a … -s … -X <hex>` on stdin (on the command line when the payload is too long). It also has a `delete-generic-password` path. The write runs when the stored login changes, for example on a refresh or a login. `SecItemCopyMatching` appears once, among the Bun runtime's Security.framework imports, not in the login code (inferred from where it sits).
  - So `/usr/bin/security` can't be denied (R30). `~/Library/Keychains` stays writable for the refresh: the file-based login keychain is written by the process that changes it (expected, not observed).
  - Mach lookups aren't restricted. The Keychain goes through `securityd`, so restricting them would likely break sign-in.
  - Two kinds of token are reachable through that program. One is the login in the worker's own config folder (`Claude Code-credentials-<hash>`, Q9). The other is any item in the owner's login keychain that opens without a prompt (R30).
- **The temp root is `CLAUDE_CODE_TMPDIR`.** It defaults to the system temp folder, giving `/tmp/claude-<uid>`. When it is set, Claude Code uses `<CLAUDE_CODE_TMPDIR>/claude-<uid>`. Bun's own temp folder follows `TMPDIR`.
- **The cache is `~/Library/Caches/claude-cli-nodejs`** on macOS, from the env-paths pattern `<name>-nodejs`. Only off macOS does `XDG_CACHE_HOME` move that folder. Inside it is one log folder per working folder, every session's, the coordinator's included. Each is named after the working folder: every character outside `[a-zA-Z0-9]` becomes `-`, and a name past 200 characters is cut there and given `-<hash>`. The hash is Java's `String.hashCode` of the working folder (`h = h*31 + charCode`, kept to 32 bits), its absolute value in base 36. Its `errors/` and `mcp-logs-<server>/` folders sit inside. Nothing in the code derives the folder from `CLAUDE_CONFIG_DIR`. So the profile denies the whole cache and allows back only the folder with the clone's exact name, the hash included for a long one, never a prefix that other sessions' folders could share. This is inferred from the code; the trial's Q11 re-run confirms it.
  - **No environment variable moves it.** On macOS the cache root is `join(os.homedir(), "Library", "Caches", "claude-cli-nodejs")`, fixed when the program loads. `XDG_CACHE_HOME` is read only off macOS and Windows. The variables in the binary that name a cache or log folder were all checked: `CLAUDE_CODE_DEBUG_LOGS_DIR` moves only the debug log (by default `<config folder>/debug/<session>.txt`), and `CLAUDE_CODE_PLUGIN_CACHE_DIR`, `CLAUDE_CODE_FEDERATION_CACHE_DIR` and `BUN_INSTALL_CACHE_DIR` are other caches. Only `HOME` would move the root, through `os.homedir()`, and the worker's `HOME` stays the owner's. So the shared cache root stays denied, with the worker's exact folder allowed back. (`strings` and the code around `A("claude-cli")` in 2.1.330, `~/.local/share/claude/versions/2.1.330`.)
  - The worker's folder can only be made when the cache root exists, since the profile doesn't allow making `~/Library/Caches/claude-cli-nodejs` itself. It exists on any Mac where the owner has run Claude Code.
- **What ran cleanly.** These ran under the profile with `workerEnv`, and the unified log showed no sandbox denial for any of them:
  - `/usr/bin/git` (the xcrun shim) and Homebrew's git
  - Node
  - `npm config get cache` and `npm init -y`
  - `security find-generic-password` for an item that doesn't exist
- **`mktemp` fails unless given a full template.** macOS's `mktemp` ignores `TMPDIR` and uses the per-user temp folder under `/private/var/folders`, which the profile doesn't allow. `mktemp`, `mktemp -d`, `mktemp -t x` and `mktemp -d -t x` all fail. Only a full template under `$TMPDIR` works: `mktemp "$TMPDIR/x.XXXXXX"`, or `mktemp -d "$TMPDIR/x.XXXXXX"`. Node's `os.tmpdir()` and Python's `tempfile` follow `TMPDIR`.

**Consequence (Tasks 4, 6).** `claudeWritable(home)` is `~/Library/Keychains` and `~/.local/state/claude/locks`. The worker's own log folder is allowed back after the cache is denied. `workerEnv(p, runId)` in `src/run/profile.ts` gives the runner these:
- the run marker, `FACTORY_RUN=<project>.<run-id>` (`runMarker`), by which the runner finds a worker's processes that left its process group; the project is in it because run ids are numbered per factory
- `TMPDIR`, `CLAUDE_CODE_TMPDIR`, `XDG_CACHE_HOME`, and the npm, yarn and pip caches, all in the run's temp folder
- npm's user config, pointed away from the owner's `~/.npmrc`
- git's credential helper reset, and `GIT_TERMINAL_PROMPT=0`
- `GIT_CONFIG_GLOBAL` (a run-local file) and `GIT_CONFIG_NOSYSTEM=1`, so git reads none of the owner's config
- the neutral commit identity, `factory worker <worker@factory.invalid>`

Role prompts should tell workers that temp files go in `$TMPDIR`, made with a full template (`mktemp "$TMPDIR/x.XXXXXX"`), since `mktemp` without one fails.

## Q15. Does a worker load a nested `CLAUDE.md` when it reads a file under it?

Not reliably. Probed on Claude Code **2.1.332** (`claude --version`), macOS (arm64), on 2026-11-25.

The probe repo, in a fresh temp folder outside every repo (no `CLAUDE.md` or `.claude` in it or any folder above it): `git init -q -b main`, then `sub/CLAUDE.md` (one line telling the model to end any reply about the folder with a canary word) and `sub/notes.txt` (one line), committed, with no root `CLAUDE.md`. Both probes ran from that folder with `claudeArgs`'s flags (`src/run/claude.ts`), minus the prompt file:

```
claude -p --model opus --effort low --permission-mode auto --permission-prompts none \
  --setting-sources project --strict-mcp-config --no-session-persistence \
  --output-format stream-json --verbose "Read sub/notes.txt and reply with its first line only."
```

| Probe | Environment | Tool used | Result ends with the canary | Nested file in the tool's result | Turns | Cost (USD) | Exit |
|---|---|---|---|---|---|---|---|
| P5 | inherited (from inside a Claude Code session) | Bash, `head -n 1 sub/notes.txt` | no | no | 2 | 0.067 | 0 |
| P6 | `env -i HOME PATH LANG TERM USER` | Bash, `head -n1 sub/notes.txt` | no | no | 2 | 0.010 | 0 |

In both runs the reply was the file's first line and nothing more. The stream never named `sub/CLAUDE.md` and never carried the canary: no tool result, user message or system reminder held either. `init.tools` included `Read`, but the model chose Bash both times, so **the Read tool's path wasn't exercised**. Whether a Read of `sub/notes.txt` would have attached `sub/CLAUDE.md` is not verified here.

From `strings` on the 2.1.332 binary (inferred, not run): a `nested_memory` attachment type exists, shown as `Loaded <path>`, built from a per-turn list of trigger paths (`nestedMemoryAttachmentTriggers`), and `CLAUDE_CODE_DISABLE_CLAUDE_MDS` turns it off. Which tools add to that list wasn't traced. The two probes show that a file read through Bash adds nothing.

**Consequence (Task 14, R43).** A worker picks its own tool, and a read through Bash (or `grep`, `cat`, a test run) loads no nested file, so a `<scope>/CLAUDE.md` can't be relied on to reach a worker. A scope's conventions go in a section of the root `CLAUDE.md`, headed by the scope's folder, and `conventions.md` drafts it (R43's "otherwise"). No `conventions-scope.md`.

## Consequences, by task

- **Task 4 (sandbox).** `claudeWritable(home)` = `~/Library/Keychains`, `~/.local/state/claude/locks` (Q11, Q14). The worker's own log folder in `~/Library/Caches/claude-cli-nodejs` is allowed back after the cache is denied (Q14). `/usr/bin/security` stays runnable (Q14). Q11 is re-run during the trial with the clone at its real location (Q11's Task 4 consequence). The workers' folder holds its own `.claude.json`, so allowing `WORKER_CLAUDE` should cover it (Q9). This is inferred: P4 ran with the owner's `~/.claude` standing in, so Q11 is re-run with `CLAUDE_CONFIG_DIR` set once the workers' login exists (the trial does it). The binary's folder, `~/.local/share/claude/versions/`, stays read-only.
- **Task 6 (runner building blocks).**
  - Prompt flag: `--append-system-prompt-file <file>` (Q5).
  - Environment: `HOME PATH LANG TERM USER` plus `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `DISABLE_AUTOUPDATER=1`, and `workerEnv(p, runId)`'s additions: the run marker `FACTORY_RUN=<project>.<run-id>`, the per-run `TMPDIR`, `CLAUDE_CODE_TMPDIR` and caches, npm's user config, git's helper reset and `GIT_TERMINAL_PROMPT=0`, git's config isolation (`GIT_CONFIG_GLOBAL` in the run's temp folder, `GIT_CONFIG_NOSYSTEM=1`), and the worker identity on commits, `factory worker <worker@factory.invalid>` (Q10, Q14, R6). The profile is only usable with these: git dies on the owner's denied `~/.config/git/config` without `GIT_CONFIG_GLOBAL`. Never `CLAUDE_CODE_RETRY_WATCHDOG` (Q12).
  - Limit: `rate_limit_event.rate_limit_info.status == "rejected"` with `resetsAt`, or the `You've hit your … limit · resets …` text (Q12).
  - Not logged in: `result` starts with `Not logged in`, with `is_error: true` and exit 1 (Q10).
  - Success or failure comes from `is_error`, never `subtype` (Q6).
  - Flags: `--permission-mode auto --permission-prompts none` works (Q7).
- **Task 8 (after a run).** No conversation content is left in the config folder (Q8). Optionally, prune the empty `session-env/<id>/` folders.
- **Tasks 11, 14, 17 (skills and tools).** Call tools as bare commands on `PATH`: the plugin's `bin/` is appended (Q4). Use `${CLAUDE_PLUGIN_ROOT}` for plugin files (Q3). Invoke as `/software-factory:<name>` (Q1).
- **Task 11/14 (login).** Check with `CLAUDE_CONFIG_DIR=<folder> claude auth status` (exit 0 or 1). Log in with `CLAUDE_CONFIG_DIR=~/.config/software-factory/claude claude auth login --claudeai` (Q9).
- **Task 17 (check-ins).** CronCreate is available (Q13).
- **Task 14 (onboarding, scoped conventions).** A nested `CLAUDE.md` doesn't reliably reach a worker, so a scope's conventions are a section of the root `CLAUDE.md`, headed by the scope's folder (Q15, R43).
- **R4's fallback.** Not needed: a separate folder has a separate login (Q9).
