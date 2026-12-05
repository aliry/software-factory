import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { gateDir, sharedMemoryDir, waiversRoot } from "../lib/owner-paths.ts";
import { canonicalLoose } from "../lib/paths.ts";
import { shellWord } from "../lib/shell.ts";
import { ownerGitEnv } from "../run/clone.ts";

/** The tools' subcommands 0.5.0 adds (spec 6.4); `factory-gate` has none, being only a hook. */
const TOOLS_050 = [
  "factory-bar show",
  "factory-bar restore",
  "factory-memory add",
  "factory-memory verify",
  "factory-memory retire",
  "factory-memory list",
  "factory-memory show",
  "factory-memory brief",
  "factory-memory due",
];
/**
 * The factory's tools the coordinator runs with no prompt: `factory-upgrade` only as a dry run (spec
 * 3.6), and `factory-bar` and `factory-memory` only by the subcommands 0.5.0 adds, never bare, which
 * would cover the owner-gated `factory-bar waive` and `factory-memory owner …` (spec 5.4, 6.4).
 */
const TOOLS = [
  "factory-run",
  "factory-config",
  "factory-guard",
  "factory-metrics",
  "factory-briefing",
  "factory-plan",
  "factory-tally",
  "factory-branch",
  "factory-merge",
  "factory-land",
  "factory-push",
  "factory-deploy",
  "factory-upgrade --dry-run",
  ...TOOLS_050,
];
/** git in the workspace, the coordinator's own folder, each with the workspace's hooks pinned. */
const GIT_WORKSPACE = ["add", "commit", "status", "rev-parse"];
/**
 * git in the integration worktree, the factory's own, each with the product repo's hooks pinned. No
 * `merge`: `factory-merge` makes every merge there, and a raw one asks (spec 6.4, call 23).
 */
const GIT_INTEGRATION = ["add", "commit", "rev-parse", "merge-base"];
/** git in the owner's main checkout: reads only. */
const GIT_REPO = ["status --porcelain", "merge-base", "ls-files"];
/** Commands that only read (ruling S2). */
const READS = ["wc", "grep", "tail", "cat", "diff", "ls"];

/**
 * The paths the coordinator's rules name, all absolute and real. `common` is the product repo's
 * common git folder (`repoCommonDir`), `<repo>/.git` when left out; `hooks` its own hooks folder
 * (`repoHooks`), `<common>/hooks` when left out.
 */
export interface CoordinatorPaths {
  workspace: string;
  repo: string;
  integration: string;
  common?: string;
  hooks?: string;
}

function commonOf(p: CoordinatorPaths): string {
  return p.common ?? join(p.repo, ".git");
}

function hooksOf(p: CoordinatorPaths): string {
  return p.hooks ?? join(commonOf(p), "hooks");
}

/**
 * The git folder of the integration worktree, which git names after the worktree's folder:
 * `<common git folder>/worktrees/integration`. The integration rules name it themselves
 * (`--git-dir`), so git never looks for a repo in the integration folder, which the coordinator can
 * write (ruling S18).
 */
export function integrationGitDir(common: string): string {
  return join(common, "worktrees", "integration");
}

/**
 * Refuses (`integration-taken`, 65) a repo whose `<common>/worktrees/integration` is there and isn't
 * the git folder of `p.integration`'s worktree (its `gitdir` file names another folder's `.git`): the
 * integration rules would name another worktree's git folder, and git would name this one's
 * `integration1`. Nothing there, or this folder's own, is fine.
 */
export function checkIntegrationSlot(p: CoordinatorPaths): void {
  const dir = integrationGitDir(commonOf(p));
  if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) return;
  let back = "";
  try {
    back = readFileSync(join(dir, "gitdir"), "utf8").trim();
  } catch {
    // No back-pointer: not a worktree's git folder git made for this folder.
  }
  if (back === "" || resolve(dir, back) !== join(p.integration, ".git")) {
    throw new FactoryError(
      "integration-taken",
      `${dir} is already the git folder of another worktree of ${p.repo}: the integration worktree's rules ` +
        "name it, so it must be this project's own; the owner removes that worktree (git worktree remove) or " +
        "uses another repo",
      65,
    );
  }
}

/** `git -C <repo> -c core.hooksPath=<hooks>`, each path written by `shellWord`, the pin as one word. */
function pinnedGit(repo: string, hooks: string): string {
  return `git -C ${shellWord(repo)} -c ${shellWord(`core.hooksPath=${hooks}`)}`;
}

/**
 * `git -C <integration> --git-dir=<its git folder> --work-tree=<integration> -c core.hooksPath=<hooks>`:
 * the integration worktree's own git folder and work tree named outright, so git reads no `.git` in
 * the folder, which the coordinator can write, whether it is a file, a folder, planted files of a
 * bare repo, or gone (ruling S18). Each path and the pin are written by `shellWord`, an option and
 * its value as one word. Migration 0002 builds 0.3.0's integration `merge` rule from it, to remove it.
 */
export function pinnedIntegrationGit(p: CoordinatorPaths): string {
  const gitDir = shellWord(`--git-dir=${integrationGitDir(commonOf(p))}`);
  const workTree = shellWord(`--work-tree=${p.integration}`);
  const pin = shellWord(`core.hooksPath=${hooksOf(p)}`);
  return `git -C ${shellWord(p.integration)} ${gitDir} ${workTree} -c ${pin}`;
}

/**
 * The product repo's common git folder, as git finds it for every worktree: `<repo>/.git` while
 * `.git` is a folder, or isn't there yet; else the real path of `git rev-parse --git-common-dir`.
 * Throws `git-failed` (70) when git can't say.
 */
export function repoCommonDir(repo: string, env: NodeJS.ProcessEnv = process.env): string {
  const dotGit = lstatSync(join(repo, ".git"), { throwIfNoEntry: false });
  if (dotGit === undefined || dotGit.isDirectory()) return join(repo, ".git");
  const args = ["--no-optional-locks", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"];
  const r = spawnSync("git", args, { env: ownerGitEnv(env), encoding: "utf8" });
  const common = r.status === 0 ? r.stdout.trim() : "";
  if (common === "") throw new FactoryError("git-failed", `git can't name ${repo}'s common git folder`, 70);
  return realpathSync(common);
}

/** The product repo's own hooks folder: `hooks` in its common git folder (`repoCommonDir`), so the owner's hooks still run. */
export function repoHooks(repo: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(repoCommonDir(repo, env), "hooks");
}

/** The tools' allow rules alone, `Bash(<prefix>:*)` for each, as `coordinatorRules` starts. */
export function toolRules(): string[] {
  return TOOLS.map((x) => `Bash(${x}:*)`);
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
 * checkout's own config. The integration rules also name that worktree's git folder and its work tree
 * (`--git-dir=<common>/worktrees/integration --work-tree=<integration>`, ruling S18, as `factory-branch`
 * does after its check, S17), because the folder is the coordinator's to write and may not exist yet:
 * git then never looks for a repo in it, so no file planted there, a bare repo's layout included,
 * and no `.git` removed from it, makes its `config` a repo's, whose `core.fsmonitor` or `core.editor`
 * would run a program. Every workspace and integration rule carries `-c core.hooksPath=<hooks>`,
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
 * `factory-merge` makes every merge of a run onto a work branch in the integration worktree after
 * its own checks and the guard's scan, and the main branch's bring-in (`--main`) after its own
 * checks, unscanned since the main branch is the owner's (spec 6.4).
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
 * only while `<recorded repo>:<sha256 of the block's text>` is on the owner's profile's
 * `deploy.local.approved`: the owner approved exactly those lines for that repo (ruling S20), and
 * nothing typed reaches them.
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
 * `--autostash`, any ref; `factory-land` lands instead), a `merge` in the integration worktree
 * (`merge --no-ff --ff` fast-forwards, git taking the last option, so no prefix narrows it;
 * `factory-merge` merges instead, call 23), a git command in the session's folder or
 * without its pinned hooks path, and `cp` and `mkdir` (any destination; `acceptEdits` covers them in
 * the workspace and the integration worktree): each asks, as does a `git push` (`factory-push`
 * pushes instead) and anything else no rule covers.
 */
export function coordinatorRules(p: CoordinatorPaths): string[] {
  const w = pinnedGit(p.workspace, join(p.workspace, ".git", "hooks"));
  const i = pinnedIntegrationGit(p);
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
 * run a program, or widen its own rules (rulings S5, S8, S11, S19): the workspace's `.git/`, whose
 * config also records the product repo every tool checks (`checkRecordedRepo`), its `.claude/`, its
 * `runs/`, the runner's records, which the coordinator only reads, and closes and stops through
 * `factory-run` (a pid there is one `--stop` signals), its `factory-version`, the record of the
 * migrations applied (a line removed would make `factory-upgrade` run 0001 again, which writes these
 * very rules), and its `.mcp.json`, which would start a program of the coordinator's; the integration
 * worktree's `.git`, a file or a folder; in either, any `.git` file or folder nested deeper, since a
 * nested repo in the index makes `status`, `add -A` and `commit -a` run git in it, with its own
 * config's programs; the product repo's `.git/`, which holds that worktree's git folder, the shared
 * config and the hooks; and the common git folder and the hooks folder themselves when they lie
 * elsewhere. The integration rules read none of the integration folder's own `.git` (they name the
 * git folder, `integrationGitDir`), so these are the second line for it, and the folder's other
 * files, which the coordinator writes, hold nothing git reads. Deny comes before `acceptEdits` and
 * every allow rule. Each is an `Edit` rule, which covers every tool that edits files, Write included
 * (Claude Code reads no `Write(<path>)` rule), and `cp`, `mv`, `tee` and `>` into it (verified
 * Q22), with the path absolute, as `//<path>`.
 *
 * 0.5.0 adds the places that are evidence or the owner's word (spec 5.2, 5.3.1, 5.4 point 6; S64),
 * each denied as the folder itself and as its contents, so it can't be renamed away and replaced:
 * the workspace's `runs` and `memory`, and, under `p.config` (the real path of `Layout.configRoot`),
 * the shared store's `memory`, the `waivers` and the gate's tokens, `gate`; and the lease,
 * `coordinator.lease`, as a file, which `factory-briefing` writes from its own process.
 */
export function coordinatorDeny(p: CoordinatorPaths & { config: string }): string[] {
  const hooks = hooksOf(p);
  const common = commonOf(p);
  const inRepoGit = (path: string): boolean => path.startsWith(`${p.repo}/.git/`);
  const folder = (path: string): string[] => [path, `${path}/**`];
  const paths = [
    `${p.workspace}/.git/**`,
    `${p.workspace}/**/.git`,
    `${p.workspace}/**/.git/**`,
    `${p.workspace}/.claude/**`,
    ...folder(`${p.workspace}/runs`),
    ...folder(`${p.workspace}/memory`),
    `${p.workspace}/coordinator.lease`,
    `${p.workspace}/factory-version`,
    `${p.workspace}/.mcp.json`,
    `${p.integration}/.git`,
    `${p.integration}/.git/**`,
    `${p.integration}/**/.git`,
    `${p.integration}/**/.git/**`,
    `${p.repo}/.git/**`,
    ...folder(sharedMemoryDir({ configRoot: p.config })),
    ...folder(waiversRoot({ configRoot: p.config })),
    ...folder(gateDir({ configRoot: p.config })),
    ...(common === join(p.repo, ".git") ? [] : [`${common}/**`]),
    ...(inRepoGit(hooks) || hooks.startsWith(`${common}/`) ? [] : [`${hooks}/**`]),
  ];
  return paths.map((path) => `Edit(/${path})`);
}

/**
 * The rules 0.5.0 adds to the coordinator's (spec 6.4, R154), which migration 0003 merges: the
 * tools' new subcommands, and the protected folders' denies, each as the folder and its contents
 * (`runs/**` was there already), with the lease as a file. Each is among `coordinatorRules`' or
 * `coordinatorDeny`'s own, in their order, so a workspace 0001 brought up already holds them.
 */
export function rulesAdded050(p: CoordinatorPaths & { config: string }): { allow: string[]; deny: string[] } {
  const protectedPaths = new Set(
    [
      `${p.workspace}/runs`,
      `${p.workspace}/memory`,
      sharedMemoryDir({ configRoot: p.config }),
      waiversRoot({ configRoot: p.config }),
      gateDir({ configRoot: p.config }),
    ].flatMap((x) => [`Edit(/${x})`, `Edit(/${x}/**)`]),
  );
  protectedPaths.add(`Edit(/${p.workspace}/coordinator.lease)`);
  return {
    allow: TOOLS_050.map((x) => `Bash(${x}:*)`),
    deny: coordinatorDeny(p).filter((rule) => protectedPaths.has(rule)),
  };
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

/** `existing` settings (a JSON text, or the value parsed from one), and its `permissions` (`{}` when absent). */
function settingsValue(existing: unknown): { value: Record<string, unknown>; permissions: Record<string, unknown> } {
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
  return { value, permissions };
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
  const { value, permissions } = settingsValue(existing);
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

/**
 * `existing` settings (a JSON text, or the value parsed from one) with each of `remove` taken out of
 * `permissions.allow`: a rule goes when it is one of them whole, word for word, with each absolute
 * path in it read as the file system spells it (`canonicalRule`), so a path typed in another case or
 * through a link is the same path; never by prefix. Each of `add` it lacks is put in once: after
 * the nearest rule before it in `order` (`coordinatorRules`' list) that `allow` holds, else at the
 * end, so a workspace's rules come out in a new workspace's order. Nothing else changes: every other
 * entry, the owner's among them, stays, in its order, and `defaultMode` is left as it is. The removal
 * step beside `mergeSettings`, which only adds. `changed` is whether `allow` changed. Refuses
 * `settings-unreadable` (65) as `mergeSettings` does for text that isn't JSON, a value or
 * `permissions` that isn't an object, or an `allow` that isn't a list of strings.
 */
export function swapRules(
  existing: unknown,
  remove: readonly string[],
  add: readonly string[],
  order: readonly string[],
): { settings: Record<string, unknown>; changed: boolean } {
  const { value, permissions } = settingsValue(existing);
  const allow = stringList(permissions.allow, "allow");
  const removed = remove.map(canonicalRule);
  const out = allow.filter((rule) => !removed.includes(canonicalRule(rule)));
  for (const rule of add) {
    if (out.includes(rule)) continue;
    const before = order.slice(0, Math.max(order.indexOf(rule), 0)).reverse().find((r) => out.includes(r));
    out.splice(before === undefined ? out.length : out.lastIndexOf(before) + 1, 0, rule);
  }
  const changed = out.length !== allow.length || out.some((rule, k) => rule !== allow[k]);
  if (!changed) return { settings: value, changed };
  return { settings: { ...value, permissions: { ...permissions, allow: out } }, changed };
}

/**
 * The allow rules in one settings file's value (`.claude/settings.json` or `settings.local.json`)
 * that let a raw merge through with no prompt (spec 6.4, "The permission rule"): each that
 * `ruleCovers` finds covering the integration worktree's `merge --no-ff x`, as `pinnedIntegrationGit`
 * types it (`Bash(git:*)`, or that git command with a shorter prefix), or the bare
 * `git merge --no-ff x` (`Bash(git merge:*)`, which lets a raw merge through in another shape), and
 * a bare `Bash`, which allows every command and which `ruleCovers` doesn't read. A rule and the
 * command are also compared with each absolute path in them read as the file system spells it
 * (`canonicalRule`), so a rule that names the integration worktree in another case or through a link
 * is named too. In the file's order, each once. A value that holds no list of allow rules has none;
 * entries that aren't strings are skipped.
 */
export function coveringMergeRules(settings: unknown, p: CoordinatorPaths): string[] {
  if (!isRecord(settings) || !isRecord(settings.permissions)) return [];
  const allow = settings.permissions.allow;
  if (!Array.isArray(allow)) return [];
  const commands = [`${pinnedIntegrationGit(p)} merge --no-ff x`, "git merge --no-ff x"];
  const canonical = commands.map(canonicalCommand);
  const out: string[] = [];
  for (const rule of allow) {
    if (typeof rule !== "string" || out.includes(rule)) continue;
    const spelled = canonicalRule(rule);
    const covers = (c: string, k: number): boolean => ruleCovers(rule, c) || ruleCovers(spelled, canonical[k] ?? c);
    if (rule === "Bash" || commands.some(covers)) out.push(rule);
  }
  return out;
}

/** One shell word as `shellWord` writes it: characters no shell treats specially, `'…'` parts, and `\'`. */
const SHELL_WORD = /(?:[A-Za-z0-9_./:=@%+-]+|'[^']*'|\\')+/y;

/**
 * `text` as the shell words it holds, unquoted, when it is words `shellWord` writes, each after the
 * last and one or more spaces; else undefined.
 */
function shellWords(text: string): string[] | undefined {
  const words: string[] = [];
  let at = 0;
  while (at < text.length) {
    if (words.length > 0) {
      const gap = / +/y;
      gap.lastIndex = at;
      if (gap.exec(text) === null) return undefined;
      at = gap.lastIndex;
    }
    SHELL_WORD.lastIndex = at;
    const word = SHELL_WORD.exec(text)?.[0];
    if (word === undefined) return undefined;
    words.push(word.replace(/'([^']*)'|\\'/g, (_, quoted: string | undefined) => quoted ?? "'"));
    at += word.length;
  }
  return words;
}

/**
 * `word` with the absolute path it is, or holds after its first `=` (`--git-dir=<path>`,
 * `core.hooksPath=<path>`), as the file system spells it (`canonicalLoose`); else as it is.
 */
function canonicalWord(word: string): string {
  const m = /^([^/=]*=)?(\/.*)$/s.exec(word);
  if (m === null) return word;
  try {
    return `${m[1] ?? ""}${canonicalLoose(m[2] ?? "")}`;
  } catch {
    return word;
  }
}

/**
 * `command` with each absolute path in it as the file system spells it, each word written by
 * `shellWord`; `command` itself when it isn't such words.
 */
function canonicalCommand(command: string): string {
  const words = shellWords(command);
  return words === undefined ? command : words.map((w) => shellWord(canonicalWord(w))).join(" ");
}

/**
 * `rule` (`Bash(<command>)` or `Bash(<command>:*)`) with its command's absolute paths as the file
 * system spells them (`canonicalLoose`: on-disk case, links resolved), so two rules that name the
 * same folders compare equal however they were typed; any other rule as it is.
 */
function canonicalRule(rule: string): string {
  const m = /^Bash\((.*?)(:\*)?\)$/s.exec(rule);
  return m === null ? rule : `Bash(${canonicalCommand(m[1] ?? "")}${m[2] ?? ""})`;
}
