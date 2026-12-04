import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { knownRoles, loadConfig, roleStall, validate } from "../src/config/resolve.ts";
import { claudeEngine } from "../src/engines/claude.ts";
import { copilotEngine } from "../src/engines/copilot.ts";
import type { Engine } from "../src/engines/engine.ts";
import { ENGINES } from "../src/engines/index.ts";
import { layout } from "../src/lib/paths.ts";
import { builderRoles } from "../src/run/roles.ts";
import { runWorker } from "../src/run/worker.ts";
import { factory, record, runIn } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import { tempDir } from "./helpers/tmp.ts";

const darwin = { skip: process.platform !== "darwin" };
const COMMIT = { path: "work.txt", content: "w\n" };

/** Claude, with silence shown or not as the test says. */
const claudeWith = (stallMeaningful: boolean): Engine => ({ ...claudeEngine, stallMeaningful });

/** Claude whose stand-in sleeps `sleeps` (`STAND_IN_SLEEPS`, set as a control: the worker's environment passes nothing else). */
const claudeSleeping = (sleeps: string): Engine => ({
  ...claudeEngine,
  stallMeaningful: true,
  controlEnv: (r, l) => ({ ...claudeEngine.controlEnv(r, l), STAND_IN_SLEEPS: sleeps }),
});

/** Writes the owner's profile under the factory's HOME, a factory block of `lines`. */
function profileOf(f: Factory, lines: string[]): void {
  const file = layout({ HOME: f.home }).profileFile;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `# Profile\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`);
}

// ---------------------------------------------------------------------------------------------
// The keys

/** A workspace holding `lines` (after a valid project's) as its factory block, loaded. */
function settings(t: TestContext, lines: string[]): ReturnType<typeof loadConfig> {
  const home = tempDir(t);
  const workspace = tempDir(t);
  const block = ["project: demo", "repo: ~/code/demo", "stage: building", "shape: product", ...lines].join("\n");
  writeFileSync(join(workspace, "factory.md"), `# Settings\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
  return loadConfig(workspace, layout({ HOME: home }));
}

function problems(c: ReturnType<typeof loadConfig>): string[] {
  const l = layout({ HOME: c.workspace });
  return validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot), ENGINES);
}

test("stall.minutes is 15 in the defaults; a role's stall-minutes wins over it", (t) => {
  const c = settings(t, []);
  assert.deepEqual(c.values.get("stall.minutes"), { value: "15", source: "defaults" });
  assert.deepEqual(roleStall(c, "builder"), { minutes: 15, from: "defaults" });
  const both = settings(t, ["stall.minutes: 20", "roles.builder.stall-minutes: 7"]);
  assert.deepEqual(problems(both), []);
  assert.deepEqual(roleStall(both, "builder"), { minutes: 7, from: "roles.builder.stall-minutes@project" });
  assert.deepEqual(roleStall(both, "verifier"), { minutes: 20, from: "project" });
  // With no line at all, 15.
  both.values.delete("stall.minutes");
  assert.deepEqual(roleStall(both, "verifier"), { minutes: 15, from: "defaults" });
});

test("a stage's stall lines: from names the stage and the layer", (t) => {
  const staged = settings(t, ["stages.building.stall.minutes: 9", "stages.building.roles.builder.stall-minutes: 4"]);
  assert.deepEqual(problems(staged), []);
  assert.deepEqual(roleStall(staged, "builder"), { minutes: 4, from: "roles.builder.stall-minutes@stage:building@project" });
  assert.deepEqual(roleStall(staged, "verifier"), { minutes: 9, from: "stage:building@project" });
});

test("the stall keys take a whole number from 1 to 999: 0 and 1000 are bad-value", (t) => {
  for (const key of ["stall.minutes", "roles.builder.stall-minutes"]) {
    for (const v of ["1", "999"]) assert.deepEqual(problems(settings(t, [`${key}: ${v}`])), [], `${key}: ${v}`);
    for (const v of ["0", "1000"]) {
      assert.deepEqual(problems(settings(t, [`${key}: ${v}`])), [`bad-value: ${key} = ${v}  (project)`], `${key}: ${v}`);
    }
  }
  assert.throws(() => roleStall(settings(t, ["roles.builder.stall-minutes: 1000"]), "builder"), /roles\.builder\.stall-minutes is 1000/);
});

// ---------------------------------------------------------------------------------------------
// The record and the dry run

test("stallMinutes goes in the record where silence is shown: from stall.minutes, and from a role's line, which wins", darwin, async (t) => {
  const f = factory(t, { commit: COMMIT }, { lines: ["stall.minutes: 20"] });
  const r = await runIn(f, "builder", [], { engines: [claudeWith(true), copilotEngine] });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(record(f, "r0001").stallMinutes, 20);

  const g = factory(t, { commit: COMMIT }, { lines: ["stall.minutes: 20"] });
  profileOf(g, ["roles.builder.stall-minutes: 7"]);
  const s = await runIn(g, "builder", [], { engines: [claudeWith(true), copilotEngine] });
  assert.equal(s.code, 0, s.stderr);
  const rec = record(g, "r0001");
  assert.equal(rec.stallMinutes, 7);
  assert.equal(typeof rec.longestSilenceS, "number");
});

test("no stallMinutes where silence isn't shown; longestSilenceS all the same", darwin, async (t) => {
  const f = factory(t, { commit: COMMIT });
  const r = await runIn(f, "builder", [], { engines: [claudeWith(false), copilotEngine] });
  assert.equal(r.code, 0, r.stderr);
  const rec = record(f, "r0001");
  assert.equal("stallMinutes" in rec, false);
  assert.equal(typeof rec.longestSilenceS, "number");
});

test("the record's longestSilenceS is the worker's: 2 for sleeps [0, 2, 0]", darwin, async (t) => {
  const f = factory(t, { commit: COMMIT });
  const r = await runIn(f, "builder", [], { engines: [claudeSleeping("[0, 2, 0]"), copilotEngine] });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(record(f, "r0001").longestSilenceS, 2);
});

test("a fault after the worker: the failed record still has longestSilenceS", darwin, async (t) => {
  const f = factory(t, { commit: COMMIT });
  const r = await runIn(f, "builder", [], {
    engines: [claudeSleeping("[0, 2, 0]"), copilotEngine],
    faultAt: (at) => {
      if (at === "worker-exited") throw new Error("a fault after the worker");
    },
  });
  assert.equal(r.code, 1, r.stderr);
  const rec = record(f, "r0001");
  assert.equal(rec.state, "failed");
  assert.equal(rec.longestSilenceS, 2);
});

test("the dry run's stall line: the limit and its source, or none where silence isn't shown", darwin, async (t) => {
  const f = factory(t);
  const on = await runIn(f, "builder", ["--dry-run"], { engines: [claudeWith(true), copilotEngine] });
  assert.equal(on.code, 0, on.stderr);
  assert.match(on.stdout, /^stall: 15 min {2}\(defaults\)$/m);
  const off = await runIn(f, "builder", ["--dry-run"], { engines: [claudeWith(false), copilotEngine] });
  assert.equal(off.code, 0, off.stderr);
  assert.match(off.stdout, /^stall: none {2}\(claude: silence isn't shown while it runs\)$/m);
  const g = factory(t, {}, { lines: ["roles.builder.stall-minutes: 7"] });
  const role = await runIn(g, "builder", ["--dry-run"], { engines: [claudeWith(true), copilotEngine] });
  assert.match(role.stdout, /^stall: 7 min {2}\(roles\.builder\.stall-minutes@project\)$/m);
});

// ---------------------------------------------------------------------------------------------
// The runner's measure

/** Runs `argv` through `runWorker` with `env`'s additions, and returns its `longestSilenceS` once drained. */
async function silence(t: TestContext, argv: string[], extra: Record<string, string> = {}): Promise<number> {
  const bin = installFakeClaude(t, {});
  const profileFile = join(tempDir(t), "profile.sb");
  writeFileSync(profileFile, "(version 1)\n(allow default)\n");
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: tempDir(t), ...extra };
  const w = await runWorker(argv, { profileFile, env, cwd: tempDir(t), runDir: tempDir(t) });
  assert.equal(w.code, 0);
  assert.equal(await w.drain(), 0);
  return w.longestSilenceS;
}

test("longestSilenceS: 2 s before the first line, 3 s between two, 1 s before the exit is 3", darwin, async (t) => {
  // The stand-in writes its init line and its result: the gap between them is the longest.
  assert.equal(await silence(t, ["claude", "-p", "--model", "sonnet"], { STAND_IN_SLEEPS: "[2, 3, 1]" }), 3);
});

test("longestSilenceS: the gap before the first line, or after the last, counts when it is the longest", darwin, async (t) => {
  const claude = ["claude", "-p", "--model", "sonnet"];
  assert.equal(await silence(t, claude, { STAND_IN_SLEEPS: "[3, 1, 1]" }), 3);
  assert.equal(await silence(t, claude, { STAND_IN_SLEEPS: "[1, 1, 3]" }), 3);
});

test("longestSilenceS uses a monotonic clock: a wall clock that stands still changes nothing", darwin, async (t) => {
  t.mock.method(Date, "now", () => 0);
  assert.equal(await silence(t, ["/bin/sh", "-c", "sleep 2"]), 2);
});

test("longestSilenceS: a worker that writes nothing and sleeps 2 s has 2", darwin, async (t) => {
  assert.equal(await silence(t, ["/bin/sh", "-c", "sleep 2"]), 2);
});
