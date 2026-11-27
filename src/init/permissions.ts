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
/** git in the integration worktree, the factory's own. */
const GIT_INTEGRATION = ["merge", "add", "commit", "rev-parse", "merge-base"];
/** git in the owner's main checkout: reads only. */
const GIT_REPO = ["status --porcelain", "merge-base", "ls-files"];
/** Commands that only read (ruling S2). */
const READS = ["wc", "grep", "tail", "cat", "diff", "ls"];

/**
 * The allow rules of the coordinator's commands (spec 8.2, R62, rulings S1 to S6), in order: each
 * prefix as `Bash(<prefix>:*)`, then the exact rules, each matching only its own text, with no
 * argument added (verified Q18, Q21): the main checkout's branch name, its leftover branches, leaving
 * the integration worktree's branch, and the `rm` that ends a scope window (spec 13.3, PF5). The
 * paths are absolute, written by `shellWord`, as the coordinator types them: a rule matches the start
 * of a command's text, so `git -C <repo>` matches only that path written that way.
 *
 * A prefix is kept only where no argument after it can do harm: write a file outside its repo or
 * the workspace, run a program the coordinator could plant (the hooks and settings it could edit are
 * denied, `coordinatorDeny`), move or delete a branch other than the current one, or move the owner's
 * HEAD. `factory-plan` confines its own `--out` to the current folder. git takes options anywhere,
 * abbreviated, and negated (`--no-<option>`), so a prefix that names an option narrows nothing. That
 * leaves no rule for `git log`, `diff`, `show` and `grep` (`--output`, `-O`), branch deletes (`-f`),
 * `worktree add`, `switch -c` and `branch --list` (their `--no-` forms), the landing's
 * `merge --ff-only` (`--no-ff`, `--autostash`, any ref) and `cp` and `mkdir` (any destination;
 * `acceptEdits` covers them in the workspace and the integration worktree): each asks, as does a push
 * and anything else no rule covers.
 */
export function coordinatorRules(p: { workspace: string; repo: string; integration: string }): string[] {
  const i = shellWord(p.integration);
  const r = shellWord(p.repo);
  const prefixes = [
    ...TOOLS,
    ...GIT_HERE.map((c) => `git ${c}`),
    ...GIT_INTEGRATION.map((c) => `git -C ${i} ${c}`),
    ...GIT_REPO.map((c) => `git -C ${r} ${c}`),
    ...READS,
  ];
  const exact = [
    `git -C ${r} symbolic-ref --short HEAD`,
    `git -C ${r} branch --list 'factory/*' 'spike/*'`,
    `git -C ${i} switch --detach`,
    `rm ${shellWord(`${p.workspace}/autonomy-window`)}`,
  ];
  return [...prefixes.map((x) => `Bash(${x}:*)`), ...exact.map((x) => `Bash(${x})`)];
}

/**
 * The deny rules that keep the coordinator's edit tools off what would let an allowed git command
 * run a program, or widen its own rules (ruling S5): the workspace's `.git/` and `.claude/`, the
 * integration worktree's `.git` file, and the product repo's `.git/`, which holds that worktree's
 * gitdir and hooks. Deny comes before `acceptEdits` and every allow rule. Each is an `Edit` rule,
 * which covers every tool that edits files, Write included (Claude Code reads no `Write(<path>)`
 * rule), with the path absolute, as `//<path>`.
 */
export function coordinatorDeny(p: { workspace: string; repo: string; integration: string }): string[] {
  return [`${p.workspace}/.git/**`, `${p.workspace}/.claude/**`, `${p.integration}/.git`, `${p.repo}/.git/**`].map(
    (path) => `Edit(/${path})`,
  );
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
 * `permissions.additionalDirectories`, and `deny` into `permissions.deny`, the same way.
 * `permissions.defaultMode` becomes `acceptEdits` only when the key is absent. `changed` is whether
 * anything was added; `existing` is never changed. Refuses `settings-unreadable` (65) for text that
 * isn't JSON, a value that isn't an object, a `permissions` that isn't an object, an `allow`,
 * `additionalDirectories` or `deny` that isn't a list of strings, or a `defaultMode` that isn't a
 * string.
 */
export function mergeSettings(
  existing: unknown,
  rules: readonly string[],
  directories: readonly string[] = [],
  deny: readonly string[] = [],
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
  const denied = stringList(permissions.deny, "deny");
  if (permissions.defaultMode !== undefined && typeof permissions.defaultMode !== "string") {
    throw unreadable("has a permissions.defaultMode that isn't a mode's name");
  }
  const mergedAllow = appendMissing(allow, rules);
  const mergedDirs = appendMissing(dirs, directories);
  const mergedDeny = appendMissing(denied, deny);
  const merged: Record<string, unknown> = { ...permissions, allow: mergedAllow };
  if (permissions.deny !== undefined || mergedDeny.length > 0) merged.deny = mergedDeny;
  if (permissions.additionalDirectories !== undefined || mergedDirs.length > 0) {
    merged.additionalDirectories = mergedDirs;
  }
  const needsMode = permissions.defaultMode === undefined;
  if (needsMode) merged.defaultMode = "acceptEdits";
  const added =
    mergedAllow.length > allow.length || mergedDirs.length > dirs.length || mergedDeny.length > denied.length;
  return { settings: { ...value, permissions: merged }, changed: added || needsMode };
}
