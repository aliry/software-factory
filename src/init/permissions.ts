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
const GIT_HERE = ["add", "commit", "status", "log", "diff", "show", "rev-parse", "grep"];
/** git in the integration worktree. */
const GIT_INTEGRATION = [
  "switch",
  "merge",
  "add",
  "commit",
  "rev-parse",
  "grep",
  "show",
  "diff",
  "log",
  "merge-base",
  "branch -d",
];
/** git in the owner's main checkout: reads, the worktree, and the landing's fast-forward and branch delete. */
const GIT_REPO = [
  "worktree add",
  "symbolic-ref",
  "status --porcelain",
  "merge-base",
  "merge --ff-only",
  "branch -d",
  "branch --list",
  "log",
  "diff",
  "ls-files",
];
/** Reads, and the copies a promotion makes. */
const FILES = ["wc", "grep", "tail", "cat", "diff", "ls", "mkdir -p", "cp proposals/", "cp runs/"];

/**
 * The allow rules of the coordinator's commands (spec 8.2, R62), in order, each `Bash(<prefix>:*)`,
 * then one exact rule, the `rm` that ends a scope window (spec 13.3, PF5). The paths are absolute,
 * written by `shellWord`, as the coordinator types them: a rule matches the start of a command's
 * text, so `git -C <repo>` matches only that path written that way. What no rule covers asks: a push
 * above all (verified Q18).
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
  return [...prefixes.map((x) => `Bash(${x}:*)`), `Bash(rm ${shellWord(`${p.workspace}/autonomy-window`)})`];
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

/**
 * `existing` settings (a JSON text, or the value parsed from one) with `rules` merged in (R63): every
 * entry already there stays, the owner's own approvals and choices among them, and each rule missing
 * from `permissions.allow` is appended once, in `rules`' order. `permissions.defaultMode` becomes
 * `acceptEdits` only when the key is absent. `changed` is whether anything was added; `existing` is
 * never changed. Refuses `settings-unreadable` (65) for text that isn't JSON, a value that isn't an
 * object, a `permissions` that isn't an object, an `allow` that isn't a list of strings, or a
 * `defaultMode` that isn't a string.
 */
export function mergeSettings(
  existing: unknown,
  rules: readonly string[],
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
  const allow = permissions.allow === undefined ? [] : permissions.allow;
  if (!Array.isArray(allow) || !allow.every((a) => typeof a === "string")) {
    throw unreadable("has a permissions.allow that isn't a list of rules");
  }
  if (permissions.defaultMode !== undefined && typeof permissions.defaultMode !== "string") {
    throw unreadable("has a permissions.defaultMode that isn't a mode's name");
  }
  const missing = rules.filter((rule, k) => !allow.includes(rule) && rules.indexOf(rule) === k);
  const needsMode = permissions.defaultMode === undefined;
  const merged: Record<string, unknown> = { ...permissions, allow: [...allow, ...missing] };
  if (needsMode) merged.defaultMode = "acceptEdits";
  return { settings: { ...value, permissions: merged }, changed: missing.length > 0 || needsMode };
}
