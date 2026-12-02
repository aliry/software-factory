import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { FactoryError } from "../src/lib/errors.ts";
import { EXTENSION, checkDependencies, filesSpans, interfaceNames, readTaskLines } from "../src/plan/task-lines.ts";
import { readPlan, taskText } from "../src/plan/read.ts";
import { runBin } from "./helpers/cli.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The 0.3.0 plan, whose lines are this test's fixtures (spec 10.1 #6). */
const PLAN_030 = readFileSync(join(root, "docs/design/2026-11-29-engines-and-copilot-plan.md"), "utf8");
const lines030 = (n: number) => readTaskLines(taskText(PLAN_030, n));

/** A synthetic task, its heading then `body`'s lines. */
function task(...body: string[]): string {
  return ["### Task 1: Sample", "", ...body, ""].join("\n");
}

/** A complete task in the template's form: no barrier. */
const GOOD = [
  "**Files:**",
  "- Create: `src/units/table.ts`",
  "- Test: `test/units.test.ts`",
  "",
  "**Interfaces:**",
  "- Consumes: none",
  "- Produces: `toMetres(x: number): number`",
  "",
  "**Depends on:** none",
  "",
  "- [ ] **Step 1: Write the failing test.**",
];

function refusal(f: () => unknown, code: string): FactoryError {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, code);
    assert.equal(e.exitCode, 65);
    return e;
  }
  assert.fail(`expected ${code}`);
}

test("Files: only Create, Modify and Test lines are read, :<lines> dropped, spaced spans skipped, ./ dropped, a folder kept", () => {
  const l = readTaskLines(
    task(
      "**Files:**",
      "- Create: `src/a.ts`, `src/dir/`",
      "- Modify: `src/b.ts:123`, `src/c.ts:123-145` (a `## Unreleased` section), `./Makefile`, `./src/d.ts`",
      "- Delete: `src/gone.ts`",
      "- Test: `test/a.test.ts`",
      "",
      ...GOOD.slice(4),
    ),
  );
  assert.deepEqual(l.paths, ["src/a.ts", "src/dir/", "src/b.ts", "src/c.ts", "Makefile", "src/d.ts", "test/a.test.ts"]);
  assert.deepEqual(l.barriers, []);
  assert.deepEqual(filesSpans("- Modify: `# What this Copilot CLI version does, verified`, `src/x.ts`"), {
    paths: ["src/x.ts"],
    barriers: [],
  });
});

test("Files: the 0.3.0 plan's Task 11 line skips the spaced span and makes VERIFIED_COPILOT not-a-path", () => {
  const l = lines030(11);
  assert.deepEqual(l.paths, ["docs/verified-cli.md", "src/engines/copilot.ts", "test/engines.test.ts"]);
  assert.ok(l.barriers.includes("not-a-path VERIFIED_COPILOT"), l.barriers.join(", "));
  assert.ok(l.barriers.includes("no-depends"));
});

test("Bare names: the 0.3.0 plan's Task 13 reads them under test/fixtures/copilot/ and at the root", () => {
  const l = lines030(13);
  for (const p of [
    "test/fixtures/copilot/success.jsonl",
    "test/fixtures/copilot/not-logged-in.jsonl",
    "not-logged-in.jsonl",
    "test/fixtures/copilot/usage.json",
    "usage.json",
    "test/fixtures/copilot/usage-other-models.json",
  ]) {
    assert.ok(l.paths.includes(p), p);
  }
  assert.ok(!l.barriers.some((b) => b.startsWith("bare-name")), l.barriers.join(", "));
  for (const b of ["not-a-path plan-budget", "not-a-path rate-limit", "not-a-path bin"]) {
    assert.ok(l.barriers.includes(b), b);
  }
});

test("Bare names: the 0.3.0 plan's Task 23 reads package.json in .claude-plugin/ and at the root", () => {
  const l = lines030(23);
  for (const p of [".claude-plugin/marketplace.json", ".claude-plugin/package.json", "package.json", "package-lock.json"]) {
    assert.ok(l.paths.includes(p), p);
  }
  assert.ok(!l.barriers.some((b) => b.startsWith("bare-name")), l.barriers.join(", "));
});

test("Bare names: the 0.3.0 plan's Task 21's leading README.md is bare-name, and one after a folder is too", () => {
  const l = lines030(21);
  assert.ok(l.barriers.includes("bare-name README.md"), l.barriers.join(", "));
  assert.ok(l.paths.includes("README.md"));
  assert.ok(l.paths.includes("docs/design/design.md"));
  const f = filesSpans("- Create: `test/fixtures/`, `a.json`");
  assert.deepEqual(f.barriers, ["bare-name a.json"]);
  assert.ok(f.paths.includes("test/fixtures/"));
});

test("EXTENSION: a dot after the first character, then 1 to 10 letters or digits", () => {
  for (const s of ["a.json", "README.md", "JSON.parse", "x.1234567890"]) assert.ok(EXTENSION.test(s), s);
  for (const s of [".gitignore", "Makefile", "a.", "x.12345678901", "a.b-c"]) assert.ok(!EXTENSION.test(s), s);
});

test("Barriers: glob, no-files, no-depends and alone", () => {
  for (const g of ["src/*.ts", "src/?.ts", "src/[ab].ts"]) {
    assert.deepEqual(filesSpans(`- Modify: \`${g}\``).barriers, [`glob ${g}`]);
  }
  assert.ok(readTaskLines(task(...GOOD.slice(4))).barriers.includes("no-files"));
  const noPath = readTaskLines(task("**Files:**", "- Modify: `src/a.ts`", "- Test: the existing tests", "", ...GOOD.slice(4)));
  assert.ok(noPath.barriers.includes("no-files"));
  assert.deepEqual(readTaskLines(task(...GOOD)).barriers, []);
  const noDepends = readTaskLines(task(...GOOD.filter((l) => !l.startsWith("**Depends on:**"))));
  assert.deepEqual(noDepends.barriers, ["no-depends"]);
  assert.equal(noDepends.dependsOn, undefined);
  const alone = readTaskLines(task(...GOOD.slice(0, 9), "**Alone:** it parses untrusted input", ...GOOD.slice(9)));
  assert.equal(alone.alone, "it parses untrusted input");
  assert.deepEqual(alone.barriers, ["alone"]);
});

test("Interfaces: names are spans' leading identifiers, nested lines included, and a path names nothing", () => {
  const section = [
    "- Consumes: `readPlan`, `src/plan/read.ts`, `taskText(text, n)`",
    "- Produces: `copilotHome(runTmp)`, `JSON.parse`",
    "  - `nestedName` and `{ a: number }`",
    "",
    "  ```ts",
    "  const fenced = 1;",
    "  ```",
    "- Consumes: none",
  ].join("\n");
  const names = interfaceNames(section);
  assert.ok(names !== undefined);
  assert.deepEqual([...names.consumes].sort(), ["readPlan", "taskText"]);
  assert.deepEqual([...names.produces].sort(), ["copilotHome", "nestedName"]);
  const l = readTaskLines(task(...GOOD));
  assert.equal(l.interfacesReadable, true);
  assert.deepEqual([...l.produces], ["toMetres"]);
  assert.deepEqual([...l.consumes], []);
});

test("Interfaces: prose, 'Produces in', another bullet, a bare bullet or no section is unreadable", () => {
  for (const section of [
    "The tool gains a reader.",
    "- Produces in `src/engines/copilot.ts`:",
    "- Each piece below is exported.\n- Produces: `x`",
    "- Produces: a reader",
    "- Produces: `x`\n\nAnd some prose.",
    "",
  ]) {
    assert.equal(interfaceNames(section), undefined, section);
  }
  // Unreadable is a barrier only without a readable Depends on line.
  const prose = ["**Interfaces:**", "The tool gains a reader."];
  const withDepends = readTaskLines(task(...GOOD.slice(0, 4), ...prose, "", ...GOOD.slice(8)));
  assert.equal(withDepends.interfacesReadable, false);
  assert.deepEqual(withDepends.barriers, []);
  const without = readTaskLines(task(...GOOD.slice(0, 4), ...prose, "", ...GOOD.slice(10)));
  assert.deepEqual(without.barriers, ["no-depends", "unreadable-interfaces"]);
  const noSection = readTaskLines(task(...GOOD.slice(0, 4), ...GOOD.slice(10)));
  assert.equal(noSection.interfacesReadable, false);
  assert.ok(noSection.barriers.includes("unreadable-interfaces"));
  // The 0.3.0 plan's Task 12 has a bullet that is neither.
  assert.equal(lines030(12).interfacesReadable, false);
});

test("Depends on: none and the three list forms; lines in a code fence are not read", () => {
  const fencedFiles = readTaskLines(task(GOOD[0] ?? "", GOOD[1] ?? "", "```md", "- Create: `src/fenced.ts`", "```", ...GOOD.slice(2)));
  assert.deepEqual(fencedFiles.paths, ["src/units/table.ts", "test/units.test.ts"]);
  const onlyFenced = readTaskLines(task("**Files:**", "```md", "- Create: `src/fenced.ts`", "```", ...GOOD.slice(3)));
  assert.deepEqual(onlyFenced.paths, []);
  assert.ok(onlyFenced.barriers.includes("no-files"));
  const dep = (v: string) => readTaskLines(task(...GOOD.slice(0, 8), `**Depends on:** ${v}`)).dependsOn;
  assert.deepEqual(dep("none"), []);
  assert.deepEqual(dep("Task 5, Task 6"), [5, 6]);
  assert.deepEqual(dep("Task 5 and Task 6"), [5, 6]);
  assert.deepEqual(dep("Task 2, Task 5 and Task 6"), [2, 5, 6]);
  const fenced = readTaskLines(task(...GOOD.slice(0, 8), "```md", "**Depends on:** Task 9", "**Alone:** no", "```"));
  assert.equal(fenced.dependsOn, undefined);
  assert.equal(fenced.alone, undefined);
  refusal(() => readTaskLines(task("**Depends on:** Task 5 or Task 6")), "dependency-unreadable");
});

/** A plan of two milestones whose tasks carry `deps[n]` as their Depends on line, when given. */
function depsPlan(deps: Record<number, string | string[]>): string {
  const out = ["# Sample Plan", ""];
  for (const [m, tasks] of [[1, [1, 2]], [2, [3, 4]]] as const) {
    out.push(`## Milestone ${m}: M${m}`, "");
    for (const n of tasks) {
      out.push(`### Task ${n}: T${n}`, "", "**Files:**", `- Modify: \`src/t${n}.ts\``, "");
      const d = deps[n];
      for (const line of d === undefined ? [] : Array.isArray(d) ? d : [d]) out.push(`**Depends on:** ${line}`, "");
    }
  }
  return out.join("\n");
}

test("checkDependencies: earlier tasks of any milestone pass; a task with no line passes", () => {
  const text = depsPlan({ 2: "Task 1", 3: "none", 4: "Task 1, Task 2 and Task 3" });
  checkDependencies(readPlan(text), text);
});

test("checkDependencies refuses forward, missing and unreadable lines, naming the line", () => {
  const cases: [Record<number, string | string[]>, string, number][] = [
    [{ 2: "Task 2" }, "dependency-forward", 15],
    [{ 2: "Task 1 and Task 3" }, "dependency-forward", 15],
    [{ 3: "Task 9" }, "dependency-missing", 22],
    [{ 2: "Tasks 1" }, "dependency-unreadable", 15],
    [{ 2: "" }, "dependency-unreadable", 15],
    [{ 2: ["Task 1", "none"] }, "dependency-unreadable", 17],
  ];
  for (const [deps, code, line] of cases) {
    const text = depsPlan(deps);
    const e = refusal(() => checkDependencies(readPlan(text), text), code);
    assert.match(e.message, new RegExp(`^line ${line}: `), `${code}: ${e.message}`);
  }
});

function check(t: TestContext, text: string) {
  const dir = tempDir(t);
  writeFileSync(join(dir, "plan.md"), text);
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir };
  return runBin("factory-plan", ["check", "plan.md"], { cwd: dir, env });
}

test("factory-plan check refuses each dependency refusal with 65, and passes a plan with none", (t) => {
  for (const [deps, code] of [
    [{ 1: "Task 2" }, "dependency-forward"],
    [{ 4: "Task 7" }, "dependency-missing"],
    [{ 4: "Task 7 or so" }, "dependency-unreadable"],
  ] as const) {
    const r = check(t, depsPlan(deps));
    assert.equal(r.status, 65, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, new RegExp(`^factory-plan: ${code}: line \\d+: `));
  }
  const r = check(t, depsPlan({ 2: "Task 1" }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /plan: 2 milestone\(s\), 4 task\(s\)/);
});

test("factory-plan check passes the 0.3.0 plan, and refuses a Depends on line naming a Task 13a, which is no task heading (R138)", (t) => {
  const ok = check(t, PLAN_030);
  assert.equal(ok.status, 0, ok.stderr);
  const text = [
    "# Sample Plan",
    "",
    "## Milestone 1: M1",
    "",
    "### Task 13a: T13a",
    "",
    "**Files:**",
    "- Modify: `src/a.ts`",
    "",
    "### Task 14: T14",
    "",
    "**Files:**",
    "- Modify: `src/b.ts`",
    "",
    "**Depends on:** Task 13a",
    "",
  ].join("\n");
  const refused = check(t, text);
  assert.equal(refused.status, 65, refused.stderr);
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /^factory-plan: dependency-unreadable: line 15: /);
});
