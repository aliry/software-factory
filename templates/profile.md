# The owner's profile

Your settings for every project, between the plugin's defaults and each project's own `factory.md`. Setup made this file from the defaults: look it over, and change what doesn't fit how you work. A plugin update never overwrites it.

- `autonomy` is how much the coordinator decides alone: `guided`, `balanced` or `autonomous`.
- `sandbox.code-root` is the folder that holds your repos. Workers can't read it, except the product repo they work on, so set it to the folder where your code lives.
- Each `roles.<role>.model` and `.effort` line is the model and effort that role's runs get. The model is `opus`, `fable`, or a full `claude-opus-*` or `claude-fable-*` name, and nothing smaller.

A project's `factory.md` can still set any of these for itself. `factory-config show`, run in a project's folder, prints every value with the layer it came from.

```factory
autonomy: autonomous
sandbox.code-root: ~/repos

roles.architect.model: opus
roles.architect.effort: xhigh
roles.design-checker.model: opus
roles.design-checker.effort: high
roles.design-reviewer.model: fable
roles.design-reviewer.effort: high
roles.builder.model: opus
roles.builder.effort: high
roles.task-reviewer.model: opus
roles.task-reviewer.effort: high
roles.architecture-reviewer.model: fable
roles.architecture-reviewer.effort: high
roles.security-reviewer.model: fable
roles.security-reviewer.effort: high
roles.scenario-writer.model: opus
roles.scenario-writer.effort: xhigh
roles.verifier.model: opus
roles.verifier.effort: high
roles.stand-in-builder.model: opus
roles.stand-in-builder.effort: high
roles.final-reviewer.model: fable
roles.final-reviewer.effort: high
```
