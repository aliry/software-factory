# software-factory

A Claude Code plugin that sets up a software factory for a project, and runs the project through it.

You talk to one Claude Code session, the coordinator. It holds the intake with you, then hands the work to worker sessions, one per role: an architect, a builder, reviewers, a scenario writer and a verifier, among others.

- **Isolated workers.** Each worker runs unattended in a macOS sandbox, in a private clone of your product repo, and sees only its brief, its role prompt and that clone.
- **Reviews by other agents.** Every task is reviewed by an agent that didn't write it. In the fuller factories (the `product` and `critical` shapes), each milestone also gets architecture and security reviews, and the whole branch a final review before merge.
- **Hidden acceptance scenarios.** In those shapes, a scenario writer turns the approved design into acceptance scenarios that the builders never see, and a verifier runs them against each milestone's build. A leak guard checks every branch before it is merged.
- **Adjustable autonomy.** You choose how much the coordinator decides alone, gate by gate. Every decision it makes for you is a ruling in its ledger. Some things always wait for you, whatever the setting: sudo, credentials, spending money, deleting history, a change of direction, and a push, unless you name a remote the coordinator may push the main branch to.

## Status

Version 0.1.0. The plugin is built and reviewed, and its tests pass, but it has not yet been proven in a full real trial: a project run from intake to merge with real sessions. The trial kit is in [trial/](trial/runbook.md).

## Requirements

- macOS. The workers' sandbox is `/usr/bin/sandbox-exec`, so no other system is supported.
- Node 26.3 or newer.
- Claude Code. What the plugin relies on was verified on version 2.1.332 ([docs/verified-cli.md](docs/verified-cli.md)).
- git 2.40 or newer.
- The superpowers plugin. Setup installs it when it's missing.
- A Claude subscription login for the workers' own config folder (see [The workers' login](#the-workers-login)).
- Claude Code's own Bash sandbox off in the coordinator's session: the factory starts each worker in a sandbox of its own, and can't from inside another.

Setup's `factory-init` prints a `check` line each for Node, git, `sandbox-exec` and Claude Code, whose version it compares with the verified one. They inform, and refuse nothing. A factory tool run with no Node on the `PATH`, or an older one, says so and exits 69.

## Install

The repo stays private until its first full trial passes. Until then, these commands work only for a GitHub account with access to it.

In a Claude Code session:

```text
/plugin marketplace add aliry/software-factory
/plugin install software-factory@software-factory
```

Or the same from a terminal:

```sh
claude plugin marketplace add aliry/software-factory
claude plugin install software-factory@software-factory
```

### Updating

The plugin's version is pinned in its manifest, so a new release reaches you when its version changes. Refresh the marketplace, in a session:

```text
/plugin marketplace update software-factory
```

or from a terminal, which is also where the plugin itself is updated (`claude plugin update` has no session form):

```sh
claude plugin marketplace update software-factory
claude plugin update software-factory@software-factory
```

The new version loads in your next session, or after `/reload-plugins` in a running one.

## Quick start

1. In any Claude Code session, set up a project:

   ```text
   /software-factory:factory-setup <project> <repo>
   ```

   `<repo>` is one of three things:

   - **An existing git repo**, adopted as it is. One that already holds work is onboarded before the first intake (see [Onboarding](#how-it-works)).
   - **A new or empty folder**, where a repo is created on `main`.
   - **A folder with code and no git.** Setup previews what a first commit would hold, by name and size only, with `factory-init --git-preview`, and shows you any likely secrets, build output or large files it flags. It makes the folder a repo, with that one commit, only on your OK.

   Claude Code knows a plugin's commands only by their namespaced names, so a bare `/factory-setup` does nothing. Setup makes the project's workspace, `~/factories/<project>`, writes your profile the first time, and installs superpowers if needed.

2. Log the workers in, once per Mac, in a terminal of your own (see [The workers' login](#the-workers-login)).

3. Start the coordinator in the workspace:

   ```sh
   cd <workspace> && claude
   ```

   The first time, accept Claude Code's trust prompt for the workspace: until the folder is trusted, its allow rules are ignored. The coordinator runs in `acceptEdits`, with allow rules for the commands it runs and its integration worktree as an additional folder, so edits and file commands there go through; a `git push`, and any command no rule covers, still asks. In an unattended autonomous run, these still ask, because git's arguments could make them write files, run programs or move other branches: `git log`, `diff` and `show`, and branch deletes. A work branch is made by `factory-branch`, the landing onto your main branch by `factory-land`, and the push to a private remote you named by `factory-push`: narrow tools that each build their one git command themselves, so they don't ask. `factory-deploy` runs only the local deploy commands you approved, so it doesn't ask either. Keep only absolute folders in your `PATH`: a relative entry, such as `.` or `./node_modules/.bin`, would let a program planted in the workspace stand in for a command the rules allow.

   The start-up briefing goes into the coordinator's context, not onto your screen, and the coordinator picks up from it. For a repo that holds work, it starts with onboarding, and brings you what only you can answer, then the result to approve. Otherwise, tell it what you want to build.

### The workers' login

Workers sign in through a Claude config folder of their own, `~/.config/software-factory/claude`, so they never see your sessions' transcripts, history or memory, or the plugin's hidden reviewer prompts. Log it in once per Mac, in a terminal of your own, never in a Claude Code session and never as a `!` command:

```sh
CLAUDE_CONFIG_DIR=~/.config/software-factory/claude claude auth login --claudeai
```

To check it later, from a session in the workspace:

```sh
factory-init --check-login
```

## How it works

**The workspace and the repo.** Each project has two folders. The product repo holds what every worker may read: the approved design and plans, the code and the tests. The workspace, `~/factories/<project>`, is the coordinator's alone: proposals not yet approved, the hidden scenarios, the reviewers' reports, the ledger, the rulings, the metrics and the settings. When a design or plan is approved, the coordinator copies it into the repo. The repo never mentions the workspace, the reviewers or the scenarios.

**Roles and clearances.** The coordinator starts each worker with `factory-run`, which gives it a fresh clone with no remotes, a sandbox profile and a clean environment. Roles are open or hidden:

- **Open** roles (architect, design checker, builder, task reviewer, stand-in builder) may know that tasks are reviewed. They never learn of the milestone reviewers, the scenarios or the workspace, and the runner refuses to hand them hidden material.
- **Hidden** roles (design reviewer, architecture reviewer, security reviewer, scenario writer, verifier, final reviewer) get the workspace material their own job needs, and nothing else.

A finding reaches a builder only as an ordinary task: what's wrong, where, and the behaviour expected. By default the design, architecture, security and final reviewers run on Fable, and every other role on Opus. A role's model is never downgraded, and its effort is set on every run.

**The lifecycle.** Intake with you, then a design (drafted by the architect, checked and reviewed), a plan, and the hidden scenarios. Then each milestone: tasks, each built and reviewed with fix rounds; architecture, security and verifier checks on the milestone, where the shape runs them; triage; fixes; metrics and a summary. Then a final review of the whole branch, and the merge. The ledger records every step, so a session that ends, or a usage limit, loses nothing: the next session resumes from it. The coordinator's skill, [skills/factory-coordinator/](skills/factory-coordinator/SKILL.md), has each step in its references.

**Onboarding.** A repo that already holds work, or a folder with code, is onboarded once, before the first intake. The architect surveys the code as it stands and writes two drafts: a document of the current system (what it is, how to build, run and test it, its layout, interfaces and conventions, its risks) and a proposed `CLAUDE.md`, which keeps every line of an existing one and only adds. The design reviewer checks both against the code, and a builder records a test baseline: which tests pass, fail or can't run today. You always approve the result, whatever the gates say, and it lands on the main branch as `current-system.md` and the repo's `CLAUDE.md`, by a fast-forward. From then on, every design is a change to that current system, about a third of each milestone's scenarios cover the existing behaviour it could break, and a test the baseline already lists as failing is not reported as new breakage. In a large repo, the coordinator may ask you for a [`scope`](#configuration), one folder to focus on.

**Text the repo already holds.** Words, ids and passages that the repo's tracked files already hold at a check's base never trip the leak checks: they are let through as if `guard.allow` listed them. The coordinator shows you the hidden words your repo already uses once, at onboarding (`factory-guard --base-words`), and records any that enter later. The one exception is a hidden scenario whose id or made-up values the repo already holds: the guard reports it as `scenario-in-base`, and the scenario writer revises it, or, for an id the repo holds, it passes only by a `guard.allow` entry you approve.

**Autonomy and gates.** `autonomy` is `guided`, `balanced` or `autonomous` (the default). Each is a preset of gates (design, plan, scenarios, intent questions, milestone summaries, merge, new features), and each gate can be set on its own. Whatever the setting, the floor always waits for you: anything that leaves your machine (a push, a publish, a release), sudo and credentials, spending money beyond the AI calls, deleting data or history, and a change of the project's direction. The one exception you can make is a private remote: with `push.remote` in a project's `factory.md` naming it, and its URL on `push.private-remotes` in your profile, the coordinator pushes the main branch to it with `factory-push` after each landing, without asking, when the merge gate is the coordinator's (at `autonomous`, or in a window at it). At the other levels the push comes to you with the landing. A remote whose URL isn't on your list, or one GitHub says is public, always waits for you. So does a force-push, another branch, a tag or a release. The other exception is a local deploy: once you approve the `## Local deploy` block of the repo's `CLAUDE.md` in your profile (`deploy.local.approved`), the coordinator runs exactly those commands with `factory-deploy` after each landing, on this Mac, without asking, at the same merge gate. A changed block comes back to you, and a deploy to production or anything public always waits for you.

**Shapes and stages.** After the first intake, the coordinator proposes this project's factory from one of four shapes: `prototype`, `tool`, `product` or `critical`, from the lightest process to the most careful. Task reviews run in every shape. `product` and `critical` run every check: the milestone reviews, the final review, the scenarios and the verifier, and `critical` adds a security review of every design and deeper scenarios. `prototype` and `tool` turn some of those off. A project also has a stage, `exploring`, `building`, `hardening` or `maintaining`, and each stage adjusts the settings: `exploring` turns the scenarios and the architecture review off, and `hardening` deepens the scenarios and the security review, for instance. You confirm every stage change.

**Learning.** The coordinator keeps what you want for the project in `preferences.md`, and holds a short retrospective at each milestone's end. It then adjusts the factory: a model or effort raised where work kept failing, a check added where bugs escaped, a gate loosened where you always approved. Small changes follow your autonomy setting; bigger ones, such as removing a check or adding a role, go to you. Every change is recorded in `factory-changes.md`. Nothing learned removes the floor. The details are in [references/learning.md](skills/factory-coordinator/references/learning.md).

## The tools

The coordinator runs these as bare commands from the workspace: the plugin's `bin/` is on its Bash tool's `PATH`. From a terminal of your own, run them by their path in the installed plugin's `bin/`: for a GitHub install that is `~/.claude/plugins/cache/software-factory/software-factory/<version>/bin/`, and `claude plugin list --json` prints the folder as `installPath`. Each prints its usage on a usage error, and exits 64.

```text
usage: factory-run <role> --brief <file> --base <commit-ish> [--run rNNNN] [--input <path>]… [--model M --effort E]
            [--milestone <id>] [--work <slug>] [--workspace <dir>] [--keep] [--spike] [--dry-run] [--simulate-limit-after <s>]
usage: factory-run --close <run-id> (--replaced-by <run-id> | --abandoned) [--workspace <dir>]
usage: factory-run --stop <run-id> [--workspace <dir>]
usage: factory-run --leftovers [--workspace <dir>]
usage: factory-init <project> --repo <path> [--workspace <dir>] [--scope <folder>] [--git-init [--accept-flagged]] [--dry-run]
       factory-init --check-login
       factory-init --git-preview <folder>
usage: factory-guard <range>|--base-words <commit>|--words <file> [--workspace <dir>]
usage: factory-config show|get <key>|check [--size <size>] [--workspace <dir>]
usage: factory-metrics --work <slug> | --milestone <id> | --all [--workspace <dir>]
usage: factory-plan check <plan> | task <plan> <n> --out <file>
usage: factory-tally <tally-file>
usage: factory-branch <slug> [--workspace <dir>]
usage: factory-land <slug> [--workspace <dir>]
usage: factory-push [--workspace <dir>]
usage: factory-deploy [--workspace <dir>]
usage: factory-upgrade [--dry-run] [--workspace <dir>]
usage: factory-briefing [--hook | --take-lease] [--workspace <dir>]
```

- `factory-run` starts one worker, in its sandbox and its private clone, and waits for it. `--dry-run` prints what it would do and makes nothing. `--simulate-limit-after` is for the trial only. `--close` records that the coordinator dealt with a run that didn't end `done`. Its exit codes are in [references/runs.md](skills/factory-coordinator/references/runs.md).
- `factory-init` makes a project's workspace and repo; setup runs it. `--scope` names a folder of the repo, relative to its top, as the factory's scope, for one part of a monorepo: `--repo` is then the repo's top folder. `--git-preview` lists what a first commit of a folder that isn't a git repo yet would hold, by name and size only, and flags likely secrets, build output, large files and nested repos. `--git-init` then makes that folder a repo in place, on `main`, with one commit of what the preview listed, made with your own git identity, and adopts it. It refuses while a flagged path would be committed, unless `--accept-flagged` is given, and on failure removes the `.git` it made and nothing else.
- `factory-guard` is the leak check of a range of the product repo. It names each hit by its kind and place, never the text it matched. Text already in the tracked tree at the range's base is let through. `--base-words` lists, for a commit, the hidden words its tree holds and a count of its id-shaped strings: the ones that check lets through. `--words` lists the hidden words a file holds that `guard.allow` doesn't already let through, so the coordinator can propose your product's own words as entries at the intake.
- `factory-config` shows, gets and checks the layered settings.
- `factory-metrics` counts runs and worker time from the run records, and only reads them. `--work` gives a piece of work's runs by role and state, its worker time and reported cost, then its runs and worker time per milestone and for the runs with no milestone (the design, the plan, the final review, the merge check). `--milestone` gives the same for one milestone. `--all` gives a line per piece of work, with runs from before 0.2.0, which name none, as `unrecorded`.
- `factory-plan` reads a plan. `check` prints its outline, each milestone with its tasks, and refuses a plan whose task numbers repeat, with a task outside every milestone or a code fence that never closes. `task` writes one task's text to a file in the workspace's `briefs/` folder, for its builder's brief, and refuses any other place, a `.git` or `.claude` folder, a symlink, a pipe or a file with a second link (`out-outside`).
- `factory-tally` counts a decision board's votes, from the `tally.md` in the decision's folder, `reviews/decisions/<id>/`, and prints one result line per question: the winning option, its votes and the seats that dissented, as `result: B — votes 2–1, dissent: board-risk`, or `result: paused (tie)`. With no majority, only the options tied for the most votes are candidates, and the one the architecture seats rank easiest to undo wins; if they still tie, the decision waits for you. It writes the same lines at the file's end, in place of a previous count's. It refuses a file not in the board's form, with prose in it, a seat that doesn't rank every option, a label given twice, tables of different seats, a board of other than `board.size` seats or a title naming another decision than its folder (`tally-format`), and any file but a decision's `tally.md`, a symlink, a pipe or a file with a second link (`tally-outside`).
- `factory-branch` makes a piece of work's branch, `work/<slug>`, from the main branch in the coordinator's integration worktree, `~/.factory-worktrees/<project>/integration`, and switches that worktree to it. It takes only the slug, letters and digits, and builds its one git command itself, with your repo's own hooks folder pinned, so no git option can widen it. It refuses while the integration worktree isn't there or has changes (`no-integration`, `integration-dirty`), when the branch exists already (`branch-exists`), and in a workspace that needs an upgrade or was upgraded by a newer plugin (`upgrade-pending`, `workspace-newer`).
- `factory-land` lands a piece of work: it fast-forwards your main branch to `work/<slug>` in your main checkout, once the merge gate has passed. It lands the very commit its guard checked, by its sha, even if the branch moves meanwhile. It takes only the slug and builds its one git command itself, with your repo's own hooks folder pinned. It never stashes, and an ignored file of yours that the landing would overwrite fails it. It refuses while a run may be live (`run-live`), while your checkout isn't on the main branch or has anything uncommitted, untracked files included (`not-on-main`, `checkout-dirty`), when the branch is missing, isn't a fast-forward of the main branch or holds nothing new (`no-branch`, `not-fast-forward`, `nothing-to-land`), and when the guard finds anything in what would land (`guard-hit`), naming only how many hits and their kinds.
- `factory-push` pushes your main branch, and nothing else, to the one remote `push.remote` names, with no force, no tags and no other branch. It takes no argument but `--workspace`, and builds its one git command itself, with your repo's own hooks folder pinned. It pushes only while `gates.merge` is `coordinator`, and only to a remote you confirmed private: each URL a push to that remote goes to, as git works them out, with your `insteadOf` and `pushInsteadOf` rules applied, must be on `push.private-remotes` in your profile, and, when `gh` is installed, GitHub must still say a GitHub remote (`github.com` or `ssh.github.com`) is `PRIVATE`. An ssh host alias of yours isn't recognised as GitHub, so for it your list alone decides. It never prints a remote's URL, and refuses a URL that holds a credential: keep credentials in a credential helper, not in the URL. The push runs with no terminal and no credential prompt, and is stopped after 10 minutes (`push-timeout`). It refuses with `gate-owner` below `autonomous`, `no-push-remote` when `push.remote` is empty, `remote-credentials` for a URL with a credential in it, `no-such-remote` when your repo has no remote of that name, `public-remote` for a remote not on your list or one GitHub calls public, `visibility-unknown` when `gh` can't say, `push-rejected` when the remote's main branch holds commits yours doesn't, and as `factory-land` does while a run may be live or your checkout isn't ready (`run-live`, `not-on-main`, `checkout-dirty`).
- `factory-deploy` runs the local deploy commands you approved, and nothing else: the first `sh` block under `## Local deploy` in your repo's `CLAUDE.md`, as your main branch's commit holds it, never your checkout's copy or another branch's. It takes no argument but `--workspace`. It runs only while `gates.merge` is `coordinator`, and only a block whose `<project>:<sha256>`, the sha256 of the block's exact text, is on `deploy.local.approved` in your profile. Each command line runs in turn as a separate `/bin/sh -c`, so no line continues onto the next, in your main checkout, with your environment less the factory's own variables and any exported shell functions, no terminal, and a cap of `deploy.timeout-minutes` (10 by default); blank lines and `#` comments are skipped. Whatever a line leaves running in its own process group is stopped when it ends, so a server starts itself detached (`docker compose up -d`, a LaunchAgent). The commands' output goes to `runs/deploy-<YYYYMMDD-HHMM>.log` in the workspace, which git ignores; the tool prints only each line's number, exit and duration. It refuses with `deploy-unapproved` for a block you haven't approved, printing the block and the approval it needs, `no-local-deploy` when there is no block or no command in it, `deploy-unreadable` for a line that can't run as it reads (a character other than a tab or printable ASCII, a trailing `\`, or a here-document's `<<`), `deploy-log` when the log can't be opened, `gate-owner` below `autonomous`, and as `factory-land` does while a run may be live or your checkout isn't ready (`run-live`, `not-on-main`, `checkout-dirty`). A line that fails stops the deploy (`deploy-failed`, exit 1), and so does one past its cap (`deploy-timeout`, exit 1), naming the line.
- `factory-upgrade` brings a workspace up to date with the installed plugin: it runs the workspace's pending migrations, by their ids, in order, and records each in the workspace's `factory-version`. It refuses while a run is live, holds the runs' lock throughout, commits the workspace before and after, and adds a ledger entry. It never writes into the product repo: what it finds there it only reports, as a repo note. `--dry-run` prints each pending migration, the files it would change and how, and its notes, and changes nothing. With nothing pending it prints `nothing to do`, and, when the workspace has changes not yet committed (a previous upgrade that failed at its last commit, say), a note to commit them.
- `factory-briefing` is the start-up briefing; the session-start hook and the coordinator's check-ins run it. The hook also takes the workspace's lease, so a second coordinator session there is told it is read-only; `--take-lease` takes the lease over once the other session is gone.

## Configuration

Settings come in layers, later ones winning: the plugin's defaults ([defaults/factory.md](defaults/factory.md)), your profile, the project's shape, and the project's `factory.md`. To see every setting with the layer it came from, run this in a workspace:

```sh
factory-config show
```

- **`factory.md`**, in each workspace, is that project's factory: the repo, the stage and shape, the roles with their models and efforts, the gates, parallelism and the sandbox settings. The coordinator edits it with you, and records each change.
- **The repo it was made for.** `factory-init` also records the product repo in the workspace's own `.git/config`, as `factory.repo`, where the coordinator can't edit it, and the tools that run git in the repo refuse (`repo-mismatch`) while `factory.md`'s `repo` names another. If you move the repo, change `repo` in `factory.md`, then run this yourself, in a terminal, with the workspace's path (`~/factories/<project>` by default) and the repo's new one: `git -C <workspace> config factory.repo <repo>`.
- **Your profile**, `~/.config/software-factory/profile.md`, holds your settings for every project: the autonomy, `sandbox.code-root` (the folder that holds your repos, which workers can't read except the product repo), and each role's model and effort. The role lines start commented out, showing the defaults, which already apply. Uncomment only what you mean to pin: a pinned line beats the stage lines.
- **`sandbox.writable`**, the folders workers may write beyond their own (a cache that has to last between runs, say), counts only in your profile. In a project's `factory.md` or a stage line, `factory-config check` reports it (`writable-outside-profile`) and `factory-run` refuses to start, since the coordinator edits those, and a worker could leave a program in such a folder for the coordinator to run. When a project needs one, the coordinator proposes it to you, and you add it to your profile yourself, or approve the prompt when the coordinator edits the profile at your yes.
- **`push.private-remotes`**, the URLs of the remotes you confirmed private, separated by `,`, counts only in your profile, like `sandbox.writable` (`remotes-outside-profile` elsewhere). `factory-push` pushes without asking only to a remote whose every URL is on it. When a project's repo has a remote, the coordinator proposes it as `push.remote` once, at the factory's design, checks its visibility, and asks you to add a private one's URL here.
- **`deploy.local.approved`**, the local deploy blocks you approved, as `<project>:<sha256>` entries separated by `,`, counts only in your profile (`approval-outside-profile` elsewhere). When a project's repo `CLAUDE.md` gets a `## Local deploy` block, or the block changes, the coordinator shows it to you in full with the line to add, and your yes to the profile edit is the approval. The block is for this Mac only: never a production or public target.
- **`auto-resume`**, `off` by default, is whether the factory spends your usage pool while you are away. At `off`, a run a usage limit stopped is reported to you and restarts only at your go, and nothing is scheduled. At `on`, it restarts on its own after the limit resets, and the coordinator makes a 20-minute check-in, only while a run is live or limit-stopped, and deletes it once none is. After 3 check-ins in a row that changed nothing, the check-in deletes itself, except while a run waits for its reset. Set it in your profile, or in a project's `factory.md`: the coordinator asks you when it designs the project's factory, and changes it only with you.
- **`scope`**, in a project's `factory.md` only, is the one folder of the repo, relative to it, that onboarding surveys, baselines and designs for. Empty or absent means the whole repo. It is a focus, never a fence: workers still read the whole repo, and the guard still checks all of it. The coordinator asks for one only when the repo looks like several parts, and writes it with your words.
- **`size`**, in a project's `factory.md` only, is how big the project is: `small`, `medium` or `large`, with no default. The coordinator proposes one at the factory's design, with one line on why, and you confirm it in the same answer. It fills three budgets from the defaults' sizes table, each of which any layer may set itself: `budget.design-lines` (300, 800 or 2000), `budget.plan-lines` (400, 1200 or 2500) and `budget.review-rounds` (1, 2 or 3 full reviews of the design, and as many of the plan). The architect is briefed with the budget, a first version over it is sent back once to be cut before any review, and the design reviewer judges the length of what comes after. At the last round, an open Blocker or Major comes to you. With no `size`, nothing is budgeted and a document gets two rounds. A change of `size` or of a budget is yours. Onboarding's survey keeps its own cap of two revisions, with no budget.
- **Role files.** A project can add a role, or override one of the plugin's, with a file in its workspace's `roles/`. [references/learning.md](skills/factory-coordinator/references/learning.md) has the rules.
- **The start-up briefing** runs only in workspaces that `factory-init` made, which it lists in `~/.config/software-factory/workspaces`, one path per line. It goes into the coordinator's context, not onto your screen. `factory-run`, `factory-guard`, `factory-upgrade`, `factory-plan task`, `factory-tally`, `factory-branch`, `factory-land`, `factory-push` and `factory-deploy` work only in a listed workspace too (`workspace-unregistered`), so a folder a worker could fill with a workspace of its own is never one they act on. `factory-guard --words`, which runs no git and only lists the hidden words a file holds, is the one exception. To stop a retired project's briefing and its runs, remove its line.

## Security model and known limits

Workers run as your own macOS account, inside a `sandbox-exec` profile, in clones with no remotes, with a clean environment and their own Claude login. The sandbox denies reads of your code root (except the product repo), your credential folders and the factory's private places, and it denies writes everywhere except the worker's clone, its temp folder and what Claude Code itself needs. It narrows what a worker can do; it is not a separate user.

**Network access.** Workers have general outbound network access: they install dependencies and call the Claude API. Only git pushes are cut off (below). So whatever a worker can read, it could send out: the product repo, the readable files of your home folder listed under the known limits, and the workers' own login. The plugin's manifest lists the hosts the plugin itself reaches (`network.hosts`: the Claude API and GitHub) for information only: Claude Code doesn't enforce that list (it reads it from version 2.1.328).

**Pushing with another app's token.** A worker that sets out to read another app's token from your login Keychain, through `/usr/bin/security`, could push with it. Claude Code needs that program for its own login, so the sandbox can't deny it. What remains in its way:

- the worker's clone has no remotes
- a pre-push hook refuses every push
- git's credential helpers can't be run
- `~/.ssh`, `~/.git-credentials`, `~/.config/gh` and `~/.netrc` can't be read
- Claude Code's auto mode classifier

Closing this would cost the subscription login, or a separate macOS user per worker. The workers' own login is, by design, a token within their reach. The same program likely lets a worker read your own Claude login item too, not only the workers' (inferred, not tested).

**Known limits.** These are accepted, and you should know them:

- **Your processes' command lines.** A worker can list them with `ps`: the coordinator's, the runner's and other runs'. The factory puts no secret in a command line; another program that does exposes it.
- **Reads are a deny-list.** What the sandbox doesn't name stays readable: the coordinator's Claude Code temp folder `/private/tmp/claude-<uid>`, `~/Documents`, and your shell's rc files (`~/.zshrc`, `~/.zprofile`, `~/.bashrc`, `~/.profile`), for instance. Keep secrets out of those, or add their paths to `sandbox.deny-read`.
- **The login keychain file.** The workers' login refresh needs `~/Library/Keychains` writable, so a worker could overwrite or delete your login keychain file.
- **Git LFS at a push.** If you have git-lfs installed, its `pre-push` hook, among your repo's own hooks, may send LFS objects to the `lfs.url` that a tracked `.lfsconfig` names, which a worker can write.
- **A local deploy runs the product's code as you.** With a block approved, `factory-deploy` runs it on your Mac outside the sandbox, after each landing at `autonomous`. You approve the block's text, but its commands run what the main branch holds, its scripts and build files included, which the builders wrote and the reviewers checked, and the git-ignored files of your checkout, such as installed dependencies. Approve only a block whose effects you would accept from any landed commit.
- **Unix sockets.** A worker can connect to the sockets your programs listen on, such as a Docker daemon's or an ssh-agent's: run containers through it, or sign with the keys you loaded. Stop them, or unload the keys, while the factory works if that matters to you.

The design's section 15 ([docs/design/design.md](docs/design/design.md)) has the reasoning and the rest of the accepted limits. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Development

```sh
npm ci
npm test
npm run typecheck
```

The tests use temp folders, a temp `HOME` and a stand-in `claude`: they never run the real one, install a plugin, or touch your `~/.claude`, `~/factories`, `~/.factory-worktrees` or `~/.config`. The sandbox tests run only on macOS. [CONTRIBUTING.md](CONTRIBUTING.md) has the conventions.

**After a Claude Code upgrade,** re-run the probes in [docs/verified-cli.md](docs/verified-cli.md) ("How the probes ran", with the probe plugin in `test/fixtures/probe-plugin/`), and update each section whose answer changed. The runner, the sandbox profile and the skills rely on what they found. The probes run the real `claude`, so they cost a little.

**The end-to-end trial** is [trial/runbook.md](trial/runbook.md): a toy project run through the factory with real sessions, then checked with `node test/trial/check-trial.ts --workspace <dir>`.

**The design and the plan** the plugin was built from are in [docs/design/](docs/design/design.md).

## License

MIT. See [LICENSE](LICENSE).
