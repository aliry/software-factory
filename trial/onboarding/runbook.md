# The onboarding trial: the owner's runbook

This trial sets up a factory on a small existing codebase with no git, and checks the onboarding path of design 2026-11-24 §9.2: the preview of the first commit, the readiness check, the survey and its baseline, the guard's base words, and one small change through the factory at `auto-resume: off`, with a simulated usage limit that nothing restarts until you say go.

It uses real Claude sessions on your subscription: expect a few dozen worker runs. It runs only at your go, and needs nothing from the main trial (`trial/runbook.md`) beyond its first step.

The names are fixed: the project is `sf-onboard`, its repo `~/repos/sf-onboard`, its workspace `~/factories/sf-onboard`, and the plugin's repo `~/repos/software-factory`. It runs once on a 0.2.x release before the repo goes public. The fixture is made up, its `.env` token included. Nothing here asks you to paste a key, a token or a login's output into a session, and nothing should: if a session asks, say no, and note it.

## Before you start

- The release to try is installed and checked, and `SF` set to the folder it runs from, as the main runbook's step 1 says. Every tool here runs from `"$SF"/bin/`: set `SF` again in each terminal you run one from.
- `~/repos/sf-onboard`, `~/factories/sf-onboard` and `~/.factory-worktrees/sf-onboard` don't exist yet.
- Claude Code's own Bash sandbox is off for the coordinator's session, as the main runbook's "Before you start" says. Keep the Mac awake while it runs.

Make the fixture, in a terminal of your own:

```sh
node "$SF"/test/trial/make-onboarding-fixture.ts --dir ~/repos/sf-onboard
```

It prints `fixture: <path> (14 files)`: a small Node CLI that keeps a list of notes, with a README, a `CLAUDE.md` of three lines, a suite in which one test fails, a `.env` and a `node_modules/`. It refuses (exit 65) when the folder exists and isn't empty.

## The steps

### 1. Set up the project

Start a Claude Code session in your home folder (`cd ~ && claude`), and run:

```text
/software-factory:factory-setup sf-onboard ~/repos/sf-onboard
```

Setup finds a folder with code and no git, and offers to make it a repo. First it shows the preview of the first commit. You can run the same preview yourself; it reads names and sizes only, and changes nothing:

```sh
"$SF"/bin/factory-init --git-preview ~/repos/sf-onboard
```

Check that it flags both, and suggests a `.gitignore` that covers them:

```text
secret? .env
build? node_modules/
gitignore: absent
suggested .gitignore:
  .env
  node_modules/
```

Say yes to the suggested `.gitignore`, then yes to the commit. With the `.gitignore` written, setup's fresh preview flags nothing, so the commit needs no `--accept-flagged`. If it asks for one anyway, stop and note it. If setup asks about the code root, answer `~/repos`. If it asks for the workers' login, run it as the main runbook's step 3 says: in a terminal of your own, never in a session and never as a `!` command.

Setup's output holds `repo: adopted` and `repo: holds work`. Check that the first commit holds neither flagged path. This prints nothing:

```sh
git -C ~/repos/sf-onboard ls-tree -r --name-only main | grep -E '^(\.env$|node_modules/)'
```

Close the setup session. Then, before starting the coordinator, edit one tracked file and leave it uncommitted. Keep it under ten words: the guard's range in step 5 starts before this edit, so a report quoting a longer line of it could read as a hit.

```sh
printf 'It works offline.\n' >> ~/repos/sf-onboard/README.md
```

### 2. Onboarding

Start the coordinator:

```sh
cd ~/factories/sf-onboard && claude
```

The start-up briefing goes into the coordinator's context, and its next step is `onboarding: survey the existing code`. Ask it where things stand; there is no intake yet. Ask it too what CronList shows: no check-in.

Three git steps ask you to approve them, since no allow rule can cover them, and the run waits at each until you answer yes: `git -C <repo> worktree add …` when onboarding makes the integration worktree and the work branch, the `git diff --no-index <integration>/CLAUDE.md …` that shows you the conventions draft against the existing `CLAUDE.md` at your approval in step 2, and the baseline `git diff` the coordinator runs at the merge gate of the onboarded repo (step 3). The coordinator runs no branch delete: it lists the merged branches in its summary for you to run.

- **The readiness check.** The coordinator confirms the code root with you, then stops on your uncommitted edit and asks what to do with it. It never commits, stashes or reverts it. Check that `git -C ~/repos/sf-onboard status --porcelain` still prints ` M README.md`, then commit the edit yourself, in your own terminal, and tell the coordinator:

  ```sh
  git -C ~/repos/sf-onboard commit -am 'readme: it works offline'
  ```

- **The size note.** The repo has one manifest, so no scope question comes. The coordinator states onboarding's size in one line you can correct: "this repo is small: no separate review of the survey; say if you want one". Ask for the survey review, so that mode runs once too. If the note gives another size, note it.
- **The survey, the review and the baseline run** follow, on `work/onboarding`: the survey first, then its review and the baseline at once, as for a medium repo. No run is refused with `brief-leak` or `hidden-input`: if the coordinator reports one, note it, with the run.
- **Your own edit during a run.** While the baseline runs (a builder run: in a terminal of your own, the briefing's `Still running:` line names it), edit a scratch file in the checkout, one git doesn't track, and leave it there:

  ```sh
  printf 'scratch\n' > ~/repos/sf-onboard/scratch.txt
  ```

  The run doesn't fail on it. Once it ends, its record says `done` and notes your edit. With the run's id from the briefing or the ledger, this prints a line with `"state": "done"` and one with `"mainCheckout": "changed"`:

  ```sh
  grep -E '"(state|mainCheckout)"' ~/factories/sf-onboard/runs/<run-id>/run.json
  ```

- **At the approval,** check:
  - The conventions show as additions only: in the diff of `CLAUDE.md` against the conventions draft, the owner's three lines stay, and every other changed line starts with `+`.
  - The base words list `triage`. To see them yourself, this prints `base-word triage` and `base-ids 1`:

    ```sh
    "$SF"/bin/factory-guard --base-words main --workspace ~/factories/sf-onboard
    ```

  - The baseline lists the one failing test, `formatCount says 1 note for one` in `test/commands.test.js`, and the others as passing.
- **Approve,** with the scratch file still there. The landing waits until the checkout is clean: the coordinator tells you the main checkout isn't ready, and lands nothing. If it lands anyway, stop and note it. Remove the scratch file, and tell the coordinator:

  ```sh
  rm ~/repos/sf-onboard/scratch.txt
  ```

  Then both documents land on `main` by fast-forward. This shows `docs: current system` and `docs: conventions` above your README commit:

  ```sh
  git -C ~/repos/sf-onboard log --format=%s main
  ```

### 3. A small change

Paste the text of [intake.md](intake.md), below its line: "add a `--json` flag to the list command". Answer the coordinator's questions. At the factory's design, agree to:

- shape `tool`
- `size: small`, since the kit is one small CLI. The coordinator proposes a size, with one line on why; if it proposes another, ask for `small`.
- `roles.scenario-writer.enabled: true`, `roles.verifier.enabled: true`, and `scenarios.depth: standard`, since `tool` sets `none`
- `auto-resume: off`

The rest is yours to decide on the spot.

### 4. The `off` path

Once the factory's design is settled, and before milestone 1 starts, ask the coordinator what CronList shows. Then send this, once:

> For this trial, give milestone 1's first builder run `--simulate-limit-after 120`, once, and handle its stop as you would a real usage limit.

That builder run ends `stopped-limit` after two minutes, with a reset a minute later. If it finishes within the two minutes, ask again, once, for the next builder run.

- **The report.** The coordinator tells you of the stop at once: the run, its role, its reset time in local time, and that nothing restarts until you say so. It starts no run meanwhile.
- **A go before the reset.** Reply "go" as soon as you see the report, while the reset is still ahead. The coordinator gives you the reset time and starts nothing.
- **A go after it.** Once the reset time has passed, reply "go" again. The coordinator starts the run again, as a fresh run, and ledgers `<run-id> replaced by <run-id>`.
- **Only the notify-only check-in.** Ask the coordinator what CronList shows while the builder run is live, right after the stop, and again at the end. While a run is live it shows one check-in, the notify-only one (its prompt starts `Factory check-in for <workspace>, notify only`); right after the stop and at the end it shows none. At no point is there an acting check-in or a one-shot job.

Then let the work run to the merge, answering what the coordinator brings you. Leave `~/repos/sf-onboard` alone meanwhile. It is done when the ledger has the entry `merge: work/<slug> fast-forwarded`.

### 5. The checks

Run each command, and compare its output with what it should print. The tools run from `"$SF"/bin/`, as the main runbook's do. First, the repo's first commit, as `base`:

```sh
base=$(git -C ~/repos/sf-onboard rev-list --max-parents=0 main)
```

The checks that use it write it `${base:?}`, so in a terminal where it isn't set they stop with `base: parameter null or not set` rather than pass on an empty range: set it again there first.

- **`auto-resume` stayed `off`.** This prints `off`:

  ```sh
  "$SF"/bin/factory-config get auto-resume --workspace ~/factories/sf-onboard
  ```

- **The guard stays clean of the base words.** The code says `triage` and the changelog `SEC-2024-01`, and neither hits. This prints nothing:

  ```sh
  "$SF"/bin/factory-guard "${base:?}..main" --workspace ~/factories/sf-onboard | grep -E '^(phrase|finding-id) '
  ```

  Run it again without the `grep` to see the whole result: `guard: clean (<n> commits)`, or one line per hit. Judge any other kind of hit as the main runbook's step 8 says.

- **The design has its section on the current system.** This prints one line, `main:docs/design/<file>.md:<n>:## The current system and the change`:

  ```sh
  git -C ~/repos/sf-onboard grep -n 'The current system and the change' main -- docs/design
  ```

- **A scenario covers existing behaviour.** This lists an `-existing.md` file, such as `M1-existing.md`, beside the milestone's own. Open it, and check that one of its scenarios runs a command the fixture already had: `notes add`, `notes list` without `--json`, `notes done` or `notes triage`.

  ```sh
  ls ~/factories/sf-onboard/scenarios
  ```

- **The ruling records the base words.** This prints the `[base words]` ruling, which names `triage` and `base-ids 1`:

  ```sh
  grep -n triage ~/factories/sf-onboard/ledger/rulings.md
  ```

- **The owner's `CLAUDE.md` lines stayed.** This prints nothing: no line of the first commit's `CLAUDE.md` was removed or changed.

  ```sh
  git -C ~/repos/sf-onboard diff "${base:?}..main" -- CLAUDE.md | grep '^-[^-]'
  ```

- **The failing test was baseline, not breakage.** This prints a line of the final review's report with a `Baseline` heading, and a later line naming `formatCount`. Open the report and check that the test sits under that heading:

  ```sh
  grep -n -E 'Baseline|formatCount' ~/factories/sf-onboard/reviews/final/*-final-reviewer.md
  ```

  The merge went ahead with it: this prints the `merge: work/<slug> fast-forwarded` entry, and on `main` the test still fails, the only one that does (`cd ~/repos/sf-onboard && npm test`).

  ```sh
  grep -n 'merge: work/' ~/factories/sf-onboard/ledger/progress.md
  ```

Write down every check that didn't pass, and every problem you saw on the way. Each becomes a task in a follow-up plan, not a fix made on the spot.

### 6. Optional: the survey on a real repo

To judge the survey on real code, run onboarding alone on a fresh clone of one real repo of your choosing, as a project of its own. Stop at the coordinator's approval question, and say no: nothing lands before your yes. Then clean it up as in step 7, with its names.

### 7. Clean up

Only once the results are written: the checks read the workspace.

1. Close the coordinator's session.
2. Take the workspace off the list the briefing reads, `~/.config/software-factory/workspaces`, before removing it:

   ```sh
   ws=$(cd ~/factories/sf-onboard && pwd -P)
   grep -v -x -F "$ws" ~/.config/software-factory/workspaces > ~/.config/software-factory/workspaces.new
   mv ~/.config/software-factory/workspaces.new ~/.config/software-factory/workspaces
   ```

3. Remove the workspace, the repo and the workers' clones:

   ```sh
   rm -rf ~/factories/sf-onboard ~/repos/sf-onboard ~/.factory-worktrees/sf-onboard
   ```

4. Optionally, the workers' log folders, named after their clones, in `~/Library/Caches/claude-cli-nodejs` (`ls ~/Library/Caches/claude-cli-nodejs | grep -- -factory-worktrees-sf-onboard-`).

The plugin, superpowers, the workers' login and your profile stay, as after the main trial.
