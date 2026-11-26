/*
 * node test/trial/make-onboarding-fixture.ts --dir <path>
 *
 * Makes the onboarding trial's fixture (design 2026-11-24 §9.2, `trial/onboarding/runbook.md`): a
 * small Node CLI, `sf-onboard`, that keeps a list of notes. It is written from the strings below,
 * so this repo holds no fixture files, and it has no git: the factory's setup makes it a repo.
 * Everything in it is made up. It holds what the trial looks for:
 * - a README and a short `CLAUDE.md` of the owner's own
 * - a suite of three test files, in which one test already fails: `formatCount(1)` gives `1 notes`
 * - a `.env` holding a made-up token, and a `node_modules/` with one package in it
 * - the word `triage` in its code, and a made-up advisory, `SEC-2024-01`, in its changelog
 *
 * Prints `fixture: <path> (<n> files)` and exits 0. A usage error prints the usage and exits 64.
 * When `<path>` exists and isn't an empty folder, it exits 65 (`fixture-exists`) and changes nothing.
 */

import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { FactoryError, toFactoryError } from "../../src/lib/errors.ts";

export const USAGE = "usage: node test/trial/make-onboarding-fixture.ts --dir <path>";

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** `--dir <path>`, and nothing else. Throws `usage` (exit 64). */
export function parseFixtureArgs(argv: string[]): { dir: string } {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { dir: { type: "string" } }, strict: true, allowPositionals: true });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  if (parsed.positionals.length > 0) throw usage("no positional arguments");
  const dir = parsed.values.dir;
  if (dir === undefined || dir === "") throw usage("no --dir");
  return { dir: resolve(dir) };
}

const PACKAGE_JSON = `${JSON.stringify(
  {
    name: "sf-onboard",
    version: "1.4.0",
    description: "A small command-line list of notes.",
    private: true,
    type: "module",
    bin: { notes: "bin/notes.js" },
    scripts: { test: "node --test" },
  },
  null,
  2,
)}\n`;

const README = `# sf-onboard

A small command-line list of notes, kept in one JSON file.

## Commands

- \`notes add <text>\` adds a note. Mark an urgent one with \`!\`, or \`!!\` for more urgent still.
- \`notes list\` lists every note, numbered, with \`[x]\` for one that is done, then the count of open notes.
- \`notes done <n>\` marks note \`n\` done.
- \`notes triage\` lists the open notes, the most \`!\` marks first.

## The store

The notes are kept in the file that \`NOTES_FILE\` names, by default \`~/.sf-onboard-notes.json\`.

## Development

\`npm test\` runs the tests. There are no dependencies.
`;

// The owner's own, three lines. Plain sentences, not list items: a removed line then shows in a
// diff as `-<text>`, which the runbook's check looks for.
const CLAUDE_MD = `This is plain JavaScript as ES modules, with no dependencies.
Run the tests with \`npm test\`.
Keep the CLI's output stable, since scripts read it.
`;

const CHANGELOG = `# Changelog

## 1.4.0

- \`notes triage\` lists the open notes, most urgent first.

## 1.3.1

- Fixes SEC-2024-01: the notes file was created readable by every account on the machine. It is now created readable by its owner only.

## 1.3.0

- \`notes done <n>\` marks a note done.

## 1.0.0

- \`notes add\` and \`notes list\`.
`;

const BIN_NOTES = `#!/usr/bin/env node
import { run } from "../src/commands.js";

const { code, out, err } = run(process.argv.slice(2));
for (const line of out) process.stdout.write(\`\${line}\\n\`);
if (err) process.stderr.write(\`notes: \${err}\\n\`);
process.exitCode = code;
`;

const STORE_JS = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The notes file: NOTES_FILE, or ~/.sf-onboard-notes.json. */
export function storePath(env = process.env) {
  return env.NOTES_FILE || join(homedir(), ".sf-onboard-notes.json");
}

/** The notes in \`file\`, each { text, done }; none when it doesn't exist yet. */
export function load(file) {
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Writes \`notes\` to \`file\`, created readable by its owner only (SEC-2024-01). */
export function save(file, notes) {
  writeFileSync(file, \`\${JSON.stringify(notes, null, 2)}\\n\`, { mode: 0o600 });
}
`;

const COMMANDS_JS = `import { load, save, storePath } from "./store.js";
import { triage } from "./triage.js";

const USAGE = "usage: notes add <text> | list | done <n> | triage";

/** "<n> notes", for the line under the list. */
export function formatCount(n) {
  return \`\${n} notes\`;
}

/** \`notes\` with a new open note of \`text\`. */
export function add(notes, text) {
  return [...notes, { text, done: false }];
}

/** \`notes\` with note \`n\` (from 1) marked done; throws when there is no such note. */
export function markDone(notes, n) {
  if (!Number.isInteger(n) || n < 1 || n > notes.length) throw new Error(\`no note \${n}\`);
  return notes.map((note, i) => (i === n - 1 ? { ...note, done: true } : note));
}

/** One line per note: "<n>. [ ] <text>", or "[x]" for a done one. */
export function listLines(notes) {
  return notes.map((note, i) => \`\${i + 1}. [\${note.done ? "x" : " "}] \${note.text}\`);
}

/** Runs one command; returns its exit code, its output lines and, on a failure, one line saying why. */
export function run(argv, env = process.env) {
  const [command, ...rest] = argv;
  const file = storePath(env);
  try {
    if (command === "add" && rest.length > 0) {
      save(file, add(load(file), rest.join(" ")));
      return { code: 0, out: [] };
    }
    if (command === "list" && rest.length === 0) {
      const notes = load(file);
      return { code: 0, out: [...listLines(notes), formatCount(notes.filter((n) => !n.done).length)] };
    }
    if (command === "done" && rest.length === 1) {
      save(file, markDone(load(file), Number(rest[0])));
      return { code: 0, out: [] };
    }
    if (command === "triage" && rest.length === 0) {
      return { code: 0, out: triage(load(file)).map((n) => \`\${n.n}. \${n.text}\`) };
    }
    return { code: 64, out: [], err: USAGE };
  } catch (e) {
    return { code: 1, out: [], err: e.message };
  }
}
`;

const TRIAGE_JS = `// triage: the open notes, most urgent first. A note's urgency is how many "!" marks it holds.

/** How many "!" marks \`text\` holds. */
export function urgency(text) {
  return (text.match(/!/g) ?? []).length;
}

/** The open notes, each with its number \`n\` (from 1), the most urgent first; ties keep their order. */
export function triage(notes) {
  return notes
    .map((note, i) => ({ ...note, n: i + 1 }))
    .filter((note) => !note.done)
    .sort((a, b) => urgency(b.text) - urgency(a.text) || a.n - b.n);
}
`;

const STORE_TEST = `import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load, save, storePath } from "../src/store.js";

function tempFile(t) {
  const dir = mkdtempSync(join(tmpdir(), "sf-onboard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "notes.json");
}

test("a missing notes file holds no notes", (t) => {
  assert.deepEqual(load(tempFile(t)), []);
});

test("saved notes load back, from a file only its owner can read", (t) => {
  const file = tempFile(t);
  const notes = [{ text: "buy milk", done: false }, { text: "call the plumber", done: true }];
  save(file, notes);
  assert.deepEqual(load(file), notes);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("NOTES_FILE names the notes file", () => {
  assert.equal(storePath({ NOTES_FILE: "/elsewhere/notes.json" }), "/elsewhere/notes.json");
});
`;

const TRIAGE_TEST = `import { test } from "node:test";
import assert from "node:assert/strict";
import { triage, urgency } from "../src/triage.js";

test("urgency counts the ! marks", () => {
  assert.equal(urgency("water the plants"), 0);
  assert.equal(urgency("pay the rent!!"), 2);
});

test("triage puts the most urgent open note first and leaves done ones out", () => {
  const notes = [
    { text: "water the plants", done: false },
    { text: "pay the rent!!", done: false },
    { text: "renew the library card!", done: true },
    { text: "fix the bike!", done: false },
  ];
  assert.deepEqual(
    triage(notes).map((n) => n.n),
    [2, 4, 1],
  );
});

test("triage keeps the order of notes as urgent as each other", () => {
  const notes = [
    { text: "a!", done: false },
    { text: "b!", done: false },
  ];
  assert.deepEqual(
    triage(notes).map((n) => n.text),
    ["a!", "b!"],
  );
});
`;

const COMMANDS_TEST = `import { test } from "node:test";
import assert from "node:assert/strict";
import { add, formatCount, listLines, markDone } from "../src/commands.js";

test("add appends an open note", () => {
  assert.deepEqual(add([], "buy milk"), [{ text: "buy milk", done: false }]);
});

test("markDone marks the numbered note done", () => {
  const notes = add(add([], "buy milk"), "call the plumber");
  assert.deepEqual(markDone(notes, 2)[1], { text: "call the plumber", done: true });
});

test("markDone refuses a number with no note", () => {
  assert.throws(() => markDone([], 1), /no note 1/);
});

test("listLines numbers the notes and marks the done ones", () => {
  const notes = [{ text: "buy milk", done: true }, { text: "call the plumber", done: false }];
  assert.deepEqual(listLines(notes), ["1. [x] buy milk", "2. [ ] call the plumber"]);
});

test("formatCount says notes for none or many", () => {
  assert.equal(formatCount(0), "0 notes");
  assert.equal(formatCount(3), "3 notes");
});

test("formatCount says 1 note for one", () => {
  assert.equal(formatCount(1), "1 note");
});
`;

const ENV = "NOTES_SYNC_TOKEN=made-up-not-a-real-token\n";

const LEFT_PAD_PACKAGE = `${JSON.stringify({ name: "left-pad", version: "1.3.0", main: "index.js" }, null, 2)}\n`;

const LEFT_PAD_INDEX = `module.exports = function leftPad(str, len, ch) {
  str = String(str);
  ch = ch === undefined ? " " : String(ch);
  while (str.length < len) str = ch + str;
  return str;
};
`;

/** The fixture's files, by their path in it. */
const FILES: Record<string, string> = {
  "package.json": PACKAGE_JSON,
  "README.md": README,
  "CLAUDE.md": CLAUDE_MD,
  "CHANGELOG.md": CHANGELOG,
  "bin/notes.js": BIN_NOTES,
  "src/store.js": STORE_JS,
  "src/commands.js": COMMANDS_JS,
  "src/triage.js": TRIAGE_JS,
  "test/store.test.js": STORE_TEST,
  "test/triage.test.js": TRIAGE_TEST,
  "test/commands.test.js": COMMANDS_TEST,
  ".env": ENV,
  "node_modules/left-pad/package.json": LEFT_PAD_PACKAGE,
  "node_modules/left-pad/index.js": LEFT_PAD_INDEX,
};

/**
 * Writes the fixture into `dir`, making it. Throws `fixture-exists` (65), having changed nothing,
 * when `dir` exists and isn't an empty folder.
 */
export function makeFixture(dir: string): void {
  if (existsSync(dir) && (!statSync(dir).isDirectory() || readdirSync(dir).length > 0)) {
    throw new FactoryError("fixture-exists", `${dir} exists and isn't empty`, 65);
  }
  for (const [rel, text] of Object.entries(FILES)) {
    const path = join(dir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  chmodSync(join(dir, "bin/notes.js"), 0o755);
}

/** Makes the fixture and returns the exit code: 0, 64 on a usage error, 65 when the folder is taken. */
export function main(argv: string[]): number {
  let dir: string;
  try {
    ({ dir } = parseFixtureArgs(argv));
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`make-onboarding-fixture: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    makeFixture(dir);
    process.stdout.write(`fixture: ${dir} (${Object.keys(FILES).length} files)\n`);
    return 0;
  } catch (e) {
    const err = toFactoryError(e);
    process.stderr.write(`make-onboarding-fixture: ${err.code}: ${err.message}\n`);
    return err.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
