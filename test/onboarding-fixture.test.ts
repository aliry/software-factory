import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { runBin } from "./helpers/cli.ts";
import { gitEnv, listing, tempDir, tempHome } from "./helpers/tmp.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import { copilotProgram } from "../src/engines/copilot.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(root, "test/trial/make-onboarding-fixture.ts");

/** Runs the fixture script with `args` under a temp HOME, and waits. */
function make(t: TestContext, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const home = tempHome(t);
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { env: gitEnv(home), cwd: home, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** A fresh fixture in a temp folder; returns its path. */
function fixture(t: TestContext): string {
  const dir = join(tempDir(t), "sf-onboard");
  const r = make(t, ["--dir", dir]);
  assert.equal(r.status, 0, r.stderr);
  return dir;
}

test("the fixture is a small Node CLI with no git, one failing test, a secret and a node_modules", (t) => {
  const dir = fixture(t);
  assert.ok(!existsSync(join(dir, ".git")), "the fixture has a .git");
  for (const p of [".env", "node_modules/left-pad/index.js", "package.json", "README.md", "CLAUDE.md"]) {
    assert.ok(existsSync(join(dir, p)), `${p} is missing`);
  }
  assert.match(readFileSync(join(dir, "src/triage.js"), "utf8"), /triage/);
  assert.match(readFileSync(join(dir, "CHANGELOG.md"), "utf8"), /SEC-2024-01/);

  // Its own suite, as `npm test` runs it, under a temp HOME and notes file. NODE_TEST_CONTEXT is
  // this runner's own, and would make the child report to it instead of printing TAP.
  const home = tempHome(t);
  const env: NodeJS.ProcessEnv = { ...gitEnv(home), NOTES_FILE: join(tempDir(t), "notes.json") };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], { cwd: dir, env, encoding: "utf8" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^# fail 1$/m);
  const pass = Number(/^# pass (\d+)$/m.exec(r.stdout)?.[1] ?? "0");
  assert.ok(pass >= 3, `only ${pass} tests passed`);
});

test("factory-init --git-preview flags its .env and node_modules/", (t) => {
  const dir = fixture(t);
  const home = tempHome(t);
  // The stand-in copilot shadows any real one.
  const bin = installStandIn(t, "copilot", {});
  const env: NodeJS.ProcessEnv = { ...gitEnv(home), TMPDIR: tempDir(t), PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` };
  assert.equal(copilotProgram(env), join(bin, "copilot"));
  const r = runBin("factory-init", ["--git-preview", dir], { env, cwd: home });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  assert.ok(lines.includes("secret? .env"), r.stdout);
  assert.ok(lines.includes("build? node_modules/"), r.stdout);
});

test("a second run into the same folder exits 65 and changes nothing", (t) => {
  const dir = fixture(t);
  const before = listing(dir);
  const r = make(t, ["--dir", dir]);
  assert.equal(r.status, 65);
  assert.match(r.stderr, /fixture-exists/);
  assert.deepEqual(listing(dir), before);

  const none = make(t, []);
  assert.equal(none.status, 64);
  assert.match(none.stderr, /usage: /);
});
