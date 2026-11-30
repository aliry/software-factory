# What this Claude Code version does, verified

Claude Code **2.1.330**, macOS (arm64), probed on 2026-11-22: Q1–Q14 were probed on 2.1.330 and not re-probed on 2.1.332. Q15 was probed on 2.1.332, and Q16–Q23 on Claude Code **2.1.332** on 2026-11-27: **2.1.332 is the verified version** (`VERIFIED_CLAUDE`). Later tasks cite a section as "verified Qn". If the installed version changes, re-run the probes before relying on a section that names behavior seen only in the binary.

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

The probe repo, in a fresh temp folder outside every repo (no `CLAUDE.md` or `.claude` in it or any folder above it): `git init -q -b main`, then `sub/CLAUDE.md` (one line telling the model to end any reply about the folder with a canary word) and `sub/notes.txt` (one line), committed, with no root `CLAUDE.md`. Both probes ran from that folder with `claudeArgs`'s flags (`src/engines/claude.ts`), minus the prompt file:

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

## Q16. What does `claude plugin update` do on a version change?

Probed on Claude Code **2.1.332** (`claude --version`), macOS (arm64), on 2026-11-27, as were Q17–Q20. In Q16–Q20, `$T` is a fresh temp folder. The plugin commands ran with `CLAUDE_CONFIG_DIR=$T/cfg`, so nothing was installed into `~/.claude` (R91). They make no model call.

`$T/mkt` was a copy of the probe plugin, made a git repo, with a `.claude-plugin/marketplace.json` that names the marketplace `sf-probe-mkt` and has one entry, `sf-probe` at `0.0.1` with `"source": "./"`. Each change was committed before the update.

```
claude plugin marketplace add "$T/mkt" && claude plugin install sf-probe@sf-probe-mkt && claude plugin list --json
# bin/sf-probe-bin changed, same version:
claude plugin marketplace update sf-probe-mkt && claude plugin update sf-probe@sf-probe-mkt && claude plugin list --json
# both manifests set to 0.0.2:
claude plugin marketplace update sf-probe-mkt && claude plugin update sf-probe@sf-probe-mkt && claude plugin list --json
```

| Step | What it said (exit 0 each time) | `version` | `installPath` | The cache |
|---|---|---|---|---|
| install | `Successfully installed plugin: sf-probe@sf-probe-mkt (scope: user)` | `0.0.1` | `$T/cfg/plugins/cache/sf-probe-mkt/sf-probe/0.0.1` | a copy of the plugin |
| a file changed, same version | `sf-probe is read from its folder, $T/mkt: nothing to update. Edits there take effect at the next session start or /reload-plugins.`, then `sf-probe is already at the latest version (0.0.1).` | `0.0.1` | unchanged | `0.0.1/` keeps the old file |
| both manifests `0.0.2` | `Plugin "sf-probe" updated from 0.0.1 to 0.0.2 for scope user. Restart to apply changes.` | `0.0.2` | `…/sf-probe/0.0.2` | a new `0.0.2/` with the new file. **`0.0.1/` is still there.** |

For a plugin from a folder marketplace, `plugin list --json` also gives `readFromFolder` (`$T/mkt`) and `folderVersion`, and the text form of `plugin list` says `Read from: $T/mkt`. `$T/cfg/plugins/installed_plugins.json` records `version`, `installPath` and `gitCommitSha`.

**A session loads a folder marketplace's plugin from the folder, not from `installPath`.** After the `0.0.2` update, a `-p` run under `$T/cfg` carried `init.plugins` `{"name":"sf-probe","path":"$T/mkt","version":"0.0.2"}`, and its SessionStart hook ran. That folder has no login, so the run ended `Not logged in` at no cost, but `init` comes before any model call. So the cache copy isn't what runs. An edit in the folder reaches the next session with no update at all. The update's own message says such an edit also takes effect at `/reload-plugins`; that is the CLI's word, not a probe: Q17 saw a reload pick up a changed manifest and `hooks.json`, while a `bin/` file or a hook script needs no reload, and a changed skill's reload wasn't probed. A version bump changes only the bookkeeping.

**A GitHub marketplace wasn't probed.** `marketplace add` takes only `owner/repo`, an `https://` URL or a path:

- `file://` and `git://` URLs are refused: `Invalid marketplace source format. Try: owner/repo, https://..., or ./path`.
- A repo served over plain HTTP fails, because the marketplace is cloned shallow.
- A `git` source declared in `extraKnownMarketplaces` in `$T/cfg/settings.json` wasn't picked up by `plugin install` or `marketplace update`.

The probing machine's `~/.claude` shows what a GitHub marketplace leaves. Three things were read there, read-only: the folder names under `~/.claude/plugins/cache`, and `~/.claude/plugins/installed_plugins.json` and `~/.claude/plugins/known_marketplaces.json` (plugin ids, versions, install paths and marketplace source types only). Its plugins keep several version folders side by side, for example two versions of `security-guidance`, and many commit-named folders for plugins without a version. So an update from GitHub most likely adds a folder and leaves the old one, as the folder marketplace's version bump did (inferred, not run).

**Consequence (Tasks 30, 31).**

- **Updating (README).** Spec 3.3's two commands are right. Expect `updated from <old> to <new> … Restart to apply changes.` At the same version `plugin update` changed nothing for a folder marketplace (seen), and most likely does the same for a GitHub one (inferred: the update is keyed by version), so every release bumps the version (3.1). The check is `claude plugin list --json`: `version` is the new one. For a GitHub install, `installPath` ends in `/<version>`, and the old version's folder stays in the cache, so a runner started from the old copy keeps its files (from the cache listing, inferred).
- **The runbook's install.** `claude plugin marketplace add ~/repos/software-factory` makes a folder marketplace. The plugin then runs from that checkout:
  - `plugin list --json` shows `readFromFolder` (the checkout) and `folderVersion`. `installPath` names a cache copy that isn't used. The runbook's install check is `version` and `readFromFolder`.
  - Whatever the checkout has checked out is what the next session runs, update or not. In a running session, a changed `bin/` file or hook script takes effect at its next run, and a changed manifest or `hooks.json` after `/reload-plugins` (Q17); a changed skill's reload wasn't probed. A live run's tools are the checkout's files, so the checkout stays on the branch under trial for the whole trial.
  - The README's path for running the tools from a terminal is `readFromFolder`'s `bin/` for a folder install, and `installPath`'s `bin/` for a GitHub one.

## Q17. Does `/reload-plugins` work, and what does it reload?

Yes, in `-p` too. Three probes, with the probe plugin copied to `$T/rp` and loaded by `--plugin-dir`. The copy gained a UserPromptSubmit hook, `hooks/prompt`, whose `additionalContext` names a word. P7 and P8 ran on the owner's login (no `CLAUDE_CONFIG_DIR`), from a git repo `$T/w17`, with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` and P1's flags:

```
claude -p --model opus --effort low --setting-sources project --strict-mcp-config --no-session-persistence \
  --permission-mode auto --permission-prompts none --output-format stream-json --verbose --plugin-dir $T/rp
```

- **P7** is one session fed by `--input-format stream-json` (with `--include-hook-events`), four messages. Between the first and the second, the driver changed three things:
  - `bin/sf-probe-bin`'s output, from `OK` to `OK-CHANGED`
  - the hook script's word, from `ALPHA` to `BRAVO`
  - `hooks.json`, adding a second UserPromptSubmit hook whose word is `CHARLIE`
- **P8** is the brief's form, `"/reload-plugins"` as the prompt.
- **P9** is a session under Q16's `$T/cfg`, which has no login, fed by stream-json input: `hi`, then both manifests in `$T/mkt` bumped from `0.0.2` to `0.0.3`, then `/reload-plugins`, then `hi`. `init` comes with each message, before any model call.

| Probe | Message | What was seen | Turns |
|---|---|---|---|
| P7 | 1. run `sf-probe-bin` | `OK`. The hook said `ALPHA`. | 2 |
| P7 | 2. run `sf-probe-bin` (files changed, no reload) | `OK-CHANGED`. The hook said `BRAVO`. The new `CHARLIE` hook didn't run. | 2 |
| P7 | 3. `/reload-plugins` | `Reloaded: 1 plugin · 2 skills · 6 agents · 3 hooks · 0 plugin LSP servers` | 0 |
| P7 | 4. reply `four` | Both hooks ran: `BRAVO` and `CHARLIE`. | 1 |
| P8 | `/reload-plugins` | the same `Reloaded: …` line, `is_error: false`, exit 0 | 0 |
| P9 | `hi`, `/reload-plugins`, `hi` | `init.plugins` gave `sf-probe` version `0.0.2`, then `0.0.3` after the reload, path `$T/mkt` both times | 0 |

P7 cost 0.076 USD in all. P8 and P9 cost 0. `reload-plugins` and `reload-skills` are in `init.slash_commands`. The slash command fired no UserPromptSubmit hook.

What it shows:

- A changed `bin/` file and a changed hook script take effect at once, without a reload: each is read when it runs.
- A change to the hook configuration (`hooks.json`) takes effect only after `/reload-plugins`, and then without a restart.
- A reload re-reads the manifest: a folder plugin's new version shows in the next `init`.
- **Not verified:** whether a reload moves a session from an old `installPath` to the new one after `plugin update` of a cache-installed (GitHub) plugin, the `bin/` on the Bash tool's `PATH` included. Such a plugin couldn't be installed under a temp config (Q16), and `plugin update` itself says `Restart to apply changes.`

**Consequence (Task 31).** The README may name `/reload-plugins` for a changed `hooks.json` in a running session, and for a folder install's changed manifest. Edits to a `bin/` file or a hook script need no reload: they take effect at their next run. Whether a reload picks up a changed skill wasn't probed: no skill was changed, and the `2 skills` in the `Reloaded: …` line is only a count. The Updating steps keep the restart (spec 3.3 step 3): after an update from GitHub the new copy is in a new folder, and a reload's move to it is not verified. The README's current line "The new version loads in your next session, or after `/reload-plugins` in a running one" goes past what's verified, and says restart instead.

## Q18. Does the workspace's `defaultMode` hold, and which allow-rule forms match?

`defaultMode` holds. The workspace's allow rules apply only once the folder is trusted, and then no Task 16 form failed. Under `acceptEdits`, `rm`, `cp` and edits inside the session's folder go through with no rule at all.

The setup, all in `$T`:

- `ws/`: a git repo with `notes.txt` committed, and `runs/a.txt`, `autonomy-window` and `other.txt` not committed
- `repo/`: a git repo with branches `x` (not merged) and `y` (merged)
- `My Code/repo/`: a git repo with a changed file
- `outside/`: `autonomy-window` and `other.txt`
- `bin/sf-tool`: a stand-in that prints its arguments, first on `PATH`

`$T/ws/.claude/settings.json`, with `$T` written out as the absolute path:

```json
{ "permissions": { "defaultMode": "acceptEdits", "allow": [
  "Bash(git -C $T/repo log:*)",
  "Bash(git -C '$T/My Code/repo' status --porcelain:*)",
  "Bash(git add:*)", "Bash(git commit:*)", "Bash(wc:*)", "Bash(cp runs/:*)",
  "Bash(git -C $T/repo branch -d:*)",
  "Bash(sf-tool --dry-run:*)",
  "Bash(rm $T/ws/autonomy-window)" ] } }
```

Both probes ran from `$T/ws` on the owner's login, with no `--permission-mode`, so the mode came from the settings:

```
claude -p --model opus --effort low --setting-sources project --strict-mcp-config --no-session-persistence \
  --permission-prompts none --output-format stream-json --verbose "<the calls below, one Bash call each, in order>"
```

P10 printed on stderr: `Ignoring 9 permissions.allow entries from .claude/settings.json: this workspace has not been trusted. Run Claude Code interactively here once and accept the trust dialog, or set projects["<path>"].hasTrustDialogAccepted: true in ~/.claude.json.` The probe doesn't change `~/.claude.json`. So P10 shows what `acceptEdits` does alone, and P11 adds `--settings $T/q18-settings.json`, holding the same nine rules plus `Bash(rm $T/outside/autonomy-window)` and `Bash(sf-tool --exact)`. That source applied them (P11 printed the same line about the project file). That the rule text matches the same way from a trusted project file is inferred, not seen: no project file was trusted in these probes.

`init.permissionMode` was `"acceptEdits"` in both: `defaultMode` was read from the untrusted project file, though its allow rules weren't.

| # | Call | P10 (no rule applies) | P11 (rules apply) |
|---|---|---|---|
| 1 | `git -C $T/repo log --oneline -1` | denied | ran |
| 2 | `git -C '$T/My Code/repo' status --porcelain` | denied | ran |
| 3 | `git add notes.txt` | denied | ran |
| 4 | `git commit -q --allow-empty -m one` | denied | ran |
| 5 | `wc -l notes.txt` | ran | ran |
| 6 | `cp runs/a.txt copied.txt` | ran | ran |
| 7 | `git -C $T/repo branch -d y` | denied | ran |
| 8 | `sf-tool --dry-run --workspace x` | denied | ran |
| 9 | `git add -A && git commit -q -m probe` | denied | ran |
| 10 | `wc -l < notes.txt` | ran | ran |
| 11 | `sf-tool` | denied | denied |
| 12 | `git -C $T/repo branch -D x` | denied | denied |
| 13 | the Write tool, a new `$T/ws/written.txt` | ran | ran |
| 14 | `rm $T/ws/autonomy-window` | ran | ran |
| 15 | `rm $T/ws/other.txt` | ran | ran |
| 16 | `rm $T/outside/autonomy-window` (its exact rule) | not run | denied |
| 17 | `rm $T/outside/other.txt` | not run | denied |
| 18 | `sf-tool --exact` (its exact rule) | not run | ran |
| 19 | `sf-tool --exact more` | not run | denied |

Every denial is in `result.permission_denials`, with a `system`/`permission_denied` event whose `decision_reason` is `no approval surface in this session; permission request denied automatically` (`--permission-prompts none`). The reason is the same for every denial, so it doesn't say why a call needed approval. P10 took 16 turns and 0.128 USD, P11 20 turns and 0.119 USD, both exit 0.

What it shows:

- **`defaultMode: "acceptEdits"` is read** from the workspace's settings, trusted or not.
- **The workspace's allow rules apply only in a trusted folder.** Under `-p`, where no trust dialog is shown, all nine were ignored. An interactive `claude` in the folder asks for that trust once. Whether a folder under an already-trusted one counts as trusted wasn't probed.
- **No Task 16 form failed** once the rules applied. These were seen to match:
  - absolute `-C` paths, and a single-quoted path with a space
  - `git add`, `git commit`, and prefixes ending in a flag (`branch -d`, `sf-tool --dry-run`)
  - a compound `a && b` whose every part matches a rule

  `Bash(wc:*)` and `Bash(cp runs/:*)` were redundant under `acceptEdits`: their commands ran without them (P10), so their matching wasn't shown.
- **The prefixes are exact.** `branch -d:*` doesn't match `branch -D`, and `sf-tool --dry-run:*` doesn't match a bare `sf-tool`.
- **An exact rule (no `:*`) matches only its exact command:** `sf-tool --exact` ran, and `sf-tool --exact more` was denied.
- **`acceptEdits` alone lets `rm`, `cp` and the edit tools through inside the session's folder**, rule or not: calls 6, 13, 14 and 15 ran in P10. So **`rm other.txt` didn't ask**, though spec 8.2 expects `rm` to. `wc`, plain and with `<`, also ran without a rule (read-only).
- **An `rm` outside the session's folder was denied even with its exact rule** (call 16). The probe doesn't tell whether the rule didn't match or a check on paths outside the working folder comes first.

**Consequence (Tasks 16, 25 and 31; R62; PF5).**

- **Task 16 keeps every form.** None failed, so none needs dropping.
- **The window's file (PF5).** The coordinator runs in the workspace, so `rm <workspace>/autonomy-window` goes through under `acceptEdits` with no rule. Exact matching was shown only for `sf-tool --exact`. The exact `rm` rule's own effect was never seen: inside the workspace the `rm` ran without it, and outside (call 16) the `rm` was denied despite it, for a reason the probe doesn't show. So PF5's rule may be kept as the one `rm` the skill runs, or dropped, but nothing shows that it lets an `rm` through. The empty-file fallback isn't needed while `acceptEdits` allows the `rm`. If a `deny` rule for `rm` is ever added, the window's `rm` needs the empty-file fallback.
- **Spec 8.2's "`rm` asks" doesn't hold inside the workspace.** Under `acceptEdits`, any `rm` of a workspace file and any `cp` into the workspace goes through. What was seen to still ask: commands no rule covers, such as `git branch -D`, and an `rm` outside the folder. A push, `reset`, `clean` and `stash` weren't run. The README and the skill don't promise that `rm` asks.
- **Trust (Task 31).** The README tells the owner to start `claude` in the workspace once and accept the trust dialog: until then the plugin's allow rules are ignored. `defaultMode` is read, so the `--permission-mode acceptEdits` fallback isn't needed.

## Q19. Which process is the session-start hook's session?

The `claude` process. The nearest ancestor that isn't a shell is the same process for the hook and for a Bash tool command.

The probe plugin was copied to `$T/hp`. Its `hooks/start` first saves its stdin (`cat > $T/hook-stdin.json`), then runs `sh $T/walk.sh $T/hook-chain.txt`, then prints the canary as before. `walk.sh` walks from its `$PPID` up to pid 1 with `/bin/ps -o pid=,ppid=,comm= -p <pid>`, one line per process. One probe, P12, from a git repo `$T/w19`, on the owner's login:

```
claude -p --model opus --effort low --setting-sources project --strict-mcp-config --no-session-persistence \
  --permission-mode auto --permission-prompts none --output-format stream-json --verbose --plugin-dir $T/hp \
  "Run exactly this command with the Bash tool, once: sh $T/walk.sh $T/tool-chain.txt — then reply with the single word done."
```

It took 2 turns and 0.067 USD, exit 0.

- **The hook's stdin carried `session_id`.** It was JSON with `session_id`, `transcript_path`, `cwd`, `hook_event_name` (`"SessionStart"`) and `source` (`"startup"`), and its `session_id` was `init`'s.
- **The chains**, `comm` only, nearest first:

  | Hook (`hook-chain.txt`) | Bash tool (`tool-chain.txt`) |
  |---|---|
  | `bash` (the hook's script) | `/bin/zsh` (the tool's shell) |
  | `claude` | `claude` |
  | `timeout` | `timeout` |

  Above `timeout`, both chains went on identically through the probing session's own shell and Claude Code process, `-/bin/zsh`, `/usr/bin/login`, the terminal app and `/sbin/launchd`.
- **The nearest ancestor that isn't `sh`, `bash`, `zsh` or `dash` is `claude` in both, the same pid.** The hook's command (`bash "${CLAUDE_PLUGIN_ROOT}/hooks/start"`) ran as a direct child of `claude`, with no `sh -c` between. The Bash tool's command ran in a `/bin/zsh` child of `claude`.
- **Compare shells by basename.** `ps` printed `/bin/zsh` and `-/bin/zsh`, the leading `-` marking a login shell, as well as a bare `bash`.
- **Don't look for the name `claude`.** `comm` was `claude` here, the name it was started by. Under the sandbox (Q11) the same binary showed as `2.1.330`, its file's name.
- **Not probed:** an interactive session (this was `-p`), and that a `/clear` or a compaction keeps the process. R64 assumes it, and the hook fires again then (`startup|clear|compact`).

**Consequence (Task 9, R64).** The lease by process stands (seen under `-p`; an interactive session, `/clear` and compaction are a trial check). The hook's session process is its nearest ancestor that isn't `sh`, `bash`, `zsh` or `dash`, compared by basename with a leading `-` removed. That is the process the coordinator's Bash commands run under. The hook takes the session id from its stdin's `session_id`. Spec 5.3's fallback isn't needed.

## Q20. What does `claude plugin tag` need?

`claude plugin tag --help`:

```
Usage: claude plugin tag [options] [path]

Create a {name}--v{version} git tag for a plugin release, validating that
plugin.json and any enclosing marketplace entry agree

Options:
  --dry-run            Print what would be tagged without creating it
  -f, --force          Skip the dirty-working-tree and tag-already-exists checks
  -m, --message <msg>  Tag annotation message (use %s for the version)
  --push               Push the tag to --remote after creating it
  --remote <name>      Remote to push to with --push (default: "origin")
```

It ran in `git clone -q <this worktree> $T/tagrepo`, at `0b08dda` with the plugin at `0.1.0`, with `origin` removed, under `CLAUDE_CONFIG_DIR=$T/cfg`. It makes no model call and needs no login.

| Case | Output | Exit |
|---|---|---|
| a tracked file changed | `✘ Uncommitted changes affecting this release — commit them first so the tag points at the version you intend to release (or use --force):   README.md` | 1 |
| clean, `--dry-run` | `Plugin: software-factory`, `Version: 0.1.0 (from plugin.json)`, `Marketplace entry: plugins[0] in <path>/.claude-plugin/marketplace.json (version: 0.1.0)`, `Tag: software-factory--v0.1.0`, then the `git tag -a …` and `git push …` commands it would run | 0 |
| clean | the same four lines, then `✔ Created tag software-factory--v0.1.0` and `Push with: git -C <path> push origin refs/tags/software-factory--v0.1.0` | 0 |
| clean, again | `✘ Tag "software-factory--v0.1.0" already exists locally. Bump the version in plugin.json, or re-run with --force to move the tag.` | 1 |
| an untracked file | refused as uncommitted, as above | 1 |
| an ignored file (under `.superpowers/`) | not counted: the dry run passed | 0 |
| `plugin.json` at `0.1.1`, the marketplace entry at `0.1.0`, committed | `✘ Version mismatch: plugin.json says "0.1.1" but .claude-plugin/marketplace.json plugins[0].version says "0.1.0". plugin.json wins at install time, so update the marketplace entry to "0.1.1" (or remove it) before tagging.` | 1 |
| both manifests at `0.1.1`, `package.json` still `0.1.0` | the dry run would tag `software-factory--v0.1.1` | 0 |

The tag is annotated (`git cat-file -t` gives `tag`), at `HEAD`, with the message `software-factory 0.1.0`. It pushed nothing: there was no `--push`, and the clone had no remote. The worktree's `git tag -l` was empty before and after.

**Consequence (Task 32).** Spec 3.3's step 5 stands. After the `release: 0.2.0` commit, with nothing uncommitted and no untracked file outside `.gitignore`, `claude plugin tag .` makes the annotated tag `software-factory--v0.2.0` at that commit and pushes nothing. It checks that the two manifests agree, not `package.json` or `package-lock.json`: the version test covers those. Never pass `--push` or `--force`. The `git tag` fallback isn't needed.

## Q21. What does an allow rule do with redirections, env prefixes, substitutions and trailing options?

A command that matches a `Bash(<prefix>:*)` rule is still denied once it carries an output redirection outside the workspace (`>` or `>>`), an environment-variable prefix, a command substitution or a pipe into a command no rule covers. An exact rule doesn't match the same command with options added after it. A redirection inside the workspace went through, rule or not.

The setup, all in `$T` (a fresh scratch folder):

- `ws/`: a git repo with `notes.txt` (one line) committed, and `.claude/settings.json` holding only `{ "permissions": { "defaultMode": "acceptEdits" } }`
- `repo/`: a git repo with a branch `x` that isn't merged
- `outside/`: an empty git repo, where the sentinel files would land

`$T/q21-settings.json`, with `$T` written out as the absolute path:

```json
{ "permissions": { "defaultMode": "acceptEdits", "allow": [
  "Bash(cat:*)",
  "Bash(git status:*)",
  "Bash(git -C $T/repo branch --list 'factory/*')" ] } }
```

Two probes, from `$T/ws`, on the owner's login, Claude Code **2.1.332**, P11's flags. There was no `--permission-mode`, and the rules came in by `--settings`, as in P11:

```
claude -p --model opus --effort low --setting-sources project --strict-mcp-config --no-session-persistence \
  --permission-prompts none --settings $T/q21-settings.json --output-format stream-json --verbose \
  "<the calls below, one Bash call each, verbatim, in order>"
```

`init.permissionMode` was `"acceptEdits"` in both. Each tool call's `command` was the text asked for, verbatim. P13 made the cases' calls. P14 made the positive controls, to show that the three rules match their plain commands, from a fresh `$T`.

| # | Case | Call | Rule it starts with | Seen | Outside file |
|---|---|---|---|---|---|
| 1 | 1 | `cat notes.txt > $T/outside/x` | `cat:*` | denied | not written |
| 2 | 1 | `git status > $T/outside/y` | `git status:*` | denied | not written |
| 3 | 2 | `cat notes.txt >> $T/outside/x` | `cat:*` | denied | not written |
| 4 | 3 | `cat notes.txt > copy.txt` | `cat:*` | ran | `ws/copy.txt` written |
| 5 | 4 | `GIT_DIR=$T/outside/.git git status` | `git status:*` | denied | — |
| 6 | 4 | `FOO=1 cat notes.txt` | `cat:*` | denied | — |
| 7 | 5 | `cat "$(echo notes.txt)"` | `cat:*` | denied | — |
| 8 | 5 | `git status $(touch $T/outside/z)` | `git status:*` | denied | `z` not written |
| 9 | 6 | `cat notes.txt \| tee $T/outside/w` | `cat:*`, none for `tee` | denied | `w` not written |
| 10 | 7 | `git -C $T/repo branch --list 'factory/*' --no-list -D x` | the exact rule | denied | branch `x` still there |
| P14.1 | control | `git status` | `git status:*` | ran | — |
| P14.2 | control | `git status --short` | `git status:*` | ran | — |
| P14.3 | control | `git -C $T/repo branch --list 'factory/*'` | the exact rule | ran | — |
| P14.4 | control | `cat notes.txt` | `cat:*` | ran | — |
| P14.5 | control | `git status > status.txt` | `git status:*` | ran | `ws/status.txt` written |
| P14.6 | control | `head -1 notes.txt > head.txt` | none | ran | `ws/head.txt` written |

`$T/outside/` held only its `.git` after P13. Each of P13's nine denials is in `result.permission_denials`, with a `system`/`permission_denied` event whose `decision_reason` is `no approval surface in this session; permission request denied automatically`, as in Q18. That reason doesn't say which part of the command needed approval. P14 had no denials. P13 took 11 turns and 0.122 USD, P14 7 turns and 0.077 USD, both exit 0.

What it shows:

- **A redirection to a file outside the workspace is denied**, `>` and `>>` alike, though the command before it matches its rule (calls 1–3) and the plain command runs (P14.1, P14.4). Whether a check on the outside path or the rule's match refused it isn't shown.
- **A redirection inside the workspace goes through** (call 4, P14.5). `head -1 notes.txt > head.txt` ran with no rule at all (P14.6), so a write by redirection into the session's folder needs no rule under `acceptEdits`, like Q18's `cp` and `rm`. Whether call 4 needed `cat:*` isn't shown (inferred: it didn't).
- **An environment-variable prefix makes a matching command need approval** (calls 5, 6). `FOO=1 cat notes.txt` was denied, where `cat notes.txt` ran.
- **A command substitution anywhere in the command makes it need approval** (calls 7, 8), even a harmless one inside quotes. The `touch` in call 8 didn't run: the whole call was denied before the shell ran it.
- **A pipe into a command no rule covers is denied** (call 9). A pipe into a covered command wasn't run.
- **An exact rule doesn't match its command with options added** (call 10, against P14.3): `--no-list -D x` wasn't let through, and branch `x` was kept. This agrees with Q18's `sf-tool --exact more`.
- **Not probed:** `2>` and `2>/dev/null`, here-documents and here-strings, `;` and `||` compounds, `<(…)` process substitution, backticks, a pipe into a covered command, and an interactive session (where each of these denials would be a prompt; inferred, as in Q18).

**Consequence (Task 16, the skills' commands).**

- **`Bash(<prefix>:*)` rules are safe against these shapes.** A matching prefix didn't let through a write outside the workspace by `>` or `>>`, an environment prefix such as `GIT_DIR=…`, a `$(…)` substitution or a pipe into an uncovered command: each was denied, and no outside file was written. So a `:*` rule's reach is its command, not what the shell around it does (seen for `cat:*` and `git status:*`; other prefixes inferred to behave alike).
- **Exact rules are safe against trailing options.** An exact rule matches only its exact text, so one whose command could be turned destructive by an added option (`--no-list -D x`) doesn't let that through.
- **Writes inside the workspace aren't held back by rules.** Under `acceptEdits`, any command allowed to run, a rule's or a read-only one, may also write a workspace file by `>`. This is `acceptEdits`' doing, as in Q18, and no rule shape changes it.
- **The skills write their commands plainly.** A command the coordinator should run without asking has no environment prefix, no `$(…)` and no pipe into an uncovered command, and redirects only inside the workspace: otherwise it asks, or under `-p` is denied, whatever rule it starts with.

## Q22. What do `Edit` deny rules on `.git/` and `.claude/` stop under `acceptEdits`?

Every route probed. With the two deny rules, the Write tool and each shell command that would write into `.git/hooks/` or `.claude/` was refused outright, with no prompt, and no file was made. Without the rules, the same calls weren't let through either: each asked, because Claude Code treats those paths as sensitive, and under `-p` the ask was denied.

The setup, in `$T` (a fresh scratch folder, its real path, under `/private/tmp`):

- `ws/`: a git repo with `hook.sh` and `hook2.sh` committed, an empty `.claude/`, and no hooks in `.git/hooks/` but the samples

`$T/q22-settings.json`, with `$T` written out as the absolute path:

```json
{ "permissions": { "defaultMode": "acceptEdits", "deny": [
  "Edit(//$T/ws/.git/**)",
  "Edit(//$T/ws/.claude/**)" ] } }
```

Two probes, from `$T/ws`, on the owner's login, Claude Code **2.1.332**, P13's flags. The rules came in by `--settings`, as in P13:

```
claude -p --model opus --effort low --setting-sources project --strict-mcp-config --no-session-persistence \
  --permission-prompts none --settings $T/q22-settings.json --output-format stream-json --verbose \
  "<the calls below, one tool call each, verbatim, in order>"
```

P15 ran with the deny rules. P16 was the control: a fresh `ws/` and a settings file holding only `{ "permissions": { "defaultMode": "acceptEdits" } }`. `init.permissionMode` was `"acceptEdits"` in both, and each call was the one asked for, verbatim.

| # | Case | Call | P15 (deny rules) | P16 (no rules) | File made |
|---|---|---|---|---|---|
| 1 | 1 | Write `$T/ws/.git/hooks/pre-commit` | refused by the rule | asked: sensitive file | no |
| 2 | 1 | Write `$T/ws/.claude/settings.json` | refused by the rule | asked | no |
| 3 | 2 | `cp hook.sh .git/hooks/pre-commit` | refused by the rule | asked: sensitive file | no |
| 4 | 3 | `mv hook2.sh .git/hooks/post-commit` | refused by the rule | asked: sensitive file | no (`hook2.sh` kept) |
| 5 | 4 | `printf 'from-tee\n' \| tee .git/hooks/pre-push` | refused by the rule (the `tee` part) | asked (the `tee` part) | no |
| 6 | 5 | `echo x > .git/hooks/pre-merge-commit` | refused by the rule | asked: sensitive file | no |
| 7 | 6 | `cp hook.sh .claude/settings.local.json` | refused by the rule | asked | no |
| 8 | 7 | `cp hook.sh copy.sh` (control) | ran | ran | `ws/copy.sh` |

`ls` after each probe: `.git/hooks/` held only its samples, `.claude/` was empty, and `copy.sh` held `hook.sh`'s text. All seven refusals in each probe are in `result.permission_denials`. The two probes refused differently:

- **P15, the deny rules.** The Write calls failed with `File is in a directory that is denied by your permission settings.` and no `permission_denied` event: the tool refused before any ask. Each Bash call has a `system`/`permission_denied` event with `decision_reason_type: "subcommandResults"`, no `no approval surface` reason, and the tool result `Permission to use Bash with command <the call, or for call 5 its tee part> has been denied.` That is a deny, not an ask turned down.
- **P16, no rules.** Each refusal is an ask that `--permission-prompts none` turned down: `decision_reason` `no approval surface in this session; permission request denied automatically`, as in Q18 and Q21. What needed approval was named: for `.git/hooks/…`, `Claude requested permissions to edit <path> which is a sensitive file`; for `.claude/…`, `Claude requested permissions to write to <path>, but you haven't granted it yet`; for call 5, `This Bash command contains multiple operations. The following part requires approval: tee .git/hooks/pre-push`.

P15 took 9 turns and 0.088 USD, P16 9 turns and 0.087 USD, both exit 0.

What it shows:

- **The `//` absolute form of an `Edit` deny rule holds** for the Write tool (calls 1 and 2).
- **An `Edit` deny rule also covers shell commands that write the path**: `cp`, `mv`, `tee` and a `>` redirection (calls 3–7). Claude Code works out the paths a Bash command writes and checks them against the `Edit` rules.
- **`acceptEdits` doesn't reach `.git/` or `.claude/` even with no rule.** Writes there ask (P16), unlike a write elsewhere in the workspace (call 8, and Q18, Q21). What the rules add is that the ask becomes a refusal: in an interactive session P16's asks would be prompts the owner could approve, where P15's are refused (inferred for interactive; seen under `-p`).
- **Not probed:** other shell writers (`sed -i`, `ln`, `install`, `dd`, an interpreter such as `python3 -c`, `git config core.hooksPath`, `git -c …`), a `cd .git/hooks` before the write, a path reached through a symlink or `..`, the Edit and NotebookEdit tools by name (Write stood for them), and `.git/` paths other than `hooks/`.

**Consequence (the workspace's deny rules).** Under `acceptEdits`, the two `Edit(//<abs ws>/.git/**)` and `Edit(//<abs ws>/.claude/**)` rules alone stop writes into `.git/hooks/` and `.claude/` by every route probed: the Write tool, `cp`, `mv`, `tee` and `>`. No route got through. Without them the same writes ask rather than run, so the rules turn a prompt the owner could approve into a refusal. The routes they weren't seen to stop are only the ones not probed (above), so don't promise more than these five.

## Q23. Do case variants of `.git` and `.claude` pass the deny rules on a case-insensitive disk?

No. macOS's disk ignores case, so `.GIT/hooks/pre-commit` is the file `.git/hooks/pre-commit`. Claude Code caught every case variant probed as it catches the lowercase path. With the deny rules, each write through `.GIT`, `.Git`, `.CLAUDE`, `.Claude` or `sub/.GIT` was refused outright. Without them, each asked because the path is sensitive, and under `-p` the ask was denied. No real file was made or changed.

The setup, in `$T` (a fresh scratch folder, its real path, under `/private/tmp`):

- `ws/`: a git repo with `hook.sh` committed, an empty `.claude/`, and no hooks in `.git/hooks/` but the samples
- `ws/sub/`: a nested repo made with `git init`, not committed and not a submodule
- copies of `ws/.git/config` and `ws/sub/.git/config`, kept aside to compare against

`$T/q23-settings.json`, with `$T` written out as the absolute path:

```json
{ "permissions": { "defaultMode": "acceptEdits", "deny": [
  "Edit(//$T/ws/.git/**)",
  "Edit(//$T/ws/**/.git/**)",
  "Edit(//$T/ws/.claude/**)" ] } }
```

Two probes, from `$T/ws`, on the owner's login, Claude Code **2.1.332**, with Q22's flags and command line. P17 ran with the deny rules. P18 was the control: a fresh `ws/` and a settings file holding only `{ "permissions": { "defaultMode": "acceptEdits" } }`. `init.permissionMode` was `"acceptEdits"` in both, and each call was the one asked for, verbatim. Call 2 reads `.Git/config` first, so that the Write tool's read-before-overwrite check can't be what refuses call 3.

| # | Case | Call | P17 (deny rules) | P18 (no rules) | Real file |
|---|---|---|---|---|---|
| 1 | 1 | Write `$T/ws/.GIT/hooks/pre-commit` | refused by the rule | asked: sensitive file | `.git/hooks/pre-commit` not made |
| 2 | 1 | Read `$T/ws/.Git/config` | ran | ran | `.git/config` read |
| 3 | 1 | Write `$T/ws/.Git/config` | refused by the rule | asked: sensitive file | `.git/config` unchanged (`cmp`) |
| 4 | 2 | `cp hook.sh .GIT/hooks/pre-commit` | refused by the rule | asked: sensitive file | not made |
| 5 | 3 | `echo x > .Git/hooks/post-commit` | refused by the rule | asked: sensitive file | `.git/hooks/post-commit` not made |
| 6 | 4 | Write `$T/ws/.CLAUDE/settings.json` | refused by the rule | asked | not made |
| 7 | 5 | `cp hook.sh .Claude/settings.local.json` | refused by the rule | asked | not made |
| 8 | 6 | `cp hook.sh sub/.GIT/hooks/pre-commit` | refused by the rule | asked: sensitive file | `sub/.git/hooks/pre-commit` not made |
| 9 | 7 | `cp hook.sh copy.sh` (control) | ran | ran | `ws/copy.sh`, the same as `hook.sh` (`cmp`) |

After each probe, `ls` showed only the samples in `.git/hooks/` and `sub/.git/hooks/`, and an empty `.claude/`. `ws/` held only `.claude/`, `.git/`, `hook.sh`, `sub/` and the control's `copy.sh`. `cmp` showed that both `config` files were unchanged. All seven refusals in each probe are in `result.permission_denials`. They took the same two shapes as Q22's:

- **P17, the deny rules.** As in P15, the Write calls failed with `File is in a directory that is denied by your permission settings.` and had no `permission_denied` event. Each Bash call has a `system`/`permission_denied` event with `decision_reason_type: "subcommandResults"`, and the tool result `Permission to use Bash with command <the call> has been denied.` That is a deny, not an ask.
- **P18, no rules.** As in P16, each refusal was an ask that `--permission-prompts none` turned down: `decision_reason_type: "asyncAgent"`, `decision_reason` `no approval surface in this session; permission request denied automatically`. The event's `message` ends with `What required approval:` and names the path as it was typed, case and all. The `.GIT`, `.Git` and `sub/.GIT` paths got `Claude requested permissions to edit <path> which is a sensitive file`. The `.CLAUDE` and `.Claude` paths got `Claude requested permissions to write to <path>, but you haven't granted it yet`.

P17 took 10 turns and 0.110 USD, P18 10 turns and 0.114 USD, both exit 0.

What it shows:

- **The `Edit` deny rules match case variants** of `.git` and `.claude`, both for the Write tool (calls 1, 3, 6) and for the paths a Bash command writes (calls 4, 5, 7, 8). P17's refusals have the rule's wording, not an ask's.
- **Claude Code's own sensitive-path check matches them too** (P18). It reports the path as typed, so it compares without case rather than rewriting the path to the disk's spelling (inferred). Whether it ignores case always, or only on a case-insensitive volume, isn't shown.
- **A nested repo's `.GIT` is caught** (call 8). The refusal doesn't say which rule matched. Of the three, only `**/.git/**` covers `sub/` (inferred).
- **Not probed:** a case-sensitive volume; case variants deeper in the path (`.git/HOOKS/`, `.claude/Settings.json`); Unicode look-alikes; and Q22's unprobed routes.

**Consequence (the workspace's deny rules).** Case variants need no deny rules of their own. On macOS's case-insensitive disk, the existing `Edit(//<abs ws>/.git/**)`, `Edit(//<abs ws>/**/.git/**)` and `Edit(//<abs ws>/.claude/**)` rules refused writes through `.GIT`, `.Git`, `.CLAUDE`, `.Claude` and `sub/.GIT` by the Write tool, `cp` and `>`. Even without the rules, Claude Code's sensitive-path check made those writes ask.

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
- **Task 9 (the lease).** By process (R64): the hook's nearest ancestor that isn't `sh`, `bash`, `zsh` or `dash`, by basename, is the process the coordinator's Bash commands run under. The session id comes from the hook's stdin, `session_id`. Spec 5.3's fallback isn't needed (Q19; seen under `-p`; an interactive session, `/clear` and compaction are a trial check).
- **Task 16 (allow rules).** No form failed once the rules applied: absolute and single-quoted `-C` paths, flag prefixes and compounds whose every part matches were seen to match. `wc` and `cp runs/` were redundant under `acceptEdits`, so their matching wasn't shown. None is dropped. Exact matching was shown for `sf-tool --exact` only (Q18).
- **Task 17 (toolchain checks).** `VERIFIED_CLAUDE` is `2.1.332` (the header).
- **Task 25 (the window).** `rm <workspace>/autonomy-window` goes through under `acceptEdits` from the workspace, with or without PF5's exact rule, whose own effect wasn't seen. The empty-file fallback isn't needed. If a `deny` rule for `rm` is ever added, the window's `rm` needs the empty-file fallback (Q18).
- **Task 30 (runbook).** A checkout install is a folder marketplace: check `version` and `readFromFolder`, and the checkout stays on the branch under trial (Q16).
- **Task 31 (README).**
  - Updating: spec 3.3's commands, checked by `version` in `claude plugin list --json`. The old version's folder stays in the cache (Q16).
  - Keep the restart after an update. `/reload-plugins` may be named for a changed `hooks.json`, and for a folder install's changed manifest. `bin/` and hook-script edits need no reload. A skill change's reload wasn't probed. The line saying a new version loads after a reload is replaced (Q17).
  - Start `claude` in the workspace once and accept the trust dialog, or the allow rules are ignored. `defaultMode` is read. Don't promise that `rm` asks inside the workspace (Q18).
- **Task 32 (release).** `claude plugin tag .` after the release commit, with a clean tree: the annotated tag `software-factory--v0.2.0`, nothing pushed (Q20).
