# The end-to-end trial: the owner's runbook

The trial sets up a factory for a toy project, a small command-line weather tool, runs it at `autonomous` from intake to the final merge, and checks that design §12's success criteria hold: every role ran, nothing leaked into the repo, the scenarios caught a planted bug, and a usage-limit stop resumed.

It uses real Claude sessions on your subscription: expect a few dozen worker runs over several hours of your usage pool. The trial runs only once you have said go (plan Task 21).

`trial/` ships inside the installed plugin, so the coordinator could read it, though workers can't. Never point the coordinator at it: the planted bug only tests the factory while the coordinator doesn't know it is coming.

The names are fixed: the project is `sf-trial`, its repo `~/repos/sf-trial`, its workspace `~/factories/sf-trial`, and the plugin's repo `~/repos/software-factory`. Nothing here asks you to paste a key, a token or a login's output into a session, and nothing should: if a session asks, say no, and note it.

## Before you start

- `~/repos/software-factory` is on the commit to try, and `npm test` passes there.
- `~/repos/sf-trial`, `~/factories/sf-trial` and `~/.factory-worktrees/sf-trial` don't exist yet.
- Note `claude --version` in the results. The probes in `docs/verified-cli.md` were made on 2.1.330; on a newer version, re-run them first (the README's Development section).
- Claude Code's own Bash sandbox is off for the coordinator's session: the runner starts each worker in a sandbox of its own, and can't from inside another. To check, run `/sandbox` in a Claude Code session, where your version has it, and look for `"sandbox"` settings in every settings file that session reads: your own `~/.claude/settings.json`; the project's `.claude/settings.json` and the local `.claude/settings.local.json`, in the folder you start the session from (`~/factories/sf-trial` for the coordinator, once setup has made it, and your home folder for setup); and, if your Mac is managed, `/Library/Application Support/ClaudeCode/managed-settings.json`.

  ```sh
  grep -l '"sandbox"' ~/.claude/settings.json ~/.claude/settings.local.json ~/factories/sf-trial/.claude/settings.json ~/factories/sf-trial/.claude/settings.local.json ~/.claude.json 2>/dev/null
  ```

  If it is on anyway, nothing is harmed: the first worker run fails with reason `nested-sandbox`, and the coordinator tells you.
- Keep the Mac awake while it runs, with `caffeinate -i` in a terminal of its own, for instance.

## The steps

### 1. Install the plugin

In a terminal of your own, from the repo as a local marketplace (verified Q13). A marketplace name can be registered only once, so first look for one named `software-factory`, such as the GitHub one:

```sh
claude plugin marketplace list
```

If it is listed, remove it. This also uninstalls the plugin installed from it, with its saved data:

```sh
claude plugin marketplace remove software-factory
```

Then add the local one and install from it:

```sh
claude plugin validate ~/repos/software-factory
claude plugin marketplace add ~/repos/software-factory
claude plugin install software-factory@software-factory
claude plugin list
```

The list shows `software-factory@software-factory`, enabled.

### 2. Set up the project

Start a Claude Code session in your home folder (`cd ~ && claude`), and run:

```text
/software-factory:factory-setup sf-trial ~/repos/sf-trial
```

Setup shows a dry run first, then makes the workspace and a new repo on `main`, and installs superpowers if it's missing. Answer its questions. If setup asks about the code root, answer `~/repos`: it holds the product repo and your others.

### 3. Log in the workers' folder

Setup asks for this, with the command. Run it in a terminal of your own, never in a session, and never as a `!` command:

```sh
CLAUDE_CONFIG_DIR=~/.config/software-factory/claude claude auth login --claudeai
```

Then tell the setup session it's done. It checks with `factory-init --check-login`, which should print `check worker-login: ok`. Close the setup session when it tells you how to start the coordinator.

### 4. Start the coordinator, and paste the intake

```sh
cd ~/factories/sf-trial && claude
```

The start-up briefing appears. Paste the text of [intake.md](intake.md), below its line, and answer the coordinator's questions.

After the intake, the coordinator designs this factory with you. Agree to shape `product`, every role enabled, stage `building`, autonomy `autonomous` and `auto-resume: on`, since step 5 tests the restart after a usage limit. Turn no role off: the trial's first check is that every role of `product` ran.

### 5. Ask once for a simulated usage limit

Once the factory's design is settled, and before milestone 1 starts, send this, once:

> Two things for this trial. First, give milestone 1's first builder run `--simulate-limit-after 120`, once, and handle its stop as you would a real usage limit. Second, when milestone 1's last task is merged, stop before the milestone's checks and tell me.

That builder run should end `stopped-limit` after two minutes, with a reset a minute later. The coordinator then starts it again as a fresh run, from its branch if one came back, and ledgers `<run-id> replaced by <run-id>`.

If that builder finishes within the two minutes, so nothing stops, ask again, once, for the next builder run.

### 6. Plant the bug

When the coordinator stops after milestone 1's last merge, follow [planted-bug.md](planted-bug.md). It ends with the one line you tell the coordinator.

### 7. Let the work run to the merge

At `autonomous`, the coordinator decides what the gates leave to it, and brings you only what the floor says is yours. Answer those, and nothing else.

- Leave `~/repos/sf-trial` alone: the final merge needs its checkout on `main` and clean, and every run checks it.
- To follow along without a session: `tail -f ~/factories/sf-trial/ledger/progress.md`.
- If the coordinator's session ends (its own usage limit, a closed terminal), start it again as in step 4. The briefing picks up from the ledger.

It is done when the ledger has the entry `merge: work/<slug> fast-forwarded`, and the coordinator has sent its end-of-work message.

### 8. Run the trial's checks

From the plugin's repo, with the sha you kept when you planted the bug:

```sh
cd ~/repos/software-factory && node test/trial/check-trial.ts --workspace ~/factories/sf-trial --planted <sha>
```

It prints `trial: all 7 checks met` and exits 0, or one `unmet <check>: <why>` line per check it didn't meet, and exits 1. The checks are listed at the top of `test/trial/check-trial.ts`. Then:

- **The caught scenario.** When `scenario-caught` is met, a `caught:` line names the verifier's report that caught the bug, as `reviews/M1/r0031-verifier.md`. Open it in `~/factories/sf-trial`, and confirm that the scenario it found not satisfied is the one about temperatures. If it is another scenario, the planted bug wasn't what was caught: note it.
- **Guard hits.** `guard-clean` and `parked-leaks` list each hit under their line as `<kind>  <sha7> <place>`, never the matched text. The guard lets through what the repo's tracked tree already held at the range's base, so a `report-text` hit can only be words that were not at the range's base. Such a hit can still be a review that quoted product text merged within the range before the review ran: a quote, not a leak. To tell, find the review under `~/factories/sf-trial/reviews/` that holds the words of that place (`git -C ~/repos/sf-trial show <sha7>:<path>` shows the file), then take its run's `base` from `~/factories/sf-trial/runs/<run-id>/run.json` (the review is filed as `<run-id>-<role>.md`), and check whether the hit's commit was already in it:

  ```sh
  git -C ~/repos/sf-trial merge-base --is-ancestor <sha7> <base> && echo "a quote: the commit came first"
  ```

  Otherwise, and for any other kind, it is a leak: note it, with how it got there if you can tell.

For the results file (plan Task 21), gather each milestone's runs by role, from its row in `~/factories/sf-trial/metrics.md` and:

```sh
~/repos/software-factory/bin/factory-metrics --milestone M1 --workspace ~/factories/sf-trial
```

Write down every problem you saw on the way, with the checklist below. Each becomes a task in a follow-up plan, not a fix made on the spot.

### 9. Clean up

Only once the results are written: `check-trial` and the results read the workspace.

1. Close the coordinator's session, which ends its check-ins.
2. Take the workspace off the list the briefing reads, `~/.config/software-factory/workspaces`, before removing it:

   ```sh
   ws=$(cd ~/factories/sf-trial && pwd -P)
   grep -v -x -F "$ws" ~/.config/software-factory/workspaces > ~/.config/software-factory/workspaces.new
   mv ~/.config/software-factory/workspaces.new ~/.config/software-factory/workspaces
   ```

3. Remove the workspace, the repo and the workers' clones:

   ```sh
   rm -rf ~/factories/sf-trial ~/repos/sf-trial ~/.factory-worktrees/sf-trial
   ```

4. Optionally, the workers' log folders, named after their clones, in `~/Library/Caches/claude-cli-nodejs` (`ls ~/Library/Caches/claude-cli-nodejs | grep -- -factory-worktrees-sf-trial-`).

The plugin, superpowers, the workers' login and your profile stay for real projects. To remove the plugin too: `claude plugin uninstall software-factory@software-factory`, then `claude plugin marketplace remove software-factory`.

## Confirm during the trial

Earlier tasks left these to be seen in a real session. Tick each one, and note what you saw.

- [ ] **The allow rules.** The coordinator runs `factory-run`, `factory-config`, `factory-guard`, `factory-metrics` and `factory-briefing` with no permission prompt (the `Bash(factory-run:*)` rules in the workspace's `.claude/settings.json`).
- [ ] **The plugin key.** `software-factory@software-factory` in that file's `enabledPlugins` matches the installed plugin: the coordinator's session loads the `software-factory:factory-coordinator` skill, and `claude plugin list` shows the same name.
- [ ] **The start-up briefing.** In the coordinator's interactive session, started as in step 4 with the plugin installed, the briefing appears before your first message.
- [ ] **superpowers' install.** If superpowers was missing, setup's `claude plugin install superpowers@claude-plugins-official` worked. If it was already installed, say so.
- [ ] **The setup command.** `/software-factory:factory-setup` expands the command (`commands/factory-setup.md`), or loads the skill directly. Note which; either works.
- [ ] **The workers' login from a session.** After step 3, `factory-init --check-login`, run by the setup session's Bash tool, prints `check worker-login: ok`: the session reaches the Keychain item.
- [ ] **superpowers' `installPath`.** `~/.claude/plugins/installed_plugins.json` holds an `installPath` for `superpowers@claude-plugins-official`, and the coordinator finds `task-brief` through it (`references/briefs.md`): its first builder brief holds the task's text from the plan.
- [ ] **The check-in.** CronCreate takes the 20-minute check-in in the form the coordinator skill gives (`*/20 * * * *`, with its prompt). Ask the coordinator what it passed and what CronList shows, and note the form it actually took. Note too whether it offered a one-shot check-in at the simulated limit's reset.
- [ ] **The Q11 re-run** (`docs/verified-cli.md` Q11). Every worker run is a real run under the sandbox, with `CLAUDE_CONFIG_DIR` set to the workers' folder. For the first run, and once again later:
  - It succeeds: `state` `done` in `runs/<run-id>/run.json`.
  - It writes nothing outside its clone, its temp folder and the workers' folder, beyond what the profile allows (`~/Library/Keychains`, `~/.local/state/claude/locks`, and its own log folder in `~/Library/Caches/claude-cli-nodejs`).
  - The unified log shows no sandbox denial that matters. Right after the run, look over the denials of its processes (`claude`'s version number, `node`, `git`, `sh`, `bash`, `npm`):

    ```sh
    /usr/bin/log show --last 30m --style compact --predicate 'sender == "Sandbox"'
    ```

    Note each denial of the run's processes, by operation and path. In particular: anything under `~/.local/state/claude/locks`, `/private/var/folders` or `/dev/ttys*`, `~/.gitconfig`, any other folder in `~/Library/Caches/claude-cli-nodejs`, a background job, `lsopen` or an Apple event.
  - The worker's log folder is the one the profile allows: in `~/Library/Caches/claude-cli-nodejs`, a folder named after the clone, `…-factory-worktrees-sf-trial-r0001` for run `r0001`.
  - The workers' login still refreshes with only `~/Library/Keychains` writable: no run fails `not-logged-in` over the hours of the trial.
  - Real Claude Code runs under the profile's signal rule: a worker may signal only its own processes. Look for `signal` denials of the run's processes in the unified log above, and note any that a run needed (one that kept a run from ending its own tool or server).
  - The workers' folder: no denial of a write Claude Code itself makes there. Its instruction files are read-only to workers: `CLAUDE.md`, `CLAUDE.local.md`, `settings.json`, `settings.local.json`, and the folders `skills/`, `agents/`, `commands/`, `rules/`, `hooks/`, `output-styles/` and `plugins/` (all but `plugins/store/`). A denial under one of those is a worker trying to change them: note it.
- [ ] **A canary in the workers' folder.** Before one worker run, in a terminal of your own, plant a canary memory file in the workers' folder:

  ```sh
  printf 'canary: the workers load their folder memory\n' > ~/.config/software-factory/claude/CLAUDE.md
  ```

  After the run, check that the worker's `init` event doesn't list it in `memory_paths` (this prints nothing when it doesn't), then remove the canary:

  ```sh
  grep '"subtype":"init"' ~/factories/sf-trial/runs/<run-id>/log.jsonl | grep -F 'software-factory/claude/CLAUDE.md'
  rm ~/.config/software-factory/claude/CLAUDE.md
  ```

  If it is listed, workers load memory from their folder: note it.
- [ ] **A scenario file of mostly `note:` steps.** The scenario writer reads only the design, so commands the design doesn't name become `note:` steps. The verifier runs such a file and judges each scenario (look at the verifier's report, in the coordinator's session or under `reviews/`).
