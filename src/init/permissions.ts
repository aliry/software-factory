import { FactoryError } from "../lib/errors.ts";
import { shellWord } from "../lib/shell.ts";

/** The factory's tools the coordinator runs with no prompt: `factory-upgrade` only as a dry run (spec 3.6). */
const TOOLS = [
  "factory-run",
  "factory-config",
  "factory-guard",
  "factory-metrics",
  "factory-briefing",
  "factory-plan",
  "factory-upgrade --dry-run",
];
/** git in the workspace, the coordinator's own folder. */
const GIT_HERE = ["add", "commit", "status", "rev-parse"];
/**
 * git in the integration worktree. `switch -c` only: `-c`, `-C` and `--orphan` exclude each other,
 * so it can't reset a branch, where a bare `switch` could (`-C`), or take the owner's branch
 * (`--ignore-other-worktrees`).
 */
const GIT_INTEGRATION = ["switch -c", "merge", "add", "commit", "rev-parse", "merge-base"];
/** git in the owner's main checkout: reads, and the landing's fast-forward. */
const GIT_REPO = ["status --porcelain", "merge-base", "merge --ff-only", "branch --list", "ls-files"];
/** Reads, and the folders a promotion makes (ruling S2). */
const FILES = ["wc", "grep", "tail", "cat", "diff", "ls", "mkdir -p"];

/**
 * The allow rules of the coordinator's commands (spec 8.2, R62, rulings S1, S3, S4), in order: each
 * prefix as `Bash(<prefix>:*)`, then the exact rules, each matching only its own command (verified
 * Q18): leaving the integration worktree's branch, the main checkout's branch name, and the `rm`
 * that ends a scope window (spec 13.3, PF5). The paths are absolute, written by `shellWord`, as the
 * coordinator types them: a rule matches the start of a command's text, so `git -C <repo>` matches
 * only that path written that way.
 *
 * No prefix takes trailing arguments that write a file outside the workspace, run a program other
 * than the repo's own hooks, force-delete or reset a branch, or move the owner's HEAD: so `git log`,
 * `diff`, `show` (`--output`), `grep` (`-O`), `branch -d` (`-f`), `worktree add` (`-B`, any path),
 * `symbolic-ref` (writes HEAD) and `cp` (any destination) have no prefix rule, and ask. So does a
 * push, and anything else no rule covers.
 */
export function coordinatorRules(p: { workspace: string; repo: string; integration: string }): string[] {
  const i = shellWord(p.integration);
  const r = shellWord(p.repo);
  const prefixes = [
    ...TOOLS,
    ...GIT_HERE.map((c) => `git ${c}`),
    ...GIT_INTEGRATION.map((c) => `git -C ${i} ${c}`),
    ...GIT_REPO.map((c) => `git -C ${r} ${c}`),
    ...FILES,
  ];
  const exact = [
    `git -C ${i} switch --detach`,
    `git -C ${r} symbolic-ref --short HEAD`,
    `rm ${shellWord(`${p.workspace}/autonomy-window`)}`,
  ];
  return [...prefixes.map((x) => `Bash(${x}:*)`), ...exact.map((x) => `Bash(${x})`)];
}

/**
 * Whether `rule` lets `command` through: `Bash(<p>:*)` covers `<p>` and any command that starts with
 * `<p>` and a space, and `Bash(<c>)` covers `<c>` alone (verified Q18). Claude Code matches each part
 * of a compound command on its own, so `command` is one simple command.
 */
export function ruleCovers(rule: string, command: string): boolean {
  const body = /^Bash\((.*)\)$/s.exec(rule)?.[1];
  if (body === undefined) return false;
  if (!body.endsWith(":*")) return command === body;
  const prefix = body.slice(0, -2);
  return command === prefix || command.startsWith(`${prefix} `);
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function unreadable(why: string): FactoryError {
  return new FactoryError(
    "settings-unreadable",
    `the workspace's .claude/settings.json ${why}; mend it by hand, then run again`,
    65,
  );
}

/** `list` as a list of strings, or a refusal naming `key`; an absent list is empty. */
function stringList(list: unknown, key: string): string[] {
  const value = list === undefined ? [] : list;
  if (!Array.isArray(value) || !value.every((a): a is string => typeof a === "string")) {
    throw unreadable(`has a permissions.${key} that isn't a list of strings`);
  }
  return value;
}

/** `have` followed by each of `add` it doesn't hold yet, once, in `add`'s order. */
function appendMissing(have: readonly string[], add: readonly string[]): string[] {
  return [...have, ...add.filter((x, k) => !have.includes(x) && add.indexOf(x) === k)];
}

/**
 * `existing` settings (a JSON text, or the value parsed from one) with `rules` merged in (R63): every
 * entry already there stays, the owner's own approvals and choices among them, and each rule missing
 * from `permissions.allow` is appended once, in `rules`' order; `directories` are merged into
 * `permissions.additionalDirectories` the same way. `permissions.defaultMode` becomes `acceptEdits`
 * only when the key is absent. `changed` is whether anything was added; `existing` is never changed.
 * Refuses `settings-unreadable` (65) for text that isn't JSON, a value that isn't an object, a
 * `permissions` that isn't an object, an `allow` or `additionalDirectories` that isn't a list of
 * strings, or a `defaultMode` that isn't a string.
 */
export function mergeSettings(
  existing: unknown,
  rules: readonly string[],
  directories: readonly string[] = [],
): { settings: Record<string, unknown>; changed: boolean } {
  let value = existing;
  if (typeof existing === "string") {
    try {
      value = JSON.parse(existing);
    } catch {
      throw unreadable("isn't JSON");
    }
  }
  if (!isRecord(value)) throw unreadable("isn't a JSON object");
  const permissions = value.permissions === undefined ? {} : value.permissions;
  if (!isRecord(permissions)) throw unreadable("has a permissions that isn't an object");
  const allow = stringList(permissions.allow, "allow");
  const dirs = stringList(permissions.additionalDirectories, "additionalDirectories");
  if (permissions.defaultMode !== undefined && typeof permissions.defaultMode !== "string") {
    throw unreadable("has a permissions.defaultMode that isn't a mode's name");
  }
  const mergedAllow = appendMissing(allow, rules);
  const mergedDirs = appendMissing(dirs, directories);
  const merged: Record<string, unknown> = { ...permissions, allow: mergedAllow };
  if (permissions.additionalDirectories !== undefined || mergedDirs.length > 0) {
    merged.additionalDirectories = mergedDirs;
  }
  const needsMode = permissions.defaultMode === undefined;
  if (needsMode) merged.defaultMode = "acceptEdits";
  const added = mergedAllow.length > allow.length || mergedDirs.length > dirs.length;
  return { settings: { ...value, permissions: merged }, changed: added || needsMode };
}
