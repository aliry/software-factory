import { test } from "node:test";
import assert from "node:assert/strict";
import { FactoryError } from "../src/lib/errors.ts";
import { coordinatorRules, mergeSettings, ruleCovers } from "../src/init/permissions.ts";

const PATHS = {
  workspace: "/tmp/x/factories/demo",
  repo: "/tmp/x/repos/demo",
  integration: "/tmp/x/.factory-worktrees/demo/integration",
};

function throwsUnreadable(fn: () => unknown): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, "settings-unreadable");
    assert.equal(e.exitCode, 65);
    return true;
  });
}

test("coordinatorRules gives spec 8.2's prefixes in order, with the paths absolute, and the window's one exact rm", () => {
  const rules = coordinatorRules(PATHS);
  assert.deepEqual(rules.slice(0, 7), [
    "Bash(factory-run:*)",
    "Bash(factory-config:*)",
    "Bash(factory-guard:*)",
    "Bash(factory-metrics:*)",
    "Bash(factory-briefing:*)",
    "Bash(factory-plan:*)",
    "Bash(factory-upgrade --dry-run:*)",
  ]);
  assert.ok(rules.includes(`Bash(git -C ${PATHS.integration} branch -d:*)`));
  assert.ok(rules.includes(`Bash(git -C ${PATHS.repo} merge --ff-only:*)`));
  assert.ok(rules.includes(`Bash(git -C ${PATHS.repo} ls-files:*)`));
  assert.equal(rules.at(-1), `Bash(rm ${PATHS.workspace}/autonomy-window)`);
  assert.equal(new Set(rules).size, rules.length, "no rule twice");
  for (const rule of rules.slice(0, -1)) assert.match(rule, /^Bash\([^()]+:\*\)$/, rule);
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

  // No permissions at all: the rules and acceptEdits.
  const bare = mergeSettings({}, rules);
  assert.equal(bare.changed, true);
  assert.deepEqual(bare.settings, { permissions: { allow: rules, defaultMode: "acceptEdits" } });
  // Every rule there already, but no mode: still a change.
  const noMode = mergeSettings({ permissions: { allow: rules } }, rules);
  assert.equal(noMode.changed, true);
  assert.equal((noMode.settings.permissions as Record<string, unknown>).defaultMode, "acceptEdits");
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
  assert.ok(rules.includes("Bash(git -C /tmp/x/.factory-worktrees/app/integration log:*)"));
  assert.ok(rules.includes("Bash(rm '/tmp/x/it'\\''s/ws/autonomy-window')"));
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
