import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { gitEnv, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";

test("tempDir is realpathed and removed after the test", async (t) => {
  let dir = "";
  await t.test("inner", (inner) => {
    dir = tempDir(inner);
    assert.equal(realpathSync(dir), dir);
    assert.ok(existsSync(dir));
  });
  assert.ok(dir);
  assert.equal(existsSync(dir), false);
});

test("tempRepo is on main with one commit by the test identity", (t) => {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: repo, env: gitEnv(home), encoding: "utf8" }).trim();
  assert.equal(git("branch", "--show-current"), "main");
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  assert.equal(git("log", "-1", "--format=%an <%ae>"), "Test <test@example.invalid>");
});

test("a GIT_DIR or author in the parent environment doesn't redirect tempRepo's commits", (t) => {
  const decoy = join(tempDir(t), "decoy.git");
  const saved = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  process.env.GIT_DIR = decoy;
  process.env.GIT_WORK_TREE = decoy;
  process.env.GIT_AUTHOR_NAME = "Intruder";
  process.env.GIT_COMMITTER_EMAIL = "intruder@example.invalid";
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: repo, env: gitEnv(home), encoding: "utf8" }).trim();
  assert.equal(existsSync(decoy), false);
  assert.ok(existsSync(join(repo, ".git")));
  assert.equal(git("rev-parse", "--show-toplevel"), repo);
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  assert.equal(
    git("log", "-1", "--format=%an <%ae> / %cn <%ce>"),
    "Test <test@example.invalid> / Test <test@example.invalid>",
  );
});
