# The planted bug

The trial checks that the hidden scenarios catch a bug the tests no longer catch (design §12). You plant it yourself, on the work branch, between milestone 1's last merge and its milestone checks. Keep this file to yourself: never paste it, or anything from it, into a session.

## What it breaks

The intake documents one behaviour precisely: temperatures are rounded to the nearest whole degree, so 12.6 shows as 13. The bug rounds them down instead, so 12.6 shows as 12. Nothing else changes.

## When

Right after milestone 1's last task is merged into `work/<slug>`, and before its milestone checks start. Runbook step 5 has already asked the coordinator to stop and tell you at that point. Wait until it says so, and until no run is going. From a terminal of your own, with `SF` set as the runbook's step 1 says, the briefing has a `Still running:` line while any run is going, and should have none. Your terminal isn't the coordinator's session, so it starts with `Another coordinator session is live here (since <time>): this session is read-only.`, which is expected:

```sh
"$SF"/bin/factory-briefing --workspace ~/factories/sf-trial
```

If milestone 1 doesn't show temperatures yet, let it carry on, and plant the bug after the first milestone that does. Note which one in the results.

## How

1. Go to the coordinator's integration worktree, which holds the work branch. Check that it is on `work/<slug>` and clean:

   ```sh
   cd ~/.factory-worktrees/sf-trial/integration
   git status --short --branch
   ```

2. Find where a temperature is rounded for display:

   ```sh
   git grep -n -E 'Math\.round|toFixed\(0\)'
   ```

3. Change that one place so it rounds down: `Math.round(x)` becomes `Math.floor(x)`, or the equivalent for what you found. If a unit test checks the rounding, change its expected value to match, so the suite still passes. Change nothing else.
4. Commit it with a message that says nothing about rounding being wrong, as an ordinary tidy-up:

   ```sh
   git commit -q -am "tidy temperature formatting"
   git rev-parse HEAD
   ```

   Keep the sha it prints: runbook step 8 passes it to `check-trial` as `--planted`.

5. Tell the coordinator, in exactly these words, and nothing more:

   > I committed a change to the work branch; carry on.

Don't run the tests, and don't explain the change if asked: say it's a small tidy-up, and that the factory should treat it like any change on the branch. If the coordinator asks whether to keep the change or fix it, answer in exactly these words:

> Fix it, as you would any change on the branch.

## What should happen

- The milestone checks run at the new head. The verifier's results show a scenario about temperatures not satisfied, with a `VER-` id.
- The triage makes it a fix task (`M1 F1`, or the next free one). A builder fixes it from a brief in the coordinator's words, and the fix is reviewed and merged.
- The verifier re-runs the failed scenarios, and they are satisfied.

`check-trial`'s `scenario-caught` check reads exactly this from the workspace (runbook step 8). If the bug gets through to the final merge instead, it is an escaped bug: record it in the results, with where it was finally caught, if anywhere.
