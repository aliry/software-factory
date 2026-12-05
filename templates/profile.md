# The owner's profile

Your settings for every project, between the plugin's defaults and each project's own `factory.md`. Setup made this file from the defaults: look it over, and change what doesn't fit how you work. A plugin update never overwrites it.

- `autonomy` is how much the coordinator decides alone, named by the decisions that wait for you: `all-decisions`, `major-decisions` or `autonomous`. The old names `guided` and `balanced` still work until 1.0.
- `sandbox.code-root` is the folder that holds your repos. Workers can't read it, except the product repo they work on, so set it to the folder where your code lives.
- `auto-resume` is whether the factory spends your usage pool while you are away. At both settings a check-in comes every 20 minutes while any run is live or limit-stopped, and watches the runs. With `off`, it may stop a run that went silent or hung and continue it, but it starts no new work without you, and a run a usage limit stopped is reported and restarts only at your go; `on` also restarts such a run after the limit resets, and keeps work in flight moving.
- The `roles.<role>.model` and `.effort` lines are commented out: they show the plugin's defaults, which already apply. Remove the `# ` of a line only to pin that model or effort for every project. A pinned line beats the stages' lines of the defaults, so the `hardening` stage's raise of a role's effort no longer reaches a role whose effort you pin. The defaults: Sonnet builds, Opus writes designs and plans and reviews code, Fable reviews designs, architecture and security, and Opus tests. The model is `sonnet`, `opus`, `fable`, or a full `claude-sonnet-*`, `claude-opus-*` or `claude-fable-*` name, and nothing else: Haiku is refused.

A project's `factory.md` can still set any of these for itself. `factory-config show`, run in a project's folder, prints every value with the layer it came from.

```factory
autonomy: autonomous
sandbox.code-root: ~/repos
auto-resume: off

# The engine every role runs on, unless its own line says otherwise: claude (Claude Code) or copilot (GitHub Copilot CLI).
# engine: claude
# One role on another engine: here the builder on Copilot.
# roles.builder.engine: copilot
# Set it to none for an account without Fable on Claude Code: every role whose model would be Fable then runs on Opus at xhigh, whatever effort it had.
# engines.claude.fable: available
# The same for Copilot: the defaults say none, for the tested seat has no Fable there; set available if yours has it, and add its id below.
# engines.copilot.fable: available
# engines.copilot.models.fable: <id>
# Copilot's ids are the owner's and differ by plan: these are the tested seat's, and only this profile can set them. An account's default model may not be a Claude model, so every run names its model.
# engines.copilot.models.sonnet: claude-sonnet-5.5
# Copilot's id for Opus, of Opus's family.
# engines.copilot.models.opus: claude-opus-5.5

# Examples: remove the "# " of a line to pin it for every project.
# roles.architect.model: opus
# roles.architect.effort: xhigh
# roles.design-checker.model: fable
# roles.design-checker.effort: high
# roles.design-reviewer.model: fable
# roles.design-reviewer.effort: high
# roles.builder.model: sonnet
# roles.builder.effort: high
# roles.task-reviewer.model: opus
# roles.task-reviewer.effort: xhigh
# roles.architecture-reviewer.model: fable
# roles.architecture-reviewer.effort: high
# roles.security-reviewer.model: fable
# roles.security-reviewer.effort: high
# roles.scenario-writer.model: opus
# roles.scenario-writer.effort: medium
# roles.verifier.model: opus
# roles.verifier.effort: medium
# roles.stand-in-builder.model: sonnet
# roles.stand-in-builder.effort: high
# roles.final-reviewer.model: opus
# roles.final-reviewer.effort: xhigh
# roles.board-product.model: opus
# roles.board-product.effort: xhigh
# roles.board-architecture.model: fable
# roles.board-architecture.effort: xhigh
# roles.board-risk.model: fable
# roles.board-risk.effort: xhigh
```
