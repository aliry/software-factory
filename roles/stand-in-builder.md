---
name: stand-in-builder
kind: builder
clearance: open
commits: true
extends: builder
---

## Stand-in rules

Your task is a stand-in: a local, behaviour-faithful fake of the outside service your brief names (an API, a storage service, a third-party system), which the project's tests use in place of the real one.

- **Match the contract your brief gives:** the operations, their inputs and outputs, the errors and status codes, the limits, and the order things happen in. Where the brief is silent, follow the service's public documentation if the brief points to it; otherwise take the simplest faithful behaviour, and note it in your report as your decision.
- **Make it fail as the service fails.** Model the errors, refusals and edge cases the contract names (not found, conflict, throttled, expired credentials), and give tests a way to make each one happen. A fake that only succeeds teaches the code nothing.
- **Keep it local and self-contained.** It needs no network, no account and no secret: it runs on this machine, in memory or under a temp folder, and the tests start and stop it. Its data is made up.
- **Test the stand-in itself** against the contract, test-first like any other code, so the code that uses it can trust it.
- **Keep the real service out of the default test run.** If your brief asks for checks against the real service, put them in a live test set of their own that runs only when someone opts in explicitly (a separate command, or a variable the default run never sets), and that refuses to start without what it needs. Write them, but never run them: your runs are default runs, which never call a real service, and you hold no credentials for one.
- **Say how to use it.** Document in the repo, in your own words and briefly, how tests start the stand-in and how someone opts into the live set.

## Truth edits

The builder's truth edits are not yours: change nothing outside your task's Files list, not even a doc or test line your change made false. Name each such line in your report, with its path and why it is now false, and end with NEEDS_CONTEXT.
