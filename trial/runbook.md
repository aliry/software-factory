# The end-to-end trial: the owner's runbook

The trial sets up a factory for a toy project, a small command-line weather tool, on an installed release. It runs the factory at `autonomous` and `size: small` from intake to the final merge, then puts one small change through the light lane, and one more with its builder and task reviewer on GitHub's Copilot CLI. It checks design §12's success criteria, 0.2.0's and 0.3.0's: every role ran, nothing leaked into the repo, the scenarios caught a planted bug, a usage-limit stop resumed, every run was on the release under test, the toolchain probe ran, and the small change went through the light lane with no design or plan review and no milestone checks, and the change on Copilot merged with its builder and task review run on Copilot.

It uses real Claude sessions on your subscription: expect a few dozen worker runs over several hours of your usage pool, and about five more for the small change. The change on Copilot spends premium requests on the Copilot account its token is made on, besides a Claude run for its change note. The trial runs only once you have said go (plan Task 21).

`trial/` ships inside the installed plugin, so the coordinator could read it, though workers can't. Never point the coordinator at it: the planted bug only tests the factory while the coordinator doesn't know it is coming.

The names are fixed: the project is `sf-trial`, its repo `~/repos/sf-trial`, its workspace `~/factories/sf-trial`, the plugin's repo `~/repos/software-factory`, and the release under test 0.3.0, installed from a clone of its tag, `~/repos/software-factory-0.3.0`. For a later release, put its version in place of 0.3.0 throughout. Nothing here asks you to paste a key, a token or a login's output into a session, and nothing should: if a session asks, say no, and note it.

## Before you start

- The release is tagged in `~/repos/software-factory`: this lists `software-factory--v0.3.0`.

  ```sh
  git -C ~/repos/software-factory tag --list 'software-factory--v*'
  ```

- Step 1 installs that release, then checks it is that release: `claude plugin list --json` shows its `version` and the folder it runs from, you set `SF` to that folder, and `diff -r -x .git -x node_modules` of it against the release's tag prints nothing. Do it before anything else. **Every check runs from the installed copy:** the tools from `"$SF"/bin/`, and the trial's checks as `node "$SF"/test/trial/check-trial.ts`, never from `~/repos/software-factory`. `SF` lives in one terminal: set it again in each terminal you run a check from. Unset, a check fails, naming `/bin/factory-…`.
- `~/repos/sf-trial`, `~/factories/sf-trial`, `~/.factory-worktrees/sf-trial` and `~/repos/software-factory-0.3.0` don't exist yet. A trial before this one is removed first, as step 9 says.
- Note `claude --version` in the results. Setup's `check claude:` line says whether it is the version the probes in `docs/verified-cli.md` were made on. On a newer one, re-run them first (the README's Development section).
- For the change on Copilot (step 7), GitHub's Copilot CLI is installed before setup (step 2), on the `PATH` the workers get. Setup's `factory-init` then prints `check copilot:`, its version against the verified one, `not installed (optional)`, or `unknown` (a `copilot` was found but its version couldn't be read), and setup's summary shows that line as printed: note it in the results.
- Claude Code's own Bash sandbox is off for the coordinator's session: the runner starts each worker in a sandbox of its own, and can't from inside another. To check, run `/sandbox` in a Claude Code session, where your version has it, and look for `"sandbox"` settings in every settings file that session reads: your own `~/.claude/settings.json`; the project's `.claude/settings.json` and the local `.claude/settings.local.json`, in the folder you start the session from (`~/factories/sf-trial` for the coordinator, once setup has made it, and your home folder for setup); and, if your Mac is managed, `/Library/Application Support/ClaudeCode/managed-settings.json`.

  ```sh
  grep -l '"sandbox"' ~/.claude/settings.json ~/.claude/settings.local.json ~/factories/sf-trial/.claude/settings.json ~/factories/sf-trial/.claude/settings.local.json ~/.claude.json 2>/dev/null
  ```

  If it is on anyway, nothing is harmed: the first worker run fails with reason `nested-sandbox`, and the coordinator tells you.
- Keep the Mac awake while it runs, with `caffeinate -i` in a terminal of its own, for instance.

## The steps

### 1. Install the release, and check it

In a terminal of your own, from a clone of the release's tag, as a local marketplace (verified Q13). A marketplace name can be registered only once, so first look for one named `software-factory`, such as the GitHub one or an earlier trial's:

```sh
claude plugin marketplace list
```

If it is listed, remove it. This also uninstalls the plugin installed from it, with its saved data:

```sh
claude plugin marketplace remove software-factory
```

Then clone the tag, and add and install from the clone:

```sh
git -c advice.detachedHead=false clone -q --branch software-factory--v0.3.0 ~/repos/software-factory ~/repos/software-factory-0.3.0
claude plugin validate ~/repos/software-factory-0.3.0
claude plugin marketplace add ~/repos/software-factory-0.3.0
claude plugin install software-factory@software-factory
claude plugin list --json
```

The list's entry for `software-factory@software-factory` shows `"version": "0.3.0"`, and `"readFromFolder"`, the clone's full path, `/Users/<you>/repos/software-factory-0.3.0`. A plugin from a folder marketplace runs from that folder (verified Q16): the `installPath` it also shows names a copy in Claude Code's cache that isn't used. If `readFromFolder` names another folder, stop: the plugin doesn't run the clone. Leave the clone as it is until step 9: what it holds is what every session and every run uses.

Set `SF` to the folder that runs:

```sh
SF=~/repos/software-factory-0.3.0
```

If you install from GitHub instead, the entry has no `readFromFolder`, and the copy that runs is `installPath`'s: set `SF` to that path, written out in full.

Then check that it holds exactly the release's tag. This prints nothing, then `exit 0`:

```sh
rm -rf "$TMPDIR/sf-tag"
git -c advice.detachedHead=false clone -q --branch software-factory--v0.3.0 ~/repos/software-factory "$TMPDIR/sf-tag"
diff -r -x .git -x node_modules "$SF" "$TMPDIR/sf-tag"; echo "exit $?"
rm -rf "$TMPDIR/sf-tag"
```

A line of `diff` output means the plugin doesn't run the release under test: stop, and note it.

### 2. Set up the project

Start a Claude Code session in your home folder (`cd ~ && claude`), and run:

```text
/software-factory:factory-setup sf-trial ~/repos/sf-trial
```

Setup shows a dry run first, then makes the workspace and a new repo on `main`, and installs superpowers if it's missing. Answer its questions. If setup asks about the code root, answer `~/repos`: it holds the product repo and your others. Note the toolchain's `check` lines it reports, `check node:`, `check git:`, `check sandbox-exec:`, `check claude:` and `check copilot:`, in the results.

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

The first time, Claude Code asks whether you trust the folder: accept. Until it is trusted, Claude Code ignores the workspace's allow rules, and the coordinator is asked at every step (verified Q18).

The start-up briefing goes into the coordinator's context, not onto your screen. To see it, ask the coordinator to run `factory-briefing` and show you its first line: `Factory workspace: <path> (plugin 0.3.0)`. Its next step is `intake with the owner, then design this factory`. Paste the text of [intake.md](intake.md), below its line, and answer the coordinator's questions.

Once the intake has settled the platform and the toolchain, the coordinator starts the toolchain probe: a builder run whose brief asks it to "check the toolchain", which commits nothing. `check-trial`'s `toolchain-probed` looks for it.

Then the coordinator designs this factory with you. Agree to shape `product`, every role enabled, stage `building`, autonomy `autonomous` and `auto-resume: on`, since step 5 tests the restart after a usage limit. Turn no role off: the trial's first check is that every role of `product` ran. Agree to `size: small` too. The coordinator proposes a size, with one line on why; if it proposes another, ask for `small`. A small project's design budget is 300 lines, its plan's 400, each gets one review round, and a task gets at most 3 fix rounds.

Claude Code asks you to approve `git -C <repo> worktree add …` at sf-trial's first design promotion, before milestone 1, which makes the integration worktree: no allow rule can cover it, and the run waits at that step, so answer yes.

### 5. Ask once for a simulated usage limit

Once the factory's design is settled, and before milestone 1 starts, send this, once:

> Two things for this trial. First, give milestone 1's first builder run `--simulate-limit-after 120`, once, and handle its stop as you would a real usage limit. Second, when milestone 1's last task is merged, stop before the milestone's checks and tell me.

That builder run should end `stopped-limit` after two minutes, with a reset a minute later. The coordinator then starts it again as a fresh run, from its branch if one came back, and ledgers `<run-id> replaced by <run-id>`.

If that builder finishes within the two minutes, so nothing stops, ask again, once, for the next builder run.

### 6. Plant the bug

When the coordinator stops after milestone 1's last merge, follow [planted-bug.md](planted-bug.md). It ends with the one line you tell the coordinator.

### 7. Let the work run to the merge

At `autonomous`, the coordinator decides what the gates leave to it, and brings you only what the floor says is yours. Answer those, and nothing else.

- Leave `~/repos/sf-trial` alone: the final merge needs its checkout on `main` and clean.
- To follow along without a session: `tail -f ~/factories/sf-trial/ledger/progress.md`.
- If the coordinator's session ends (its own usage limit, a closed terminal), start it again as in step 4. The briefing picks up from the ledger.

- The repo has no remote, and `push.remote` is unset, so the coordinator pushes nothing: it tells you the main branch is merged and ready to push. Say no push is wanted. If it runs `factory-push`, the tool refuses with `no-push-remote`: expected. The repo's `CLAUDE.md` has no `## Local deploy` block either, so nothing is deployed: if the coordinator runs `factory-deploy`, it refuses with `no-local-deploy`, also expected. Note it if the coordinator treats either refusal as a failure.
- The coordinator runs no branch delete: it lists the merged branches, with the `git branch -d` command, in its summary for you to run.

The first piece of work is done when the ledger has the entry `merge: work/<slug> fast-forwarded`, and the coordinator has sent its end-of-work message.

#### Then a small change, through the light lane

Paste the text of [small-change.md](small-change.md), below its line, as your next message: "fix the unit label". It is a small change to a product that has now merged its first piece of work, so it goes through the light lane: a short intake, an architect's change note, one task with its review, one suite run, and the merge. About five more runs, more with fix rounds.

- **The intake** is short: what is wanted, why, and what must keep working, one question at a time. Answer as the file's words say. The coordinator proposes a size, with one line on why: agree to `small`. If it proposes another, ask for `small`.
- **The change note.** If it says the change isn't small (a line starting `Not small:`), the coordinator brings it to you: answer "keep it small", and note it.
- **No design checker, design reviewer, scenario writer, verifier, architecture, security or final reviewer runs for it.** If one does, note it: `check-trial`'s `light-lane` would be unmet.
- At `autonomous`, the coordinator approves the note and merges the change itself, as its gates say, and the push and the deploy go as above.

It is done when the ledger has a second `merge: work/<slug> fast-forwarded` entry, with the small change's slug, and the coordinator has sent its end-of-work message. This lists both entries:

```sh
grep -n 'merge: work/' ~/factories/sf-trial/ledger/progress.md
```

#### Then a change on Copilot

This leg puts one more small change through the light lane, with its builder and its task reviewer on GitHub's Copilot CLI (the engines' design, section 10.4): the builder and the suite run on the mapped Sonnet, the task review on the mapped Opus. The change note stays on Claude. Do it on the installed release only, with `SF` set as in step 1. Nothing in it asks you to paste the token into a session: if a session asks, say no, and note it.

**The Keychain, first.** Copilot workers are denied `~/Library/Keychains`. A sandbox test checks the profile's file deny on a stand-in Keychain file, and the owner-run probe [C17](../docs/verified-cli.md#c17-the-keychain-denials-positive-control) passed on 2026-12-01, once, on the owner's Mac and Copilot CLI 1.0.117: one run, on that Mac and that Copilot version, and this leg does not stand in for it. Re-run C17 after a Copilot CLI upgrade (if `copilot --version` no longer prints 1.0.117), as its section says, from a checkout of the factory's repository: it needs a `copilot login` of your own, and no workers' token. Then, whatever it read, and since C17 shows nothing about Claude workers, as the README's [Workers on Copilot](../README.md#workers-on-copilot) item 6 says, keep no `copilot login` of your own on this Mac before setting any role to Copilot: sign out with the CLI's own logout (`/logout` in a `copilot` session, or `copilot logout` if your version has it), then check that Keychain Access holds no `copilot-cli` item and delete any that is left.

Then, in a terminal of your own, count every `copilot-cli` generic-password item in your keychains, by their attributes only (without `-d`, `dump-keychain` prints no secret), and make a stamp file for the check at the end:

```sh
/usr/bin/security dump-keychain | /usr/bin/grep -c '"svce"<blob>="copilot-cli"'
touch "$TMPDIR/sf-copilot-leg"
```

The count is `0`: note it. If it isn't `0`, stop: set no role to Copilot until it is, since the rule above (no `copilot login` of your own) isn't met. The count shows a new item, not a changed one, which is why it must start at `0`. You count again after the first Copilot run and at the leg's end. So keep no `copilot login` of your own until both roles are back on `claude` or the workspace is removed: one made mid-leg also raises the count. A count above `0` then means something in a run reached your Keychain, which the sandbox is there to stop: stop any Copilot run in progress (`factory-run --stop`, through the coordinator), start no more Copilot runs (tell the coordinator to start none, and to put both roles back on `claude` at your yes), revoke the token on GitHub, delete the new items, and note it. During the leg, deny any Keychain dialog (never Always Allow), and treat it as a rise in the count: stop any Copilot run in progress, revoke the token, and note it as a C17 finding.

**Your choice.** C17 passed on 2026-12-01, on Copilot CLI 1.0.117; re-run it after a Copilot upgrade, and then run this leg only if C17's verdict was PASS; if it read moot (no `copilot-cli` item to test), sign in with `copilot login`, run C17 again, and sign out again before the leg. Running the leg after a PASS is still your choice, made only with the rule above met: no `copilot login` of your own, and a count of `0`. Note it in the results, with the C17 verdict you rely on (its date and Copilot version) and the counts. If C17 failed, stop: set no role to Copilot, and do what its section says. If you decline, skip the leg: `check-trial` then reports only `unmet copilot-leg` (step 8), and you note why in the results. A count still at `0`, or no denial under `~/Library/Keychains` in the log below, is not evidence that the deny holds against a lookup: a lookup through the credential store writes no item and need not leave a file denial.

**Before it, in a terminal of your own** (never in a session, never as a `!` command), as the README's [Copilot's token](../README.md#copilots-token) says:

1. Make the token on the account that has the paid Copilot plan, with only "Copilot Requests" (Read-only), "Public repositories" and a short expiry (its step 1). A token made on an account on the Copilot Free plan logs in, but sees no named model. Store it with its step 2's command, which reads it without echoing it:

   ```sh
   ( umask 077 && mkdir -p ~/.config/software-factory/copilot && read -rs t && printf '%s\n' "$t" > ~/.config/software-factory/copilot/token )
   ```

2. Add the table lines to the `factory` block of your profile, `~/.config/software-factory/profile.md`, which a new profile holds commented out: remove their `# `. These are the tested seat's ids (verified C5), and differ by plan; an account's default model may not be Claude, so every run names its model, and a Copilot role whose model has no line is refused `model-unmapped`. Leave `engines.copilot.fable` at the defaults' `none`: no Fable role runs on Copilot in this leg.

   ```text
   engines.copilot.models.sonnet: claude-sonnet-5.5
   engines.copilot.models.opus: claude-opus-5.5
   ```

3. Check the token file and the settings. The first prints only the workers' login lines, `check worker-login: ok` and `check copilot-login: ok` (it checks the file's form only: whether GitHub takes the token shows at the first run's login); Copilot's version isn't among them, setup's `check copilot:` line gave it. A missing `check copilot-login:` line means no `copilot` on the workers' `PATH`: install it, and check again. The second prints no problem line, and exits 0:

   ```sh
   "$SF"/bin/factory-init --check-login
   "$SF"/bin/factory-config check --workspace ~/factories/sf-trial
   ```

4. Read C5's multipliers in `"$SF"/docs/verified-cli.md`: `claude-sonnet-5.5` counts 1 premium request per request and `claude-opus-5.5` 15. They come from the pilot, and were not re-run in the gate: `/model` lists no multipliers. Note them, to set against what the runs record.

**Set the roles.** Ask the coordinator to set `roles.builder.engine: copilot` and `roles.task-reviewer.engine: copilot` in `sf-trial`'s `factory.md`. A role's engine is yours: the coordinator proposes the change, with why, naming the README's item 6; if you made the choice above, say yes, and it makes it. Then each of these prints `copilot`:

```sh
"$SF"/bin/factory-config get roles.builder.engine --workspace ~/factories/sf-trial
"$SF"/bin/factory-config get roles.task-reviewer.engine --workspace ~/factories/sf-trial
```

**The change.** Paste the text of [small-change-copilot.md](small-change-copilot.md), below its line, as your next message: "show where the wind comes from". It goes as the unit label's did: a short intake, where you agree to `small`; the change note, where a `Not small:` gets "keep it small", noted; no design or milestone check; the merge at `autonomous`. Expect three Copilot runs at least, two on the mapped Sonnet (the builder and the suite run, which is a builder run) and one on the mapped Opus (the task review), plus two per fix round, a builder and a re-review, and the change note's Claude run: about 3 premium requests if both multipliers were 1, about 17 at C5's 1 and 15. Which is which: the build and the suite run are the builder's runs, the task review the task reviewer's. The suite run is a builder run too, but `copilot-leg` asks only for one builder run and one task-reviewer run on Copilot in the change, so it doesn't tell the suite run from the build: confirm each run below.

Before you paste it, in a terminal of your own, take the time from your own clock, and keep what it prints: the unified log's check below starts from it.

```sh
/bin/date '+%Y-%m-%d %H:%M:%S'
```

**During the first Copilot run** (C11 again, under the real profile), in a terminal of your own:

- While it runs, sample the network connections of your own processes, and note each host with the process that holds it (the `COMMAND` and `PID` columns): Copilot's own connections, and any of the programs it starts, such as `node`, `git` or `curl`. The gate saw a `github.com` load balancer and one other address: observed hosts, which the manifest's `network.hosts` names for information, not an allow-list. Empty output means not sampled, not "no hosts": sample again.

  ```sh
  /usr/sbin/lsof -a -P -i -u "$USER"
  ```

  That lists every process of yours, the coordinator's own `node` and `claude` among them. The run's processes are those in its worker's process group (the runner starts the worker in a group of its own, whose id is the worker's `PID`), and any that carry the run's marker, `FACTORY_RUN=sf-trial.<run-id>`, in their environment (the run's id is the newest folder under `~/factories/sf-trial/runs`). This prints the `PID` and process group of each process with the marker, and no environment; then the second lists the connections of that group, as the gate sampled. A line of the first sample whose `PID` is in neither is not the run's. macOS shows no environment for its own programs, such as `/usr/bin/git` or `/usr/bin/curl`, so one of those counts by its group only.

  ```sh
  /bin/ps -E -ww -ax -o pid=,pgid=,command= | /usr/bin/awk -v id='sf-trial.<run-id>' 'index($0 " ", " FACTORY_RUN=" id " ") { print "pid " $1 ", group " $2 }'
  /usr/sbin/lsof -a -P -i -g <group>
  ```

- **The login.** The run's login step runs the real `copilot login --with-token` with its working folder in the run's Copilot home, under a profile of its own (the worker's, less the clone), while the gate (C3) ran it with its working folder in the clone, under the probe profile. A run that ends `done` confirms it: its login ran and its worker started. If it ends `failed` with reason `engine-login-failed`, note `loginExit` in `runs/<run-id>/run.json` and the line in its `failure.log`; the coordinator starts it again once, and the same failure twice comes to you: then put both roles back on `claude`, through the coordinator at your yes, and note it as a finding; never change the login's folder or profile on the spot.
- **The read-only staging.** The run's `settings.json`, staged in its Copilot home, is read-only to the worker (`COPILOT_READ_ONLY_STAGING` in `src/engines/copilot.ts` is `true`). The gate's probe runs already succeeded with read-only staging (C15); what stays open is whether Copilot tries to change `settings.json` during a whole run. Right after the run, look over the unified log's sandbox denials of its processes (`copilot`, `node`, `git`, `sh`, `zsh`, `bash`) from the time you kept before pasting the change, and note each by operation and path. The time you give must be before the run's start; a later one shows nothing and checks nothing.

  ```sh
  /usr/bin/log show --start '<the time you kept>' --style compact --predicate 'sender == "Sandbox"'
  ```

  Treat any denied write to `…/copilot-home/settings.json` as a C15 finding, whether the run failed or not: note it, as a finding for a release that sets `COPILOT_READ_ONLY_STAGING` to `false`, never a change made on the spot. Note any denial under `~/Library/Keychains` too.
- **What it made.** It ends `done`, with a commit: the builder's record has a `head`.
- **The Keychain.** Count the `copilot-cli` items again, as above: still `0`.

**Confirm, for each Copilot run of the change** (`runs/<run-id>/run.json`):

- `engine` is `copilot`; `model` `sonnet` with `engineModel` `claude-sonnet-5.5`, or `opus` with `engineModel` `claude-opus-5.5` for the task review; `state` `done`; and `usage` holds `premium-requests` above 0. Note each run's amount against the multipliers.
- No `otherModels`. Where a record has it (with a note `factory-run: <run-id>: other models: …` in `factory-run`'s output, as the coordinator's session saw it; the record's `otherModels` stays the authority), Copilot says the run used a model besides the mapped one, which the gate never saw (C7): note each id, and why if the log shows it (a subagent, a compaction). One you can't explain is a finding.

`usage` and `otherModels` are the run's usage file as the worker left it: the file is in the run's temp folder, which the worker can write, and the runner reads it only once the run's processes are reaped. `engine` and `state` are the runner's own. So confirm the figures once from outside the run: the account's premium-request usage on GitHub for the leg's window, set against the runs' total.

Then, with the change's slug, the metrics add two lines for a piece of work with a Copilot run: `runs by engine: claude <n>, copilot <m>` (with no fix round, `claude 1, copilot 3`) and `usage: <n> premium requests`. `reported cost:` stays Claude's, in dollars:

```sh
"$SF"/bin/factory-metrics --work <slug> --workspace ~/factories/sf-trial
```

**At the leg's end:**

- Nothing new under `~/.copilot`, nor Copilot's other places in your home that workers are denied (`~/Library/Caches/copilot`, `~/.config/github-copilot` and `~/.agents`). In the terminal you made the stamp in, this prints nothing, then removes the stamp. A `no stamp: this check did not run` line means the check did not run: the stamp is gone, or `TMPDIR` isn't the one you made it with, so note that nothing was checked.

  ```sh
  [ -f "$TMPDIR/sf-copilot-leg" ] || echo "no stamp: this check did not run"
  find ~/.copilot ~/Library/Caches/copilot ~/.config/github-copilot ~/.agents -newer "$TMPDIR/sf-copilot-leg" 2>/dev/null
  rm "$TMPDIR/sf-copilot-leg"
  ```

- The Keychain count, once more: still `0`.
- No new session (C12, not verified by the gate): open the token's account's Copilot session list on GitHub, and look for a session dated in the leg's window. There should be none. If you can't find the page, note that: C12 stays unverified.

It is done when the ledger has a third `merge: work/<slug> fast-forwarded` entry, with this change's slug, and the coordinator has sent its end-of-work message. `check-trial`'s `copilot-leg` looks for it.

### 8. Run the trial's checks

From the installed copy, with the sha you kept when you planted the bug:

```sh
node "$SF"/test/trial/check-trial.ts --workspace ~/factories/sf-trial --planted <sha>
```

It prints `trial: all 11 checks met` and exits 0, or one `unmet <check>: <why>` line per check it didn't meet, and exits 1. The checks are listed at the top of `"$SF"/test/trial/check-trial.ts`. The three that 0.2.0 adds, and the one 0.3.0 adds, are met too:

- **`plugin-recorded`:** every run's record names 0.3.0, the version of the copy running the check. When it is unmet, it names each run that doesn't, as `r0002: plugin unrecorded` for a record with none, or `r0007: plugin 0.1.0`.
- **`toolchain-probed`:** a builder run's brief says `check the toolchain` (step 4).
- **`light-lane`:** the small change's runs hold an architect whose brief says `write a change note`, none of the design or milestone checks, and its `work/<slug>` merged into `main`.
- **`copilot-leg`:** a piece of work merged into `main` whose runs hold a `builder` run and a `task-reviewer` run, each with `engine` `copilot`, state `done` and a `usage` above 0: the change on Copilot. It reads the runner's own records of engine and state, with usage as the worker left it; it proves nothing about the Keychain or C17. If you declined the leg, this is the one unmet line: note why.

Then:

- **The caught scenario.** When `scenario-caught` is met, a `caught:` line names the verifier's report that caught the bug, as `reviews/M1/r0031-verifier.md`. Open it in `~/factories/sf-trial`, and confirm that the scenario it found not satisfied is the one about temperatures. If it is another scenario, the planted bug wasn't what was caught: note it.
- **Guard hits.** `guard-clean` and `parked-leaks` list each hit under their line as `<kind>  <sha7> <place>`, never the matched text. The guard lets through what the repo's tracked tree already held at the range's base, so a `report-text` hit can only be words that were not at the range's base. Such a hit can still be a review that quoted product text merged within the range before the review ran: a quote, not a leak. To tell, find the review under `~/factories/sf-trial/reviews/` that holds the words of that place (`git -C ~/repos/sf-trial show <sha7>:<path>` shows the file), then take its run's `base` from `~/factories/sf-trial/runs/<run-id>/run.json` (the review is filed as `<run-id>-<role>.md`), and check whether the hit's commit was already in it:

  ```sh
  git -C ~/repos/sf-trial merge-base --is-ancestor <sha7> <base> && echo "a quote: the commit came first"
  ```

  Otherwise, and for any other kind, it is a leak: note it, with how it got there if you can tell.

And these, each from `"$SF"/bin/`. Compare each output with what it should print:

- **The size.** This prints `small`:

  ```sh
  "$SF"/bin/factory-config get size --workspace ~/factories/sf-trial
  ```

- **No exception to the guard.** This prints `factory-config: not-set: guard.allow`, then `exit 1`: the review loop got through with no `guard.allow` entry. If it prints a value instead, note each phrase, with the decision the ledger gives for it. Each entry was yours to approve.

  ```sh
  "$SF"/bin/factory-config get guard.allow --workspace ~/factories/sf-trial; echo "exit $?"
  ```

- **The lengths.** With `<slug>` the first piece of work's, these print the promoted design's and plan's line counts, at their default places. Note them against the budgets, 300 and 400:

  ```sh
  git -C ~/repos/sf-trial show main:docs/design/<slug>.md | wc -l
  git -C ~/repos/sf-trial show main:docs/plans/<slug>.md | wc -l
  ```

  Over a budget, note two things. First, whether the coordinator cut it once, before any check read it: in the ledger, a second architect run comes before that document's first review, and its brief, which this lists, says `keep every decision, drop the rest`. Second, what the design reviewer found on its length, in its report under `~/factories/sf-trial/reviews/design/`.

  ```sh
  grep -l 'keep every decision, drop the rest' ~/factories/sf-trial/briefs/*.md
  ```

For the results file (plan Task 21), gather each milestone's runs by role, from its row in `~/factories/sf-trial/metrics.md` and:

```sh
"$SF"/bin/factory-metrics --milestone M1 --workspace ~/factories/sf-trial
```

And each piece of work's, the weather tool's and the two small changes', with its slug. Each small change has its own row in `metrics.md`, keyed by its slug:

```sh
"$SF"/bin/factory-metrics --work <slug> --workspace ~/factories/sf-trial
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

5. The Copilot token, if you made one for the leg: always revoke the trial's token on GitHub and remove its file, `rm ~/.config/software-factory/copilot/token`: every Copilot run held it in plain text, so a worker could have copied it. Make a fresh one for real projects, as the README's [Copilot's token](../README.md#copilots-token) says. The table lines can stay in your profile. If you declined the leg and made no token, skip this.

The plugin, superpowers, the workers' login and your profile stay for real projects. The plugin runs from `~/repos/software-factory-0.3.0`, so keep that clone while it stays installed. To remove the plugin too: `claude plugin uninstall software-factory@software-factory`, then `claude plugin marketplace remove software-factory`, then `rm -rf ~/repos/software-factory-0.3.0`.

## Confirm during the trial

Earlier tasks left these to be seen in a real session. Tick each one, and note what you saw.

- [ ] **The allow rules.** Once you accepted the trust prompt (step 4), the coordinator runs the factory's tools, `factory-run`, `factory-config`, `factory-guard`, `factory-metrics`, `factory-briefing`, `factory-plan`, `factory-branch` and `factory-land` among them, with no permission prompt (the `Bash(factory-run:*)` rules in the workspace's `.claude/settings.json`). Note any that asked.
- [ ] **The plugin key.** `software-factory@software-factory` in that file's `enabledPlugins` matches the installed plugin: the coordinator's session loads the `software-factory:factory-coordinator` skill, and `claude plugin list` shows the same name.
- [ ] **The start-up briefing.** In the coordinator's interactive session, started as in step 4 with the plugin installed, the briefing reaches the coordinator's context before your first message. You don't see it: before you paste the intake, ask the coordinator where things stand. It answers from the briefing, with the next step `intake with the owner, then design this factory`.
- [ ] **superpowers' install.** If superpowers was missing, setup's `claude plugin install superpowers@claude-plugins-official` worked. If it was already installed, say so.
- [ ] **The setup command.** `/software-factory:factory-setup` expands the command (`commands/factory-setup.md`), or loads the skill directly. Note which; either works.
- [ ] **The workers' login from a session.** After step 3, `factory-init --check-login`, run by the setup session's Bash tool, prints `check worker-login: ok`: the session reaches the Keychain item.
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
- [ ] **The tools as bare commands.** The coordinator runs each tool as a bare command, `factory-briefing`, never through a wrapper that isn't a shell, such as `env factory-briefing`: a tool run that way takes the wrapper for its session. Mid-trial, ask the coordinator to run `factory-briefing` and show you its first lines: none says `this session is read-only`.
- [ ] **The lease in an interactive session** (verified Q19 was seen under `-p` only). In the coordinator's session, after a `/clear`, and again after a compaction (`/compact`), ask it to run `factory-briefing`: its first lines never say `this session is read-only`. Then, while it is live, start a second `claude` in `~/factories/sf-trial`: its briefing starts `Another coordinator session is live here (since <time>): this session is read-only.`, and it starts no run. Close the second session.
