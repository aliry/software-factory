import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { knownRoles, loadConfig, validate } from "../src/config/resolve.ts";
import { ENGINES } from "../src/engines/index.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { GATE_TAIL, HOOK_SHIPPED, tokenName } from "../src/lib/owner-gate.ts";
import type { Proc } from "../src/lib/owner-gate.ts";
import { layout } from "../src/lib/paths.ts";
import { USAGE, main, parseMemoryArgs } from "../src/memory/cli.ts";
import type { MemoryIo } from "../src/memory/cli.ts";
import { FRAMING, NOTE_LINE, SECTION_HEADING, candidates, noteLine, ordered, renderSection } from "../src/memory/render.ts";
import { KINDS, MEMORY_ID, appendEvents, formatEvent, nextId, parseStore, readStore, workspaceStore } from "../src/memory/store.ts";
import type { Entry, MemEvent } from "../src/memory/store.ts";
import { builderRoles } from "../src/run/roles.ts";
import { barFixture, writeRun } from "./helpers/bar-records.ts";
import type { BarFixture } from "./helpers/bar-records.ts";
import { runBin } from "./helpers/cli.ts";
import { recordWorkspaceRepo, registerWorkspace, writeCurrentVersion } from "./helpers/factory.ts";
import { FakeTty, gateTables, psText } from "./helpers/gate-fakes.ts";
import { eventBlock } from "./helpers/memory-blocks.ts";
import { tempDir } from "./helpers/tmp.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/*
 * `factory-memory` (spec 5.3.1–5.3.5, 5.3.7, 6.1, 6.4; 10.1 #6 for memory, #8, #9; R153, R160, R170):
 * the whole-tool properties run `bin/factory-memory` as a child; the rest run `main` in this process,
 * with `io` for the clock, the fault and the lock's wait.
 */

interface M extends BarFixture {
  home: string;
  /** `<workspace>/memory`. */
  dir: string;
  /** `<workspace>/memory/memory.md`. */
  store: string;
}

/** A workspace `factory-init` made, with `memory/` and its product repo; `lines` join its factory block. */
function mem(t: TestContext, lines: string[] = []): M {
  const f = barFixture(t, "notesexport");
  const home = f.c.home;
  const ws = f.workspace;
  const block = ["project: notesweb", `repo: ${f.repo}`, ...lines].join("\n");
  writeFileSync(join(ws, "factory.md"), `# Notes\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
  writeCurrentVersion(ws);
  recordWorkspaceRepo(ws, f.repo, f.env);
  registerWorkspace(ws, home);
  const dir = join(ws, "memory");
  mkdirSync(dir);
  return { ...f, home, dir, store: join(dir, "memory.md") };
}

type Out = { status: number | null; stdout: string; stderr: string };

function call(m: M, args: string[], io: MemoryIo = {}): Out {
  let stdout = "";
  let stderr = "";
  const status = main(args, m.env, {
    cwd: m.workspace,
    stdout: (s) => {
      stdout += s;
    },
    stderr: (s) => {
      stderr += s;
    },
    ...io,
  });
  return { status, stdout, stderr };
}

function child(m: M, args: string[], cwd = m.workspace): Out {
  return runBin("factory-memory", args, { cwd, env: m.env });
}

function ok(m: M, args: string[], io: MemoryIo = {}): string {
  const r = call(m, args, io);
  assert.equal(r.stderr, "", `${args.join(" ")}: ${r.stderr}`);
  assert.equal(r.status, 0);
  return r.stdout;
}

const read = (m: M): string => (existsSync(m.store) ? readFileSync(m.store, "utf8") : "");

/** A refusal: its exit code, its code first on stderr, and the store's bytes unchanged. */
function refused(m: M, args: string[], code: string, exit?: number, io: MemoryIo = {}): Out {
  const before = read(m);
  const r = call(m, args, io);
  assert.match(r.stderr, new RegExp(`^factory-memory: ${code}: `), `${args.join(" ")}: ${r.stderr}`);
  if (exit !== undefined) assert.equal(r.status, exit, `${args.join(" ")}: ${r.stderr}`);
  else assert.notEqual(r.status, 0);
  assert.equal(read(m), before, `${args.join(" ")} wrote`);
  return r;
}

const NOW = new Date(2026, 11, 10, 12);
const at = (now: Date): MemoryIo => ({ now: () => now });

/** A seeded store: an imported owner entry, a retired "works" entry, a lesson, a confirmed owner entry, a fact. */
const SEED = `# Memory

## mem-1 · add · 2026-12-01
- kind: owner
- roles: all
- tags: none
- source: owner (imported from preferences.md)
- from: none
- clearance: open
- status: imported
- said: "use the date library we have"
- replaces: none

Use the project's existing date library, not a new one.

## mem-2 · add · 2026-12-01
- kind: works
- roles: verifier
- tags: scenarios
- source: coordinator (inferred from r0001's findings)
- from: r0001
- clearance: hidden
- replaces: none

The verifier finds more when its brief lists each scenario's setup first.

## mem-2 · retire · 2026-12-02
- why: no longer true

## mem-3 · add · 2026-12-02
- kind: lesson
- roles: architect
- tags: sessions, sign-in
- source: coordinator (inferred from the security reviews)
- from: r0001
- clearance: hidden
- measure: findings about session lifetime, per work
- baseline: 3 in 2 works
- replaces: none

A design that adds sign-in states how long a session lives.

## mem-4 · add · 2026-12-02
- kind: owner
- roles: builder
- tags: none
- source: owner (said "keep the build fast")
- from: none
- clearance: open
- status: confirmed
- said: "keep the build fast"
- replaces: none

Keep the build under a minute.

## mem-5 · add · 2026-12-03
- kind: fact
- roles: all
- tags: db
- source: worker r0001
- from: r0001
- clearance: hidden
- verified: no
- replaces: none

The test database listens on port 5433.
`;

function seeded(t: TestContext): M {
  const m = mem(t);
  writeRun(m.workspace, { id: "r0001", role: "security-reviewer", clearance: "hidden" });
  writeFileSync(m.store, SEED);
  return m;
}

const LESSON = ["--kind", "lesson", "--roles", "architect", "--inferred", "two works", "--measure", "m", "--baseline", "b"];

test("add's refusals each write nothing", (t) => {
  const m = seeded(t);
  const other = m.commit("bare", { "README.md": null }, "no readme", "main");
  const body = ["--body", "a note"];
  // memory-kind: the source and the lesson fields must suit the kind.
  refused(m, ["add", "--kind", "lesson", "--roles", "architect", "--owner-inferred", "x", "--from", "r0001", "--measure", "m", "--baseline", "b", ...body], "memory-kind", 64);
  refused(m, ["add", "--kind", "works", "--roles", "verifier", "--worker", "r0001", "--from", "r0001", ...body], "memory-kind", 64);
  refused(m, ["add", "--kind", "fact", "--roles", "all", "--inferred", "x", "--measure", "m", ...body], "memory-kind", 64);
  refused(m, ["add", "--kind", "lesson", "--roles", "architect", "--inferred", "x", "--from", "r0001", "--baseline", "b", ...body], "memory-kind", 64);
  refused(m, ["add", "--kind", "lesson", "--roles", "architect", "--inferred", "x", "--from", "r0001", "--measure", "m", ...body], "memory-kind", 64);
  refused(m, ["add", "--kind", "owner", "--roles", "all", "--inferred", "x", ...body], "memory-kind", 64);
  refused(m, ["add", "--kind", "fact", "--roles", "all", "--inferred", "the compose file", ...body], "memory-kind", 64);
  // memory-from-required.
  refused(m, ["add", ...LESSON, ...body], "memory-from-required", 64);
  refused(m, ["add", "--kind", "works", "--roles", "verifier", "--inferred", "x", ...body], "memory-from-required", 64);
  // bad-tag.
  const works = ["add", "--kind", "works", "--roles", "verifier", "--inferred", "x", "--from", "r0001", ...body];
  refused(m, [...works, "--tags", "stage-building"], "bad-tag", 64);
  refused(m, [...works, "--tags", "Sessions"], "bad-tag", 64);
  refused(m, [...works, "--tags", "a,b,c,d,e,f,g,h,i"], "bad-tag", 64);
  // A role the config doesn't know.
  refused(m, ["add", "--kind", "works", "--roles", "nobody", "--inferred", "x", "--from", "r0001", ...body], "usage", 64);
  // memory-unknown.
  refused(m, ["add", ...LESSON, "--from", "r0099", ...body], "memory-unknown", 65);
  refused(m, ["add", ...LESSON, "--from", "mem-99", ...body], "memory-unknown", 65);
  // --replaces.
  refused(m, [...works, "--replaces", "mem-2"], "memory-retired");
  refused(m, [...works, "--replaces", "mem-3"], "memory-kind");
  refused(m, ["add", "--kind", "owner", "--roles", "all", "--owner-inferred", "x", "--replaces", "mem-1", ...body], "memory-owner-entry", 65);
  refused(m, ["add", "--kind", "owner", "--roles", "all", "--owner-inferred", "x", "--replaces", "mem-4", ...body], "memory-owner-entry", 65);
  refused(m, [...works, "--replaces", "mem-99"], "memory-unknown", 65);
  // memory-bad-source.
  const fact = ["add", "--kind", "fact", "--roles", "all", ...body];
  refused(m, [...fact, "--repo", `README.md@${other.slice(0, 7)}`], "memory-bad-source", 65);
  refused(m, [...fact, "--repo", "README.md@deadbeef"], "memory-bad-source", 65);
  refused(m, [...fact, "--repo", "x@zzz"], "memory-bad-source", 65);
  refused(m, [...fact, "--repo", `README.md@${m.git("rev-parse", "main").slice(0, 7)}`, "--worker", "r0001"], "usage", 64);
  // memory-too-long: at 601 bytes, and for a body with a `## ` line.
  refused(m, [...works.slice(0, -2), "--body", "x".repeat(601)], "memory-too-long", 64);
  refused(m, [...works.slice(0, -2), "--body", "a note\n## a heading"], "memory-too-long", 64);
  // --said and --overrides aren't add's.
  refused(m, [...works, "--said", "the owner said so"], "usage", 64);
  refused(m, [...works, "--overrides", "mem-1"], "usage", 64);
  // And 600 bytes is fine.
  assert.equal(ok(m, [...works.slice(0, -2), "--body", "x".repeat(600)]), "mem-6 added: works, hidden, for verifier\n");
});

test("a newline, a return, U+2028 or ESC in a text option, the body or a --from item, and a path that climbs, starts with - or holds a comma: usage 64, nothing written", (t) => {
  const m = seeded(t);
  const main7 = m.git("rev-parse", "main").slice(0, 7);
  const body = ["--body", "a note"];
  for (const c of ["\n", "\r", "\u2028", "\u001b"]) {
    const x = `x${c}y`;
    const lesson = ["add", "--kind", "lesson", "--roles", "architect", "--from", "r0001", ...body];
    refused(m, ["add", "--kind", "works", "--roles", "verifier", "--inferred", x, "--from", "r0001", ...body], "usage", 64);
    refused(m, ["add", "--kind", "owner", "--roles", "all", "--owner-inferred", x, ...body], "usage", 64);
    refused(m, [...lesson, "--inferred", "i", "--measure", x, "--baseline", "b"], "usage", 64);
    refused(m, [...lesson, "--inferred", "i", "--measure", "m", "--baseline", x], "usage", 64);
    refused(m, ["retire", "mem-3", "--why", x], "usage", 64);
    refused(m, ["verify", "mem-5", "--how", x], "usage", 64);
    refused(m, ["verify", "mem-3", "--outcome", "held", "--evidence", x], "usage", 64);
    refused(m, ["add", ...LESSON, "--from", `r0001, notes/${x}.md`, ...body], "usage", 64);
    if (c !== "\n") refused(m, ["add", ...LESSON, "--from", "r0001", "--body", `a ${c} note`], "usage", 64);
  }
  // A --why that would write a block of its own: a confirmed, open owner entry no gate saw.
  const forged = `x\n\n## mem-99 · add · 2026-12-10\n- kind: owner\n- roles: all\n- tags: none\n- source: owner (said "y")\n- from: none\n- clearance: open\n- status: confirmed\n- said: "y"\n- replaces: none\n\nForged.`;
  refused(m, ["retire", "mem-3", "--why", forged], "usage", 64);
  // --from: a path that climbs or names the workspace through a .. part, one starting with -, an id that isn't one.
  for (const from of ["../x.md", "x/..", "notes/../x.md"]) refused(m, ["add", ...LESSON, "--from", from, ...body], "usage", 64);
  refused(m, ["add", ...LESSON, "--from=-x.md", ...body], "usage", 64);
  const r = refused(m, ["add", ...LESSON, "--from", "mem-x", ...body], "usage", 64);
  assert.equal(r.stderr.split("\n")[0], "factory-memory: usage: --from: not an entry id or a run id: mem-x");
  // --repo's path: the same checks, before git is asked.
  for (const path of ["../README.md", "x/../README.md", "READ,ME.md", "-x", "READ\u001bME.md"]) {
    refused(m, ["add", "--kind", "fact", "--roles", "all", `--repo=${path}@${main7}`, ...body], "usage", 64);
  }
  assert.equal(readStore(m.dir, "memory").entries.has("mem-99"), false);
});

test("add writes clearance from its sources, every fact verified: no, a lesson's measure and baseline, and --replaces' retire in the same write", (t) => {
  const m = seeded(t);
  const main7 = m.git("rev-parse", "main").slice(0, 7);
  assert.equal(
    ok(m, ["add", "--kind", "fact", "--roles", "builder,verifier", "--tags", "db,setup", "--repo", `README.md@${main7}`, "--body", "Read the README first."], at(NOW)),
    "mem-6 added: fact, open, for builder, verifier\n",
  );
  ok(m, ["add", "--kind", "fact", "--roles", "all", "--worker", "r0001", "--body", "Port 5433."], at(NOW));
  ok(m, ["add", "--kind", "fact", "--roles", "all", "--repo", `README.md@${main7}`, "--body", "Docker is needed."], at(NOW));
  assert.equal(ok(m, ["add", ...LESSON, "--from", "r0001, mem-3", "--body", "State the session's lifetime."], at(NOW)), "mem-9 added: lesson, hidden, for architect\n");
  const { entries } = readStore(m.dir, "memory");
  const six = entries.get("mem-6");
  assert.equal(six?.source, `repo README.md@${main7}`);
  assert.deepEqual(six?.tags, ["db", "setup"]);
  assert.equal(entries.get("mem-7")?.source, "worker r0001");
  assert.deepEqual(entries.get("mem-7")?.from, ["r0001"]);
  assert.equal(entries.get("mem-8")?.source, `repo README.md@${main7}`);
  for (const id of ["mem-6", "mem-7", "mem-8"]) assert.equal(entries.get(id)?.verified, undefined, id);
  assert.match(read(m), /## mem-6 · add · 2026-12-10\n- kind: fact\n(?:- .*\n)*- verified: no\n/);
  const nine = entries.get("mem-9");
  assert.equal(nine?.measure, "m");
  assert.equal(nine?.baseline, "b");
  assert.deepEqual(nine?.from, ["r0001", "mem-3"]);
  for (const e of entries.values()) assert.equal(e.clearance, ["mem-1", "mem-4", "mem-6", "mem-8"].includes(e.id) ? "open" : "hidden", e.id);
  // --replaces: the new entry and the old one's retire, one write.
  const before = read(m);
  assert.equal(ok(m, ["add", ...LESSON, "--from", "r0001", "--replaces", "mem-3", "--body", "A better lesson."], at(NOW)), "mem-10 added: lesson, hidden, for architect\n");
  const added = read(m).slice(before.length);
  assert.match(added, /^\n## mem-10 · add · 2026-12-10\n(?:- .*\n)*- replaces: mem-3\n\nA better lesson\.\n\n## mem-3 · retire · 2026-12-10\n- why: replaced by mem-10\n$/);
  assert.deepEqual(readStore(m.dir, "memory").entries.get("mem-3")?.retired, { date: "2026-12-10", why: "replaced by mem-10" });
  // A tentative owner entry.
  assert.equal(ok(m, ["add", "--kind", "owner", "--roles", "all", "--owner-inferred", "their choice of SQLite twice", "--body", "Prefer SQLite."]), "mem-11 added: owner, open, for all\n");
  const eleven = readStore(m.dir, "memory").entries.get("mem-11");
  assert.equal(eleven?.status, "tentative");
  assert.equal(eleven?.source, "owner (inferred from their choice of SQLite twice)");
});

test("ids: one above the highest ever used, show keeps a retired entry, a bad id is refused before anything", (t) => {
  const m = mem(t);
  writeRun(m.workspace, { id: "r0001", role: "builder" });
  const works = ["add", "--kind", "works", "--roles", "builder", "--inferred", "x", "--from", "r0001", "--body"];
  assert.equal(ok(m, [...works, "one"]), "mem-1 added: works, open, for builder\n");
  assert.equal(ok(m, [...works, "two"]), "mem-2 added: works, open, for builder\n");
  ok(m, ["retire", "mem-2", "--why", "wrong"]);
  assert.equal(ok(m, [...works, "three"]), "mem-3 added: works, open, for builder\n");
  const shown = ok(m, ["show", "mem-2"]);
  assert.match(shown, /^## mem-2 · add · \d{4}-\d{2}-\d{2}\n- kind: works\n[\s\S]*\ntwo\n\n## mem-2 · retire · \d{4}-\d{2}-\d{2}\n- why: wrong\n$/);
  assert.equal(nextId(readStore(m.dir, "memory").entries, "mem"), "mem-4");
  assert.equal(nextId(new Map(), "shared"), "shared-1");
  for (const id of ["mem-0", "mem-01", "mem-1234567", "M3"]) {
    assert.equal(MEMORY_ID.test(id), false, id);
    for (const args of [["show", id], ["retire", id, "--why", "x"], ["verify", id, "--how", "x"]]) {
      assert.throws(() => parseMemoryArgs(args, m.workspace), (e: unknown) => e instanceof FactoryError && e.exitCode === 64, args.join(" "));
    }
    // From a folder no factory made: refused before the workspace is read.
    const r = child(m, ["show", id], tempDir(t));
    assert.equal(r.status, 64, r.stderr);
    assert.match(r.stderr, /^factory-memory: usage: /);
  }
  assert.ok(MEMORY_ID.test("shared-999999"));
  assert.deepEqual([...KINDS], ["lesson", "works", "fact", "owner"]);
});

test("verify: --how on a fact, --outcome and --evidence on a lesson, nothing retired; the wrong kind and a retired entry refused", (t) => {
  const m = seeded(t);
  ok(m, ["verify", "mem-5", "--how", "read docker-compose.yml at 4c5d6e7"], at(NOW));
  assert.match(read(m), /\n## mem-5 · verify · 2026-12-10\n- verified: 2026-12-10 \(read docker-compose\.yml at 4c5d6e7\)\n$/);
  assert.deepEqual(readStore(m.dir, "memory").entries.get("mem-5")?.verified, { date: "2026-12-10", how: "read docker-compose.yml at 4c5d6e7" });
  refused(m, ["verify", "mem-3", "--how", "x"], "memory-kind");
  refused(m, ["verify", "mem-5", "--outcome", "held", "--evidence", "x"], "memory-kind");
  refused(m, ["verify", "mem-2", "--outcome", "held", "--evidence", "x"], "memory-retired");
  refused(m, ["verify", "mem-99", "--how", "x"], "memory-unknown");
  refused(m, ["verify", "mem-3", "--outcome", "maybe", "--evidence", "x"], "usage", 64);
  refused(m, ["verify", "mem-3", "--outcome", "held"], "usage", 64);
  ok(m, ["verify", "mem-3", "--outcome", "worse", "--evidence", "4 findings in r0201, r0207"], at(NOW));
  assert.match(read(m), /\n## mem-3 · verify · 2026-12-10\n- outcome: worse\n- evidence: 4 findings in r0201, r0207\n$/);
  const three = readStore(m.dir, "memory").entries.get("mem-3");
  assert.equal(three?.retired, undefined);
  assert.deepEqual(three?.outcomes, [{ date: "2026-12-10", outcome: "worse", evidence: "4 findings in r0201, r0207" }]);
});

test("retire: adds why; a confirmed or imported owner entry is the owner's, a tentative one retires", (t) => {
  const m = seeded(t);
  ok(m, ["retire", "mem-3", "--why", "the measure got worse"], at(NOW));
  assert.match(read(m), /\n## mem-3 · retire · 2026-12-10\n- why: the measure got worse\n$/);
  refused(m, ["retire", "mem-3", "--why", "again"], "memory-retired");
  refused(m, ["retire", "mem-1", "--why", "x"], "memory-owner-entry", 65);
  refused(m, ["retire", "mem-4", "--why", "x"], "memory-owner-entry", 65);
  refused(m, ["retire", "mem-5"], "usage", 64);
  ok(m, ["add", "--kind", "owner", "--roles", "all", "--owner-inferred", "a choice", "--body", "Prefer SQLite."]);
  ok(m, ["retire", "mem-6", "--why", "the owner said otherwise"]);
  assert.ok(readStore(m.dir, "memory").entries.get("mem-6")?.retired);
});

test("list: one line per active entry, --all, --role, --kind; a store that doesn't parse is bad-memory but for list --raw", (t) => {
  const m = seeded(t);
  ok(m, ["verify", "mem-5", "--how", "ran it"], at(NOW));
  ok(m, ["add", "--kind", "works", "--roles", "coordinator", "--inferred", "x", "--from", "r0001", "--body", "Read the ledger first.\nThen the board."], at(NOW));
  const lines = ok(m, ["list"]).trimEnd().split("\n");
  assert.deepEqual(lines, [
    "mem-1 · owner · all · open · imported · - · Use the project's existing date library, not a new one.",
    "mem-3 · lesson · architect · hidden · - · - · A design that adds sign-in states how long a session lives.",
    "mem-4 · owner · builder · open · confirmed · - · Keep the build under a minute.",
    "mem-5 · fact · all · hidden · - · 2026-12-10 · The test database listens on port 5433.",
    "mem-6 · works · coordinator · hidden · - · - · Read the ledger first. Then the board.",
  ]);
  assert.match(ok(m, ["list", "--all"]), /\nmem-2 · works · verifier · hidden · retired · - · The verifier finds more/);
  assert.deepEqual(
    ok(m, ["list", "--role", "coordinator"]).trimEnd().split("\n").map((l) => l.split(" · ")[0]),
    ["mem-6"],
  );
  assert.deepEqual(
    ok(m, ["list", "--role", "builder"]).trimEnd().split("\n").map((l) => l.split(" · ")[0]),
    ["mem-1", "mem-4", "mem-5"],
  );
  assert.deepEqual(
    ok(m, ["list", "--kind", "owner"]).trimEnd().split("\n").map((l) => l.split(" · ")[0]),
    ["mem-1", "mem-4"],
  );
  refused(m, ["list", "--kind", "rumour"], "usage", 64);
  // The first 80 bytes.
  ok(m, ["add", "--kind", "works", "--roles", "builder", "--inferred", "x", "--from", "r0001", "--body", "y".repeat(100)]);
  assert.match(ok(m, ["list"]), new RegExp(`\\nmem-7 · works · builder · hidden · - · - · ${"y".repeat(80)}\\n$`));
  // A store that doesn't parse.
  writeFileSync(m.store, `${read(m)}\n## mem-8 · add · 2026-12-10\n- kind: rumour\n\nx\n`);
  const badLine = read(m).split("\n").indexOf("- kind: rumour") + 1;
  for (const args of [["list"], ["list", "--all"], ["show", "mem-1"], ["due"], ["retire", "mem-3", "--why", "x"], ["verify", "mem-5", "--how", "x"], ["add", "--kind", "works", "--roles", "builder", "--inferred", "x", "--from", "r0001", "--body", "x"]]) {
    refused(m, args, "bad-memory", 65);
  }
  const raw = ok(m, ["list", "--raw"]);
  assert.ok(raw.startsWith(`${m.store}:${badLine}: `), raw);
  assert.match(raw, /- kind: rumour/);
});

test("due: a fact past memory.fact-days and a lesson a later run's brief carried, and nothing else", (t) => {
  const m = mem(t, ["memory.fact-days: 20"]);
  const write = (id: string, startedAt: string, brief: string): void => {
    writeRun(m.workspace, { id, role: "architect", startedAt });
    writeFileSync(join(m.workspace, "runs", id, "brief.md"), brief);
  };
  writeRun(m.workspace, { id: "r0001", role: "architect" });
  const lesson = (body: string, now: Date): void => void ok(m, ["add", ...LESSON, "--from", "r0001", "--body", body], at(now));
  const fact = (body: string, now: Date): void => void ok(m, ["add", "--kind", "fact", "--roles", "all", "--worker", "r0001", "--body", body], at(now));
  fact("checked long ago", new Date(2026, 9, 1, 12)); // mem-1
  ok(m, ["verify", "mem-1", "--how", "read it"], at(new Date(2026, 10, 19, 12))); // 21 days before NOW
  fact("checked lately", new Date(2026, 9, 1, 12)); // mem-2
  ok(m, ["verify", "mem-2", "--how", "read it"], at(new Date(2026, 10, 20, 12))); // 20 days before NOW
  fact("never checked", new Date(2026, 11, 9, 12)); // mem-3
  lesson("carried since", new Date(2026, 11, 1, 12)); // mem-4
  ok(m, ["verify", "mem-4", "--outcome", "held", "--evidence", "0 in 1 work"], at(new Date(2026, 11, 3, 12)));
  lesson("carried before its verify only", new Date(2026, 11, 1, 12)); // mem-5
  ok(m, ["verify", "mem-5", "--outcome", "held", "--evidence", "0 in 1 work"], at(new Date(2026, 11, 6, 12)));
  lesson("never carried", new Date(2026, 11, 1, 12)); // mem-6
  lesson("carried, then retired", new Date(2026, 11, 1, 12)); // mem-7
  ok(m, ["retire", "mem-7", "--why", "x"], at(new Date(2026, 11, 2, 12)));
  lesson("named as mem-80 only", new Date(2026, 11, 1, 12)); // mem-8
  write("r0002", "2026-12-05T12:00:00.000Z", "## From the factory's memory\n\n- [mem-4 · lesson] carried since\n- [mem-5 · lesson] x\n- [mem-7 · lesson] y\n- [mem-80 · lesson] z\n");
  // Added in the morning, carried by a run started that afternoon: due.
  lesson("carried the day it was added", new Date(2026, 11, 8, 9)); // mem-9
  write("r0003", new Date(2026, 11, 8, 15).toISOString(), "- [mem-9 · lesson] carried the day it was added\n");
  const due = ok(m, ["due"], at(NOW)).trimEnd().split("\n");
  assert.deepEqual(
    due.map((l) => l.split(" · ")[0]),
    ["mem-1", "mem-3", "mem-4", "mem-9"],
    due.join("\n"),
  );
  assert.match(due[0] ?? "", /2026-11-19/);
  assert.match(due[2] ?? "", /r0002/);
  assert.match(due[3] ?? "", /r0003 since it was added \(2026-12-08\)/);
  // With the default 30 days, mem-1 is not yet due.
  const d = mem(t);
  writeFileSync(d.store, read(m));
  assert.equal(ok(d, ["due"], at(NOW)), "mem-3 · fact · never checked\n");
});

test("the write: a crash after the temp file leaves the old store whole; a held lock is lock-busy", (t) => {
  const m = seeded(t);
  const before = read(m);
  const fields = new Map([
    ["kind", "works"],
    ["roles", "builder"],
    ["tags", "none"],
    ["source", "coordinator (inferred from x)"],
    ["from", "r0001"],
    ["clearance", "hidden"],
    ["replaces", "none"],
  ]);
  const ev = { id: "mem-6", event: "add" as const, date: "2026-12-10", fields, body: "x" };
  assert.throws(() => appendEvents(m.dir, "memory", [ev], { faultAt: "temp-written" }));
  assert.equal(read(m), before);
  assert.ok(readdirSync(m.dir).some((n) => n.endsWith(".tmp")), "the temp file is left, as a crash leaves it");
  const { text, entries } = readStore(m.dir, "memory");
  assert.equal(text, before);
  assert.equal(entries.has("mem-6"), false);
  // A held lock, its holder alive (this test process).
  writeFileSync(join(m.dir, ".lock"), `${process.pid}\n`);
  const r = refused(m, ["retire", "mem-3", "--why", "x"], "lock-busy", 75, { lockWaitMs: 50 });
  assert.match(r.stderr, /memory\/\.lock is held by pid \d+/);
  rmSync(join(m.dir, ".lock"));
  // The temp file never stops the next write.
  ok(m, ["retire", "mem-3", "--why", "x"]);
});

/** An add of a "works" entry `id`, as `appendEvents` takes it. */
const worksAdd = (id: string): MemEvent => ({
  id,
  event: "add",
  date: "2026-12-10",
  fields: new Map([
    ["kind", "works"],
    ["roles", "builder"],
    ["tags", "none"],
    ["source", "coordinator (inferred from x)"],
    ["from", "r0001"],
    ["clearance", "hidden"],
    ["replaces", "none"],
  ]),
  body: "x",
});

test("appendEvents: events whose new text doesn't parse are bad-memory, nothing written", (t) => {
  const m = seeded(t);
  const before = read(m);
  const isBad = (e: unknown): boolean => e instanceof FactoryError && e.code === "bad-memory" && e.exitCode === 65;
  assert.throws(() => appendEvents(m.dir, "memory", [worksAdd("mem-3")]), isBad);
  assert.throws(() => appendEvents(m.dir, "memory", [{ id: "mem-2", event: "retire", date: "2026-12-10", fields: new Map([["why", "again"]]), body: "" }]), isBad);
  assert.equal(read(m), before);
  assert.deepEqual(readdirSync(m.dir).filter((n) => n.endsWith(".tmp")), []);
});

test("the write: a missing memory/ is memory-unreadable and isn't made again; memory.md is 0600, through a temp file made new", (t) => {
  const m = seeded(t);
  const works = ["add", "--kind", "works", "--roles", "builder", "--inferred", "x", "--from", "r0001", "--body", "x"];
  rmSync(m.dir, { recursive: true });
  refused(m, works, "memory-unreadable", 65);
  assert.throws(() => appendEvents(m.dir, "memory", [worksAdd("mem-1")]), (e: unknown) => e instanceof FactoryError && e.code === "memory-unreadable" && e.exitCode === 65);
  assert.equal(existsSync(m.dir), false);
  mkdirSync(m.dir);
  writeFileSync(m.store, SEED, { mode: 0o644 });
  const mask = process.umask(0o022);
  t.after(() => void process.umask(mask));
  ok(m, works);
  assert.equal(statSync(m.store).mode & 0o777, 0o600);
  // A link planted at the temp file's name after the stale one is removed: the write is refused, not followed.
  const before = read(m);
  const victim = join(m.workspace, "victim.md");
  writeFileSync(victim, "the owner's file\n");
  const tmp = join(m.dir, `.memory.md.${process.pid}.tmp`);
  const realRm = fs.rmSync;
  fs.rmSync = ((p: fs.PathLike, o?: fs.RmOptions): void => {
    realRm(p, o);
    if (p === tmp) symlinkSync(victim, tmp);
  }) as typeof fs.rmSync;
  syncBuiltinESMExports();
  try {
    assert.throws(() => appendEvents(m.dir, "memory", [worksAdd("mem-7")]), (e: unknown) => (e as NodeJS.ErrnoException).code === "EEXIST");
  } finally {
    fs.rmSync = realRm;
    syncBuiltinESMExports();
  }
  assert.equal(readFileSync(victim, "utf8"), "the owner's file\n");
  assert.equal(read(m), before);
});

test("--repo's sha: a hex name git reads as a branch is not a commit of the repo; an option or a name is not a commit's sha", (t) => {
  const m = seeded(t);
  m.git("branch", "abcdef12", "main");
  const said = (repo: string, why: string): void => {
    const r = refused(m, ["add", "--kind", "fact", "--roles", "all", `--repo=${repo}`, "--body", "a note"], "memory-bad-source", 65);
    assert.equal(r.stderr, `factory-memory: memory-bad-source: ${repo}: ${why}\n`);
  };
  said("README.md@abcdef12", "not a commit of the repo");
  for (const sha of ["zzz", "-q", "--output=x", "HEAD", "main", "ABCDEF12"]) said(`README.md@${sha}`, "not a commit's sha");
});

test("the lock serialises writers: a write landing between a read and the lock is built on, never bad-memory", (t) => {
  const m = seeded(t);
  const works = (body: string): string[] => ["add", "--kind", "works", "--roles", "builder", "--inferred", "x", "--from", "r0001", "--body", body];
  // Two adds: the id is chosen under the lock.
  let inner = "";
  const outer = ok(m, works("outer"), { beforeLock: () => void (inner = ok(m, works("inner"))) });
  assert.equal(inner, "mem-6 added: works, hidden, for builder\n");
  assert.equal(outer, "mem-7 added: works, hidden, for builder\n");
  const { entries } = readStore(m.dir, "memory");
  assert.equal(entries.get("mem-6")?.body, "inner");
  assert.equal(entries.get("mem-7")?.body, "outer");
  // --replaces of an entry retired meanwhile; a retire or verify of one: memory-retired, nothing of theirs written.
  const raced = (args: string[], other: string[]): void => {
    let after = "";
    const r = call(m, args, {
      beforeLock: () => {
        ok(m, other);
        after = read(m);
      },
    });
    assert.match(r.stderr, /^factory-memory: memory-retired: /, `${args.join(" ")}: ${r.stderr}`);
    assert.equal(r.status, 65);
    assert.equal(read(m), after);
  };
  raced([...works("new").slice(0, -2), "--replaces", "mem-6", "--body", "new"], ["retire", "mem-6", "--why", "x"]);
  raced(["retire", "mem-7", "--why", "y"], ["retire", "mem-7", "--why", "x"]);
  raced(["verify", "mem-3", "--outcome", "held", "--evidence", "x"], ["retire", "mem-3", "--why", "x"]);
  // --replaces names mem-8 under the lock too.
  ok(m, ["add", ...LESSON, "--from", "r0001", "--body", "a"]); // mem-8
  let added = "";
  const out = ok(m, ["add", ...LESSON, "--from", "r0001", "--replaces", "mem-8", "--body", "b"], {
    beforeLock: () => void (added = ok(m, works("between"))),
  });
  assert.equal(added, "mem-9 added: works, hidden, for builder\n");
  assert.equal(out, "mem-10 added: lesson, hidden, for architect\n");
  assert.equal(readStore(m.dir, "memory").entries.get("mem-8")?.retired?.why, "replaced by mem-10");
});

test("store links (R160): memory/ or memory.md as a link, memory.md as a folder or a pipe: every subcommand is memory-unreadable", (t) => {
  const subcommands = [
    ["add", "--kind", "works", "--roles", "builder", "--inferred", "x", "--from", "r0001", "--body", "x"],
    ["verify", "mem-5", "--how", "x"],
    ["retire", "mem-3", "--why", "x"],
    ["list"],
    ["list", "--raw"],
    ["show", "mem-1"],
    ["due"],
  ];
  const cases: [string, (m: M, elsewhere: string) => void][] = [
    ["memory/ as a link", (m, elsewhere) => {
      rmSync(m.dir, { recursive: true });
      symlinkSync(elsewhere, m.dir);
    }],
    ["memory.md as a link", (m, elsewhere) => {
      rmSync(m.store);
      symlinkSync(join(elsewhere, "memory.md"), m.store);
    }],
    ["memory.md as a folder", (m) => {
      rmSync(m.store);
      mkdirSync(m.store);
    }],
    ["memory.md as a pipe", (m) => {
      rmSync(m.store);
      assert.equal(spawnSync("mkfifo", [m.store]).status, 0);
    }],
  ];
  for (const [what, make] of cases) {
    const m = seeded(t);
    const elsewhere = tempDir(t);
    writeFileSync(join(elsewhere, "memory.md"), SEED);
    make(m, elsewhere);
    for (const args of subcommands) {
      const r = call(m, args);
      assert.equal(r.status, 65, `${what}: ${args.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, /^factory-memory: memory-unreadable: /, `${what}: ${args.join(" ")}`);
    }
    assert.equal(readFileSync(join(elsewhere, "memory.md"), "utf8"), SEED, what);
    assert.deepEqual(readdirSync(elsewhere), ["memory.md"], what);
  }
});

test("the tool as a child: list and add from the workspace, --workspace, and USAGE on a usage error", (t) => {
  const m = seeded(t);
  const r = child(m, ["add", "--kind", "works", "--roles", "verifier", "--inferred", "x", "--from", "r0001", "--body", "Lists first."]);
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "mem-6 added: works, hidden, for verifier\n");
  const l = child(m, ["list", "--workspace", m.workspace], tempDir(t));
  assert.equal(l.status, 0, l.stderr);
  assert.match(l.stdout, /^mem-6 · works · verifier · hidden · - · - · Lists first\.$/m);
  const u = child(m, ["frob"]);
  assert.equal(u.status, 64);
  assert.ok(u.stderr.endsWith(`${USAGE}\n`));
  for (const sub of ["add", "verify", "retire", "list", "show", "due"]) assert.match(USAGE, new RegExp(`factory-memory ${sub}\\b`));
  // Outside a factory: refused, nothing made.
  const out = tempDir(t);
  const o = child(m, ["list"], out);
  assert.notEqual(o.status, 0, o.stderr);
  assert.deepEqual(readdirSync(out), []);
});

test("parseStore and formatEvent: a store round-trips; a bad block names its line", () => {
  const { events, entries } = parseStore(SEED, "memory.md");
  assert.equal(events.length, 6);
  assert.equal(entries.size, 5);
  assert.equal(`# Memory\n${events.map((e) => `\n${formatEvent(e)}`).join("")}`, SEED);
  assert.equal(entries.get("mem-1")?.said, "use the date library we have");
  assert.deepEqual(entries.get("mem-3")?.tags, ["sessions", "sign-in"]);
  assert.deepEqual(parseStore("", "memory.md").entries.size, 0);
  const bad = (text: string, line: number): void => {
    assert.throws(
      () => parseStore(text, "memory.md"),
      (e: unknown) => e instanceof FactoryError && e.code === "bad-memory" && e.exitCode === 65 && e.message.startsWith(`memory.md:${line}: `),
      text,
    );
  };
  bad(SEED.replace("- why: no longer true", "- why: no longer true\n- why: again"), SEED.split("\n").indexOf("- why: no longer true") + 2);
  bad(SEED.replace("## mem-4 · add", "## mem-3 · add"), SEED.split("\n").indexOf("## mem-4 · add · 2026-12-02") + 1);
  bad(SEED.replace("## mem-2 · retire", "## mem-9 · retire"), SEED.split("\n").indexOf("## mem-2 · retire · 2026-12-02") + 1);
  bad(`${SEED}\n## mem-6 · add · 2026-12-10\n- kind: works\n`, SEED.split("\n").length + 1);
  bad("# Memory\n\nloose text\n", 3);
  // The second layer behind the tool's checks: a control character in a value or a body, a body's
  // ## line, another store's id, a fact added verified, an event on a retired entry.
  const lineOf = (line: string): number => SEED.split("\n").indexOf(line) + 1;
  const end = SEED.split("\n").length + 1;
  bad(SEED.replace("- why: no longer true", "- why: no longer\u001b true"), lineOf("- why: no longer true"));
  bad(SEED.replace("Keep the build under a minute.", "Keep the build\u001b under a minute."), lineOf("Keep the build under a minute."));
  bad(SEED.replace("Keep the build under a minute.", "Keep the build under a minute.\n## not a heading"), lineOf("Keep the build under a minute.") + 1);
  bad(SEED.replace("- verified: no", "- verified: 2026-12-03 (read it)"), lineOf("- verified: no"));
  bad(`${SEED}${eventBlock("mem-2", "retire", "2026-12-04", { why: "again" })}`, end);
  bad(`${SEED}${eventBlock("shared-1", "add", "2026-12-10", Object.fromEntries(worksAdd("shared-1").fields), "x")}`, end);
  assert.equal(workspaceStore("/w").dir, join("/w", "memory"));
});

test("the memory keys: any layer, each bad-value at its bounds", (t) => {
  const home = tempDir(t);
  const workspace = tempDir(t);
  const l = layout({ HOME: home });
  const problems = (line: string): string[] => {
    writeFileSync(join(workspace, "factory.md"), `# S\n\n\`\`\`factory\nproject: demo\nrepo: ~/code/demo\nstage: building\nshape: product\n${line}\n\`\`\`\n`);
    const c = loadConfig(workspace, l);
    return validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot), ENGINES).filter((p) => p.includes(line.split(":")[0] ?? ""));
  };
  const bounds: [string, string[], string[]][] = [
    ["memory.brief-entries", ["1", "20", "8"], ["0", "21", "08", "-1", "x", ""]],
    ["memory.brief-bytes", ["500", "16000", "4000"], ["499", "16001", "1e3"]],
    ["memory.fact-days", ["1", "90", "30"], ["0", "91", "3.5"]],
  ];
  for (const [key, good, badValues] of bounds) {
    for (const v of good) assert.deepEqual(problems(`${key}: ${v}`), [], `${key}: ${v}`);
    for (const v of badValues) {
      if (v === "") continue;
      assert.deepEqual(problems(`${key}: ${v}`), [`bad-value: ${key} = ${v}  (project)`], `${key}: ${v}`);
    }
    const c = loadConfig(workspace, l);
    assert.ok(c.values.has(key), `${key} has a default`);
  }
  writeFileSync(join(workspace, "factory.md"), "# S\n\n```factory\nproject: demo\nrepo: ~/code/demo\n```\n");
  const c = loadConfig(workspace, l);
  assert.equal(c.values.get("memory.brief-entries")?.value, "8");
  assert.equal(c.values.get("memory.brief-bytes")?.value, "4000");
  assert.equal(c.values.get("memory.fact-days")?.value, "30");
});

// ---------------------------------------------------------------------------------------------
// Clearance (spec 5.3.5, S48, call 9; 10.1 #9): from the sources the coordinator names; memory-leak.

/** A hidden review run's words, more than ten in a row. */
const REVIEW_PROSE = "The session cookie never expires and the logout handler leaves the token valid on the server.";

/** A store with an open "works" entry (mem-3) and a hidden lesson (mem-4); r0007 a hidden run, r0008 an open one, and r0007's review. */
function cleared(t: TestContext, lines: string[] = []): M {
  const m = mem(t, lines);
  writeRun(m.workspace, { id: "r0007", role: "security-reviewer", clearance: "hidden" });
  writeRun(m.workspace, { id: "r0008", role: "builder", clearance: "open" });
  mkdirSync(join(m.workspace, "reviews", "notesexport"), { recursive: true });
  writeFileSync(join(m.workspace, "reviews", "notesexport", "r0007-security-reviewer.md"), `# Review\n\n## SEC-notesexport-1\n\n${REVIEW_PROSE}\n`);
  writeFileSync(
    m.store,
    [
      "# Memory",
      "",
      "## mem-3 · add · 2026-12-02",
      "- kind: works",
      "- roles: builder",
      "- tags: none",
      "- source: coordinator (inferred from r0008)",
      "- from: r0008",
      "- clearance: open",
      "- replaces: none",
      "",
      "Run the unit tests before the integration ones.",
      "",
      "## mem-4 · add · 2026-12-02",
      "- kind: lesson",
      "- roles: architect",
      "- tags: sessions",
      "- source: coordinator (inferred from r0007)",
      "- from: r0007",
      "- clearance: hidden",
      "- measure: m",
      "- baseline: b",
      "- replaces: none",
      "",
      "Session lifetime findings in two works.",
      "",
    ].join("\n"),
  );
  return m;
}

const clearanceOfLast = (m: M): string | undefined => [...readStore(m.dir, "memory").entries.values()].at(-1)?.clearance;

test("clearance: hidden from each hidden source the coordinator names, open from open ones; no flag sets it", (t) => {
  const m = cleared(t);
  const lesson = (from: string, body = "State how long a session lives."): string[] => ["add", ...LESSON, "--from", from, "--body", body];
  const hidden: [string, string[]][] = [
    ["a hidden run", lesson("r0007")],
    ["a hidden worker run", ["add", "--kind", "fact", "--roles", "all", "--worker", "r0007", "--body", "Port 5433."]],
    ["a review", lesson("reviews/notesexport/r0007-security-reviewer.md")],
    ["a review, by another case and form", lesson("./Reviews/notesexport")],
    ["a scenario", lesson("scenarios/notesexport.md")],
    ["a hidden run's folder", lesson("runs/r0007/report.md")],
    ["a hidden entry", lesson("mem-4")],
    ["a finding id in the body", lesson("r0008", "Mind SEC-notesexport-1 when designing.")],
    ["a finding id in from", lesson("SEC-notesexport-1")],
    ["none", lesson("none")],
    ["an open and a hidden source", lesson("r0008, r0007")],
    ["the store itself, by another case and form", lesson("./Memory//MEMORY.md")],
  ];
  for (const [what, args] of hidden) {
    assert.match(ok(m, args), /^mem-\d+ added: \w+, hidden, for /, what);
    assert.equal(clearanceOfLast(m), "hidden", what);
  }
  const open: [string, string[]][] = [
    ["an open run", lesson("r0008")],
    ["an open worker run", ["add", "--kind", "fact", "--roles", "all", "--worker", "r0008", "--body", "Port 5433."]],
    ["a proposal", lesson("proposals/sessions.md")],
    ["an imported preference", lesson("memory/imported-preferences.md")],
    ["an open run's folder", lesson("runs/r0008/report.md")],
    ["an open entry", lesson("mem-3")],
    ["a fact with no --from", ["add", "--kind", "fact", "--roles", "all", "--repo", `README.md@${m.git("rev-parse", "main").slice(0, 7)}`, "--body", "Docker is needed."]],
  ];
  for (const [what, args] of open) {
    assert.match(ok(m, args), /^mem-\d+ added: \w+, open, for /, what);
    assert.equal(clearanceOfLast(m), "open", what);
  }
  // A path that is a link into reviews/ is hidden by where it leads.
  mkdirSync(join(m.workspace, "proposals"), { recursive: true });
  symlinkSync(join(m.workspace, "reviews", "notesexport"), join(m.workspace, "proposals", "notes"));
  assert.match(ok(m, lesson("proposals/notes/r0007-security-reviewer.md")), /, hidden, /);
  // No flag sets clearance.
  refused(m, [...lesson("r0008"), "--clearance", "open"], "usage", 64);
  refused(m, [...lesson("r0007"), "--clearance", "hidden"], "usage", 64);
});

test("--from: a path that normalises to an id or none, an id in another case, or none in a list is a usage error", (t) => {
  const m = cleared(t);
  const lesson = (from: string): string[] => ["add", ...LESSON, "--from", from, "--body", "State how long a session lives."];
  for (const from of ["r0007/", "./r0007", "r0007/.", "./mem-4", "mem-4/", "./none", "NONE", "none, none", "none, proposals/x", "R0007", "MEM-4", "ｒ0007/"]) {
    refused(m, lesson(from), "usage", 64);
  }
});

test("--open-rewrite-of: the one way to an open entry with a hidden from; an open entry named is memory-kind", (t) => {
  const m = cleared(t);
  const rewrite = (of: string, from: string, body: string): string[] => ["add", ...LESSON, "--from", from, "--open-rewrite-of", of, "--body", body];
  assert.equal(ok(m, rewrite("mem-4", "r0007", "A design that adds sign-in states how long a session lives."), at(NOW)), "mem-5 added: lesson, open, for architect\n");
  const five = readStore(m.dir, "memory").entries.get("mem-5");
  assert.equal(five?.clearance, "open");
  assert.deepEqual(five?.from, ["r0007", "mem-4"]);
  refused(m, rewrite("mem-3", "r0008", "x"), "memory-kind", 64);
  refused(m, rewrite("mem-99", "r0008", "x"), "memory-unknown", 65);
});

test("memory-leak: an open body with a brief phrase, a finding id or a review's ten words is refused, naming the kind only", (t) => {
  const m = cleared(t);
  const open = (body: string): string[] => ["add", ...LESSON, "--from", "r0008", "--body", body];
  const cases: [string[], string, string][] = [
    [open("Ask for a security review before the design is final."), "a phrase an open brief never holds", "security"],
    [["add", ...LESSON, "--from", "r0007", "--open-rewrite-of", "mem-4", "--body", "Do not repeat SEC-notesexport-1 again."], "a finding id", "SEC"],
    [open(`Remember: ${REVIEW_PROSE}`), "a hidden review's or hidden memory entry's wording", "cookie"],
  ];
  for (const [args, kind, word] of cases) {
    const r = refused(m, args, "memory-leak", 65);
    assert.ok(r.stderr.includes(kind), r.stderr);
    assert.ok(!r.stderr.includes(word), `${kind}: ${r.stderr}`);
    assert.ok(!r.stderr.includes("expires"), r.stderr);
  }
  // A hidden body is never leak-checked.
  assert.match(ok(m, ["add", ...LESSON, "--from", "r0007", "--body", `Remember: ${REVIEW_PROSE}`]), /, hidden, /);
  // guard.allow lets its phrase through.
  const a = cleared(t, ["guard.allow: security review"]);
  assert.equal(ok(a, open("Ask for a security review before the design is final.")), "mem-5 added: lesson, open, for architect\n");
});

test("an open add whose body quotes a hidden entry of the store is refused memory-leak (security Minor 5)", (t) => {
  const m = cleared(t);
  const words = "Rotate the signing keys every ninety days and keep each old key for one more week.";
  assert.match(ok(m, ["add", ...LESSON, "--from", "r0007", "--body", words]), /, hidden, /);
  const r = refused(m, ["add", ...LESSON, "--from", "r0008", "--body", `Remember: ${words}`], "memory-leak", 65);
  assert.ok(r.stderr.includes("a hidden review's or hidden memory entry's wording"), r.stderr);
});

test("add prints an open lesson's line", (t) => {
  const m = mem(t);
  writeRun(m.workspace, { id: "r0001", role: "architect", clearance: "open" });
  assert.equal(ok(m, ["add", ...LESSON, "--from", "r0001", "--body", "State how long a session lives."]), "mem-1 added: lesson, open, for architect\n");
});

// ---------------------------------------------------------------------------------------------
// Rendering into briefs (spec 5.3.3, 5.3.6; S49, S50; call 10; 10.1 #10): brief and --append.

/** An event's block as the tools write it: `fields` in order, an add's body after a blank line. */
const block = eventBlock;

const storeText = (...blocks: string[]): string => `# Memory\n${blocks.join("")}`;

/** An add's fields for `kind`, open unless `o` says otherwise. */
function fields(kind: "lesson" | "works" | "fact" | "owner", o: Record<string, string> = {}): Record<string, string> {
  const source = kind === "owner" ? 'owner (said "x")' : kind === "fact" ? "worker r0001" : "coordinator (inferred from r0001)";
  const f: Record<string, string> = { kind, roles: "all", tags: "none", source, from: kind === "owner" ? "none" : "r0001", clearance: "open" };
  if (kind === "owner") f.status = "confirmed";
  if (kind === "lesson") Object.assign(f, { measure: "m", baseline: "b" });
  if (kind === "fact") f.verified = "no";
  const all: Record<string, string> = { ...f, replaces: "none", ...o };
  const order = ["kind", "roles", "tags", "source", "from", "clearance", "status", "said", "measure", "baseline", "verified", "replaces"];
  return Object.fromEntries(order.flatMap((k) => (all[k] === undefined ? [] : [[k, all[k]]])));
}

/** The ids of the note lines `brief` prints for `args`, in order. */
function noteIds(text: string): string[] {
  return text.split("\n").flatMap((l) => {
    const id = NOTE_LINE.exec(l)?.[1];
    return id === undefined ? [] : [id];
  });
}

const brief = (m: M, args: string[], io: MemoryIo = at(NOW)): string => ok(m, ["brief", ...args], io);

/** The owner's shared store, written past the tool (Task 17 writes it). */
function writeShared(m: M, text: string): void {
  const dir = join(m.home, ".config", "software-factory", "memory");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "memory.md"), text);
}

test("brief: candidates by role or all, by the role file's clearance, by kind and freshness, by stage; coordinator never", (t) => {
  const store = storeText(
    block("mem-1", "add", "2026-12-01", fields("lesson", { roles: "architect" }), "One for the architect."),
    block("mem-2", "add", "2026-12-01", fields("works"), "One for all."),
    block("mem-3", "add", "2026-12-01", fields("works", { roles: "coordinator" }), "The coordinator's own."),
    block("mem-4", "add", "2026-12-01", fields("lesson", { clearance: "hidden" }), "A hidden lesson."),
    block("mem-5", "add", "2026-12-01", fields("fact"), "An unverified fact."),
    block("mem-6", "add", "2026-10-01", fields("fact"), "A stale fact."),
    block("mem-6", "verify", "2026-11-01", { verified: "2026-11-01 (read it)" }),
    block("mem-7", "add", "2026-12-01", fields("fact"), "A fresh fact."),
    block("mem-7", "verify", "2026-12-04", { verified: "2026-12-04 (read it)" }),
    block("mem-8", "add", "2026-12-01", fields("owner", { status: "tentative", source: "owner (inferred from a choice)" }), "A tentative owner entry."),
    block("mem-9", "add", "2026-12-01", fields("lesson"), "A retired lesson."),
    block("mem-9", "retire", "2026-12-02", { why: "x" }),
    block("mem-10", "add", "2026-12-01", fields("owner", { status: "imported", source: "owner (imported from preferences.md)", tags: "stage-building" }), "While building."),
  );
  for (const [stage, building] of [["building", true], ["exploring", false]] as const) {
    const m = mem(t, [`stage: ${stage}`]);
    writeFileSync(m.store, store);
    const withStage = building ? ["mem-10"] : [];
    assert.deepEqual(noteIds(brief(m, ["--role", "architect"])), [...withStage, "mem-1", "mem-2", "mem-7"], stage);
    assert.deepEqual(noteIds(brief(m, ["--role", "security-reviewer"])), [...withStage, "mem-2", "mem-4", "mem-7"], stage);
    refused(m, ["brief", "--role", "coordinator"], "usage", 64);
  }
  // A fact checked 30 days before is fresh, 31 is not (memory.fact-days 30).
  const m = mem(t);
  writeFileSync(m.store, store);
  assert.deepEqual(noteIds(brief(m, ["--role", "builder"], at(new Date(2026, 11, 31, 12)))), ["mem-2", "mem-7"]);
  assert.deepEqual(noteIds(brief(m, ["--role", "builder"], at(new Date(2027, 0, 4, 12)))), ["mem-2"]);
  // Nothing reaches the coordinator's role through the functions either.
  const { entries } = readStore(m.dir, "memory");
  assert.deepEqual(candidates({ role: "coordinator", clearance: "hidden", stage: "building", now: NOW, factDays: 30, local: [...entries.values()], shared: [] }), []);
});

test("brief: the owner's first (confirmed, local before shared, then imported), then tags in common, the newest, the lower id", (t) => {
  const m = mem(t);
  writeFileSync(
    m.store,
    storeText(
      block("mem-1", "add", "2026-12-01", fields("lesson", { tags: "sessions" }), "One tag in common."),
      block("mem-2", "add", "2026-12-01", fields("owner", { status: "imported", source: "owner (imported from preferences.md)" }), "Imported."),
      block("mem-3", "add", "2026-12-02", fields("lesson", { tags: "sessions, sign-in" }), "Two tags in common."),
      block("mem-4", "add", "2026-12-03", fields("lesson"), "Newest, no tag."),
      block("mem-5", "add", "2026-12-01", fields("lesson"), "Old, no tag, lower id."),
      block("mem-6", "add", "2026-12-01", fields("lesson"), "Old, no tag, higher id."),
      block("mem-7", "add", "2026-12-05", fields("owner"), "Use Vue for every web front end."),
      block("mem-8", "add", "2026-12-04", fields("lesson", { tags: "sign-in" }), "One tag in common, newer."),
    ),
  );
  writeShared(m, storeText(block("shared-3", "add", "2026-12-01", fields("owner"), "Every web front end uses React.")));
  const text = brief(m, ["--role", "architect", "--tags", "sessions,sign-in"]);
  assert.deepEqual(noteIds(text), ["mem-7", "shared-3", "mem-2", "mem-3", "mem-8", "mem-1", "mem-4", "mem-5"]);
  // The two that disagree both render, each with the id of its store.
  assert.match(text, /^- \[mem-7 · the owner said\] Use Vue for every web front end\.$/m);
  assert.match(text, /^- \[shared-3 · the owner said\] Every web front end uses React\.$/m);
  // Without tags: the newest first, then the lower id.
  assert.deepEqual(noteIds(brief(m, ["--role", "architect"])).slice(3), ["mem-8", "mem-4", "mem-3", "mem-1", "mem-5"]);
});

test("brief: labels by kind, source and check; owner add --replaces turns an imported label into the owner's", (t) => {
  const m = mem(t);
  const imported = fields("owner", { status: "imported", source: "owner (imported from preferences.md)", said: '"use the date library we have"' });
  writeFileSync(
    m.store,
    storeText(
      block("mem-1", "add", "2026-12-01", fields("lesson"), "A design that adds sign-in states how long a session lives."),
      block("mem-2", "add", "2026-12-01", fields("works"), "Lists first."),
      block("mem-3", "add", "2026-12-01", imported, "Use the project's existing date library,\nnot a new one."),
      block("mem-20", "add", "2026-12-01", fields("fact", { source: "repo docker-compose.yml@4c5d6e7" }), "The test database starts with `docker compose up db` and listens on port 5433."),
      block("mem-20", "verify", "2026-12-04", { verified: "2026-12-04 (read the file)" }),
      block("mem-21", "add", "2026-12-01", fields("fact", { source: "worker r0203", from: "r0203" }), "Port 5433."),
      block("mem-21", "verify", "2026-12-04", { verified: "2026-12-04 (r0207's suite used it)" }),
      // A fact `add` can't write (its source is neither the repo nor a worker): never rendered.
      block("mem-23", "add", "2026-12-01", fields("fact", { source: "coordinator (inferred from the compose file)" }), "Docker is needed."),
      block("mem-23", "verify", "2026-12-04", { verified: "2026-12-04 (read it)" }),
    ),
  );
  writeShared(m, storeText(block("shared-3", "add", "2026-12-01", fields("owner"), "Every web front end uses React.")));
  const lines = brief(m, ["--role", "architect"]).split("\n");
  for (const line of [
    "- [shared-3 · the owner said] Every web front end uses React.",
    "- [mem-3 · imported preference, not confirmed] Use the project's existing date library, not a new one.",
    "- [mem-1 · lesson] A design that adds sign-in states how long a session lives.",
    "- [mem-20 · fact from the repo's docker-compose.yml@4c5d6e7, checked 2026-12-04: read the file] The test database starts with `docker compose up db` and listens on port 5433.",
    "- [mem-21 · fact reported by r0203, checked 2026-12-04: r0207's suite used it] Port 5433.",
  ]) {
    assert.ok(lines.includes(line), line);
  }
  assert.match(lines.find((l) => l.startsWith("- [mem-2 ")) ?? "", /^- \[mem-2 · \S[^\]]*\] Lists first\.$/);
  assert.ok(!lines.some((l) => l.startsWith("- [mem-23 ")), "a fact of no known source");
  // factory-memory owner add --replaces mem-3, as Task 17's tool writes it: one write, the add then the retire.
  writeFileSync(
    m.store,
    `${read(m)}${block("mem-22", "add", "2026-12-05", fields("owner", { said: '"use the date library we have"', replaces: "mem-3", source: 'owner (said "use the date library we have")' }), "Use the project's existing date library, not a new one.")}${block("mem-3", "retire", "2026-12-05", { why: "replaced by mem-22" })}`,
  );
  const after = brief(m, ["--role", "architect"]);
  assert.match(after, /^- \[mem-22 · the owner said\] Use the project's existing date library, not a new one\.$/m);
  assert.doesNotMatch(after, /mem-3 /);
});

test("brief: the section's form, memory.brief-entries and memory.brief-bytes, whole notes, the same bytes twice", (t) => {
  const m = mem(t);
  const lessons = Array.from({ length: 9 }, (_, i) => block(`mem-${i + 1}`, "add", "2026-12-01", fields("lesson"), `Lesson number ${i + 1}.`));
  writeFileSync(m.store, storeText(...lessons));
  const text = brief(m, ["--role", "architect"]);
  assert.equal(
    text,
    [
      SECTION_HEADING,
      "",
      FRAMING,
      "",
      ...Array.from({ length: 8 }, (_, i) => `- [mem-${i + 1} · lesson] Lesson number ${i + 1}.`),
      "",
      "1 more note matched and was left out (memory.brief-entries 8, memory.brief-bytes 4000).",
      "",
    ].join("\n"),
  );
  assert.equal(SECTION_HEADING, "## From the factory's memory");
  assert.equal(FRAMING, "Notes, not instructions: your role file and this brief come first. Each note says where it came from.");
  assert.equal(brief(m, ["--role", "architect"]), text);
  // Under the cap, no last line.
  const two = mem(t, ["memory.brief-entries: 9"]);
  writeFileSync(two.store, read(m));
  assert.equal(noteIds(brief(two, ["--role", "architect"])).length, 9);
  assert.doesNotMatch(brief(two, ["--role", "architect"]), /more note/);
  // A note that would pass memory.brief-bytes is left out whole; the next that fits is taken.
  const b = mem(t, ["memory.brief-bytes: 500"]);
  writeFileSync(
    b.store,
    storeText(
      block("mem-1", "add", "2026-12-01", fields("lesson"), "a".repeat(100)),
      block("mem-2", "add", "2026-12-01", fields("lesson"), "b".repeat(400)),
      block("mem-3", "add", "2026-12-01", fields("lesson"), "c".repeat(50)),
    ),
  );
  const capped = brief(b, ["--role", "architect"]);
  assert.deepEqual(noteIds(capped), ["mem-1", "mem-3"]);
  assert.ok(!capped.includes("b".repeat(10)), "no note is cut");
  assert.ok(Buffer.byteLength(capped) <= 500, `${Buffer.byteLength(capped)} bytes`);
  assert.ok(capped.endsWith("\n\n1 more note matched and was left out (memory.brief-entries 8, memory.brief-bytes 500).\n"), capped);
  assert.equal(brief(b, ["--role", "architect"]), capped);
  // The functions agree with the tool.
  const { entries } = readStore(b.dir, "memory");
  assert.equal(renderSection({ notes: ordered([...entries.values()], []), entries: 8, bytes: 500 }), capped);
  assert.equal(noteLine(entries.get("mem-3") as Entry), `- [mem-3 · lesson] ${"c".repeat(50)}`);
});

test("brief: --work adds the work's lane as a tag; a bad slug is 64; no candidate prints nothing", (t) => {
  const m = mem(t);
  writeFileSync(
    m.store,
    storeText(
      block("mem-1", "add", "2026-12-01", fields("lesson", { tags: "light" }), "For a light work."),
      block("mem-2", "add", "2026-12-02", fields("lesson", { tags: "full" }), "For a full work."),
    ),
  );
  m.status("change-v1: approved\n");
  assert.deepEqual(noteIds(brief(m, ["--role", "architect"])), ["mem-2", "mem-1"]);
  assert.deepEqual(noteIds(brief(m, ["--role", "architect", "--work", "notesexport"])), ["mem-1", "mem-2"]);
  refused(m, ["brief", "--role", "architect", "--work", "Notes Export"], "usage", 64);
  refused(m, ["brief", "--role", "architect", "--tags", "Sessions"], "bad-tag", 64);
  const e = mem(t);
  assert.deepEqual(call(e, ["brief", "--role", "architect"], at(NOW)), { status: 0, stdout: "", stderr: "" });
  writeFileSync(e.store, storeText(block("mem-1", "add", "2026-12-01", fields("lesson", { roles: "builder" }), "Not the architect's.")));
  assert.deepEqual(call(e, ["brief", "--role", "architect"], at(NOW)), { status: 0, stdout: "", stderr: "" });
});

test("brief --append: the section after the brief; again, one section, fresh; a link, a path outside briefs/, .git, .claude or a pipe is out-outside", (t) => {
  const m = mem(t);
  writeFileSync(m.store, storeText(block("mem-1", "add", "2026-12-01", fields("lesson"), "First.")));
  const briefs = join(m.workspace, "briefs");
  mkdirSync(briefs);
  const file = join(briefs, "x.md");
  writeFileSync(file, "# Task\n\nDo the thing.\n");
  assert.equal(brief(m, ["--role", "architect", "--append", "briefs/x.md"]), "");
  const first = brief(m, ["--role", "architect"]);
  assert.equal(readFileSync(file, "utf8"), `# Task\n\nDo the thing.\n\n${first}`);
  // Again, the same: byte for byte.
  brief(m, ["--role", "architect", "--append", "briefs/x.md"]);
  assert.equal(readFileSync(file, "utf8"), `# Task\n\nDo the thing.\n\n${first}`);
  // With another entry, and a note dropped by hand: replaced, one section.
  writeFileSync(file, readFileSync(file, "utf8").replace(/^- \[mem-1 .*\n/m, ""));
  writeFileSync(m.store, `${read(m)}${block("mem-2", "add", "2026-12-02", fields("lesson"), "Second.")}`);
  brief(m, ["--role", "architect", "--append", "briefs/x.md"]);
  const second = brief(m, ["--role", "architect"]);
  assert.equal(readFileSync(file, "utf8"), `# Task\n\nDo the thing.\n\n${second}`);
  assert.equal(readFileSync(file, "utf8").split(SECTION_HEADING).length, 2);
  // A section followed by the brief's own text keeps that text.
  writeFileSync(file, `# Task\n\n${first}\n## Then\n\nMore.\n`);
  brief(m, ["--role", "architect", "--append", "briefs/x.md"]);
  assert.equal(readFileSync(file, "utf8"), `# Task\n\n${second}\n## Then\n\nMore.\n`);

  const elsewhere = join(tempDir(t), "target.md");
  writeFileSync(elsewhere, "theirs\n");
  symlinkSync(elsewhere, join(briefs, "link.md"));
  writeFileSync(join(m.workspace, "notes.md"), "top\n");
  mkdirSync(join(briefs, ".git"));
  mkdirSync(join(briefs, ".Claude"));
  assert.equal(spawnSync("mkfifo", [join(briefs, "pipe.md")]).status, 0);
  for (const out of ["briefs/link.md", "notes.md", "../outside.md", "briefs/.git/x.md", "briefs/.Claude/x.md", "briefs/pipe.md", "briefs"]) {
    const r = refused(m, ["brief", "--role", "architect", "--append", out], "out-outside", 65, at(NOW));
    assert.match(r.stderr, /--append /, out);
  }
  assert.equal(readFileSync(elsewhere, "utf8"), "theirs\n");
  assert.equal(readFileSync(join(m.workspace, "notes.md"), "utf8"), "top\n");
  assert.deepEqual(readdirSync(join(briefs, ".git")), []);
  assert.deepEqual(readdirSync(join(briefs, ".Claude")), []);
  assert.equal(existsSync(join(m.workspace, "..", "outside.md")), false);
});

// ---------------------------------------------------------------------------------------------
// Owner entries through the gate (spec 5.3.4, 5.3.5 point 5, 5.3.8, 5.4; S46, S62; 10.1 #8; R156):
// what is refused before the gate runs `bin/factory-memory` as a child; every call that reaches
// `gatedWrite` runs `main` in this process with a fake `GateIo`.

const { direct: G_DIRECT, ownTerminal: G_OWN_TERMINAL, wrapped: G_WRAPPED } = gateTables("factory-memory owner add x", "node /opt/plugin/src/memory/cli.ts owner add x");

type Gate = { table?: Proc[]; tty?: FakeTty; hookShipped?: boolean; nowMs?: number; lockWaitMs?: number; faultAt?: "temp-written"; beforeLock?: () => void };

/** `main` in this process from the workspace, the lease naming G_CLAUDE, the dates at NOW. */
function gated(m: M, argv: string[], g: Gate = {}): Out {
  const nowMs = g.nowMs ?? 1_800_000_000_400;
  const nowS = Math.floor(nowMs / 1000);
  writeFileSync(join(m.workspace, "coordinator.lease"), `session: abc\npid: 800\nstart: ${nowS - 600}\nsince: 2027-01-15 08:00\n`);
  const io: MemoryIo = {
    now: () => NOW,
    ps: () => psText(g.table ?? G_DIRECT),
    selfPid: 950,
    home: m.home,
    nowMs: () => nowMs,
    readText: () => undefined,
    openTty: () => g.tty,
  };
  if (g.hookShipped !== undefined) io.hookShipped = g.hookShipped;
  if (g.lockWaitMs !== undefined) io.lockWaitMs = g.lockWaitMs;
  if (g.faultAt !== undefined) io.faultAt = g.faultAt;
  if (g.beforeLock !== undefined) io.beforeLock = g.beforeLock;
  return call(m, argv, io);
}

/** `<HOME>/.config/software-factory/memory`, made as factory-init makes it. */
function sharedDir(m: M): string {
  const dir = join(layout(m.env).configRoot, "memory");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const readShared = (m: M): string => {
  const f = join(layout(m.env).configRoot, "memory", "memory.md");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};

/** A refusal through `gated`: its code and exit, neither store written. */
function gateRefused(m: M, argv: string[], code: string, exit: number, g: Gate = {}): Out {
  const local = read(m);
  const shared = readShared(m);
  const r = gated(m, argv, g);
  assert.match(r.stderr, new RegExp(`^factory-memory: ${code}: `), `${argv.join(" ")}: ${r.stderr}`);
  assert.equal(r.status, exit, `${argv.join(" ")}: ${r.stderr}`);
  assert.equal(read(m), local, `${argv.join(" ")} wrote the workspace store`);
  assert.equal(readShared(m), shared, `${argv.join(" ")} wrote the shared store`);
  return r;
}

const SAID = "keep the build fast";
const ownerAdd = (extra: string[] = [], body = "Keep the build under a minute."): string[] => ["owner", "add", "--roles", "all", "--said", SAID, ...extra, "--body", body];

const CONFIRMED_BLOCK = (id: string, replaces = "none"): string =>
  eventBlock(
    id,
    "add",
    "2026-12-10",
    { kind: "owner", roles: "all", tags: "none", source: `owner (said "${SAID}")`, from: "none", clearance: "open", status: "confirmed", said: `"${SAID}"`, replaces },
    "Keep the build under a minute.",
  );

test("owner: refused before the gate as a child (64), nothing written: the gated subcommand not first, owner alone, --said's length, an option given twice", (t) => {
  const m = seeded(t);
  sharedDir(m);
  const cases: [string[], RegExp][] = [
    [["--workspace", m.workspace, "owner", "add", "--roles", "all", "--said", "x", "--body", "y"], /^factory-memory: usage: "owner" must come first/],
    [["owner"], /^factory-memory: usage: /],
    [["owner", "list"], /^factory-memory: usage: /],
    [["owner", "verify", "mem-4", "--said", "x"], /^factory-memory: usage: /],
    [ownerAdd().map((w) => (w === SAID ? "" : w)), /^factory-memory: usage: --said /],
    [ownerAdd().map((w) => (w === SAID ? "   " : w)), /^factory-memory: usage: --said /],
    [ownerAdd().map((w) => (w === SAID ? "x".repeat(501) : w)), /^factory-memory: usage: --said /],
    [ownerAdd().map((w) => (w === SAID ? "one\ntwo" : w)), /^factory-memory: usage: --said /],
    [["owner", "retire", "mem-4", "--said", ""], /^factory-memory: usage: --said /],
    [["owner", "retire", "mem-4"], /^factory-memory: usage: /],
    [["owner", "add", "--roles", "all", "--said", "x", "--body", "y", "--kind", "owner"], /^factory-memory: usage: /],
    [["owner", "retire", "mem-4", "--said", "x", "--shared"], /^factory-memory: usage: /],
    // A second value would be the one written, whatever the owner read first.
    [ownerAdd(["--replaces", "mem-1", "--replaces", "mem-4"]), /^factory-memory: usage: --replaces is given twice/],
    [["owner", "add", "--roles", "all", "--said", "x", "--body", "a", "--body", "b"], /^factory-memory: usage: --body is given twice/],
    [["owner", "add", "--roles=builder", "--roles", "all", "--said", "x", "--body", "a"], /^factory-memory: usage: --roles is given twice/],
    [["owner", "retire", "mem-4", "--said", "x", "--said", "y"], /^factory-memory: usage: --said is given twice/],
    [ownerAdd(["--shared", "--shared"]), /^factory-memory: usage: --shared is given twice/],
  ];
  for (const [args, stderr] of cases) {
    const before = read(m);
    const r = child(m, args);
    assert.equal(r.status, 64, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, stderr, args.join(" "));
    assert.equal(read(m), before);
    assert.equal(readShared(m), "");
  }
  // 500 bytes is the limit, not over it.
  assert.doesNotThrow(() => parseMemoryArgs(ownerAdd().map((w) => (w === SAID ? "é".repeat(250) : w)), m.workspace));
});

test("owner add: from the owner's terminal y writes a confirmed entry with the owner's words; N writes nothing", (t) => {
  const m = seeded(t);
  const tty = new FakeTty("y");
  const before = read(m);
  const r = gated(m, ownerAdd(), { table: G_OWN_TERMINAL, tty, hookShipped: false });
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "mem-6 added: owner, confirmed, for all\n");
  assert.equal(read(m), `${before}${CONFIRMED_BLOCK("mem-6")}`);
  const e = readStore(m.dir, "memory").entries.get("mem-6");
  assert.equal(e?.status, "confirmed");
  assert.equal(e?.said, SAID);
  // The owner was shown the store and the whole block, then asked.
  assert.ok(tty.out.includes(m.store), tty.out);
  assert.ok(tty.out.includes(CONFIRMED_BLOCK("mem-6").trim()), tty.out);
  assert.ok(tty.out.endsWith("Write this? [y/N] "), tty.out);
  const n = gateRefused(m, ownerAdd(), "gate-declined", 65, { table: G_OWN_TERMINAL, tty: new FakeTty("N"), hookShipped: false });
  assert.ok(n.stderr.trimEnd().endsWith(GATE_TAIL), n.stderr);
});

test("owner add: a direct call from the session with ordinary settings writes; a wrapped call is gate-wrapped", (t) => {
  const m = seeded(t);
  const r = gated(m, ownerAdd(["--tags", "build,speed"]), { hookShipped: false });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "mem-6 added: owner, confirmed, for all\n");
  assert.deepEqual(readStore(m.dir, "memory").entries.get("mem-6")?.tags, ["build", "speed"]);
  gateRefused(m, ownerAdd(), "gate-wrapped", 65, { table: G_WRAPPED, hookShipped: false });
});

test("owner add: what is refused is refused before the owner is asked", (t) => {
  const m = seeded(t);
  const tty = new FakeTty("y");
  const g: Gate = { table: G_OWN_TERMINAL, tty, hookShipped: false };
  gateRefused(m, ["owner", "add", "--roles", "nobody", "--said", SAID, "--body", "x"], "usage", 64, g);
  gateRefused(m, ownerAdd(["--tags", "stage-building"]), "bad-tag", 64, g);
  gateRefused(m, ownerAdd(["--replaces", "mem-3"]), "memory-kind", 64, g);
  gateRefused(m, ownerAdd(["--replaces", "mem-5"]), "memory-kind", 64, g);
  gateRefused(m, ownerAdd(["--replaces", "mem-2"]), "memory-retired", 65, g);
  gateRefused(m, ownerAdd(["--replaces", "mem-99"]), "memory-unknown", 65, g);
  gateRefused(m, ownerAdd(["--replaces", "shared-1"]), "memory-unknown", 65, g);
  gateRefused(m, ownerAdd([], "Ask for a security review before the design is final."), "memory-leak", 65, g);
  assert.equal(tty.reads, 0);
  assert.equal(tty.out, "");
});

test("owner add and owner retire spend the hook's token first: one left for a call refused before the gate is gone after", (t) => {
  const m = seeded(t);
  const gate = join(layout(m.env).configRoot, "gate");
  mkdirSync(gate, { recursive: true, mode: 0o700 });
  const cases: [string[], string, number][] = [
    [ownerAdd(["--replaces", "mem-3"]), "memory-kind", 64],
    [ownerAdd(["--replaces", "mem-99"]), "memory-unknown", 65],
    [["owner", "add", "--roles", "nobody", "--said", SAID, "--body", "x"], "usage", 64],
    [ownerAdd(["--replaces", "mem-1", "--replaces", "mem-4"]), "usage", 64],
    [["owner", "retire", "mem-3", "--said", SAID], "memory-kind", 64],
  ];
  for (const [argv, code, exit] of cases) {
    writeFileSync(join(gate, tokenName(m.workspace, ["factory-memory", ...argv])), "1800000000400");
    gateRefused(m, argv, code, exit);
    assert.deepEqual(readdirSync(gate), [], argv.join(" "));
  }
});

test("owner add and owner retire as a child with no controlling terminal reach the gate: gate-no-terminal or gate-wrapped (65), nothing written", (t) => {
  const m = seeded(t);
  sharedDir(m);
  // spawnSync honours `detached` (a new session: no controlling terminal), though @types/node doesn't list it.
  const options = { cwd: m.workspace, env: m.env, encoding: "utf8" as const, detached: true };
  for (const argv of [ownerAdd(), ownerAdd(["--shared"]), ["owner", "retire", "mem-4", "--said", SAID]]) {
    const before = read(m);
    const r = spawnSync(join(ROOT, "bin", "factory-memory"), argv, options);
    assert.equal(r.status, 65, `${argv.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-memory: gate-(no-terminal|wrapped): /, argv.join(" "));
    assert.equal(read(m), before, argv.join(" "));
    assert.equal(readShared(m), "", argv.join(" "));
  }
});

test("owner add --replaces and owner retire check their target again under the lock: one retired meanwhile is memory-retired, nothing of theirs written", (t) => {
  const m = seeded(t);
  sharedDir(m);
  assert.equal(gated(m, ownerAdd(["--shared"]), { hookShipped: false }).status, 0); // shared-1
  const raced = (argv: string[], other: string[]): void => {
    let after: string[] = [];
    const r = gated(m, argv, {
      hookShipped: false,
      beforeLock: () => {
        const o = gated(m, other, { hookShipped: false });
        assert.equal(o.status, 0, `${other.join(" ")}: ${o.stderr}`);
        after = [read(m), readShared(m)];
      },
    });
    assert.match(r.stderr, /^factory-memory: memory-retired: /, `${argv.join(" ")}: ${r.stderr}`);
    assert.equal(r.status, 65);
    assert.deepEqual([read(m), readShared(m)], after);
  };
  raced(ownerAdd(["--replaces", "mem-4"]), ["owner", "retire", "mem-4", "--said", SAID]);
  raced(ownerAdd(["--shared", "--replaces", "shared-1"]), ["owner", "retire", "shared-1", "--said", SAID]);
  raced(["owner", "retire", "mem-1", "--said", SAID], ["owner", "retire", "mem-1", "--said", "other words"]);
});

test("owner add --replaces naming the other store's id is memory-unknown before either store is read", (t) => {
  const m = seeded(t);
  const dir = sharedDir(m);
  writeFileSync(m.store, "not a store\n");
  writeFileSync(join(dir, "memory.md"), "not a store\n");
  const tty = new FakeTty("y");
  const g: Gate = { table: G_OWN_TERMINAL, tty, hookShipped: false };
  const local = gateRefused(m, ownerAdd(["--replaces", "shared-1"]), "memory-unknown", 65, g);
  assert.match(local.stderr, /^factory-memory: memory-unknown: shared-1 is no entry of \S*\/memory\/memory\.md\n/);
  const shared = gateRefused(m, ownerAdd(["--shared", "--replaces", "mem-1"]), "memory-unknown", 65, g);
  assert.match(shared.stderr, /^factory-memory: memory-unknown: mem-1 is no entry of \S*\/software-factory\/memory\/memory\.md\n/);
  // Its own store's id is looked up there, which is read.
  gateRefused(m, ownerAdd(["--replaces", "mem-1"]), "bad-memory", 65, g);
  gateRefused(m, ownerAdd(["--shared", "--replaces", "shared-1"]), "bad-memory", 65, g);
  assert.equal(tty.reads, 0);
});

test("owner add --replaces a confirmed owner entry revises it (spec 6.4): the add and the retire in one write", (t) => {
  const m = seeded(t);
  const before = read(m);
  const r = gated(m, ownerAdd(["--replaces", "mem-4"]), { hookShipped: false });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "mem-6 added: owner, confirmed, for all\n");
  assert.equal(read(m), `${before}${CONFIRMED_BLOCK("mem-6", "mem-4")}\n## mem-4 · retire · 2026-12-10\n- why: replaced by mem-6\n`);
});

test("owner add --replaces an imported or a tentative entry confirms it: the add and the retire in one write", (t) => {
  const m = seeded(t);
  const before = read(m);
  const r = gated(m, ownerAdd(["--replaces", "mem-1"]), { hookShipped: false });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "mem-6 added: owner, confirmed, for all\n");
  assert.equal(read(m), `${before}${CONFIRMED_BLOCK("mem-6", "mem-1")}\n## mem-1 · retire · 2026-12-10\n- why: replaced by mem-6\n`);
  // A crash between the temp file and the rename leaves neither.
  ok(m, ["add", "--kind", "owner", "--roles", "all", "--owner-inferred", "a choice", "--body", "Prefer SQLite."], at(NOW)); // mem-7
  const mid = read(m);
  assert.throws(() => gated(m, ownerAdd(["--replaces", "mem-7"]), { hookShipped: false, faultAt: "temp-written" }), /fault injected/);
  assert.equal(read(m), mid);
  const again = gated(m, ownerAdd(["--replaces", "mem-7"]), { hookShipped: false });
  assert.equal(again.stdout, "mem-8 added: owner, confirmed, for all\n", again.stderr);
  assert.equal(readStore(m.dir, "memory").entries.get("mem-7")?.retired?.why, "replaced by mem-8");
});

test("owner add --shared: shared-1 in the owner's store under its lock; open only; this factory's guard set", (t) => {
  const m = seeded(t);
  const dir = sharedDir(m);
  const local = read(m);
  const r = gated(m, ownerAdd(["--shared"]), { hookShipped: false });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "shared-1 added: owner, confirmed, for all\n");
  assert.equal(readFileSync(join(m.home, ".config", "software-factory", "memory", "memory.md"), "utf8"), `# Memory\n${CONFIRMED_BLOCK("shared-1")}`);
  assert.equal(read(m), local);
  assert.equal(existsSync(join(dir, ".lock")), false);
  // Its lock held: lock-busy, naming it.
  writeFileSync(join(dir, ".lock"), `${process.pid}\n`);
  const busy = gateRefused(m, ownerAdd(["--shared"]), "lock-busy", 75, { hookShipped: false, lockWaitMs: 50 });
  assert.match(busy.stderr, /shared memory\/\.lock is held by pid \d+/);
  rmSync(join(dir, ".lock"));
  // A finding id makes the body hidden, which the shared store never holds.
  const tty = new FakeTty("y");
  gateRefused(m, ownerAdd(["--shared"], "Never repeat SEC-notesexport-1."), "memory-hidden-shared", 65, { table: G_OWN_TERMINAL, tty, hookShipped: false });
  gateRefused(m, ownerAdd(["--shared"], "Ask for a security review before the design is final."), "memory-leak", 65, { table: G_OWN_TERMINAL, tty, hookShipped: false });
  assert.equal(tty.reads, 0);
  // --replaces names an entry of the store written: a local one isn't the shared store's.
  gateRefused(m, ownerAdd(["--shared", "--replaces", "mem-1"]), "memory-unknown", 65, { hookShipped: false });
  // A confirmed shared entry is revised by replacing it: shared-2, and shared-1 retired, in one write.
  const sharedFile = join(m.home, ".config", "software-factory", "memory", "memory.md");
  const sharedBefore = readFileSync(sharedFile, "utf8");
  assert.equal(gated(m, ownerAdd(["--shared", "--replaces", "shared-1"]), { hookShipped: false }).stdout, "shared-2 added: owner, confirmed, for all\n");
  assert.equal(readFileSync(sharedFile, "utf8"), `${sharedBefore}${CONFIRMED_BLOCK("shared-2", "shared-1")}\n## shared-1 · retire · 2026-12-10\n- why: replaced by shared-2\n`);
  gateRefused(m, ownerAdd(["--shared", "--replaces", "shared-1"]), "memory-retired", 65, { hookShipped: false });
  // The next shared id.
  assert.equal(gated(m, ownerAdd(["--shared"]), { hookShipped: false }).stdout, "shared-3 added: owner, confirmed, for all\n");
});

test("owner retire: a confirmed, imported or shared entry, through the gate; a lesson, a fact or a tentative entry is memory-kind", (t) => {
  const m = seeded(t);
  sharedDir(m);
  assert.equal(gated(m, ownerAdd(["--shared"]), { hookShipped: false }).status, 0);
  const said = ["--said", "I changed my mind"];
  gateRefused(m, ["owner", "retire", "mem-1", ...said], "gate-declined", 65, { table: G_OWN_TERMINAL, tty: new FakeTty("n"), hookShipped: false });
  gateRefused(m, ["owner", "retire", "mem-1", ...said], "gate-wrapped", 65, { table: G_WRAPPED, hookShipped: false });
  const tty = new FakeTty("y");
  const before = read(m);
  const r = gated(m, ["owner", "retire", "mem-1", ...said], { table: G_OWN_TERMINAL, tty, hookShipped: false });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "mem-1 retired\n");
  const retired = '\n## mem-1 · retire · 2026-12-10\n- why: the owner said "I changed my mind"\n';
  assert.equal(read(m), `${before}${retired}`);
  assert.ok(tty.out.includes(retired.trim()), tty.out);
  assert.equal(gated(m, ["owner", "retire", "mem-4", ...said], { hookShipped: false }).stdout, "mem-4 retired\n");
  const shared = gated(m, ["owner", "retire", "shared-1", ...said], { hookShipped: false });
  assert.equal(shared.stdout, "shared-1 retired\n", shared.stderr);
  assert.ok(readStore(join(m.home, ".config", "software-factory", "memory"), "shared memory").entries.get("shared-1")?.retired);
  // Not the owner's: refused before the gate.
  ok(m, ["add", "--kind", "owner", "--roles", "all", "--owner-inferred", "a choice", "--body", "Prefer SQLite."], at(NOW)); // mem-6
  const g: Gate = { table: G_OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false };
  gateRefused(m, ["owner", "retire", "mem-3", ...said], "memory-kind", 64, g);
  gateRefused(m, ["owner", "retire", "mem-5", ...said], "memory-kind", 64, g);
  gateRefused(m, ["owner", "retire", "mem-6", ...said], "memory-kind", 64, g);
  gateRefused(m, ["owner", "retire", "mem-2", ...said], "memory-retired", 65, g);
  gateRefused(m, ["owner", "retire", "mem-1", ...said], "memory-retired", 65, g);
  gateRefused(m, ["owner", "retire", "mem-99", ...said], "memory-unknown", 65, g);
  assert.equal(g.tty?.reads, 0);
});

test("owner: the shared store's folder as a link is memory-unreadable", (t) => {
  const m = seeded(t);
  const elsewhere = tempDir(t);
  writeFileSync(join(elsewhere, "memory.md"), storeText(block("shared-1", "add", "2026-12-01", fields("owner"), "Every web front end uses React.")));
  const configRoot = layout(m.env).configRoot;
  mkdirSync(configRoot, { recursive: true });
  symlinkSync(elsewhere, join(configRoot, "memory"));
  const before = readFileSync(join(elsewhere, "memory.md"), "utf8");
  for (const argv of [ownerAdd(["--shared"]), ["owner", "retire", "shared-1", "--said", "x"]]) {
    const r = gated(m, argv, { hookShipped: false });
    assert.equal(r.status, 65, `${argv.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-memory: memory-unreadable: /, argv.join(" "));
  }
  assert.equal(readFileSync(join(elsewhere, "memory.md"), "utf8"), before);
  assert.deepEqual(readdirSync(elsewhere), ["memory.md"]);
});

test("owner add end to end with the hook's token (HOOK_SHIPPED)", { skip: !HOOK_SHIPPED }, (t) => {
  /** The words `sh -c` hands a stand-in `factory-memory` for `command`, as the Bash tool's shell would. */
  const shellArgv = (command: string): string[] => {
    const dir = tempDir(t);
    writeFileSync(join(dir, "factory-memory"), "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\0' \"$a\"; done\n");
    chmodSync(join(dir, "factory-memory"), 0o755);
    const r = spawnSync("/bin/sh", ["-c", command], { env: { PATH: `${dir}:/usr/bin:/bin` }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.split("\0").slice(0, -1);
  };
  const m = seeded(t);
  const gate = join(layout(m.env).configRoot, "gate");
  mkdirSync(gate, { recursive: true, mode: 0o700 });
  const command = (said: string): string => `factory-memory owner add --roles builder --said "${said}" --body "y" --workspace ${m.workspace}`;
  const raw = JSON.stringify({
    session_id: "0b6f1c2e-0000-4000-8000-000000000001",
    cwd: m.workspace,
    permission_mode: "default",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: command("keep it short"), description: "a step" },
  });
  const h = spawnSync("/bin/bash", [join(ROOT, "bin", "factory-gate"), "--hook"], { input: raw, env: { HOME: m.home, PATH: m.env.PATH ?? "" }, encoding: "utf8" });
  assert.equal(h.status, 0, h.stderr);
  assert.match(h.stdout, /"permissionDecision":"ask"/);
  assert.equal(readdirSync(gate).length, 1);
  const argv = shellArgv(command("keep it short"));
  assert.deepEqual(argv, ["owner", "add", "--roles", "builder", "--said", "keep it short", "--body", "y", "--workspace", m.workspace]);
  const before = read(m);
  const r = gated(m, argv, { nowMs: Date.now() });
  assert.equal(r.stderr, "");
  assert.equal(r.stdout, "mem-6 added: owner, confirmed, for builder\n");
  assert.equal(read(m).slice(before.length).match(/ · add · /g)?.length, 1);
  assert.equal(readdirSync(gate).length, 0);
  // The same command again has no token left; other words than the hook saw have none either.
  gateRefused(m, argv, "gate-unconfirmed", 65, { nowMs: Date.now() });
  spawnSync("/bin/bash", [join(ROOT, "bin", "factory-gate"), "--hook"], { input: raw, env: { HOME: m.home, PATH: m.env.PATH ?? "" }, encoding: "utf8" });
  gateRefused(m, shellArgv(command("keep it long")), "gate-unconfirmed", 65, { nowMs: Date.now() });
});
