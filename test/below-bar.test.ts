import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { appendWaiver } from "../src/bar/waivers.ts";
import { recordProject } from "../src/config/repo-record.ts";
import { layout } from "../src/lib/paths.ts";
import { assertNothingCreated, factory, PROJECT, record, runIn } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { gitEnv } from "./helpers/tmp.ts";

/*
 * `below-bar` in the runner (spec 5.1.2, 5.2; S40, S41; 10.1 #3): a library role's run below its
 * floor is refused before a run id is claimed, unless its work's waivers lower that floor.
 */

const TAIL = "; only the owner can lower it, for one work";
const SECURITY_LOW = `factory-run: below-bar: security-reviewer at medium is below its floor, high${TAIL}\n`;
const SAID = "this export is for me alone, on this laptop";

/** A test factory whose workspace records its project, with `waivers/<project>/` made. */
function barFactory(t: TestContext): Factory & { waivers: string } {
  const f = factory(t);
  recordProject(f.workspace, PROJECT, gitEnv(f.home));
  const waivers = join(layout({ HOME: f.home }).configRoot, "waivers", PROJECT);
  mkdirSync(waivers, { recursive: true, mode: 0o700 });
  return { ...f, waivers };
}

function waive(f: Factory, slug: string, items: string[], kind: "waive" | "restore" = "waive"): void {
  const ev = kind === "waive" ? { at: "", kind, items, said: SAID } : { at: "", kind, items };
  appendWaiver(layout({ HOME: f.home }), PROJECT, slug, ev);
}

function profileOf(f: Factory, lines: string[]): void {
  const file = layout({ HOME: f.home }).profileFile;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `# Profile\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`);
}

async function refused(f: Factory, role: string, extra: string[], line: string | RegExp): Promise<void> {
  const r = await runIn(f, role, extra);
  assert.equal(r.code, 65, r.stderr);
  if (typeof line === "string") assert.equal(r.stderr, line);
  else assert.match(r.stderr, line);
  assert.equal(r.stdout, "");
  assertNothingCreated(f);
}

async function passes(f: Factory, role: string, extra: string[], id: string): Promise<void> {
  const r = await runIn(f, role, extra);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(record(f, id).state, "done");
}

describe("below-bar", () => {
  test("a run below its floor is refused with nothing claimed, and the next run takes r0001", async (t) => {
    const f = barFactory(t);
    await refused(f, "security-reviewer", ["--effort", "medium"], SECURITY_LOW);
    await refused(f, "verifier", ["--model", "sonnet"], `factory-run: below-bar: verifier at sonnet is below its floor, opus${TAIL}\n`);
    await refused(f, "security-reviewer", ["--model", "opus"], /below-bar: security-reviewer at opus at high is below its floor, fable at high;/);
    await passes(f, "verifier", [], "r0001");
  });

  test("the work's waiver at or below what the run asks lowers the floor; another slug's or a restored one doesn't", async (t) => {
    const f = barFactory(t);
    const run = ["--effort", "medium", "--work", "notesexport"];
    waive(f, "otherwork", ["effort:security-reviewer=medium"]);
    await refused(f, "security-reviewer", run, SECURITY_LOW);

    waive(f, "notesexport", ["effort:security-reviewer=medium"]);
    await passes(f, "security-reviewer", run, "r0001");
    waive(f, "notesexport", ["effort:security-reviewer=medium"], "restore");
    const r = await runIn(f, "security-reviewer", run);
    assert.equal(r.code, 65, r.stderr);
    assert.equal(r.stderr, SECURITY_LOW);
    assert.deepEqual(readdirSync(join(f.workspace, "runs")).filter((n) => n !== "reserve.json"), ["r0001"]);

    waive(f, "notesexport", ["effort:security-reviewer=low"]);
    await passes(f, "security-reviewer", run, "r0002");
  });

  test("a run with no --work reads no waivers", async (t) => {
    const f = barFactory(t);
    for (const slug of ["notesexport", "otherwork"]) waive(f, slug, ["effort:security-reviewer=low"]);
    writeFileSync(join(f.waivers, "broken.md"), "not a waivers file\n");
    await refused(f, "security-reviewer", ["--effort", "medium"], SECURITY_LOW);
    await passes(f, "security-reviewer", [], "r0001");
  });

  test("a raise passes, Opus at xhigh passes on a Fable role, and so does the Fable rule's move", async (t) => {
    const f = barFactory(t);
    await passes(f, "security-reviewer", ["--effort", "max"], "r0001");
    await passes(f, "security-reviewer", ["--effort", "xhigh", "--model", "opus"], "r0002");
    profileOf(f, ["engines.claude.fable: none"]);
    await passes(f, "security-reviewer", [], "r0003");
    await passes(f, "security-reviewer", ["--effort", "medium"], "r0004");
    assert.deepEqual([record(f, "r0004").model, record(f, "r0004").effort], ["opus", "xhigh"]);
  });

  test("bad-waiver and waiver-unreadable refuse a run with --work", async (t) => {
    const f = barFactory(t);
    const run = ["--work", "notesexport"];
    const file = join(f.waivers, "notesexport.md");
    writeFileSync(file, "not a waivers file\n");
    await refused(f, "security-reviewer", run, /^factory-run: bad-waiver: .*notesexport\.md:1: /);

    const elsewhere = join(f.home, "elsewhere.md");
    writeFileSync(elsewhere, "# Waivers: notesexport\n");
    rmSync(file);
    symlinkSync(elsewhere, file);
    await refused(f, "security-reviewer", run, /^factory-run: waiver-unreadable: /);
    assert.ok(existsSync(elsewhere));
  });

  test("the dry run refuses as the real run does", async (t) => {
    const f = barFactory(t);
    await refused(f, "security-reviewer", ["--effort", "medium", "--dry-run"], SECURITY_LOW);
    waive(f, "notesexport", ["effort:security-reviewer=medium"]);
    const r = await runIn(f, "security-reviewer", ["--effort", "medium", "--work", "notesexport", "--dry-run"]);
    assert.equal(r.code, 0, r.stderr);
    assertNothingCreated(f);
  });
});
