# Changelog

## Unreleased

- **Onboarding.** A repo that already holds work, or a folder with code, is surveyed before the first intake: a current-system document and a `CLAUDE.md` that the owner approves, a recorded test baseline, and a fast-forward landing on the main branch. Later designs are changes to that current system, and a test the baseline lists as failing isn't new breakage. A project may name one folder as its `scope`.
- **A folder with code and no git.** `factory-init --git-preview <folder>` lists what a first commit would hold, by name and size only, and flags likely secrets, build output, large files and nested repos. `factory-init <project> --repo <folder> --git-init` then makes it a repo on `main` with one commit, refusing while a flagged path would be committed unless `--accept-flagged` is given, and undoing only what it made on failure.
- **Text the repo already holds is let through.** The leak guard and the runner's checks read the whole tracked tree at their base, and let through what it holds: its 10-word runs, hidden phrases and id-shaped strings. A scenario whose id or guard value the base holds is reported as `scenario-in-base`, and one whose id the base holds passes only by a `guard.allow` entry the owner approves.
- **`factory-guard --base-words <commit>`** lists the hidden words a commit's tree holds, and a count of its id-shaped strings.
- **`auto-resume: off | on`**, off by default. At `off`, nothing is scheduled and a run a usage limit stopped waits for the owner's go. At `on`, such a run restarts after the reset, and a 20-minute check-in exists only while a run is live or limit-stopped, deleting itself after 3 check-ins in a row that changed nothing.
- **A review's quotes of what it was handed no longer trip the guard.** A run keeps a copy of the inputs an open role could have been handed, in `runs/<id>/input/`, and a filed report's 10-word runs found in its own run's copy aren't hidden text. A reviewer that quotes the document it reviewed no longer blocks that document's next version, its promotion or its revision. Quotes of what stays hidden, such as scenarios or earlier reports, are still caught.
- **`size: small | medium | large`**, set with the owner at the factory's design, in the project's `factory.md`. It fills the design budget, `budget.design-lines` (300, 800 or 2000), the plan budget, `budget.plan-lines` (400, 1200 or 2500), and the review rounds, `budget.review-rounds` (1, 2 or 3), and any layer may set a budget itself. A first version over its budget is cut once before review, the design reviewer judges length, and an open Blocker or Major at the last round goes to the owner. A survey keeps its own cap of two revisions.

## 0.1.0 (2026-11-24)

The first release.

- A coordinator skill that runs a project from intake to merge, and a setup command, `/software-factory:factory-setup`.
- Sandboxed worker runs, one per role, in private clones, with their own Claude login (`factory-run`).
- Hidden acceptance scenarios, a verifier, and a leak guard (`factory-guard`).
- Layered settings with adjustable autonomy (`factory-config`), run metrics (`factory-metrics`), and a start-up briefing (`factory-briefing`).
- Built and reviewed, but not yet proven in a full real trial.
