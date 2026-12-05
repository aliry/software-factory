# Contributing

Thanks for your interest. For anything large, a new role, a new engine, a change to the sandbox or the runner, or a new tool, open an issue first, so we can agree on the approach before you write it.

## Before you open a pull request

```sh
npm ci
npm test
npm run typecheck
```

Both must pass. The tests use temp folders, a temp `HOME` and the stand-ins `claude` and `copilot`: they never run the real ones, and never touch your `~/.claude`, `~/.copilot`, `~/factories`, `~/.factory-worktrees` or `~/.config`. Keep it that way in any test you add. The sandbox tests run only on macOS.

## Conventions

- **TypeScript, run directly.** Strict ESM, run by Node's type stripping, with no build step. Use erasable syntax only (no `enum`, `namespace` or parameter properties). End relative imports in `.ts`, and write type-only imports as `import type`.
- **No `any`.**
- **No runtime dependencies.** Dev dependencies are pinned to exact versions.
- **Each tool parses its flags with `util.parseArgs`** (`strict: true`, `allowPositionals: true`). A usage error prints the usage and exits 64. The README's usage lines must match the code, and a test checks that.
- **`bin/` holds POSIX sh shims** that run the TypeScript entry point. The exceptions are `bin/factory-briefing` and `bin/factory-gate`, which are bash 3.2.
- **Logs and records carry ids, codes, counts and durations only,** never the content of briefs, reports or scenarios.
- **Fixtures are synthetic.** No real personal data in the repo, tests or logs.
- **Docs use they/them** for people.
- **The guard grows only from evidence:** no new guard pattern or hidden phrase without a trial finding of a leak that it would have caught.
- **A template format change ships with its migration.** A change to a template whose format a tool or the skill reads ships with a migration step for the workspace copies, under `src/upgrade/migrations/`, and so takes at least a minor release. A test compares each template with the last release's, to catch a missing one.

## Making a release

Every install is a release: an installed copy updates only when the version changes, so a build anyone installs, a trial build included, gets a version of its own. Versions are `MAJOR.MINOR.PATCH`. While the plugin is 0.x, a minor release carries any migration, or a breaking change: a setting, flag, exit code or refusal code that the coordinator skill or the owner uses is removed or renamed, a workspace file the tools read changes its format, or what lands in the product repo changes. A patch release is a fix with none of those. From 1.0, the same changes take a major release.

1. **Pick the version** by the rule above. If a migration has been added under `src/upgrade/migrations/` since the last tag, it is at least a minor release.
2. **Set it in the four files:** `npm version <v> --no-git-tag-version` for `package.json` and `package-lock.json`, and the `version` of `.claude-plugin/plugin.json` and of the plugin entry of `.claude-plugin/marketplace.json` by hand. `test/plugin.test.ts` holds all five fields equal, so it catches a miss.
3. **Rename `## Unreleased`** in [CHANGELOG.md](CHANGELOG.md) to `## <v> (<date>)`, and start the README's Status section with `Version <v>.`. When the release has migrations, its changelog entry starts with an **Upgrade** line: what the upgrade does, and every default that now checks less.
4. **Run `npm test` and `npm run typecheck`.**
5. **Commit `release: <v>`, then run `claude plugin tag .`** It needs a clean tree, with no untracked file outside `.gitignore`, and the two manifests agreeing, and makes the annotated local tag `software-factory--v<v>` at that commit. It pushes nothing. Never pass `--push` or `--force`.
6. **Pushing** the commit or the tag, and any publication, is the owner's.

If your change relies on how Claude Code or the Copilot CLI behaves, check it against that engine's part of [docs/verified-cli.md](docs/verified-cli.md), and say in the pull request which section it relies on. A new engine is a module of its own in `src/engines/`, with its own probes and its own part of that file, and its own stand-in for the tests, as the stand-in `copilot` is Copilot's: open an issue first.
