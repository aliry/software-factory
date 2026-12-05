# Changing course: stopping, amending, dropping and pausing

The owner may change their mind while the work goes on. Each change below is theirs, at every autonomy level: it changes what they approved, which is a change of direction (the floor, in [the coordinator skill](../SKILL.md)). Only stopping a run whose work no longer matters is yours too. Bring the change to the owner with what it changes, what it costs in runs and redone work, and how it would be undone, and wait for their yes. Your integration worktree, `~/.factory-worktrees/<project>/integration`, is written `<integration>` here, and every git command there carries `--git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks>`, the worktree's own git folder and the product repo's own hooks folder ([SKILL.md](../SKILL.md)). How each run is started and read is in [runs.md](runs.md), what each brief holds in [briefs.md](briefs.md), and each record's format in [ledger.md](ledger.md).

## A live run

A run whose work is no longer wanted, or that a change makes moot, is stopped with `factory-run --stop <run-id>`, the one way to stop a live run:

```sh
factory-run --stop <run-id>
```

Send it once, then wait for the run's completion notice. Ledger it as `<run-id> stopped: <why>`, then, once it has ended, as `<run-id> abandoned` or `<run-id> replaced by <run-id>`, and close it. [runs.md](runs.md)'s "Stopping a live run" has each step. A run whose work still holds under the change is left to end.

## Amending a design mid-build

When the design must change after its promotion, whether the owner asks or a finding shows it, the amendment is the owner's.

1. **The runs.** Stop each live run the change makes moot, as above. Let the others end.
2. **The revision.** An architect run at `work/<slug>`, so the promoted text is in its clone, with the current version in `proposals/` as its input: the last `design-v<n>: promoted` one in `STATUS.md`. Its brief asks it to "revise" the design, and gives the owner's change in their words, the decisions since, and the budget when there is one. Copy its output to the next version, as `design-v3.md` after a promoted `design-v2.md`, with `design-v3: under review` in `STATUS.md`:

   ```sh
   factory-run architect --brief <brief> --base work/<slug> --work <slug> --input proposals/<slug>/design-v2.md
   cp runs/<run-id>/output/design.md proposals/<slug>/design-v3.md
   ```

3. **The re-review.** The design reviewer re-reviews the changed parts in its scoped mode: its brief says "this is a re-review", and gives the changes under verification in your words, with both versions as its inputs, the promoted one and the revision. Settle what it finds as for a design ([design-phase.md](design-phase.md)). Then the owner approves the amended text, whatever `gates.design` says: the change is theirs.

   ```sh
   factory-run design-reviewer --brief <brief> --base work/<slug> --work <slug> --input proposals/<slug>/design-v2.md --input proposals/<slug>/design-v3.md
   ```

4. **The promotion,** as in design-phase.md's Promotion, steps 2 to 4, on the work branch as it stands: note its head as `<base>`, copy the approved version byte for byte over `<promote.design-dir>/<slug>.md`, and commit it alone, as a new commit with the message `docs: <slug> design, amended`. Then the guard, and the version's own line in `STATUS.md`, `design-v3: promoted <sha7>`. Ledger it, and commit this folder.

   ```sh
   git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> add docs/design/<slug>.md && git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> commit -q -m "docs: <slug> design, amended"
   factory-guard <base>..work/<slug>
   ```

5. **The plan,** amended the same way for the milestones the change touches: an architect run in its plan mode at `work/<slug>`, with the current plan version as its input; `factory-plan check` on the new version before any review reads it; the design reviewer's scoped re-review; the owner's yes; and the promotion over `<promote.plan-dir>/<slug>.md`, committed alone as `docs: <slug> plan, amended`, with its line in `STATUS.md`. `factory-plan check` reads the new version, and `factory-plan task --work`'s drift check reads the promoted copy before the next task's text is taken from it ([milestones.md](milestones.md)): a copy at `<promote.plan-dir>/<slug>.md` that isn't byte for byte the approved version is refused (`plan-drift`):

   ```sh
   factory-plan check proposals/<slug>/plan-v<n>.md
   factory-plan task --work <slug> <n> --out briefs/<milestone>-T<n>-task.md
   ```

6. **From then on,** every later milestone reviewer's brief, the architecture and security reviewers', the verifier's and the final reviewer's, says that the design and the plan were amended at that commit, its full sha, and that the amended text is the source of truth, so an agreed change isn't reported as a departure. A scenario written before the amendment that asks for what it changed is triaged `won't fix`, with the amendment as the reason. Later milestones' scenarios are written from the amended design.

## Dropping a milestone

The owner may drop a milestone of the plan before it is done.

1. **Its runs.** Stop each live run of it, as above.
2. **Its scenario files** move out of `scenarios/` into `scenarios-dropped/`, so the verifier stops running them and the guard stops reading them: it reads only `scenarios/`. Move the existing-behaviour file too, when there is one. Never give a file of `scenarios-dropped/` to a run.

   ```sh
   mkdir -p scenarios-dropped
   mv scenarios/<milestone>.md scenarios-dropped/<milestone>.md
   mv scenarios/<milestone>-existing.md scenarios-dropped/<milestone>-existing.md
   ```

3. **The plan** is amended without it, as above, so its tasks are no longer listed. Its tasks already merged stay on `work/<slug>`: taking their code out is a task of the amended plan, when the owner wants it out.
4. **Its id is never used again.** The next milestone goes on counting after it ([milestones.md](milestones.md)), and its `reviews/<m>/` and its runs stay as they are.
5. **Ledger it** as `<m>: dropped`, with the owner's reason, and commit this folder.

## Stopping a piece of work

Stopping a piece of work before its merge is the owner's call, never yours ([final-and-merge.md](final-and-merge.md)).

1. **No run live.** Stop each live run of the work, as above, and wait for each to end, then ledger it abandoned and close it.
2. **`STATUS.md`:** a `stopped` line, as `stopped: by the owner, 2026-12-04`, and `stopped` for each version still under review, as `plan-v2: stopped` ([ledger.md](ledger.md)).
3. **The ledger:** an entry `<slug>: stopped`, with the owner's reason in the result line. Commit this folder.
4. **The end-of-work message,** as [final-and-merge.md](final-and-merge.md) gives it, with what is on `work/<slug>` in place of what landed: the promoted design and plan, and the tasks merged so far, from the ledger.
5. **The branch stays.** Deleting `work/<slug>`, or any branch that holds unmerged work, is the owner's: list it with the rest of what waits on them.

Delete the check-in with CronDelete once no run is live or limit-stopped, at either `auto-resume` value.

## Pausing

The owner may pause the work, to pick it up in a later session:

- **The runs:** let them end, or, when the owner wants them stopped now, stop them as above. A run stopped for a pause is started again when the work goes on ("Starting a run again" in [runs.md](runs.md)), and ledgered `replaced by` the new run.
- **The ledger:** an entry `<where>: paused`, whose `next:` line says where the work picks up, since the next session resumes from it. Commit this folder.
- **The check-in:** at either `auto-resume` value, it goes once no run is live or limit-stopped: delete it with CronDelete. At `off` it starts no new work.

Then close the session.
