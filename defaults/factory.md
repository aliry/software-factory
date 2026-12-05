# Software factory: defaults

These are the plugin's default settings, the first layer of every project's factory. The settings themselves sit in the one fenced `factory` block at the end, as `key: value` lines with dotted keys. Lines in the block that start with `#` are comments, and blank lines are skipped. The prose around the block is for people.

Settings are layered in this order, and a later line wins:

1. these defaults, then their `stages.<current stage>.*` lines
2. the owner's profile, `~/.config/software-factory/profile.md`, then its stage lines
3. the project's shape, from the `shapes.<shape>.*` lines below
4. the project's `factory.md`, then its stage lines

Gates layer the same way as every other key. The preset of the `autonomy` that results from the layers is the lowest layer of the gates: it fills only the gates that no line sets, stage lines included. So the hardening stage's `gates.new-feature: owner` holds whatever the `autonomy`, unless the profile or the project sets that gate itself. The project's `size` fills the budgets the same way: its row of the sizes table below fills only the `budget.*` keys that no line sets, stage lines included, and with no `size` nothing fills them. Its row fills `fix-rounds.cap` too, beneath any line above these defaults: the defaults' own `fix-rounds.cap` line, and their stage lines, are only the fallback for a project with no `size`. `factory-config get` and `show` take `--size <size>`, which fills from that size's row instead of the project's, for a piece of work of another size. `factory-config show` prints every value with the layer it came from, and `factory-config check` reports what is wrong.

## The owner's standing rules

These hold in every project, and no setting, preference or retooling removes them:

- never push, publish, run sudo, change system settings, create accounts or handle credentials without the owner
- no real personal data in repos, tests or logs
- logs carry ids, codes, counts and durations, never content
- every feature leaves a trace (comprehensive logging)
- no terms-of-service talk in design docs
- use they/them for people

## The keys

Only the project's `factory.md` may set these:

- `project`: the project's name, lowercase letters, digits and hyphens.
- `repo`: where the product repo is, an absolute path or one starting with `~/`. It can't be the home folder or a folder above it, or be or hold the workspace or the factory's folders: workers read the repo, and `factory-config check` refuses those.
- `stage`: `exploring`, `building`, `hardening` or `maintaining`. Each stage can override any other line through `stages.<stage>.<key>`. A change of stage is a change of direction, so the owner confirms it.
- `shape`: the starting shape the project was set up from, `prototype`, `tool`, `product`, `critical` or `unset`. Shapes and stages are labels that turn nothing off: every one runs every check, and the base lines are the floor, which no shape or stage line goes below.
- `size`: how big the project is, `small`, `medium` or `large`, which sets the budgets and `fix-rounds.cap` below from the sizes table. It has no default: it is absent until the factory's design, and while it is absent no budget is set and the cap is the defaults' 5.
- `push.remote`: the one remote the coordinator may push the main branch to without asking, with `factory-push`, when the merge gate is its own, and only while each of the remote's URLs is on the owner's `push.private-remotes`. Empty or absent means every push goes to the owner.
- `scope`: the one folder of the repo, relative to it, that onboarding surveys, baselines and designs for. Empty or absent means the whole repo. It is a focus, never a fence: workers still read the whole repo, and the guard still checks all of it.
- `parallel.shared-files`: repo paths, separated by `,`, that the project's tasks share; one ending in `/` names a folder. Each entry is a canonical path relative to the repo: not empty, not absolute, not `~`-based, not starting with `-` or `:`, with no `.` or `..` part (so no leading `./`), no doubled `/`, no control character and no glob character (`*`, `?`, `[`, `]`, `{`, `}`), else `factory-config check` reports `bad-value`, and the graph refuses it (`bad-config`). These defaults carry no line of it: it is about one repo's paths, so it is the project's alone, and a line of it in the owner's profile, a shape or a stage line stops every `factory-config` command (`project-only-key`) until it is moved.

Any layer may set these:

- `main-branch`: the product repo's main branch.
- `autonomy`: `all-decisions`, `major-decisions` or `autonomous`, the level whose preset fills the gates below. The old names `guided` (now `all-decisions`) and `balanced` (now `major-decisions`) still work until 1.0: `factory-config show` prints the new name, and `factory-config check` notes the rename.
- `auto-resume`: `off` or `on`. At both settings a check-in comes every 20 minutes while any run is live or limit-stopped. With `off`, nothing restarts or continues the work without the owner: the check-in may stop a run it flagged and continue it, but it starts, restarts or continues nothing else, and a run a usage limit stopped is reported to the owner and restarts only at their go. With `on`, such a run restarts on its own after the limit resets, and the check-in also keeps work in flight moving.
- `gates.<gate>`: one gate, overriding the preset. The gates and their values are in the table below.
- `roles.<role>.enabled`, `roles.<role>.model`, `roles.<role>.effort`: whether this factory has the role, and the model and effort each of its runs gets. The defaults follow the owner's rule: Sonnet on `high` for the builders, Opus on `xhigh` for the architect and the code reviewers (the task and final reviewers), Fable on `high` for the design checker and the design, architecture and security reviewers, and Opus on `medium` for the verifier and the scenario writer; the decision board's seats are set below. Any layer may change a role's model within the floor: the model is `sonnet`, `opus`, `fable`, or a full `claude-sonnet-*`, `claude-opus-*` or `claude-fable-*` name, and Haiku or anything else is refused. For a library role, the model and the effort must each be at least these defaults' own (`roles.<role>.model` and `.effort` below), except that Opus at `xhigh` or `max` meets a Fable role's floor (an Opus line on a Fable role is judged by the role's effective model and effort, after the Fable rule, and the problem names both their sources), and no check role (the design checker, the design, architecture, task, final and security reviewers, the verifier, the scenario writer and the stand-in builder) can be turned off; a line of any layer, a stage line included, that does either is `standing-compromise`, and every run is refused while it stands. Fable never implements: `factory-config check` refuses it on a role of `kind: builder` (`fable-implements`), and so does `factory-run --model`. Wherever Fable isn't available, on the role's engine (`engines.<engine>.fable: none`), a role whose model would be Fable runs on Opus at `xhigh` instead, whatever effort it had: no effort line, of any layer, counts for it. The effort is `low`, `medium`, `high`, `xhigh` or `max`, and it goes in explicitly on every run. A custom role needs its prompt in the workspace's `roles/<role>.md`.
- `engine`: the worker CLI every role runs on unless its own line says otherwise, a registered engine: `claude` (Claude Code, the default) or `copilot` (GitHub Copilot CLI). Any other name is `unknown-engine`.
- `roles.<role>.engine`: the engine one role runs on, over `engine`. A role with a model line and no engine line gets `engine`'s, and `factory-config show` names the layer of that line (`engine@defaults`). A project may set it, as it may a role's model, but it can only send a role to the owner's own login on that engine, and to a model id the owner mapped in their profile; choosing a role's engine is still the owner's: the coordinator proposes it, and the owner says yes.
- `engines.copilot.models.<model>`: the owner's table of Copilot's model ids, one line per model a Copilot role uses, by its exact spelling here (`sonnet`, `opus`, `fable` or a full `claude-*` name), each mapped to a Copilot id of the same family (`claude-sonnet-…`, `claude-opus-…` or `claude-fable-…`). It is honoured only from the owner's profile, never from a project's `factory.md` or a stage line (`factory-config check` reports one there as `model-table-outside-profile`), so these defaults hold none. A Copilot role whose model has no line is `model-unmapped`, an id outside its model's family is `model-below-floor`, and a role's effort that the mapped id doesn't take is `effort-unsupported`; an id with no verified list of efforts passes, with a note. Claude Code has no table: `engines.claude.models.*` is `unknown-key`.
- `engines.<engine>.fable`: `available` or `none`, whether the workers' account has Fable on that engine; unset is `available`. These defaults set `engines.copilot.fable: none`, for the tested seat has no Fable on Copilot; the owner's profile sets it back to `available` for an account that has it, with its id in the table. With `none`, for an account without Fable there, every role on that engine whose model would be Fable runs on `opus` at `xhigh` instead, whatever effort it had, and `factory-config show` names the layer of that line as the source of both (`engines.claude.fable@profile`). It is the owner's own line: nothing else lowers a model. Its old name, `models.fable`, still works until 1.0, as `engines.claude.fable` of its layer: `factory-config check` notes the rename, and `show` and `get` speak the new name. Both names in one layer are `config-duplicate`.
- `board.size`: how many seats the decision board has, `3` or `5`. Its three seats are the roles `board-product`, `board-architecture` and `board-risk`, which judge a major decision at `autonomous` and never implement; at `5`, a second risk seat and a second architecture seat join them, run from those roles' prompts on `opus` at `xhigh`. The `critical` shape sets `5`. A smaller board checks less, and a larger one spends more, so a change is the owner's.
- `parallel.mode`: `off` or `auto`. With `off`, the default, the runner holds committing roles (kind `builder`, or a role file that says `commits: true`) to one live run at a time, whatever `parallel.builders` says, and `factory-config check` notes a builders cap above 1 (`parallel-off`). `off` counts from any layer, but `auto` counts only from the owner's profile itself, never from a project's `factory.md`, a shape or a stage line (`factory-config check` reports one there as `parallel-outside-profile`, and every run is refused): running more at once spends the owner's usage faster, so turning it on is the owner's.
- `parallel.builders`: how many runs of roles of kind `builder` run at once (the builder, the stand-in builder, a project's own builder), 1 to 9.
- `parallel.checks`: how many runs of every other role run at once (the reviewers, the verifier, the architect, the design checker, the scenario writer, the board's seats), 1 to 9.
- Under `auto`, each of the two caps is clamped to the owner's ceiling: the profile's own line for that key, never one of its stage lines, else these defaults' line. A project or shape line may narrow a cap, never widen it past the owner's: one above the ceiling is honoured as the ceiling, and one below it as it is; `factory-config show` and `get` print the cap that is honoured, and `check` notes each clamp (`parallel-clamped`). Under `off` the caps are as any layer sets them, and `show` prints them so: the checks cap is any layer's to set, as in 0.3.0, and the runner holds committing roles to one live run anyway.
- `fix-rounds.cap`: how many fix rounds a task gets (1 to 9); at the cap the coordinator settles each open finding with the breaker rules, as decisions by class. The size fills it from the sizes table, unless a line above these defaults sets it.
- `intake.default-size`: the size the coordinator proposes for a new piece of work at its intake, with one line on why: `project`, the project's own `size`, or `small`, `medium` or `large`. The owner confirms or corrects it, and the piece of work's size sets its budgets and its fix-round cap. The `maintaining` stage sets `small`.
- `timeout.minutes`: how long a run may take, in minutes, before the runner stops it as `stopped`, with reason `timeout` (1 to 999). A raise is the owner's, since it spends their usage.
- `roles.<role>.timeout-minutes`: the same cap for one role's runs, over `timeout.minutes` (1 to 999).
- `stall.minutes`: how long a live run may go without a line in its log, in minutes, before the briefing flags it as silent, on an engine whose output shows progress while it runs (1 to 999). It only shapes a flag, never stops a run.
- `roles.<role>.stall-minutes`: the same limit for one role's runs, over `stall.minutes` (1 to 999).
- `roles.<role>.run-budget`, `engines.<engine>.run-budget`: a run's budget, `none` or `<n> <unit>`, in its engine's units, `tokens` or `premium-requests`; the role's line wins over its engine's, and none is set here. A budget counts from the owner's profile: a project's `factory.md` or a stage line may only lower it (`budget-outside-profile`), and a unit the role's engine doesn't meter is `budget-unmetered`. A run that reaches its budget is stopped (exit 4).
- `reserve.at`, `reserve.engines`, `engines.claude.account`: the coordinator's reserve, how far the coordinator's Claude subscription may be spent before new runs move elsewhere (`off`, or a whole percent from `50%` to `95%`), where they may move (`all`, or engine names separated by `,`), and whether the workers' Claude login shares that subscription (`auto`, `shared` or `separate`; `auto` counts as shared). Each is honoured only from the owner's profile, never a project's `factory.md` or a stage line (`reserve-outside-profile`).
- `builders.truth-edits` (`allow` or `refuse`), `parallel.start` (`eager` or `wave`), `security.review-docs-and-tests` (`false` or `true`), `security.prompt-files` (`none`, or repo-relative globs separated by `,`, a folder written `<folder>/**`): the pace defaults, each with a stricter setting. Any layer may set them, and a stricter value at any layer wins: `refuse`, `wave` and `true` hold from wherever they are set: `refuse` stops a builder correcting a doc or test line outside its Files list that its own change made false, `wave` keeps 0.4.0's barrier, the next wave starting once every task of this one is merged, and `true` keeps the security review of a range of only docs and tests; and `security.prompt-files` is every layer's globs together, each naming files the bar takes as instruction files, whose change always gets its security review.
- `budget.design-lines`: the most lines a design should have (1 to 99999).
- `budget.plan-lines`: the most lines a plan should have (1 to 99999).
- `budget.review-rounds`: the most full review rounds each document gets, the design and the plan each counted on its own (1 to 9).
- `scenarios.depth`: how many hidden scenarios to write: `none`, `standard` or `deep`.
- `security.review-designs`: `true` sends every design to the security reviewer too.
- `sandbox.code-root`: the folder where the owner keeps their repos, set at setup. Workers can't read it, except the product repo itself. It can't be the home folder or a folder above it: `factory-config check` refuses that, since workers couldn't then read Claude Code or their tools.
- `sandbox.writable`, `sandbox.deny-read`: extra paths, separated by `,`, that workers may write, or may not read. The defaults set neither: the installed plugin's own folder, which holds the role prompts workers mustn't see, is always denied, whatever these say. `sandbox.writable` is honoured only from the owner's profile, never from a project's `factory.md` or a stage line (`factory-config check` reports one there as `writable-outside-profile`, and `factory-run` refuses it): a folder workers may write is the owner's to grant. A `sandbox.deny-read` path that is the product repo or above it still denies everything else there, but never the repo itself; one inside the repo denies that part.
- `push.private-remotes`: the URLs, separated by `,`, of the remotes the owner confirmed private, each as the repo's config gives it. The defaults set none. `factory-push` pushes only to a remote whose every URL is on it, and, when `gh` is installed, only while GitHub says a GitHub one is `PRIVATE`. Like `sandbox.writable`, it is honoured only from the owner's profile, never from a project's `factory.md` or a stage line (`factory-config check` reports one there as `remotes-outside-profile`, and `factory-push` refuses it): a remote the factory pushes to without asking is the owner's to grant.
- `deploy.local.approved`: the local deploy blocks the owner approved, as `<repo>:<sha256>` entries separated by `,`. Each is the absolute path of a project's repo, as its workspace recorded it (`factory.repo`, which the coordinator can't edit), and the sha256 of the exact text of the first `sh` block under `## Local deploy` in that repo's `CLAUDE.md`, as the main branch holds it: the lines between its fences, each with its newline. The defaults set none. `factory-deploy` runs a block only while its hash is on this list for its repo, so a changed block comes back to the owner, who sees it in full before they approve it. Like `sandbox.writable`, it is honoured only from the owner's profile, never from a project's `factory.md` or a stage line (`factory-config check` reports one there as `approval-outside-profile`, and `factory-deploy` refuses it): commands the factory runs on the owner's machine without asking are the owner's to grant. The block is for this machine only: a deploy to production or anything public leaves the machine, so it stays the owner's at every level.
- `deploy.timeout-minutes`: how long each line of a local deploy may take, in minutes, before `factory-deploy` stops it, and the lines after it don't run (1 to 999).
- `guard.extra-phrases`, `guard.allow`: phrases, separated by `;`, that the leak guard adds to its hidden list, or lets through.
- `promote.design-dir`, `promote.plan-dir`: where in the product repo approved designs and plans are copied, relative to the repo.
- `memory.brief-entries`, `memory.brief-bytes`: the most notes from the factory's memory one brief carries (1 to 20), and the most bytes their section takes (500 to 16000); a note that doesn't fit is left out whole.
- `memory.fact-days`: how many days a fact in the factory's memory stays fit to reuse after its last check (1 to 90); `factory-memory due` lists the ones past it.

Only these defaults may set `presets.<preset>.gates.<gate>`, `shapes.<shape>.<key>`, `sizes.<size>.budget.<key>` and `sizes.<size>.fix-rounds.cap`.

## The gates

The default is `autonomous`, and each gate can be overridden on its own. The levels are named by the decisions that wait for the owner: `all-decisions` (once `guided`) and `major-decisions` (once `balanced`). The old names work until 1.0, with the same gates.

| Gate key | `all-decisions` | `major-decisions` | `autonomous` |
|---|---|---|---|
| `gates.design` | owner | owner | coordinator |
| `gates.plan` | owner | coordinator | coordinator |
| `gates.scenarios` | owner | owner-skim | coordinator |
| `gates.intent` | ask | ask | decide |
| `gates.milestone-summary` | wait | inform | inform |
| `gates.merge` | owner | owner | coordinator |
| `gates.new-feature` | coordinator | coordinator | coordinator |

At every level, these always loop the owner in, and no setting changes that:

- a push, a publish, a release, or anything else that leaves the owner's machine (unless the project's `factory.md` names a remote in `push.remote`), a deploy to production or anything public included
- sudo, system settings, accounts, credentials and secrets
- spending money beyond the AI calls
- deleting data or history (a force-push, a removed branch that holds unmerged work)
- a change of the project's direction (its platform, its main technology, its scope, or a design decision the owner made), a change of stage included
- anything the coordinator isn't sure belongs on this list

## The shapes

A project starts from the nearest shape, and its own lines adjust from there.

| Shape | For | Starts with |
|---|---|---|
| `prototype` | learning or throwaway | every role, scenarios, stand-ins, as `product`: since 0.5.0 a shape turns no check off |
| `tool` | small, for the owner | every role, scenarios, stand-ins, as `product` |
| `product` | for others, or long-lived | every role, scenarios, stand-ins |
| `critical` | money, health, personal data | `product`, plus deeper scenarios and a board of five |

## The sizes

The project's `size`, or a piece of work's, fills each budget that no line sets, and any layer may set a budget itself. It fills `fix-rounds.cap` beneath any line above these defaults: the plain `fix-rounds.cap: 5` below is only the fallback, for a project with no `size`.

| Key | `small` | `medium` | `large` |
|---|---|---|---|
| `budget.design-lines` | 300 | 800 | 2000 |
| `budget.plan-lines` | 400 | 1200 | 2500 |
| `budget.review-rounds` | 1 | 2 | 3 |
| `fix-rounds.cap` | 3 | 5 | 5 |

## The stages

- `exploring`: for spikes; since 0.5.0 it turns no check off.
- `building`: the defaults as they are.
- `hardening`: deeper security and scenario checks, and no new features without the owner.
- `maintaining`: small changes with a lighter process: the coordinator proposes `small` for each new piece of work (`intake.default-size: small`), which sends it through small work's light lane.

```factory
# Roles, by the owner's rule (2026-11-27): Sonnet builds on high; Opus writes designs and plans and
# reviews code, on xhigh; Fable reviews designs, architecture and security, on high; Opus tests, on medium.
# Fable never implements.
roles.architect.enabled: true
roles.architect.model: opus
roles.architect.effort: xhigh
roles.design-checker.enabled: true
roles.design-checker.model: fable
roles.design-checker.effort: high
roles.design-reviewer.enabled: true
roles.design-reviewer.model: fable
roles.design-reviewer.effort: high
roles.builder.enabled: true
roles.builder.model: sonnet
roles.builder.effort: high
roles.task-reviewer.enabled: true
roles.task-reviewer.model: opus
roles.task-reviewer.effort: xhigh
roles.architecture-reviewer.enabled: true
roles.architecture-reviewer.model: fable
roles.architecture-reviewer.effort: high
roles.security-reviewer.enabled: true
roles.security-reviewer.model: fable
roles.security-reviewer.effort: high
roles.scenario-writer.enabled: true
roles.scenario-writer.model: opus
roles.scenario-writer.effort: medium
roles.verifier.enabled: true
roles.verifier.model: opus
roles.verifier.effort: medium
roles.stand-in-builder.enabled: true
roles.stand-in-builder.model: sonnet
roles.stand-in-builder.effort: high
roles.final-reviewer.enabled: true
roles.final-reviewer.model: opus
roles.final-reviewer.effort: xhigh
# The decision board's seats (spec 13.4): hidden reviewers that judge and never implement.
roles.board-product.enabled: true
roles.board-product.model: opus
roles.board-product.effort: xhigh
roles.board-architecture.enabled: true
roles.board-architecture.model: fable
roles.board-architecture.effort: xhigh
roles.board-risk.enabled: true
roles.board-risk.model: fable
roles.board-risk.effort: xhigh

# Process
engine: claude
engines.claude.fable: available
# Copilot: none, for the tested seat has no Fable there (C5); set available in your profile if yours has it.
engines.copilot.fable: none
# The reserve (spec 5.6.7): from the profile's own lines only, never a project's or a stage line.
reserve.at: 80%
reserve.engines: all
engines.claude.account: auto
autonomy: autonomous
board.size: 3
auto-resume: off
main-branch: main
parallel.mode: off
parallel.builders: 1
parallel.checks: 3
parallel.start: eager
fix-rounds.cap: 5
intake.default-size: project
timeout.minutes: 120
stall.minutes: 15
deploy.timeout-minutes: 10
scenarios.depth: standard
security.review-designs: true
security.review-docs-and-tests: false
security.prompt-files: none
builders.truth-edits: allow
memory.brief-entries: 8
memory.brief-bytes: 4000
memory.fact-days: 30
sandbox.code-root: ~/repos
promote.design-dir: docs/design
promote.plan-dir: docs/plans

# Autonomy presets (design §8)
presets.all-decisions.gates.design: owner
presets.all-decisions.gates.plan: owner
presets.all-decisions.gates.scenarios: owner
presets.all-decisions.gates.intent: ask
presets.all-decisions.gates.milestone-summary: wait
presets.all-decisions.gates.merge: owner
presets.all-decisions.gates.new-feature: coordinator
presets.major-decisions.gates.design: owner
presets.major-decisions.gates.plan: coordinator
presets.major-decisions.gates.scenarios: owner-skim
presets.major-decisions.gates.intent: ask
presets.major-decisions.gates.milestone-summary: inform
presets.major-decisions.gates.merge: owner
presets.major-decisions.gates.new-feature: coordinator
presets.autonomous.gates.design: coordinator
presets.autonomous.gates.plan: coordinator
presets.autonomous.gates.scenarios: coordinator
presets.autonomous.gates.intent: decide
presets.autonomous.gates.milestone-summary: inform
presets.autonomous.gates.merge: coordinator
presets.autonomous.gates.new-feature: coordinator

# Shapes (design §8a): prototype, tool, product and critical. Since 0.5.0 no shape turns a check
# off, so prototype, tool and product set nothing here; critical raises.
shapes.critical.security.review-designs: true
shapes.critical.scenarios.depth: deep
shapes.critical.board.size: 5

# Sizes (trial fixes §2)
sizes.small.budget.design-lines: 300
sizes.small.budget.plan-lines: 400
sizes.small.budget.review-rounds: 1
sizes.medium.budget.design-lines: 800
sizes.medium.budget.plan-lines: 1200
sizes.medium.budget.review-rounds: 2
sizes.large.budget.design-lines: 2000
sizes.large.budget.plan-lines: 2500
sizes.large.budget.review-rounds: 3
sizes.small.fix-rounds.cap: 3
sizes.medium.fix-rounds.cap: 5
sizes.large.fix-rounds.cap: 5

# Stages (design §8a): exploring, building, hardening and maintaining. Since 0.5.0 no stage turns a
# check off, so exploring and building set nothing here.
stages.hardening.roles.security-reviewer.effort: xhigh
stages.hardening.scenarios.depth: deep
stages.hardening.gates.new-feature: owner
stages.maintaining.scenarios.depth: standard
stages.maintaining.intake.default-size: small
```
