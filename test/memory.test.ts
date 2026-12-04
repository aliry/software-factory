import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { knownRoles, loadConfig, validate } from "../src/config/resolve.ts";
import { ENGINES } from "../src/engines/index.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { layout } from "../src/lib/paths.ts";
import { USAGE, main, parseMemoryArgs } from "../src/memory/cli.ts";
import type { MemoryIo } from "../src/memory/cli.ts";
import { FRAMING, NOTE_LINE, SECTION_HEADING, candidates, noteLine, ordered, renderSection } from "../src/memory/render.ts";
import { KINDS, MEMORY_ID, appendEvents, formatEvent, nextId, parseStore, readStore, workspaceStore } from "../src/memory/store.ts";
import type { Entry } from "../src/memory/store.ts";
import { builderRoles } from "../src/run/roles.ts";
import { barFixture, writeRun } from "./helpers/bar-records.ts";
import type { BarFixture } from "./helpers/bar-records.ts";
import { runBin } from "./helpers/cli.ts";
import { recordWorkspaceRepo, registerWorkspace, writeCurrentVersion } from "./helpers/factory.ts";
import { tempDir } from "./helpers/tmp.ts";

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

test("add writes clearance from its sources, every fact verified: no, a lesson's measure and baseline, and --replaces' retire in the same write", (t) => {
  const m = seeded(t);
  const main7 = m.git("rev-parse", "main").slice(0, 7);
  assert.equal(
    ok(m, ["add", "--kind", "fact", "--roles", "builder,verifier", "--tags", "db,setup", "--repo", `README.md@${main7}`, "--body", "Read the README first."], at(NOW)),
    "mem-6 added: fact, open, for builder, verifier\n",
  );
  ok(m, ["add", "--kind", "fact", "--roles", "all", "--worker", "r0001", "--body", "Port 5433."], at(NOW));
  ok(m, ["add", "--kind", "fact", "--roles", "all", "--inferred", "the compose file", "--body", "Docker is needed."], at(NOW));
  assert.equal(ok(m, ["add", ...LESSON, "--from", "r0001, mem-3", "--body", "State the session's lifetime."], at(NOW)), "mem-9 added: lesson, hidden, for architect\n");
  const { entries } = readStore(m.dir, "memory");
  const six = entries.get("mem-6");
  assert.equal(six?.source, `repo README.md@${main7}`);
  assert.deepEqual(six?.tags, ["db", "setup"]);
  assert.equal(entries.get("mem-7")?.source, "worker r0001");
  assert.deepEqual(entries.get("mem-7")?.from, ["r0001"]);
  assert.equal(entries.get("mem-8")?.source, "coordinator (inferred from the compose file)");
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
  const fact = (body: string, now: Date): void => void ok(m, ["add", "--kind", "fact", "--roles", "all", "--inferred", "x", "--body", body], at(now));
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
    ["a fact with no --from", ["add", "--kind", "fact", "--roles", "all", "--inferred", "the compose file", "--body", "Docker is needed."]],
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
    [open(`Remember: ${REVIEW_PROSE}`), "a hidden review's wording", "cookie"],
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

test("add prints an open lesson's line", (t) => {
  const m = mem(t);
  writeRun(m.workspace, { id: "r0001", role: "architect", clearance: "open" });
  assert.equal(ok(m, ["add", ...LESSON, "--from", "r0001", "--body", "State how long a session lives."]), "mem-1 added: lesson, open, for architect\n");
});

// ---------------------------------------------------------------------------------------------
// Rendering into briefs (spec 5.3.3, 5.3.6; S49, S50; call 10; 10.1 #10): brief and --append.

/** An event's block as the tools write it: `fields` in order, an add's body after a blank line. */
function block(id: string, event: "add" | "verify" | "retire", date: string, fields: Record<string, string>, body = ""): string {
  const lines = Object.entries(fields).map(([k, v]) => `- ${k}: ${v}\n`).join("");
  return `\n## ${id} · ${event} · ${date}\n${lines}${event === "add" ? `\n${body}\n` : ""}`;
}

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
  assert.equal(noteLine(entries.get("mem-3") as Entry, "local"), `- [mem-3 · lesson] ${"c".repeat(50)}`);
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
