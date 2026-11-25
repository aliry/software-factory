# Contributing

Thanks for your interest. For anything large, a new role, a change to the sandbox or the runner, or a new tool, open an issue first, so we can agree on the approach before you write it.

## Before you open a pull request

```sh
npm ci
npm test
npm run typecheck
```

Both must pass. The tests use temp folders, a temp `HOME` and a stand-in `claude`: they never run the real one, and never touch your `~/.claude`, `~/factories`, `~/.factory-worktrees` or `~/.config`. Keep it that way in any test you add. The sandbox tests run only on macOS.

## Conventions

- **TypeScript, run directly.** Strict ESM, run by Node's type stripping, with no build step. Use erasable syntax only (no `enum`, `namespace` or parameter properties). End relative imports in `.ts`, and write type-only imports as `import type`.
- **No `any`.**
- **No runtime dependencies.** Dev dependencies are pinned to exact versions.
- **Each tool parses its flags with `util.parseArgs`** (`strict: true`, `allowPositionals: true`). A usage error prints the usage and exits 64. The README's usage lines must match the code, and a test checks that.
- **`bin/` holds POSIX sh shims** that run the TypeScript entry point. The exception is `bin/factory-briefing`, which is bash 3.2.
- **Logs and records carry ids, codes, counts and durations only,** never the content of briefs, reports or scenarios.
- **Fixtures are synthetic.** No real personal data in the repo, tests or logs.
- **Docs use they/them** for people.

## Making a release

1. Bump `version` in both `.claude-plugin/plugin.json` and the plugin entry of `.claude-plugin/marketplace.json`. A test keeps the two equal, and installed copies update only when the version changes.
2. Add an entry for the new version at the top of [CHANGELOG.md](CHANGELOG.md).
3. Run the tests and the typecheck.

If your change relies on how Claude Code behaves, check it against [docs/verified-cli.md](docs/verified-cli.md), and say in the pull request which section it relies on.
