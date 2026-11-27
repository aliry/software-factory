import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { USAGE, parseTallyArgs } from "../src/board/cli.ts";
import { readTally, tally } from "../src/board/tally.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { runBin } from "./helpers/cli.ts";
import { registerWorkspace } from "./helpers/factory.ts";
import { listing, tempDir } from "./helpers/tmp.ts";

const HEADER = ["| seat | round 1 | round 2 | undo ranks |", "|---|---|---|---|"];

/** A synthetic `tally.md` (R79): the title, the options line, and one table per question. */
function tallyText(options: string, questions: { finding?: string; rows: string[] }[]): string {
  const lines = ["# D0001 tally", "", `options: ${options}`, ""];
  for (const q of questions) {
    if (q.finding !== undefined) lines.push(`## ${q.finding}`, "");
    lines.push(...HEADER, ...q.rows, "");
  }
  return lines.join("\n");
}

const UNANIMOUS = [
  "| r0011 board-product | B | — | A2 B1 C3 |",
  "| r0012 board-architecture | B | — | A3 B1 C2 |",
  "| r0013 board-risk | B | — | A1 B2 C3 |",
];

const MAJORITY = [
  "| r0011 board-product | A | A | A1 B2 C3 |",
  "| r0012 board-architecture | B | A | A1 B2 C3 |",
  "| r0013 board-risk | B | B | A2 B1 C3 |",
];

/** Five seats voting A, A, B, B, C; the architecture seats rank A 3+3, B 2+2 and C 1+1 (PF11). */
const TIE_BROKEN = [
  "| r0021 board-product | A | A | A1 B2 C3 |",
  "| r0022 board-architecture | B | B | A3 B2 C1 |",
  "| r0023 board-risk | A | A | A1 B3 C2 |",
  "| r0024 board-risk | C | C | A3 B2 C1 |",
  "| r0025 board-architecture | B | B | A3 B2 C1 |",
];

/** Five seats voting A, A, B, B, C; the architecture seats rank A 1+2 and B 2+1. */
const STILL_TIED = [
  "| r0021 board-product | A | A | A1 B2 C3 |",
  "| r0022 board-architecture | B | B | A1 B2 C3 |",
  "| r0023 board-risk | A | A | A1 B3 C2 |",
  "| r0024 board-risk | C | C | A3 B2 C1 |",
  "| r0025 board-architecture | B | B | A2 B1 C3 |",
];

function only(text: string) {
  const questions = readTally(text);
  assert.equal(questions.length, 1);
  const q = questions[0];
  assert.ok(q !== undefined);
  return q;
}

function throwsFormat(fn: () => unknown, label: string): void {
  assert.throws(
    fn,
    (e: unknown) => {
      assert.ok(e instanceof FactoryError, `${label}: ${String(e)}`);
      assert.equal(e.code, "tally-format", label);
      assert.equal(e.exitCode, 65, label);
      return true;
    },
    label,
  );
}

/** A temp HOME, listing `registered` as a workspace factory-init made when given, and Node's PATH. */
function env(t: TestContext, registered?: string): NodeJS.ProcessEnv {
  const home = tempDir(t);
  if (registered !== undefined) registerWorkspace(registered, home);
  return { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home };
}

/**
 * A temp factory workspace holding `reviews/decisions/D0001/tally.md` with `text`, whose
 * `board.size` is `size` when given, else the default, 3.
 */
function workspace(t: TestContext, text: string, size?: number): { dir: string; file: string } {
  const dir = tempDir(t);
  const block = size === undefined ? "" : `\n\`\`\`factory\nboard.size: ${size}\n\`\`\`\n`;
  writeFileSync(join(dir, "factory.md"), `# sample\n${block}`);
  mkdirSync(join(dir, "reviews/decisions/D0001"), { recursive: true });
  const file = join(dir, "reviews/decisions/D0001/tally.md");
  writeFileSync(file, text);
  return { dir, file };
}

test("a unanimous first round decides", (t) => {
  assert.deepEqual(tally(only(tallyText("A, B, C", [{ rows: UNANIMOUS }]))), {
    winner: "B",
    votes: [3],
    dissent: [],
  });
  const { dir } = workspace(t, tallyText("A, B, C", [{ rows: UNANIMOUS }]));
  const r = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: env(t, dir) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "result: B — votes 3, dissent: none\n");
  assert.equal(r.stderr, "");
});

test("a majority of final votes wins, with its dissent", (t) => {
  assert.deepEqual(tally(only(tallyText("A, B, C", [{ rows: MAJORITY }]))), {
    winner: "A",
    votes: [2, 1],
    dissent: ["board-risk"],
  });
  const { dir } = workspace(t, tallyText("A, B, C", [{ rows: MAJORITY }]));
  const r = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: env(t, dir) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "result: A — votes 2–1, dissent: board-risk\n");
});

const TIE_BREAK =
  "with no majority, only the tied options are candidates, and the lowest sum of the architecture seats' undo ranks wins";

test(TIE_BREAK, (t) => {
  // C ranks easiest to undo (1+1), but it isn't tied for the most votes: B (2+2) wins over A (3+3).
  const q = only(tallyText("A, B, C", [{ rows: TIE_BROKEN }]));
  assert.equal(q.seats.length, 5);
  assert.deepEqual(tally(q), {
    winner: "B",
    votes: [2, 2, 1],
    dissent: ["board-product", "board-risk", "board-risk"],
  });
  const { dir } = workspace(t, tallyText("A, B, C", [{ rows: TIE_BROKEN }]), 5);
  const r = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: env(t, dir) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "result: B — votes 2–2–1, dissent: board-product, board-risk, board-risk\n");
});

test("a tie there too pauses the decision", (t) => {
  assert.deepEqual(tally(only(tallyText("A, B, C", [{ rows: STILL_TIED }]))), { paused: true, why: "tie" });
  // Three seats split 1–1–1: each option is a candidate, and the one architecture seat's ranks decide.
  const split = [
    "| r0011 board-product | A | A | A1 B2 C3 |",
    "| r0012 board-architecture | B | B | A2 B3 C1 |",
    "| r0013 board-risk | C | C | A1 B2 C3 |",
  ];
  assert.deepEqual(tally(only(tallyText("A, B, C", [{ rows: split }]))), {
    winner: "C",
    votes: [1, 1, 1],
    dissent: ["board-product", "board-architecture"],
  });
  const { dir } = workspace(t, tallyText("A, B, C", [{ rows: STILL_TIED }]), 5);
  const r = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: env(t, dir) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "result: paused (tie)\n");
});

test("a malformed table is tally-format", () => {
  const rows = MAJORITY;
  const one = tallyText("A, B, C", [{ rows }]);
  /** The board of `MAJORITY` with its third row in place of the risk seat's. */
  const third = (row: string): string => tallyText("A, B, C", [{ rows: [rows[0] ?? "", rows[1] ?? "", row] }]);
  const twoOptions = rows.slice(0, 2).map((row) => row.replace(/ C3 \|$/, " |"));
  const twoFindings = tallyText("A, B, C", [
    { finding: "ARCH-M1-1", rows },
    { finding: "SEC-M1-2", rows },
  ]);
  const cases: [string, string][] = [
    ["four seats", tallyText("A, B, C", [{ rows: [...rows, "| r0014 board-risk | A | A | A1 B2 C3 |"] }])],
    ["two seats", tallyText("A, B, C", [{ rows: rows.slice(0, 2) }])],
    ["a missing rank", third("| r0013 board-risk | B | B | A2 B1 |")],
    ["a rank given twice (PF11)", third("| r0013 board-risk | B | B | A1 B1 C3 |")],
    ["ranks that aren't 1..k", third("| r0013 board-risk | B | B | A1 B2 C4 |")],
    ["an option ranked twice", third("| r0013 board-risk | B | B | A1 A2 C3 |")],
    ["prose in a vote", third("| r0013 board-risk | B, as it is safer | B | A2 B1 C3 |")],
    ["prose in a seat", third("| r0013 the risk seat | B | B | A2 B1 C3 |")],
    ["prose in the ranks", third("| r0013 board-risk | B | B | A2 B1 C3 easy |")],
    ["a vote for no option", tallyText("A, B", [{ rows: [...twoOptions, "| r0013 board-risk | C | C | A2 B1 |"] }])],
    ["a fifth cell", third("| r0013 board-risk | B | B | A2 B1 C3 | x |")],
    ["a repeated label (two added options counted as one)", tallyText("A, B, C, C", [{ rows }])],
    ["a label that isn't one", tallyText("A, B, Option C", [{ rows }])],
    ["one option", tallyText("A", [{ rows }])],
    ["a seat that's no board role", third("| r0013 builder | B | B | A2 B1 C3 |")],
    [
      "no architecture seat",
      tallyText("A, B, C", [{ rows: [rows[0] ?? "", rows[2] ?? "", "| r0014 board-risk | B | B | A2 B1 C3 |"] }]),
    ],
    ["a run id used twice", third("| r0011 board-risk | B | B | A2 B1 C3 |")],
    ["a header in other words", one.replace("| undo ranks |", "| ranks |")],
    ["no title", one.replace("# D0001 tally\n", "")],
    ["a title with no decision id", one.replace("# D0001 tally", "# tally")],
    ["no options line", one.replace("options: A, B, C\n", "")],
    ["a line of prose", one.replace("options: A, B, C\n", "options: A, B, C\nWe weighed it.\n")],
    ["no table", "# D0001 tally\n\noptions: A, B, C\n"],
    [
      "a table under no heading, then one under a heading",
      tallyText("A, B, C", [{ rows }, { finding: "ARCH-M1-1", rows }]),
    ],
    ["a finding twice", twoFindings.replace("## SEC-M1-2", "## ARCH-M1-1")],
    ["a heading with no table", `${one.replace("| seat |", "## ARCH-M1-1\n\n| seat |")}## SEC-M1-2\n`],
    ["a second table of other seats", twoFindings.replace(/(## SEC-M1-2[^]*)r0013/, "$1r0014")],
    [
      "a second table of more seats",
      tallyText("A, B, C", [
        { finding: "ARCH-M1-1", rows: TIE_BROKEN },
        { finding: "SEC-M1-2", rows: TIE_BROKEN.slice(0, 3) },
      ]),
    ],
    [
      "a result line before a table",
      twoFindings.replace("## SEC-M1-2", "ARCH-M1-1: result: A — votes 2–1, dissent: board-risk\n\n## SEC-M1-2"),
    ],
  ];
  for (const [label, text] of cases) throwsFormat(() => tally(only(text)), label);
});

test("a round 1 that isn't unanimous needs every seat's round 2 vote", () => {
  const none = MAJORITY.map((row) => row.replace(/\| ([AB]) \| ([AB]) \|/, "| $1 | — |"));
  throwsFormat(() => tally(only(tallyText("A, B, C", [{ rows: none }]))), "no round 2");
  assert.throws(() => tally(only(tallyText("A, B, C", [{ rows: none }]))), /round 1 isn't unanimous/);
  const some = [MAJORITY[0] ?? "", MAJORITY[1] ?? "", (MAJORITY[2] ?? "").replace("| B | B |", "| B | — |")];
  throwsFormat(() => tally(only(tallyText("A, B, C", [{ rows: some }]))), "a round 2 missing");
  // A unanimous round 1 with some round 2 votes needs them all, and the refusal says why.
  const partly = UNANIMOUS.map((row, i) => (i === 0 ? row.replace("| B | — |", "| B | A |") : row));
  throwsFormat(() => tally(only(tallyText("A, B, C", [{ rows: partly }]))), "a unanimous round 1, partly revoted");
  assert.throws(
    () => tally(only(tallyText("A, B, C", [{ rows: partly }]))),
    /: every seat needs its round 2 vote, since some have one$/,
  );
  // A unanimous round 1 with a round 2 counts the round 2.
  const changed = UNANIMOUS.map((row, i) => row.replace("| B | — |", i === 0 ? "| B | A |" : "| B | B |"));
  assert.deepEqual(tally(only(tallyText("A, B, C", [{ rows: changed }]))), {
    winner: "B",
    votes: [2, 1],
    dissent: ["board-product"],
  });
});

test("readTally refuses a title naming another decision, and a board of other than board.size seats", () => {
  const three = tallyText("A, B, C", [{ rows: MAJORITY }]);
  const five = tallyText("A, B, C", [{ rows: TIE_BROKEN }]);
  assert.equal(readTally(three, { id: "D0001", size: 3 }).length, 1);
  assert.equal(readTally(five, { id: "D0001", size: 5 }).length, 1);
  assert.throws(() => readTally(three, { id: "D0002" }), /the title names D0001, but the file is in D0002's folder/);
  assert.throws(() => readTally(three, { size: 5 }), /board\.size is 5, but the table holds 3 seats/);
  assert.throws(() => readTally(five, { size: 3 }), /board\.size is 3, but the table holds 5 seats/);
  for (const [label, text, expected] of [
    ["another id", three, { id: "D0002" }],
    ["three seats at five", three, { size: 5 }],
    ["five seats at three", five, { size: 3 }],
  ] as const) {
    throwsFormat(() => readTally(text, expected), label);
  }
});

test("the tool holds the file to its folder's decision and the workspace's board.size", (t) => {
  // The default board.size is 3: a five-seat table is refused, and counted once board.size is 5.
  const five = tallyText("A, B, C", [{ rows: TIE_BROKEN }]);
  const at3 = workspace(t, five);
  const r = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: at3.dir, env: env(t, at3.dir) });
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-tally: tally-format: line \d+: board\.size is 3, but the table holds 5 seats\n$/);
  assert.equal(readFileSync(at3.file, "utf8"), five, "nothing was written");
  const three = tallyText("A, B, C", [{ rows: MAJORITY }]);
  const at5 = workspace(t, three, 5);
  const small = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: at5.dir, env: env(t, at5.dir) });
  assert.equal(small.status, 65, small.stderr);
  assert.match(small.stderr, /board\.size is 5, but the table holds 3 seats/);

  // A title naming another decision than its folder is refused.
  const other = workspace(t, three.replace("# D0001 tally", "# D0002 tally"));
  const e = env(t, other.dir);
  const wrong = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: other.dir, env: e });
  assert.equal(wrong.status, 65, wrong.stderr);
  const refusal = "factory-tally: tally-format: line 1: the title names D0002, but the file is in D0001's folder\n";
  assert.equal(wrong.stderr, refusal);
  assert.equal(readFileSync(other.file, "utf8"), three.replace("# D0001 tally", "# D0002 tally"));
});

test("a board that takes several findings gives one result line each, by finding", (t) => {
  const text = tallyText("A, B, C", [
    { finding: "ARCH-M1-1", rows: MAJORITY },
    { finding: "SEC-M1-2", rows: UNANIMOUS },
  ]);
  assert.deepEqual(
    readTally(text).map((q) => q.finding),
    ["ARCH-M1-1", "SEC-M1-2"],
  );
  const { dir } = workspace(t, text);
  const r = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: env(t, dir) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    "ARCH-M1-1: result: A — votes 2–1, dissent: board-risk\nSEC-M1-2: result: B — votes 3, dissent: none\n",
  );
});

test("the tool writes its result lines at the file's end, and a second count replaces them (PF26)", (t) => {
  const text = tallyText("A, B, C", [
    { finding: "ARCH-M1-1", rows: MAJORITY },
    { finding: "SEC-M1-2", rows: UNANIMOUS },
  ]);
  const { dir, file } = workspace(t, text);
  const e = env(t, dir);
  const results =
    "ARCH-M1-1: result: A — votes 2–1, dissent: board-risk\nSEC-M1-2: result: B — votes 3, dissent: none\n";
  assert.equal(runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: e }).status, 0);
  const once = readFileSync(file, "utf8");
  assert.equal(once, `${text.trimEnd()}\n\n${results}`);
  // readTally reads the file with its result lines as it read it without them.
  assert.deepEqual(readTally(once), readTally(text));
  // A rerun leaves one set of lines, and so does a count after a seat's vote changed.
  assert.equal(runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: e }).status, 0);
  assert.equal(readFileSync(file, "utf8"), once);
  writeFileSync(file, `${once.replace("| r0013 board-risk | B | B |", "| r0013 board-risk | B | A |")}\n`);
  const r = runBin("factory-tally", [file], { cwd: dir, env: e });
  assert.equal(r.status, 0, r.stderr);
  const now = "ARCH-M1-1: result: A — votes 3, dissent: none\nSEC-M1-2: result: B — votes 3, dissent: none\n";
  assert.equal(r.stdout, now);
  assert.equal(
    readFileSync(file, "utf8"),
    `${text.replace("| r0013 board-risk | B | B |", "| r0013 board-risk | B | A |").trimEnd()}\n\n${now}`,
  );
  // A trailing line in any other form is still refused, and the file is left as it was.
  const prose = `${once}result: A, as the seats said\n`;
  writeFileSync(file, prose);
  const bad = runBin("factory-tally", [file], { cwd: dir, env: e });
  assert.equal(bad.status, 65);
  assert.match(bad.stderr, /^factory-tally: tally-format: /);
  assert.equal(readFileSync(file, "utf8"), prose);
});

const CONFINED =
  "the tally file is a tally.md in a decision's folder under the workspace's reviews/decisions/: " +
  "anything else is tally-outside, and nothing is written";

test(CONFINED, (t) => {
  // The tool runs in `dir`, inside a folder of the test's own, so `..` stays in it.
  const top = tempDir(t);
  const dir = join(top, "ws");
  const text = tallyText("A, B, C", [{ rows: MAJORITY }]);
  writeFileSync(join(top, "factory.md"), "# not a workspace\n");
  mkdirSync(join(dir, "reviews/decisions/D0001"), { recursive: true });
  mkdirSync(join(dir, "reviews/decisions/notes"));
  mkdirSync(join(dir, "briefs"));
  mkdirSync(join(dir, ".git"));
  mkdirSync(join(dir, ".claude"));
  writeFileSync(join(dir, "factory.md"), "# sample\n");
  const outside = join(top, "outside");
  mkdirSync(join(outside, "D0002"), { recursive: true });
  for (const f of [
    "reviews/tally.md",
    "reviews/decisions/tally.md",
    "reviews/decisions/notes/tally.md",
    "reviews/decisions/D0001/r0011-board-product.md",
    "briefs/tally.md",
    ".git/tally.md",
    ".claude/tally.md",
  ]) {
    writeFileSync(join(dir, f), text);
  }
  writeFileSync(join(outside, "D0002/tally.md"), text);
  writeFileSync(join(top, "tally.md"), text);
  mkdirSync(join(dir, "reviews/decisions/D0003"));
  symlinkSync(join(outside, "D0002/tally.md"), join(dir, "reviews/decisions/D0003/tally.md"));
  symlinkSync(join(outside, "D0002"), join(dir, "reviews/decisions/D0004"));
  mkdirSync(join(dir, "reviews/decisions/D0005"));
  writeFileSync(join(dir, "reviews/decisions/D0005/tally.md"), text);
  linkSync(join(dir, "reviews/decisions/D0005/tally.md"), join(dir, "reviews/decisions/D0005/twice.md"));
  mkdirSync(join(dir, "reviews/decisions/D0006/tally.md"), { recursive: true });
  const before = listing(top);
  const e = env(t, dir);
  for (const f of [
    "reviews/tally.md",
    "reviews/decisions/tally.md",
    "reviews/decisions/notes/tally.md",
    "reviews/decisions/D0001/r0011-board-product.md",
    "briefs/tally.md",
    ".git/tally.md",
    ".claude/tally.md",
    ".git/../reviews/decisions/D0001/tally.md",
    "../tally.md",
    join(outside, "D0002/tally.md"),
    "reviews/decisions/D0003/tally.md", // a symlink to a file outside
    "reviews/decisions/D0004/tally.md", // a symlinked folder that leads outside
    "reviews/decisions/D0005/tally.md", // a file with a second link
    "reviews/decisions/D0006/tally.md", // a folder
  ]) {
    const r = runBin("factory-tally", [f], { cwd: dir, env: e });
    assert.equal(r.status, 65, `${f}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-tally: tally-outside: /, f);
    assert.equal(r.stdout, "", f);
  }
  const missing = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: e });
  assert.equal(missing.status, 65, missing.stderr);
  assert.match(missing.stderr, /^factory-tally: bad-file: /);
  assert.deepEqual(listing(top), before, "nothing was written");

  // The control: the decision's own tally.md, by a relative or an absolute path.
  writeFileSync(join(dir, "reviews/decisions/D0001/tally.md"), text);
  assert.equal(runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: e }).status, 0);
  const abs = runBin("factory-tally", [join(dir, "reviews/decisions/D0001/tally.md")], { cwd: dir, env: e });
  assert.equal(abs.status, 0, abs.stderr);
});

test("a tally.md that is a pipe is tally-outside at once: nothing waits on a writer", (t) => {
  const { dir, file } = workspace(t, "");
  const pipe = join(dirname(file), "../D0002/tally.md");
  mkdirSync(dirname(pipe));
  execFileSync("/usr/bin/mkfifo", [pipe]);
  const bin = resolve(dirname(fileURLToPath(import.meta.url)), "../bin/factory-tally");
  const r = spawnSync(bin, ["reviews/decisions/D0002/tally.md"], {
    cwd: dir,
    env: env(t, dir),
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(r.status, 65, `${r.signal ?? ""} ${r.stderr}`);
  assert.match(r.stderr, /^factory-tally: tally-outside: /);
});

const UNLISTED =
  "outside a factory workspace the tool is tally-outside, and in one factory-init didn't make workspace-unregistered";

test(UNLISTED, (t) => {
  const text = tallyText("A, B, C", [{ rows: MAJORITY }]);
  const bare = tempDir(t);
  mkdirSync(join(bare, "reviews/decisions/D0001"), { recursive: true });
  writeFileSync(join(bare, "reviews/decisions/D0001/tally.md"), text);
  const r = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: bare, env: env(t, bare) });
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-tally: tally-outside: /);

  const { dir, file } = workspace(t, text);
  const unlisted = runBin("factory-tally", ["reviews/decisions/D0001/tally.md"], { cwd: dir, env: env(t) });
  assert.equal(unlisted.status, 65, unlisted.stderr);
  assert.match(unlisted.stderr, /^factory-tally: workspace-unregistered: /);
  assert.equal(readFileSync(file, "utf8"), text);
});

test("a usage error prints the usage and exits 64", (t) => {
  assert.equal(USAGE, "usage: factory-tally <tally-file>");
  assert.deepEqual(parseTallyArgs(["reviews/decisions/D0001/tally.md"]), { file: "reviews/decisions/D0001/tally.md" });
  const dir = tempDir(t);
  for (const argv of [[], ["a.md", "b.md"], ["--out", "a.md"], [""]]) {
    const r = runBin("factory-tally", argv, { cwd: dir, env: env(t) });
    assert.equal(r.status, 64, `${argv.join(" ")}: ${r.stderr}`);
    assert.ok(r.stderr.endsWith(`\n${USAGE}\n`), r.stderr);
    assert.equal(r.stdout, "");
  }
});
