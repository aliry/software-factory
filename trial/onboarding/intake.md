# The onboarding trial's intake

Paste everything below the line into the coordinator's session once onboarding has landed ([runbook.md](runbook.md), step 3). It is the change in your own words. Answer the coordinator's questions as you would for a real project: the words below settle the main points, and the rest is yours to decide on the spot.

---

I'd like to add a `--json` flag to the list command. `notes list --json` prints the notes as a JSON array, one object per note with its number, its text and whether it's done, so a script can read them without parsing the plain lines.

Nothing else changes. `notes list` without the flag prints exactly what it prints today, the count line included, and `add`, `done` and `triage` stay as they are. No new dependencies.

It's a small change: one milestone is plenty.
