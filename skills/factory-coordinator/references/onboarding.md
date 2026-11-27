# Onboarding: an existing codebase, before the first intake

A repo that already holds work is surveyed before anything is designed for it. The architect describes the system as it stands, the design reviewer checks the description against the code, a builder records which tests pass, fail or can't run today, and the owner approves the result. It lands on the main branch as two documents: `current-system.md` in the promotion folder, and the repo's `CLAUDE.md`. Onboarding is a piece of work whose slug is `onboarding`, on the branch `work/onboarding`.

Your integration worktree, `~/.factory-worktrees/<project>/integration`, is written `<integration>` here, and `<repo>` is the `repo` line of `factory.md`: the owner's main checkout. Every git command there carries `-c core.hooksPath=<hooks>`, the product repo's own hooks folder ([SKILL.md](../SKILL.md)). How each run is started and read is in [runs.md](runs.md), what each brief holds in [briefs.md](briefs.md), and each record's format in [ledger.md](ledger.md).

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
   - while runs go, they leave this checkout as it is and work in another clone or worktree (`main-checkout-changed`, exit 2)

   Never commit, stash, clean or switch branches for them. Their commits made to pass the check come before the survey, so it sees them.
3. **The work branch.** Onboarding is the project's first piece of work, so this makes the integration worktree too:

   ```sh
   git -C <repo> worktree add -b work/onboarding ~/.factory-worktrees/<project>/integration <main-branch>
   git -C <integration> -c core.hooksPath=<hooks> rev-parse HEAD
   ```

   The second command prints the **onboarding base**. Ledger it in full: an entry `onboarding: started`, whose result line gives the base and how many lines `ledger/rulings.md` has (`wc -l < ledger/rulings.md`). Onboarding's rulings are the lines after that, for the owner's approval.

## The scope

Onboarding may be scoped to one folder of the repo. A scope narrows only what is surveyed, baselined and designed: workers still clone and read the whole repo, and the guard still checks all of it.

- **Ask only when the repo looks like several parts:** its tracked manifests sit in more than one folder, or it tracks 2,000 files or more. The manifests are `package.json`, `pyproject.toml`, `setup.py`, `Cargo.toml`, `go.mod`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `Gemfile`, `composer.json`, `Package.swift`, `mix.exs` and `*.csproj`. Count with `git -C <repo> ls-files`, which reads only names:

  ```sh
  git -C <repo> ls-files | wc -l
  git -C <repo> ls-files | grep -E '(^|/)(package\.json|pyproject\.toml|setup\.py|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(\.kts)?|Gemfile|composer\.json|Package\.swift|mix\.exs|[^/]*\.csproj)$'
  ```

  When you ask, say which folders the manifests are in, and that a scope is a focus, not a fence.
- **Otherwise it is the whole repo,** with a one-line note to the owner that they can correct.
- **A scoped onboarding** writes `scope: <folder>`, repo-relative, into the project's `factory.md`: a factory change, made as [learning.md](learning.md) says, with the owner's words as its why and the owner as its approver. The whole repo writes no line.
- **Where a scope's conventions go.** A worker doesn't reliably load a `CLAUDE.md` nested in a folder, so a scope gets no file of its own: its conventions are a section of the root `CLAUDE.md`'s draft, headed by the scope's folder. The survey's brief says so, and names no scope file.

## The survey

An architect run in its survey mode, at the onboarding base. Its brief asks it to "survey the code as it is", the mode's wording in [briefs.md](briefs.md), and gives:
- the project's name
- the scope: the folder, or the whole repo
- whether the repo has a `CLAUDE.md`
- the path `current-system.md` will have: `<promote.design-dir>/current-system.md` (`docs/design/current-system.md` by default; `factory-config get promote.design-dir`)
- where the conventions go: the root `CLAUDE.md`, and with a scope, a section of it headed by the scope's folder

```sh
factory-run architect --brief briefs/onboarding-survey.md --base <base>
```

It writes two files. Copy them, and add their lines to `proposals/onboarding/STATUS.md`, `current-system-v1: under review` and `conventions-v1: under review`:

```sh
mkdir -p proposals/onboarding
cp runs/<run-id>/output/current-system.md proposals/onboarding/current-system-v1.md
cp runs/<run-id>/output/conventions.md proposals/onboarding/conventions-v1.md
```

`conventions.md` is the whole proposed root `CLAUDE.md`. It is not named `CLAUDE.md` because the runner never brings back an output by that name, and in this workspace such a file would load into you as instructions.

## The review and the baseline

Start both at once, once the survey's drafts are copied:

```sh
factory-run design-reviewer --brief briefs/onboarding-survey-review.md --base <base> --input proposals/onboarding/current-system-v1.md --input proposals/onboarding/conventions-v1.md
factory-run builder --brief briefs/onboarding-baseline.md --base <base>
```

- **The survey review.** Its brief says "this is a survey review", gives `<doc>` `survey1`, the project's name and the scope. The design reviewer reviews both drafts in one report. File it as soon as its run ends, as `reviews/design/<run-id>-design-reviewer.md` ([ledger.md](ledger.md)). No design checker runs: a survey has nothing to plan from yet.
- **The test baseline.** Its brief is the merge check's form ([final-and-merge.md](final-and-merge.md)): run the build and the full suite with the commands the survey's draft gives, in your words; change nothing; commit nothing. For each command it reports the counts passed, failed and skipped, each failing test's name with its first error line, and what couldn't run and why. With a scope, it runs the folder's tests where the repo's tooling can select them, and the whole suite otherwise.
- **Without a design reviewer** (a profile that turns it off), there is no review: the drafts go to the owner unreviewed, after the revision that folds in the baseline, and you say so when you show them.

## Settling

Settle the review's findings and questions as in steps 3 and 4 of [design-phase.md](design-phase.md)'s Design, with rulings. A question about the code that the repo can't answer, such as whether a module is still used, goes to the owner.

**The revision always comes,** since it folds in the baseline. Its brief asks the architect to "revise" the survey, lists the decisions in your words, with no finding's id, reviewer or wording, and names the drafts. Its inputs are both drafts and the builder's `runs/<run-id>/report.md`:

```sh
factory-run architect --brief briefs/onboarding-survey-v2.md --base <base> --input proposals/onboarding/current-system-v1.md --input proposals/onboarding/conventions-v1.md --input runs/<run-id>/report.md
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
   git -C <integration> -c core.hooksPath=<hooks> add docs/design/current-system.md && git -C <integration> -c core.hooksPath=<hooks> commit -q -m "docs: current system"
   ```

2. **The conventions.** First check that each `CLAUDE.md` the drafts change is byte for byte the one at the base. This exits 0 when it is:

   ```sh
   git -C <integration> -c core.hooksPath=<hooks> diff --quiet <base> HEAD -- CLAUDE.md
   ```

   If it isn't, the draft is stale: a revision against the file as it is, and the owner again, never an overwrite. Otherwise copy it into place, and commit it alone:

   ```sh
   cp proposals/onboarding/conventions-v2.md <integration>/CLAUDE.md
   git -C <integration> -c core.hooksPath=<hooks> add CLAUDE.md && git -C <integration> -c core.hooksPath=<hooks> commit -q -m "docs: conventions"
   ```

3. **The guard,** with a hit handled as at a promotion ([guard-hits.md](guard-hits.md)):

   ```sh
   factory-guard <base>..work/onboarding
   ```

4. **The marks.** In `STATUS.md`, `current-system-v2: promoted <sha7>` and `conventions-v2: promoted <sha7>`, each with its own commit as it now stands. Ledger the promotion, and commit this folder.

## The landing

By [final-and-merge.md](final-and-merge.md)'s rules for the merge, with no run going: the landing changes the main checkout, which every run checks.

1. **The main checkout is ready,** as at the start. Otherwise, tell the owner and wait.
2. **Has the main branch moved?** `git -C <repo> merge-base --is-ancestor <main-branch> work/onboarding`. Exit 0: go to step 4. Exit 1: step 3. Anything else: read the error, and decide nothing.
3. **It moved.**
   - **First, did its new commits change a `CLAUDE.md` the drafts change?** This exits 1 when they did:

     ```sh
     git -C <repo> diff --quiet <base> <main-branch> -- CLAUDE.md
     ```

     Then the conventions draft is stale: a revision against the new file, at `--base <main-branch>`, and the owner again, never a merge over it. When the main branch is merged in below, `CLAUDE.md` becomes that approved revision, copied byte for byte: as the resolution of a conflict in it, or else as a commit `docs: conventions` after the merge, then `factory-guard <base>..work/onboarding` again. A conflict in any other file goes to the owner.
   - **Bring it in,** on the work branch: `git -C <integration> -c core.hooksPath=<hooks> merge --no-ff --no-edit <main-branch>`.
   - **The baseline again,** at the new head, with the same brief:

     ```sh
     factory-run builder --brief briefs/onboarding-baseline.md --base work/onboarding
     ```

     An unchanged baseline lands on the owner's earlier yes. A changed one replaces the recorded one: an architect revision writes it in, the revision's current-system draft is promoted as in steps 1, 3 and 4 of the promotion, and the owner sees the differences (new failures, tests now passing, tests that now can't run) and says yes before the landing.
   - There is no final review, and no suite run beyond that baseline re-run: the change is two documents.
   - Then step 1 again.
4. **Fast-forward the main branch,** in the main checkout:

   ```sh
   git -C <repo> merge --ff-only work/onboarding
   ```

   If git refuses, the main branch moved again: back to step 1. The words the landing brings are listed at the first merge of a piece of work, with what else is new by then.
5. **Ledger the landing,** `onboarding: work/onboarding fast-forwarded`, with the main branch's new head in the result line. Then move the integration worktree off the branch, and delete it with `-d`:

   ```sh
   git -C <integration> -c core.hooksPath=<hooks> switch --detach
   git -C <repo> branch -d work/onboarding
   ```

   The next step is the intake ([design-phase.md](design-phase.md)), then the factory's design. Commit this folder.

## A re-survey

A re-survey mid-project is a new piece of work, whose slug is `resurvey<yyyymmdd>`, as `resurvey20261201`: letters and digits only, since the slug names the proposals folder, the work branch and finding ids.

- **The same flow,** from the readiness check to the landing, with its own briefs, `proposals/<slug>/` and `work/<slug>`. It waits for the integration worktree like any work, and its branch is made there with `git -C <integration> -c core.hooksPath=<hooks> switch -c work/<slug> <main-branch>`. Its survey's brief gives the path of the `current-system.md` that the repo already has.
- **`current-system.md` is rewritten whole,** and the owner sees the diff against the promoted file.
- **`CLAUDE.md` is only added to:** no existing line is removed.
- **The baseline is run again,** and the new one replaces the old.
