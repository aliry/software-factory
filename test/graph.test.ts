import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { FactoryError } from "../src/lib/errors.ts";
import { MANIFEST_GROUPS, formatGraph, graphMilestone, openGraph, plainGraph } from "../src/plan/graph.ts";
import type { GraphInput, MilestoneGraph } from "../src/plan/graph.ts";
import { readPlan, taskText } from "../src/plan/read.ts";
import { readTaskLines } from "../src/plan/task-lines.ts";
import type { TaskLines } from "../src/plan/task-lines.ts";
import { runBin } from "./helpers/cli.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The 0.3.0 plan (acceptance 10.3 #3). */
const PLAN_030 = readFileSync(join(root, "docs/design/2026-11-29-engines-and-copilot-plan.md"), "utf8");

/** A synthetic task. `files` undefined: no Files list; `iface` undefined: Consumes and Produces from the lists. */
interface T {
  n: number;
  files?: string[];
  consumes?: string[];
  produces?: string[];
  iface?: string[];
  depends?: string;
  alone?: string;
}

function taskBody(t: T): string[] {
  const out = [`### Task ${t.n}: T${t.n}`, ""];
  if (t.files !== undefined) out.push("**Files:**", ...t.files.map((f) => `- Modify: \`${f}\``), "");
  const names = (list: string[] | undefined) => (list === undefined || list.length === 0 ? "none" : list.map((x) => `\`${x}\``).join(", "));
  out.push("**Interfaces:**", ...(t.iface ?? [`- Consumes: ${names(t.consumes)}`, `- Produces: ${names(t.produces)}`]), "");
  if (t.depends !== undefined) out.push(`**Depends on:** ${t.depends}`, "");
  if (t.alone !== undefined) out.push(`**Alone:** ${t.alone}`, "");
  out.push("- [ ] **Step 1: Do it.**", "");
  return out;
}

function planText(milestones: { n: number; tasks: T[] }[]): string {
  const out = ["# Sample Plan", ""];
  for (const m of milestones) out.push(`## Milestone ${m.n}: M${m.n}`, "", ...m.tasks.flatMap(taskBody));
  return out.join("\n");
}

/** One milestone's GraphInput, read from the plan's text as the tools read it. */
function inputOf(text: string, milestone: number, o: { merged?: number[]; dropped?: number[]; shared?: string[] } = {}): GraphInput {
  const m = readPlan(text).milestones.find((x) => x.n === milestone);
  assert.ok(m !== undefined);
  const tasks = m.tasks.map((t) => t.n);
  const lines = new Map<number, TaskLines>(tasks.map((n) => [n, readTaskLines(taskText(text, n))]));
  return {
    milestone: String(milestone),
    tasks,
    lines,
    merged: new Set(o.merged ?? []),
    dropped: new Set(o.dropped ?? []),
    sharedFiles: o.shared ?? [],
  };
}

/** A plain task in the template's form: a file of its own, no barrier. */
const plain = (n: number, extra: Partial<T> = {}): T => ({ n, files: [`src/t${n}.ts`], depends: "none", ...extra });

function graphOf(tasks: T[], o: { merged?: number[]; dropped?: number[]; shared?: string[] } = {}): MilestoneGraph {
  const text = planText([{ n: 1, tasks }]);
  return graphMilestone(inputOf(text, 1, o), () => true);
}

const linesOf = (g: MilestoneGraph, prefix: RegExp) => formatGraph(g).split("\n").filter((l) => prefix.test(l));
const edgeLines = (g: MilestoneGraph) => linesOf(g, /^edge /);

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

test("a stated edge prints stated; an interface edge consumes <name>, unstated when the plan didn't state it", () => {
  const g = graphOf([
    plain(1, { produces: ["toMetres"] }),
    plain(2, { depends: "Task 1" }),
    plain(3, { consumes: ["toMetres(x)"] }),
    plain(4, { consumes: ["toMetres"], depends: "Task 1" }),
  ]);
  assert.deepEqual(edgeLines(g), ["edge 1 2 stated", "edge 1 3 consumes toMetres, unstated", "edge 1 4 stated, consumes toMetres"]);
  assert.deepEqual(
    g.edges.map((e) => [e.from, e.to, e.unstated]),
    [
      [1, 2, false],
      [1, 3, true],
      [1, 4, false],
    ],
  );
});

test("a file edge: a path shared case-insensitively, and a folder covering a path under it", () => {
  const g = graphOf([
    plain(1, { files: ["src/Units/Table.ts", "docs/api/"] }),
    plain(2, { files: ["src/units/table.ts"] }),
    plain(3, { files: ["docs/api/units.md"] }),
    plain(4, { files: ["docs/apis.md", "src/units/table.tsx"] }),
  ]);
  assert.deepEqual(edgeLines(g), ["edge 1 2 file src/Units/Table.ts, unstated", "edge 1 3 file docs/api/units.md, unstated"]);
});

test("shared: each manifest group in one folder, and a manifest with a lockfile in another folder is not shared", () => {
  for (const group of MANIFEST_GROUPS) {
    const [manifest, ...locks] = group;
    assert.ok(manifest !== undefined && locks.length > 0);
    for (const lock of locks) {
      const g = graphOf([plain(1, { files: [`web/${manifest}`] }), plain(2, { files: [`web/${lock}`] })]);
      assert.deepEqual(edgeLines(g), [`edge 1 2 shared web/${manifest}, unstated`], `${manifest} with ${lock}`);
    }
  }
  const g = graphOf([plain(1, { files: ["./package.json"] }), plain(2, { files: ["web/package-lock.json"] })]);
  assert.deepEqual(edgeLines(g), []);
  // Two lockfiles of one group share it too.
  const locks = graphOf([plain(1, { files: ["./yarn.lock"] }), plain(2, { files: ["./package-lock.json"] })]);
  assert.deepEqual(edgeLines(locks), ["edge 1 2 shared package.json, unstated"]);
});

test("shared: two paths under a folder named migrations; one entry of parallel.shared-files", () => {
  const g = graphOf([plain(1, { files: ["db/Migrations/0001_init.sql"] }), plain(2, { files: ["db/migrations/0002_units.sql"] }), plain(3, { files: ["other/migrations/0001.sql"] })]);
  assert.deepEqual(edgeLines(g), ["edge 1 2 shared db/Migrations/, unstated"]);
  const s = graphOf(
    [plain(1, { files: ["test/helpers/fixtures.ts"] }), plain(2, { files: ["docs/api/a.md"] }), plain(3, { files: ["docs/api/b.md", "test/helpers/"] })],
    { shared: ["docs/api/", "test/helpers/fixtures.ts"] },
  );
  assert.deepEqual(edgeLines(s), [
    "edge 1 3 file test/helpers/fixtures.ts, shared test/helpers/fixtures.ts, unstated",
    "edge 2 3 shared docs/api/, unstated",
  ]);
});

test("parallel.shared-files entries are checked before use: an option, a pathspec magic, a non-canonical path or a control character is bad-config", () => {
  for (const entry of ["-x", "--all", ":(glob)src", ":/", "../x", "a/../b", "./x", "a/./b", "a//b", "/etc/passwd", "a\nb", "a\tb", "a\u0000b", "a\u007fb", "", "src/*.ts", "~/x"]) {
    const e = refusal(() => graphOf([plain(1), plain(2)], { shared: [entry] }), "bad-config");
    assert.match(e.message, /parallel\.shared-files/);
  }
  assert.equal(edgeLines(graphOf([plain(1), plain(2)], { shared: ["docs/api/", "Makefile", ".github/workflows/"] })).length, 0);
});

test("an edge's reasons come together on its line, and no unstated for a task whose Interfaces are unreadable but whose Depends on is", () => {
  const g = graphOf([
    plain(1, { files: ["src/a.ts", "./package.json"], produces: ["parse"] }),
    plain(2, { files: ["src/a.ts", "./package-lock.json"], consumes: ["parse"], depends: "Task 1" }),
    // Prose Interfaces naming `parse`: unreadable, so no names; its Depends on carries the edge.
    plain(3, { files: ["src/c.ts"], iface: ["Uses `parse` from Task 1."], depends: "none" }),
  ]);
  assert.deepEqual(edgeLines(g), ["edge 1 2 stated, file src/a.ts, consumes parse, shared package.json"]);
  assert.equal(g.barriers.has(3), false);
  assert.equal(g.edges.some((e) => e.to === 3), false);
});

test("each barrier reason is printed on its barrier line, and a barrier has a wave to itself", () => {
  const g = graphOf([
    plain(1),
    plain(2),
    plain(3, { depends: undefined }),
    plain(4, { alone: "it parses untrusted input" }),
    plain(5, { files: ["README.md"] }),
    plain(6, { files: ["VERIFIED_COPILOT"] }),
    plain(7, { files: ["src/*.ts"] }),
    plain(8, { files: undefined }),
    { n: 9, files: ["src/t9.ts"], iface: ["Some prose."] },
    plain(10),
    plain(11),
  ]);
  assert.deepEqual(linesOf(g, /^barrier /), [
    "barrier 3 no-depends",
    "barrier 4 alone",
    "barrier 5 bare-name README.md",
    "barrier 6 not-a-path VERIFIED_COPILOT, no-files",
    "barrier 7 glob src/*.ts",
    "barrier 8 no-files",
    "barrier 9 no-depends, unreadable-interfaces",
  ]);
  assert.deepEqual(g.waves, [[1, 2], [3], [4], [5], [6], [7], [8], [9], [10, 11]]);
  assert.deepEqual(edgeLines(g), []);
});

test("plan text on the graph's lines is printed with its control characters escaped, and the shared-files refusal escapes its entry (code M9)", () => {
  const g = graphOf([
    plain(1, { files: ["src/a\u202eb.ts"] }),
    plain(2, { files: ["src/a\u202eb.ts"], depends: "Task 1" }),
    plain(3, { files: ["VERIFIED\u001b[2J"] }),
    plain(4, { files: ["src/\u2066*.ts"] }),
  ]);
  const out = formatGraph(g);
  assert.doesNotMatch(out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  assert.deepEqual(edgeLines(g), ["edge 1 2 stated, file src/a\\u202eb.ts"]);
  assert.deepEqual(linesOf(g, /^barrier /), ["barrier 3 not-a-path VERIFIED\\u001b[2J, no-files", "barrier 4 glob src/\\u2066*.ts"]);

  const e = refusal(() => graphOf([plain(1)], { shared: ["a\u0085b"] }), "bad-config");
  assert.equal(e.message, 'parallel.shared-files: "a\\u0085b" is not a canonical repo path');
});

test("a barrier waits for every earlier task and every later one waits for it", () => {
  const g = graphOf([plain(1), plain(2), plain(3, { alone: "why" }), plain(4), plain(5)]);
  assert.deepEqual(g.waves, [[1, 2], [3], [4, 5]]);
  assert.deepEqual(linesOf(g, /^wave /), ["wave 1: 1 2", "wave 2: 3", "wave 3: 4 5"]);
});

test("waves are the longest-path layering, in task order; a merged task is in none and has no edge", () => {
  const g = graphOf(
    [plain(1), plain(2, { depends: "Task 1" }), plain(3, { depends: "Task 2" }), plain(4, { depends: "Task 1" }), plain(5, { depends: "Task 3 and Task 4" }), plain(6)],
    { merged: [1] },
  );
  assert.deepEqual(g.tasks, [2, 3, 4, 5, 6]);
  assert.deepEqual(g.waves, [[2, 4, 6], [3], [5]]);
  assert.deepEqual(edgeLines(g), ["edge 2 3 stated", "edge 3 5 stated", "edge 4 5 stated"]);
});

test("a dropped task keeps its edges; it and its dependents, directly or not, are in no wave", () => {
  const g = graphOf(
    [plain(1), plain(2), plain(3, { depends: "Task 2" }), plain(4, { depends: "Task 3" }), plain(5), plain(6, { depends: "Task 1" })],
    { dropped: [2] },
  );
  assert.deepEqual(g.held, ["dropped 2", "held 3 waits-for 2", "held 4 waits-for 2"]);
  assert.deepEqual(g.waves, [[1, 5], [6]]);
  assert.deepEqual(edgeLines(g), ["edge 1 6 stated", "edge 2 3 stated", "edge 3 4 stated"]);
  const out = formatGraph(g).split("\n");
  assert.ok(out.indexOf("dropped 2") < out.indexOf("edge 1 6 stated"));
});

test("an unmerged dependency of an earlier milestone holds its task, as a barrier, and every later task of the milestone", () => {
  const text = planText([
    { n: 1, tasks: [plain(1), plain(2)] },
    { n: 2, tasks: [plain(3), plain(4, { depends: "Task 2" }), plain(5), plain(6, { depends: "Task 1" })] },
  ]);
  const g = openGraph(text, new Set([1]), new Set([2]), []);
  assert.ok(g !== undefined);
  assert.equal(g.milestone, "2");
  assert.deepEqual(g.barriers.get(4), ["unmerged-dependency 2"]);
  assert.deepEqual(g.held, ["dropped 2", "held 4 unmerged-dependency 2", "held 5 waits-for 4", "held 6 waits-for 4"]);
  assert.deepEqual(g.waves, [[3]]);
  assert.match(formatGraph(g), /^barrier 4 unmerged-dependency 2$/m);
  // Merged, it holds nothing.
  const merged = openGraph(text, new Set([1, 2]), new Set(), []);
  assert.deepEqual(merged?.held, []);
  assert.deepEqual(merged?.waves, [[3, 4, 5, 6]]);
});

test("only the first open milestone: one with a task neither merged nor dropped", () => {
  const text = planText([
    { n: 1, tasks: [plain(1), plain(2)] },
    { n: 2, tasks: [plain(3), plain(4)] },
    { n: 3, tasks: [plain(5)] },
  ]);
  const first = openGraph(text, new Set(), new Set(), []);
  assert.equal(first?.milestone, "1");
  assert.deepEqual(first?.tasks, [1, 2]);
  const second = openGraph(text, new Set([1]), new Set([2]), []);
  assert.equal(second?.milestone, "2");
  assert.deepEqual(second?.tasks, [3, 4]);
  assert.doesNotMatch(formatGraph(second as MilestoneGraph), /\b5\b/);
  assert.equal(openGraph(text, new Set([1, 2, 3, 4, 5]), new Set(), []), undefined);
});

/** Spec 5.4's synthetic unit-conversion plan. */
const UNITCONV = planText([
  { n: 1, tasks: [plain(1), plain(2), plain(3), plain(4)] },
  {
    n: 2,
    tasks: [
      { n: 5, files: ["src/units/length.ts", "test/length.test.ts"], produces: ["toMetres"], depends: "Task 2" },
      { n: 6, files: ["src/units/mass.ts", "test/mass.test.ts"], produces: ["toGrams"], depends: "Task 2" },
      { n: 7, files: ["src/cli.ts", "test/cli.test.ts"], consumes: ["toMetres"], depends: "Task 5" },
      { n: 8, files: ["src/format.ts", "./package.json"], produces: ["formatQuantity"], depends: "none" },
      {
        n: 9,
        files: ["src/cli.ts", "test/cli.test.ts", "./README.md"],
        consumes: ["toGrams", "formatQuantity"],
        depends: "Task 6 and Task 8",
        alone: "it changes how the CLI parses untrusted input",
      },
    ],
  },
]);

test("spec 5.4's unitconv example prints exactly its edge, barrier and wave lines", () => {
  const g = openGraph(UNITCONV, new Set([1, 2, 3, 4]), new Set(), []);
  assert.ok(g !== undefined);
  assert.deepEqual(formatGraph(g).split("\n").filter((l) => /^(edge|barrier|wave) /.test(l)), [
    "edge 5 7 stated, consumes toMetres",
    "edge 6 9 stated, consumes toGrams",
    "edge 7 9 file src/cli.ts, file test/cli.test.ts, unstated",
    "edge 8 9 stated, consumes formatQuantity",
    "barrier 9 alone",
    "wave 1: 5 6 8",
    "wave 2: 7",
    "wave 3: 9",
  ]);
  assert.match(formatGraph(g), /^milestone 2: tasks 5 6 7 8 9$/m);
});

test("the plain form prints every milestone after a line of its own, as if every earlier one were merged, the same twice", () => {
  const text = planText([
    { n: 1, tasks: [plain(1), plain(2)] },
    { n: 2, tasks: [plain(3, { depends: "Task 1" }), plain(4, { depends: "Task 2" })] },
  ]);
  const out = plainGraph(text);
  assert.equal(
    out,
    [
      "milestone 1",
      "milestone 1: tasks 1 2",
      "wave 1: 1 2",
      "milestone 2",
      "milestone 2: tasks 3 4",
      "wave 1: 3 4",
      "",
    ].join("\n"),
  );
  assert.doesNotMatch(out, /unmerged-dependency|held|dropped/);
  assert.equal(plainGraph(text), out);
  const unitconv = plainGraph(UNITCONV);
  assert.equal(plainGraph(UNITCONV), unitconv);
  assert.match(unitconv, /^milestone 2\nmilestone 2: tasks 5 6 7 8 9\nedge 5 7 stated, consumes toMetres\n/m);
});

test("a plan with no dependency lines gives waves of one, in plan order", () => {
  const text = planText([
    { n: 1, tasks: [plain(1, { depends: undefined }), plain(2, { depends: undefined }), plain(3, { depends: undefined })] },
    { n: 2, tasks: [plain(4, { depends: undefined }), plain(5, { depends: undefined })] },
  ]);
  const waves = plainGraph(text)
    .split("\n")
    .filter((l) => l.startsWith("wave ") || l.startsWith("milestone "));
  assert.deepEqual(waves, [
    "milestone 1",
    "milestone 1: tasks 1 2 3",
    "wave 1: 1",
    "wave 2: 2",
    "wave 3: 3",
    "milestone 2",
    "milestone 2: tasks 4 5",
    "wave 1: 4",
    "wave 2: 5",
  ]);
});

/** A small seeded generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const POOL = [
  "src/a.ts",
  "src/A.ts",
  "src/b.ts",
  "src/dir/",
  "src/dir/c.ts",
  "test/a.test.ts",
  "test/b.test.ts",
  "./package.json",
  "./package-lock.json",
  "web/package.json",
  "web/yarn.lock",
  "./go.mod",
  "./go.sum",
  "db/migrations/0001.sql",
  "db/migrations/0002.sql",
  "docs/api/x.md",
  "README.md",
  "VERIFIED_COPILOT",
  "src/*.ts",
];
const NAMES = ["toMetres", "toGrams", "parse", "format"];

test("generated plans: plan order is a valid serial order of the edges, and no two tasks of a wave share an edge", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed);
    const pick = <X>(list: readonly X[]): X => list[Math.floor(r() * list.length)] as X;
    const milestones: { n: number; tasks: T[] }[] = [];
    let n = 0;
    for (let m = 1, count = 1 + Math.floor(r() * 3); m <= count; m++) {
      const tasks: T[] = [];
      for (let k = 0, size = 1 + Math.floor(r() * 6); k < size; k++) {
        n++;
        const files = r() < 0.05 ? undefined : Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(POOL));
        const earlier = Array.from({ length: n - 1 }, (_, i) => i + 1).filter(() => r() < 0.25);
        const depends = r() < 0.1 ? undefined : earlier.length === 0 ? "none" : earlier.map((d) => `Task ${d}`).join(", ");
        tasks.push({
          n,
          files: files === undefined ? undefined : [...new Set(files)],
          consumes: NAMES.filter(() => r() < 0.2),
          produces: NAMES.filter(() => r() < 0.2),
          depends,
          alone: r() < 0.05 ? "why" : undefined,
        });
      }
      milestones.push({ n: m, tasks });
    }
    const text = planText(milestones);
    assert.equal(plainGraph(text), plainGraph(text));
    for (const m of milestones) {
      const all = m.tasks.map((t) => t.n);
      const merged = all.filter(() => r() < 0.15);
      const dropped = all.filter((t) => !merged.includes(t) && r() < 0.1);
      const input = inputOf(text, m.n, { merged, dropped });
      const g = graphMilestone(input, (x) => x % 2 === 0 || r() < 0.8);
      const order = new Map(all.map((t, i) => [t, i]));
      const waveOf = new Map<number, number>();
      g.waves.forEach((w, i) => w.forEach((t) => waveOf.set(t, i)));
      const where = `seed ${seed}, milestone ${m.n}`;
      for (const e of g.edges) {
        assert.ok((order.get(e.from) ?? -1) < (order.get(e.to) ?? -1), `${where}: edge ${e.from} ${e.to} goes back`);
        assert.ok(!merged.includes(e.from) && !merged.includes(e.to), `${where}: an edge of a merged task`);
        const a = waveOf.get(e.from);
        const b = waveOf.get(e.to);
        if (b !== undefined) assert.ok(a !== undefined && a < b, `${where}: edge ${e.from} ${e.to} within or against the waves`);
      }
      const inWaves = g.waves.flat();
      assert.equal(new Set(inWaves).size, inWaves.length, `${where}: a task in two waves`);
      for (const t of inWaves) {
        assert.ok(!merged.includes(t) && !dropped.includes(t), `${where}: ${t} merged or dropped in a wave`);
        assert.ok(!g.held.some((l) => l.startsWith(`held ${t} `)), `${where}: held ${t} in a wave`);
      }
      for (const t of g.tasks) {
        const held = g.held.some((l) => l.startsWith(`held ${t} `)) || dropped.includes(t);
        assert.equal(waveOf.has(t), !held, `${where}: ${t} is in a wave iff not held or dropped`);
      }
      for (const w of g.waves) {
        assert.deepEqual([...w].sort((x, y) => (order.get(x) ?? 0) - (order.get(y) ?? 0)), w, `${where}: a wave out of task order`);
        if (w.some((t) => g.barriers.has(t))) assert.equal(w.length, 1, `${where}: a barrier shares wave ${w.join(" ")}`);
        for (const e of g.edges) assert.ok(!(w.includes(e.from) && w.includes(e.to)), `${where}: ${e.from} and ${e.to} share an edge and a wave`);
      }
    }
  }
});

/** The 0.3.0 plan with `**Depends on:** Task 11` added to Tasks 12, 13 and 14, before each one's Step 1. */
function plan030WithDepends(): string {
  const lines = PLAN_030.split("\n");
  let task = 0;
  const out: string[] = [];
  for (const line of lines) {
    const head = /^### Task (\d+)/.exec(line);
    if (head !== null) task = Number(head[1]);
    if ([12, 13, 14].includes(task) && line.startsWith("- [ ] **Step 1")) out.push("**Depends on:** Task 11", "");
    out.push(line);
  }
  return out.join("\n");
}

test("acceptance 10.3 #3: the 0.3.0 plan with Depends on: Task 11 on Tasks 12, 13 and 14", () => {
  const text = plan030WithDepends();
  const out = plainGraph(text);
  const blocks = out.split(/^milestone \d+\n/m);
  const m4 = blocks.find((b) => b.startsWith("milestone 4: "));
  assert.ok(m4 !== undefined, out);
  const g = graphMilestone(inputOf(text, 4), () => true);
  const waveOf = (t: number) => g.waves.findIndex((w) => w.includes(t));
  for (const t of [11, 12, 13, 14]) assert.deepEqual(g.waves[waveOf(t)], [t], `Task ${t} has a wave of its own`);
  assert.ok(waveOf(11) < waveOf(12) && waveOf(12) < waveOf(13) && waveOf(13) < waveOf(14));
  const b11 = g.barriers.get(11) ?? [];
  assert.ok(b11.includes("no-depends"), b11.join(", "));
  assert.ok(b11.some((b) => b.startsWith("not-a-path ")), b11.join(", "));
  for (const [from, to] of [
    [12, 13],
    [12, 14],
    [13, 14],
  ] as const) {
    const line: string | undefined = m4.split("\n").find((l) => l.startsWith(`edge ${from} ${to} `));
    assert.ok(line !== undefined, `no edge ${from} ${to}:\n${m4}`);
    assert.match(line, /\bfile src\/engines\/copilot\.ts\b/);
    assert.match(line, /\bfile test\/engines\.test\.ts\b/);
  }
  const b13 = g.barriers.get(13) ?? [];
  for (const span of ["plan-budget", "rate-limit", "bin"]) assert.ok(b13.includes(`not-a-path ${span}`), b13.join(", "));
  const l13 = readTaskLines(taskText(text, 13));
  assert.ok(l13.paths.includes("test/fixtures/copilot/not-logged-in.jsonl"));
  assert.ok(l13.paths.includes("test/fixtures/copilot/usage.json"));
  for (const t of [12, 14]) {
    assert.equal(readTaskLines(taskText(text, t)).interfacesReadable, false, `Task ${t}'s Interfaces`);
    assert.equal(g.barriers.has(t), false, `Task ${t} is no barrier: ${(g.barriers.get(t) ?? []).join(", ")}`);
  }
});

function graphCli(t: TestContext, text: string) {
  const dir = tempDir(t);
  writeFileSync(join(dir, "plan.md"), text);
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir };
  return runBin("factory-plan", ["graph", "plan.md"], { cwd: dir, env });
}

test("factory-plan graph <plan> prints the plain form, and refuses the dependency refusals as check does", (t) => {
  const ok = graphCli(t, UNITCONV);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, plainGraph(UNITCONV));
  assert.equal(ok.stderr, "");
  for (const [deps, code] of [
    ["Task 3", "dependency-forward"],
    ["Task 9", "dependency-missing"],
    ["Task 1 or so", "dependency-unreadable"],
  ] as const) {
    const r = graphCli(t, planText([{ n: 1, tasks: [plain(1), plain(2, { depends: deps }), plain(3)] }]));
    assert.equal(r.status, 65, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, new RegExp(`^factory-plan: ${code}: line \\d+: `));
  }
  const two = planText([{ n: 1, tasks: [plain(1), { ...plain(2), alone: "x" }] }]).replace("**Alone:** x", "**Depends on:** none");
  const r = graphCli(t, two);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-plan: dependency-unreadable: /);
});

test("factory-plan graph takes a plan and nothing else", (t) => {
  for (const args of [["graph"], ["graph", "plan.md", "extra"], ["graph", "plan.md", "--out", "briefs/f"]]) {
    const dir = tempDir(t);
    writeFileSync(join(dir, "plan.md"), UNITCONV);
    const r = runBin("factory-plan", args, { cwd: dir, env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir } });
    assert.equal(r.status, 64, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, /usage: factory-plan check <plan> \| task <plan> <n> --out <file> \| task --work <slug> <n> --out <file> \| graph <plan> \| graph --work <slug>\n/);
  }
});

test("the README's factory-plan bullet says what graph prints and refuses", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.ok(readme.includes("`graph` prints each milestone's edges, barriers and waves, as if every earlier milestone were merged: a draft's view, never the source of a wave."));
  assert.ok(readme.includes("It refuses what `check` refuses, a `Depends on` line naming a later task or a task the plan lacks, or one that is malformed, included."));
});
