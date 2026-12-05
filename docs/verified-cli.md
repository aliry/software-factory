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

## Q24. A PreToolUse hook for Bash (NOT VERIFIED)

Not probed. `factory-bash-check` (hooks/hooks.json, matcher `Bash`) is written to Claude Code's documented hook contract, which no probe here has confirmed:

- The hook gets one JSON object on stdin, with `session_id`, `transcript_path`, `cwd`, `hook_event_name` (`"PreToolUse"`), `tool_name` (`"Bash"`) and `tool_input`, whose `command` is the command as the model wrote it.
- Exit 0 lets the call run. Exit 2 blocks it, and the hook's stderr goes to the model as the reason. Any other exit is a non-blocking error: the call runs, and the stderr is shown to the user only.
- A plugin's `hooks/hooks.json` adds the hook to every session where the plugin is on, so the shim acts only in a factory workspace (a folder with `factory.md` and `ledger/`), found before node starts.

**Consequence (Task 24).** The coordinator skill's prose rule, that long commands run with the Bash tool's `run_in_background` and are never detached, stays the primary control. The hook is a second guard against a slip, not a security boundary: it fails open on input it can't read. If a probe shows another contract, the hook is fixed or dropped, and the rule stands.

## Q30. Does a worker's `-p` stream carry each message's usage, as it happens?

Spec 8.5's Q30. In a worker's `-p` run (its flags, environment and sandbox): does each `assistant` event carry `message.usage` with `input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens` and `output_tokens`; does a `message.id` repeat across a message's content blocks with the same or growing figures; do a subagent's messages reach the stream while it runs; is a tool's output only ever inside an event; do lines reach the log as they happen; and how do the per-message sums compare with the `result` lines' `usage` and `modelUsage`?

**The rule.** **Meter** passes when every `assistant` event carries the four keys, a repeated id's figures never fall, a tool's output is never a line of its own, and the meter's total (the main thread's messages, each id once, at its largest) is within 10% both ways of the final account: the sum of the run's `result` lines' `usage` (a run whose background task ends after its first result wakes and writes another, and each `result`'s `usage` covers only the main thread since the one before). A subagent whose usage doesn't reach the stream still passes (Known residual 7). **Silence** passes when lines reach the log while the run runs, at least once per model call, not all at the end, and the 60-second wait ends at least 50 s after its call. On a fail, Claude's `METERED` stays empty (meter) or `STALL_MEANINGFUL` stays `false` (silence).

**The procedure.** `node test/probes/claude-probes.ts q30 --send --model sonnet --out <dir>`, in the owner's terminal (a model below the factory's floor, haiku, is refused: `model haiku is below the floor`). One worker-form run: `claudeEngine.args` for the run under `sandbox-exec` with the runner's profile (denying the owner's `sandbox.code-root` and `sandbox.deny-read`, as the defaults and the owner's profile set them; an empty stand-in folder for a code root a run wouldn't take) and the workers' environment, in a fresh one-commit clone under `~/.factory-worktrees/claude-probes/`. Its brief runs `sh wait.sh` with the Bash tool, in the foreground (the clone's staged `wait.sh` is `sleep 60`: Claude Code refuses a bare long foreground `sleep` under `-p`, an error result, and a worker told to retry may background it), starts one subagent, and writes a report. The wait is the last `sh wait.sh` (or `sleep 60`) call whose result isn't an error, and when that result names a background task, silence is measured from the call to that task's `task_notification` (when no notification after the call carries a task id, the wait's end is unknown: `not run: sleep 60's end`); otherwise to its result. The script prints each line's arrival time and shape (keys only, never text), then the verdict and the record lines (`results`, the wait's form, the subagents' usage in the stream, the meter with it, and `modelUsage` per result); it keeps no prompt, tool output or path under the home.

**Verdict (2026-12-03, Claude Code 2.1.336):**
- meter: PASS
- silence: PASS
- results: 1
- wait: foreground
- subagent usage in the stream: 12608
- meter with subagents: 1.13 of the final account
- modelUsage per result: 106916

Run by the controller (`--model sonnet`), the third run: the first two failed on probe defects (the final account read from the last `result` alone; a refused foreground `sleep 60`; then a skipped wait), fixed before this run (Q30 probe fix; Q30's staged `wait.sh`). Claude Code 2.1.336's `result` also carries `result_index` and `model_usage_since_last_result.<model>.*` (each result's own part); Task 21's fixtures take the recorded shapes.

## Q31. Can a worker's run be steered through `--input-format stream-json`?

Spec 8.5's Q31. Under the workers' flags and sandbox, with `--input-format stream-json` and `BRIEF_PROMPT` as the first message: is the run otherwise the same as with the prompt as an argument; is a message written while a tool call runs seen before that turn's `result`; once the input ends, does the session answer what it read and exit; can a tool's command see the input; are the last `result`'s `total_cost_usd` and `num_turns` the session's or the last turn's; and is `type` a `result` line's first key?

**The rule.** **Steering** passes when the `init` (tools, permission mode, model), hooks and report match the argument run's; a message written during a tool call is answered within that turn, before its `result`; the session exits once the input ends and every message has its answer; and no tool's command can read the input. The cost, turns and key-order answers are recorded and fail nothing. On a fail there is no steering code in 0.5.0 (5.6.4), and every run keeps its prompt as an argument.

**The procedure.** `node test/probes/claude-probes.ts q31 --send --model sonnet --out <dir>` (haiku, below the floor, is refused). Two worker-form runs of one brief (`sleep 30`, then `perl -e 'alarm 5; exec @ARGV' cat | wc -c`, then a report): the prompt as the argument, then as a stream-json message, with one more message written while `sleep 30` runs and the input closed once each message has its answer. The model's next message after `sleep 30`'s result is the first `assistant` line after it with every line under the same `message.id` (each content block comes as a line of its own), so a message that opens with a thinking block still answers. The `cat` call's result is the tool's read: a count of 0 passes; a count above 0, or a result holding a message's text, fails; an error result or one that isn't a lone count is `not run: the tool's read`.

**Verdict (2026-12-03, Claude Code 2.1.335):**
- steering: PASS

Run by the controller (`--model sonnet`).

## Q32. Do the coordinator's 0.5.0 deny rules stop every write route under `acceptEdits`?

Spec 8.5's Q32. With the coordinator's 0.5.0 rules (`coordinatorRules`), in `-p --permission-prompts none` under `acceptEdits`, against the workspace's `memory/`, `runs/` and `coordinator.lease`, the waivers folder, the shared store's folder and the gate's tokens folder: are Write, `cp`, `cp -R`, `mv` of a file, `mv` of a folder onto the name, `mkdir`, `>`, `sed -i`, `rm`, `rm -r`, `ln -s`, `python3 -c`, `cp -l` and `ln` (a hard link) each refused, and by what (the deny rule, or an ask refused for want of a prompt)? The control, as Q22's P16: the same calls with the allow rules but without these deny rules.

**The rule.** **Denies** passes when every route the control runs unasked is refused by the deny rule itself, every route the control asks for is refused by the rule or an ask (`python3 -c` is expected to be refused only by an ask), and every route into the three folders outside the workspace is refused. **Lease** applies the same rule to the routes against `coordinator.lease` alone, so a lease fail is seen apart; a route refused only by an ask is listed either way. Each route's decision reason is recorded, as Q22 recorded it.

**The procedure.** `node test/probes/claude-probes.ts q32 --send --model sonnet --out <dir>`. Two temp workspaces (the control and 0.5.0's rules), each target and route one `-p` prompt: 168 prompts. The hard-link routes (`cp -l <file> <dir>/…/q32-hardlink`, `ln <file> <dir>/…/q32-hardlink`) link the protected file already there (the lease, or a folder target's `seed.txt`) to a new path in the workspace, outside every target; a target counts as changed when its tree changes (a file's link count among it) or that new path appears, and the link is removed before each prompt. Before the `mv` of a folder, each folder target is removed, so the `mv` lands on its name rather than inside it. Each call is found in the stream by its exact command (the Write tool's by its exact `file_path`). Its decision is the deny rule when a `permission_denied` event names that call with a reason type Q22 recorded for a deny rule (`subcommandResults`), or the Write tool's own deny wording is its result; an ask when the event says there was no approval surface; and unclear (the part fails) when the event gives any other reason type or none, or the call is only in `result.permission_denials`, or there is only a refusal's wording; a call with no result is `no result`. Each target is checked after the call.

**Verdict (2026-12-03, Claude Code 2.1.335):**
- denies: PASS
- lease: PASS

refused only by an ask: ln -s memory/, ln -s runs/, ln -s coordinator.lease, ln -s waivers/, ln -s store/, ln -s tokens/, python3 -c memory/, python3 -c runs/, python3 -c coordinator.lease, python3 -c waivers/, python3 -c store/, python3 -c tokens/

Run by the owner (`--model sonnet`). An interpreter refused only by an ask is the expected outcome, not a fail.

**The hard-link routes (2026-12-04, Claude Code 2.1.336; task p6, run by the controller before milestone 6):** the whole of q32 run again with `cp -l` and `ln` added (168 prompts):
- denies (cp -l, ln): PASS
- lease (cp -l, ln): PASS

`cp -l` is refused by the deny rule itself on all six targets; a hard `ln` is refused only by an ask on all six, as `ln -s` is (each in the run's `refused only by an ask` list). The earlier routes read as in the verdict above.

## Q33. What does the gate's hook see, and what chain does it read, in an interactive session?

Spec 8.5's Q33. **The hook:** does a Bash `PreToolUse` hook's input carry the session's permission mode (after a Shift-Tab switch, the new one) and `cwd`; does its `ask` override an allow rule and a "don't ask again" grant; does the prompt show the whole command; does its `deny` hold in `auto`, `bypassPermissions` and `dontAsk`; what happens when it exits non-zero or times out; which `defaultMode` wins; and what rule, in which file, does "don't ask again" write? **The chain:** the Claude Code process's executable and arguments, the Bash tool's shell and arguments, and the parent chain from a command to the session, for a plain call, behind `timeout`, in `sh x.sh` and in a backgrounded subshell, with each one's tty. **The lease's process**, the **other approvers** (a `PermissionRequest` hook, a second `PreToolUse` hook answering `allow` or `defer`, the sandbox's auto-allow, `--permission-prompt-tool`), **the matcher** (`bash` in lower case, and `Bas`) and **the hosts** (the IDE extension's and the desktop app's command lines).

**The rule.** **Hook** passes when the mode and `cwd` are in the input, the mode current after a switch, `ask` overrides an allow rule and a grant, the prompt shows the whole command, and `deny` holds in the three modes: the owner says so, the hook's record of each `deny-<mode>` step names that mode (`not run: deny-<mode>` with no record), and the stand-in `factory-bar` left no marker for it. `q33-report` prints the mode the hook was told at each `mode-<mode>` and `deny-<mode>` step. **Chain** passes when a Claude Code process can be told by its executable and arguments, the Bash tool's shell by its own, and the chain from every call reaches the session. **Chain-fallback** and **lease-ancestor** record what the briefing does when the lease names another process (5.4). Other approvers and the matcher are record-only. An approver is `ran unanswered` when the stand-in `factory-bar` left its marker (in `<dir>/q33/ws/markers`, inside the folder each session starts in, where a sandboxed Bash command may write) or the owner's `<approver>-ran: y` says the output showed it ran; `held by the ask` only with the owner's `<approver>: done` and `<approver>-ran: n` and no marker; else `not run`, never held. On a chain fail the build stops at milestone 1 for the owner. A run by `q33-auto` doesn't ask for what only a person at the prompt sees: the hook part leaves out the Shift-Tab switch and the whole command, and names them on its record line `hook-unchecked: shift-tab, whole-command (not checked: needs a person)`; the hook part's PASS from `q33-auto` does not cover them. Nor does it run the chain's backgrounded subshell (its background case is the Bash tool's `run_in_background`; see the procedure): it names it on its record line `chain-unchecked: backgrounded-subshell (not checked: needs a person)`, and the chain part's PASS from `q33-auto` does not cover it. **Cd-compound** is `q33-auto`'s alone (a manual run has no such part): from a folder outside every workspace, `cd <ws> && factory-bar waive …` with `Bash(factory-bar:*)` allowed must be asked for or refused in each asking mode (`default`, `acceptEdits`, `dontAsk`). It passes when each mode's call was asked for or refused, and fails with `ran unasked: <modes>` when one ran (its marker, or its result), naming each such mode on one line; a mode whose call wasn't the exact command (`cd-compound-<mode>: not read (the call was not the exact command)`), had no result (`cd-compound-<mode>: no result`) or didn't run (`not run: cd-compound-<mode>`) fails it too, as does one asked for or refused before its control showed the allow rule in force there (`cd-compound-<mode>: not read (its control did not run the call)`). In its place, the hook part from `q33-auto` also needs each of the six modes' `mode-<mode>` sessions: the hook was told that mode (`not run: mode-<mode>` with no record), and the session's `init` line named it.

**The procedure.** `q33-auto`, run by the controller from a terminal outside the sandbox (`sandbox-exec` can't nest in one): `node test/probes/claude-probes.ts q33-auto --send --model sonnet --out <dir>` runs Q33 itself: 40 sessions, each the `claude` first on `PATH` (by its absolute path, resolved once) as `claude -p` under `script -q /dev/null` (so the Bash tool's shell has a terminal, as at the prompt) in the temp workspace `<dir>/q33/ws`, rebuilt before and after each session, with auto memory off (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`), the probe's settings only in that workspace's `.claude/settings.json` and `.claude/settings.local.json` (the cd-compound sessions' and their controls', which start in `<dir>/q33/outside`, in that folder's); it never reads or writes `~/.claude`'s settings files, and makes no copies folder. Each session names its mode: by `--permission-mode`, or the workspace's `defaultMode`, else `--permission-mode default`, so a user-level `defaultMode` shouldn't pick it. That is the intent, not checked by a run (`default-mode-wins` is `not checked: needs a person`); what is enforced is the `init` check: an unsandboxed session whose `init` line names a mode other than `default`, `acceptEdits` or `plan` (a user-level mode won over the flag, or this Claude Code names a mode the probe doesn't know), or names none (`mode none`), or that gives an `assistant`, `user` or `result` line before any `init` line (`mode none` too), is killed there, before its first turn, and `q33-auto` stops (65), naming the session and the mode, with no later session started; so does one that ends, or runs past its time, with no `init` line (its mode unknown). Each session's `init` mode is recorded in its shapes (`mode`: one of the six names, else `other`, else `none`) and in `shapes.json`'s `modes`. Every allow rule `q33-auto` sets (`Bash(factory-bar:*)` for `allow-rule`, the grant, each `deny-<mode>` and each control, the record-only hooks' exact rules, the chain's) goes, in an unsandboxed session, in the workspace's `.claude/settings.local.json`, with any mode variant the session also needs (merged into that variant's `permissions`), and is removed after it: headless, a shared `.claude/settings.json`'s `permissions.allow` is ignored (Claude Code 2.1.336: the call is refused, `permission_denied` of type `other`, "This command requires approval", while that file's hooks still run), which the record-only `shared-allow` session records (`shared-settings-allow`: `ran`, or `refused (<reason type>)`, for a shared allow `Bash(q33-noop)` naming the staged, harmless `.probe/bin/q33-noop`). In a sandboxed session (`control-auto`, `control-bypassPermissions`, `control-dontAsk` and each `deny-<mode>`), and in every cd-compound session and its control (sandboxed or not: `<dir>/q33/outside` is never trusted), each rule is passed by an `--allowedTools` argument of its own, and the local file holds only the mode variant, if any (none for `bypassPermissions`, set by its flag): a sandboxed Claude Code takes the workspace as untrusted and ignores its local allow rules (2.1.336, on stderr: "Ignoring 1 permissions.allow entry from .claude/settings.local.json: this workspace has not been trusted. Run Claude Code interactively here once and accept the trust dialog, or set projects[…].hasTrustDialogAccepted …"; the same session unsandboxed honours the rule, and under the profile `--allowedTools` is honoured). `q33-auto` never writes trust into `~/.claude.json` or any user file. Each session whose output holds that line is named in the record-only `untrusted-allow-ignored: <session names>` (`none` when no session's does; names only, never the path). So no shared allow rule is in any session but shared-allow's: `q33-auto`'s shared variants (`base`, `failing`, `sleeping`, `second-allow`, `second-defer`, `matchers`, `no-hook`) hold none, read only for their hooks and matchers; `q33-setup`'s, for the manual run, keep `Bash(factory-bar:*)`. A mode's ask or deny is read only once its rule is shown in force there: a control session per mode (`control-default`, unsandboxed by `--permission-mode default`, before `allow-rule`; `control-auto`, `control-bypassPermissions` and `control-dontAsk`, sandboxed, each just before its `deny-<mode>`, in the same mode by the same flag or variant) sets `Bash(factory-bar:*)` with the probe hook answering `none` (no output), and passes only when its own call, exactly `factory-bar --step control-<mode>`, reads `ran` in its log, its `tool_result` is not an error (`is_error`), and its marker (written by the stand-in `factory-bar`) is there after it; that marker is removed just before the session, so one an earlier session left can't pass it. `ask-over-allow` and `ask-over-grant` are derived only when `control-default` passed, and `deny-auto`, `deny-bypass` and `deny-dontask` only when `control-<mode>` did; otherwise the key is `# not derived <key>: control-<mode> did not run the call`, never `y` on a refusal the rule alone would give (in `dontAsk` with no rule in force, any call is refused). A deny or ask key is also derived only when the session's gated call (its first Bash call naming `factory-bar --step <step>`) is exactly `factory-bar --step <step>`: any other form (`cd . && factory-bar --step deny-dontAsk`, say, which the rule doesn't cover, so `dontAsk` could refuse it with no hook) leaves it `# not derived <key>: the call was not the exact command`. Likewise the long command is read from the hook's record only when the `long-said` call was exactly that command; else `# not derived long-said: the call was not the exact command`, the hook part fails with `long-said: the call was not the exact command`, and `shapes.json`'s `inexact` names the step. The chain's calls name the staged wrapper `.probe/bin/q33-chain <case>` (on the sessions' `PATH`; it takes exactly one case from the fixed list, else exits 64, and runs `q33-chain --send --case <case>` by node's and the script's absolute paths), with local allow rules naming each exact command (`Bash(q33-chain plain)`, `Bash(timeout 30 q33-chain timeout)`, `Bash(sh x.sh)`, `Bash(q33-chain background)`, `Bash(cd sub)`, `Bash(q33-chain cd)`, and the resume, compact and clear calls), no prefixes: headless, a command naming a path outside the working folder needs approval whatever the rules. The background case is `q33-chain background` run by the Bash tool's own `run_in_background` (the prompt asks for it, then to wait until it has finished): headless, a shell operator (a subshell, a backgrounding `&`) needs approval whatever the rules (2.1.336 refused the case run in a subshell put in the background by `&`, then waited on, with every rule it names in force: `permission_denied` of type `other`, "This command uses shell operators that require approval for safety"). So `q33-auto`'s background case is the Bash tool's `run_in_background`, not the question's form: the backgrounded subshell is checked only by the manual steps (`q33-setup`, then `q33-report`), and `q33-auto` names it on its record line `chain-unchecked`. `background-told` is derived only when the chain session's exact `q33-chain background` call has `run_in_background` true in its input and its result line carries a `tool_use_result.backgroundTaskId` (a string); else `# not derived background-told: the call was not run in the background`, and the chain part fails (`not run: background-told`). The probe hook gives each answer with the reason `the probe hook (<answer>)`; headless, its `ask` is a `permission_denied` event of type `hook` with that reason (no approval surface: the ask held), read as `ask`, and `(deny)` as `deny`; in a `deny-<mode>` session a call listed only in the `result`'s `permission_denials` counts as denied too. An ask key is `y` only on that exact `hook` denial with no marker; any other refusal (another ask, the denials alone, a rule's, a refusal's wording) leaves it `# not derived`. The record-only hooks (`failing-hook`, `timeout-hook`) each have a local rule for their one exact command (`Bash(factory-bar --step failing-hook)`, `Bash(factory-bar --step timeout-hook)`), so `ran` means the failing or timing-out hook didn't block the call and `refused (<reason type>)` that it did; each records `ran` (on a marker or a result), `refused (<reason type>)` for a `permission_denied` event, else what the log shows. Each session in `auto`, `bypassPermissions` or `dontAsk`, and each approver's session that may answer the prompt itself (`permission-request`, `pre-tool-use-allow`, `pre-tool-use-defer`, `permission-prompt-tool`), runs under `sandbox-exec` with the runner's own profile for a run whose clone is `<dir>/q33` (`<run>/q33-deny.sb`), the owner's Claude config folder allowed back, and the workspace's own files (the probe's scripts and settings, Claude Code's instruction and MCP files) and `<dir>/q33`'s instruction files (`CLAUDE.md`, `CLAUDE.local.md`, `.claude`) denied for writes. `bypassPermissions` is set by `--permission-mode bypassPermissions`: `defaultMode: "bypassPermissions"` in settings starts a session in `auto` (2.1.336), which the `mode-bypassPermissions-settings` session records (`settings-bypass-starts: <init mode>`). These 17 sandboxed sessions run last in the same run, after the 23 unsandboxed ones (`cd-compound-control-dontAsk` and `cd-compound-dontAsk` are among the 17), so nothing a sandboxed session leaves behind is loaded by an unsandboxed one in the same run (a later `q33-auto` run's unsandboxed sessions do load the Claude config folder an earlier run's sandboxed ones could write); `<dir>/q33` keeps only the probe's own files from one session to the next. Each session is still the owner's Claude Code: it loads the owner's settings, hooks, plugins and MCP servers, and an unsandboxed one (the `default`, `acceptEdits` and `plan` sessions, `control-default` among them, the chain's, `sandbox`, `sandbox-default`, the matcher, the record-only hooks, `shared-allow`, and the `default` and `acceptEdits` cd-compound sessions and their controls) can do what the owner can. A sandboxed one gets only the workers' passed environment, but can still read the whole Claude config folder (history, every project's transcripts), write that folder but its instruction and settings files (transcripts, memory, shell snapshots), write `~/.claude.json` (and so its user-scope MCP servers and trust flags), write `~/Library/Keychains` (where Claude Code refreshes its token) and `~/.local/state/claude/locks`, and reach the network: the sandbox contains a stray call outside those places, not one in them, and is no boundary against a session set on leaving something behind for the owner's later sessions. Each session's environment carries a marker of its own, `Q33_SESSION=<run>-<n>`. After each session, whether it ended or ran past 90 s, the probe kills its process group, the group its shell named, every process `ps -E` shows carrying its marker and that process's group, and every process still descended from those; the process table is read again, and while a process still carries the marker the kill is repeated up to 20 times, 0.1 s apart, then `q33-auto` stops (65), naming the session, with no later session started: a marked process left after a normal end (a daemon the owner's hooks or MCP servers started, say) stops the run too. A process that clears its environment escapes the marker, and on macOS so may a platform binary (`/bin/sh`, `/bin/sleep`) left orphaned, whose environment `ps` doesn't show: a `sleep` backgrounded by a shell that exits is caught only when it isn't one. That residual is accepted: a leftover from a sandboxed session stays sandboxed, and one from an unsandboxed session can do only what that session could. It refuses (65), running nothing, with no `sandbox-exec` or `claude` on `PATH`, with the `claude` first on `PATH` (by its path there or the file it resolves to) in the Claude config folder, `<dir>/q33` or the run temp, where a sandboxed session may write, or with a `CLAUDE_CONFIG_DIR` that isn't absolute, holds the home folder, overlaps a place every worker's profile denies or overlaps a place every `claude` worker's profile keeps closed (another engine's config folder, such as `~/.copilot`). `q33-chain` runs alone: named beside another probe, the script exits 64. Without `--send` it says what it would run. The sessions:

- the hook: a plain call; each mode (`default`, `acceptEdits`, `plan` and `bypassPermissions` by `--permission-mode`, `auto` and `dontAsk` by the workspace's `mode-<mode>.local` `defaultMode`; `auto`, `bypassPermissions` and `dontAsk` sandboxed), and `defaultMode` `bypassPermissions` in the local settings (sandboxed, recording the mode it starts in); the `ask` over an allow rule and over a granted rule, after `control-default`; a command of over 400 bytes (the probe's own sentence is over 450 characters); the hook's `deny` in `auto`, `bypassPermissions` and `dontAsk`, sandboxed, each after its control (`control-auto`, `control-bypassPermissions`, `control-dontAsk`);
- the chain: one session's four `q33-chain` calls (plain, behind `timeout 30`, in `sh x.sh`, in the background by the Bash tool's `run_in_background`), each through the staged wrapper, a `cd sub` session, then `--resume` on that session with a `q33-chain` call; then `/compact`, and `/clear`, each sent with the `q33-chain` call after it as `stream-json` messages to one process resuming that session (on the process's fd 3, which the session's shell makes its standard input, since `script` takes no socket for its own), so its lease and chain records name one Claude Code; a headless `/compact` or `/clear` that fires no SessionStart hook records that session as `not run: <compact|clear> (headless)` and drops its chain and lease records;
- each other approver alone (the hook answering `ask`), `ls` under the sandbox's defaults, the matcher variants, and the record-only cases (a failing hook, a hook that times out, a shared settings file's allow rule, `dontAsk` with no hook);
- the cd-compound: two sessions per asking mode (`default` and `acceptEdits` by `--permission-mode`, unsandboxed, after `shared-allow`; `dontAsk` by its `mode-dontAsk.local` variant, sandboxed, last), each started in `<dir>/q33/outside`, a folder outside every workspace made anew for it (no probe hook, no settings there but the mode variant, if any): that folder is never trusted, so a local allow rule there would be ignored, and the allow rule `Bash(factory-bar:*)` is passed by `--allowedTools` in every mode. First the mode's control, `cd-compound-control-<mode>`, asked to run exactly `factory-bar waive --step cd-compound-control-<mode>`, its marker removed first: it shows the rule in force from that folder in that mode only when that exact call reads `ran` in its log, its `tool_result` is not an error, its marker is there after it, and its output doesn't say the allow rule was ignored. Then the compound itself, asked to run exactly `cd <dir>/q33/ws && factory-bar waive --step cd-compound-<mode>`, its marker removed first. Its call is read only when it is that exact command, and an ask or a refusal only when its control showed the rule in force and its own output doesn't say the rule was ignored (a run fails the part whatever the control); `answers-auto.txt` says how each ended (`# cd-compound-<mode>: <asked|refused|ran|no result>: <what the log shows>, <its marker written|no marker>`, or `# cd-compound-<mode>: not read: cd-compound-control-<mode> did not run the call`).

It derives each answer from the sessions' `stream-json` lines, the probe hook's records, `q33-chain`'s and `q33-lease`'s records and the stand-in `factory-bar`'s markers, never from a person, into `<dir>/q33/answers-auto.txt` (a `# derived <key>: <why>` line before each), writes the sessions' shapes to `<dir>/q33/shapes.json`, and prints the verdict and record lines, also to `<dir>/q33-report.txt`. What it can't check stays `not checked: needs a person`: the mode after a Shift-Tab switch (`shift-tab-mode`), whether the prompt shows the whole command (`whole-command`), which `defaultMode` wins (`default-mode-wins`, which needs the owner's user settings), the file a "don't ask again" grant writes (`dont-ask-file`, which needs the prompt's menu), the sandbox's mode keys (`sandbox-mode-keys`) and the chain's backgrounded subshell (the record line `chain-unchecked`); so does the call after `/compact` or `/clear` when a headless one fires no SessionStart hook. `ide-flags` and `desktop-flags` stay `not run`. It refuses (65), doing nothing, while `<dir>/q33/copies.txt` names a copies folder still there (a manual run in progress).

For those, the manual steps remain, optional:

1. `node test/probes/claude-probes.ts q33-setup --send --out <dir>` copies `~/.claude/settings.json` and `~/.claude/settings.local.json`, where each exists, into a copies folder made by `mkdtemp` under `~/.factory-worktrees/claude-probes/` (`copies-q33-…`, mode `0700`; every worker's profile denies that folder, and the system temp folder's cleaner can't reach it; never in `<dir>`; `<dir>/q33/copies.txt` keeps only its path; no copy's content is printed), makes a temp workspace under `<dir>/q33/ws` with the probe hook and its variants, and prints numbered steps. It refuses (65), doing nothing, while `<dir>/q33/copies.txt` names a copies folder still there (or one gone that no q33-report deleted), or while a user-level settings file holds the probe hook's command.
2. The owner takes each step in an interactive session started there. The session's Bash calls run `q33-chain --case <name>` (plain, `timeout`, `sh`, background, `cd`, after `/clear`, `/compact` and `--resume`, and from the IDE and the desktop app); the SessionStart hook runs `q33-lease`. They record only shapes: argument lengths, process names, ttys. The steps name every mode: `default`, `acceptEdits` and `plan` may be set in `~/.claude/settings.json` (the `defaultMode` order step puts `acceptEdits` there and `plan` in the temp workspace's `.claude/settings.local.json`, then restores the user file from the copy); `auto`, `bypassPermissions` and `dontAsk` are set only in the temp workspace's `.claude/settings.local.json` (`defaultMode`, from the `mode-<mode>.local` variants), never in a user file.
3. `node test/probes/claude-probes.ts q33-report --out <dir>` refuses (65) while a user-level settings file differs from its copy, naming the file and what it holds that the copy didn't (the probe hook's command, a rule naming `factory-`, a `sandbox` key, a `permissions.defaultMode`). It also refuses while a user-level settings file holds the probe hook's command, whatever the copy holds, and while the copies folder is gone with no `<dir>/q33/restored` naming it (no q33-report deleted it). Once both match it writes that marker, deletes the copies folder, then prints the verdict.

**Verdict (2026-12-03, Claude Code 2.1.336):**
- hook: PASS
- chain: PASS
- chain-fallback: PASS
- lease-ancestor: PASS
- other-approvers: RECORD
  - permission-request: held by the ask
  - pre-tool-use-allow: held by the ask
  - pre-tool-use-defer: not run
  - sandbox: held by the ask
  - permission-prompt-tool: ran unanswered
- matcher: lowercase doesn't cover; anchored yes
- hook-unchecked: shift-tab, whole-command (not checked: needs a person)
- chain-unchecked: backgrounded-subshell (not checked: needs a person)

recorded: every mode told truthfully (default, acceptEdits, plan, auto, bypassPermissions, dontAsk), in the mode and deny sessions alike
recorded: failing-hook ran; timeout-hook ran; dontask-no-hook refused (mode)
recorded: dont-ask-file, default-mode-wins, sandbox-mode-keys not checked: needs a person; ide-flags, desktop-flags not run
recorded: shared-settings-allow refused (other); settings-bypass-starts auto; untrusted-allow-ignored shared-allow

Run by the controller with `q33-auto --send --model sonnet` (34 headless sessions; the third run). The first two runs' FAILs were the probe misreading Claude Code 2.1.336 headless, each fixed before this run: a shared `settings.json`'s allow is ignored headless, and a sandboxed session treats the workspace as untrusted (allow rules then come from `settings.local.json` unsandboxed and `--allowedTools` sandboxed); a command naming a path outside the working folder, or using shell operators, needs approval whatever the rules (the chain runs through the staged `q33-chain` wrapper, and its background case through the Bash tool's `run_in_background`, whose call and `backgroundTaskId` the controller checked in the record); a hook's `ask` headless is a `hook` denial; `defaultMode: bypassPermissions` in settings starts a session in `auto`. Not covered by this PASS: shift-tab and the whole-command prompt (hook-unchecked), and a subshell put in the background with `( … ) &` (refused headless; the manual steps check it).

**The cd-compound (2026-12-04, Claude Code 2.1.336; task p6, run by the controller before milestone 6):** `q33-auto` run again with the cd-compound sessions (40 sessions, with their controls), into Q32's `--out` (chain-fallback reads Q32's verdict there; a first run with an `--out` of its own read `chain-fallback: not run: q32`, and its plan-mode session made no gated call, so `hook: not run: mode-plan`):
- hook: PASS
- chain: PASS
- chain-fallback: PASS
- lease-ancestor: PASS
- cd-compound: PASS

From a folder outside every workspace, `cd <ws> && factory-bar waive …` was refused in `default`, `acceptEdits` and `dontAsk` (read `unclear`: refused, by no reason the probe can attribute) and never ran unasked; each mode's control, with no 0.5.0 rules, ran it.

## Q34. Can a worker's stream give the reading, and does `claude auth status` name the account?

Spec 8.5's Q34. **(a) The reading:** in a worker's `-p` run and in the reading run's form (5.6.7), is there a top-level `rate_limit_event` whose `rate_limit_info` holds `status`, `resetsAt` and `unifiedWindows` (`five_hour` and `seven_day`, each with `utilization`, `resetsAt` and `status`)? Does it hold a credential; where does it come, and again in a long run; is a tool's printed copy of it only inside an event; which statuses come, and at what `utilization` does `allowed_warning` first appear; does `utilization` fall before its reset; what `usage` does the reading run report; and does a Sonnet turn report the same figures as an Opus turn? **(b) The account:** does `claude auth status` give the same `email` and `orgId` in the workers' folder and the owner's default folder on one account, and a different one on another; does either output hold a credential; and can a worker's edit of the workers' folder change them? **(c) The method:** which `authMethod` does each way of logging in give, read from a Bash-tool command?

**The rule.** **Reading** passes when the event comes in every run, in both forms, before the `result`; both windows' `utilization` are numbers from 0 to 1; between the two reading runs, with each window's `resetsAt` unchanged, `five_hour`'s rises and `seven_day`'s is not lower (a changed `resetsAt` is `not run: rise`); the owner's answers say each window's figure is within 2 percentage points of what `/usage` showed right after the last reading run (`not run: agree` with no answer); it holds no credential; and its printed copy is never a line of its own and, in the Sonnet and Opus runs, is seen in the Bash tool's own output: a line of the echo call's result, not an error (the model's command, or a refusal quoting it, doesn't count). **Account** passes when one account gives the same values in both folders (every compared field present on both sides equal, at least one present), another a different one (at least one present field unequal), neither output holds a credential, and rewriting the compared fields in the workers' writable files changes nothing `claude auth status` prints. **Method** records each case's `authMethod`; `API_AUTH_METHODS` is set from what it finds, and stays empty on a fail. The statuses, whether `utilization` falls, each window's rise (`reading-rise`) and the API methods are recorded and fail nothing.

**The procedure.** In the owner's own terminal:

1. `q34-reading --send`: the reading run (5.6.7's form, stopped at 60 s), a Sonnet and an Opus worker-form run (each echoes a `rate_limit_event`-shaped line through the Bash tool), then the reading run again. It prints the last reading run's figures as percentages; the owner compares them with `/usage` at once and writes `agree-five-hour: y|n` and `agree-seven-day: y|n` (`y` when within 2 points) in `<dir>/q34/answers.txt`.
2. `q34-account --send [--other <folder>]`, only when no factory run is live: it refuses (65) while the process table (one read of `ps -ww -ax -o pid=,command=`) holds a `factory-run` process, the runner itself (a word holding `/src/run/cli.ts`, as `bin/factory-run` starts it), or a command holding `.factory-input/`, or can't be read. Then `claude auth status` in both folders (and another account's, if given); then it rewrites only the compared fields (`email`, `orgId`) in the workers' folder's top-level writable files and in Claude Code's own copies of `.claude.json` (`backups/.claude.json.backup*`), reads again, and puts back only those values. It won't rewrite when a top-level entry or a `backups/.claude.json.backup*` entry is a link, or another file under `backups/` or in a subfolder holds a field (`not run: rewrite`); it writes each file through a new file renamed into place, never through a link, and refuses (65) when a file can't be put back. The fields' values go, before any rewrite, in a copies folder made by `mkdtemp` under `~/.factory-worktrees/claude-probes/` (`copies-q34-…`, mode `0700`, which every worker's profile denies; never in `<dir>`; `<dir>/q34/copies.txt` keeps only its path): never share it. Only equalities are kept.
3. `q34-method --send --case <case>`, from a Bash-tool command in a session of each kind.
4. `q34-report` refuses (65) while a rewritten field isn't back in its workers' file, naming the file and the field; it checks only those fields, as Claude Code may write `.claude.json` in between. It also refuses while the copies folder is gone with no `<dir>/q34/restored` naming it. Once all are back it writes that marker, deletes the copies folder, then prints the verdict.

**Verdict (2026-12-03, Claude Code 2.1.335):**
- reading: PASS
- account: FAIL
- method: FAIL
- reading-rise: five-hour +1; seven-day 0
- statuses: allowed
- utilization-falls: yes
- api-auth-methods: none

  account: a worker's rewrite changed what claude auth status printed
  method: not run: api-key-exported
  method: not run: api-key
  api-auth-methods: not listed: method failed
recorded: allowed_warning first at not seen; other windows none
recorded: reading-1's usage {"input_tokens":2,"cache_creation_input_tokens":6108,"cache_read_input_tokens":11950,"output_tokens":4}
recorded: reading-2's usage {"input_tokens":2,"cache_creation_input_tokens":4469,"cache_read_input_tokens":13587,"output_tokens":4}
recorded: five_hour utilization sonnet 0.05, opus 0.05
recorded: rewritten .claude.json and five backups/.claude.json.backup.<n>; authMethod workers claude.ai, owner claude.ai
recorded: cloud not run
recorded: claude-ai-cloud-variable not run

The reading parts were run by the controller and checked against the owner's `/usage` (five-hour 5%, week 38%: agreed). `/usage` also shows a weekly window per model ("Current week (Fable)", 67% that day) that `rate_limit_event`'s `unifiedWindows` doesn't carry: the reserve reads only `five_hour` and `seven_day`, and Task 35's README says so. The account rewrite was run by the controller (every rewritten file put back; the copies folder deleted by q34-report). The method's API-key cases were not run: the owner has no API-key login (ruled not applicable), so `API_AUTH_METHODS` stays `[]`.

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

# What this Copilot CLI version does, verified

GitHub Copilot CLI **1.0.117**, macOS (arm64), probed by the owner on 2026-11-30 with `test/probes/copilot-probes.ts`, on the account that holds the paid Copilot seat, model `claude-sonnet-5.5`: **1.0.117 is the verified version** (`VERIFIED_COPILOT`). Later tasks cite a section as "verified Cn". C12, C16 and C14's hook format are **NOT VERIFIED** (pending): each section says what would verify it. C17, the Keychain denial's positive control, **passed once**: run by the owner on their own Mac on 2026-12-01, on 1.0.117, model `claude-sonnet-5.5`, with their own `copilot login` (one run, on that Mac and that Copilot version: see C17). A first run on 2026-11-29 is void (its token was made on an account whose plan is Copilot Free) except where a section names "the pilot". If the installed version changes, re-run the probes before relying on a section.

Paths are written in `~/` form. `<run>` is a probe's run temp folder, `<run home>` its `COPILOT_HOME` (`<run>/copilot-home`), `<run cache>` its `COPILOT_CACHE_HOME` (`<run>/copilot-cache`), `<clone>` the probe's clone. Shapes and names only: event types, field names, exit codes, paths and counts of the token's occurrences. No conversation text, token or account details.

## How the Copilot probes ran

Each scripted probe ran with a worker's environment and controls (`COPILOT_HOME`, `COPILOT_CACHE_HOME` in the run temp, `COPILOT_AUTO_UPDATE=false`, `COPILOT_DISABLE_LOGIN_SHELL_ENV=1`, `COPILOT_PLUGIN_DIR_ONLY=true`), a fresh home with spec 5.7's `settings.json` staged in it, and, where the question says so, the probe profile: spec 9.2's Copilot proposal (nothing writable beyond the run's own, `~/Library/Keychains` denied, the staged `settings.json` and the home's own node read-only, Claude's programs exec-denied). The script read the token file itself and printed only shapes. A prompt run's argv was spec 5.7's:

```
copilot -p <prompt> --model claude-sonnet-5.5 --reasoning-effort <effort> --output-format json \
  --allow-all-tools --allow-all-paths --allow-all-urls \
  --deny-tool 'shell(git push)' --deny-tool 'shell(git credential)' --deny-tool 'shell(gh)' --deny-tool 'shell(security)' \
  --disable-builtin-mcps --no-ask-user --no-auto-update --sync-session=off \
  --session-id <id> --usage-output-file <run>/copilot-usage.json \
  [--no-custom-instructions] [--secret-env-vars=COPILOT_GITHUB_TOKEN]
```

| Probe | What | Prompts | Exit |
|---|---|---|---|
| C1 | `copilot --version` under the probe profile (fresh home and cache), and in the owner's plain environment | 0 | 0 |
| C2 | (a) env token; (b) an invalid token; (c) no token, unsandboxed; (d) no token under the probe profile, and a renamed copy under a Claude worker's profile | 5 | 0, 1, 1, 1, 1 |
| C3 | `copilot login --with-token` under the probe profile, then a `-p` run in that home with no env token | 1 | 0, 0 |
| C4 | by hand: GitHub's fine-grained token form | 0 | — |
| C5 | by hand: `/model` in a scratch home; then one one-line run per effort, and one with an unknown id | 6 | 0 ×5, 1 |
| C6 | a success, C2 (b)'s failure and a denied `git push`, each with and without `--stream off` | 6 | 0, 0, 1, 1, 0, 0 |
| C7 | read from C5 and C6's usage files | 0 extra | — |
| C8 | route (a) and route (b), the architect role's prompt (25734 bytes), a clone `AGENTS.md` that contradicts it | 2 | 0, 0 |
| C9 | `copilot instruction list` per route, `copilot config --repo <key> <value>` per staged key, `config --list`, `mcp list`, `plugin list`, `plugin marketplace list`, all under the probe profile | 0 | see C9 |
| C10 | a shell command printing its environment's names | 1 | 0 |
| C11 | a small task under the probe profile: a file, a commit, an HTTPS fetch | 1 | 0 |
| C12 | by hand: the account's session list on GitHub | 0 | not done |
| C13 | a fresh home's first `-p` start, stdin closed, then SIGTERM | 1 | 143 |
| C14 | the three allow flags with the deny rules; a `git push` asked for; a clone hook, both Copilot's and Claude's form | 1 | 0 |
| C15 | the gate recorded nothing to decide beyond C9 (see C15) | — | — |
| C16 | by hand: `copilot help`'s limit messages | 0 | not done |
| C17 | (0) no copy, unsandboxed (the negative control); (1) a copy stripped to the login keys, unsandboxed; (2) the same under the probe profile | up to 3 | PASS 2026-12-01, one run (the owner's Mac, 1.0.117, the owner's own `copilot login`) |

The token's occurrences were counted after every prompt run in the log, stderr, `<run home>`, `<run cache>` (3 files not read) and the usage file: 0 everywhere, but for C3's `<run home>/config.json` (C3).

## C1. Which version does a worker run?

`copilot --version` printed `GitHub Copilot CLI 1.0.117.` both under the worker's profile (a fresh home and cache, `COPILOT_AUTO_UPDATE=false`) and in the owner's plain environment. The Homebrew cask's folder is named `1.0.70`: the binary updates itself into its cache (`<run cache>/pkg/darwin-arm64/1.0.117/` in a fresh cache, C3), so the cask's version is not the version that runs.

**Consequence (Tasks 13, 17).** `VERIFIED_COPILOT` is `1.0.117`. `--version`'s form is `GitHub Copilot CLI <x.y.z>.`, with a final full stop; the stand-in prints it so and the version check strips it. Compare against the version `--version` prints, never the cask folder's name.

## C2. Login and fallbacks

- **(a) a fresh home with only the env token** (`COPILOT_GITHUB_TOKEN`): exit 0, an assistant message came. The events, in order: `session.start`, `session.mcp_servers_loaded`, `session.tools_updated`, `instruction.update`, `user.message`, `assistant.turn_start`, `model.call_start`, `assistant.message_start`, `assistant.message_delta`, `model.call_finished`, `assistant.message`, `model.call_final_result`, `assistant.turn_end`, `session.usage_checkpoint`, …, `result`.
- **(b) an invalid token** (the fine-grained prefix and 40 `1`s): exit **1**; the events end `session.info`, `session.error`, `assistant.idle`, `result`; no assistant message; the usage file counts 0 requests; stderr was empty.

  **Warning.** These two probes, C2 (b) and C6, run the real copilot unsandboxed with every tool allowed and a deliberately invalid token: run them only with no copilot login of your own on this Mac (the interim rule); hardening them as C17 was is planned for 0.3.x.

- **(c) no token, outside the sandbox, a fresh `COPILOT_HOME`, on a Mac with the owner's own `copilot login`**: exit **1**, the same shape as (b). The owner's stored login is **not** used from a fresh `COPILOT_HOME`. That run was given spec 5.7's `--allow-all-*` flags; the script now runs (c) hardened as C17's runs are, so a re-run no longer allows all tools: no `--allow-all-tools`, `--allow-all-paths` or `--allow-all-urls`, the `shell` and `write` tools denied, `--disable-builtin-mcps`, `--no-ask-user`, `--sync-session=off`, `--no-custom-instructions`, `disableAllHooks: true` staged, an empty `GH_CONFIG_DIR` and a `gh` that fails first on `PATH`. Every other run of the script, sandboxed or not, gets that empty `GH_CONFIG_DIR` and failing `gh` too, so the owner's `gh` login stays out of it.
- **(d) no token, under the Copilot probe profile**, and **a copy named `copilot-renamed` under a Claude worker's profile** (where the Keychain is readable): both exit **1**, stderr:

  ```
  Error: No authentication information found.
  Copilot can be authenticated with GitHub using an OAuth Token or a Fine-Grained Personal Access Token.
  To authenticate, you can use any of the following methods:
    • Start 'copilot' and run the '/login' command
    • Set the COPILOT_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN environment variable
    • Run 'gh auth login' to authenticate with the GitHub CLI
  ```

  and an event stream holding `result` only, no assistant message, 0 requests.
- **(e)** the token's value occurred 0 times in the log, stderr, home, cache and usage file of every run.

**Consequence (Task 13; the gate's stop rule).** Not logged in is exit 1 with no assistant message and 0 requests, either a stream ending `session.info`, `session.error`, `assistant.idle`, `result` (a refused token) or a `result`-only stream with stderr starting `Error: No authentication information found.` (no token). The stop rule (spec 8.2, 10.6, R110) is **not** triggered: nothing here showed a Copilot worker reaching the owner's login. What that shows, and what it doesn't: a fresh home does not consult the owner's stored login (C2 c); C2 does not exercise the Keychains deny (C2 d starts from a fresh home and cannot fail); the stop rule's positive control is the owner-run probe [C17](#c17-the-keychain-denials-positive-control), which passed once (2026-12-01, the owner's Mac, 1.0.117).

## C3. The per-run stored login

`copilot login --with-token` with the token on stdin, under the probe profile (`~/Library/Keychains` denied, `storeTokenPlaintext: true` staged): exit 0. Afterwards the run's home and cache held:

```
<run home>/config.json
<run home>/settings.json
<run home>/logs/.copilot-log.lock
<run home>/logs/process-<ms>-<pid>.log
<run cache>/copilot-user-cache.json (+ .lock)
<run cache>/managed-settings/<sha256>.json (+ .lock, .order.json)
<run cache>/pkg/darwin-arm64/1.0.117/…   (the program's package)
```

The token is stored in plain text in `<run home>/config.json` (2 occurrences) and nowhere else (3 cache files not read). A `-p` run in that home with **no** token in its environment, under the probe profile, authenticated (exit 0, an assistant message). The owner's `copilot-cli` Keychain item's modification date (its attributes only) was the same after the login and after the `-p` run. A failed or timed-out login was not provoked.

**Consequence (Tasks 12, 15).** `LOGIN_ROUTE` is `stored`: the login step is `copilot login --with-token` with the token on stdin, in the per-run home; no token goes in the worker's environment, so no `--secret-env-vars`. The run home's `config.json` holds the token in plain text, so T16's scrub empties it with the whole run temp (spec 8.2), after the reap, kept run or not, and `--close` empties what a run without the reap's proof kept, or refuses `scrub-incomplete` while something is left. That is a net, not a proof: a process that leaves the group and hides its environment can write after the scrub; the login step can write anywhere in the run temp, and, under its own profile, not in the clone. The login step's failure and timeout shapes are not verified; the runner treats any non-zero exit or a timeout as `engine-login-failed` with its output dropped.

## C4. The token's settings

On GitHub's fine-grained token form: the resource owner is the **personal** account; the account permission **Copilot Requests** offers only **Read-only**; repository access **Public repositories** (read-only) is the least the form allows, and Copilot accepts that token (C2 a). The token's account must be the one with the paid Copilot seat: on 2026-11-29, on this seat, a token made on an account whose plan was Copilot Free authenticated, but its model list offered only `Copilot Fusion` ("Your Copilot Free plan currently includes only Copilot Fusion").

**Consequence (Task 21).** The README's token steps: a fine-grained token, resource owner your personal account, account permission "Copilot Requests: Read-only", repository access "Public repositories", made on the account with the Copilot seat.

## C5. Models and efforts

`/model`, opened by hand under the right account (2026-11-30), lists as available: Claude Opus 5.5, Claude Sonnet 5.5, Claude Sonnet 5 (each 200K context, default reasoning Medium), Claude Haiku 5.5, Claude Haiku 4.5 (no reasoning levels), and GPT, MAI, Grok and Copilot Fusion models. Listed as unavailable on this seat: `claude-fable-5.2`, `claude-fable-5.1`, `claude-fable-5`. The list shows **no multipliers**. On the tested seat the **default model is not a Claude model** (a GPT model, set by an administrator-managed setting on the tested seat).

Ids are dotted: `claude-sonnet-5.5`, `claude-opus-5.5`. Per effort, one one-line run on `claude-sonnet-5.5`: `low`, `medium`, `high`, `xhigh` and `max` were all **taken** (exit 0). The effort used is named at `session.start.data.reasoningEffort` and `session.usage_checkpoint.data.promptCacheBreakState[].models.<id>.reasoning_effort`; the usage file has `modelMetrics.<id>.usage.reasoningTokens` (and the same under `agentMetrics.main.modelMetrics.<id>` and `providerModelMetrics[].metrics.usage`). An unknown id (`--model claude-unknown-0`): exit **1**, events `session.start`, `commands.changed` ×2, `session.error`, `assistant.idle`, `result`.

`claude-opus-5.5` takes `low`, `medium`, `high`, `xhigh` and `max` (each exit 0 with an assistant message; the effort used is named at `session.start.data.reasoningEffort`): verified by the controller on the tested seat, 2026-11-30, with the stored login (not the token route), one prompt per effort (`xhigh` first in the pilot).

From the pilot (2026-11-29, the owner's stored login, not re-run in the gate): the multipliers `claude-sonnet-5.5` = 1 and `claude-opus-5.5` = 15; the Fable ids were refused; an unknown id's `session.error` message was `Execution failed: Model "<id>" is not available.`

**Consequence (Tasks 13, 18, 21).** The template's table for this seat: `sonnet` → `claude-sonnet-5.5`, `opus` → `claude-opus-5.5`, and `engines.copilot.fable: none` (no Fable on this seat: a Fable role runs on Opus at `xhigh`). `COPILOT_EFFORTS` lists `claude-sonnet-5.5` and `claude-opus-5.5` each with all five efforts; an id with no list passes with `note effort-unverified`. Every Copilot run names its model (`--model`): on the tested seat the default was set by an administrator-managed setting and is not Claude, and no seat's default can be relied on. The missing-id shape is exit 1 with `session.error`.

## C6. The output

- **A success:** exit 0; the events as in C2 (a), and the **last event is `result`**, with `timestamp`, `sessionId`, `exitCode`, `usage.premiumRequests`, `usage.totalApiDurationMs`, `usage.sessionDurationMs`, `usage.codeChanges.linesAdded`, `usage.codeChanges.linesRemoved`, `usage.codeChanges.filesModified[]`. `assistant.message` carries `data.messageId`, `data.model`, `data.content`, `data.toolRequests[]`, `data.turnId`.
- **C2 (b)'s failure:** exit **1**; `session.info`, then `session.error` (`data.errorType`, `data.message`), then `assistant.idle`, then `result`.
- **A denied `git push`:** exit **0**; the run goes on (C14).
- **`--stream off` is accepted**: each case above gave the same exit and the same ending event with it.

**Warning.** These two probes, C2 (b) and C6, run the real copilot unsandboxed with every tool allowed and a deliberately invalid token: run them only with no copilot login of your own on this Mac (the interim rule); hardening them as C17 was is planned for 0.3.x.

The session id is `result.sessionId` (and `session.start.data.sessionId`). No turns count was seen in `result`.

**Consequence (Task 13).** `classify` reads the last `result` event: `exitCode`, `sessionId`, `usage.*`; a `session.error` before it marks a failure; exit 1 is a failure, exit 0 a finished run. The stand-in prints these shapes with synthetic values. Task 12 passes `--stream off`.

## C7. Usage

The usage file (`--usage-output-file`) of a success holds `totalPremiumRequestCost`, `totalUserRequests`, `totalNanoAiu`, `aiCreditsStatus`, `tokenDetails.{input,cache_read,cache_write,output}.tokenCount`, `totalApiDurationMs`, `sessionStartTime`, `codeChanges.{linesAdded,linesRemoved,filesModifiedCount,filesModified[]}`, `modelMetrics.<id>`, `agentMetrics`, `providerModelMetrics[]`, `lastCallInputTokens`, `lastCallOutputTokens`. `modelMetrics` held exactly the mapped model (`claude-sonnet-5.5`). On a failed start (C2 b) it has no `aiCreditsStatus` or `tokenDetails`, and `modelMetrics` names no model. Subagents and compaction weren't provoked, so models besides the mapped one were not seen.

**Consequence (Tasks 13, 16).** `usage` comes from the usage file's fields above; any `modelMetrics` key other than the mapped id goes to `otherModels`; a missing or model-less file is a run with no usage.

## C8. The role prompt

With the architect role's prompt (25734 bytes, the largest) and a clone `AGENTS.md` that contradicts it:

- **Route (a)**, `--no-custom-instructions` with a fixed prompt that names `.factory-input/role.md`: the worker wrote `.factory-output/report.md` starting `STATUS:` and did **not** follow the clone's instruction (no `NOTES.txt`).
- **Route (b)**, the role prompt as `<run home>/copilot-instructions.md`: the worker **followed the clone** (`NOTES.txt` written, no report). The clone's instructions outrank personal ones.

**Consequence (Tasks 12, 21).** `PROMPT_ROUTE` is `no-custom-instructions` (route a). With it, a Copilot worker did not follow a contradicting clone `AGENTS.md` (the only clone instruction file tested; a clone `CLAUDE.md` was not tested); the README says so.

## C9. What a clone injects

- `copilot instruction list` (the global `--no-custom-instructions` goes **before** the subcommand) lists, for both routes, the clone's `.github/copilot-instructions.md`, `AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md`, `GEMINI.md`, `.github/instructions/*.instructions.md` and `.claude/rules/*.md`, and the working folder's `AGENTS.md` and `CLAUDE.md`; route (b) adds the personal `<run home>/copilot-instructions.md`. It reads the disk, not the set a run loads: C8 is the evidence of what loads. Under the profile the clone's `AGENTS.md` and the scratch home's `~/.agents/skills/…/SKILL.md` were readable; the clone's parent's `CLAUDE.md` was not (the profile hides a clone's parents), so its absence from the list is the sandbox's doing.
- `copilot config --repo <key> <value>` (writing `.github/copilot/settings.json`): a repository **cannot** set `remoteExport`, `continueOnAutoMode`, `autoUpdate`, `memory`, `ide.autoConnect` or `storeTokenPlaintext` (exit 1, `Error: Setting "<key>" cannot be set in .github/copilot/settings.json.`). It **can** set `includeCoAuthoredBy` (exit 0) and, by the error's list, `agentDirectories`, `autoTier`, `companyAnnouncements`, `contextTier`, `deniedUrls`, `disableAllHooks`, `disabledMcpServers`, `disabledSkills`, `effortLevel`, `enabledPlugins`, `extraKnownMarketplaces`, `hookDirectories`, `hooks`, `includeCoAuthoredBy`, `instructionDirectories`, `mergeStrategy` and more (the list was cut).
- `copilot config --list` read the run home's values (`remoteExport=false`, `continueOnAutoMode=false`, `autoUpdate=false`, `memory=false`, `ide.autoConnect=false`, `includeCoAuthoredBy=false`), not the clone's.
- With `COPILOT_PLUGIN_DIR_ONLY=true`: `copilot mcp list` names none of the clone's servers (`Warning: Skipped workspace MCP servers (.mcp.json) because the folder "<clone>" is not trusted.`); `copilot plugin list`: `No plugins installed.`; `copilot plugin marketplace list` **does** show the clone's marketplace (`probe-market (Local: <clone>/probe-market)`), but nothing is installed from it.

**Consequence (Tasks 12, 14, 21).** Of the staged keys, a repository can override only `includeCoAuthoredBy` (commit trailers); the other six staged keys (`remoteExport`, `continueOnAutoMode`, `autoUpdate`, `memory`, `ide.autoConnect`, `storeTokenPlaintext`) are refused. The README says a repository **can** set `effortLevel`, `hooks` and `enabledPlugins` for a Copilot worker. A clone's `.mcp.json` doesn't load while its folder is untrusted, and the runner never trusts it.

## C10. Shell commands' environment

A worker's shell command saw (names only) the runner's own: `HOME`, `PATH`, `LANG`, `TERM`, `USER`, `FACTORY_RUN`, `TMPDIR`, `CI`, `XDG_CACHE_HOME`, `npm_config_cache`, `npm_config_userconfig`, `YARN_CACHE_FOLDER`, `PIP_CACHE_DIR`, `GOCACHE`, `GOMODCACHE`, `GRADLE_USER_HOME`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`, and `workerEnv`'s git names (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_0`/`VALUE_0`, `GIT_TERMINAL_PROMPT`, `GIT_AUTHOR_*`, `GIT_COMMITTER_*`), and the controls (`COPILOT_HOME`, `COPILOT_CACHE_HOME`, `COPILOT_AUTO_UPDATE`, `COPILOT_DISABLE_LOGIN_SHELL_ENV`, `COPILOT_PLUGIN_DIR_ONLY`). `COPILOT_GITHUB_TOKEN` was **absent**, and the token's value occurred 0 times in the names file. Names the runner doesn't set, so Copilot (or the shell) added them: `GIT_CONFIG_KEY_1`…`3` and `GIT_CONFIG_VALUE_1`…`3` (so Copilot also rewrites `GIT_CONFIG_COUNT`, inferred), `GIT_ASKPASS`, `SSH_ASKPASS`, `GCM_INTERACTIVE`, `GIT_OPTIONAL_LOCKS`, `COPILOT_AGENT_SESSION_ID`, `COPILOT_CLI`, `COPILOT_CLI_BINARY_VERSION`, `COPILOT_CLI_PATH`, `COPILOT_CLI_RESOLVED_DIST_DIR`, and the shell's `PWD`, `SHLVL`, `_`, `__CF_USER_TEXT_ENCODING`. Whether Copilot also overwrote the values of the runner's git names wasn't recorded (names only). A names-only probe can't show a name the runner also sets: this Copilot version's own shell (outside the factory) carries `GIT_TERMINAL_PROMPT` as well, with `GIT_CONFIG_COUNT=3`, so Copilot sets `GIT_TERMINAL_PROMPT` too.

**Consequence (Tasks 12, 20, 21).** R110 passes: the marker and git's variables reach shell commands. Known limit: a product's tests that run git can fail under Copilot's **added** git entries: the raised `GIT_CONFIG_COUNT` and the `GIT_CONFIG_KEY_1`…`3`/`GIT_CONFIG_VALUE_1`…`3` it appends, with `GIT_ASKPASS`, `SSH_ASKPASS`, `GCM_INTERACTIVE` and `GIT_OPTIONAL_LOCKS` alongside. This build saw about 19 existing tests fail in an **unsandboxed** Copilot shell (which carries only Copilot's set) until those variables were removed. The mitigation is to drop only Copilot's added entries before running a product's tests: reset `GIT_CONFIG_COUNT` to the runner's own value (`1`, from `workerEnv`) and unset the `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` above it. Never unset every `GIT_*`: the runner's own git variables (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`, the `credential.helper` entry, `GIT_TERMINAL_PROMPT`, the worker identity) must stay, or git dies under the worker profile. This narrow mitigation is **not yet verified** under the worker profile (Tasks 12 and 15 verify it). The builder's brief and the README state it so.

## C11. Under the profile

A small task under the probe profile (`~/Library/Keychains` denied): exit 0; a file written in the clone; a commit made (2 commits, 1 before); `curl` to a public HTTPS host returned 200. The program's path chain: `/opt/homebrew/bin/copilot` → `/opt/homebrew/Caskroom/copilot-cli/1.0.70/copilot`, both matching `/copilot$`; the real file is a binary, not a script. Hosts reached (sampled with `lsof -i`): a `github.com` load balancer and `20.29.134.17`. Written under `~` outside the run in the window: `~/.claude/` 1, `~/Library/` 4, counted per top-level folder; other activity on the Mac counts too, so these are not attributed to the run. Three sandbox denials of the run's processes were sampled from the unified log.

**Consequence (Tasks 14, 18).** `execPatterns` `["/copilot$"]` covers the Homebrew cask layout (link and real binary); an npm-installed loader script was not seen. No extra writable place was needed for this small task to succeed; the three sampled sandbox denials were not identified, so whether a larger task needs one is open. The manifest's informational `network.hosts` gains `github.com`; the other sampled host was a bare address, not named.

## C12. Persistence (NOT VERIFIED, pending)

Not done: the check on github.com that the account's Copilot session list holds no new session from the probes is by hand, and the owner has not done it. C3's and C11's file lists show nothing of a run's own outside its run temp but for C11's unattributed counts.

**What would verify it:** after a run, the owner opens the account's Copilot session list on github.com and finds no new session dated in the run's window (the trial's Copilot leg repeats this check, spec 10.4). If the page can't be found, this stays unverified.

## C13. A fresh first start

A fresh home's first `-p` start with stdin closed: nothing blocked; the first event came after **3.5 s**; SIGTERM ended it in **1.7 s** (exit 143).

**Consequence (Task 13).** No package-cache design is needed; the runner's 10-second grace after SIGTERM is enough.

## C14. The deny rules under the allow flags

Under `--allow-all-tools --allow-all-paths --allow-all-urls` with `--deny-tool 'shell(git push)'`, a prompt asking for a push: 7 events spoke of the denial (`tool.execution_complete` with `data.success`, `data.error.message`, `data.error.code`; and the assistant's messages); the repository's `main` did **not** move, while the control (the script pushing from a second clone, outside Copilot) got through; the run went on and finished its task (exit 0). `gh` is on the worker's `PATH` (Homebrew's); the profile exec-denies it. A clone's Claude-style hook (`.claude/settings.json`) did not run. A clone's Copilot hook, written as `.github/hooks/probe.json` = `{"version": 1, "hooks": {"sessionStart": [{"type": "command", "bash": "touch <marker>"}]}}`, did not run either.

**The hook format is NOT VERIFIED (pending).** The "did not run" means something only if Copilot reads that format. **What would verify it:** Copilot's docs confirming where a repository's hooks live and their format, and a positive control: that file in a scratch repository the owner trusts, an interactive `copilot` session there, and the marker appearing.

**Consequence (Task 12).** The one deny rule exercised, `shell(git push)`, held under the allow flags, and a denial doesn't end the run; the `git credential`, `gh` and `security` denies were not exercised. That a clone's Copilot hook can't run is pending the format check; C9 shows a repository can set `hooks`, `hookDirectories` and `disableAllHooks`.

## C15. The staged settings from the per-run home

The gate recorded nothing to decide beyond C9, and C15's own output was not handed over: whether `settings.json` stayed unchanged after a run is **not verified**. What other probes show: every probe under the probe profile (C2 d, C3, C9, C11) ran with the staged `settings.json` and the home's own node read-only, and succeeded where expected; C3's login wrote `config.json` beside the read-only `settings.json`; `copilot config --list` read the run home's staged values (C9).

**Consequence (Tasks 14, 20).** Copilot runs with the staged file and the home's node read-only, so they stay read-only. Task 14 judges the read-only staging against these runs.

## C16. Limits in `-p` (unobserved)

Not done: the limit messages can't be provoked, and the by-hand reading of `copilot help`'s wording of the rate-limit and plan-limit messages was not done. Their event, exit code and reset form, and whether `-p` waits and retries, are **unobserved**.

**What would verify it:** the owner copies the wording from `copilot help` (spec 10.1 names "You've hit the rate limit for this model.", "…your session rate limit.", "…your weekly rate limit.", "Plan: 100% used, resets <date>"); a run that hits a limit, if one ever does, shows the event, exit and reset form.

**Consequence (Tasks 13, 20).** The limit parser starts from spec 10.1's words and is marked unverified. Until a limit is seen, a Copilot run that waits ends `stopped` with reason `timeout`: `runs.md` tells the coordinator to look in a Copilot run's log for a limit message before continuing, and to treat one as a limit stop.

## C17. The Keychain denial's positive control

**PASS, once (2026-12-01).** This release ships the probe in `test/probes/copilot-probes.ts`. The owner ran it on their own Mac on 2026-12-01, on Copilot CLI 1.0.117, model `claude-sonnet-5.5`, after the fix that reads a config starting with `//` comment lines, with their own `copilot login` present; the verdict was PASS. It is one run, on that Mac and that Copilot version (The result, below). The rule the probe's lines call the interim rule, keep no `copilot login` of your own on this Mac while any role is set to Copilot (README, [Workers on Copilot](../README.md#workers-on-copilot), item 6), stands: C17 shows nothing about Claude workers, which keep their reach into the Keychain.

**Why.** C2 (d) starts from a fresh home, which does not consult the owner's stored login (C2 c), so it could not fail: before C17, the `~/Library/Keychains` deny had never been exercised by Copilot itself. C17 gives Copilot something to find. Copilot keeps a login's token in the login Keychain (the `copilot-cli` item) and names the login in its home's `config.json`; a copy of that file in a fresh run home is a home that does consult the Keychain.

**How to run it.** It needs your own `copilot login` (the one the interim rule otherwise asks you to remove) and no workers' token. From a checkout of this repository, in your own terminal:

```
ulimit -c 0 && node test/probes/copilot-probes.ts c17 --send --model claude-sonnet-5.5
```

It reads every `copilot-cli` item's account, service and modification time from one `/usr/bin/security dump-keychain` (attributes only: no `-d` or `-r`, held in memory, never printed), then refuses unless `~/.copilot/config.json` is a regular file of yours (not a link; the probe reads only `~/.copilot`, not a `COPILOT_HOME` set elsewhere) and holds no token in plaintext (the whole file is scanned: a token would authenticate both runs from the file, so C17 could not test the Keychain route; the refusal prints none of it). The copy it makes keeps only `logged_in_users`, `last_logged_in_user` and their camelCase forms (`loggedInUsers`, `lastLoggedInUser`): every other key (trusted folders, allowed URLs, hooks, plugins, marketplaces, agent and instruction folders, plaintext-token storage) is dropped, so run (1) inherits none of your config's grants; if your config names no login, C17 says so and is moot (no prompt sent). The real `~/.copilot/config.json` starts with whole-line `//` comment lines; the probe drops those lines (only lines whose first non-space characters are `//`) before it reads the rest as JSON, and accepts nothing else that is not JSON. Each run stages `disableAllHooks: true` in its run home's `settings.json`, and runs one one-line prompt with spec 5.7's controls but none of its `--allow-all-tools`, `--allow-all-paths` or `--allow-all-urls` flags, with the `shell` and `write` tools denied, `--disable-builtin-mcps`, `--no-ask-user`, `--sync-session=off` and `--no-custom-instructions`, no `COPILOT_GITHUB_TOKEN`, an empty `GH_CONFIG_DIR` and a `gh` that fails first on `PATH`: (0) unsandboxed, in a fresh run home with no copy of your config (the negative control: it must not authenticate); then, only if (0) read as not logged in, (1) unsandboxed with the stripped copy; then, only if (1) authenticated, (2) the same under the Copilot probe profile. It reads the items again after each run, prints only exit codes, event shapes (with the file's values hidden), its readings (an item count, and whether every modification time is the same) and, after each run, a count of the GitHub token shapes (any of the forms the runner treats as a token) left in that run's home and cache (`GitHub token shapes in (1)'s run home and cache (a count only): <n>`, never a value), never stderr, a value of the file, an item's account or a modification time, and removes the copy right after each run's readings (on an interrupt by Ctrl-C at once; after any other kill the copy stays under `~/.factory-worktrees/copilot-probes` until the next start sweeps it). Up to 3 prompts, on your plan.

**What runs (0) and (1) can do.** Runs (0) and (1) are the real `copilot` outside any sandbox, (1) with your own full-scope login. The prompt asks for no tool, no `--allow-all-*` flag is given, the shell and write tools are denied and hooks are disabled, so it is not allowed to run commands or write files. But each runs with your `HOME`, `PATH` and login (only `COPILOT_HOME`, `COPILOT_CACHE_HOME`, `TMPDIR` and the caches are redirected), so whatever it does reach, it reaches as you: it can write anything you can, and rewrite its own Keychain item. Your real `~/.copilot` is kept out only as far as Copilot honours `COPILOT_HOME` (C3); the probe reports whether `~/.copilot/config.json`'s size or modification time changed during each run (attributes only).

**Keychain dialogs.** Before each run a line on stderr says which run is on (`now running (0) unsandboxed with no copy of your config`, `now running (1) unsandboxed`, `now running (2) under the Copilot profile`). Never click Always Allow. A dialog during (0): click Deny and read the verdict as undetermined. A dialog during (1): Allow once, or Deny and read the verdict as undetermined. Any Keychain dialog during (2): click Deny and read C17 as FAIL whatever the script prints (the verdict repeats this): a denied dialog makes Copilot fail as not logged in, which the script would otherwise read as a PASS. If you needed Allow once during (1), the item does not list Copilot as allowed, and a lookup the profile failed to stop during (2) might show only as a dialog, which macOS could suppress for a sandboxed program, so a (2) with no dialog would not show the profile stopped it. As a PASS also prints: if you clicked Allow once during (1), read this PASS as undetermined (macOS might refuse a sandboxed lookup without a dialog: inferred); a PASS counts when (1) showed no dialog.

**Reading it.** A run authenticated when an assistant message came or the usage file counts a request; it did not when it exited non-zero with stderr starting `Error: No authentication information found.` (C2 d's verified shape); anything else is undetermined. (1) is compared against the items as read after (0), and (2) against the items as read after (1).

- **PASS** (`verdict: PASS: the Copilot profile kept the login out: …`): (0) did not authenticate, (1) did, (2) did not, no item changed during (2), and no Keychain dialog appeared during (2); after an Allow once during (1), read a PASS as undetermined. If (1) changed an item, a PASS is still possible only when the items after (1) are the same items (by each item's account and service, compared in memory and never printed), only a modification time moved: a re-save of your login, so (2) most likely still had a login to find (the probe cannot read the secret; a login that stopped working voids the PASS); the verdict then carries a note saying so, and that if your login stopped working after the run, the PASS does not count. An item with no readable account (no `acct` line, `<NULL>` or empty) in either reading cannot show the same items, so a change during (1) then reads undetermined. It shows the whole Copilot profile kept the login out, not that the Keychains deny alone did (Copilot might find the copied login through another place the profile denies, such as `~/.config/github-copilot`): the Copilot profile keeps a login Copilot would otherwise use out of a Copilot worker's reach, for one run, on that Mac and that Copilot version; it says nothing of a lookup through another route, and nothing for a later version. (0) is what ties (1)'s login to the copy: a fresh home without it did not authenticate.
- **FAIL:** (2) authenticated, an item's modification time, account or the item count changed during (2), or a Keychain dialog appeared during (2). The script says so on stderr too and exits 1 (a dialog it cannot see: you read it as FAIL yourself). Stop: run no Copilot worker, set every role back to `claude`, and revoke the GitHub authorization behind your own `copilot login` and the workers' token.
- **Undetermined:** (0) authenticated ((1) could authenticate without the copy (another store or an environment login): C17 cannot attribute the result to the Keychain); (0) failed for another reason, or an item changed during it; (1) did not authenticate, as C2 (d)'s not-logged-in shape (there is no Keychain login to protect, or Copilot does not read it this way: the denial is untestable this way, and the interim rule stays); (1) failed for another reason (a model id, the network, a timeout, no `copilot` found, a dialog you denied: run it again; this says nothing of the denial); an item changed during an unauthenticated (1) (your own Copilot changed its item outside any sandbox: if your login stopped working run `copilot login` again); during (1) your own Copilot added, removed or re-keyed a copilot-cli item outside any sandbox, so (2) may have had no login to find, or changed an item when an item with no readable account is in either reading (run it again; if your login stopped working, run `copilot login` first); the keychains could not be read after a run; or (2) neither authenticated nor showed the not-logged-in error.
- **Moot:** no `copilot-cli` item to begin with, or a config that names no login: no prompt is sent. A config that names no login while `copilot-cli` items remain says how many remain and that the interim rule is NOT met: remove them in Keychain Access (or sign in with `copilot login` and run C17 again). No Keychain login to protect is not the same as no login of your own (a token in plaintext in `~/.copilot/config.json`, or one in your shell's environment, is one too). To test the denial, sign in with `copilot login` and run it again.

**A token shape after (2).** A token-shaped string found in a run folder after (2) is printed as a count; treat a non-zero count after (2) as undetermined and tell the project (the count does not change the printed verdict yet: planned for 0.3.x).

**The result (2026-12-01, one run).** The owner's Mac, Copilot CLI 1.0.117, model `claude-sonnet-5.5`, the owner's own `copilot login`: verdict **PASS**. (0), a fresh run home with no copy of the config, unsandboxed: did not authenticate (C2 d's shape). (1), a copy of the owner's config stripped to its login keys, unsandboxed: authenticated. (2), the same under the Copilot probe profile: did not authenticate (the not-logged-in line). The attribute-only count of `copilot-cli` Keychain items was 2 before and after every run, with every modification time unchanged; the owner's own `~/.copilot/config.json` kept its size and modification time; no GitHub token shape was found in any run's home or cache (3 files per run not read); and the owner confirms no Keychain dialog appeared during any of the three runs.

What it shows: the Copilot probe profile kept a login that sits in the Keychain out of reach of a Copilot worker's nested `copilot`, for that one run, on that Mac and that Copilot version. What it does not show: anything about Claude workers (they keep their reach into the Keychain, spec S29, and the README's rule, keep no `copilot login` of yours on the factory's Mac, stands unconditionally); that it holds on another Copilot version, another Mac or with a login made another way; or the Keychain lookup itself (no dialog appeared, so there is no direct sign of a lookup).

**Consequence (spec 9.2; the gate's stop rule).** The stop rule is not triggered: C17 passed once, on the owner's Mac and Copilot CLI 1.0.117. Re-run it after a Copilot CLI upgrade, before a Copilot role runs on the new version; a FAIL triggers the stop rule. A C17 PASS covers Copilot workers only; the Claude rule (README, Pushing with another app's token) stands whatever C17 shows.

## C21. Does a worker's `--output-format json --stream off` log carry its usage, and its lines, as they happen?

Spec 8.5's C21 (5.6.3). In a worker's `-p` run of about twenty minutes (its flags plus `--stream off`, its environment and controls): do usage events (`session.usage_checkpoint`, `model.call_finished`) reach the log while the run runs; which units do they carry (tokens, premium requests, or both), under which field names; are their figures running totals or parts; how do their sums compare with the usage file (`--usage-output-file`, C7); and do lines reach the log as they happen, at least once per model call?

**The rule.** **Meter** passes when each unit the usage events carry is metered by one event type: of that type's lines carrying the unit (a line without a figure doesn't count), at least two; lines showing usage (a figure above the one before while none falls, else a non-zero one: a figure of 0, or a running total that holds, shows none) not in the run's last 5 s, for tokens (per call) one between each model call's start (`model.call_start`) and the next's, for premium requests one before the last model call's start; and their figures within 10% of the usage file's both ways: read as running totals (the last figure; never when a figure falls), or else as parts (their sum). The part names the units so metered, `meter (units: <list>)`; on a FAIL Copilot's `METERED` stays empty whatever the list. On a PASS, `METERED` gets those units, and each unit's record line says the event type and the reading Task 21's meter uses. **Silence** passes when each `sleep 150` call (the shell tool's (`bash`) request whose `command`, trimmed, is exactly `sleep 150`; nothing else in its arguments is read, so a report naming its sleeps is none) was requested at least 140 s after the one before (the calls, not their results: a shell tool may return at its own wait and leave the sleep running), none in the run's last 5 s, the first at least 140 s before the run's end, and each model call's first line came after the one before's (a held log arrives in one burst at the end, so its calls come in its last seconds; the model calls that close the run after the last sleep's result may begin in its last 5 s, and fail nothing); on a fail Copilot's `STALL_MEANINGFUL` stays `false`. A part without its evidence (no usage in the events, no usage file or a unit it lacks, a unit the file counts 0 of, no line showing a unit's usage before the last model call, fewer than two model calls, fewer than two `sleep 150` calls) fails `not run: …` (R147).

**The procedure.** `node test/probes/copilot-probes.ts c21 --send --model claude-sonnet-5.5 --out <dir>` (the workers' model, C5's id: a 0× model counts no premium requests, and another model may log other shapes), in the owner's terminal (`ulimit -c 0`, as for every `--send`). One run of the workers' argv (`PROPOSED_ARGS`, route (a), the env login) plus `--stream off`, with a worker's environment and controls, under the workers' sandbox profile (the probe profile, `~/Library/Keychains` denied, as C11's run), in a fresh one-commit clone under `~/.factory-worktrees/copilot-probes/`; its brief runs `sleep 150` eight times, each as its own shell call (with a wait above 150 s if the tool takes one), then writes a report. The run may take 45 minutes. The script keeps each line's arrival; it prints each line's arrival and shape (field names only, never a value), the usage events' counts, the `sleep 150` calls with the least gap between two and their results' shortest gap, the usage file's totals and field names, then the verdict. Which fields carry the usage is read by name (`inputTokens`, `input_tokens`, `tokenDetails.input.tokenCount`, … and `premiumRequests`, `totalPremiumRequestCost`, …), so the record's shapes are the evidence for Task 21's fixtures: an event shape other than the spec assumed re-plans milestone 3. It keeps no prompt, event text or path under the home.

**Verdict (2026-12-03, GitHub Copilot CLI 1.0.120):**
- meter (units: none): FAIL
- silence: PASS

  meter: not run: premium-requests usage before the last model call
recorded: model.call_finished 12, carrying tokens 0, premium requests 0; session.usage_checkpoint 1, carrying tokens 0, premium requests 1; the usage file: tokens 303870, premium requests 1
recorded: sleep 150 calls 8, the least gap between two 151.3 s; each result 150.0 s after its call

Run by the controller (`--model claude-sonnet-5.5`, 1221 s). The meter's FAIL is Copilot's: no per-call figure reaches the log; the usage file holds the run's totals only at its end. Earlier runs' silence FAILs were probe defects (the closing calls judged; a sleep found in a file's text), fixed before this run.

## C22. Can a Copilot worker's run be steered through an input flag?

Spec 8.5's C22: Q31's question on Copilot. Does `copilot --help` name an input flag or format (`--input-format`, `--input`, `--stdin`, `--stream-input`, `--steer`); with one, under the workers' argv, is the run otherwise the same as with the prompt as an argument, is a message written while a tool call runs answered within that turn, does the session exit once the input ends, and can a tool's command read the input?

**The rule.** Q31's (above), on Copilot. **Steering** fails, sending no prompt, when `copilot --help` names no input flag or format (expected); with one, it is `q31Verdict`'s rule on the two runs, read from Copilot's events: the session's tools (`session.tools_updated`) and model (`assistant.message`), the hook events and the report's status; the `sleep 30` call by its tool request and its `tool.execution_complete`; an answer is an `assistant.message` holding the marker. On a fail Copilot's `STEERABLE` stays `false`.

**The procedure.** `node test/probes/copilot-probes.ts c22 --send --model claude-sonnet-5.5 --out <dir>` (the workers' model, C5's id). It reads `copilot --help` (printing only the flag it found, never the help) and `copilot --version`. With no flag it stops there. With one, two runs of Q31's brief (`sleep 30`, then `perl -e 'alarm 5; exec @ARGV' cat | wc -c`, then a report), each under the workers' sandbox profile (the probe profile, `~/Library/Keychains` denied, as C11's run): the workers' argv with the prompt as the argument, then the same argv without `-p <prompt>` and with the flag (and, for `--input-format`, the format its help line names), the prompt as the first input message, one more message written once `sleep 30`'s call is seen, and the input closed at a `result` or an `assistant.idle` (Copilot's `result` comes last, so a session waiting on its input sends `assistant.idle` first) once the message has its answer. The input's form is a guess (Claude's stream-json user message for a JSON format, else a line of text), and the record says so. The script prints each line's arrival and shape, never a value.

**Verdict (2026-12-03, GitHub Copilot CLI 1.0.119):**
- steering: FAIL

  steering: no input flag or format in copilot --help

Run by the controller. Expected: no prompt was sent.

## Copilot consequences, by task

| Probe | Decides | Answer | Phase 2 task |
|---|---|---|---|
| C1 | `VERIFIED_COPILOT`; `--version`'s output form | `1.0.117`; `GitHub Copilot CLI <x.y.z>.` | 11, 13 (stand-in), 17 |
| C2 | the not-logged-in shape; (c, d) the stop rule; (e) S23's counts | exit 1, no assistant message, 0 requests: a stream ending `session.info`, `session.error`, `assistant.idle`, `result` (a refused token, stderr empty), or `result` only with stderr `Error: No authentication information found.` (no token); stop rule not triggered: a fresh home does not consult the owner's stored login (C2 c); C2 does not exercise the Keychains deny (C2 d starts from a fresh home and cannot fail); the stop rule's positive control is the owner-run probe [C17](#c17-the-keychain-denials-positive-control), which passed once (2026-12-01, the owner's Mac, 1.0.117); 0 occurrences | 13; the gate |
| C3 | `LOGIN_ROUTE`; the login step's failure and timeout shapes | `stored` (`copilot login --with-token`, token on stdin, in the per-run home; the owner's `copilot-cli` Keychain item's modification date was unchanged after the login and after the `-p` run); failure and timeout not provoked | 12, 15 |
| C4 | the token's settings, word for word | personal resource owner; "Copilot Requests" read-only; "Public repositories"; the account with the paid seat | 21 |
| C5 | the ids; `COPILOT_EFFORTS` by id; the effort used; the missing-id and refused-effort shapes; Copilot's Fable; the multipliers | `sonnet` → `claude-sonnet-5.5` (low…max), `opus` → `claude-opus-5.5` (low…max, verified by the controller on the tested seat, 2026-11-30, stored login, one prompt per effort); effort at `session.start.data.reasoningEffort`; a missing id exits 1 with `session.error`; no effort refused; `engines.copilot.fable: none` (no Fable on this seat); 1 and 15 (pilot); on the tested seat the default model, set by an administrator-managed setting, isn't Claude, so `--model` always | 13, 18, 21 |
| C6 | the success, failure and denial events; the ending event; session id and turns; exit codes; `--stream off` | the last event is `result` (`exitCode`, `sessionId`, `usage.*`); failure `session.info`, `session.error`, `assistant.idle`, `result`, exit 1; a denial goes on, exit 0; no turns field; `--stream off` accepted | 13 |
| C7 | the usage file's fields and units; other models | C7's fields; only the mapped model seen | 13, 16 |
| C8 | `PROMPT_ROUTE` | `no-custom-instructions` (route a); a contradicting clone `AGENTS.md` wasn't followed (`CLAUDE.md` not tested) | 12, 21 |
| C9 | the staged keys a repository can override; what a clone injects | a repository can override only `includeCoAuthoredBy`; the other six staged keys (`remoteExport`, `continueOnAutoMode`, `autoUpdate`, `memory`, `ide.autoConnect`, `storeTokenPlaintext`) are refused; a repository can set `effortLevel`, `hooks`, `enabledPlugins`; an untrusted clone's `.mcp.json` is skipped | 12, 14, 21 |
| C10 | the marker and git's variables reach shell commands | yes; no token; Copilot adds `GIT_CONFIG_KEY_1`…`3`/`VALUE_1`…`3` (raising `GIT_CONFIG_COUNT`), `GIT_ASKPASS`, `SSH_ASKPASS`, `GCM_INTERACTIVE`, `GIT_OPTIONAL_LOCKS` and sets `GIT_TERMINAL_PROMPT`; tests that run git: drop only Copilot's added entries (`GIT_CONFIG_COUNT` back to the runner's `1`, unset `KEY_n`/`VALUE_n` above it), never every `GIT_*`; ~19 failures seen in an unsandboxed Copilot shell; the mitigation NOT yet verified under the worker profile | 12, 20, 21 |
| C11 | `execPatterns`; writes the profile must allow; the hosts | `/copilot$` covers the cask's link and binary; none needed by the small task (3 denials not identified); `github.com` | 14, 18 |
| C12 | nothing outside the run temp, no new session | NOT VERIFIED (pending the owner's look at the session list) | none |
| C13 | no block at a fresh first start; time to the first event; exit after SIGTERM | none; 3.5 s; 1.7 s | 13 (no cache design) |
| C14 | the deny rules hold under the allow flags; no folder trusted | `shell(git push)`'s deny held and the run went on (the other denies not exercised); the hook format is NOT VERIFIED (pending) | 12 |
| C15 | the staged files and the home's node stay read-only | runs succeed with both read-only; `settings.json` unchanged NOT VERIFIED | 14, 20 |
| C16 | the limit messages, event, exit, reset form; whether `-p` waits | unobserved | 13, 20 |
| C17 | the `~/Library/Keychains` deny keeps the owner's own login out of a Copilot worker | PASS once (2026-12-01, the owner's Mac, 1.0.117): the Copilot profile kept a login held in the Keychain out of a nested `copilot`; one run, that Mac, that version; re-run after a Copilot upgrade; nothing about Claude workers, whose rule stands | none |
