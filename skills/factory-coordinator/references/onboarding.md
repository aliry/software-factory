# Onboarding: an existing codebase, before the first intake

A repo that already holds work is surveyed before anything is designed for it. The architect describes the system as it stands, the design reviewer checks the description against the code, a builder records which tests pass, fail or can't run today, and the owner approves the result. It lands on the main branch as two documents: `current-system.md` in the promotion folder, and the repo's `CLAUDE.md`. Onboarding is a piece of work whose slug is `onboarding`, on the branch `work/onboarding`: each of its runs passes `--work onboarding`.

Your integration worktree, `~/.factory-worktrees/<project>/integration`, is written `<integration>` here, and `<repo>` is the `repo` line of `factory.md`: the owner's main checkout. Every git command there carries `--git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks>`, the worktree's own git folder and the product repo's own hooks folder ([SKILL.md](../SKILL.md)). How each run is started and read is in [runs.md](runs.md), what each brief holds in [briefs.md](briefs.md), and each record's format in [ledger.md](ledger.md).

## When

- **The ledger's next step is `onboarding: survey the existing code`.** `factory-init` writes it for an adopted repo that holds work, or a folder with code. It comes before the first intake.
- **The settings are as setup left them.** The factory's design comes after the first intake, so onboarding runs at `shape: unset`, with every library role on, and `auto-resume` from the profile or the defaults.

## The start

1. **The sandbox's code root.** Confirm with the owner that `sandbox.code-root` is the folder holding their other repos: workers can't read it, except the product repo. The survey is the first worker run, so this check is made here, not at the intake.
2. **The readiness check,** as in step 1 of [final-and-merge.md](final-and-merge.md)'s merge: the main checkout on the main branch (`factory-config get main-branch`), with nothing uncommitted. The first command prints that branch's name, and the second prints nothing:

   ```sh
   git -C <repo> symbolic-ref --short HEAD
   git -C <repo> status --porcelain
   ```

   Otherwise, tell the owner the points of the "Uncommitted changes" step of [the setup skill](../../factory-setup/SKILL.md), and wait:
   - workers, the survey included, see only committed work at the main branch's head
   - landing the onboarding documents, and every merge after them, fast-forwards the main branch in this checkout, which needs it on the main branch with nothing uncommitted
   - what to do with their changes is theirs: commit what the factory should build on, stash it, or finish it
   - once this check has passed, the checkout is theirs again while runs go: their edits, commits and branch switches there fail no run, and only a landing or a merge waits for it to be ready again

   Never commit, stash, clean or switch branches for them. Their commits made to pass the check come before the survey, so it sees them. Until the landing, no step checks the checkout again: this check decides, once, what the survey sees.
3. **The work branch.** Onboarding is the project's first piece of work, so this makes the integration worktree too:

   ```sh
   git -C <repo> worktree add -b work/onboarding ~/.factory-worktrees/<project>/integration <main-branch>
   git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> rev-parse HEAD
   ```

   The second command prints the **onboarding base**. Ledger it in full: an entry `onboarding: started`, whose result line gives the base and how many lines `ledger/rulings.md` has (`wc -l < ledger/rulings.md`). Onboarding's rulings are the lines after that, for the owner's approval.

## The scope and the size

Onboarding may be scoped to one folder of the repo. A scope narrows only what is surveyed, baselined and designed: workers still clone and read the whole repo, and the guard still checks all of it.

- **A scope set at setup.** When the owner named a folder of a larger repo at setup, `factory-init --scope` wrote `scope:` into `factory.md`, with its `factory-changes.md` entry. This prints the folder, or `not-set`:

  ```sh
  factory-config get scope
  ```

  When it prints a folder, onboarding uses it, and doesn't ask the scope question again: the owner answered it at setup.
- **Count** the tracked files and manifests in the scope's folder, or in the whole repo with no scope (then leave out `-- <scope>`). The manifests are `package.json`, `pyproject.toml`, `setup.py`, `Cargo.toml`, `go.mod`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `Gemfile`, `composer.json`, `Package.swift`, `mix.exs` and `*.csproj`. Count with `git -C <repo> ls-files`, which reads only names:

  ```sh
  git -C <repo> ls-files -- <scope> | wc -l
  git -C <repo> ls-files -- <scope> | grep -E '(^|/)(package\.json|pyproject\.toml|setup\.py|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(\.kts)?|Gemfile|composer\.json|Package\.swift|mix\.exs|[^/]*\.csproj)$'
  ```

- **Ask the scope question only when no scope is set and the repo looks like several parts:** its tracked manifests sit in more than one folder, or it tracks 2,000 files or more. When you ask, say which folders the manifests are in, and that a scope is a focus, not a fence.
- **Otherwise it is the whole repo,** or the scope setup set, with a one-line note to the owner that they can correct.
- **A scoped onboarding** writes `scope: <folder>`, repo-relative, into the project's `factory.md`, unless setup wrote it already: a factory change, made as [learning.md](learning.md) says, with the owner's words as its why and the owner as its approver. The whole repo writes no line.
- **Where a scope's conventions go.** A worker doesn't reliably load a `CLAUDE.md` nested in a folder, so a scope gets no file of its own: its conventions are a section of the root `CLAUDE.md`'s draft, headed by the scope's folder. The survey's brief says so, and names no scope file.

**The size.** Onboarding comes before the factory's design, so the project has no `size` yet. Onboarding's own size comes from the count above, of the tracked files in the scope, or in the whole repo with none:

| Size | Tracked files | The flow |
|---|---|---|
| small | under 200 | the survey and the baseline at once, with no review of the survey; one revision that folds in the baseline; then the owner |
| medium | 200 to 1,999 | the survey; then its review and the baseline at once; settling, and revisions until no Blocker or Major is open; then the owner |
| large | 2,000 or more, or manifests in more than one folder | the scope question, when no scope is set; then medium's flow, on the scope |

State the size in one line that the owner can correct, next to the scope's note. At small, it reads "this repo is small: no separate review of the survey; say if you want one", and a review they ask for gives the onboarding medium's flow. The owner always approves onboarding and reads both drafts, and the baseline runs the build and the tests for real, which is why a small repo's survey needs no review of its own. This size is onboarding's alone: it writes no `size` line, and the factory's design sets the project's ([learning.md](learning.md)).

## The survey

An architect run in its survey mode, at the onboarding base. At small, start the baseline (below) at the same time, at the same base: it doesn't wait for the drafts. Its brief asks it to "survey the code as it is", the mode's wording in [briefs.md](briefs.md), and gives:
- the project's name
- the scope: the folder, or the whole repo
- whether the repo has a `CLAUDE.md`
- the path `current-system.md` will have: `<promote.design-dir>/current-system.md` (`docs/design/current-system.md` by default; `factory-config get promote.design-dir`)
- where the conventions go: the root `CLAUDE.md`, and with a scope, a section of it headed by the scope's folder

```sh
factory-run architect --brief briefs/onboarding-survey.md --base <base> --work onboarding
```

It writes two files. Copy them, and add their lines to `proposals/onboarding/STATUS.md`, `current-system-v1: under review` and `conventions-v1: under review`:

```sh
mkdir -p proposals/onboarding
cp runs/<run-id>/output/current-system.md proposals/onboarding/current-system-v1.md
cp runs/<run-id>/output/conventions.md proposals/onboarding/conventions-v1.md
```

`conventions.md` is the whole proposed root `CLAUDE.md`. It is not named `CLAUDE.md` because the runner never brings back an output by that name, and in this workspace such a file would load into you as instructions.

## The review and the baseline

At medium and large, start both at once, once the survey's drafts are copied. At small, there is no survey review, and the baseline started with the survey.

```sh
factory-run design-reviewer --brief briefs/onboarding-survey-review.md --base <base> --work onboarding --input proposals/onboarding/current-system-v1.md --input proposals/onboarding/conventions-v1.md
factory-run builder --brief briefs/onboarding-baseline.md --base <base> --work onboarding
```

- **The survey review.** Its brief says "this is a survey review", gives `<doc>` `survey1`, the project's name and the scope. The design reviewer reviews both drafts in one report. File it as soon as its run ends, as `reviews/design/<run-id>-design-reviewer.md` ([ledger.md](ledger.md)). No design checker runs: a survey has nothing to plan from yet.
- **The test baseline,** which is also the repo's toolchain check: there is no other. Its brief asks the builder to "check the toolchain" in the repo as it is, and gives the baseline in the merge check's form ([final-and-merge.md](final-and-merge.md)): run the build and the full suite, in your words; change nothing; commit nothing. At medium and large it gives the commands the survey's draft found; at small, where it starts with the survey, it gives none, and the builder finds them in the repo, its `CLAUDE.md`, README and manifests. For each command it reports:
  - the counts passed, failed and skipped, each failing test's name with its first error line, and what couldn't run and why
  - under `## Toolchain`, the command exactly as it ran it, and one of four results: it worked; it worked with the flags or environment given; the sandbox refused it, with the operation and the path; or it needs a service outside the sandbox. Under each refusal, the ways around it that the builder tried, and what came of each.

  With a scope, it runs the folder's tests where the repo's tooling can select them, and the whole suite otherwise.
- **Without a design reviewer** (a profile that turns it off), there is no review: the drafts go to the owner unreviewed, after the revision that folds in the baseline, and you say so when you show them.

## Settling

Settle the review's findings and questions as in steps 3 and 4 of [design-phase.md](design-phase.md)'s Design, with rulings; at small, the survey's own questions are settled the same way. A question about the code that the repo can't answer, such as whether a module is still used, goes to the owner.

**The revision always comes,** since it folds in the baseline. Its brief asks the architect to "revise" the survey, lists the decisions in your words, with no finding's id, reviewer or wording, and names the drafts. Its inputs are both drafts and the builder's `runs/<run-id>/report.md`. It writes the baseline into the current-system draft, and the toolchain check's findings into the conventions draft: under building and testing, each command that worked, with the exact flags or environment it needed; and under `## Host-only checks`, the exact command of each check that can't run in the sandbox. A cache the check found must persist between runs is not the draft's: it is a `sandbox.writable` proposal to the owner ([learning.md](learning.md)).

```sh
factory-run architect --brief briefs/onboarding-survey-v2.md --base <base> --work onboarding --input proposals/onboarding/current-system-v1.md --input proposals/onboarding/conventions-v1.md --input runs/<run-id>/report.md
```

Copy its outputs to `current-system-v2.md` and `conventions-v2.md`, and in `STATUS.md` mark each v1 `superseded by v2` and each v2 `under review`. Then the design reviewer re-reviews in its scoped mode, with both versions of both drafts as its inputs, as design-phase.md says. A revision with no finding under verification, one that only folds in the baseline, needs no re-review: the owner reads the baseline themselves. Revise until no Blocker or Major is open; a finding still open after two revisions goes to the owner, with both sides in your words. A survey, and a re-survey, has no length budget, no length check and no cut, and keeps this cap of two revisions, whatever `size` says: design-phase.md's length check and its rounds are for designs and plans.

## The base words

The guard and the runner let through every hidden word and id that the repo already holds at the base, so the survey and its reports can quote the code. List them:

```sh
factory-guard --base-words <base>
```

It prints `base-word <phrase>` for each phrase the base holds, and `base-ids <n>`, a count of id-shaped strings. Record them as one ruling whose context is `[base words]`, in the form [ledger.md](ledger.md) gives. From now on the net doesn't catch a slip of yours with those words. After this list, the next ones are made after each fast-forward of a piece of work onto the main branch ([final-and-merge.md](final-and-merge.md)), never at onboarding's landing. At a re-survey, record only the words that no `[base words]` ruling lists yet, as at a merge.

## The owner approves, always

Onboarding goes to the owner whatever `gates.design` says. Show them:

- both drafts' paths in this folder, as `proposals/onboarding/current-system-v2.md` and `proposals/onboarding/conventions-v2.md`
- the conventions as a diff against the existing `CLAUDE.md`, which the integration worktree holds as it was at the base (with none, compare against `/dev/null`):

  ```sh
  git diff --no-index <integration>/CLAUDE.md proposals/onboarding/conventions-v2.md
  ```

- the baseline: the current-system draft's "Test baseline" section
- the rulings made since `onboarding: started`, and the questions left, the architect's questions about existing `CLAUDE.md` lines among them
- the base words, and what they mean: the net no longer catches those words

Say that their yes covers both the text and its landing on the main branch: it is one question. Their changes go back to the architect as a revision, in their words, and then to them again.

## The promotion

In the integration worktree, as design-phase.md's Promotion, with the approved versions (here v2):

1. **The current system.** Copy it byte for byte to `<promote.design-dir>/current-system.md` (`docs/design/current-system.md` by default; `factory-config get promote.design-dir`), and commit it alone:

   ```sh
   mkdir -p <integration>/docs/design && cp proposals/onboarding/current-system-v2.md <integration>/docs/design/current-system.md
   git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> add docs/design/current-system.md && git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> commit -q -m "docs: current system"
   ```

2. **The conventions.** First check that each `CLAUDE.md` the drafts change is byte for byte the one at the base. This exits 0 when it is:

   ```sh
   git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> diff --quiet <base> HEAD -- CLAUDE.md
   ```

   If it isn't, the draft is stale: a revision against the file as it is, and the owner again, never an overwrite. Otherwise copy it into place, and commit it alone:

   ```sh
   cp proposals/onboarding/conventions-v2.md <integration>/CLAUDE.md
   git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> add CLAUDE.md && git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> commit -q -m "docs: conventions"
   ```

3. **The guard,** on both commits, with a hit handled as at a promotion ([guard-hits.md](guard-hits.md)), which says what a hit in the first of the two takes:

   ```sh
   factory-guard <base>..work/onboarding
   ```

4. **The marks.** In `STATUS.md`, `current-system-v2: promoted <sha7>` and `conventions-v2: promoted <sha7>`, each with its own commit as it now stands. Ledger the promotion, and commit this folder.

## The landing

By [final-and-merge.md](final-and-merge.md)'s rules for the merge, with no run going: the landing changes the main checkout, which a run going would record as `mainCheckout: changed` ([runs.md](runs.md)).

1. **The main checkout is ready,** as at the start. Otherwise, tell the owner and wait.
2. **Has the main branch moved?** `git -C <repo> merge-base --is-ancestor <main-branch> work/onboarding`. Exit 0: go to step 4. Exit 1: step 3. Anything else: read the error, and decide nothing.
3. **It moved.**
   - **First, did its new commits change a `CLAUDE.md` the drafts change?** This exits 1 when they did:

     ```sh
     git -C <repo> diff --quiet <base> <main-branch> -- CLAUDE.md
     ```

     Then the conventions draft is stale: a revision against the new file, at `--base <main-branch>`, and the owner again, never a merge over it. When the main branch is brought in below, `CLAUDE.md` becomes that approved revision, copied byte for byte.
   - **Bring it in,** on the work branch, with `factory-merge --main onboarding`, never a merge of your own. It refuses `not-on-main` when the main checkout isn't on the main branch: tell the owner, who switches it back, then run it again. A `bad-config` that says `main-branch` names a factory branch means it names a `factory/`, `spike/` or `work/` branch, which is never the main branch: the owner's to fix, and nothing lands until it is.

     ```sh
     factory-merge --main onboarding
     ```

     - **No conflict:** a `CLAUDE.md` that isn't the approved revision is made so by a commit `docs: conventions` after the merge, then `factory-guard <base>..work/onboarding` again.
     - **A conflict, in `CLAUDE.md` or elsewhere, writes nothing** (`merge-conflict`). It goes to a builder at `--base work/onboarding`: merge the main branch's head (its full sha) into its branch and resolve the conflicts, its brief giving the approved revision of `CLAUDE.md` to copy byte for byte as its resolution of that file. Then a task review, and its branch merges by `factory-merge <run-id>`.
     - **Then, by either route, both documents are checked against the approved drafts,** since neither `factory-merge` nor `factory-land` compares them. Each is compared with its own approved version, the last one `STATUS.md` marks `promoted` for that document, or, when its draft was stale (above), the revision the owner approved: the two versions may differ, so `<k>` is the conventions' and `<m>` the current system's. From the workspace, each in its own fence. Run each compare as its own command and read its exit alone: in one call the shell keeps only the last exit, and `--quiet` prints nothing for a difference.

       ```sh
       git diff --no-index --quiet proposals/onboarding/conventions-v<k>.md <integration>/CLAUDE.md
       ```

       ```sh
       git diff --no-index --quiet proposals/onboarding/current-system-v<m>.md <integration>/<promote.design-dir>/current-system.md
       ```

       - Exit 0 from each, read alone: go on.
       - Exit 1 with nothing printed: that file differs, and is repaired. A path that is a link, or reached through one, is not repaired: it goes to the owner, and nothing lands. `test -L` on the file, and on each folder between `<integration>` and it, exits 0 for a link. Otherwise the file is made its approved version, copied byte for byte, by a commit after the merge (`docs: conventions` for `CLAUDE.md`, `docs: current system` for the other), then `factory-guard <base>..work/onboarding` again. The compares read the integration worktree's files, but only the commit lands, so `git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> status --porcelain --untracked-files=all` must then print nothing: anything printed means the repair isn't all committed, and it goes to the owner. Then both compares run again, each as its own command, and the work goes on only at exit 0 for both; otherwise it goes to the owner.
       - Anything else: read the error, and decide nothing. A missing file, a draft or the file in the integration worktree, is one of these: it exits 1 too, but prints `error: Could not access …`.
     - **Then the names.** `work/onboarding` is meant to hold the main branch with only the documents' commits and merges on top, so it may differ from the main branch in the two documents and nothing else. Once step 2's check exits 0 again (at exit 1, the main branch moved again: back to step 1), this must list only `CLAUDE.md` and `<promote.design-dir>/current-system.md`:

       ```sh
       git -C <repo> diff --name-only --no-renames --ignore-submodules=none <main-branch> work/onboarding
       ```

       Any other name: nothing lands, and it goes to the owner, with the names: the owner approved two documents. Anything else: read the error, and decide nothing. With `--no-renames`, a file the branch deleted keeps its own name in the list, never paired with an added file under that one's name, and with `--ignore-submodules=none` a submodule's changed pointer is listed even where `.gitmodules` sets it `ignore = all`. The command asks the owner, as every `git diff` does. So a builder's resolution never lands unchecked: its two documents are compared byte for byte, and any other file it changed stops the landing.
   - **The baseline again,** at the new head, with the same brief:

     ```sh
     factory-run builder --brief briefs/onboarding-baseline.md --base work/onboarding --work onboarding
     ```

     An unchanged baseline lands on the owner's earlier yes. A changed one replaces the recorded one: an architect revision writes it in, the revision's current-system draft is promoted as in steps 1, 3 and 4 of the promotion, and the owner sees the differences (new failures, tests now passing, tests that now can't run) and says yes before the landing.
   - There is no final review, and no suite run beyond that baseline re-run: the change is two documents.
   - Then step 1 again.
4. **Fast-forward the main branch,** in the main checkout, with `factory-land`, as in [final-and-merge.md](final-and-merge.md)'s step 4:

   ```sh
   factory-land onboarding
   ```

   If it refuses `not-fast-forward`, the main branch moved again: back to step 1. Its other refusals are read as there. The words the landing brings are listed at the first merge of a piece of work, with what else is new by then.
5. **Ledger the landing,** `onboarding: work/onboarding fast-forwarded`, with the main branch's new head in the result line. Then move the integration worktree off the branch, so the owner can delete it; don't delete it yourself, since a branch delete asks the owner and an unattended run doesn't wait for one. `work/onboarding` goes in the end-of-work message's list of branches for the owner to delete:

   ```sh
   git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> switch --detach
   ```

   The next step is the intake ([design-phase.md](design-phase.md)), then the factory's design. Commit this folder.

## A re-survey

A re-survey mid-project is a new piece of work, whose slug is `resurvey<yyyymmdd>`, as `resurvey20261201`: letters and digits only, since the slug names the proposals folder, the work branch and finding ids. A second re-survey that day is `resurvey<yyyymmdd>b`, then `c`, never with a hyphen: a slug is never reused, and `factory-branch` refuses one an earlier work used (`slug-used`).

- **The same flow,** from the readiness check to the landing, with its own briefs, `proposals/<slug>/` and `work/<slug>`, and `--work <slug>` on each run in place of `--work onboarding`. It waits for the integration worktree like any work, and its branch is made there with `factory-branch <slug>`. Its survey's brief gives the path of the `current-system.md` that the repo already has.
- **`current-system.md` is rewritten whole,** and the owner sees the diff against the promoted file.
- **`CLAUDE.md` is only added to:** no existing line is removed.
- **The baseline is run again,** and the new one replaces the old.
