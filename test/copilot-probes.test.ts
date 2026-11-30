import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { countToken, PROBES, redact, shapeOf } from "./probes/copilot-probes.ts";
import { SYNTHETIC_TOKEN, writeToken } from "./helpers/factory.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import { tempDir, tempHome } from "./helpers/tmp.ts";

const SCRIPT = join(import.meta.dirname, "probes/copilot-probes.ts");

/** The probe script, run with a temp HOME and the stand-in copilot first on PATH, whose every start touches `marker`. */
function probes(t: TestContext, args: string[], o: { token?: number } = {}) {
  const home = tempHome(t);
  const marker = join(tempDir(t), "spawned");
  const bin = installStandIn(t, "copilot", { shell: `touch '${marker}'` });
  if (o.token !== undefined) writeToken(home, `${SYNTHETIC_TOKEN}\n`, o.token);
  const out = join(tempDir(t), "out");
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
  const ran = spawnSync(process.execPath, [SCRIPT, ...args, "--out", out], { env, encoding: "utf8", timeout: 60_000 });
  return { ran, spawned: existsSync(marker), out };
}

test("shapeOf keeps names and drops values", () => {
  assert.equal(shapeOf('{"type":"x","data":{"a":1,"b":"v"}}'), "x data.a data.b");
  const secret = JSON.stringify({ type: "assistant.message", data: { content: SYNTHETIC_TOKEN, list: [{ k: SYNTHETIC_TOKEN }] } });
  const shape = shapeOf(secret);
  assert.ok(!shape.includes(SYNTHETIC_TOKEN), shape);
  assert.ok(shape.startsWith("assistant.message data.content"), shape);
  assert.equal(shapeOf(`not json ${SYNTHETIC_TOKEN}`), `(not json, ${`not json ${SYNTHETIC_TOKEN}`.length} bytes)`);
});

test("redact and countToken", () => {
  const text = `a ${SYNTHETIC_TOKEN} b user@example.invalid someone`;
  assert.equal(redact(text, SYNTHETIC_TOKEN, "someone"), "a <token> b <email> <user>");
  assert.equal(countToken("x".repeat(3) + SYNTHETIC_TOKEN + SYNTHETIC_TOKEN, SYNTHETIC_TOKEN), 2);
  assert.equal(countToken("xyz", SYNTHETIC_TOKEN), 0);
});

test("without --send, a probe that prompts spawns nothing", (t) => {
  const { ran, spawned, out } = probes(t, ["c6"]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(ran.stdout.includes("would send 6 prompt(s)"), ran.stdout);
  assert.equal(spawned, false, "the stand-in copilot was started");
  assert.ok(readFileSync(join(out, "C6.txt"), "utf8").includes("would send 6 prompt(s)"));
});

test("a probe that runs no prompt starts copilot (the marker's positive control)", (t) => {
  const { ran, spawned, out } = probes(t, ["c1"]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(spawned, true, "the stand-in copilot never started");
  assert.ok(existsSync(join(out, "C1.txt")));
});

test("a probe that needs the token refuses an unusable token file, naming why", (t) => {
  const { ran, spawned } = probes(t, ["c2", "--send", "--model", "claude-sonnet-0.test"], { token: 0o644 });
  assert.equal(ran.status, 65, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /chmod 600/);
  assert.ok(!(ran.stdout + ran.stderr).includes(SYNTHETIC_TOKEN));
  assert.equal(spawned, false, "the stand-in copilot was started");
});

test("PROBES covers every probe question but the manual ones", () => {
  assert.deepEqual([...PROBES.keys()], ["c1", "c2", "c3", "c5", "c6", "c8", "c9", "c10", "c11", "c13", "c14", "c15"]);
});
