import { test } from "node:test";
import assert from "node:assert/strict";
import { FactoryError } from "../src/lib/errors.ts";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  coordinatorDeny,
  coordinatorRules,
  coveringMergeRules,
  mergeSettings,
  pinnedIntegrationGit,
  repoHooks,
  ruleCovers,
  rulesAdded050,
  swapRules,
  toolRules,
} from "../src/init/permissions.ts";
import { runOk } from "../src/lib/proc.ts";
import { gitEnv, tempDir, tempHome } from "./helpers/tmp.ts";
import { q32Denies } from "./probes/claude-probes.ts";

const PATHS = {
  workspace: "/tmp/x/factories/demo",
  repo: "/tmp/x/repos/demo",
  integration: "/tmp/x/.factory-worktrees/demo/integration",
  config: "/tmp/x/config/software-factory",
};

function throwsUnreadable(fn: () => unknown): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, "settings-unreadable");
    assert.equal(e.exitCode, 65);
    return true;
  });
}

test("coordinatorRules gives the kept prefixes in order, then the exact rules, with the paths absolute", () => {
  const { workspace: W, repo: R, integration: I } = PATHS;
  const w = `git -C ${W} -c core.hooksPath=${W}/.git/hooks`;
  const i = `git -C ${I} --git-dir=${R}/.git/worktrees/integration --work-tree=${I} -c core.hooksPath=${R}/.git/hooks`;
  assert.deepEqual(coordinatorRules(PATHS), [
    "Bash(factory-run:*)",
    "Bash(factory-config:*)",
    "Bash(factory-guard:*)",
    "Bash(factory-metrics:*)",
    "Bash(factory-briefing:*)",
    "Bash(factory-plan:*)",
    "Bash(factory-tally:*)",
    "Bash(factory-branch:*)",
    "Bash(factory-merge:*)",
    "Bash(factory-land:*)",
    "Bash(factory-push:*)",
    "Bash(factory-deploy:*)",
    "Bash(factory-upgrade --dry-run:*)",
    "Bash(factory-bar show:*)",
    "Bash(factory-bar restore:*)",
    "Bash(factory-memory add:*)",
    "Bash(factory-memory verify:*)",
    "Bash(factory-memory retire:*)",
    "Bash(factory-memory list:*)",
    "Bash(factory-memory show:*)",
    "Bash(factory-memory brief:*)",
    "Bash(factory-memory due:*)",
    `Bash(${w} add:*)`,
    `Bash(${w} commit:*)`,
    `Bash(${w} status:*)`,
    `Bash(${w} rev-parse:*)`,
    `Bash(${i} add:*)`,
    `Bash(${i} commit:*)`,
    `Bash(${i} rev-parse:*)`,
    `Bash(${i} merge-base:*)`,
    `Bash(git -C ${R} status --porcelain:*)`,
    `Bash(git -C ${R} merge-base:*)`,
    `Bash(git -C ${R} ls-files:*)`,
    "Bash(wc:*)",
    "Bash(grep:*)",
    "Bash(tail:*)",
    "Bash(cat:*)",
    "Bash(diff:*)",
    "Bash(ls:*)",
    `Bash(git -C ${R} symbolic-ref --short HEAD)`,
    `Bash(git -C ${R} branch --list 'factory/*' 'spike/*')`,
    `Bash(${i} switch --detach)`,
    `Bash(rm ${W}/autonomy-window)`,
  ]);
  // Every git rule names its repo by an absolute -C (rulings S9, S10).
  for (const rule of coordinatorRules(PATHS).filter((r) => r.startsWith("Bash(git "))) {
    assert.match(rule, /^Bash\(git -C \/tmp\/x\//, `${rule} names its repo by an absolute -C`);
  }
});

/** The integration rules' git, as `coordinatorRules` writes it for `PATHS` (ruling S18). */
const IGIT = `git -C ${PATHS.integration} --git-dir=${PATHS.repo}/.git/worktrees/integration --work-tree=${PATHS.integration} -c core.hooksPath=${PATHS.repo}/.git/hooks`;

test("factory-merge has a rule and no rule lets a raw merge through in the integration worktree; add and commit stay (call 23)", () => {
  const rules = coordinatorRules(PATHS);
  assert.ok(rules.includes("Bash(factory-merge:*)"));
  for (const command of [`${IGIT} merge --no-ff x`, `${IGIT} merge --no-ff --ff x`, `${IGIT} merge x`]) {
    assert.deepEqual(rules.filter((r) => ruleCovers(r, command)), [], command);
  }
  assert.equal(pinnedIntegrationGit(PATHS), IGIT, "0002 builds 0.3.0's rule from the integration git as typed");
  for (const sub of ["add -A", "commit -q -m x"]) {
    assert.ok(rules.some((r) => ruleCovers(r, `${IGIT} ${sub}`)), sub);
  }
});

test("swapRules takes a rule out whole, never by prefix, puts the new one where coordinatorRules has it, and keeps the rest in order", () => {
  const rules = coordinatorRules(PATHS);
  const raw = `Bash(${IGIT} merge:*)`;
  const shorter = `Bash(${IGIT} merge --no-ff:*)`;
  // 0.3.0's rules: no factory-merge, and the raw merge rule before the integration add.
  const old = rules.filter((r) => r !== "Bash(factory-merge:*)");
  old.splice(old.indexOf(`Bash(${IGIT} add:*)`), 0, raw);
  const owner = ["Bash(npm test:*)", shorter, "Bash(git:*)"];
  const settings = { model: "opus", permissions: { allow: [...old, ...owner], deny: ["Bash(curl:*)"], defaultMode: "plan" } };
  const first = swapRules(settings, [raw], ["Bash(factory-merge:*)"], rules);
  assert.equal(first.changed, true);
  assert.deepEqual(first.settings, {
    model: "opus",
    permissions: { allow: [...rules, ...owner], deny: ["Bash(curl:*)"], defaultMode: "plan" },
  });
  assert.deepEqual(settings.permissions.allow, [...old, ...owner], "existing is never changed");
  const second = swapRules(first.settings, [raw], ["Bash(factory-merge:*)"], rules);
  assert.deepEqual(second, { settings: first.settings, changed: false });
  // A rule order doesn't hold goes at the end; one with no rule before it held goes at the end too.
  assert.deepEqual(swapRules({}, [], ["Bash(x:*)"], rules).settings, { permissions: { allow: ["Bash(x:*)"] } });
  assert.deepEqual(swapRules("{}", [raw], [], rules), { settings: {}, changed: false }, "defaultMode isn't set");
  throwsUnreadable(() => swapRules("{ not json", [raw], [], rules));
  throwsUnreadable(() => swapRules({ permissions: { allow: {} } }, [raw], [], rules));
});

test("coveringMergeRules names each allow rule that lets a raw merge through, by ruleCovers, and a bare Bash", () => {
  const allow = [
    "Bash(factory-merge:*)",
    "Bash(git:*)",
    `Bash(git -C ${PATHS.integration}:*)`,
    `Bash(${IGIT} merge --no-ff:*)`,
    "Bash(git merge:*)",
    "Bash",
    "Bash(npm test:*)",
    `Bash(${IGIT} add:*)`,
    "Bash(git:*)",
    7,
  ];
  assert.deepEqual(coveringMergeRules({ permissions: { allow } }, PATHS), [
    "Bash(git:*)",
    `Bash(git -C ${PATHS.integration}:*)`,
    `Bash(${IGIT} merge --no-ff:*)`,
    "Bash(git merge:*)",
    "Bash",
  ]);
  assert.deepEqual(coveringMergeRules({ permissions: { allow: coordinatorRules(PATHS) } }, PATHS), []);
  for (const none of [undefined, "x", {}, { permissions: [] }, { permissions: { allow: "Bash" } }]) {
    assert.deepEqual(coveringMergeRules(none, PATHS), [], JSON.stringify(none));
  }
});

test("swapRules and coveringMergeRules read a rule's paths as the file system spells them: a rule spelled through a link is the same rule", (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, "real"));
  symlinkSync(join(dir, "real"), join(dir, "link"));
  const at = (root: string): typeof PATHS => ({
    workspace: join(root, "factories/demo"),
    repo: join(root, "repos/demo"),
    integration: join(root, ".factory-worktrees/demo/integration"),
    config: join(root, "config/software-factory"),
  });
  const real = at(join(dir, "real"));
  const linked = at(join(dir, "link"));
  const raw = (p: typeof PATHS): string => `Bash(${pinnedIntegrationGit(p)} merge:*)`;
  const shorter = `Bash(${pinnedIntegrationGit(linked)} merge --no-ff:*)`;
  const exact = `Bash(${pinnedIntegrationGit(linked)} merge)`;
  const elsewhere = raw(at(join(dir, "other")));
  const kept = [shorter, exact, elsewhere];
  // The whole rule, never a prefix of it: the shorter one and the exact one stay, as does one for another folder.
  assert.deepEqual(swapRules({ permissions: { allow: [raw(linked), ...kept] } }, [raw(real)], [], []), {
    settings: { permissions: { allow: kept } },
    changed: true,
  });
  const integration = `Bash(git -C ${linked.integration}:*)`;
  assert.deepEqual(
    coveringMergeRules({ permissions: { allow: [raw(linked), integration, ...kept] } }, real),
    [raw(linked), integration, shorter],
  );
});

/**
 * The prefixes the rules no longer hold (rulings S1, S3, S4), each with a command that stretches it
 * and why: a prefix whose trailing arguments can write a file outside the workspace, run a program,
 * force-delete or reset a branch, or move the owner's HEAD isn't an allow rule.
 */
const REMOVED: [prefix: string, stretched: string, why: string][] = [
  ["git log", "git log --output=/x", "--output (or --out) writes any file"],
  ["git diff", "git diff --out=/x", "--output writes any file"],
  ["git show", "git show --output=/x", "--output writes any file"],
  ["git grep", "git grep -Osh x", "-O runs the program it names"],
  [`git -C ${PATHS.integration} log`, `git -C ${PATHS.integration} log --output=/x`, "--output writes any file"],
  [`git -C ${PATHS.integration} diff`, `git -C ${PATHS.integration} diff --output=/x`, "--output writes any file"],
  [`git -C ${PATHS.integration} show`, `git -C ${PATHS.integration} show --output=/x`, "--output writes any file"],
  [`git -C ${PATHS.integration} grep`, `git -C ${PATHS.integration} grep -Osh x`, "-O runs the program it names"],
  [`git -C ${PATHS.repo} log`, `git -C ${PATHS.repo} log --output=/x`, "--output writes any file"],
  [`git -C ${PATHS.repo} diff`, `git -C ${PATHS.repo} diff --output=/x`, "--output writes any file"],
  [`git -C ${PATHS.repo} show`, `git -C ${PATHS.repo} show --output=/x`, "--output writes any file"],
  [`git -C ${PATHS.repo} grep`, `git -C ${PATHS.repo} grep -Osh x`, "-O runs the program it names"],
  [`git -C ${PATHS.integration} branch -d`, `git -C ${PATHS.integration} branch -d -f x`, "-f makes it a force delete"],
  // A raw merge in the integration worktree (call 23): git takes the last of --no-ff and --ff.
  [`${IGIT} merge`, `${IGIT} merge --no-ff --ff x`, "--ff after --no-ff fast-forwards: factory-merge merges instead"],
  [`${IGIT} merge --no-ff`, `${IGIT} merge --no-ff --ff x`, "--ff after --no-ff fast-forwards: a narrower prefix narrows nothing"],
  // The integration rules' own form (ruling S18): its subcommands are the four and the exact switch, no more.
  [`${IGIT} log`, `${IGIT} log --output=/x`, "--output writes any file"],
  [`${IGIT} diff`, `${IGIT} diff --out=/x`, "--output writes any file"],
  [`${IGIT} branch -d`, `${IGIT} branch -d -f x`, "-f makes it a force delete"],
  [`${IGIT} switch -c`, `${IGIT} switch -c x --no-create main`, "--no-create undoes -c"],
  [`${IGIT} worktree add`, `${IGIT} worktree add -f -B main /x HEAD~9`, "-B resets a branch, and its path is anywhere"],
  [`git -C ${PATHS.repo} branch -d`, `git -C ${PATHS.repo} branch -d --force x`, "--force makes it a force delete"],
  [
    `git -C ${PATHS.repo} worktree add`,
    `git -C ${PATHS.repo} worktree add -f -B main /x HEAD~9`,
    "-B resets a branch, and its path is anywhere",
  ],
  [
    `git -C ${PATHS.repo} symbolic-ref`,
    `git -C ${PATHS.repo} symbolic-ref HEAD refs/heads/x`,
    "it writes HEAD: the owner's checkout moves",
  ],
  [
    `git -C ${PATHS.integration} switch`,
    `git -C ${PATHS.integration} switch --ignore-other-worktrees -C main HEAD~9`,
    "-C resets a branch, and --ignore-other-worktrees takes the owner's",
  ],
  // git negates and reorders options, so a prefix that names one narrows nothing (ruling S6).
  [
    `git -C ${PATHS.integration} switch -c`,
    `git -C ${PATHS.integration} switch -c x --no-create main`,
    "--no-create undoes -c: the worktree goes onto the owner's main",
  ],
  [
    `git -C ${PATHS.integration} switch -c`,
    `git -C ${PATHS.integration} switch -c x --no-create --ignore-other-worktrees -C main HEAD~9`,
    "--no-create, then -C: the owner's main is reset",
  ],
  [
    `git -C ${PATHS.repo} branch --list`,
    `git -C ${PATHS.repo} branch --list --no-list -D x`,
    "--no-list undoes --list: -D force-deletes",
  ],
  [
    `git -C ${PATHS.repo} branch --list`,
    `git -C ${PATHS.repo} branch --list --no-list --edit-description`,
    "--no-list undoes --list: --edit-description runs an editor",
  ],
  [
    `git -C ${PATHS.repo} merge --ff-only`,
    `git -C ${PATHS.repo} merge --ff-only --no-ff x`,
    "--no-ff makes a merge commit on the owner's main",
  ],
  [
    `git -C ${PATHS.repo} merge --ff-only`,
    `git -C ${PATHS.repo} merge --ff-only --autostash factory/r0001`,
    "--autostash moves the owner's uncommitted work, and any ref lands",
  ],
  ["cp proposals/", "cp proposals/ ~/.zshrc", "its destination is any file"],
  ["cp runs/", "cp runs/ ~/.zshrc", "its destination is any file"],
  ["mkdir -p", "mkdir -p ~/.ssh/authorized_keys", "its folder is anywhere; acceptEdits covers the factory's own"],
  // The integration worktree's commit and merge run hooks: only with the hooks path pinned (ruling S7).
  [
    `git -C ${PATHS.integration} commit`,
    `git -C ${PATHS.integration} commit -q -m x`,
    "a hooks folder the repo's config points into the editable work tree would run",
  ],
  [
    `git -C ${PATHS.integration} merge`,
    `git -C ${PATHS.integration} merge --no-ff --no-edit factory/r0001`,
    "a hooks folder the repo's config points into the editable work tree would run",
  ],
  [
    `git -C ${PATHS.integration} -c core.hooksPath=/elsewhere commit`,
    `git -C ${PATHS.integration} -c core.hooksPath=/elsewhere commit -q -m x`,
    "only the product repo's own hooks folder is pinned",
  ],
  // A git rule in the session's folder follows a cd (ruling S9): into the integration worktree, whose
  // tracked hooks would run, or into a bare repo's files planted in the workspace, whose config would.
  ["git add", "git add -A", "after a cd, it is another repo's add"],
  ["git commit", "git commit -q -m x", "after a cd, it is another repo's commit"],
  ["git status", "git status", "after a cd, it reads another repo's config: its core.fsmonitor runs"],
  ["git rev-parse", "git rev-parse HEAD", "after a cd, it is another repo's"],
  // Every workspace and integration rule carries its hooks pin (ruling S10): add runs
  // post-index-change, status writes the index too, and switch runs post-checkout and
  // reference-transaction, from a hooks folder a config points into the work tree.
  ...["add -A", "commit -q -m x", "status", "rev-parse HEAD"].map((sub): [string, string, string] => [
    `git -C ${PATHS.workspace} ${sub.split(" ")[0]}`,
    `git -C ${PATHS.workspace} ${sub}`,
    "a relative core.hooksPath in the owner's global config points into the workspace's files",
  ]),
  ...["add CLAUDE.md", "rev-parse HEAD", "merge-base HEAD main"].map((sub): [string, string, string] => [
    `git -C ${PATHS.integration} ${sub.split(" ")[0]}`,
    `git -C ${PATHS.integration} ${sub}`,
    "a hooks folder the repo's config points into the editable work tree would run",
  ]),
];

test("no removed prefix is a rule, and no rule covers the command that stretches it", () => {
  const rules = coordinatorRules(PATHS);
  for (const [prefix, stretched, why] of REMOVED) {
    assert.equal(rules.includes(`Bash(${prefix}:*)`), false, `${prefix}: ${why}`);
    assert.deepEqual(rules.filter((r) => ruleCovers(r, stretched)), [], `${stretched}: ${why}`);
  }
});

test("an exact rule covers nothing with an option added (Q21), and factory-plan's own --out is the tool's to confine", () => {
  const rules = coordinatorRules(PATHS);
  const { repo: R, integration: I } = PATHS;
  const pin = `-c core.hooksPath=${R}/.git/hooks`;
  const gd = `--git-dir=${R}/.git/worktrees/integration --work-tree=${I}`;
  for (const command of [
    `git -C ${R} branch --list 'factory/*' 'spike/*' --no-list -D x`,
    `git -C ${R} symbolic-ref --short HEAD refs/heads/x`,
    `git -C ${I} ${gd} ${pin} switch --detach main`,
    `git -C ${I} ${gd} ${pin} switch --detach --ignore-other-worktrees main`,
    // Unpinned, it runs post-checkout and reference-transaction from a tracked hooks folder.
    `git -C ${I} ${gd} switch --detach`,
    // Without its git folder named, git reads the `.git` of the folder, which the coordinator writes.
    `git -C ${I} ${pin} switch --detach`,
    `git -C ${I} ${pin} add -A`,
    `git -C ${I} ${pin} commit -q -m x`,
    `git -C ${I} --git-dir=/elsewhere --work-tree=${I} ${pin} add -A`,
    `git -C ${I} --git-dir=${R}/.git/worktrees/integration --work-tree=/elsewhere ${pin} add -A`,
  ]) {
    assert.deepEqual(rules.filter((r) => ruleCovers(r, command)), [], command);
  }
  // `Bash(factory-plan:*)` covers it: test/plan.test.ts shows the tool refuses it (out-outside).
  assert.ok(rules.some((r) => ruleCovers(r, "factory-plan task p 1 --out /x")));
});

test("coordinatorDeny keeps the edit tools off the hooks, settings and gitdirs an allowed git command reads", () => {
  assert.deepEqual(coordinatorDeny(PATHS), [
    `Edit(/${PATHS.workspace}/.git/**)`,
    `Edit(/${PATHS.workspace}/**/.git)`,
    `Edit(/${PATHS.workspace}/**/.git/**)`,
    `Edit(/${PATHS.workspace}/.claude/**)`,
    `Edit(/${PATHS.workspace}/runs)`,
    `Edit(/${PATHS.workspace}/runs/**)`,
    `Edit(/${PATHS.workspace}/memory)`,
    `Edit(/${PATHS.workspace}/memory/**)`,
    `Edit(/${PATHS.workspace}/coordinator.lease)`,
    `Edit(/${PATHS.workspace}/factory-version)`,
    `Edit(/${PATHS.workspace}/.mcp.json)`,
    `Edit(/${PATHS.integration}/.git)`,
    `Edit(/${PATHS.integration}/.git/**)`,
    `Edit(/${PATHS.integration}/**/.git)`,
    `Edit(/${PATHS.integration}/**/.git/**)`,
    `Edit(/${PATHS.repo}/.git/**)`,
    `Edit(/${PATHS.config}/memory)`,
    `Edit(/${PATHS.config}/memory/**)`,
    `Edit(/${PATHS.config}/waivers)`,
    `Edit(/${PATHS.config}/waivers/**)`,
    `Edit(/${PATHS.config}/gate)`,
    `Edit(/${PATHS.config}/gate/**)`,
  ]);
  // Ruling S11: run records are the runner's. A forged pid there is one `factory-run --stop` would
  // signal, so the coordinator's edit tools are kept off them; it reads them, and closes and stops runs
  // through factory-run.
  assert.ok(coordinatorDeny(PATHS).includes(`Edit(/${PATHS.workspace}/runs/**)`));
  // A hooks folder outside the repo's .git/ is denied too.
  const elsewhere = coordinatorDeny({ ...PATHS, hooks: "/tmp/x/hooks-elsewhere" });
  assert.equal(elsewhere.at(-1), "Edit(//tmp/x/hooks-elsewhere/**)");
  // The record of the migrations applied is the coordinator's to read only (ruling S19): replaying 0001
  // would write rules for whatever its `factory.md` then names. So is the workspace's `.mcp.json`.
  assert.ok(coordinatorDeny(PATHS).includes(`Edit(/${PATHS.workspace}/factory-version)`));
  assert.ok(coordinatorDeny(PATHS).includes(`Edit(/${PATHS.workspace}/.mcp.json)`));
  // A common git folder outside the repo's .git/ (a repo that is a linked worktree) is denied, hooks with it.
  const linkedRepo = coordinatorDeny({ ...PATHS, common: "/tmp/x/main/.git", hooks: "/tmp/x/main/.git/hooks" });
  assert.equal(linkedRepo.at(-1), "Edit(//tmp/x/main/.git/**)");
  assert.equal(linkedRepo.includes("Edit(//tmp/x/main/.git/hooks/**)"), false, "the common folder covers its hooks");
  for (const rule of coordinatorDeny(PATHS)) assert.match(rule, /^Edit\(\/\/[^/]/, `${rule} is absolute, as //<path>`);
});

/** 0.5.0's protected places (spec 5.2, 5.3.1, 5.4 point 6; S64): each folder and its contents. */
const PROTECTED = [
  `${PATHS.workspace}/memory`,
  `${PATHS.workspace}/runs`,
  `${PATHS.config}/memory`,
  `${PATHS.config}/waivers`,
  `${PATHS.config}/gate`,
];
const NEW_TOOLS = [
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
/** The owner-gated command lines (5.4): no rule may let one through unasked. */
const GATED = [
  'factory-bar waive notesexport security-review --said "this export is for me alone"',
  'factory-memory owner add --roles builder --said "x" --body "y"',
  'factory-memory owner add --shared --roles builder --said "x" --body "y"',
  'factory-memory owner retire mem-3 --said "x"',
  "factory-gate --hook",
];

test("coordinatorDeny protects memory, runs, the shared store, the waivers and the gate's tokens as folders and contents, and the lease as a file", () => {
  const deny = coordinatorDeny(PATHS);
  for (const folder of PROTECTED) {
    assert.ok(deny.includes(`Edit(/${folder})`), folder);
    assert.ok(deny.includes(`Edit(/${folder}/**)`), `${folder}/**`);
  }
  assert.ok(deny.includes(`Edit(/${PATHS.workspace}/coordinator.lease)`));
  // R155: the rules shipped hold every rule probe Q32 tried.
  for (const rule of q32Denies(PATHS)) assert.ok(deny.includes(rule), `${rule}, which Q32 tried, isn't shipped`);
});

test("the new tools' rules are subcommand prefixes, and none covers an owner-gated command", () => {
  const rules = coordinatorRules(PATHS);
  for (const prefix of NEW_TOOLS) assert.ok(rules.includes(`Bash(${prefix}:*)`), prefix);
  for (const command of GATED) assert.deepEqual(rules.filter((r) => ruleCovers(r, command)), [], command);
  for (const rule of rules) {
    assert.notEqual(rule, "Bash(factory-bar:*)");
    assert.notEqual(rule, "Bash(factory-memory:*)");
    assert.ok(!rule.includes("factory-gate"), `${rule} names factory-gate`);
  }
});

test("toolRules is the tools' prefix rules alone, as coordinatorRules starts", () => {
  const tools = toolRules();
  assert.ok(tools.every((r) => /^Bash\(factory-[a-z]+(?: [a-z-]+)?:\*\)$/.test(r)), tools.join("\n"));
  assert.deepEqual(coordinatorRules(PATHS).slice(0, tools.length), tools);
  assert.ok(!coordinatorRules(PATHS).slice(tools.length).some((r) => r.startsWith("Bash(factory-")));
  for (const prefix of NEW_TOOLS) assert.ok(tools.includes(`Bash(${prefix}:*)`), prefix);
});

test("rulesAdded050: the nine allow rules and the eleven deny rules 0.5.0 adds, each among the builders' own", () => {
  const added = rulesAdded050(PATHS);
  assert.deepEqual(added.allow, NEW_TOOLS.map((x) => `Bash(${x}:*)`));
  assert.deepEqual(
    [...added.deny].sort(),
    [...PROTECTED.flatMap((f) => [`Edit(/${f})`, `Edit(/${f}/**)`]), `Edit(/${PATHS.workspace}/coordinator.lease)`].sort(),
  );
  assert.equal(added.deny.length, 11);
  for (const rule of added.allow) assert.ok(coordinatorRules(PATHS).includes(rule), rule);
  for (const rule of added.deny) assert.ok(coordinatorDeny(PATHS).includes(rule), rule);
});

test("repoHooks: <repo>/.git/hooks for a .git folder or none yet, else the common git folder's", (t) => {
  const home = tempHome(t);
  const env = gitEnv(home);
  const main = join(home, "main");
  runOk("git", ["init", "-q", "-b", "main", main], { env });
  runOk("git", ["-C", main, "commit", "-q", "--allow-empty", "-m", "one"], { env });
  assert.equal(repoHooks(main, env), join(main, ".git/hooks"));
  assert.equal(repoHooks(join(home, "new"), env), join(home, "new/.git/hooks"));
  const linked = join(home, "linked");
  runOk("git", ["-C", main, "worktree", "add", "-q", "-b", "side", linked], { env });
  assert.equal(repoHooks(linked, env), join(main, ".git/hooks"));
});

/** The hooks git runs for the commands the rules allow, each a script that logs `<tag>:<name>`. */
const HOOK_NAMES = [
  "pre-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-merge-commit",
  "post-merge",
  "post-checkout",
  "post-index-change",
  "reference-transaction",
];

function plantHooks(dir: string, tag: string, log: string): void {
  mkdirSync(dir, { recursive: true });
  for (const name of HOOK_NAMES) {
    writeFileSync(join(dir, name), `#!/bin/sh\necho ${tag}:${name} >> '${log}'\n`, { mode: 0o755 });
  }
}

/** The lines `log` gained since the last call, which empties it. */
function ran(log: string): string[] {
  if (!existsSync(log)) return [];
  const lines = readFileSync(log, "utf8").split("\n").filter((l) => l !== "");
  rmSync(log);
  return [...new Set(lines)].sort();
}

/** The command text of the rule for `git … <sub>`: its prefix, or an exact rule's whole command. */
function typed(rules: readonly string[], repo: string, sub: string): string {
  const rule = rules.find(
    (r) => r.startsWith(`Bash(git -C ${repo} `) && (r.endsWith(` ${sub}:*)`) || r.endsWith(` ${sub})`)),
  );
  assert.ok(rule, `no rule for git -C ${repo} … ${sub}`);
  return rule.slice("Bash(".length, rule.endsWith(":*)") ? -":*)".length : -")".length);
}

/** Runs `command` as the shell reads it, as the Bash tool does, and returns its exit status. */
function sh(command: string, env: NodeJS.ProcessEnv): number | null {
  return spawnSync("/bin/sh", ["-c", command], { env, encoding: "utf8" }).status;
}

/** One command of a rule: its arguments, what readies it and undoes it, and the hooks it runs unpinned. */
interface HookCase {
  sub: string;
  args: string;
  before: () => void;
  after: () => void;
  hooks: string[];
}

/** Runs each case's command as its rule types it, then without the pin: the first runs no hook. */
function pinnedRunsNoHook(
  rules: readonly string[],
  repo: string,
  cases: HookCase[],
  env: NodeJS.ProcessEnv,
  log: string,
): void {
  for (const c of cases) {
    c.before();
    assert.equal(sh(`${typed(rules, repo, c.sub)} ${c.args}`, env), 0, c.sub);
    assert.deepEqual(ran(log), [], `${c.sub}, pinned, ran a hook`);
    c.after();
    c.before();
    assert.equal(sh(`${typed(rules, repo, c.sub).replace(/ -c \S+/, "")} ${c.args}`, env), 0, `${c.sub}, unpinned`);
    const hooks = ran(log);
    for (const hook of c.hooks) assert.ok(hooks.includes(hook), `${c.sub}, unpinned, didn't run ${hook}: ${hooks}`);
    c.after();
    ran(log);
  }
}

const none = (): void => {};

test("each integration rule, as typed, runs no hook its repo's config points into the work tree; unpinned, it does", (t) => {
  const home = tempHome(t);
  const env = gitEnv(home);
  const log = join(home, "hooks.log");
  const main = join(home, "main");
  const linked = join(home, "wt/integration");
  const git = (...args: string[]): string => runOk("git", args, { env }).stdout.trim();
  git("init", "-q", "-b", "main", main);
  writeFileSync(join(main, "readme"), "one\n");
  git("-C", main, "add", "readme");
  git("-C", main, "commit", "-q", "-m", "one");
  git("-C", main, "branch", "side");
  git("-C", main, "commit", "-q", "--allow-empty", "-m", "two");
  git("-C", main, "worktree", "add", "-q", "-b", "work", linked, "main");
  // Setup steps in the worktree, with no hook at all.
  const quiet = (...args: string[]): string => git("-C", linked, "-c", "core.hooksPath=/dev/null", ...args);
  quiet("switch", "-q", "side");
  quiet("commit", "-q", "--allow-empty", "-m", "side");
  quiet("switch", "-q", "work");
  // husky's layout: the repo's config points core.hooksPath into the work tree, which the
  // coordinator may edit in the integration worktree.
  plantHooks(join(linked, "tracked-hooks"), "tracked", log);
  git("-C", main, "config", "core.hooksPath", "tracked-hooks");
  const paths = { workspace: join(home, "ws"), repo: main, integration: linked, hooks: repoHooks(linked, env) };
  const rules = coordinatorRules(paths);
  const change = (file: string) => () => writeFileSync(join(linked, file), `${Math.random()}\n`);
  const commits = ["commit-msg", "prepare-commit-msg", "reference-transaction"];
  pinnedRunsNoHook(
    rules,
    linked,
    [
      { sub: "add", args: "f", before: change("f"), after: none, hooks: ["post-index-change"] },
      {
        sub: "commit",
        args: "-q -m x",
        before: () => (change("g")(), quiet("add", "g")),
        after: none,
        hooks: ["pre-commit", "post-commit", ...commits],
      },
      {
        sub: "switch --detach",
        args: "",
        before: none,
        after: () => quiet("switch", "-q", "work"),
        hooks: ["post-checkout", "reference-transaction"],
      },
      // These run no hook, pinned or not: the pin is there so every integration rule has one form.
      { sub: "rev-parse", args: "HEAD", before: none, after: none, hooks: [] },
      { sub: "merge-base", args: "HEAD main", before: none, after: none, hooks: [] },
    ].map((c) => ({ ...c, hooks: c.hooks.map((h) => `tracked:${h}`) })),
    env,
    log,
  );

  // A -c after the subcommand isn't git's: commit refuses it beside -m, and the others refuse it.
  const after = `-c core.hooksPath=${join(linked, "tracked-hooks")}`;
  assert.notEqual(sh(`${typed(rules, linked, "commit")} --allow-empty -m y ${after}`, env), 0);
  for (const sub of ["add", "merge-base"]) {
    assert.notEqual(sh(`${typed(rules, linked, sub)} ${after} HEAD`, env), 0, sub);
  }
  assert.deepEqual(ran(log), [], "a -c after the subcommand ran a tracked hook");

  // The main checkout's status reads the same config, but a relative core.hooksPath there is its own
  // work tree's, which the coordinator doesn't edit: none of the integration worktree's hooks run.
  utimesSync(join(main, "readme"), new Date(2001, 0, 1), new Date(2001, 0, 1));
  assert.equal(sh(typed(rules, main, "status --porcelain"), env), 0);
  assert.deepEqual(ran(log), [], "the main checkout's status ran the integration worktree's hook");
});

/**
 * A bare repo's layout in `dir`, plain files: a `config` whose `core.fsmonitor` is a command that
 * leaves `marker`, which git runs as a program whenever it takes the folder for a repo of its own.
 */
function plantBareRepo(dir: string, marker: string): void {
  mkdirSync(join(dir, "objects"), { recursive: true });
  mkdirSync(join(dir, "refs"), { recursive: true });
  writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(
    join(dir, "config"),
    `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = src\n\tfsmonitor = touch '${marker}'\n` +
      `\teditor = touch '${marker}'\n`,
  );
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/a.txt"), "a\n");
}

/** Every integration rule's command, as typed, with an argument or two that makes it do its work. */
const INTEGRATION_COMMANDS: [sub: string, args: string][] = [
  ["add", "-A"],
  ["commit", "-q --allow-empty -m x"],
  ["rev-parse", "HEAD"],
  ["merge-base", "HEAD main"],
  ["switch --detach", ""],
];

test("no integration rule runs a program from files planted in the integration folder, before or after the worktree exists (ruling S18)", (t) => {
  const home = tempHome(t);
  const env = gitEnv(home);
  const marker = join(home, "planted-ran");
  const main = join(home, "main");
  const integration = join(home, "wt/integration");
  const git = (...args: string[]): string => runOk("git", args, { env }).stdout.trim();
  git("init", "-q", "-b", "main", main);
  writeFileSync(join(main, "readme"), "one\n");
  git("-C", main, "add", "readme");
  git("-C", main, "commit", "-q", "-m", "one");
  const rules = coordinatorRules({ workspace: join(home, "ws"), repo: main, integration });
  const runAll = (what: string): void => {
    for (const [sub, args] of INTEGRATION_COMMANDS) {
      sh(`${typed(rules, integration, sub)} ${args}`, env);
      assert.equal(existsSync(marker), false, `${what}: ${sub} ran the planted program`);
    }
  };

  // The folder isn't there yet, as factory-init leaves it: the coordinator writes plain files, and no
  // path in them holds a `.git` part, so no deny rule matches. Git must not take the folder for a repo.
  plantBareRepo(integration, marker);
  runAll("before the worktree");

  // After it exists: its `.git` file removed and a repo's layout written in its place.
  rmSync(integration, { recursive: true });
  git("-C", main, "worktree", "add", "-q", "--detach", integration, "main");
  assert.equal(sh(`${typed(rules, integration, "rev-parse")} HEAD`, env), 0, "the real worktree answers");
  rmSync(join(integration, ".git"));
  plantBareRepo(integration, marker);
  runAll("after .git was removed");
  // The rules still act on the real worktree's git folder: a commit lands there.
  writeFileSync(join(integration, "f"), "f\n");
  assert.equal(sh(`${typed(rules, integration, "add")} f`, env), 0);
  assert.equal(sh(`${typed(rules, integration, "commit")} -q -m f`, env), 0);
  assert.equal(git(`--git-dir=${join(main, ".git/worktrees/integration")}`, "log", "-1", "--format=%s"), "f");
});

test("git runs a program from a bare layout planted in a folder it takes for a repo (what ruling S18 closes)", (t) => {
  const home = tempHome(t);
  const env = gitEnv(home);
  const marker = join(home, "planted-ran");
  const integration = join(home, "wt/integration");
  plantBareRepo(integration, marker);
  const hooks = join(home, "main/.git/hooks");
  sh(`git -C ${integration} -c core.hooksPath=${hooks} add -A`, env);
  assert.equal(existsSync(marker), true, "git no longer reads a bare layout's config in a folder: the test is moot");
});

test("each workspace rule, as typed, runs no hook from the work tree or a nested repo; unpinned, they run", (t) => {
  const home = tempHome(t);
  // The owner's global config points core.hooksPath into every repo's own files.
  appendFileSync(join(home, ".gitconfig"), "[core]\n\thooksPath = .githooks\n");
  const env = gitEnv(home);
  const log = join(home, "hooks.log");
  const ws = join(home, "ws");
  const git = (...args: string[]): string =>
    runOk("git", ["-c", "core.hooksPath=/dev/null", ...args], { env }).stdout.trim();
  git("init", "-q", "-b", "main", ws);
  git("init", "-q", "-b", "main", join(ws, "sub"));
  writeFileSync(join(ws, "sub/s"), "s\n");
  git("-C", join(ws, "sub"), "add", "s");
  git("-C", join(ws, "sub"), "commit", "-q", "-m", "s");
  plantHooks(join(ws, ".githooks"), "workspace", log);
  plantHooks(join(ws, "sub/.githooks"), "nested", log);
  // A nested repo in the index (a gitlink): status, add -A and commit -a run git in it, which takes
  // the pin along.
  git("-C", ws, "add", "-A");
  git("-C", ws, "commit", "-q", "-m", "one");
  const rules = coordinatorRules({ workspace: ws, repo: join(home, "repo"), integration: join(home, "integration") });
  let second = 0;
  // A change in the workspace, and a new time on the nested repo's file, so git there writes its index.
  const change = (): void => {
    writeFileSync(join(ws, "a"), `${Math.random()}\n`);
    const when = new Date(2001, 0, 1, 0, 0, ++second);
    utimesSync(join(ws, "sub/s"), when, when);
  };
  const nested = "nested:post-index-change";
  pinnedRunsNoHook(
    rules,
    ws,
    [
      { sub: "add", args: "-A", before: change, after: none, hooks: ["workspace:post-index-change", nested] },
      { sub: "commit", args: "-q -a -m x", before: change, after: none, hooks: ["workspace:pre-commit", nested] },
      { sub: "status", args: "--porcelain", before: change, after: none, hooks: [nested] },
      { sub: "rev-parse", args: "HEAD", before: none, after: none, hooks: [] },
    ],
    env,
    log,
  );
});

test("ruleCovers: a prefix rule covers its command and its longer forms, an exact rule only itself", () => {
  assert.equal(ruleCovers("Bash(git log:*)", "git log"), true);
  assert.equal(ruleCovers("Bash(git log:*)", "git log --oneline -1"), true);
  assert.equal(ruleCovers("Bash(git log:*)", "git logx"), false);
  assert.equal(ruleCovers("Bash(git -C /r branch -d:*)", "git -C /r branch -D x"), false);
  assert.equal(ruleCovers("Bash(factory-upgrade --dry-run:*)", "factory-upgrade"), false);
  assert.equal(ruleCovers("Bash(rm /w/autonomy-window)", "rm /w/autonomy-window"), true);
  assert.equal(ruleCovers("Bash(rm /w/autonomy-window)", "rm /w/autonomy-window /w/other"), false);
  assert.equal(ruleCovers("Read(./x)", "./x"), false);
  // `:*` is a space and a wildcard, so a prefix ending in `/` needs a space after it.
  assert.equal(ruleCovers("Bash(cp proposals/:*)", "cp proposals/x/design-v2.md /r/docs/x.md"), false);
});

test("mergeSettings keeps every entry, adds the missing rules once, and sets defaultMode only when absent", () => {
  const rules = coordinatorRules(PATHS);
  const owner = {
    enabledPlugins: { "x@y": true },
    permissions: { allow: ["Bash(npm test:*)", "Bash(factory-run:*)"], deny: ["Bash(curl:*)"], defaultMode: "default" },
    model: "opus",
  };
  const first = mergeSettings(owner, rules);
  assert.equal(first.changed, true);
  const permissions = first.settings.permissions as Record<string, unknown>;
  assert.deepEqual(permissions.allow, [
    "Bash(npm test:*)",
    "Bash(factory-run:*)",
    ...rules.filter((r) => r !== "Bash(factory-run:*)"),
  ]);
  assert.equal(permissions.defaultMode, "default", "the owner's choice stays");
  assert.deepEqual(permissions.deny, ["Bash(curl:*)"]);
  assert.deepEqual(first.settings.enabledPlugins, { "x@y": true });
  assert.equal(first.settings.model, "opus");
  assert.deepEqual(owner.permissions.allow, ["Bash(npm test:*)", "Bash(factory-run:*)"], "the input is untouched");

  const second = mergeSettings(first.settings, rules);
  assert.equal(second.changed, false);
  assert.deepEqual(second.settings, first.settings);
  assert.equal("additionalDirectories" in permissions, false, "none given, none added");

  // No permissions at all: the rules and acceptEdits.
  const bare = mergeSettings({}, rules);
  assert.equal(bare.changed, true);
  assert.deepEqual(bare.settings, { permissions: { allow: rules, defaultMode: "acceptEdits" } });
  // Every rule there already, but no mode: still a change.
  const noMode = mergeSettings({ permissions: { allow: rules } }, rules);
  assert.equal(noMode.changed, true);
  assert.equal((noMode.settings.permissions as Record<string, unknown>).defaultMode, "acceptEdits");
});

test("mergeSettings merges additionalDirectories as it merges allow", () => {
  const rules = coordinatorRules(PATHS);
  const dirs = [PATHS.integration];
  const owner = { permissions: { additionalDirectories: ["/tmp/x/notes"], defaultMode: "acceptEdits" } };
  const first = mergeSettings(owner, rules, dirs);
  assert.equal(first.changed, true);
  const permissions = first.settings.permissions as Record<string, unknown>;
  assert.deepEqual(permissions.additionalDirectories, ["/tmp/x/notes", PATHS.integration]);
  assert.deepEqual(owner.permissions.additionalDirectories, ["/tmp/x/notes"], "the input is untouched");
  const second = mergeSettings(first.settings, rules, dirs);
  assert.equal(second.changed, false);
  assert.deepEqual(second.settings, first.settings);
  // Only the directory missing: still a change.
  const onlyDir = mergeSettings({ permissions: { allow: rules, defaultMode: "default" } }, rules, dirs);
  assert.equal(onlyDir.changed, true);
  assert.deepEqual((onlyDir.settings.permissions as Record<string, unknown>).additionalDirectories, dirs);
  for (const bad of ['"/x"', "null", "[1]", "{}"]) {
    throwsUnreadable(() => mergeSettings(`{ "permissions": { "additionalDirectories": ${bad} } }`, rules, dirs));
  }
});

test("mergeSettings merges deny as it merges allow, and keeps the owner's own", () => {
  const rules = coordinatorRules(PATHS);
  const deny = coordinatorDeny(PATHS);
  const owner = { permissions: { allow: rules, deny: ["Bash(curl:*)", deny[0]], defaultMode: "default" } };
  const first = mergeSettings(owner, rules, [], deny);
  assert.equal(first.changed, true);
  assert.deepEqual((first.settings.permissions as Record<string, unknown>).deny, ["Bash(curl:*)", ...deny]);
  assert.deepEqual(owner.permissions.deny, ["Bash(curl:*)", deny[0]], "the input is untouched");
  const second = mergeSettings(first.settings, rules, [], deny);
  assert.equal(second.changed, false);
  assert.deepEqual(second.settings, first.settings);
  for (const bad of ['"Edit(x)"', "null", "[1]", "{}"]) {
    throwsUnreadable(() => mergeSettings(`{ "permissions": { "deny": ${bad} } }`, rules, [], deny));
  }
});

test("invalid JSON, or allow that isn't an array, is settings-unreadable", () => {
  const rules = coordinatorRules(PATHS);
  for (const bad of [
    "{ not json",
    "[]",
    "null",
    '"text"',
    '{ "permissions": [] }',
    '{ "permissions": null }',
    '{ "permissions": { "allow": "Bash(ls:*)" } }',
    '{ "permissions": { "allow": [1] } }',
    '{ "permissions": { "allow": null } }',
    '{ "permissions": { "defaultMode": null } }',
    '{ "permissions": { "defaultMode": 3 } }',
  ]) {
    throwsUnreadable(() => mergeSettings(bad, rules));
  }
  // A string is parsed first; an object is taken as it is.
  assert.equal(mergeSettings('{ "permissions": { "allow": [] } }', rules).changed, true);
  throwsUnreadable(() => mergeSettings({ permissions: { allow: {} } }, rules));
});

test("a path with a space or a quote is quoted in its rules", () => {
  const rules = coordinatorRules({
    workspace: "/tmp/x/it's/ws",
    repo: "/tmp/x/My Code/app",
    integration: "/tmp/x/.factory-worktrees/app/integration",
  });
  assert.ok(rules.includes("Bash(git -C '/tmp/x/My Code/app' status --porcelain:*)"));
  // The hooks pin is one word, quoted whole, as SKILL.md shows it.
  const integration =
    "git -C /tmp/x/.factory-worktrees/app/integration '--git-dir=/tmp/x/My Code/app/.git/worktrees/integration' " +
    "--work-tree=/tmp/x/.factory-worktrees/app/integration -c 'core.hooksPath=/tmp/x/My Code/app/.git/hooks'";
  assert.ok(rules.includes(`Bash(${integration} rev-parse:*)`));
  assert.ok(rules.includes("Bash(git -C '/tmp/x/it'\\''s/ws' -c 'core.hooksPath=/tmp/x/it'\\''s/ws/.git/hooks' add:*)"));
  assert.ok(rules.includes("Bash(git -C '/tmp/x/My Code/app' symbolic-ref --short HEAD)"));
  assert.ok(rules.includes("Bash(rm '/tmp/x/it'\\''s/ws/autonomy-window')"));
  const revParse = rules.find((r) => r.endsWith(" rev-parse:*)") && r.includes("integration")) ?? "";
  assert.equal(ruleCovers(revParse, `${integration} rev-parse HEAD`), true);
  const unquoted = integration.replace("'core", "core").replace("hooks'", "hooks");
  assert.equal(ruleCovers(revParse, `${unquoted} rev-parse HEAD`), false);
  const status = rules.find((r) => r.includes("status --porcelain")) ?? "";
  assert.equal(ruleCovers(status, "git -C '/tmp/x/My Code/app' status --porcelain -z"), true);
  assert.equal(ruleCovers(status, "git -C /tmp/x/My Code/app status --porcelain"), false);
});

test("no rule covers a push, reset, clean, stash, branch -D, an rm but the window's, or a git command elsewhere", () => {
  const rules = coordinatorRules(PATHS);
  const { workspace: W, repo: R, integration: I } = PATHS;
  for (const command of [
    "git push origin main",
    `git -C ${R} push origin main`,
    `git -C ${I} push`,
    "git reset --hard HEAD~1",
    `git -C ${R} reset --hard`,
    `git -C ${I} reset --hard`,
    "git clean -fdx",
    `git -C ${R} clean -fd`,
    "git stash",
    `git -C ${R} stash`,
    `git -C ${R} branch -D work/x`,
    `git -C ${I} branch -D factory/r0001`,
    `git -C ${R} checkout main`,
    `git -C ${R} switch main`,
    `git -C ${R} merge work/x`,
    `git -C ${R} commit -m x`,
    `git -C ${R}/ log`,
    "git -C /elsewhere log",
    "git -c core.pager=sh log",
    // A repo below the workspace or the worktree (a bare repo's files planted there), or a second -C.
    `git -C ${W}/notes -c core.hooksPath=${W}/.git/hooks status`,
    `git -C ${W} -C notes -c core.hooksPath=${W}/.git/hooks status`,
    `git -C ${I}/sub -c core.hooksPath=${R}/.git/hooks add -A`,
    `git -C ${W} -c core.hooksPath=${W}/.git/hooks -c core.fsmonitor=${W}/x.sh status`,
    "rm -rf ~",
    `rm ${W}/ledger/progress.md`,
    `rm ${W}/autonomy-window ${W}/factory.md`,
    "kill 123",
    "factory-upgrade",
    "cp /etc/hosts runs/x",
  ]) {
    assert.deepEqual(rules.filter((r) => ruleCovers(r, command)), [], command);
  }
});
