# software-factory

A Claude Code plugin that sets up a software factory for a project, and runs the project through it.

You talk to one session, the coordinator. It holds the intake with you, then starts headless worker sessions, one per role: an architect, a builder, reviewers, a scenario writer and a verifier, among others. Each worker runs unattended in a sandbox, in a private clone of the product repo, and sees only its brief, its role prompt and that clone. Hidden acceptance scenarios and the milestone reviewers' reports never reach the builders, and a leak guard checks every branch before it is merged. Every decision the coordinator makes for you is a ruling in the ledger, and anything on the floor (a push, sudo, credentials, money, deleting history, a change of direction) waits for you, whatever the autonomy.

The design is [docs/superpowers/specs/2026-11-22-software-factory-design.md](docs/superpowers/specs/2026-11-22-software-factory-design.md), and the plan, with its rulings, is [docs/superpowers/plans/2026-11-22-software-factory.md](docs/superpowers/plans/2026-11-22-software-factory.md). How the coordinator works is its skill, [skills/factory-coordinator/](skills/factory-coordinator/SKILL.md).

## Requirements

- macOS, with `/usr/bin/sandbox-exec`
- Node 26.3 or newer, and git 2.40 or newer
- Claude Code, with a subscription login. The behaviour the plugin relies on was verified on 2.1.330 ([docs/verified-cli.md](docs/verified-cli.md)).
- The superpowers plugin, which setup installs when it's missing

## Installation

The repo is its own local marketplace. In a terminal:

```sh
claude plugin marketplace add ~/repos/software-factory
claude plugin install software-factory@software-factory
```

`claude plugin validate ~/repos/software-factory` checks the plugin's structure first, if you like.

## Setting up a project

In any Claude Code session:

```text
/software-factory:factory-setup [<project>] [<repo path>] [--dry-run]
```

A bare `/factory-setup` does nothing: Claude Code knows a plugin's commands only by their namespaced names. Setup makes the project's workspace (`~/factories/<project>`), creates the product repo or adopts an existing one as it is, writes your profile the first time, installs superpowers if needed, and asks you to log the workers in. Then it tells you how to start the coordinator:

```sh
cd ~/factories/<project> && claude
```

### The workers' login

Workers sign in through a Claude config folder of their own, `~/.config/software-factory/claude`, so they never see your sessions' transcripts, history, memory or this plugin's reviewer prompts. Log it in once per Mac, in a terminal of your own, never in a session and never as a `!` command:

```sh
CLAUDE_CONFIG_DIR=~/.config/software-factory/claude claude auth login --claudeai
```

To check it again later, from a session in the workspace:

```sh
factory-init --check-login
```

### The start-up briefing

A session started in a workspace gets a briefing: the ledger's last steps, the runs that need attention, and the next step. It appears only in the workspaces `factory-init` made, which it lists in `~/.config/software-factory/workspaces`, one real path per line. To stop a retired project's briefing, remove its line.

### Your profile

`~/.config/software-factory/profile.md` holds your settings for every project, between the plugin's defaults ([defaults/factory.md](defaults/factory.md)) and each project's `factory.md`: the autonomy, the code root, and each role's model and effort. The role lines are commented-out examples of the defaults, which already apply. Uncomment only what you mean to pin: a pinned line beats the stage lines, so the `hardening` stage's raise of a role's effort no longer reaches a role whose effort you pinned. `factory-config show`, run in a workspace, prints every setting with the layer it came from.

### Role files

A project can add a role, or override one of the plugin's, with a file in its workspace's `roles/` ([references/learning.md](skills/factory-coordinator/references/learning.md) has the details):

- `extends: <role>` puts another role's text first, one level only: a role can't extend one that extends another.
- An open role can't extend a hidden one.
- `kind`, `commits` and `clearance` are never inherited: each file sets its own.
- A workspace file that overrides a plugin role can't change that role's clearance. A role with another clearance is a custom role, with a name of its own.
- An open role's whole prompt is scanned for hidden material before each of its runs, and the run is refused (`prompt-leak`) when it holds any.

## The tools

The coordinator runs these, as bare commands, from the workspace: the plugin's `bin/` is on its Bash tool's `PATH`. From a terminal of your own, run them by their path in the plugin's `bin/`. Each prints its usage on a usage error, and exits 64.

```text
usage: factory-run <role> --brief <file> --base <commit-ish> [--run rNNNN] [--input <path>]… [--model M --effort E]
            [--milestone <id>] [--workspace <dir>] [--keep] [--spike] [--dry-run] [--simulate-limit-after <s>]
usage: factory-run --close <run-id> (--replaced-by <run-id> | --abandoned) [--workspace <dir>]
usage: factory-init <project> --repo <path> [--workspace <dir>] [--dry-run]
       factory-init --check-login
usage: factory-guard <range> [--workspace <dir>]
usage: factory-config show|get <key>|check [--workspace <dir>]
usage: factory-metrics --milestone <id> [--workspace <dir>]
usage: factory-briefing [--hook] [--workspace <dir>]
```

- `factory-run` starts one worker, in its sandbox and its private clone, and waits for it. `--dry-run` prints what it would do and makes nothing. `--simulate-limit-after` is for the trial only. `--close` records that the coordinator dealt with a run that didn't end `done`, so the briefing stops listing it; it refuses a run that may still live. Its exit codes, and what the coordinator does with each, are in [references/runs.md](skills/factory-coordinator/references/runs.md).
- `factory-init` makes a project's workspace and repo; setup runs it.
- `factory-guard` is the leak check of a range of the product repo. It names each hit by its kind and place, never the text it matched.
- `factory-config` shows, gets and checks the layered settings.
- `factory-metrics` counts a milestone's runs, by role and state.
- `factory-briefing` is the start-up briefing; the session-start hook and the check-ins run it.

## Residual risks

A worker that sets out to read another app's token from your login Keychain, through `/usr/bin/security`, could push with it. Claude Code needs that program for its own login, so the sandbox can't deny it. What remains in its way:

- the worker's clone has no remotes
- a pre-push hook refuses every push
- git's credential helpers can't be run
- `~/.ssh`, `~/.git-credentials`, `~/.config/gh` and `~/.netrc` can't be read
- auto mode's classifier

This is accepted (plan ruling R30): closing it would cost the subscription login, or a separate macOS user per worker, and a push to a private remote can be undone. The workers' own login is, by design, a token within their reach.

Workers run as your own account. These limits were decided with you on 2026-11-24, and stay:

- **Your processes' command lines.** A worker can list them with `ps`: the coordinator's, the runner's and other runs'. The factory puts no secret in a command line; another program that does exposes it.
- **Reads are a deny-list.** What the sandbox doesn't name stays readable: the coordinator's Claude Code temp folder `/private/tmp/claude-<uid>`, `~/Documents`, and your shell's rc files (`~/.zshrc`, `~/.zprofile`, `~/.bashrc`, `~/.profile`), for instance. Keep secrets out of those, or add their paths to `sandbox.deny-read`.
- **The login keychain file.** The workers' login refresh needs `~/Library/Keychains` writable, so a worker could overwrite or delete your login keychain file.
- **Unix sockets.** A worker can connect to the sockets your programs listen on, such as a Docker daemon's or an ssh-agent's: run containers through it, or sign with the keys you loaded. Stop them, or unload the keys, while the factory works if that matters to you.

The design's section 15 has the rest of the accepted limits.

## Development

```sh
npm ci
npm test
npm run typecheck
```

The tests use temp folders, a temp `HOME` and a stand-in `claude`: they never run the real one, install a plugin, or touch your `~/.claude`, `~/factories`, `~/.factory-worktrees` or `~/.config`. The sandbox tests run only on macOS.

**After a Claude Code upgrade,** re-run the probes in [docs/verified-cli.md](docs/verified-cli.md) ("How the probes ran", with the probe plugin in `test/fixtures/probe-plugin/`), and update each section whose answer changed. The runner, the sandbox profile and the skills rely on what they found. The probes run the real `claude`, so they cost a little.

**The end-to-end trial** is [trial/runbook.md](trial/runbook.md): a toy project run through the factory with real sessions, then checked with `node test/trial/check-trial.ts --workspace <dir>`.
