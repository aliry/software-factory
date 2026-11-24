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
- **The repo** is either the top folder of an existing git repo, which is adopted untouched on its current branch, or a new or empty folder, where a repo is created on `main`.
- **The workspace** goes elsewhere than `~/factories/<project>` only when the owner asks. Add `--workspace <dir>` to both commands in step 2 then.

## 2. Run factory-init

First the dry run, which changes nothing:

```sh
factory-init <project> --repo <repo> --dry-run
```

Show a short summary, not the raw list:
- the workspace folder, which is the path of the first `git-init` line
- whether the repo will be created or adopted
- whether the profile will be created
- what the `check` lines found

Then run it for real:

```sh
factory-init <project> --repo <repo>
```

**When it refuses** (exit 65), nothing was changed. Say why, in the owner's terms, ask what to change, and run it again with the corrected arguments. Exit 64 means the arguments themselves are wrong. Exit 1 means an action failed: it removed what it had made, and a `left behind:` line names anything it couldn't remove. Exit 130 or 143 means a signal (Ctrl-C, or a stop) ended it, and it cleaned up the same way.

**With `--dry-run`**, stop after the summary. Say that nothing was changed, and that the same command without `--dry-run` sets the project up.

Steps 3 to 6 act on the real run's lines:

| Line from `factory-init` | Step |
|---|---|
| `check code-root: outside <root>` | 3 |
| `check superpowers: missing` | 4 |
| `check worker-login: missing` or `unknown` | 5 |
| `profile: created <path>` | 6 |

Skip a step whose line didn't appear.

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

## 6. The profile

When init printed `profile: created <path>`, this was the first project. Ask the owner to look the profile over, and give its path. It holds their settings for every project: the autonomy and the code root, and, commented out, each role's model and effort, which they uncomment only to pin one for every project. If step 3 changed it, say so. `factory-config show --workspace <workspace>` prints every setting with the layer it came from.

## 7. Start the coordinator

Tell the owner how to start it:

```sh
cd <workspace> && claude
```

That session is the factory's coordinator. It holds the intake with the owner, then designs this project's factory with them: a starting shape, the roles, the checks, the gates and the stage. Don't start the intake or the factory's design here.

If init printed `repo: adopted, no CLAUDE.md`, add that the adopted repo has no `CLAUDE.md` yet. Workers read the project's conventions from it, so the coordinator will come back to it.

## Common mistakes

- Running `factory-init <project> …` again after a successful run. It refuses a workspace that isn't empty, so re-check a single item the way its step says instead (`factory-init --check-login` for the login).
- Running the login command, here or as a `!` command, or asking the owner to paste anything from it.
- Editing more of the profile than the one `sandbox.code-root` line the owner agreed to.
- Writing `factory.md` settings during setup. The factory's design is the coordinator's, with the owner.
