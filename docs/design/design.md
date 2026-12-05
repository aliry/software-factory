# Software factory: design

> This is the design the plugin was built from.
> Section 15 records later decisions.

- **Date:** 2026-11-22
- **Status:** draft for the owner's approval
- **What it is:** a Claude Code plugin that sets up and runs a "software factory" for any new software project. The owner talks to one coordinator; the coordinator runs isolated worker agents that design, build, review, test and verify, each with only the context its job needs.

How to read this: **Decided** means the owner decided it, quoted where possible. **My call** means Claude decided it while designing; the owner can change it. **Builder** means it's left to whoever plans and builds this.

## 1. Why this exists

The owner built a large project over a month with Claude Code. The way it was built worked: an approved design and plan; a fresh subagent per task with a task review after each; independent architect and security reviewers after each milestone that the builders didn't know about; a model and effort chosen by role; questions to the owner only when needed; and a ledger to resume after usage limits. All of it lived in one session's habits, in memory files, and in a hand-made review folder.

The owner wants it as a reusable tool: "a generic software factory builder skill or plugin, so anytime I want to start a new software project I use this skill and the first thing would be setting up the software factory and then we move to actual implementation." And: "a software factory will have a root agent acts as the coordinator or manager. I only talk to coordinator and coordinator can use other agents for architecture design, building code, reviewing code and testing and so on. its important that the coordinator keep these agents isolated and give them only the context they need to do their job and dont pollute their context with unrelated stuff. its important that everything being reviewed by another agent and its important how to choose model and effort for each agent."

The guiding picture (Decided): "its kind of similar to a real software developer team. the dev team manager might not share everything with everyone. but the team should know enough to do their job."

## 2. Goals, non-goals, anti-goals

**Goals**
1. **One command sets up a factory for a new project.** That's the workspace, the settings, superpowers, the hooks and the check-ins. Then the factory runs the project from idea to merged code.
2. **The owner talks to the coordinator only.** Every other agent is a worker the coordinator starts, briefs and reads back.
3. **Isolation by structure, not by discipline.** A worker sees the product repo at a commit, its brief and its role prompt, and nothing else: not the factory's workspace, not other workers, not the conversation.
4. **Everything is reviewed by a different agent.** Every task, every milestone, every design and plan, and the whole branch before merge.
5. **A model and effort per role,** from settings the owner controls.
6. **How much the owner is asked is adjustable** (`autonomy`, section 8), with a floor that no setting removes.
7. **The work survives usage limits, restarts and new sessions.**
8. **Ideas from other software factories,** all six accepted by the owner: hidden scenarios, stand-ins for outside services, a verifier, metrics, the strongest model for planning, and isolated worktrees per worker.
9. **Each project gets a factory of its own,** shaped by its size, importance and complexity. The factory keeps learning the owner's preferences for that project and adjusts as they change and as the project moves through its stages (section 8a).

**Non-goals (for now)**
- **Windows or Linux.** macOS first: the sandbox uses `sandbox-exec`. Linux (bubblewrap) is later.
- **A web dashboard.** Status lives in the ledger and the coordinator's summaries.
- **Teams of humans.** One owner per factory.
- **Rewriting superpowers.** The factory builds on it (Decided: "Build on superpowers. if doesn't exist install it during new project setup").

**Anti-goals: what would make it a failure even if it runs**
- **A worker that learns what it shouldn't:** a hidden scenario, a reviewer's existence or report, a rejected proposal.
- **Busywork for the owner:** questions the factory could answer from the design, the repo or the owner's settings.
- **Silent decisions:** any decision made for the owner that isn't recorded as a ruling.
- **Gold plating:** process for its own sake. Proportionate security; trusted owner.
- **A factory that can't be stopped and resumed** cleanly at any point.

## 3. Constraints

- Claude Code CLI with plugin support. A plugin can ship skills, commands, agents, hooks and scripts. Headless sessions run as `claude -p` with `--model`, `--effort`, `--permission-mode`, `--setting-sources`, `--strict-mcp-config` and `--append-system-prompt-file`.
- The superpowers plugin (`claude-plugins-official/superpowers`), which provides brainstorming, writing-plans, subagent-driven-development (SDD), requesting-code-review and finishing-a-development-branch.
- macOS: `sandbox-exec` for workers, git worktrees, POSIX shell or Node for the plugin's scripts (Builder's choice, with a reason).
- The owner's standing rules, which become factory defaults:
  - never push, publish, run sudo, change system settings, create accounts or handle credentials without the owner
  - no real personal data in repos, tests or logs
  - logs carry ids, codes, counts and durations, never content
  - every feature leaves a trace (comprehensive logging)
  - no terms-of-service talk in design docs
  - use they/them for people

## 4. Approaches

- **A. Every worker is a separate headless Claude session in its own worktree of the product repo, started by the plugin's runner (chosen by the owner).** The coordinator runs in the factory's workspace, so its `CLAUDE.md` and memory can hold everything. The workers can't see any of it. The cost is more machinery: background processes and report files instead of in-session subagents.
- **B. The coordinator runs in the product repo, and workers are in-session subagents.** This is how that project was built, and it reuses superpowers as is. But isolation depends on discipline, which slipped once, when reviewer mentions reached a ledger in the repo, and workers can't be given less than the coordinator's own folder.
- **Dropped: coordinator in the workspace, workers as subagents.** Subagents load the coordinator folder's `CLAUDE.md` and memory, and Claude Code's worktree isolation clones the coordinator's folder rather than the product repo. It would leak exactly what is meant to stay hidden.

## 5. The pieces

### 5.1 Two places: the factory workspace and the product repo

Decided: the factory has "its own workspace folder to organize the project files, scenarios, and memories needed, and separate from the main project development repo". And: "the project overal architecture and tech design doc should be kept in the main repo. what stays in the workspace is whats not yet finalized or content which might miss lead the sub agents… for ex a proposal which still need to be proven and finalized stays in workspace. the project finalized design docs are in the repo."

| In the product repo (every worker can read it) | In the factory workspace (the coordinator alone) |
|---|---|
| Approved architecture and tech design, approved plans, code, tests, stand-ins for outside services, `CLAUDE.md` conventions | Proposals and designs under discussion; spike findings not yet folded in; hidden scenarios; reviewer instructions, reports and triage; the ledger, rulings and metrics; `factory.md`; worker briefs and reports |

**Promotion (Decided in principle; mechanics are my call).**
- When a proposal is approved (by the owner, or by the coordinator under `autonomous`), the coordinator copies the final text into the repo, under `docs/design/`, `docs/plans/` or wherever the project's convention puts it, and commits it.
- The workspace copy is marked `promoted <commit>`.
- Rejected and superseded proposals stay in the workspace, so no worker reads a dead idea as current.
- The repo never mentions the workspace, the reviewers or the scenarios. A guard check, section 10, enforces this.

**Workspace layout (my call):**
```
~/factories/<project>/
  CLAUDE.md               coordinator's standing instructions (from the plugin's template)
  factory.md              this factory's line: repo path, roles and models, checks, autonomy, stage, rules
  preferences.md          what the owner wants for this project, learned over time (8a)
  factory-changes.md      every change to the factory, with why (8a)
  roles/                  custom roles, and project overrides of the plugin's role prompts
  ledger/progress.md      where things stand and where to resume; every step appends
  ledger/rulings.md       every decision made for the owner, with what it costs if wrong
  proposals/              designs and plans not yet approved, with their history
  scenarios/              hidden acceptance scenarios, and results per milestone
  reviews/<milestone>/    architecture, security and verifier reports, triage
  runs/<run-id>/          one folder per worker run: brief, prompt, log, report, status
  metrics.md              per-milestone numbers
  .claude/settings.json   the start-up hook (section 11)
```
The product repo lives wherever the owner keeps code (for example `~/repos/<project>`), and its path goes in `factory.md`.

### 5.2 Roles, models and effort

Every role but the coordinator is a worker. Defaults come from the owner's rule, "use fable only for security reviews and revewing any complex work, but not for actual implementations / implementations should be Opus on high effort / Architect design also should be Opus on xhigh". The defaults live in the plugin's `defaults/factory.md`, and each project copies and can override them. The table below holds the first defaults; the current ones are in 18.5 of `2026-11-26-review-fixes-and-versioning.md`.

| Role | Does | Default model, effort |
|---|---|---|
| Coordinator | Talks to the owner; runs the lifecycle; briefs workers; triages; rules; promotes; merges per autonomy | the owner's session |
| Architect | Drafts designs and plans from the coordinator's brief; plans use the strongest model, since a weak plan misleads every worker after it | Opus, xhigh |
| Design checker | Reads a design as a builder would and asks only what blocks planning (superpowers' builder check) | Opus, high |
| Design reviewer | Reviews a design or plan for soundness and security before approval | Fable, high |
| Builder | Implements one task from its brief, TDD, commits on its branch | Opus, high |
| Task reviewer | Reviews one task's diff against its brief (spec and quality) | Opus, high |
| Architecture reviewer | Reviews a milestone: structure, clean code, fit with the design | Fable, high |
| Security reviewer | Reviews a milestone: vulnerabilities, security tests, fit with the design's security section | Fable, high |
| Scenario writer | Writes hidden acceptance scenarios from an approved design and the owner's words | Opus, xhigh |
| Verifier | Runs the hidden scenarios against a milestone's build and scores them | Opus, high |
| Stand-in builder | Builds a stand-in for an outside service the design names (a builder with a stand-in brief) | Opus, high |
| Final reviewer | Reviews the whole branch before merge, and triages the deferred minor findings | Fable, high |

- **Never downgrade.** Opus was the floor here; the owner's rule of 2026-11-27 moved it to Sonnet and changed the defaults above (`2026-11-26-review-fixes-and-versioning.md`, 18.5). When a usage limit stops a worker, the coordinator waits for the reset, or asks the owner whether to switch the model. It never switches to a smaller model on its own.
- **Effort goes in explicitly** on every run.

### 5.3 What a worker sees

- **A fresh git worktree** of the product repo at the commit the coordinator names, on its own branch (`factory/<run-id>`).
- **Its role prompt** (the plugin's `roles/<role>.md`, which the project can override) and **its brief** (written by the coordinator: one task, the interfaces it touches, the exact values, the report contract).
- **Extra read-only inputs** the role needs, copied into a `.factory-input/` folder in the worktree, which is git-ignored and removed afterwards. For example: a task reviewer's diff package; a verifier's scenarios; the reviewers' brief of the milestone range. Nothing else from the workspace.
- **What a worker may know (my call, following that project, where builders knew their tasks were reviewed and only the milestone reviewers were hidden).** As on a real team, builders may know that each task is reviewed and that a plan is checked before approval. Hidden from every builder, design checker and task reviewer:
  - the milestone architecture and security reviewers
  - the verifier and the scenarios
  - any reviewer report or triage
  - the factory's workspace

  A finding reaches a builder only as an ordinary task.
- **No questions to the owner from a worker.** Workers run unattended. Every role prompt says to decide what it can, and to end with `NEEDS_CONTEXT` or `BLOCKED` and its questions when it can't. Only the coordinator talks to the owner. Superpowers' interactive skills (brainstorming, and writing-plans' closing question) run in the coordinator's session. Workers get the parts of them their role needs through their role prompt: the plan format, the TDD steps, the review rubric.

## 6. The lifecycle

The coordinator runs this, using superpowers' skills where they fit:

1. **Setup** (`/factory-setup`, section 9). This creates the workspace, the settings and the product repo (or adopts an existing one), installs superpowers when missing, and installs the hook and the check-ins.
2. **Intake.** The coordinator brainstorms with the owner (superpowers' brainstorming skill) until the intent is clear. This always happens in the coordinator's session, since only the coordinator talks to the owner.
3. **Design.** An architect worker drafts the design into `proposals/` from the coordinator's brief: the intake's decisions in the owner's words, and the constraints. A design checker reads it as a builder would. A design reviewer reviews soundness and security. The coordinator settles what it can and records rulings. The design gate (section 8) decides whether the owner approves it or the coordinator does. Then the design is promoted to the repo.
4. **Scenarios.** A scenario writer drafts hidden acceptance scenarios from the approved design and the owner's words into `scenarios/`. The scenarios gate decides who reviews them.
5. **Plan.** An architect worker writes the plan into `proposals/`, in writing-plans' format with the factory's own header in place of its "REQUIRED SUB-SKILL" line and closing question; since builders may know about task review (5.3), its "Review Focus" section stays. A design reviewer reviews it. The plan gate decides approval. Then the plan is promoted.
6. **Milestones.** For each milestone in the plan:
   1. **Tasks.** For each task: a builder worker with the task's brief, then a task reviewer worker on the task's diff, then fix rounds through the same builder (resumed, or a fresh one with the report as memory), until the review is clean or the cap (five rounds) is reached and the coordinator rules. The coordinator merges each task's branch into the milestone branch. Tasks with no shared files may run in parallel in their own worktrees (my call: at most two or three at a time, set in `factory.md`).
   2. **Milestone checks.** The architecture reviewer, the security reviewer and the verifier run on the milestone's range, in parallel.
   3. **Triage** into `reviews/<milestone>/triage.md`: fix now, deferred (with where the design defers it), won't fix (with a reason), or ask the owner.
   4. **Fixes.** The fix-now items go to builders as ordinary tasks. Each states what's wrong, where, the expected behaviour and the design section, and never where the finding came from. A failed scenario becomes a task that describes the behaviour the user expects, never the scenario's text. A scoped re-review covers the fix commits.
   5. **Metrics and summary.** The coordinator records the milestone's metrics and sends the owner a summary: findings by severity, what was fixed, deferred or ruled, and the satisfaction score. The milestone summary gate decides whether it waits.
7. **Final review.** A final reviewer reviews the whole branch and triages the deferred minor findings. One fix wave follows, with one scoped re-review. Anything left over is parked with a ruling, or brought to the owner.
8. **Merge.** The merge gate decides who merges. A push always waits for the owner unless `factory.md` pre-authorizes it.
9. **After merge.** Problems found after merge are counted as escaped bugs in the metrics. The next piece of work starts again at intake.

**Spikes.** A throwaway test the coordinator proposes, or the owner asks for, runs as a builder worker on a `spike/` branch with no review gates. Its findings go to `proposals/` and come back into the design, never straight into the repo's code.

## 7. Hidden scenarios, stand-ins, metrics

### 7.1 Hidden scenarios

The idea comes from StrongDM's software factory, whose scenarios are kept "outside the codebase … like an ML holdout set" because agents passed narrow tests by gaming them.
- **What a scenario is.** A short plain-language user story: who, what they do, what they should see. Each comes with a machine-checkable form where possible: steps against the built product or its CLI/API, and the observations expected. Builder: settle the format, likely Markdown with a fenced steps block.
- **Who writes them.** The scenario writer, from the approved design and the owner's words. It writes them per milestone too, for that milestone's behaviour.
- **Who runs them.** Only the verifier, on a worktree at the milestone's head, with the scenarios in `.factory-input/`. It runs the product (builds it, starts it, drives it as the scenario says) and writes per-scenario results.
- **Scoring.** The score is the satisfaction rate: the share of scenarios whose observed result likely satisfies the user, with a reason for each that doesn't. It is reported per milestone, and is not a hard gate by itself. Failures become fix tasks as described above.
- **Leak guard.** No scenario text reaches the repo. Section 10's guard looks for distinctive scenario phrases in the repo after each milestone.

### 7.2 Stand-ins for outside services

When a design names an outside dependency (an API, a storage service, a third-party system), the plan includes a stand-in: a local, behaviour-faithful fake the tests and the verifier use, built by a stand-in builder. It lives in the repo, since builders test against it. Real-service checks stay in an opt-in "live" test set, never in the default test run.

### 7.3 Metrics

`metrics.md`, one row per milestone:
- the satisfaction score
- findings by severity, per reviewer
- fix rounds per task
- tasks parked at the cap
- escaped bugs, which are problems found after merge (the owner reports them, or a later milestone finds them)
- workers run, by role
- usage-limit stops

The coordinator shows the row in each milestone summary.

## 8. Autonomy

Decided: "I lean more toward more automation and less need for my intervention … lets make it a adjustable behavior for the software factory." The setting is `autonomy` in `factory.md`, with three presets, and each gate can be overridden one by one.

| Gate | `guided` | `balanced` | `autonomous` (default) |
|---|---|---|---|
| Approve a design | owner | owner | coordinator, after the design checker and the design reviewer |
| Approve a plan | owner | coordinator | coordinator |
| Review the hidden scenarios | owner | owner (skim) | coordinator |
| Questions about the product's intent | ask | ask | coordinator decides what the design and the owner's notes answer, and asks the rest |
| Milestone summaries | wait for the owner | inform, keep going | inform, keep going |
| Merge to the main branch | owner | owner | coordinator, after a clean final review and passing tests (Decided: "yes autonomous should merge as well. its git and eventually can be reverted") |

**The floor, at every level (Decided):** "any irreversible thing which can be costly to revert or is major decision or direction of the project still should loop me into the decision making even in autonomous mode." In practice that means:
- a push, a publish, a release, or anything else that leaves the owner's machine (unless `factory.md` pre-authorizes pushes to a named remote)
- sudo, system settings, accounts, credentials and secrets
- spending money beyond the AI calls (a paid account, a cloud service)
- deleting data or history (a force-push, a removed branch that holds unmerged work)
- a change of the project's direction: its platform, its main technology, its scope, or a design decision the owner made
- anything the coordinator isn't sure belongs on this list

**Rulings.** Every decision the coordinator makes for the owner goes into `ledger/rulings.md`, in the form `Ruling: <what> — <why> — <cost if wrong>`. Each milestone summary lists the new ones, and the end of every piece of work lists them all.

**Changing the setting.** The owner can say "be more careful about designs" at any time. The coordinator then edits that gate in `factory.md` and confirms in one line.

## 8a. Each project's factory, and how it learns

Decided: "software factory needs to be customize for each project and even overtime for that same project it should start learning from me whats my preferences are for this particular project and adjust itself based on those for that project. preferences can also change over time and depend on what stage the project is in … the coordinator same as a real engineering manager should be flexible and learn and adjust the whole factory as needed." The owner's picture is a car factory: the foundations are shared, but each factory is built for one kind of car, and making something else means retooling it.

**The foundation is shared; the line is per project.**
- **The plugin is the foundation.** It holds the runner and its isolation, the workspace and ledger, the review and scenario machinery, the library of role prompts, the autonomy presets and the floor.
- **The production line is per project.** It lives in the project's `factory.md`, which says:
  - which roles this factory has
  - each role's model and effort
  - which checks run, and how deep
  - the gates
  - parallelism
  - which test kinds and stand-ins the project needs
  - project-specific rules
  - the current stage
- **Two projects can have very different factories.**
  - A weekend tool might run one builder and task reviews, skip the scenarios and the security reviewer, and use `autonomous`.
  - A family app holding personal documents might run every role, add a privacy reviewer, and gate designs on the owner.

**Designing the factory at setup (my call: a short conversation, not a form).** After the intake (section 6), the coordinator proposes this project's factory, and the owner corrects it. The proposal draws on:
- **What is being built:** its platform and technology, its size and complexity, and how much is at stake, meaning what a bug or a leak would cost.
- **Who it's for:** the owner alone, a family, or the public.
- **The owner's profile** (section 9).

The coordinator starts from the nearest of a few starting shapes and adjusts each line from there:

| Shape | For | Starts with |
|---|---|---|
| `prototype` | learning or throwaway | builders and task reviews; no scenarios or milestone reviewers |
| `tool` | small, for the owner | plus an architecture reviewer and a final review |
| `product` | for others, or long-lived | every role, scenarios, stand-ins |
| `critical` | money, health, personal data | `product`, plus a security review of every design and deeper scenarios |

**Custom roles.** A project can add a role the library lacks, for example an accessibility reviewer, a data-migration checker, an iOS UI tester or a privacy reviewer. The coordinator writes its role prompt in the workspace's `roles/`, gives it a model and effort, and slots it into the lifecycle. It can also drop a role the project doesn't need. The workspace's `roles/` overrides the plugin's library, one file at a time.

**Stages.** `factory.md` has a `stage`: `exploring`, `building`, `hardening` or `maintaining`. Each stage can override any line. Examples:
- **exploring:** more spikes and fewer gates
- **hardening:** deeper security and scenario checks, and no new features without the owner
- **maintaining:** small changes with a lighter process

The coordinator proposes a stage change when the work changes, for example when the plan's last milestone is done or the owner starts asking for features again. Changing the stage follows the floor in section 8, so it counts as a direction change, and the owner confirms it.

**Learning the owner's preferences for this project.**
- **Where they're kept.** The coordinator keeps `preferences.md` in the workspace: what the owner likes for this project, each entry with:
  - the owner's own words when there are some
  - the date
  - the stage it applies to
  - how it was learned: said outright, or inferred from a correction
- **What counts as a preference.** Anything the owner said or corrected that will hold next time:
  - "don't ask me about naming"
  - "always check the iPhone layout in dark mode"
  - "these designs were too long"
  - a finding they always defer
- **Inferences stay tentative.** An inferred preference is marked so until the owner's behavior confirms it, or the coordinator asks about it in a milestone summary.
- **When preferences change.** A newer entry replaces an older one, and the older one is kept with its date. So when the owner's wishes change, the factory follows, and the history shows why.

**Retooling: the factory adjusts itself.**
- **When it happens.** At the end of each milestone, the coordinator holds a short retrospective from the metrics (section 7.3) and `preferences.md`.
- **What it looks at:**
  - **Wasted effort:** repeated fix rounds, or a reviewer whose findings are always deferred.
  - **Escaped bugs:** a kind of problem that got past every check.
  - **Too many or too few questions:** whether the owner was asked too often or too rarely.
- **What it changes:** `factory.md`. Examples:
  - a model or effort raised where work kept failing
  - a check added where bugs escaped
  - a reviewer narrowed where its findings never mattered
  - a gate loosened where the owner always approved
- **Who approves.** Small adjustments follow the autonomy setting, recorded as rulings. Bigger changes go to the owner whatever the setting: removing a check, adding a role, a change toward less owner involvement, or a new stage.
- **Records.** Every change goes into `factory-changes.md`, with what changed, why, and the metric or preference behind it. Each milestone summary names the changes.
- **History and undo.** The workspace is itself a git repository (my call), so `factory.md`, the preferences and the roles have history, and any change can be undone.

**The floor is not learnable.** No preference or retooling removes the floor in section 8, the owner's standing rules (section 3), or the workers' isolation (5.3). What the owner wants can make the factory faster or more careful. It can't make it push, spend or act as root on its own.

## 9. The plugin

Its own repo, `~/repos/software-factory`, installed locally into Claude Code, and private on GitHub when the owner asks (my call).

**Contents (Builder: the exact plugin layout follows Claude Code's plugin format):**
- **`/factory-setup <project>`** (a command plus a skill). It does the following:
  - asks for the project's name and where its repo is or should be, and creates the workspace
  - after the intake, designs this project's factory with the owner (section 8a): a starting shape, the roles, the checks, the gates and the stage. It writes `factory.md` from the plugin's defaults, the owner's profile and that conversation, and asks only what those can't answer.
  - makes the workspace a git repository, so the factory's settings, preferences and roles keep their history
  - checks that superpowers is installed, and installs it from the official marketplace if not
  - writes the workspace's `CLAUDE.md` and start-up hook, and creates the check-ins
  - initializes the product repo (or adopts an existing one), with a `CLAUDE.md` holding the project's conventions and nothing about the factory
  - says how to start the coordinator: a session in the workspace folder
- **The coordinator skill:** the operating manual for sections 5 to 8, 10 and 11. The workspace's `CLAUDE.md` tells every session there to load it.
- **The runner** (`bin/factory-run`): starts one worker (section 10).
- **Role prompts** (`roles/*.md`), one per role in 5.2. They are written for isolation: a builder's prompt is complete without any knowledge of reviewers.
- **Defaults** (`defaults/factory.md`): the role table, the autonomy presets, the owner's standing rules (section 3), and parallelism.
- **The guard** (`bin/factory-guard`): the leak check of section 10.
- **The start-up hook script** (section 11).
- **Tests for the plugin itself** (section 12).

**The owner's profile (my call).** Preferences that hold across projects, such as the model rule, autonomy, proportionate security and the writing rules, live outside the plugin, in `~/.config/software-factory/profile.md`, so a plugin update never overwrites them. Settings are layered in this order: the plugin's `defaults/factory.md`, then the profile, then the project's `factory.md`. Setup creates the profile from the defaults the first time, and asks the owner to look it over.

## 10. The runner and the guard

**`factory-run <role> --brief <file> --run <run-id> --base <commit> [--input <path>…] [--model … --effort …]`** It:
1. reads the model and effort from `factory.md` for the role, unless given
2. creates `runs/<run-id>/` and a worktree of the product repo at `--base` on branch `factory/<run-id>`, in a folder outside both the repo and the workspace (`~/.factory-worktrees/<project>/<run-id>`: never under the workspace, whose `CLAUDE.md` a session would load from a parent folder), with `.factory-input/` holding the inputs
3. starts `claude -p` in the worktree:
   - **clean environment:** `env -i` with only `HOME`, `PATH`, `LANG`, `TERM`
   - **no user plugins or MCP:** the setting sources limited to the project's, `--strict-mcp-config`
   - **prompts:** the role prompt through `--append-system-prompt-file`, and the brief as the task
   - **model and effort:** `--model` and `--effort`
   - **permissions:** a permission mode suited to unattended work (Builder: pick `auto`, or an allowlist, with a reason)
   - **sandbox:** inside `sandbox-exec`. It denies writes everywhere except the worktree, the run folder's `report.md` and `status`, the temp folders, and what Claude Code itself needs (`~/.claude` and the Keychain item of the owner's login). It denies reads of the workspace except the run folder.
   - **the account (my call: answered by how the owner works).** Workers run on the owner's Claude subscription login, like the coordinator, so they share one usage pool and the same reset times. That sets the default parallelism low: one builder at a time and the three milestone checks in parallel. `factory.md` can raise it. An API-key mode is a later option.
   - **network (my call, proportionate):** workers have general outbound access, since they install dependencies and call the Claude API. What leaves the machine through git is cut instead. The worktree gets a per-worktree git config with no remotes and a `pre-push` hook that refuses, and the sandbox denies the git credential helpers. Pushes are the coordinator's alone, per the floor in section 8.
   - **the owner's global settings:** `--setting-sources project` keeps the owner's user settings and plugins out. The owner's global `~/.claude/CLAUDE.md`, if a worker would load it, must never hold factory secrets, and the setup says so. Builder: confirm what `--setting-sources` excludes, and close any gap.
4. writes `runs/<run-id>/status` (`running`, `done`, `failed`, `stopped-limit`) and the log
5. when it ends, checks that the workspace and the main checkout are unchanged, keeps the branch, and removes the worktree unless told to keep it

The coordinator starts runs in the background and is told when they finish. Workers that stop on a usage limit (`stopped-limit`) are restarted after the reset with a fresh run whose brief adds "continue from branch `factory/<run-id>`; read `report.md`".

**`factory-guard <range>`.** It checks the product repo's commits in a range for any mention of the workspace path, the factory's role names in reviewer or scenario sense, scenario ids or distinctive scenario phrases, and reviewer report text. It runs before each merge into the milestone branch. A hit blocks the merge, and the coordinator fixes it.

## 11. Continuity

- **The ledger is the truth.** Every step appends to `ledger/progress.md` (what happened, the commit, what's next), and every decision goes to `rulings.md`. A coordinator that lost its context resumes from them and from git, never from memory.
- **The start-up hook.** The workspace's `.claude/settings.json` runs a hook when a session starts there. It prints the ledger's last entries, the runs still marked `running` or `stopped-limit`, and the next step, so a new session gets a briefing instead of starting blank.
- **Check-ins while a session is open.** Setup creates recurring check-ins (`CronCreate`) that name the workspace, not one plan. The default: one after each usage reset, and one every 20 minutes while workers run. When one fires, the coordinator reads the ledger and the runs' statuses. It restarts a stalled run, goes on when nothing waits on the owner, or replies in one line. These check-ins end with the session; the hook covers the next one.
- **The coordinator's own memory** lives in the workspace's auto-memory, never in the repo's.

## 12. Testing the plugin

- **The runner, the guard and the hook script** have unit tests with a stand-in `claude` (a script that records its arguments and writes a canned report) and temp git repos. The tests check the sandbox profile's rules, the clean environment, the worktree lifecycle and the status file.
- **A dry-run mode** for `factory-setup` and `factory-run` prints what would be done.
- **An end-to-end trial:** set up a factory for a toy project (a small CLI with one outside API), run it at `autonomous`, and check that every role ran, nothing leaked into the repo, the scenarios caught a planted bug, and a usage-limit stop resumed. This uses real Claude sessions, so it costs something. The owner approves it before it runs.

## 13. Left to the builder

- Shell or Node for the scripts, and the exact plugin layout.
- The scenario format.
- The permission mode for unattended workers.
- How the coordinator watches background runs: background Bash completion notices, or a small watcher.
- The exact guard patterns.

## 14. Questions from the builder check

A builder check found four places a builder would have guessed. The owner's decisions and the earlier project's practice answer each, so each is settled above as my call:
- **What builders may know** (5.3).
- **Network and pushes** (10).
- **Which account workers use** (10).
- **Where the owner's profile lives** (9).

It also fixed the worktree location, which had been under the workspace (10).

## 15. Changes made while planning (2026-11-22)

Planning against Claude Code and git as they actually behave found six places where the text above can't be built as written, plus one residual risk. The plan (`docs/design/plan.md`, Rulings R1–R31) builds these versions, and they replace the text above where the two differ.

1. **Clones, not worktrees (section 10).** A git worktree shares the main repo's config, so its remotes can't be removed per worktree. A worker's commits would also need writes into the main repo's `.git`. So each worker gets a local clone, with no remote, at the base commit. Its branch comes back to the coordinator as a git bundle.
2. **A separate Claude config for workers (section 10).** Letting workers into `~/.claude` would expose the coordinator's transcripts, history and the plugin's hidden role prompts. So workers use their own Claude config folder. The cost is one sign-in by the owner, done once, during setup.
3. **The start-up hook ships in the plugin (section 11).** A workspace's settings can't point into the versioned plugin cache, so the hook lives in the plugin and acts only in folders that hold a `factory.md`.
4. **The "workspace unchanged" check covers the control files only (section 10).** A check of the whole workspace would fire on the coordinator's own ledger writes. It also covers the instruction files of the workers' Claude folder (its memory files, settings, skills, agents, commands, rules, hooks, output styles and plugins, but Claude Code's own `plugins/store`), which the sandbox makes read-only to workers: a change there ends a run with exit 2. Those files hold no links, and a run is refused before start when one does, or when there are more of them than the check walks (final review, 2026-11-24).
5. **The coordinator creates the check-ins at the start of each session (section 11),** not once at setup. They end with the session that made them.
6. **The trial simulates a usage limit (section 12).** A real one can't be triggered on demand, so the trial uses a runner option that stops a worker partway.
7. **Residual risk, accepted:** a worker could still read another app's token from the Keychain and push with it. Removing remotes, refusing pushes in a hook, and denying git's credential helpers cover the ordinary paths. Closing the rest would need a separate macOS user per worker, which is out of proportion here. One token a worker can always reach is the workers' own login: the Keychain item of their separate config folder (R4). Claude Code reads it through `/usr/bin/security`, so the sandbox can't hide it from a worker. The same program likely reads the coordinator's own Claude login item too (inferred). And the write allow on `~/Library/Keychains`, which the login's refresh needs, lets a worker overwrite or delete the login keychain file. The first is accepted by design: the workers' separate login is the token within reach. The second, the keychain file's write access, was accepted by the owner (2026-11-24), not by a controller ruling. The runner's proof that a worker is gone also has two accepted limits. It checks the run's process group, plus every process of the owner's whose environment carries the run's marker (`FACTORY_RUN=<project>.<run id>`, qualified because run ids are numbered per factory). First, a process can spoof another run's marker in its command line. That only makes the other run's collection refuse: the liveness proof can be defeated only toward refusing, never toward collecting early. Second, macOS shows no environment for Apple's own binaries, so one of those that left the group (with `setsid`) goes unseen; nor does any process that left the group and started with a new environment of its own, without the marker (a worker's own `claude` session, say), which can outlive the run's stop and keep spending. The marker is a net for a worker's stray server or tool, not a proof against a worker set on escaping it.

   **More residual risks, from the final review (2026-11-24).** Workers run as the owner's own account, and the sandbox's reads are a deny-list. The owner decided each of these:
   - **Other processes' command lines (accepted by the owner).** A worker can list the owner's processes with their command lines (`ps`), the coordinator's, the runner's and other runs' included. The factory puts no secret or content in a command line; another program that does exposes it.
   - **Reads are a deny-list (kept, by the owner's choice).** What the profile doesn't name stays readable to workers. That includes the coordinator's Claude Code temp folder, `/private/tmp/claude-<uid>` (its tool outputs), `~/Documents`, and the shell's rc files (`~/.zshrc`, `~/.zprofile`, `~/.bashrc`, `~/.profile`). An allow-list of reads would need every tool's and runtime's paths, and break builds in ways a deny-list doesn't.
   - **The login keychain file (accepted by the owner, 2026-11-24),** as above.
   - **Unix sockets (listed by the owner's decision, with no code change).** A worker can connect to the unix sockets the owner's programs listen on, such as a Docker daemon's or an ssh-agent's. A Docker daemon would let it run containers as the owner's Docker does; an ssh-agent, sign with the owner's loaded keys. The runner passes on neither `SSH_AUTH_SOCK` nor `DOCKER_HOST`, but a socket's path can be found. Owners who run either while the factory works should know it.

   What the final review's fixes closed: a worker may signal only its own processes; it can't write the workers' instruction files, and the integrity check covers them; the runner's liveness rule is the briefing's (a reused pid is not a live runner), and `factory-run --close` takes a dealt-with run off the briefing; an open role's brief and prompt are refused on the hidden checks' plainer names; and a worker's `PATH` holds nothing under the plugin or `~/.claude`.

8. **Onboarding and auto-resume (2026-11-24).** [2026-11-24-onboarding-and-auto-resume.md](2026-11-24-onboarding-and-auto-resume.md) amends parts of sections 9, 10 and 11 and of this section; its section 6 lists where.
9. **Trial fixes (2026-11-25).** [2026-11-25-trial-fixes.md](2026-11-25-trial-fixes.md): a filed report's 10-word runs found in its own run's open inputs aren't hidden text (section 10, R17), and the design phase has a size, budgets for the design and the plan, and a cap on review rounds.
10. **Review fixes and versioning (2026-11-26).** [2026-11-26-review-fixes-and-versioning.md](2026-11-26-review-fixes-and-versioning.md): versions and upgrades, run time caps, the light lane, levels of independence with a decision board and a decision log, and, from its build, the narrow tools that let `autonomous` land, push to a private remote and deploy locally; its section 14 lists where it changes this design, and its section 18 what changed during the build.
11. **Engines and Copilot (2026-11-29).** [2026-11-29-engines-and-copilot.md](2026-11-29-engines-and-copilot.md): workers run on an engine, Claude Code or GitHub's Copilot CLI as a second one, chosen per role by the owner; the Fable rule on every engine; and the security decisions S21–S29, the limits a Copilot worker adds included (its token within its reach for the whole run, its Keychain denial checked once on the real Copilot, by C17's one PASS on the owner's Mac on 2026-12-01).
12. **Parallel workers (2026-11-30).** [2026-11-30-parallel-workers.md](2026-11-30-parallel-workers.md): a milestone's tasks run in waves behind `parallel.mode: auto`, which only the owner's profile turns on, from the plan's `Depends on` and `Alone` lines and the tool's graph of the approved plan; every merge onto a work branch, in both modes, is made by `factory-merge`, which checks the branch, guards exactly the range it merges and records the merge; and the security decisions S30–S39, with the residuals the owner accepts (another's content taken as new commits, a stall by availability means, the repo's refs and objects readable by every worker, and smaller ones).
13. **Learning and capabilities (2026-12-01).** [2026-12-01-learning-and-capabilities.md](2026-12-01-learning-and-capabilities.md): 0.5.0's quality bar, with the floor at each library role's default, the lane derived from the records and checked at the landing, and the owner's waiver for one work as the only way down; the factory's memory, append-only, written only through `factory-memory`, rendered into briefs as notes within each role's clearance, and the owner's entries written only at the owner's prompt through the owner gate; run supervision (the silence flag, `--peek`, the owner's run budget, steers to the roles that make, and continues); the coordinator's reserve, which moves new runs off the coordinator's Claude subscription past its line; the pace defaults, each with a stricter setting; and the security decisions S40–S50 and S56–S70, with the known residuals the owner accepts. Capabilities (S51–S55) are left for 0.6.0's design.
