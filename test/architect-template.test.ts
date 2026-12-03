import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readTaskLines } from "../src/plan/task-lines.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const architect = readFileSync(join(root, "roles/architect.md"), "utf8");

/** The plan template: the lines between the role's ````markdown fence and its close. */
function template(): string[] {
  const lines = architect.split("\n");
  const start = lines.indexOf("````markdown");
  assert.ok(start >= 0, "architect.md has no ````markdown plan template");
  const end = lines.indexOf("````", start + 1);
  assert.ok(end > start, "the plan template's fence is not closed");
  return lines.slice(start + 1, end);
}

/** The template's example task, from its `### Task 1:` heading to the template's end. */
function exampleTask(): string[] {
  const lines = template();
  const at = lines.findIndex((l) => l.startsWith("### Task 1:"));
  assert.ok(at >= 0, "the template has no ### Task 1 heading");
  return lines.slice(at);
}

/** The backticked spans of a line. */
function spans(line: string): string[] {
  return [...line.matchAll(/`([^`]*)`/g)].map((m) => m[1] ?? "");
}

test("the template's task has Depends on and the optional Alone lines right after Interfaces", () => {
  const task = exampleTask();
  const iface = task.indexOf("**Interfaces:**");
  assert.ok(iface >= 0, "the task has no **Interfaces:** line");
  const after = task.slice(iface + 1);
  const depends = after.findIndex((l) => l.startsWith("**Depends on:**"));
  assert.ok(depends >= 0, "no **Depends on:** line after **Interfaces:**");
  assert.ok(
    after.slice(0, depends).every((l) => l === "" || /^\s*[-*] (?:Consumes|Produces):/.test(l) || /^\s+/.test(l)),
    "only the Interfaces bullets come between **Interfaces:** and **Depends on:**",
  );
  assert.match(after[depends] ?? "", /^\*\*Depends on:\*\* none$/);
  assert.match(after[depends + 1] ?? "", /^\[\*\*Alone:\*\* .+\]$/, "the optional Alone line follows Depends on");
  assert.ok(architect.includes("**Depends on:** Task 5, Task 6"), "the guidance shows a Depends on list");
});

test("the template's Files lines are paths in full, one to a span, nothing else in backticks", () => {
  const task = exampleTask();
  const files = task.filter((l) => /^- (?:Create|Modify|Test):/.test(l));
  assert.ok(files.length >= 3, "the template has its Create, Modify and Test lines");
  for (const line of files) {
    const found = spans(line);
    assert.equal(found.length, 1, `one span on ${line}`);
    for (const s of found) {
      assert.doesNotMatch(s, /\s/, `no space in ${s}`);
      assert.ok(s.includes("/"), `${s} is a path in full from the repo's root`);
    }
  }
  for (const s of ["each path in full from the repo's root", "one to a backticked span", "`./Makefile`", "nothing else in backticks"]) {
    assert.ok(architect.includes(s), `architect.md lacks ${s}`);
  }
});

test("the template's Interfaces bullets are Consumes or Produces, each name in backticks or none", () => {
  const task = exampleTask();
  const iface = task.indexOf("**Interfaces:**");
  const until = task.slice(iface + 1).findIndex((l) => l.startsWith("**Depends on:**"));
  const own = task.slice(iface + 1, iface + 1 + until).filter((l) => /^[-*] /.test(l));
  assert.ok(own.length >= 2, "the template has a Consumes and a Produces bullet");
  for (const b of own) {
    assert.match(b, /^- (?:Consumes|Produces): /, b);
    assert.ok(spans(b).length > 0 || /: none$/.test(b), `${b} names its interfaces in backticks or none`);
  }
  for (const s of ["`Consumes:` or `Produces:`", "each name in backticks, or `none`"]) {
    assert.ok(architect.includes(s), `architect.md lacks ${s}`);
  }
});

test("readTaskLines reads the template's example task with no barrier, and Alone only when the line is written", () => {
  const task = exampleTask();
  const lines = readTaskLines(task.join("\n"));
  assert.deepEqual(lines.barriers, []);
  assert.deepEqual(lines.dependsOn, []);
  assert.equal(lines.interfacesReadable, true);
  assert.ok(lines.produces.size > 0, "the example produces a name");
  const written = task.map((l) => (/^\[\*\*Alone:\*\*/.test(l) ? l.slice(1, -1) : l));
  assert.deepEqual(readTaskLines(written.join("\n")).barriers, ["alone"]);
});

test("the plan header says each task is reviewed before it is merged", () => {
  const lines = architect.split("\n");
  assert.ok(
    lines.includes("> This plan is built task by task: each task is implemented test-first and reviewed before it is merged."),
    "architect.md lacks the 0.4.0 plan header",
  );
  assert.ok(!architect.includes("reviewed before the next begins"), "the old header is gone");
});

test("the guidance keeps tasks parallel, the numbering serial, and dependencies installed per clone", () => {
  for (const s of [
    "keep a file to one task of a milestone where the work allows",
    "put a new dependency (the manifest and its lockfile) in an early task of its own",
    "gather the README, the changelog and similar shared documents into one late task",
    "the plan's numbering must stay a valid serial order",
    "names the command that installs its dependencies and the command that verifies it",
    "dependencies are installed in each clone of its own",
  ]) {
    assert.ok(architect.includes(s), `architect.md lacks ${s}`);
  }
});

test("the template's example task names its install and verify commands and says dependencies are installed per clone", () => {
  const task = exampleTask();
  const install = task.find((l) => l.startsWith("**Install:**"));
  assert.ok(install, "the example task has no **Install:** line");
  assert.ok(spans(install).length > 0, "the Install line names the command in backticks");
  assert.ok(install.includes("in each clone of its own"), "the Install line says dependencies are installed per clone");
  assert.ok(install.includes("never linked or shared"), "the Install line forbids a linked dependency folder");
  assert.ok(task.some((l) => /^Run: `.+`$/.test(l)), "the example task names its verify command");
  assert.ok(
    architect.includes("does every task name its install command and its verify command"),
    "the self-review checks every task names both commands",
  );
});

/** The guidance's bullet for the Files lines. */
function filesGuidance(): string {
  const line = architect.split("\n").find((l) => l.startsWith("- **Files:**"));
  assert.ok(line, "architect.md has no **Files:** guidance bullet");
  return line;
}

test("every root file in a Files line is written with ./, in the template, its guidance and the self-review", () => {
  const guidance = filesGuidance();
  assert.ok(guidance.includes("every file at the repo's root is written with `./`"), "the guidance says every root file takes ./");
  for (const s of ["`./README.md`", "`./CHANGELOG.md`", "`./package.json`", "`./Makefile`"]) {
    assert.ok(guidance.includes(s), `the Files guidance lacks ${s}`);
  }
  const files = exampleTask().filter((l) => /^- (?:Create|Modify|Test):/.test(l));
  assert.ok(
    files.some((l) => spans(l).some((s) => /^\.\/[^/]+$/.test(s))),
    "the example task shows a root file written with ./",
  );
  assert.ok(
    architect.includes("is every root file in a Files line written with `./`"),
    "the self-review checks root files are written with ./",
  );
});

test("readTaskLines reads the guidance's root files written with ./ with no barrier, and bare as a barrier", () => {
  const roots = spans(filesGuidance()).filter((s) => /^\.\/[^/]+\.[a-z]+$/.test(s));
  assert.ok(roots.includes("./README.md") && roots.includes("./package.json"), "the guidance shows ./README.md and ./package.json");
  const task = (names: string[]): string =>
    ["**Files:**", ...names.map((n) => `- Modify: \`${n}\``), "", "**Depends on:** none"].join("\n");
  const lines = readTaskLines(task(roots));
  assert.deepEqual(lines.barriers, []);
  assert.ok(lines.paths.includes("README.md") && lines.paths.includes("package.json"), "the root files are read as paths");
  const bare = readTaskLines(task(roots.map((s) => s.slice(2))));
  assert.ok(bare.barriers.includes("bare-name README.md"), "a bare root name is a barrier");
});

test("the self-review checks an Alone line has no brackets, and the guidance says what Consumes and Produces name", () => {
  assert.ok(
    architect.includes("does every Alone line start `**Alone:**`, with no brackets"),
    "the self-review checks the Alone line's brackets",
  );
  assert.ok(
    architect.includes(
      "`Consumes:` names what the task uses from earlier tasks and `Produces:` what later tasks rely on, each in backticks with its exact signature, or `none`",
    ),
    "the Interfaces guidance says what Consumes and Produces name",
  );
});
