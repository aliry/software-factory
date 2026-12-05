# {{project}}: this factory's line

This file says how the factory for {{project}} works: its roles, each role's model and effort, its checks, its gates and its stage. Its settings sit in the fenced `factory` block below, as `key: value` lines with dotted keys, and they apply over the plugin's defaults and the owner's profile. `factory-config show` prints every value with the layer it came from, and `factory-config check` reports what is wrong.

The coordinator fills this in with the owner after the intake, starting from the nearest shape. Every change to it is recorded in `factory-changes.md`, with why.

```factory
project: {{project}}
repo: {{repo}}
stage: building
shape: unset
```
