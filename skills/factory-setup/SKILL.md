---
name: factory-setup
description: Use when the owner runs /factory-setup or asks to start a new project with the software factory.
---

# Setting up a project in the software factory

Setup makes a project's factory: its workspace (by default `~/factories/<project>`), its product repo (created, or an existing one adopted as it is), and the owner's profile when there is none yet. Then it gets this Mac ready for workers. It doesn't design the factory: the coordinator does that with the owner, in a session in the workspace (the last step).

The command is `/software-factory:factory-setup [<project>] [<repo path>] [--dry-run]`. Claude Code knows a plugin's commands only by their namespaced names, so a bare `/factory-setup` does nothing.

**Throughout:**
- The factory's tools are on the Bash tool's `PATH`: run them as bare commands (`factory-init`, `factory-config`).
- Never ask for, read or print a token, key or password. The workers' login is the owner's to do, in a terminal of their own.
- Ask one question at a time, and only what the arguments and the tools' output leave open.

## 1. The project name and the repo

Take them from the arguments: the first word is the project name, a path is the product repo, and `--dry-run` anywhere asks for a dry run. Ask only for what's missing.

- **The project name** is lowercase letters, digits and hyphens, starting with a letter or digit, at most 41 characters. If the given name isn't, suggest one that is, and ask.
- **The repo** is the top folder of an existing git repo, which is adopted untouched on its current branch, or a new or empty folder, where a repo is created on `main`. It may also be a folder with code but no git, which setup offers to make a repo, on the owner's OK of what its first commit holds ("A folder with code and no git", in step 2).
- **A folder of a larger repo** (one app of a monorepo, say) isn't a repo of its own: the repo is that repo's top folder, and the folder is the factory's scope, repo-relative, which onboarding then surveys and designs for. When the owner names such a folder, add `--scope <folder>` to every `factory-init <project>` command in step 2, with the repo's top folder as `--repo`. `repo-not-top`, in step 2, gives the command.
- **The workspace** goes elsewhere than `~/factories/<project>` only when the owner asks. Add `--workspace <dir>` to every `factory-init <project>` command in step 2 then, the `--git-init` runs included, or the folder is adopted into the default workspace.

## 2. Run factory-init

First the dry run, which changes nothing:

```sh
factory-init <project> --repo <repo> --dry-run
```

Show a short summary, not the raw list:
- the workspace folder: the path of the first line whose kind is `git-init` exactly (under `--git-init`, the `git-init-in-place <repo>` line comes before it, and names the repo)
- whether the repo will be created or adopted
- whether the profile will be created
- what the `repo:` lines found: whether the repo holds work, and any uncommitted changes
- what the `check` lines found. The toolchain's (`check node:`, `check git:`, `check sandbox-exec:`, `check claude:` and `check copilot:`) only inform: name any that is older than it should be or missing, a `claude` other than the verified version as a note, and `check copilot:` as printed, its version or `not installed (optional)`

Then run it for real:

```sh
factory-init <project> --repo <repo>
```

**When it refuses** (exit 65), nothing was changed. Say why, in the owner's terms, ask what to change, and run it again with the corrected arguments. Exit 64 means the arguments themselves are wrong. Exit 1 means an action failed: it removed what it had made, and a `left behind:` line names anything it couldn't remove. Exit 130 or 143 means a signal (Ctrl-C, or a stop) ended it, and it cleaned up the same way.

**When it refuses `repo-too-wide`**, the folder is the home folder or a folder above it, or it holds the code root or the factory's own folders: workers must never read it. Ask for the product's own folder. Never preview such a folder or offer it a `.gitignore`: init refuses it before reading anything in it.

**When it refuses `repo-git-refused`**, git won't read the repo the folder is in, often because another account owns it (git's `safe.directory` check), and git's own words follow the code. Whether to trust that repo is the owner's to settle, never yours: say so, and ask for another folder.

**When it refuses `repo-not-top`** with a command (`factory-init <project> --repo <top> --scope <folder>`), the folder is inside a larger repo, whose top folder is `<top>`. The factory takes that repo, with the folder the owner named as its scope: a scope narrows what onboarding surveys, baselines and designs, while workers still clone and read the whole repo. Say so in the owner's terms, and on their OK go on with the printed command, its dry run first, as for any repo. The new `factory.md` then holds `scope: <folder>`, and `factory-changes.md` an entry for it, so onboarding finds the scope set and doesn't ask for one. Without a command, the folder is a bare repo or inside a repo's git folder: ask for the repo's top folder.

**When the dry run refuses `repo-not-git`**, the folder holds files but isn't a git repo. Go on with "A folder with code and no git", below.

**With `--dry-run`**, stop after the summary. Say that nothing was changed, and that the same command without `--dry-run` sets the project up.

### A folder with code and no git

Say what was found, and offer to make the folder a repo: setup first lists what its first commit would hold, and commits nothing until the owner says yes to that list. If they would rather not, ask for another folder and go back to the dry run. With `--dry-run`, run the preview and show it, then stop: write no `.gitignore`, and say that nothing was changed.

1. **Preview** the first commit:

   ```sh
   factory-init --git-preview <repo>
   ```

   It reads names and sizes only, never a file's contents, through a throwaway git dir, so the folder isn't touched. It prints:
   - `files: <n>, <size>`: what `git add -A` would commit, counted
   - `secret? <path>` for each file named like a secret (`.env`, a key, `credentials*` and the like)
   - `build? <folder>/` for dependency and build output, such as `node_modules/`, and each `.DS_Store`
   - `large: <path> <size>` for each file over 5 MB
   - `nested-repo? <folder>/` for a folder holding a git repo of its own, which the commit would hold as an empty link, not as its files
   - `gitignore: absent` or `gitignore: present`, for the folder's own `.gitignore`
   - `suggested .gitignore:` and its lines, indented, which cover what it flagged, or `suggested .gitignore: none`

   A path holding a control character is printed JSON-quoted: show it as printed. Show the owner the file count, every flagged path (all of them, never a sample) and the suggested `.gitignore`. Never open a flagged file to check it: whether it holds a secret is the owner's to say. A refusal here (65) changed nothing. It is `repo-missing` or `repo-not-folder`; `repo-too-wide`, refused before anything in the folder is read, as above; `repo-is-git`, a folder in a repo or in git's own folders (a bare repo, or a `.git` or a folder in it); or `repo-git-refused`, as above.
2. **The `.gitignore`.** Skip this at `suggested .gitignore: none`.
   - At `gitignore: absent`, offer to write the suggested lines, as printed without their indent, as `<repo>/.gitignore`. Write it only on the owner's OK, with the lines they agreed to, and write nothing else in their folder.
   - At `gitignore: present`, the file is theirs: show the lines the suggestion would add, and they add the ones they want. Never edit it.
   - Moving or deleting a flagged file is theirs to do too.

   Then preview again, and show what changed. Go round 1 and 2 until the owner is content with what will be committed.
3. **Make it a repo.** The owner's OK is of what the last preview listed: the one run right before this step, with nothing done in the folder since. If anything changed after it, preview again and ask again. On their OK, run the dry run, then the real run:

   ```sh
   factory-init <project> --repo <repo> --git-init --dry-run
   factory-init <project> --repo <repo> --git-init
   ```

   The dry run lists `git-init-in-place <repo>` and `git-commit-all <repo>` before the rest. Summarize it as above, adding that the folder becomes a repo on `main` with one commit, `initial commit`, of what the preview listed, made with the owner's own git identity, and is then adopted as it is.
   - When the last preview still flagged paths, and the owner said yes to those exact paths being committed, add `--accept-flagged` to both commands (R34). It commits whatever is flagged in the folder at that moment, so it stands only for the list they saw:

     ```sh
     factory-init <project> --repo <repo> --git-init --accept-flagged
     ```

   - `repo-flagged` (65) means a flagged path would still be committed: not accepted, or new since the preview. Back to 1. Never add `--accept-flagged` to get past it.
   - `repo-nothing-to-commit` (65) means the first commit would hold nothing: every file is ignored, or the folders are empty. Show the owner, often a `.gitignore` that ignores too much, and back to 1.
   - `repo-has-git` (65) means the folder now holds a `.git`, which git can't read. It is theirs to mend or remove; it was left as it is.
   - `git-init-not-needed` (65) means the folder is empty or a git repo by now: leave out `--git-init`, and go back to the dry run.
   - Exit 1 with `git-failed` means git failed. Init removed the `.git` it made and nothing else, so a `.gitignore` setup wrote stays. At the commit (`git commit failed`), it is often a missing git identity: git's own message, printed above, asks for `user.name` and `user.email`. Tell the owner: their git config is theirs to set, so never set it. Once they have, start again at 1.

   After the real run, its lines are those of any adopted repo, `repo: holds work` among them when the commit holds more than boilerplate. The steps below act on them, as on any real run.
4. **Never run `git init`, `git add` or `git commit` in the owner's folder yourself**, not even to finish what a failed run left. `factory-init --git-init` makes the repo, and its undo removes only what it made.

### What the real run printed

Steps 3 to 8 act on the real run's lines:

| Line from `factory-init` | Step |
|---|---|
| `check code-root: outside <root>` | 3 |
| `check superpowers: missing` | 4 |
| `check worker-login: missing` or `unknown` | 5 |
| `profile: created <path>` | 6 |
| `repo: uncommitted: <n> changed, <m> untracked` | 7 |
| `repo: holds work` | 8 |

Skip a step from 3 to 7 whose line didn't appear. Step 8 always runs, and `repo: holds work` adds to what it says.

## 3. The code root

When init printed `check code-root: outside <root>`, the product repo isn't under the profile's `sandbox.code-root`.

1. Say why it matters, in one line: workers can't read the repos under the code root other than their own project's, so it should be the folder that holds this repo and the owner's others.
2. Ask which folder holds their repos. It must hold the product repo and sit below the home folder: not the repo itself, and not the home folder.
3. Confirm that the repo is really inside that folder, by their real paths. Write `<repo>` and `<folder>` inside the double quotes. If the owner's answer starts with `~` or `~/`, write that part as `$HOME`, since a `~` inside quotes isn't expanded: `~/code` becomes `"$HOME/code"`.

```sh
r=$(cd "<repo>" && pwd -P) && c=$(cd "<folder>" && pwd -P) && case "$r" in "$c"/?*) echo inside ;; *) echo "not inside" ;; esac
```

On `not inside`, or an error, say so and ask again.
4. Offer to set `sandbox.code-root` in the profile, `~/.config/software-factory/profile.md`, to that folder. On a yes, change the `sandbox.code-root:` line in the profile's `factory` block (`~/…` is fine), and nothing else.
5. Check the settings from the workspace:

```sh
factory-config check --workspace <workspace>
```

Exit 0 with no output means the settings are valid. That is all it confirms: whether the repo sits inside the code root is what step 3 checked. Otherwise show the problem lines and settle them with the owner. If the owner keeps the code root as it is, go on.

## 4. Superpowers

When init printed `check superpowers: missing`, say in one line what is about to happen: the superpowers plugin is being installed from Claude Code's official marketplace, `claude-plugins-official`, for this user, because the coordinator uses its skills. Then run:

```sh
claude plugin install superpowers@claude-plugins-official
```

If it fails, show the owner its error and say that the coordinator needs superpowers. They can run the same command themselves.

## 5. The workers' login

When init printed `check worker-login: missing` or `unknown`, it printed the login command below it, `CLAUDE_CONFIG_DIR=<folder> claude auth login --claudeai`.

1. Give the owner that command exactly as printed, to run in a terminal of their own, outside this session. Never run it yourself, and never as a `!` command here: its output would land in this session's transcript, and it needs a real terminal for the code the owner pastes back.
2. Say why in one line: workers sign in through a Claude config folder of their own, so they never see this session's transcripts, history, memory or the plugin's reviewer prompts.
3. When they say it's done, check again with init's own check, which prints only the result:

```sh
factory-init --check-login
```

`check worker-login: ok` means the workers are logged in. `missing` means they aren't yet: offer the command it printed again. `unknown` means the check got no clear answer from `claude auth status`: tell the owner, and that `factory-run` will say so if workers can't sign in.

When `copilot` is installed, init also printed `check copilot-login: <state>`: the token file Copilot workers log in with, which only roles set to copilot need. `missing` or `unusable` (with why on the line below it) mean those roles can't run yet. Point the owner to [The workers' login](../../README.md#the-workers-login) in the README, whose steps they follow in a terminal of their own, and check again with `factory-init --check-login` when they say it's done. The token is theirs alone: never ask for, read or relay a token, never open, print or copy its file, and never put one in a command or a file yourself. With no roles on Copilot, nothing needs doing; `check copilot: not installed (optional)` asks nothing of them either.

## 6. The profile

When init printed `profile: created <path>`, this was the first project. Ask the owner to look the profile over, and give its path. It holds their settings for every project: the autonomy and the code root, and, commented out, each role's model and effort, which they uncomment only to pin one for every project. If step 3 changed it, say so. `factory-config show --workspace <workspace>` prints every setting with the layer it came from.

## 7. Uncommitted changes

When init printed `repo: uncommitted: <n> changed, <m> untracked`, the adopted repo's checkout holds changes that aren't committed. The line gives counts only. To show the owner which files, run `git -C <repo> status --short`, which only reads. Tell them, in plain words:

- Workers, the survey included, see only committed work at the main branch's head. Their uncommitted changes are invisible to every worker.
- Onboarding starts only once the checkout is on the main branch with nothing uncommitted, since that decides what the survey sees. Landing the onboarding documents, and every merge after them, fast-forwards the main branch in this checkout, which needs the same; until it is, the coordinator stops and asks.
- What to do with the changes is theirs: commit what the factory should build on, stash it, or finish it before the first landing. The coordinator never commits, stashes, cleans or switches branches, and setup doesn't either.
- Between those points the checkout is theirs, while runs go too: their edits, commits and branch switches there no longer fail a run. Only a landing or a merge waits for it to be ready again.

## 8. Start the coordinator

Tell the owner how to start it:

```sh
cd <workspace> && claude
```

The first time, tell the owner to accept Claude Code's trust prompt for the workspace: until the folder is trusted, Claude Code ignores its allow rules, and the coordinator is asked at every step. The workspace's settings run the coordinator in `acceptEdits`, with allow rules for the commands it runs and its integration worktree as an additional folder: edits and file commands in the workspace and that worktree go through, and a push, or any command no rule covers, still asks.

That session is the factory's coordinator. It holds the intake with the owner, then designs this project's factory with them: a starting shape, the roles, the checks, the gates and the stage. Don't start the intake, onboarding or the factory's design here.

If init printed `repo: holds work`, add that the coordinator's first step is onboarding, before the first intake. It surveys the code as it is, records the test baseline (which tests pass, fail or can't run today), and brings the owner a document of the current system and the repo's `CLAUDE.md`, proposed as additions to any it has, to approve.

If init printed `repo: adopted, no CLAUDE.md`, add that the adopted repo has no `CLAUDE.md` yet. Workers read the project's conventions from it, so the coordinator comes back to it: at onboarding, with `repo: holds work`, or otherwise in the first plan, whose first task writes it.

## Common mistakes

- Running `factory-init <project> …` again after a successful run. It refuses a workspace that isn't empty, so re-check a single item the way its step says instead (`factory-init --check-login` for the login).
- Running the login command, here or as a `!` command, or asking the owner to paste anything from it.
- Editing more of the profile than the one `sandbox.code-root` line the owner agreed to.
- Writing `factory.md` settings during setup. The factory's design is the coordinator's, with the owner.
- Writing or editing a `.gitignore` without the owner's OK. An existing one is never edited: the owner adds the lines.
- Passing `--accept-flagged` for paths the owner hasn't seen in the last preview, or to get past `repo-flagged`.
- Running git in the owner's folder: `git init`, `add`, `commit`, `stash`, a branch switch or a git config change. Init makes the repo, and the owner handles their own changes and identity. Only `git -C <repo> status --short`, which reads, may be run.
