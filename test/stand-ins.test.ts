import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { installStandIn } from "./helpers/stand-in.ts";
import type { StandInRecord } from "./helpers/stand-in.ts";
import { gitEnv, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";

test("the stand-in copilot runs the shared behaviour, records what it got, and prints nothing", (t) => {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const bin = installStandIn(t, "copilot", { commit: { path: "a.txt", content: "a\n" } });
  const ran = spawnSync(join(bin, "copilot"), ["-p", "x"], { cwd: repo, env: gitEnv(home), encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, "");
  const shown = spawnSync("git", ["show", "HEAD:a.txt"], { cwd: repo, env: gitEnv(home), encoding: "utf8" });
  assert.equal(shown.stdout, "a\n");
  const record = JSON.parse(readFileSync(join(repo, ".factory-output/fake-record.json"), "utf8")) as StandInRecord;
  assert.deepEqual(record.argv, ["-p", "x"]);
});

test("both stand-ins share one bin folder, each with its own behaviour", (t) => {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const bin = tempDir(t);
  assert.equal(installStandIn(t, "claude", { exit: 3 }, bin), bin);
  assert.equal(installStandIn(t, "copilot", { exit: 4 }, bin), bin);
  for (const [cli, code] of [["claude", 3], ["copilot", 4]] as const) {
    const ran = spawnSync(join(bin, cli), ["-p", "x"], { cwd: repo, env: gitEnv(home), encoding: "utf8" });
    assert.equal(ran.status, code, `${cli}: ${ran.stderr}`);
  }
});
