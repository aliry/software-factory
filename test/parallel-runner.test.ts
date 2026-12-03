import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { writeStatus } from "../src/run/status.ts";
import { factory, record, runDir, runIn, until } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import type { FakeRecord } from "./helpers/fake-claude.ts";
import { tempDir } from "./helpers/tmp.ts";

const COMMIT = { path: "work.txt", content: "w\n" };
const HELD = "under parallel.builders: 1 (parallel.mode is off); start it again once one ends";

/**
 * A factory whose project block holds `lines` and whose owner's profile holds `profile` (none when
 * undefined), its stand-in worker held open until `go` is written.
 */
function gated(t: TestContext, lines: string[], profile?: string[]): { f: Factory; go: string } {
  const gate = tempDir(t);
  const go = join(gate, "go");
  t.after(() => {
    mkdirSync(gate, { recursive: true });
    writeFileSync(go, "");
  });
  const f = factory(t, {}, { lines });
  if (profile) writeProfile(f, profile);
  f.env.PATH = `${installFakeClaude(t, { commit: COMMIT, waitFor: go })}:${process.env.PATH ?? ""}`;
  return { f, go };
}

function writeProfile(f: Factory, lines: string[]): void {
  const dir = join(f.home, ".config/software-factory");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "profile.md"), `# Profile\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`);
}

async function started(f: Factory, id: string): Promise<FakeRecord> {
  const file = join(f.clone(id), ".factory-output/fake-record.json");
  await until(() => existsSync(file));
  return JSON.parse(readFileSync(file, "utf8")) as FakeRecord;
}

const runs = (f: Factory): string[] =>
  readdirSync(join(f.workspace, "runs"))
    .filter((n) => n.startsWith("r"))
    .sort();

/** Starts `n` runs of `role` one after another, each once the one before has its worker. */
async function startLive(f: Factory, role: string, n: number, from = 1): Promise<Promise<Ran>[]> {
  const out: Promise<Ran>[] = [];
  for (let i = 0; i < n; i++) {
    out.push(runIn(f, role));
    await started(f, `r${String(from + i).padStart(4, "0")}`);
  }
  return out;
}

/** A run that should be refused at once: fails, rather than waits, when it starts instead. */
async function refused(f: Factory, role: string): Promise<Ran> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${role} was not refused: it started`)), 20_000);
  });
  try {
    return await Promise.race([runIn(f, role), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function allDone(go: string, running: Promise<Ran>[]): Promise<void> {
  writeFileSync(go, "");
  for (const r of await Promise.all(running)) assert.equal(r.code, 0, r.stderr);
}

describe("the hold under off and the clamp under auto (spec 6.1)", { skip: process.platform !== "darwin" }, () => {
  test("off holds committing runs to one whatever parallel.builders says; the checks cap is untouched", async (t) => {
    const { f, go } = gated(t, ["parallel.builders: 3", "parallel.checks: 3"]);
    const live = await startLive(f, "builder", 1);
    const second = await refused(f, "builder");
    assert.equal(second.code, 75, second.stderr);
    assert.match(second.stderr, /parallel-cap/);
    assert.ok(second.stderr.includes(`1 live run(s) ${HELD}`), second.stderr);
    assert.deepEqual(runs(f), ["r0001"], "nothing is claimed");
    assert.equal(existsSync(f.clone("r0002")), false);
    live.push(...(await startLive(f, "verifier", 3, 2)));
    assert.deepEqual(runs(f), ["r0001", "r0002", "r0003", "r0004"]);
    await allDone(go, live);
  });

  test("off: a role of kind builder that says commits: false is recorded as committing and held to one", async (t) => {
    const role = "---\nname: ios-builder\nkind: builder\nclearance: open\ncommits: false\n---\n\nYou build.\n";
    const lines = ["parallel.builders: 3", "roles.ios-builder.model: opus", "roles.ios-builder.effort: high"];
    const { f, go } = gated(t, lines);
    writeFileSync(join(f.workspace, "roles/ios-builder.md"), role);
    const live = await startLive(f, "ios-builder", 1);
    assert.deepEqual([record(f, "r0001").kind, record(f, "r0001").commits], ["builder", true]);
    const builder = await refused(f, "builder");
    assert.equal(builder.code, 75, builder.stderr);
    assert.ok(builder.stderr.includes(HELD), builder.stderr);
    await allDone(go, live);
  });

  test("off: the project's parallel.checks: 5 lets five checks run, the profile's line no ceiling", async (t) => {
    const { f, go } = gated(t, ["parallel.checks: 5"], ["parallel.checks: 2"]);
    const live = await startLive(f, "verifier", 5);
    const sixth = await refused(f, "verifier");
    assert.equal(sixth.code, 75, sixth.stderr);
    assert.match(sixth.stderr, /5 live run\(s\) under parallel\.checks: 5; start it again once one ends/);
    await allDone(go, live);
  });

  test("auto: the profile's parallel.builders: 2 lets two builders run and refuses a third", async (t) => {
    const { f, go } = gated(t, [], ["parallel.mode: auto", "parallel.builders: 2"]);
    const live = await startLive(f, "builder", 2);
    const third = await refused(f, "builder");
    assert.equal(third.code, 75, third.stderr);
    assert.match(third.stderr, /2 live run\(s\) under parallel\.builders: 2; start it again once one ends/);
    await allDone(go, live);
  });

  test("auto: the project's parallel.builders: 9 is clamped to the profile's 2", async (t) => {
    const { f, go } = gated(t, ["parallel.builders: 9"], ["parallel.mode: auto", "parallel.builders: 2"]);
    const live = await startLive(f, "builder", 2);
    const third = await refused(f, "builder");
    assert.equal(third.code, 75, third.stderr);
    assert.ok(
      third.stderr.includes(
        "2 live run(s) under parallel.builders: 2 (clamped from 9 to the owner's profile); start it again once one ends",
      ),
      third.stderr,
    );
    await allDone(go, live);
  });

  test("auto: with no profile line for the cap, the project's 4 is clamped to the defaults' 1", async (t) => {
    const { f, go } = gated(t, ["parallel.builders: 4"], ["parallel.mode: auto"]);
    const live = await startLive(f, "builder", 1);
    const second = await refused(f, "builder");
    assert.equal(second.code, 75, second.stderr);
    assert.ok(
      second.stderr.includes(
        "1 live run(s) under parallel.builders: 1 (clamped from 4 to the defaults); start it again once one ends",
      ),
      second.stderr,
    );
    await allDone(go, live);
  });

  test("auto: a profile stage line parallel.builders: 5 is no ceiling", async (t) => {
    const profile = ["parallel.mode: auto", "stages.building.parallel.builders: 5"];
    const { f, go } = gated(t, ["stage: building"], profile);
    const live = await startLive(f, "builder", 1);
    const second = await refused(f, "builder");
    assert.equal(second.code, 75, second.stderr);
    assert.ok(second.stderr.includes("under parallel.builders: 1 (clamped from 5 to the defaults)"), second.stderr);
    await allDone(go, live);
  });

  test("a live record without a kind that says it commits, its role gone, counts under parallel.builders only", async (t) => {
    const f = factory(t, { commit: COMMIT }, { lines: ["parallel.builders: 3", "parallel.checks: 1"] });
    const dir = runDir(f, "r0001");
    mkdirSync(dir, { recursive: true });
    writeStatus(dir, {
      id: "r0001",
      role: "gone-role",
      model: "opus",
      effort: "high",
      base: "0".repeat(40),
      branch: "factory/r0001",
      clone: "/nowhere",
      startedAt: new Date().toISOString(),
      pid: process.pid,
      state: "running",
      fetched: false,
      integrity: [],
      commits: true,
    });
    const builder = await refused(f, "builder");
    assert.equal(builder.code, 75, builder.stderr);
    assert.ok(builder.stderr.includes(`1 live run(s) ${HELD}`), builder.stderr);
    const verifier = await runIn(f, "verifier");
    assert.equal(verifier.code, 0, verifier.stderr);
  });

  test("a live record whose kind isn't a role kind, or whose commits isn't true or false, counts under both caps (code M7)", async (t) => {
    for (const odd of [{ kind: "Builder" }, { kind: "reviewer", commits: "yes" }]) {
      const f = factory(t, { commit: COMMIT }, { lines: ["parallel.checks: 1"] });
      const dir = runDir(f, "r0001");
      mkdirSync(dir, { recursive: true });
      writeStatus(dir, {
        id: "r0001",
        role: "verifier",
        model: "opus",
        effort: "high",
        base: "0".repeat(40),
        branch: "factory/r0001",
        clone: "/nowhere",
        startedAt: new Date().toISOString(),
        pid: process.pid,
        state: "running",
        fetched: false,
        integrity: [],
        // A hand-edited or corrupt record: what no runner writes.
        ...(odd as object),
      });
      const builder = await refused(f, "builder");
      assert.equal(builder.code, 75, builder.stderr);
      assert.ok(builder.stderr.includes("1 live run(s) under parallel.builders: 1; start it again"), builder.stderr);
      const verifier = await refused(f, "verifier");
      assert.equal(verifier.code, 75, verifier.stderr);
      assert.ok(verifier.stderr.includes("1 live run(s) under parallel.checks: 1"), verifier.stderr);
    }
  });
});
