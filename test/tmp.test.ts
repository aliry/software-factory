import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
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
