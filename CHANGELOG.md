# Changelog

## 0.1.0 (2026-11-24)

The first release.

- A coordinator skill that runs a project from intake to merge, and a setup command, `/software-factory:factory-setup`.
- Sandboxed worker runs, one per role, in private clones, with their own Claude login (`factory-run`).
- Hidden acceptance scenarios, a verifier, and a leak guard (`factory-guard`).
- Layered settings with adjustable autonomy (`factory-config`), run metrics (`factory-metrics`), and a start-up briefing (`factory-briefing`).
- Built and reviewed, but not yet proven in a full real trial.
