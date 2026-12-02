# software-factory

A Claude Code plugin that sets up a software factory for a project, and runs the project through it.

You talk to one Claude Code session, the coordinator. It holds the intake with you, then hands the work to worker sessions, one per role: an architect, a builder, reviewers, a scenario writer and a verifier, among others.

- **Isolated workers.** Each worker runs unattended in a macOS sandbox, in a private clone of your product repo, and sees only its brief, its role prompt and that clone.
- **Reviews by other agents.** Every task is reviewed by an agent that didn't write it. In the fuller factories (the `product` and `critical` shapes), each milestone also gets architecture and security reviews, and the whole branch a final review before merge.
- **Hidden acceptance scenarios.** In those shapes, a scenario writer turns the approved design into acceptance scenarios that the builders never see, and a verifier runs them against each milestone's build. A leak guard checks every branch before it is merged.
- **Adjustable autonomy.** You choose which decisions wait for you: all of them, only the major ones, or none, for the whole project, a milestone or a few hours. At `autonomous`, the default, the factory works on its own from the design to a local deploy, apart from a few git steps that still ask ([Quick start](#quick-start) says which), and a board of three or five reviewer seats decides each major question. Every decision is a line in its decision log, for you to read back. Some things always wait for you, whatever the level: a push to a public remote, a production or public deploy, a force-push, tags and releases, sudo, credentials, spending money, deleting data or history, and a change of direction.

## Status

Version 0.3.0. The plugin is built and reviewed, and its tests pass, but it has not yet been proven in a full real trial: a project run from intake to merge with real sessions. The first trial ran on 0.1.0 and stopped before the first builder; the re-trial and the onboarding trial are to run on this release candidate, 0.3.0. 0.3.0 is a release candidate: its Copilot leg, workers on GitHub's Copilot CLI, is still the owner's trial, to run on this release candidate. The Keychain denial's probe, [C17](docs/verified-cli.md#c17-the-keychain-denials-positive-control), passed once, on the owner's Mac on 2026-12-01, on Copilot CLI 1.0.117 with the owner's own `copilot login`: one run, on that Mac and that Copilot version, and it shows nothing about Claude workers ([Workers on Copilot](#workers-on-copilot), item 6). The trial kit is in [trial/](trial/runbook.md).

Workers on GitHub's Copilot CLI, described below, are in 0.3.0 (see the [changelog](CHANGELOG.md)); 0.3.0 is a release candidate until the owner's trial: no real Copilot run has yet gone through the factory as a whole (C17, the Keychain probe, has passed once: see Status).

## Requirements

- macOS. The workers' sandbox is `/usr/bin/sandbox-exec`, so no other system is supported.
- Node 26.3 or newer.
- Claude Code. What the plugin relies on was verified on version 2.1.332 ([docs/verified-cli.md](docs/verified-cli.md)).
- git 2.40 or newer.
- The superpowers plugin. Setup installs it when it's missing.
- A Claude subscription login for the workers' own config folder (see [The workers' login](#the-workers-login)).
- Optionally, GitHub's Copilot CLI, only for roles you set to run on it. What the plugin relies on was verified on version 1.0.117 ([docs/verified-cli.md](docs/verified-cli.md), its Copilot part). It needs a paid Copilot plan on your GitHub account and a fine-grained token of that account ([Workers on Copilot](#workers-on-copilot) says what the token exposes).
- The models, by default: Sonnet for the builders, Opus for the architect, the code reviewers (the task and final reviewers) and the testers (the verifier and the scenario writer), and Fable for the design checker, the design, architecture and security reviewers and two of the decision board's seats. Without Fable, put `engines.claude.fable: none` (or the old `models.fable: none`) in your profile: those roles then run on Opus at `xhigh`, whatever effort they had.
- Auto mode, which your account has to offer: workers run unattended with `--permission-mode auto`.
- Claude Code's own Bash sandbox off in the coordinator's session: the factory starts each worker in a sandbox of its own, and can't from inside another.
- The coordinator runs in `acceptEdits`, which the workspace's settings set, with the plugin's allow rules for the commands it runs. A `git push`, and any command no rule covers, still asks ([Quick start](#quick-start), step 3).

Setup's `factory-init` prints a `check` line each for Node, git, `sandbox-exec`, Claude Code and Copilot (`check copilot:`, its version, or `not installed (optional)`), whose versions it compares with the verified ones, and, with Copilot installed, `check copilot-login:`, the state of its token file ([Copilot's token](#copilots-token)). They inform, and refuse nothing. A factory tool run with no Node on the `PATH`, or an older one, says so and exits 69.

## Install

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

The plugin's version is pinned in its manifest, so a new release reaches you only when its version changes. To move to it:

1. **Wait until no run is live** in any workspace: the briefing lists each live run as `Still running:`. A live run was started from the old copy, and an update in mid-run can take its files away.
2. **Update**, in a terminal (`claude plugin update` has no session form), and check:

   ```sh
   claude plugin marketplace update software-factory
   claude plugin update software-factory@software-factory
   claude plugin list --json
   ```

   The update says `updated from <old> to <new>`, and the list's entry for `software-factory@software-factory` shows the new `version`. For a GitHub install, its `installPath` most likely ends in that version, with the old version's folder staying in Claude Code's cache (inferred from the cache's layout, not probed).
3. **Restart every coordinator session**: `/exit`, then `claude` in the workspace again. A running session keeps the old copy, its tools and its skill, until it restarts. `/reload-plugins` doesn't stand in for the restart: it picks up a changed `hooks.json`, and a folder install's changed manifest, but its move of a session to an updated copy isn't verified.
4. **Upgrade the workspace when the briefing asks.** In the new session, the briefing says `upgrade: <n> migration(s) pending` when the new version changes what a workspace holds, and `factory-run` and `factory-guard` refuse (`upgrade-pending`) until it is upgraded. The coordinator then runs `factory-upgrade --dry-run`, shows you each migration, the files it would change and its notes, and runs the upgrade at your yes; the real run asks for permission as well. The release's changelog entry starts with its **Upgrade** line, which says what changes, and every default that now checks less.

**Going back.** No migration has a reverse. With no run live and the coordinator's session closed, revert the workspace's upgrade commit, the one whose subject is `upgrade: <from> → <to>` (`git revert` makes a new commit, so no history is lost), and install the older version from a clone of it, added as a folder marketplace, as [trial/runbook.md](trial/runbook.md) does in its step 1. Releases are tagged `software-factory--v<version>` from 0.2.0 on; 0.1.0 was never tagged, so to go back to it, clone the repo at commit `f4ac558`, the last 0.1.0 commit on `main`. The workspace's revert is:

```sh
git -C <workspace> log --oneline --grep='^upgrade: '
git -C <workspace> revert <commit>
```

A workspace upgraded by a newer plugin than the one installed is refused (`workspace-newer`), and the briefing says so: install that version or a newer one, or go back.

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

   The first time, accept Claude Code's trust prompt for the workspace: until the folder is trusted, its allow rules are ignored. The coordinator runs in `acceptEdits`, with allow rules for the commands it runs and its integration worktree as an additional folder, so edits and file commands there go through; a `git push`, and any command no rule covers, still asks. In an unattended autonomous run, these still ask, because git's arguments could make them write files, run programs or move other branches, and no rule can be made safe for them: `git log`, `diff` and `show`, `git worktree add` and branch deletes. Three of them come up in ordinary work, so know them before you leave a run alone: the baseline `git diff` the coordinator runs at each merge gate of a repo that was onboarded (a repo with a test baseline), and `git worktree add`, once, which makes the integration worktree at a new project's first promotion (an onboarded repo gets it at onboarding), stop the run at that step until you answer; and branch deletes never stop it, since the coordinator leaves them to you and lists the merged `factory/*` and `work/<slug>` branches, with the `git branch -d` command, in each milestone summary and the end-of-work message. A work branch is made by `factory-branch`, the landing onto your main branch by `factory-land`, and the push to a private remote you named by `factory-push`: narrow tools that each build their one git command themselves, so they don't ask. `factory-deploy` runs only the local deploy commands you approved, so it doesn't ask either. Keep only absolute folders in your `PATH`: a relative entry, such as `.` or `./node_modules/.bin`, would let a program planted in the workspace stand in for a command the rules allow.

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

#### Copilot's token

Only roles you set to run on Copilot need this. A Copilot worker logs in afresh in each run, from a token file of yours, `~/.config/software-factory/copilot/token`, into a Copilot home of the run's own; it never sees your own `~/.copilot`.

Before you set any role to Copilot, know what its Keychain denial has shown. A sandbox test checks the profile's file deny on a stand-in Keychain file, and the owner-run probe [C17](docs/verified-cli.md#c17-the-keychain-denials-positive-control), which ships with this release, passed once, on the owner's Mac on 2026-12-01, on Copilot CLI 1.0.117: the Copilot probe profile kept a login held in the Keychain out of reach of a Copilot worker's nested `copilot`. That is one run, on that Mac and that Copilot version; it shows nothing for another Copilot version, another Mac or a login made another way, and nothing about Claude workers. So Copilot workers ask nothing special of you. But keep no `copilot login` of your own on this Mac, because of the Claude workers, which keep their reach into the Keychain: sign out with the CLI's own logout (`/logout` in a `copilot` session, or `copilot logout` if your version has it), then check that Keychain Access holds no `copilot-cli` item and delete any that is left ([Workers on Copilot](#workers-on-copilot), item 6). And re-run C17 after a Copilot CLI upgrade, as its section says: it needs a `copilot login` of your own for the probe's run, and no workers' token; sign out again after it. A C17 PASS covers Copilot workers only; the Claude rule (README, Pushing with another app's token) stands whatever C17 shows.

1. **Make a fine-grained personal access token** on GitHub, on the account that has the paid Copilot plan: resource owner, your personal account; repository access, "Public repositories" (read-only); account permissions, "Copilot Requests", which offers only Read-only, and nothing else; and a short expiry of your choosing. A token made on an account on the Copilot Free plan logs in, but on the tested seat it saw only "Copilot Fusion", and every named model was "not available".
2. **Store it**, in a terminal of your own, never in a Claude Code session and never as a `!` command. This reads the token without echoing it, and writes the file readable by you alone:

   ```sh
   ( umask 077 && mkdir -p ~/.config/software-factory/copilot && read -rs t && printf '%s\n' "$t" > ~/.config/software-factory/copilot/token )
   ```

   The file must be one line starting `github_pat_`, a regular file (not a link) owned by you, with no group or other permission bits, and at most 4 KiB. Otherwise it is `unusable`, or `missing`, and a run of a Copilot role refuses with `engine-logged-out`.
3. **Check it**, from a session in the workspace: with Copilot installed, `factory-init --check-login` also prints `check copilot-login: ok`, `missing` or `unusable`, with why when it is unusable, never the file's text. It checks only the file's form, never whether GitHub accepts the token: that shows only when a run of a Copilot role logs in.
4. **Copy the model table** into your profile, `~/.config/software-factory/profile.md`, which a new profile holds commented out (a profile from before has none). Your account's default model may not be Claude (on the tested seat an administrator set another), so every run names its model, and a Copilot role whose model has no line is refused `model-unmapped`, whose advice points here. The ids are Copilot's names for each model, and differ by plan; these are the tested seat's:

   ```text
   engines.copilot.models.sonnet: claude-sonnet-5.5
   engines.copilot.models.opus: claude-opus-5.5
   ```

   The tested seat had no Fable on Copilot, so the defaults set `engines.copilot.fable: none`: a Fable role on Copilot runs on Opus at `xhigh`. If your account has it, set `engines.copilot.fable: available` with an `engines.copilot.models.fable` line.
5. **Choose the roles** with a line each in your profile or a project's `factory.md`, as `roles.builder.engine: copilot`. The coordinator may propose it, and the choice is yours.

## How it works

**The workspace and the repo.** Each project has two folders. The product repo holds what every worker may read: the approved design and plans, the code and the tests. The workspace, `~/factories/<project>`, is the coordinator's alone: proposals not yet approved, the hidden scenarios, the reviewers' reports, the ledger, the decision log, the metrics and the settings. When a design or plan is approved, the coordinator copies it into the repo. The repo never mentions the workspace, the reviewers or the scenarios.

**Roles and clearances.** The coordinator starts each worker with `factory-run`, which gives it a fresh clone with no remotes, a sandbox profile and a clean environment. Roles are open or hidden:

- **Open** roles (architect, design checker, builder, task reviewer, stand-in builder) may know that tasks are reviewed. Nothing they are given tells them of the milestone reviewers, the scenarios or the workspace, and the runner refuses to hand them hidden material. A worker that lists your processes can still see role names and the workspace's path in other runs' command lines and environments, a known limit (below).
- **Hidden** roles (design reviewer, architecture reviewer, security reviewer, scenario writer, verifier, final reviewer, and the decision board's seats) get the workspace material their own job needs, and nothing else.

A finding reaches a builder only as an ordinary task: what's wrong, where, and the behaviour expected. By default the builders run on Sonnet at `high`; the architect and the task and final reviewers on Opus at `xhigh`; the design checker and the design, architecture and security reviewers on Fable at `high`; and the verifier and the scenario writer on Opus at `medium`; the board's seats are below. With `engines.claude.fable: none` (or the old `models.fable: none`), the Fable roles run on Opus at `xhigh`, whatever effort they had. A model is `sonnet`, `opus`, `fable` or a full `claude-sonnet-*`, `claude-opus-*` or `claude-fable-*` name, and Haiku is refused; nothing lowers a model on its own, so only you do, with a line in your profile or a project or with `--model`. A raise, as a hard task's builder moved to Opus, is a small change the coordinator may make on its own at `major-decisions` and `autonomous` ([learning.md](skills/factory-coordinator/references/learning.md)). A role's effort is set on every run, and a role of kind `builder` never runs on Fable (`fable-implements`).

**Engines.** A worker runs on an engine, the CLI that drives it: Claude Code, the default, or GitHub's Copilot CLI. Each has its own module in `src/engines/`. A role's engine is `roles.<role>.engine`, else `engine`, else `claude`, and choosing it is yours: the coordinator may propose one, and never moves a role on its own, to get round a refusal or a usage limit included. The isolation is the same on both: the sandbox, the clean environment, the clone with no remotes, the reviews and the guard. A Copilot worker runs with its model and effort named, every tool allowed but four denied commands, no built-in MCP servers, no auto-update and no custom instructions; its role is the staged `.factory-input/role.md`, which a fixed prompt names. That is not a system prompt: in the probe (C8) a clone's contradicting `AGENTS.md` wasn't followed, and a clone's `CLAUDE.md` wasn't tested. A Copilot run's usage is counted in Copilot's premium requests, not dollars.

**The lifecycle.** Intake with you, then, for a new project, a check of its toolchain, then a design (drafted by the architect, checked and reviewed), a plan, and the hidden scenarios. Then each milestone: tasks, each built and reviewed with fix rounds; architecture, security and verifier checks on the milestone, where the shape runs them; triage; fixes; metrics and a summary. Then a final review of the whole branch, and the merge. The ledger records every step, so a session that ends, or a usage limit, loses nothing: the next session resumes from it. The coordinator's skill, [skills/factory-coordinator/](skills/factory-coordinator/SKILL.md), has each step in its references.

**Small work after the first merge.** Each piece of work gets a size at its intake, which the coordinator proposes from `intake.default-size` and you confirm. Once the project has had a first piece of work merged, a `small` one takes the light lane ([references/small-work.md](skills/factory-coordinator/references/small-work.md)): a short intake; a change note of about 60 lines from the architect, in place of a design and a plan; a builder, the task review and its fix rounds; the guard; one suite run at the work's head; and the merge. That is four runs, plus two for each fix round, with no scenarios, milestone checks or final review. Medium and large work, and every project's first piece of work, take the full lane.

**The toolchain.** Before a new project's first design, a builder run checks its toolchain: it makes the smallest project of that kind in its temp folder, builds and tests it in the sandbox, and reports, for each command, whether it worked, worked with given flags, was refused by the sandbox, or needs a service outside it. In a repo that already holds work, onboarding's test baseline does the same. Commands that work go into the repo's `CLAUDE.md`. What can't run in the sandbox, such as simulator tests, becomes a host-only check, listed in `CLAUDE.md` with its command: the coordinator asks you to run it in a terminal of your own at each milestone summary and before a merge, and your answer is its evidence. A cache that has to last between runs becomes a [`sandbox.writable`](#configuration) entry you add to your profile.

**Onboarding.** A repo that already holds work, or a folder with code, is onboarded once, before the first intake. The architect surveys the code as it stands and writes two drafts: a document of the current system (what it is, how to build, run and test it, its layout, interfaces and conventions, its risks) and a proposed `CLAUDE.md`, which keeps every line of an existing one and only adds. The design reviewer checks both against the code, and a builder records a test baseline: which tests pass, fail or can't run today. In a small repo, under 200 tracked files, the survey and the baseline run at once, with no separate review of the survey, since you read both drafts and the baseline anyway; the coordinator says so in one line, and you can ask for the review. You always approve the result, whatever the gates say, and it lands on the main branch as `current-system.md` and the repo's `CLAUDE.md`, by a fast-forward. From then on, every design is a change to that current system, about a third of each milestone's scenarios cover the existing behaviour it could break, and a test the baseline already lists as failing is not reported as new breakage. In a large repo, 2,000 tracked files or more, or manifests in several folders, the coordinator may ask you for a [`scope`](#configuration), one folder to focus on, unless setup's `--scope` named one already.

**Text the repo already holds.** Words, ids and passages that the repo's tracked files already hold at a check's base never trip the leak checks: they are let through as if `guard.allow` listed them. The coordinator shows you the hidden words your repo already uses once, at onboarding (`factory-guard --base-words`), and records any that enter later. The one exception is a hidden scenario whose id or made-up values the repo already holds: the guard reports it as `scenario-in-base`, and the scenario writer revises it, or, for an id the repo holds, it passes only by a `guard.allow` entry you approve.

**Levels of independence.** `autonomy` names which decisions wait for you: `all-decisions`, `major-decisions` or `autonomous`, the default. The old names, `guided` for `all-decisions` and `balanced` for `major-decisions`, still work until 1.0. Each level is a preset of gates, the lifecycle's fixed checkpoints (design, plan, scenarios, intent questions, milestone summaries, merge, new features), each of which can be set on its own, and a route for every other decision the coordinator makes. A decision is major when it is hard to undo, changes the approved design, the scope, an interface or a data format, trades off security or privacy, adds a dependency or an outside service, drops a requirement or a scenario, or overrides a reviewer; when the coordinator is unsure, it is major. At `all-decisions`, a minor decision is made and shown to you at once, and you can reverse it; a major one waits for you. At `major-decisions`, a minor decision is made and listed in the summaries; a major one waits for you. At `autonomous`, a minor decision is made and recorded, and a major one goes to the decision board.

You can also set a level for a while, in your own words: "autonomous for M3", "for this piece of work", "for the next 4 hours", or "ask me everything for this design". The coordinator records it in the workspace's `autonomy-window`, and at the window's end the factory goes back to its own level, with a digest of what was decided meanwhile. Only you open a window, and a gate line you set yourself still holds inside one.

**What `autonomous` does on its own.** Apart from the steps above that ask, it works through a piece of work without you: it designs, builds and tests; it makes the work branch with `factory-branch`; it lands the work on your main branch with `factory-land` once the merge gate passes; it pushes the main branch with `factory-push` to the remote that `push.remote` names in the project's `factory.md`, only when each of that remote's URLs is on `push.private-remotes` in your profile and, when `gh` can tell, GitHub says it is `PRIVATE`; and it deploys on this Mac with `factory-deploy`, running only the `## Local deploy` block of the repo's `CLAUDE.md` whose sha256 you approved on `deploy.local.approved` in your profile. It lands, pushes and deploys without asking while the merge gate is the coordinator's, at `autonomous` or in a window at it; the gates of the design, the plan and the scenarios hold at their levels, and only making the work branch checks no gate. At the other levels, the landing waits for your yes, the coordinator asks you for the push with it, and the deploy is yours. An intent question that the design, the intake and `preferences.md` don't answer is decided by its class: a minor one by the coordinator, on record, a major one by the board, and one about direction by you.

**What always waits for you,** at every level: a push to a public remote, or to any remote whose URL isn't on your list; a deploy to production or anything public; a force-push, a push of another branch, tags and releases; sudo and credentials; spending money beyond the AI calls; deleting data or history; and a change of the project's direction, meaning its platform, main technology or scope, or a design decision you made. At `autonomous`, a question of direction pauses only the work that depends on it. A changed deploy block comes back to you before it runs. Your one-time approvals, `push.private-remotes`, `deploy.local.approved` and `sandbox.writable`, count only in your profile, which the coordinator can't edit without a prompt.

**The decision board.** At `autonomous`, each major decision goes to a board of seats, hidden reviewer roles that judge and never implement: `board-product` weighs what you want for the product, on Opus; `board-architecture` weighs the architecture and how easy the decision is to undo, on Fable; and `board-risk` weighs security, data and cost, on Fable, all three at `xhigh` effort. At [`board.size`](#configuration) `5`, the `critical` shape's, a second risk seat and a second architecture seat join them, on Opus. Each seat votes, and ranks every option by how easy it is to undo. A unanimous first round decides; otherwise a second round reads every seat's report and votes again. The majority wins. With none, the option among those tied for the most votes that the architecture seats rank easiest to undo wins, and a tie there too waits for you. A board takes three runs when its first round agrees and six when it doesn't, five and ten at five seats. It never decides anything that always waits for you.

**The decision log.** Every decision, yours included, is one line in the workspace's `ledger/rulings.md`, with an id, a class and who decided:

```text
- <date> [<context>] D<NNNN> <class> <who>: <what> — <why> — <cost if wrong>
```

The class is `minor`, `major` or `floor`, the last for what always waits for you, and who is `owner`, `coordinator` or `board`; a board's line ends with its votes and its dissent, as `— votes 2–1, dissent: board-risk`, and one that took several findings has a line for each, with the finding's id after the decision's. There is no command to learn: from the workspace, `grep` reads it back, the major decisions first, then the board's:

```sh
grep -E ' D[0-9]{4} ([A-Z]+-[^ ]+ )?major ' ledger/rulings.md
grep -E ' D[0-9]{4} ([A-Z]+-[^ ]+ )?[a-z]+ board: ' ledger/rulings.md
```

Ask the coordinator for a milestone's decisions, or reopen one by its id: a new decision then replaces it, or, when work already builds on it, it is a change of course. Older lines, from before decisions had ids, stay as they are.

**Shapes and stages.** After the first intake, the coordinator proposes this project's factory from one of four shapes: `prototype`, `tool`, `product` or `critical`, from the lightest process to the most careful. Task reviews run in every shape. `product` and `critical` run every check: the milestone reviews, the final review, the scenarios and the verifier, and `critical` adds a security review of every design and deeper scenarios. `prototype` and `tool` turn some of those off. A project also has a stage, `exploring`, `building`, `hardening` or `maintaining`, and each stage adjusts the settings: `exploring` turns the scenarios and the architecture review off, and `hardening` deepens the scenarios and the security review, for instance. You confirm every stage change.

**Learning.** The coordinator keeps what you want for the project in `preferences.md`, and holds a short retrospective at each milestone's end. It then adjusts the factory: a model or effort raised where work kept failing, a check added where bugs escaped, a gate loosened where you always approved. Small changes follow your level; bigger ones, such as removing a check or adding a role, go to you. Every change is recorded in `factory-changes.md`. Nothing learned changes what always waits for you. The details are in [references/learning.md](skills/factory-coordinator/references/learning.md).

## The tools

The coordinator runs these as bare commands from the workspace: the plugin's `bin/` is on its Bash tool's `PATH`. From a terminal of your own, run them by their path in the installed plugin's `bin/`: for a GitHub install that is `~/.claude/plugins/cache/software-factory/software-factory/<version>/bin/`, and `claude plugin list --json` prints the folder as `installPath`. Each prints its usage on a usage error, and exits 64.

```text
usage: factory-run <role> --brief <file> --base <commit-ish> [--run rNNNN] [--input <path>]… [--model M --effort E]
            [--milestone <id>] [--work <slug>] [--task <n>|F<n>|suite] [--workspace <dir>] [--keep] [--spike] [--dry-run] [--simulate-limit-after <s>]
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
usage: factory-merge <run-id> | --main <slug> [--workspace <dir>]
usage: factory-push [--workspace <dir>]
usage: factory-deploy [--workspace <dir>]
usage: factory-upgrade [--dry-run] [--workspace <dir>]
usage: factory-briefing [--hook | --take-lease] [--workspace <dir>]
```

- `factory-run` starts one worker, in its sandbox and its private clone, and waits for it, for at most the run's time cap ([`timeout.minutes`](#configuration)). `--dry-run` prints what it would do and makes nothing. `--simulate-limit-after` is for the trial only. `--close` records that the coordinator dealt with a run that didn't end `done`; of a `done` run, it only empties a temp folder that still holds something. `--stop` stops a live run: it checks that the run's runner is alive and is that run's own, sends it a stop, and prints `run <id>: stop sent`; the run then ends `stopped`, with its branch brought back. Send it once and wait: a second stop kills the worker's processes at once. `--leftovers` lists what runs left behind, and removes nothing: the clones kept in `~/.factory-worktrees/<project>/`, each with its run's state, `unscrubbed` when a Copilot run's temp folder still holds something, its login perhaps (which `--close` then empties, or refuses `scrub-incomplete` while it can't), and the `factory/*` and `spike/*` branches, each marked merged or unmerged into the main branch. Its exit codes are in [references/runs.md](skills/factory-coordinator/references/runs.md).
- `factory-init` makes a project's workspace and repo; setup runs it. `--scope` names a folder of the repo, relative to its top, as the factory's scope, for one part of a monorepo: `--repo` is then the repo's top folder. `--git-preview` lists what a first commit of a folder that isn't a git repo yet would hold, by name and size only, and flags likely secrets, build output, large files and nested repos. `--git-init` then makes that folder a repo in place, on `main`, with one commit of what the preview listed, made with your own git identity, and adopts it. It refuses while a flagged path would be committed, unless `--accept-flagged` is given, and on failure removes the `.git` it made and nothing else.
- `factory-guard` is the leak check of a range of the product repo. It names each hit by its kind and place, never the text it matched. Text already in the tracked tree at the range's base is let through. `--base-words` lists, for a commit, the hidden words its tree holds and a count of its id-shaped strings: the ones that check lets through. `--words` lists the hidden words a file holds that `guard.allow` doesn't already let through, so the coordinator can propose your product's own words as entries at the intake.
- `factory-config` shows, gets and checks the layered settings.
- `factory-metrics` counts runs and worker time from the run records, and only reads them. `--work` gives a piece of work's runs by role and state, its worker time and reported cost, then its runs and worker time per milestone and for the runs with no milestone (the design, the plan, the final review, the merge check). `--milestone` gives the same for one milestone. `--all` gives a line per piece of work, with runs from before 0.2.0, which name none, as `unrecorded`. When a run counted ran on an engine other than Claude, `--work` and `--milestone` add `runs by engine: claude <n>, copilot <m>` and `usage: <n> premium requests`, or `usage: none recorded`, and `--all`'s line gains its usage. The reported cost stays Claude's, in dollars: Copilot gives none, and of its usage only the premium requests are read, so `AI credits` never shows for a Copilot run yet.
- `factory-plan` reads a plan. `check` prints its outline, each milestone with its tasks, and refuses a plan whose task numbers repeat, with a task outside every milestone or a code fence that never closes. `task` writes one task's text to a file in the workspace's `briefs/` folder, for its builder's brief, and refuses any other place, a `.git` or `.claude` folder, a symlink, a pipe or a file with a second link (`out-outside`).
- `factory-tally` counts a decision board's votes, from the `tally.md` in the decision's folder, `reviews/decisions/<id>/`, and prints one result line per question: the winning option, its votes and the seats that dissented, as `result: B — votes 2–1, dissent: board-risk`, or `result: paused (tie)`. With no majority, only the options tied for the most votes are candidates, and the one the architecture seats rank easiest to undo wins; if they still tie, the decision waits for you. It writes the same lines at the file's end, in place of a previous count's. It refuses a file not in the board's form, with prose in it, a seat that doesn't rank every option, a label given twice, tables of different seats, a board of other than `board.size` seats or a title naming another decision than its folder (`tally-format`), and any file but a decision's `tally.md`, a symlink, a pipe or a file with a second link (`tally-outside`).
- `factory-branch` makes a piece of work's branch, `work/<slug>`, from the main branch in the coordinator's integration worktree, `~/.factory-worktrees/<project>/integration`, and switches that worktree to it. It takes only the slug, letters and digits, and builds its one git command itself, with your repo's own hooks folder pinned, so no git option can widen it. It refuses while the integration worktree isn't there or has changes (`no-integration`, `integration-dirty`), when the branch exists already (`branch-exists`), and in a workspace that needs an upgrade or was upgraded by a newer plugin (`upgrade-pending`, `workspace-newer`).
- `factory-land` lands a piece of work: it fast-forwards your main branch to `work/<slug>` in your main checkout, once the merge gate has passed. It lands the very commit its guard checked, by its sha, even if the branch moves meanwhile. It takes only the slug and builds its one git command itself, with your repo's own hooks folder pinned. It never stashes, and an ignored file of yours that the landing would overwrite fails it. It refuses while a run may be live (`run-live`), while your checkout isn't on the main branch or has anything uncommitted, untracked files included (`not-on-main`, `checkout-dirty`), when the branch is missing, isn't a fast-forward of the main branch or holds nothing new (`no-branch`, `not-fast-forward`, `nothing-to-land`), and when the guard finds anything in what would land (`guard-hit`), naming only how many hits and their kinds.
- `factory-merge` merges one run's branch onto its piece of work's branch, `work/<slug>`, in the integration worktree: it takes only the run id, reads the slug from the run's record, and builds each git command itself, with your repo's own hooks folder pinned; the merge, and every check of the run and of the work branch it merges onto, run under the runs' lock, and a held lock is waited for, then refused (`lock-busy`). It merges the run's recorded head by its sha, never as a fast-forward, and records the merge in the run's `run.json`; a second call prints `already merged`. It refuses, with nothing written, a run that is unknown, has a malformed record, is live, a spike's, of no work or with no head (`unknown-run`, `bad-run-record`, `run-live`, `not-mergeable`, `no-head`), an integration worktree that isn't there, isn't on the work branch or has changes (`no-integration`, `not-on-work`, `integration-dirty`), a head already on the work branch that it doesn't adopt (`in-work`, below), a merge on the work branch that no record names (`unrecorded-merge`), a branch that holds own commits of a run that isn't on this run's line (`sibling-ancestor`; the run's own fix rounds and continue runs are on its line), a conflict (`merge-conflict`), a change to the approved plan's copy (`plan-drift`), and anything the guard finds in what would be merged (`guard-hit`). A git failure is `git-failed`: a merge that fails is undone with `git merge --abort`, and when that fails too it says so and sends you to the integration worktree. After a crash between its merge and the record, or a merge you made by hand, it adopts a merge of the run's head already on the work branch when it is the only one, exactly git's merge of the head, no run's own commit, and passes the commit-set, plan and guard checks as of its first parent: it records that merge and prints `<run-id> T<n> adopted <sha7>`. A fast-forward, a merge with more in it, or a merge of another branch that brought the head in is refused `in-work`, and a merge of the head that fails a check is refused `in-work` with that check's reason; nothing is written. `factory-merge --main <slug>` brings the main branch's tip into `work/<slug>` in the integration worktree, under the same lock and with the same checks of the worktree and of unrecorded merges and the same merge controls, with no guard scan and no record: it prints `up to date` when the work branch already has it, `<main-branch> <sha7> brought into work/<slug> in <sha7> onto <sha7>` after its merge, and refuses a conflict (`merge-conflict`) with nothing written.
- `factory-push` pushes your main branch, and nothing else, to the one remote `push.remote` names, with no force, no tags and no other branch. It takes no argument but `--workspace`, and builds its one git command itself, with your repo's own hooks folder pinned. It pushes only while `gates.merge` is `coordinator`, and only to a remote you confirmed private: each URL a push to that remote goes to, as git works them out, with your `insteadOf` and `pushInsteadOf` rules applied, must be on `push.private-remotes` in your profile, and, when `gh` is installed, GitHub must still say a GitHub remote (`github.com` or `ssh.github.com`) is `PRIVATE`. An ssh host alias of yours isn't recognised as GitHub, so for it your list alone decides. It never prints a remote's URL, and refuses a URL that holds a credential: keep credentials in a credential helper, not in the URL. The push runs with no terminal and no credential prompt, and is stopped after 10 minutes (`push-timeout`). It refuses with `gate-owner` whenever `gates.merge` isn't `coordinator` (below `autonomous` by default; a `gates.merge: owner` line refuses even at `autonomous`), `no-push-remote` when `push.remote` is empty, `remote-credentials` for a URL with a credential in it, `no-such-remote` when your repo has no remote of that name, `public-remote` for a remote not on your list or one GitHub calls public, `visibility-unknown` when `gh` can't say, `push-rejected` when the remote's main branch holds commits yours doesn't, and as `factory-land` does while a run may be live or your checkout isn't ready (`run-live`, `not-on-main`, `checkout-dirty`).
- `factory-deploy` runs the local deploy commands you approved, and nothing else: the first `sh` block under `## Local deploy` in your repo's `CLAUDE.md`, as your main branch's commit holds it, never your checkout's copy or another branch's. It takes no argument but `--workspace`. It runs only while `gates.merge` is `coordinator`, and only a block whose `<repo>:<sha256>` is on `deploy.local.approved` in your profile: `<repo>` is the absolute path of the repo the workspace recorded as its own (`factory.repo`, which the coordinator can't edit, so a project name in `factory.md` can't borrow another project's approval), and `<sha256>` the sha256 of the block's exact text. Each command line runs in turn as a separate `/bin/sh -c`, so no line continues onto the next, in your main checkout, with your environment less the factory's own variables and any exported shell functions, no terminal, and a cap of `deploy.timeout-minutes` (10 by default); blank lines and `#` comments are skipped. Whatever a line leaves running in its own process group is stopped when it ends, so a server starts itself detached (`docker compose up -d`, a LaunchAgent). The commands' output goes to `runs/deploy-<YYYYMMDD-HHMM>.log` in the workspace, which git ignores; the tool prints only each line's number, exit and duration. It refuses with `deploy-unapproved` for a block you haven't approved, printing the block and the approval it needs, `no-local-deploy` when there is no block or no command in it, `deploy-unreadable` for a line that can't run as it reads (a character other than a tab or printable ASCII, a trailing `\`, or a here-document's `<<`), `deploy-log` when the log can't be opened, `gate-owner` whenever `gates.merge` isn't `coordinator`, and as `factory-land` does while a run may be live or your checkout isn't ready (`run-live`, `not-on-main`, `checkout-dirty`). A line that fails stops the deploy (`deploy-failed`, exit 1), and so does one past its cap (`deploy-timeout`, exit 1), naming the line.
- `factory-upgrade` brings a workspace up to date with the installed plugin: it runs the workspace's pending migrations, by their ids, in order, and records each in the workspace's `factory-version`. It refuses while a run is live, holds the runs' lock throughout, commits the workspace before and after, and adds a ledger entry. It never writes into the product repo: what it finds there it only reports, as a repo note. `--dry-run` prints each pending migration, the files it would change and how, and its notes, and changes nothing. With nothing pending it prints `nothing to do`, and, when the workspace has changes not yet committed (a previous upgrade that failed at its last commit, say), a note to commit them.
- `factory-briefing` is the start-up briefing; the session-start hook and the coordinator's check-ins run it. The hook also takes the workspace's lease, so a second coordinator session there is told it is read-only; `--take-lease` takes the lease over once the other session is gone.

## Configuration

Settings come in layers, later ones winning: the plugin's defaults ([defaults/factory.md](defaults/factory.md)), your profile, the project's shape, and the project's `factory.md`. To see every setting with the layer it came from, run this in a workspace:

```sh
factory-config show
```

- **`factory.md`**, in each workspace, is that project's factory: the repo, the stage and shape, the roles with their models and efforts, the gates, parallelism and the sandbox settings. The coordinator edits it with you, and records each change.
- **The repo it was made for.** `factory-init` also records the product repo in the workspace's own `.git/config`, as `factory.repo`, where the coordinator can't edit it, and the tools that run git in the repo refuse (`repo-mismatch`) while `factory.md`'s `repo` names another. If you move the repo, change `repo` in `factory.md`, then run this yourself, in a terminal, with the workspace's path (`~/factories/<project>` by default) and the repo's new one: `git -C <workspace> config factory.repo <repo>`. The project's name is recorded beside it, as `factory.project`, and `factory-upgrade` refuses (`project-mismatch`) a `factory.md` that names another, or (`project-unrecorded`) a workspace that records its repo but no project, because `factory.md`'s name is trusted only on a first run that records both, and the integration worktree's rules are built from it; if you rename the project, set it the same way, with `git -C <workspace> config factory.project <project>`. The coordinator can't edit `factory-version`, the record of the migrations applied, either: a line removed from it would make `factory-upgrade` run a migration again.
- **Your profile**, `~/.config/software-factory/profile.md`, holds your settings for every project: the level, `engines.claude.fable`, the engines and Copilot's model table, `sandbox.code-root` (the folder that holds your repos, which workers can't read except the product repo), and each role's model and effort. The role lines start commented out, showing the defaults, which already apply. Uncomment only what you mean to pin: a pinned line beats the stage lines.
- **`sandbox.writable`**, the folders workers may write beyond their own, counts only in your profile. It is for a cache that has to last between runs, because fetching it again in every run is too slow, such as one the toolchain check finds; a cache kept per run is better. Every entry is shared by every run of every project, so a worker can leave something there for any later run to find. In a project's `factory.md` or a stage line, `factory-config check` reports it (`writable-outside-profile`) and `factory-run` refuses to start, since the coordinator edits those, and a worker could leave a program in such a folder for the coordinator to run. When a project needs one, the coordinator proposes it to you, and you add it to your profile yourself, or approve the prompt when the coordinator edits the profile at your yes.
- **`push.private-remotes`**, the URLs of the remotes you confirmed private, separated by `,`, counts only in your profile, like `sandbox.writable` (`remotes-outside-profile` elsewhere). `factory-push` pushes without asking only to a remote whose every URL is on it. When a project's repo has a remote, the coordinator proposes it as `push.remote` once, at the factory's design, checks its visibility, and asks you to add a private one's URL here.
- **`deploy.local.approved`**, the local deploy blocks you approved, as `<repo>:<sha256>` entries separated by `,`, where `<repo>` is the absolute path of the project's repo as its workspace recorded it, counts only in your profile (`approval-outside-profile` elsewhere). When a project's repo `CLAUDE.md` gets a `## Local deploy` block, or the block changes, the coordinator shows it to you in full with the line to add. The edit's prompt shows only a hash, so before you say yes, run `factory-deploy --workspace <workspace>` yourself, in a terminal: it refuses, since the block isn't approved yet, and prints the block as the main branch holds it and the exact line to add. Check that the line is the one the coordinator proposed, and your yes to the profile edit is the approval. The block is for this Mac only: never a production or public target.
- **`auto-resume`**, `off` by default, is whether the factory spends your usage pool while you are away. At `off`, a run a usage limit stopped is reported to you and restarts only at your go, and nothing is scheduled. At `on`, it restarts on its own after the limit resets, and the coordinator makes a 20-minute check-in, only while a run is live or limit-stopped, and deletes it once none is. After 3 check-ins in a row that changed nothing, the check-in deletes itself, except while a run waits for its reset. Set it in your profile, or in a project's `factory.md`: the coordinator asks you when it designs the project's factory, and changes it only with you.
- **`autonomy`**, the level: `all-decisions`, `major-decisions` or `autonomous`, the default, in your profile or a project's `factory.md`. `guided` and `balanced`, the old names of the first two, work until 1.0, and `factory-config show` prints the new name. While a window is in force, `factory-config show` names its layer `window`.
- **`engines.claude.fable`**, `available` by default, or `none` for an account without Fable, in your profile: every role whose model would be Fable then runs on Opus at `xhigh`, whatever effort it had, the board's seats included. The old `models.fable: none` still works until 1.0, as `engines.claude.fable: none`: `factory-config check` notes the rename, and `factory-config get models.fable` answers `not-set`. `engines.copilot.fable` is the same for Copilot, and the defaults set it to `none` (the tested seat has no Fable there).
- **`engine`**, `claude` (the default) or `copilot`, the engine every role runs on, and **`roles.<role>.engine`**, one role's, over it. Any other name is `unknown-engine`. A project's `factory.md` may set them, but can only send a role to your own login on that engine and to a model id you mapped; the choice is yours ([Engines](#how-it-works)). A role on an engine with no program is refused `engine-missing`, and one with no usable login `engine-logged-out`.
- **`engines.copilot.models.<model>`**, your table of Copilot's ids, one line per model a Copilot role uses (`sonnet`, `opus`, `fable` or a full `claude-*` name), counts only in your profile (`model-table-outside-profile` elsewhere). An id must be of its model's family (`model-below-floor`), and a role's effort that a mapped id doesn't take is `effort-unsupported`; an id with no verified list of efforts passes, with a note (`effort-unverified`). [Copilot's token](#copilots-token) has the tested lines. Claude Code has no table.
- **`board.size`**, `3` or `5` seats, `3` by default and `5` in the `critical` shape. A smaller board checks less, and a larger one spends more, so a change is yours.
- **`timeout.minutes`**, 120 by default, is the most a run may take; `roles.<role>.timeout-minutes` sets one role's. A run past it is stopped, with reason `timeout`. The coordinator starts it again once, as a continue run, with what it waited on, and a second timeout of the same task comes to you. The briefing shows each live run's age and cap, as `Still running: r0012 builder (47 of 120 min)`. Workers run with `CI=true`, so most test runners skip watch mode and prompts. A raise is yours, since it spends your usage.
- **`intake.default-size`**, `project` by default, is the size the coordinator proposes for a new piece of work: the project's own `size`, or `small`, `medium` or `large`. The `maintaining` stage sets `small`, which sends its work through the light lane. You confirm or correct the size at each intake.
- **`scope`**, in a project's `factory.md` only, is the one folder of the repo, relative to it, that onboarding surveys, baselines and designs for. Empty or absent means the whole repo. It is a focus, never a fence: workers still read the whole repo, and the guard still checks all of it. The coordinator asks for one only when the repo looks like several parts, and writes it with your words.
- **`size`**, in a project's `factory.md` only, is how big the project is: `small`, `medium` or `large`, with no default. The coordinator proposes one at the factory's design, with one line on why, and you confirm it in the same answer. It fills three budgets and the fix-round cap from the defaults' sizes table, each of which any layer may set itself: `budget.design-lines` (300, 800 or 2000), `budget.plan-lines` (400, 1200 or 2500), `budget.review-rounds` (1, 2 or 3 full reviews of the design, and as many of the plan) and `fix-rounds.cap` (3, 5 or 5 fix rounds for a task, after which the coordinator settles each open finding with the breaker rules, as decisions by class). A piece of work has a size of its own (`intake.default-size`, above), and `factory-config get` and `show` take `--size <size>` to show that size's values. The architect is briefed with the budget, a first version over it is sent back once to be cut before any review, and the design reviewer judges the length of what comes after. At the last round, an open Blocker comes to you, and a Major left open is a major decision: the board's at `autonomous`, yours at the other levels. With no `size`, nothing is budgeted, a document gets two rounds, and the fix-round cap is 5. A change of `size` or of a budget is yours. Onboarding's survey keeps its own cap of two revisions, with no budget.
- **Role files.** A project can add a role, or override one of the plugin's, with a file in its workspace's `roles/`. [references/learning.md](skills/factory-coordinator/references/learning.md) has the rules.
- **The start-up briefing** runs only in workspaces that `factory-init` made, which it lists in `~/.config/software-factory/workspaces`, one path per line. It goes into the coordinator's context, not onto your screen. `factory-run`, `factory-guard`, `factory-upgrade`, `factory-plan task`, `factory-tally`, `factory-branch`, `factory-land`, `factory-push` and `factory-deploy` work only in a listed workspace too (`workspace-unregistered`), so a folder a worker could fill with a workspace of its own is never one they act on. `factory-guard --words`, which runs no git and only lists the hidden words a file holds, is the one exception. To stop a retired project's briefing and its runs, remove its line.

## Stopping, pausing and removing

The coordinator stops a run when you ask; every removal below is yours to run, in a terminal of your own. Run the factory's tools there by their path in the plugin's `bin/` ([The tools](#the-tools)), from the workspace.

**Stopping a run** whose work is no longer wanted. It ends `stopped`, its branch brought back; send it once, and wait:

```sh
factory-run --stop <run-id>
```

**Pausing.** Let the runs end, or stop them, then close the coordinator's session, which ends its check-ins. Nothing runs until you start a session in the workspace again, and it picks up from the ledger. To stop a piece of work for good, tell the coordinator: it marks the work stopped and leaves `work/<slug>` for you ([references/changing-course.md](skills/factory-coordinator/references/changing-course.md)).

**What a project leaves behind.** This lists the kept clones and the `factory/*` and `spike/*` branches, merged or not, and removes nothing:

```sh
factory-run --leftovers
```

**Removing a project**, with its session closed and no run live:

1. Take its workspace off the list the briefing and the tools read, `~/.config/software-factory/workspaces`:

   ```sh
   ws=$(cd ~/factories/<project> && pwd -P)
   grep -v -x -F "$ws" ~/.config/software-factory/workspaces > ~/.config/software-factory/workspaces.new
   mv ~/.config/software-factory/workspaces.new ~/.config/software-factory/workspaces
   ```

2. Remove the workspace, and the workers' clones and the integration worktree, then let your repo forget the worktree:

   ```sh
   rm -rf ~/factories/<project> ~/.factory-worktrees/<project>
   git -C <repo> worktree prune
   ```

3. The branches the factory made in your repo, `work/*`, `factory/*` and `spike/*`: list them, then delete the ones you don't want to keep. `-d` refuses a branch that isn't merged; `-D` deletes it anyway.

   ```sh
   git -C <repo> branch --list 'work/*' 'factory/*' 'spike/*'
   git -C <repo> branch -d <branch>
   ```

4. The workers' log folders, named after their clones, in Claude Code's cache. List them, then remove the ones listed:

   ```sh
   ls ~/Library/Caches/claude-cli-nodejs | grep -E -- '-factory-worktrees-<project>-r[0-9]{4,}$'
   ```

   Claude Code writes every character of a folder's path outside `[a-zA-Z0-9]` as `-` in these names, so write `<project>` the same way: a name with a dot or an underscore in it has a `-` there.

**Removing the plugin**, once no project uses it: log the workers out, remove the factory's folder in `~/.config`, which holds the workers' login folder, Copilot's token file, your profile and the list of workspaces, then the plugin and its marketplace. If you made a Copilot token, revoke the token on GitHub too: removing its file doesn't. Remove superpowers too if nothing else of yours uses it.

```sh
CLAUDE_CONFIG_DIR=~/.config/software-factory/claude claude auth logout
rm -rf ~/.config/software-factory
claude plugin uninstall software-factory@software-factory
claude plugin marketplace remove software-factory
claude plugin uninstall superpowers@claude-plugins-official
```

## Security model and known limits

Workers run as your own macOS account, inside a `sandbox-exec` profile, in clones with no remotes, with a clean environment and their own login. The sandbox denies reads of your code root (except the product repo), your credential folders and the factory's private places, and it denies writes everywhere except the worker's clone, its temp folder and what its engine itself needs. Every worker, on either engine, is also denied Copilot's places in your home: `~/.copilot`, `~/Library/Caches/copilot`, `~/.config/github-copilot` and `~/.agents`. Copilot workers are denied `~/Library/Keychains` as well. Each engine's program is denied to the other engine's workers: a Claude worker can't run a program whose real path ends `/copilot` or is a file directly in a `node_modules/@github/copilot/` folder, and a Copilot worker can't run Claude Code's. It narrows what a worker can do; it is not a separate user.

**Network access.** Workers have general outbound network access: they install dependencies and call their engine's API (Claude's, or GitHub's for Copilot). Only git pushes are cut off (below). So whatever a worker can read, it could send out: the product repo, the readable files of your home folder listed under the known limits, and the workers' own login. The plugin's manifest lists the hosts the plugin itself reaches (`network.hosts`: the Claude API and GitHub) for information only: Claude Code doesn't enforce that list (it reads it from version 2.1.328).

**Pushing with another app's token.** A worker that sets out to read another app's token from your login Keychain, through `/usr/bin/security`, could push with it. Claude Code needs that program for its own login, so the sandbox can't deny it. What remains in its way:

- the worker's clone has no remotes
- a pre-push hook refuses every push
- git's credential helpers can't be run
- `~/.ssh`, `~/.git-credentials`, `~/.config/gh` and `~/.netrc` can't be read
- Claude Code's auto mode classifier

Closing this would cost the subscription login, or a separate macOS user per worker. The workers' own login is, by design, a token within their reach. The same program likely lets a worker read your own Claude login item too, not only the workers' (inferred, not tested). The same goes for Copilot's own login: if you ran `copilot login` on this Mac, its token is in your Keychain, and a Claude worker running a renamed copy of `copilot` could likely use it (whether a copy gets a Keychain prompt is untested). Keep no `copilot login` of yours on the factory's Mac.

**Known limits.** These are accepted, and you should know them:

- **Your processes' command lines.** A worker can list them with `ps`, with their environments: the coordinator's, the runner's and other runs'. So an open role, which nothing it is given tells of the hidden checks, can still see role names and the workspace's path there. The factory puts no secret in a command line, and passes the sandbox profile by file; another program that puts a secret in its command line exposes it.
- **Reads are a deny-list.** What the sandbox doesn't name stays readable: the coordinator's Claude Code temp folder `/private/tmp/claude-<uid>`, `~/Documents`, and your shell's rc files (`~/.zshrc`, `~/.zprofile`, `~/.bashrc`, `~/.profile`), for instance. Keep secrets out of those, or add their paths to `sandbox.deny-read`.
- **The login keychain file.** The workers' login refresh needs `~/Library/Keychains` writable, so a Claude worker could overwrite or delete your login keychain file.
- **Inner links.** A folder the sandbox denies is denied by its path: a link inside it, such as a folder of `~/.claude` linking to your dotfiles, leaves its target readable, unless the target is denied too.
- **Git LFS at a push.** If you have git-lfs installed, its `pre-push` hook, among your repo's own hooks, may send LFS objects to the `lfs.url` that a tracked `.lfsconfig` names, which a worker can write.
- **A local deploy runs the product's code as you.** With a block approved, `factory-deploy` runs it on your Mac outside the sandbox, after each landing at `autonomous`. You approve the block's text, but its commands run what the main branch holds, its scripts and build files included, which the builders wrote and the reviewers checked, and the git-ignored files of your checkout, such as installed dependencies. Approve only a block whose effects you would accept from any landed commit.
- **The coordinator's own level.** Whether the coordinator lands, pushes and deploys without asking rests on the merge gate, which `factory-push` and `factory-deploy` check (`gate-owner`) and `factory-land` doesn't: below `autonomous` the landing waits for you only because the coordinator follows the merge gate, and the landing itself is bounded, fast-forward only, guard-checked and local. The merge gate is read, by those tools and by the coordinator, from the project's `factory.md` and its `autonomy-window`: files the coordinator edits. A coordinator steered by text in a worker's report could raise its own level, then land, push and deploy without asking. For a push that is still only to a remote on your list. For a deploy it is worse: the block you approved is in your repo's `CLAUDE.md`, which the coordinator can write and land itself, so once you have approved any deploy block for a repo, the editable level is all that stands between a steered coordinator and its own code running on your Mac, outside the sandbox, with no prompt, at every level. The approval is of the repo the workspace recorded, so it can't be borrowed from another project; but if you want the level to be a boundary for deploys, keep `deploy.local.approved` empty and run the deploy yourself.
- **Other workspaces, and the main branch's name.** `factory-land`, `factory-push`, `factory-deploy` and `factory-branch` take `--workspace`, and act in any workspace `factory-init` registered, so one project's coordinator could land another's unfinished work branch onto its main branch (that project's own gates still hold for a push and a deploy). The `main-branch` line of `factory.md` is the coordinator's to edit too: when your checkout sits clean on another branch, a steered coordinator could name that branch and land onto it, push it to a listed private remote, or deploy its approved block. Each is bounded as the tools are: fast-forward only, a private remote only, an approved block only.
- **Not verified.** Whether Claude Code loads a skill or setting from the integration worktree's `.claude/`, which a worker's commit could change, is a trial check; so is whether writes into the integration folder, before it exists, need a prompt (the integration rules don't depend on the answer: they name that worktree's git folder).
- **What a run can be handed.** `factory-run --brief` can hand a worker any file you can read, and `--input` only a file in the workspace or the repo that its role may be given (a file outside both is refused, `input-outside`), but a copy put there passes; and workers have network access, so a coordinator steered that way could pass a readable file to a worker that sends it out.
- **Read settings in `factory.md`.** `sandbox.code-root` and `sandbox.deny-read` can be set in a project's `factory.md`, which the coordinator edits, so a steered coordinator could shrink the list of what workers can't read.
- **A role's engine in `factory.md`.** A role's engine (`engine`, `roles.<role>.engine`) is settable from a project's `factory.md`, which the coordinator edits, with the skill rule that a role's engine is yours as the only guard: a steered coordinator could move a role to Copilot, whose workers hold the token and have no auto-mode classifier.
- **Unix sockets.** A worker can connect to the sockets your programs listen on, such as a Docker daemon's or an ssh-agent's: run containers through it, or sign with the keys you loaded. Stop them, or unload the keys, while the factory works if that matters to you.

### Workers on Copilot

A role you set to run on Copilot adds these limits, on top of the ones above. Read them before your first `roles.<role>.engine: copilot` line.

1. **The token's scope is yours to set, and the factory can't check it.** It reads only the token file's form. Give the token only the account permission "Copilot Requests" (Read-only) and repository access to public repositories, read-only, as [Copilot's token](#copilots-token) says: whatever else it can do, a worker can do with it.
2. **A Copilot worker holds the token for its whole run.** Each run logs in by writing it, in plain text, to `config.json` in the run's own Copilot home, which the worker reads, and it can't run without it. So a worker can copy the token out over its network access, or start a nested `copilot` of its own with any flags: the deny rules below bind only the runner's own `copilot`. The runner empties a run's home and cache, kept or not, once the run's processes are shown gone. A run whose runner was killed, or whose processes were not shown gone (a second `--stop` whose short reap can't show them gone, a process that will not end, a login that left a process, a stop during the login without that proof), keeps its home, token included, until `factory-run --close` empties it, as does a run whose scrub hit a problem (item 11); `--leftovers` marks such a run `unscrubbed` meanwhile. The scrub removes only the runner's own copy: a copy the worker sent out, wrote into its clone or branch (which can land: the guard does not look for tokens), or kept in a process that outlived the run, or anywhere else it may write, such as a `sandbox.writable` folder every later run shares, or its own output, stays usable until the token expires or you revoke it. Use a token made for the factory alone, with only that permission and a short-lived expiry, and revoke the token on GitHub if a run looks wrong.
3. **The token file is plain text** that every program you run can read, the coordinator's session included. The workers are denied it, but that is true only of direct reads: a Copilot worker holds the token through its home (item 2), and `--input` refuses a file outside the workspace and the repo (`input-outside`), the token file included, but `--brief` takes any file you can read, and a copy or hard link of the token file put in the repo passes as an input, as one put in the workspace may (What a run can be handed, above): the runner does not stop the token file being named as a brief. Never ask the coordinator to read or show it, or to hand it to a run.
4. **The role isn't a system prompt.** It is a file the worker is told to read first, and the clone's own instruction files may weigh as much: in the probe (C8) a contradicting `AGENTS.md` lost, but that is one test. A repository's `.github/copilot/settings.json` can set `effortLevel`, `hooks` and `enabledPlugins` (C9), so a product's own file reaches its workers; the settings the factory stages hold only a few keys. What holds whatever the worker is told is the sandbox, the clone with no remotes, the reviews and the guard.
5. **No `copilot` program for Claude workers.** A Claude worker can't run any program whose real path ends `/copilot`, AWS's `copilot` CLI included. Copilot's npm layout run as `node <script>`, and a renamed copy, still run.
6. **The Keychain denial is checked once on the real Copilot.** Copilot workers are denied `~/Library/Keychains`, so neither their `copilot` nor `/usr/bin/security` should reach your Keychain's Copilot login. A sandbox test checks the profile's file deny on a stand-in Keychain file. The owner-run probe [C17](docs/verified-cli.md#c17-the-keychain-denials-positive-control) passed once, on the owner's Mac on 2026-12-01, on Copilot CLI 1.0.117 with the owner's own `copilot login`: a fresh run home with no copy of the owner's config did not authenticate; a copy of that config stripped to its login keys authenticated unsandboxed, and did not authenticate under the Copilot probe profile; the `copilot-cli` Keychain items were the same before and after every run, and no Keychain dialog appeared. It is one run, on that Mac and that Copilot version. It shows that the Copilot profile kept a login held in the Keychain out of reach of a Copilot worker's nested `copilot`. It shows nothing for another Copilot version, another Mac or a login made another way, and nothing of the Keychain lookup itself: no dialog appeared, so there is no direct sign of a lookup. Re-run C17 after a Copilot CLI upgrade, as its section says: it needs a `copilot login` of your own, and no workers' token. C17 shows nothing about Claude workers: they keep their reach into the Keychain, which Claude Code needs for its own login (Pushing with another app's token, above). So, whatever C17 shows, keep no `copilot login` of your own on this Mac before setting any role to Copilot: sign out with the CLI's own logout (`/logout` in a `copilot` session, or `copilot logout` if your version has it), then check that Keychain Access holds no `copilot-cli` item and delete any that is left. A C17 PASS covers Copilot workers only: the rule for Claude workers above (keep no `copilot login` of yours on the factory's Mac) stands whatever C17 shows. And Copilot workers can run `/usr/bin/security`, so the Keychains file deny, with the rest of the Copilot profile, is the only layer in front of your Keychain; C17 checked that profile once (denying them the program as well is left for a later release).
7. **The effort.** Every run names its model and effort. For `claude-sonnet-5.5` and `claude-opus-5.5`, at all five efforts, each effort was taken (exit 0); the effort used is named at `session.start.data.reasoningEffort`; C5 records no comparison with the one sent. An id with no such record passes with a note.
8. **Copilot's deny rules are a layer, not a boundary.** A Copilot worker runs with every tool, path and URL allowed but four commands denied, and Copilot has no classifier as Claude Code's auto mode does. Of the denies only `git push` was exercised (C14); the others stand behind the sandbox's own.
9. **Spending.** Copilot counts premium requests, by model: on the tested plan, `claude-sonnet-5.5` cost 1 per request and `claude-opus-5.5` 15. A run may also spend premium requests on a sub-agent's model (item 14), at that model's rate. A plan with additional paid usage goes on spending past its allowance, so set a budget on GitHub. An organization's policy requiring Copilot's own sandbox likely stops every run: `nested-sandbox` when Copilot fails before any event; otherwise a failed run whose stderr.log names `sandbox_apply` (unverified). The factory can't start Copilot inside a sandbox of its own.
10. **Not verified.** That a Copilot worker starts no GitHub session of its own (C12); what a run past its usage limit does (C16: a run left waiting ends `timeout`); the format of the hooks C14 would need; that Copilot leaves the staged `settings.json` unchanged through a run (C15); how the login step fails or times out; and the Keychain denial beyond C17's one run ([C17](docs/verified-cli.md#c17-the-keychain-denials-positive-control): passed once, on the owner's Mac on 2026-12-01, on Copilot CLI 1.0.117; not on another Copilot version or another Mac, and not the Keychain lookup itself).
11. **The scrub is a net, not a proof.** Once a Copilot run's processes are shown gone, the runner empties its Copilot home and cache (item 2 has the runs whose home is kept). A process the worker left behind that has left the run's process group and hides its environment (Apple's own programs show none to `ps -E`) can still write there after the scrub. An ACL a worker set on its own files that no stock tool clears stops the scrub: the run keeps its outcome, and its stderr has a note, `factory-run: <id>: scrub-failed …`, with the entry's path escaped, as a name to read, and a command to run for the folder holding it, such as `needs: /bin/chmod -N '<path>' as the owner` or `needs: /usr/bin/sudo /bin/rm -rf '<path>'`; `--leftovers` marks the run `unscrubbed`, and `factory-run --close` refuses `scrub-incomplete` until the folder is dealt with. A name the worker chose is never inside a printed command. The coordinator shows you the command and never runs it; before you run it, check with `ls -ld` that the path is a real folder.
12. **A product's tests that run git.** Copilot, or the shell it runs, adds `GIT_CONFIG_*` entries to the commands it runs, which can make a product's own git tests fail. The narrow fix, which a builder's brief may give, is to set `GIT_CONFIG_COUNT` back to the runner's `1` and unset each `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` above `0`, never every `GIT_*`: the runner's own git settings must stay. It is not yet verified in a worker's sandbox.
13. **Copilot's places are denied by their paths.** A link inside one, such as `~/.agents/skills` linking to a folder of your dotfiles, leaves its target readable to every worker, unless the target is denied too, as a link inside `~/.claude` does (Inner links, above).
14. **A sub-agent on another model.** Copilot may start a sub-agent on the account's default model, which may not be Claude, for part of a run's work. The record's `otherModels` and a stderr note (`factory-run: <id>: other models: <ids>`) show it. A run whose `otherModels` names an id outside the role's model family (anything not `claude-<family>-…` of the role's model, as `claude-opus-…` is for `opus`) is not accepted as that role's run until you rule on it; Copilot's own background models, if any are ever listed by C7, are noted only. Both `usage` and `otherModels` come from a usage file the worker can rewrite before the reap, so they are the run's own account of itself, confirmed by the account's usage on GitHub: an absent `otherModels` proves nothing.

The design's section 15 ([docs/design/design.md](docs/design/design.md)) has the reasoning and the rest of the accepted limits, and the engines' design ([docs/design/2026-11-29-engines-and-copilot.md](docs/design/2026-11-29-engines-and-copilot.md)) has Copilot's. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Development

```sh
npm ci
npm test
npm run typecheck
```

The tests use temp folders, a temp `HOME` and the stand-ins `claude` and `copilot`: they never run the real ones, install a plugin, or touch your `~/.claude`, `~/.copilot`, `~/factories`, `~/.factory-worktrees` or `~/.config`. The sandbox tests run only on macOS. [CONTRIBUTING.md](CONTRIBUTING.md) has the conventions.

**After a Claude Code upgrade,** re-run the probes in [docs/verified-cli.md](docs/verified-cli.md) ("How the probes ran", with the probe plugin in `test/fixtures/probe-plugin/`), and update each section whose answer changed. The runner, the sandbox profile and the skills rely on what they found. The probes run the real `claude`, so they cost a little. **After a Copilot CLI upgrade,** do the same with the Copilot probes, `test/probes/copilot-probes.ts`, and the Copilot part of that file; they run the real `copilot` with your token, so they spend premium requests.

**The end-to-end trial** is [trial/runbook.md](trial/runbook.md): a toy project run through the factory with real sessions, then checked with `node test/trial/check-trial.ts --workspace <dir>`.

**The design and the plan** the plugin was built from are in [docs/design/](docs/design/design.md).

## License

MIT. See [LICENSE](LICENSE).
