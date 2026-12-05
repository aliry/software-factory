import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACCOUNT_FIELDS_UNWRITABLE, API_AUTH_METHODS, RATE_LIMIT_STATUSES, claudeEngine } from "../src/engines/claude.ts";
import { copilotEngine } from "../src/engines/copilot.ts";
import { BUDGET_UNITS } from "../src/engines/engine.ts";
import type { BudgetUnit, Engine } from "../src/engines/engine.ts";

/*
 * R149 (spec 10.3 #4): an engine's probe-set constants say no more than its recorded verdicts do.
 * Each is read from the verdict block under its probe's heading in `docs/verified-cli.md` (R148).
 */

/** One part's line of a verdict block: `- <part>[ (units: <list>)]: <verdict>`. */
interface Part {
  pass: boolean;
  units: string[];
}

/** The verdict block's parts under the `## <probe>.` heading of `doc`; none when there is no such block. */
function verdictParts(doc: string, probe: string): Map<string, Part> {
  const parts = new Map<string, Part>();
  const sections = doc.split(/^(?=## )/m);
  const section = sections.find((s) => s.startsWith(`## ${probe}. `));
  if (section === undefined) return parts;
  const lines = section.split("\n");
  const start = lines.findIndex((l) => /^\*\*Verdict\b/.test(l));
  if (start < 0) return parts;
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("- ")) break;
    const m = /^- (.+?)(?: \(units: ([^)]*)\))?: (.*)$/.exec(line);
    if (m === null) continue;
    const [, name = "", units = "", verdict = ""] = m;
    // Only a PASS passes: FAIL, `not run: …` and NOT YET RUN don't.
    const pass = /^PASS\b/.test(verdict) && !/NOT YET RUN/.test(verdict);
    const list = units.split(",").map((u) => u.trim()).filter((u) => u !== "" && u !== "none");
    parts.set(name, { pass, units: list });
  }
  return parts;
}

/** What `e`'s constants say beyond `parts`' PASS lines; empty when nothing. */
function overClaims(e: Pick<Engine, "name" | "stallMeaningful" | "metered">, parts: Map<string, Part>, unitsByPass: (meter: Part) => readonly string[]): string[] {
  const out: string[] = [];
  if (e.stallMeaningful && parts.get("silence")?.pass !== true) out.push(`${e.name}: stallMeaningful without its silence PASS`);
  const meter = parts.get("meter");
  const passed = meter?.pass === true ? unitsByPass(meter) : [];
  for (const unit of e.metered) if (!passed.includes(unit)) out.push(`${e.name}: metered ${unit} without its meter PASS naming it`);
  return out;
}

const DOC = readFileSync(new URL("../docs/verified-cli.md", import.meta.url), "utf8");

/** Q30's meter is Claude's tokens: Claude has no other unit (5.6.3). */
const claudeUnits = (): readonly BudgetUnit[] => ["tokens"];
/** C21's meter line names its units, `meter (units: …)`. */
const copilotUnits = (meter: Part): readonly string[] => meter.units;

test("the reader takes each part of a verdict block; FAIL, not run and NOT YET RUN don't pass", () => {
  const doc = [
    "## Q99. Something?",
    "",
    "**Verdict (2026-12-03, Claude Code 9.9.9):**",
    "- meter: PASS",
    "- silence: NOT YET RUN",
    "- steering: FAIL",
    "- other: not run: something",
    "",
    "- late: PASS",
    "## C99. Else?",
    "**Verdict (2026-12-03, GitHub Copilot CLI 9.9.9):**",
    "- meter (units: tokens, premium-requests): PASS",
    "- silence: PASS",
  ].join("\n");
  const q = verdictParts(doc, "Q99");
  assert.deepEqual([...q.keys()], ["meter", "silence", "steering", "other"]);
  assert.deepEqual([...q.values()].map((p) => p.pass), [true, false, false, false]);
  assert.deepEqual(verdictParts(doc, "C99").get("meter"), { pass: true, units: ["tokens", "premium-requests"] });
  assert.equal(verdictParts(doc, "Q98").size, 0);
  assert.equal(verdictParts("## Q99. No block\n- meter: PASS\n", "Q99").size, 0);
});

test("a constant saying more than its PASS line fails", () => {
  const passed = new Map([["silence", { pass: true, units: [] }], ["meter", { pass: true, units: ["premium-requests"] }]]);
  const notYet = new Map([["silence", { pass: false, units: [] }], ["meter", { pass: false, units: ["tokens"] }]]);
  const e = { name: "x", stallMeaningful: true, metered: ["tokens"] as const };
  assert.deepEqual(overClaims(e, passed, copilotUnits), ["x: metered tokens without its meter PASS naming it"]);
  assert.deepEqual(overClaims(e, notYet, copilotUnits), ["x: stallMeaningful without its silence PASS", "x: metered tokens without its meter PASS naming it"]);
  assert.deepEqual(overClaims(e, new Map(), claudeUnits), ["x: stallMeaningful without its silence PASS", "x: metered tokens without its meter PASS naming it"]);
  assert.deepEqual(overClaims({ name: "x", stallMeaningful: false, metered: [] }, notYet, claudeUnits), []);
});

test("Claude's constants say no more than Q30's verdict", () => {
  const q30 = verdictParts(DOC, "Q30");
  assert.ok(q30.has("meter") && q30.has("silence"), "Q30's verdict block names meter and silence");
  assert.deepEqual(overClaims(claudeEngine, q30, claudeUnits), []);
});

test("Copilot's constants say no more than C21's verdict", () => {
  const c21 = verdictParts(DOC, "C21");
  assert.ok(c21.has("meter") && c21.has("silence"), "C21's verdict block names meter and silence");
  for (const unit of c21.get("meter")?.units ?? []) assert.ok(BUDGET_UNITS.some((u) => u === unit), unit);
  assert.deepEqual(overClaims(copilotEngine, c21, copilotUnits), []);
});

test("the shipped constants are what the records allow (milestone 0's gate)", () => {
  const q30 = verdictParts(DOC, "Q30");
  const c21 = verdictParts(DOC, "C21");
  assert.equal(claudeEngine.stallMeaningful, q30.get("silence")?.pass);
  assert.deepEqual(claudeEngine.metered, q30.get("meter")?.pass === true ? ["tokens"] : []);
  assert.equal(copilotEngine.stallMeaningful, c21.get("silence")?.pass);
  assert.deepEqual(copilotEngine.metered, c21.get("meter")?.pass === true ? c21.get("meter")?.units : []);
  // As recorded on 2026-12-03.
  assert.deepEqual([claudeEngine.stallMeaningful, claudeEngine.metered, copilotEngine.stallMeaningful, copilotEngine.metered], [true, ["tokens"], true, []]);
});

test("steerable says no more than Q31's and C22's steering verdicts, as shipped (5.6.4)", () => {
  const q31 = verdictParts(DOC, "Q31");
  const c22 = verdictParts(DOC, "C22");
  assert.ok(q31.has("steering") && c22.has("steering"), "Q31's and C22's verdict blocks name steering");
  if (claudeEngine.steerable) assert.equal(q31.get("steering")?.pass, true, "Claude is steerable only with Q31 steering PASS");
  if (copilotEngine.steerable) assert.equal(c22.get("steering")?.pass, true, "Copilot is steerable only with C22 steering PASS");
  // As recorded on 2026-12-03.
  assert.deepEqual([claudeEngine.steerable, copilotEngine.steerable], [true, false]);
});

/** The text after `- <part>: ` for each line of `probe`'s verdict block, by part (R148's record lines among them). */
function verdictLines(doc: string, probe: string): Map<string, string> {
  const out = new Map<string, string>();
  const section = doc.split(/^(?=## )/m).find((s) => s.startsWith(`## ${probe}. `));
  const lines = section?.split("\n") ?? [];
  const start = lines.findIndex((l) => /^\*\*Verdict\b/.test(l));
  if (start < 0) return out;
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("- ")) break;
    const m = /^- ([^:]+): (.*)$/.exec(line);
    if (m !== null) out.set(m[1] ?? "", (m[2] ?? "").trim());
  }
  return out;
}

/** A record line's list: its names separated by `,`, `none` for none. */
const listOf = (v: string | undefined): string[] =>
  (v ?? "").split(",").map((x) => x.trim()).filter((x) => x !== "" && x !== "none");

/** A cloud provider's `authMethod`, which `API_AUTH_METHODS` never lists (spec 5.6.7, review 6, p2). */
const CLOUD = /bedrock|vertex|foundry|cloud/i;

test("the reserve's constants say no more than Q34's verdict (R149)", () => {
  const q34 = verdictParts(DOC, "Q34");
  const lines = verdictLines(DOC, "Q34");
  assert.ok(q34.has("account") && q34.has("method") && lines.has("statuses") && lines.has("api-auth-methods"), "Q34's verdict block");
  if (ACCOUNT_FIELDS_UNWRITABLE) assert.equal(q34.get("account")?.pass, true, "ACCOUNT_FIELDS_UNWRITABLE without Q34's account PASS");
  if (q34.get("method")?.pass === true) assert.deepEqual([...API_AUTH_METHODS], listOf(lines.get("api-auth-methods")));
  else assert.deepEqual(API_AUTH_METHODS, []);
  for (const m of API_AUTH_METHODS) {
    assert.ok(m !== "none" && m !== "claude.ai" && !CLOUD.test(m), `API_AUTH_METHODS lists ${m}`);
  }
  const statuses = new Set(["allowed", "allowed_warning", "rejected", ...listOf(lines.get("statuses"))]);
  assert.deepEqual(new Set(RATE_LIMIT_STATUSES), statuses);
  assert.equal(RATE_LIMIT_STATUSES.length, statuses.size);
  // As recorded on 2026-12-03 (milestone 0's gate): account FAIL, method FAIL, statuses: allowed.
  assert.deepEqual([ACCOUNT_FIELDS_UNWRITABLE, API_AUTH_METHODS, [...RATE_LIMIT_STATUSES].sort()], [false, [], ["allowed", "allowed_warning", "rejected"]]);
});

test("the record-line reader takes each line's text", () => {
  const doc = ["## Q99. X?", "**Verdict (2026-12-03, Claude Code 9.9.9):**", "- account: FAIL", "- statuses: allowed, allowed_soon", "- api-auth-methods: none", "", "- late: x"].join("\n");
  const lines = verdictLines(doc, "Q99");
  assert.deepEqual([...lines.keys()], ["account", "statuses", "api-auth-methods"]);
  assert.deepEqual(listOf(lines.get("statuses")), ["allowed", "allowed_soon"]);
  assert.deepEqual(listOf(lines.get("api-auth-methods")), []);
});
