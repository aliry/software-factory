# Learning: the factory's design, memory, retooling, stages and custom roles

The plugin is the foundation: the runner, the guard, the role library, the presets and the floor. This project's line is its own `factory.md` and `roles/`, and it is yours to design with the owner and to adjust as you learn. Each record's format is in [ledger.md](ledger.md).

**How the settings layer,** later winning: the plugin's defaults, then their `stages.<stage>.*` lines; the owner's profile, then its stage lines; the project's shape; the project's `factory.md`, then its stage lines. The preset of the resulting `autonomy` fills only the gates that no line sets. So a profile or shape line beats a stage line of the defaults, and only the project's own `stages.<stage>.<key>` lines come after everything. `factory-config show` prints each value with the layer it came from (`project`, `profile`, `shape:tool`, `stage:hardening@defaults`, `autonomy:autonomous@profile`).

## Making a change

Every change to the factory, whoever asked for it, goes the same way:

1. **With no run going.** `factory.md` and `roles/` are control files: a run that sees them change ends with exit 2 ([runs.md](runs.md)). This prints nothing when no run is going:

   ```sh
   grep -l '^running ' runs/*/status 2>/dev/null
   ```

   Wait for the completion notices; never stop a run to make room. A run it lists that the briefing calls "process gone" is dealt with first, then closed with `factory-run --close`, which records it `failed` so this no longer lists it ([runs.md](runs.md)).
2. **Edit** the `factory` block of `factory.md`, or a file in `roles/`. Write only the lines that differ from the layers below, and never copy the defaults or the profile in.
3. **Check it.** `factory-config check` prints nothing and exits 0. It lists every problem otherwise: fix each and run it again. Then read the value back, and its layer, with `factory-config get <key>` or `factory-config show`.

   ```sh
   factory-config check
   factory-config show
   ```

4. **Record it:**
   - an entry in `factory-changes.md`: what, why, the evidence, and who approved it
   - a decision in `ledger/rulings.md` when you approved it ([decisions.md](decisions.md))
   - a ledger entry, as any step
5. **Commit the workspace.** Commit any pending work first (the ledger, a decision, a brief), then the change, so the change is a commit of its own and `git show` of it is the whole change:

   ```sh
   git -C <workspace> -c core.hooksPath=<workspace>/.git/hooks add -A && git -C <workspace> -c core.hooksPath=<workspace>/.git/hooks commit -q -m "factory: builder effort raised to xhigh"
   ```

**Undoing a change** is a new change: the old line back, and an entry in `factory-changes.md` that names the one it undoes. `git log -p -- factory.md roles/` shows every version.

**A folder workers may write is never a `factory.md` line.** `sandbox.writable` counts only in the owner's profile, `~/.config/software-factory/profile.md`: in `factory.md` or a stage line, `factory-config check` reports it (`writable-outside-profile`) and every run is refused. When a toolchain check shows a cache that has to last between runs, because fetching it again in every run is too slow, propose the folder to the owner as a `sandbox.writable` entry, with why, and say that it widens the sandbox and is shared by every later run, of every project. A per-run cache is preferred: a flag or an environment variable that keeps it in the clone or in `$TMPDIR`, which the check's `worked with` lines give and the repo's `CLAUDE.md` then records, widens nothing, so propose a folder only when no per-run cache will do. They add it to their profile, or approve the prompt when you edit the profile at their yes. Record it as any change, in `factory-changes.md` and the ledger, with the owner as its approver.

### Who approves

**Always the owner, at every autonomy level** (design §8a):
- **A waiver, for one work** (`factory-bar waive`): a check not run, or a model or an effort below the plugin's default, for that work alone, at the owner's word ([quality-bar.md](quality-bar.md), Waivers). A standing compromise can't be made (`standing-compromise`): no line turns a check role off, turns `security.review-designs` off (`security.review-designs: false`), makes `scenarios.depth` shallower than `standard`, or runs a library role below its default, and no role file checks less. A lower `fix-rounds.cap` is the owner's too.
- **Every owner entry in memory,** local or shared, and retiring one (`factory-memory owner add`, `factory-memory owner retire`): each asks the owner ([memory.md](memory.md)).
- **A run budget,** set, raised or removed (`engines.<engine>.run-budget`, `roles.<role>.run-budget`, in the profile): it decides how much one run may spend before the runner stops it ([supervision.md](supervision.md), Budgets).
- **The reserve,** set or changed (`reserve.at`, `reserve.engines`, `engines.claude.account`, in the profile): it decides when new runs move off the coordinator's subscription, and where to. Never propose raising `reserve.at` or turning it off ([supervision.md](supervision.md), The reserve).
- **Adding a role:** a library role this factory doesn't have (its `.enabled` line from `false` to `true`), or a custom role.
- **Less owner involvement:** a gate moved toward you (`owner` to `owner-skim` to `coordinator`, `ask` to `decide`, `wait` to `inform`), `autonomy` moved toward `autonomous`, a window toward less involvement ([decisions.md](decisions.md), Windows), `push.remote` set, or a local deploy block approved (`deploy.local.approved`, below).
- **A new stage:** any change of `stage` (the floor).
- **A higher parallel cap:** more runs at once spend the owner's usage limits faster.
- **`parallel.mode` set to `auto`,** which the owner sets in their profile: tasks of one milestone then run side by side, in waves.
- **Removing a `parallel.shared-files` entry:** a file two tasks may then both change runs them side by side, and their merge may conflict.
- **A change of `board.size`,** from `3` to `5` or back: a smaller decision board checks less, and a larger one spends more of the owner's usage ([decisions.md](decisions.md)).
- **Choosing or changing a role's engine,** `engine` or `roles.<role>.engine`, its first setting included: it decides which program the role's workers run on, whose account and usage limit they spend, and whose login they need. Propose it, with why; for Copilot, name the README's [Workers on Copilot](../../../README.md#workers-on-copilot) item 6 in the proposal: the owner should keep no `copilot login` of their own on this Mac, because of the Claude workers, whatever C17 shows (README Workers on Copilot item 6). C17 passed once, on 2026-12-01, on the plugin owner's Mac and Copilot CLI 1.0.117: one run, on that Mac and that Copilot version, and it shows nothing about Claude workers; the owner re-runs it after a Copilot CLI upgrade. A C17 PASS covers Copilot workers only; the Claude rule (README, Pushing with another app's token) stands whatever C17 shows. At their yes, make it as for `board.size`. Never move a role to another engine on your own, to get round a refusal or a usage limit included. Asking the owner, who may move a role by hand, is allowed.
- **A raise of `timeout.minutes`,** or of a role's `roles.<role>.timeout-minutes`: a longer cap lets a run that hangs spend more of the owner's usage before it is stopped.
- **The pace keys,** `builders.truth-edits`, `parallel.start`, `security.review-docs-and-tests` and `security.prompt-files`, at any layer, are the owner's to set: their defaults are the fast values, the owner's own. You may raise one, as a small change (below), and never lower one: the strictest value among the layers wins, so a raise of yours stands until the owner takes it out.
- **A change of `scope`,** its first setting at onboarding included: it decides which folder is surveyed, baselined and designed for ([onboarding.md](onboarding.md)).
- **A change of `size`,** or of a `budget.*` line, as `budget.review-rounds: 3`: they set the factory's proportion, how long a design or a plan may run and how many full reviews each gets.
- **Any `guard.allow` entry,** whatever it lets through: a false positive, a quoted passage, or a scenario's id the base holds, but for a phrase of a retired hidden entry of the memory, which is a small change (below). It is an exception to the guard that keeps hidden text from workers, and it holds wherever the words come from: an entry lets through a hidden phrase, a scenario's id or guard value, or a finding id that is the entry itself, and every run of ten words the entry holds, from a scenario, a review, a hidden entry of the memory or a role prompt alike. Propose the entry and its ruling; at their yes, add it with no run going, and give it its entry in `factory-changes.md`.
- **A change of `auto-resume`,** from `off` to `on` or back: it decides when the owner's usage pool is spent on new work, a run a usage limit stopped restarted, and the next task started. The check-in supervises at both settings, so a change made mid-session leaves it as it is ([the coordinator skill](../SKILL.md), step 4).
- **Anything you aren't sure is small.**

**Small changes follow `autonomy`** (`factory-config get autonomy`): at `all-decisions`, propose each to the owner and make it at their yes; at `major-decisions` or `autonomous`, make it as a decision of yours, and the next milestone summary names it. Small means the factory checks more, or asks the owner more:
- **Raising a model or an effort,** by any number of steps, as `roles.builder.effort: xhigh` or `roles.task-reviewer.model: fable`. A raise never puts `fable` on a role of `kind: builder` (the builder, the stand-in builder, a project's own builder): Fable reviews; it never implements (the plugin's defaults). Lowering a model or an effort is never a small change: only the owner's waiver, for one work, does it.
- a pace key raised: `builders.truth-edits: refuse`, `parallel.start: wave`, `security.review-docs-and-tests: true`, or a glob added to `security.prompt-files`
- the `memory.*` keys (`memory.brief-entries`, `memory.brief-bytes`, `memory.fact-days`), and the silence limit, `stall.minutes` or a role's `roles.<role>.stall-minutes`: each shapes a note or a flag, never a check
- a project's line that lowers a run budget the profile set, in the same unit, unless `factory-run --dry-run` for a role it reaches then says `no alternative` where it named one before (its unit isn't one the alternative meters): that line is the owner's, since it would keep the role's runs on the coordinator's subscription past the reserve
- a phrase in `guard.allow` for a retired hidden entry of the memory that blocks an open brief ([memory.md](memory.md), Clearance)
- deeper scenarios, as `scenarios.depth: deep`, while this factory has the scenario writer and the verifier
- `security.review-designs: true`, while it has the security reviewer
- a gate moved toward the owner, or a window toward more involvement, which follows the level as such a gate does
- a phrase added to `guard.extra-phrases`
- a line in an additions file, `roles/architect.add.md` or `roles/builder.add.md`, with the owner's yes; for any other role, a lesson in memory (Custom roles, below)
- adding a `parallel.shared-files` entry, with no run live: it keeps more tasks apart

**Taking a change to the owner:** what would change (the lines), why, the evidence (a metric, an owner's entry in memory, an escaped bug), what it costs, and how it is undone. Wait for their yes. Until then the factory stays as it is, and the work goes on under it.

## Designing the factory after the first intake

After the project's first intake, and before its first design ([design-phase.md](design-phase.md)), design its factory with the owner. It is a short conversation, not a form.

1. **Gather what you know** from the intake, the toolchain probe's report ([design-phase.md](design-phase.md)), the memory's owner entries (`factory-memory list --kind owner`) and `factory-config show`:
   - **what is being built:** its platform and technology, its size, and how much is at stake: what a bug or a leak would cost
   - **what the toolchain can do in the sandbox:** what the probe found to work, what it found refused, and the caches it found must persist
   - **who it's for:** the owner alone, a family, or the public
   - **the owner's profile:** their autonomy, and any models and efforts they pinned, as `factory-config show` lists them with `(profile)`
2. **Propose a shape and a size,** each with one line on why. The owner confirms both in one answer. The shape is the nearest of the four. No shape lowers the bar: every check role runs in each ([quality-bar.md](quality-bar.md)).

   | Shape | For | What it changes |
   |---|---|---|
   | `prototype` | learning or throwaway | nothing: a label. A lighter first work is the owner's waiver for that work, asked by the owner |
   | `tool` | small, for the owner | nothing: a label |
   | `product` | for others, or long-lived | nothing: every role, scenarios, stand-ins |
   | `critical` | money, health, personal data | it raises: `security.review-designs: true`, `scenarios.depth: deep` and `board.size: 5`, from the plugin's defaults |

   The size follows from what step 1 gathered: what is built, how big it is, and what is at stake. It sets the budgets, the most lines a design and a plan should have and the most full review rounds each gets ([design-phase.md](design-phase.md)):

   | Size | Fits | `budget.design-lines` | `budget.plan-lines` | `budget.review-rounds` |
   |---|---|---|---|---|
   | `small` | a tool, or a change of a few files | 300 | 400 | 1 |
   | `medium` | an app or a service of several parts | 800 | 1200 | 2 |
   | `large` | many parts, or much at stake | 2000 | 2500 | 3 |

   **State a rough cost** with the proposal, in runs, so the owner knows what they agree to. A first piece of work, from the intake to the merge, takes about this many runs for the shape and size you propose:

   | Size | `prototype`, `tool` or `product` | `critical` |
   |---|---|---|
   | `small` | 30 | 35 |
   | `medium` | 70 | 80 |
   | `large` | 140 | 160 |

   Later small work in the light lane takes 5 runs, plus 2 per fix round, or 3 when the fix answers the security review ([small-work.md](small-work.md)). At `autonomous`, add the decision boards: one board for each review whose findings are contested, of three runs when its first round agrees and six when it doesn't, or five and ten at five seats. Say it as a rough number: the table comes from the lifecycle's run counts and the first trial's records, and `factory-metrics` corrects it as the work goes.

3. **Adjust each line** from there, and say each change in a few words:
   - **roles:** a custom role this project needs (below)
   - **checks:** `scenarios.depth`, `security.review-designs`, an effort
   - **scenarios for a product that runs only in a simulator** the sandbox can't drive, as the probe found: the verifier can't run it there. Point the scenarios at what can run, the product's logic through a small command-line harness the plan builds, said in the prose of `factory.md` and in the design's brief. A standing line can't turn them off: only the owner's waiver of `scenarios`, for one work, at their word, does ([quality-bar.md](quality-bar.md)). The simulator's own tests are then host-only checks ([milestones.md](milestones.md))
   - **a cache that must persist,** from the probe: a `sandbox.writable` proposal to the owner, as above
   - **gates:** `autonomy`, or one gate, as `gates.design: owner`
   - **the remote,** when the repo has one: propose `push.remote: <remote>` once, with one line on what it means: after each landing at a merge gate that is yours, `factory-push` sends the main branch, and nothing else, to that remote without asking. Check its visibility first, with `gh repo view github.com/<owner>/<name> --json visibility` when `gh` is installed, and ask the owner to confirm it. For a private one, ask them to add its URL, as the repo's config holds it, to `push.private-remotes` in their profile, with any credential taken out of the URL first (a credential helper keeps it; a URL that holds one is refused), `~/.config/software-factory/profile.md`, URLs separated by `,`: propose the line, and their yes to the prompt when you edit the profile at their word is the approval. `factory-push` pushes only to a remote whose every URL is on that list, and, with `gh` installed, only while GitHub calls a GitHub one private: a repo that turned public goes to the owner again. Like `sandbox.writable`, the list counts only in the profile: in `factory.md` or a stage line, `factory-config check` reports it (`remotes-outside-profile`). For a public remote, say so: every push to it goes to the owner
   - **the local deploy,** when the product runs on this Mac (a tool to install, a service to restart, containers to bring up): say that a plan task will write a `## Local deploy` section in the repo's `CLAUDE.md`, and that its block comes to the owner for approval once it is on the main branch (Approving a local deploy, below). A deploy to production or anything public never goes in it
   - **parallelism:** `parallel.builders` and `parallel.checks`
   - **the stage:** `stage: building` as setup wrote it, or `stage: exploring` for a project that starts with spikes
   - **in the prose of `factory.md`,** above the block, since no setting holds them: the test kinds and stand-ins the project needs, and its own rules
4. **Ask only what those sources can't answer,** one question at a time: who will use it, when the intake didn't say; whether it holds personal data; how involved the owner wants to be in this project, when it differs from their profile.
   - **Always ask about `auto-resume`,** as one question, whatever the sources say. Say what each value means: a check-in runs every 20 minutes while a run is live or limit-stopped at both, and watches for a run that goes silent or hangs; at `off`, no new work spends the owner's usage pool while they are away: a run a usage limit stops, and the next task, wait for their go; at `on`, a stopped run restarts on its own after the limit resets, and the work goes on. Propose the value it has now, the profile's (`factory-config get auto-resume`). Say the cost of `off`, once: work that a usage limit stopped waits until the owner returns, and a run that hangs is stopped and continued, but nothing new starts.
   - **The product's own words,** when the intake's `factory-guard --words` listed any ([design-phase.md](design-phase.md), Intake): propose them all as `guard.allow` entries, each with its ruling, in one question. Say what an entry means: a brief may hold that word, and the guard lets it through. Every entry is the owner's, so only those they say yes to are written, and the rest are rephrased in the brief.
5. **Write the lines** into the `factory` block, with the owner's corrections: `shape: <shape>` in place of `shape: unset`, `size: <size>` after it, the stage, and only the overrides. `auto-resume: <value>` goes in only when the owner's answer differs from the profile's value, as `auto-resume: on` over a profile's `off`, and `guard.allow` holds the product's words the owner said yes to. A custom role's file goes into `roles/` before its lines, or the check reports `unknown-role`. A family app that holds personal documents might read:

   ```factory
   project: sample-app
   repo: ~/repos/sample-app
   stage: building
   shape: critical
   size: medium
   gates.design: owner
   roles.privacy-reviewer.enabled: true
   roles.privacy-reviewer.model: fable
   roles.privacy-reviewer.effort: high
   guard.extra-phrases: privacy reviewer; PRVX
   ```

   `guard.extra-phrases` and `guard.allow` each hold phrases separated by `;`. Add a phrase to the line that is there: a key set twice is refused (`config-duplicate`).

6. **Check, record and commit,** as in "Making a change": `factory-config check`, then one entry in `factory-changes.md` (`factory designed: <shape>`, approved by the owner), a ledger entry (`intake: factory designed`), and the commit. Later pieces of work use the factory as it stands.

## Approving a local deploy

When the product runs on this Mac, the plan has a task write a `## Local deploy` section in the repo's `CLAUDE.md`, as it writes the build and test commands ([final-and-merge.md](final-and-merge.md)): one `sh` block, one command per line, a server started detached, and nothing that reaches production or anything public. Once that section is on the main branch, `factory-deploy` refuses it as `deploy-unapproved`, and prints the block and the approval it needs, `<repo>:<sha256>`: the recorded repo's absolute path, and the sha256 of the block's exact text. Bring the owner:

- **the block in full,** exactly as `factory-deploy` printed it: what they approve is what runs, line for line
- **what approving it means,** in one line: after each landing at a merge gate that is yours, `factory-deploy` runs exactly these lines on this machine, in the main checkout, without asking, each stopped at `deploy.timeout-minutes` (10 by default); a block that changes by one character is a new block, and comes back to them once
- **the profile line:** `deploy.local.approved: <repo>:<sha256>` in `~/.config/software-factory/profile.md`, entries separated by `,`, in place of this repo's old entry. Propose it: their yes to the prompt when you edit the profile at their word is the approval. That prompt shows only the hash, and you are the one who showed them the block, so ask them to run `factory-deploy --workspace <workspace>` in a terminal of their own first: it runs nothing while the block is unapproved, prints the block as the main branch holds it and the line to add, and they compare that line with yours

Like `sandbox.writable`, the line counts only in the profile: in `factory.md` or a stage line, `factory-config check` reports it (`approval-outside-profile`), and `factory-deploy` refuses it. Never propose a block that deploys to production or anything public, runs sudo, or spends money: it goes back to a plan task, and that deploy stays the owner's.

## Memory

What the owner wants, and what the factory learns, go into the memory, through `factory-memory`: the owner's statements, in their words; your inferences about what they want, `tentative` until they confirm them; lessons, what works, and facts. What to keep, how, and what memory can't do: [memory.md](memory.md). Settings are not memory: a change to the factory still goes through "Who approves" and `factory-changes.md`.

## The retrospective at each milestone's end

After the milestone's summary ([milestones.md](milestones.md)), and with no run going, look back at the milestone, and change the factory where the evidence says so.

**The signals,** from `metrics.md`, the milestone's `triage.md`, the ledger, `factory-memory due` and `factory-metrics --supervision` ([supervision.md](supervision.md), Signals for the memory):
- **Wasted effort:** fix rounds that kept going, tasks parked at the cap, limit stops, runs stalled, budget-stopped or continued.
- **Escaped bugs:** a kind of problem that got past every check ([final-and-merge.md](final-and-merge.md) says how one is counted).
- **Too many or too few questions:** the owner asked often about what they always approve; or decisions they reversed, and surprises.

**The changes** are to `factory.md`, and to `roles/` for a role's wording. Some that fit those signals:

| Signal | Change | Approved by |
|---|---|---|
| fix rounds past the third, or tasks parked at the cap | the builder's effort raised | autonomy |
| an escaped bug a reviewer should have caught | that reviewer's effort up, or deeper scenarios | autonomy |
| an escaped bug no check covers | a role turned on, or a custom role | the owner |
| the owner always approves at a gate | that gate toward you | the owner |
| decisions the owner reversed | that gate toward the owner | autonomy |

- **A reviewer is never narrowed:** a reviewer that finds nothing is evidence the work was good.
- **A pattern becomes a lesson** in memory: one root cause found in two works, or in three tasks of one work, or an escaped bug a brief could have prevented, written in your words, with its measure and baseline, for the role that made the mistake ([memory.md](memory.md)). A lesson due for its measure gets its outcome here.
- **Small changes** follow the autonomy setting, as decisions ("Who approves", above).
- **Bigger changes always go to the owner:** adding a role, less owner involvement, or a new stage. No change removes a check. A waiver is never a retrospective's change: only the owner raises one, for one work ([quality-bar.md](quality-bar.md), Waivers).
- **Recording:** every change is an entry in `factory-changes.md`, and the workspace is committed, so it can be undone with git. The next milestone summary names the changes.
- **Ledger the retrospective,** even with no change: `M2: retrospective`, with what changed and what went to the owner in the result line. Then the next milestone, or after the last one, the final review.

A raised effort never replaces a split task or a corrected plan: when a task fails for its size or the plan's defect, that is a decision on the work ([runs.md](runs.md)), not a change to the factory.

## Stages

`stage` is one of four. Each stage's lines in the plugin's defaults change:

- **`exploring`:** nothing: a label, for a project that starts with spikes, which never land and so stay outside the bar.
- **`building`:** nothing: the defaults as they are.
- **`hardening`:** deeper scenarios (`scenarios.depth: deep`), the security reviewer at `xhigh`, and new features wait for the owner (`gates.new-feature: owner`).
- **`maintaining`:** standard scenarios (`scenarios.depth: standard`), for small changes with a lighter process.

Those lines are the defaults' own, so a later layer wins over them. They apply unless the owner's profile pins that role or key (setup writes the profile's role lines commented out, so none is pinned until the owner uncomments one), and a shape's line wins too: the `critical` shape keeps scenarios deep. `factory-config show` says which hold: a value from `stage:hardening@defaults` is the stage's. To make a stage do something for this project whatever the other layers say, give the project its own stage line, as `stages.hardening.roles.security-reviewer.effort: xhigh`. A project's stage line is a change like any other, approved by what it does: `stages.exploring.gates.design: coordinator` is less owner involvement.

**When to propose a change of stage,** at a milestone summary or the end of a piece of work:
- `exploring` to `building`: the spikes have settled the approach, and the owner wants it built for real
- `building` to `hardening`: the plan's last milestone is done, and what is left is making it sturdy before others rely on it
- `hardening` to `maintaining`: it is in use, and the work is small fixes
- `maintaining` to `building`: the owner starts asking for features again, or a large piece of work

**The owner always confirms a stage change,** at every autonomy level: it is a change of the project's direction (the floor). Say which stage, why, and what its lines would change, as `factory-config show` would print them. At their yes, make it as in "Making a change", between milestones or pieces of work.

## Custom roles

A project can add a role the library lacks: an accessibility reviewer, a data-migration checker, an iOS UI tester, a privacy reviewer. Adding one always goes to the owner.

1. **Write `roles/<name>.md`,** in the workspace, as a role file the runner accepts:
   - **The frontmatter:** `name` (the file's name: a lowercase letter, then lowercase letters, digits and hyphens), `kind` (`builder`, `reviewer` or `writer`), `clearance` (`open` or `hidden`), `commits` (`true` only for a role whose branch comes back to be merged; `commits: true` needs `kind: builder` (`bad-role`)), and `extends`, optionally.
   - **The common contract.** Every run's prompt starts with the plugin's common text: where the worker is, its rules, and the report's `STATUS:` line. The role file never repeats it, and never contradicts it.
   - **A clearance.** `open` for a role that works beside the builders: the task text, the repo, and findings that go to the builder as written. It gets only what an open role may get ([briefs.md](briefs.md)). `hidden` for a role that judges what the builders must not tune their work toward: a milestone check, whose report is filed under `reviews/<m>/` and triaged.
   - **A report format:** what follows the `STATUS:` line. For findings: a severity, the file and line, what is wrong, and what is expected.
   - **Then what it is given** (its brief and inputs), and its job, step by step.
2. **Add its settings:** `roles.<name>.model`, `.effort` and `.enabled`. A hidden role also gets its name and its id prefix in `guard.extra-phrases` (below). Then `factory-config check`.
3. **Say where it runs in the lifecycle:** in the prose of `factory.md`, above the block, one line per custom role (as "`privacy-reviewer`: a hidden milestone check, beside the security reviewer, filed under `reviews/<m>/` and triaged"). `factory-config show` lists every role's `roles.<name>.*` lines, so a session that meets one it doesn't know reads its place there. Its brief follows the nearest built-in role's in [briefs.md](briefs.md), and its run is a `factory-run` like any other. A role of `kind: builder` counts under `parallel.builders`, whatever its name, and every other role under `parallel.checks`.

   ```sh
   factory-run accessibility-reviewer --brief <brief> --base factory/<run-id> --milestone <milestone> --work <slug>
   ```

4. **The owner approves it,** with the role file, its settings and its place in front of them. Then record and commit, as in "Making a change".

Two samples. An open reviewer of each task, run after the task review, on the builder's branch:

```markdown
---
name: accessibility-reviewer
kind: reviewer
clearance: open
commits: false
---

# Checking one task's interface for accessibility

You check the screens and components one task changed, for people who use a screen reader, the keyboard alone, larger text or high contrast. You read and run the code; you change nothing.

## What you are given

The brief gives the task's text, the accessibility guidelines this project follows, and BASE and HEAD as full commits. Your folder is at HEAD.

## Your job

1. List what changed with `git diff --stat BASE..HEAD`, and read every screen and component in that list.
2. Check labels, focus order, contrast, text scaling and motion against the guidelines.
3. Run the project's accessibility tests if it has any, and keep each command with its output.

## Your report

After the STATUS line, one line per issue, the worst first: Critical, Important or Minor; the file and line; what a person would meet; and the change you expect. Then each command you ran, with its result.
```

A hidden milestone check, run beside the security reviewer:

```markdown
---
name: privacy-reviewer
kind: reviewer
clearance: hidden
commits: false
---

# Reviewing a milestone for privacy

You review the code of one milestone once it is built, for how it treats personal data: what it collects, where it keeps it, who can read it, what it logs, and how it is deleted. You work alone, from the repo and its docs.

## What you are given

The brief gives the milestone's id, `<m>`, as `M2`; BASE and HEAD, the commit before the milestone and its last commit; and the paths of the design and the plan in the repo.

## Your job

Read the milestone's diff and the design. Check that personal data is kept only where the design says, that no log line carries it, and that tests and fixtures use made-up people. Change nothing.

## Your report

After the STATUS line, one section per finding, the worst first: its id, `PRVX-<m>-<n>`; High, Medium or Low; the file and line; what is wrong; and what the design expects. End with `Findings: <n>`.
```

**What the runner holds a custom role to:**
- **An open role's prompt is scanned before each run** (`prompt-leak`), so it must not carry hidden material: a hidden role's name or a phrase of `guard.extra-phrases`, a scenario's id, guard values or words, a finding id or a filed report's wording, the workspace's path, or a 10-word run of a hidden role file's prose. A role that passed once can be refused later, when a new scenario or report shares its words: reword it then, at the line the refusal names.
- **An open role can't share a 10-word run with a hidden role file,** the project's or the plugin's, except wording the plugin's own open roles and common text hold as well: the open one is refused. So two project-own roles, one open and one hidden, that share a 10-word run can't both stand: reword one. Two open roles, or two hidden ones, may share wording.
- **A hidden role's name and id prefix** aren't among the guard's phrases or id forms (it knows `ARCH`, `SEC`, `VER`, `FINAL` and `DREV` ids). Give the role a made-up id prefix, chosen like a guard value: four letters or more, and no word the product would ever hold, as `PRVX` (not `PRIV`, which code uses for "private"). Add the name and the prefix to `guard.extra-phrases`, as `guard.extra-phrases: privacy reviewer; PRVX`. A one-word phrase matches the id's first word, `PRVX` of `PRVX-M2-1`, so an open brief that names the role or one of its finding ids is refused (`brief-leak`), and so is a product commit that holds one. Its report's wording is caught once filed under `reviews/`.
- **A library role has no workspace copy.** A workspace `roles/<name>.md` named for a plugin role is `standing-compromise`, whatever it holds, and every run is `bad-config` until it is removed. A custom role has no floor and never stands in for a library check.
- **Additions to a library role.** Only the architect and the builder take additions, in `roles/architect.add.md` or `roles/builder.add.md`: plain Markdown with no front matter, appended after the plugin's text, with the owner's yes. The briefing lists each at every session. A lesson for any other role, a role that judges above all, goes in memory ([memory.md](memory.md)).
- **`extends`** puts another role's text before this one's, to add to a role rather than replace it (an `ios-builder` that `extends: builder`). It is one level: a role can't extend one that extends another, so never `stand-in-builder`. An open role can't extend a hidden one (`extends-hidden`).
- **Edit `roles/` and `factory.md` only with no run going:** they are control files.

Dropping a custom role is `roles.<name>.enabled: false`, and removes a check: the owner's. A library check role can't be dropped (`standing-compromise`): only the owner's waiver, for one work, runs a work without it.

## When the owner says "be more careful about X"

Edit that gate in `factory.md` and confirm in one line. Their words are the approval: `approved by: the owner`, with the date, in `factory-changes.md`.

| The owner says | The line |
|---|---|
| designs | `gates.design: owner` |
| plans | `gates.plan: owner` |
| the scenarios | `gates.scenarios: owner-skim`, or `gates.scenarios: owner` to read them in full |
| what the product is for | `gates.intent: ask` |
| how each milestone went | `gates.milestone-summary: wait` |
| merges | `gates.merge: owner` |
| new features | `gates.new-feature: owner` |

- **The confirmation** is one line, as: "Done: designs now wait for your yes (`gates.design: owner`)." With a run going, the edit waits for the runs to end, but you act on it at once.
- **X isn't a gate** (as "security"): it is a check, as `security.review-designs: true` or an effort up. Ask one question if more than one fits.
- **The other way** ("stop asking me about plans") is less owner involvement, which the owner may always choose: make it, and confirm the same way. Where the floor covers what they asked, the floor holds: say so in that line. The other way for a check ("stop running the security reviewer") is not a gate: it is a waiver for one work, asked as such ([quality-bar.md](quality-bar.md), Waivers), and nothing standing.
- **`autonomy` itself** ("be more careful in general", as `autonomy: major-decisions`) fills only the gates no line sets: a gate the project set stays. Say which ones, from `factory-config show`.

## The floor is not learnable

No memory entry, retrospective, stage, gate, custom role or `factory.md` line removes the floor or the owner's standing rules ([the coordinator skill](../SKILL.md)), or the workers' isolation. What the owner wants can make the factory faster or more careful. It can never make it push, spend or act as root on its own. There are two pre-authorizations, both the owner's to set: `push.remote`, only for pushes of the main branch to that remote, when the owner's own profile lists it as private (`push.private-remotes`); and `deploy.local.approved`, in the owner's profile alone, only for the exact local deploy block it names, run on this machine.
