import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { shellWord } from "../lib/shell.ts";
import { ownerGitEnv } from "../run/clone.ts";

/** The factory's tools the coordinator runs with no prompt: `factory-upgrade` only as a dry run (spec 3.6). */
const TOOLS = [
  "factory-run",
  "factory-config",
  "factory-guard",
  "factory-metrics",
  "factory-briefing",
  "factory-plan",
  "factory-tally",
  "factory-branch",
  "factory-land",
  "factory-push",
  "factory-deploy",
  "factory-upgrade --dry-run",
];
/** git in the workspace, the coordinator's own folder, each with the workspace's hooks pinned. */
const GIT_WORKSPACE = ["add", "commit", "status", "rev-parse"];
/** git in the integration worktree, the factory's own, each with the product repo's hooks pinned. */
const GIT_INTEGRATION = ["merge", "add", "commit", "rev-parse", "merge-base"];
/** git in the owner's main checkout: reads only. */
const GIT_REPO = ["status --porcelain", "merge-base", "ls-files"];
/** Commands that only read (ruling S2). */
const READS = ["wc", "grep", "tail", "cat", "diff", "ls"];

/**
 * The paths the coordinator's rules name, all absolute and real. `hooks` is the product repo's own
 * hooks folder (`repoHooks`), `<repo>/.git/hooks` when left out.
 */
export interface CoordinatorPaths {
  workspace: string;
  repo: string;
  integration: string;
  hooks?: string;
}

function hooksOf(p: CoordinatorPaths): string {
  return p.hooks ?? join(p.repo, ".git", "hooks");
}

/** `git -C <repo> -c core.hooksPath=<hooks>`, each path written by `shellWord`, the pin as one word. */
function pinnedGit(repo: string, hooks: string): string {
  return `git -C ${shellWord(repo)} -c ${shellWord(`core.hooksPath=${hooks}`)}`;
}

/**
 * The product repo's own hooks folder, as git finds it for every worktree: `<repo>/.git/hooks`
 * while `.git` is a folder, or isn't there yet; else `hooks` in the real path of its common git
 * folder (`git rev-parse --git-common-dir`), so the owner's hooks still run. Throws `git-failed` (70)
 * when git can't say.
 */
export function repoHooks(repo: string, env: NodeJS.ProcessEnv = process.env): string {
  const dotGit = lstatSync(join(repo, ".git"), { throwIfNoEntry: false });
  if (dotGit === undefined || dotGit.isDirectory()) return join(repo, ".git", "hooks");
  const args = ["--no-optional-locks", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"];
  const r = spawnSync("git", args, { env: ownerGitEnv(env), encoding: "utf8" });
  const common = r.status === 0 ? r.stdout.trim() : "";
  if (common === "") throw new FactoryError("git-failed", `git can't name ${repo}'s common git folder`, 70);
  return join(realpathSync(common), "hooks");
}

/**
 * The allow rules of the coordinator's commands (spec 8.2, R62, rulings S1 to S10), in order: each
 * prefix as `Bash(<prefix>:*)`, then the exact rules, each matching only its own text, with no
 * argument added (verified Q18, Q21): the main checkout's branch name, its leftover branches, leaving
 * the integration worktree's branch, and the `rm` that ends a scope window (spec 13.3, PF5). The
 * paths are absolute, written by `shellWord`, as the coordinator types them: a rule matches the start
 * of a command's text, so `git -C <repo>` matches only that path written that way.
 *
 * A prefix is kept only where no argument after it can do harm: write a file outside its repo or
 * the workspace, run a program the coordinator could plant, move or delete a branch other than the
 * current one, or move the owner's HEAD. Every git rule names its repo by an absolute `-C` (S9, S10),
 * so none follows the session's folder: after a `cd`, or with a nested repo or a bare repo's files
 * in the workspace, git still reads only the workspace's, the integration worktree's or the main
 * checkout's own config. Every workspace and integration rule carries `-c core.hooksPath=<hooks>`,
 * that repo's own hooks folder, which the edit tools are denied (`coordinatorDeny`): a hooks path that
 * a config points into the work tree (the repo's, or a relative one in the owner's global config)
 * never runs there, and git passes the pin on to the git it starts in a nested repo (`status`,
 * `add -A`, `commit -a`). A `-c` after the subcommand isn't git's: `commit -c` reuses a message, and
 * the others fail on it. The other programs git runs, `core.fsmonitor` and filter, diff and merge
 * drivers, come only from config: the repo's own, which the edit tools are denied, the owner's, or a
 * nested repo's, reached through a path named `.git`, which they are denied too. The main checkout's
 * rules only read, and its work tree and config are the owner's, outside the folders the coordinator
 * edits. `factory-plan` writes only into the workspace's `briefs/`, and `factory-tally` only into a
 * decision's `tally.md` under its `reviews/decisions/`, never a `.git` or `.claude` folder, a link or
 * a pipe. `factory-branch` takes one slug and runs one git command it builds itself, `switch -c
 * work/<slug>` from the main branch in the integration worktree, with the repo's hooks pinned.
 * `factory-land` takes one slug too, and, once no run is live, the main checkout is on the main
 * branch with nothing uncommitted and the guard finds nothing in what would land, runs one git
 * command it builds itself, `merge --ff-only --no-autostash` of the commit of `work/<slug>` the
 * guard scanned, by its sha, in the main checkout, with the repo's hooks pinned. `factory-push`
 * takes no argument but `--workspace`, and, once `gates.merge` is `coordinator`, no run is live and
 * the main checkout is on the main branch with nothing uncommitted, runs one git command it builds
 * itself, `push --no-force-with-lease --no-follow-tags` of the main branch's commit alone to the one
 * remote `push.remote` names, with the repo's hooks pinned, no terminal and a time limit, and only
 * while every URL git would push to (`remote get-url --push --all`, rewrite rules applied) is on the
 * owner's profile's `push.private-remotes`, holds no credential, and, with `gh` on the PATH, GitHub
 * says a GitHub one is private. The pins are written once, in `src/lib/pinned-git.ts`.
 * `factory-deploy` takes no argument but `--workspace` too, and, on the same conditions as
 * `factory-push`, runs with `/bin/sh -c` each line of the first `sh` block under `## Local deploy`
 * in the `CLAUDE.md` of the main branch's commit, read from git's objects, never the work tree, and
 * only while `<project>:<sha256 of the block's text>` is on the owner's profile's
 * `deploy.local.approved`: the owner approved exactly those lines, and nothing typed reaches them.
 * `factory-run`, `factory-guard`, `factory-branch`, `factory-land`, `factory-push` and
 * `factory-deploy` act only in a workspace `factory-init` made, and run git only in the repo it
 * recorded in its `.git/config`, at that recorded path, never one `factory.md`, the coordinator's to
 * edit, names instead (`src/config/repo-record.ts`, rulings S11 to S13); `sandbox.writable`,
 * `push.private-remotes` and `deploy.local.approved` count only from the owner's profile (S14).
 *
 * git takes options anywhere, abbreviated, and negated (`--no-<option>`), so a prefix that names an
 * option narrows nothing. That leaves no rule for `git log`, `diff`, `show` and `grep` (`--output`,
 * `-O`), branch deletes (`-f`), `worktree add`, `switch -c` and `branch --list` (their `--no-`
 * forms; `factory-branch` makes a work branch instead), the landing's `merge --ff-only` (`--no-ff`,
 * `--autostash`, any ref; `factory-land` lands instead), a git command in the session's folder or
 * without its pinned hooks path, and `cp` and `mkdir` (any destination; `acceptEdits` covers them in
 * the workspace and the integration worktree): each asks, as does a `git push` (`factory-push`
 * pushes instead) and anything else no rule covers.
 */
export function coordinatorRules(p: CoordinatorPaths): string[] {
  const w = pinnedGit(p.workspace, join(p.workspace, ".git", "hooks"));
  const i = pinnedGit(p.integration, hooksOf(p));
  const r = `git -C ${shellWord(p.repo)}`;
  const prefixes = [
    ...TOOLS,
    ...GIT_WORKSPACE.map((c) => `${w} ${c}`),
    ...GIT_INTEGRATION.map((c) => `${i} ${c}`),
    ...GIT_REPO.map((c) => `${r} ${c}`),
    ...READS,
  ];
  const exact = [
    `${r} symbolic-ref --short HEAD`,
    `${r} branch --list 'factory/*' 'spike/*'`,
    `${i} switch --detach`,
    `rm ${shellWord(`${p.workspace}/autonomy-window`)}`,
  ];
  return [...prefixes.map((x) => `Bash(${x}:*)`), ...exact.map((x) => `Bash(${x})`)];
}

/**
 * The deny rules that keep the coordinator's edit tools off what would let an allowed git command
 * run a program, or widen its own rules (rulings S5, S8, S11): the workspace's `.git/`, whose config
 * also records the product repo every tool checks (`checkRecordedRepo`), its `.claude/`, and its
 * `runs/`, the runner's records, which the coordinator only reads, and closes and stops through
 * `factory-run` (a pid there is one `--stop` signals); the integration worktree's `.git`, a file or a
 * folder; in either, any `.git` file or folder nested deeper, since a nested repo in the index makes
 * `status`, `add -A` and `commit -a` run git in it, with its own config's programs; the product
 * repo's `.git/`, which holds that worktree's gitdir, the shared config and the hooks; and the hooks
 * folder itself when it lies elsewhere. Deny comes before `acceptEdits` and every allow rule. Each
 * is an `Edit` rule, which covers every tool that edits files, Write included (Claude Code reads no
 * `Write(<path>)` rule), and `cp`, `mv`, `tee` and `>` into it (verified Q22), with the path
 * absolute, as `//<path>`.
 */
export function coordinatorDeny(p: CoordinatorPaths): string[] {
  const hooks = hooksOf(p);
  const paths = [
    `${p.workspace}/.git/**`,
    `${p.workspace}/**/.git`,
    `${p.workspace}/**/.git/**`,
    `${p.workspace}/.claude/**`,
    `${p.workspace}/runs/**`,
    `${p.integration}/.git`,
    `${p.integration}/.git/**`,
    `${p.integration}/**/.git`,
    `${p.integration}/**/.git/**`,
    `${p.repo}/.git/**`,
    ...(hooks.startsWith(`${p.repo}/.git/`) ? [] : [`${hooks}/**`]),
  ];
  return paths.map((path) => `Edit(/${path})`);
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
