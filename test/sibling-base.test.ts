import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../src/lib/errors.ts";
import { pinnedGit } from "../src/lib/pinned-git.ts";
import { runOk } from "../src/lib/proc.ts";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import {
  batchCheck,
  checkedRun,
  OWN_COMMITS,
  ownCommitsByRun,
  readOwnCommits,
  readRecords,
  writeOwnCommits,
} from "../src/work/records.ts";
import { factory, runIn } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { gitEnv, tempDir } from "./helpers/tmp.ts";

const COMMIT = { path: "work.txt", content: "w\n" };
const PLACE = ["--work", "unitconv", "--milestone", "M2"];

const isCode =
  (code: string) =>
  (e: unknown): boolean =>
    e instanceof FactoryError && e.code === code && e.exitCode === 65;

/** A commit on `parent` with `parent`'s tree, made without touching the main checkout. */
function commitOn(f: Factory, parent: string, message: string): string {
  return f.git("commit-tree", `${parent}^{tree}`, "-p", parent, "-m", message);
}

/** A run record as the runner writes one, of run `id`, based on `base`. */
function rec(id: string, base: string, extra: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    role: "builder",
    kind: "builder",
    commits: true,
    model: "opus",
    effort: "high",
    milestone: "M2",
    work: "unitconv",
    task: "5",
    base,
    branch: `factory/${id}`,
    clone: `/nonexistent/${id}`,
    startedAt: "2026-12-01T10:00:00.000Z",
    pid: 99999,
    state: "done",
    fetched: true,
    integrity: [],
    ...extra,
  };
}

/** Writes run `r`'s folder, its record and, when given, its own commits, as the runner does. */
function writeRun(f: Factory, r: RunRecord, own?: string[]): string {
  const dir = join(f.workspace, "runs", r.id);
  mkdirSync(dir, { recursive: true });
  writeStatus(dir, r);
  if (own !== undefined) writeOwnCommits(dir, own);
  return dir;
}

/**
 * A factory whose runs/ holds r0057, a T5 run of unitconv: its branch `factory/r0057` holds two
 * commits beyond main, both its own; `work/unitconv` is at main.
 */
function withT5(t: TestContext): { f: Factory; main: string; c1: string; c2: string } {
  const f = factory(t, { commit: COMMIT });
  const main = f.git("rev-parse", "main");
  const c1 = commitOn(f, main, "one");
  const c2 = commitOn(f, c1, "two");
  f.git("update-ref", "refs/heads/factory/r0057", c2);
  f.git("branch", "work/unitconv", "main");
  writeRun(f, rec("r0057", main, { head: c2 }), [c1, c2]);
  return { f, main, c1, c2 };
}

const runsOf = (f: Factory): string[] => readdirSync(join(f.workspace, "runs")).sort();

/** A stand-in `git` first on PATH that logs each call's arguments to `log` and runs the real git. */
function loggingGit(t: TestContext): { env: NodeJS.ProcessEnv; log: string; calls: () => string } {
  const real = runOk("/bin/sh", ["-c", "command -v git"]).stdout.trim();
  const dir = tempDir(t);
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  const script = join(dir, "git");
  writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(script, 0o755);
  return { env: { PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}` }, log, calls: () => readFileSync(log, "utf8") };
}

describe("sibling-base", { skip: process.platform !== "darwin" }, () => {
  test("a T6 run based on a T5 run's head, by any spelling, or on its own commit, is refused before an id is claimed", async (t) => {
    const { f, c1, c2 } = withT5(t);
    const spellings = [
      "factory/r0057",
      "factory/r0057~0",
      "factory/r0057^0",
      "refs/heads/factory/r0057",
      c2.slice(0, 10),
      c2,
      "factory/r0057~1",
      c1,
    ];
    for (const base of spellings) {
      const r = await runIn(f, "builder", [...PLACE, "--task", "6", "--base", base]);
      assert.equal(r.code, 65, `${base}: ${r.stderr}`);
      assert.match(r.stderr, /^factory-run: sibling-base: .*r0057.*\bT5\b/m, base);
      if (base !== c2 && base !== c1) assert.ok(!r.stderr.includes(base), `${base} is echoed: ${r.stderr}`);
      assert.deepEqual(runsOf(f), ["r0057"]);
      assert.equal(existsSync(f.worktreesRoot), false);
    }
  });

  test("F1 and suite runs are refused too", async (t) => {
    const { f } = withT5(t);
    for (const task of ["F1", "suite"]) {
      const r = await runIn(f, "builder", [...PLACE, "--task", task, "--base", "factory/r0057"]);
      assert.equal(r.code, 65, `${task}: ${r.stderr}`);
      assert.match(r.stderr, /sibling-base: .*r0057/);
    }
    assert.deepEqual(runsOf(f), ["r0057"]);
  });

  test("a base on a run with no task, or on a run of another work with the same task number, is refused", async (t) => {
    const { f, main } = withT5(t);
    const n1 = commitOn(f, main, "no task");
    const o1 = commitOn(f, main, "other work");
    const { task: _task, ...noTask } = rec("r0058", main, { head: n1 });
    writeRun(f, noTask, [n1]);
    writeRun(f, rec("r0059", main, { head: o1, work: "other", task: "6" }), [o1]);
    for (const [base, id] of [
      [n1, "r0058"],
      [o1, "r0059"],
    ] as const) {
      const r = await runIn(f, "builder", [...PLACE, "--task", "6", "--base", base]);
      assert.equal(r.code, 65, r.stderr);
      assert.match(r.stderr, new RegExp(`sibling-base: .*${id}`));
    }
    assert.deepEqual(runsOf(f), ["r0057", "r0058", "r0059"]);
  });

  test("T5's own run, on its head or one of its own commits, starts", async (t) => {
    for (const base of ["factory/r0057", "factory/r0057~1"]) {
      const { f } = withT5(t);
      const r = await runIn(f, "builder", [...PLACE, "--task", "5", "--base", base]);
      assert.equal(r.code, 0, `${base}: ${r.stderr}`);
    }
  });

  test("a run with no --task is not checked, and a base on the work branch's head starts", async (t) => {
    const plain = withT5(t).f;
    const r = await runIn(plain, "builder", ["--base", "factory/r0057"]);
    assert.equal(r.code, 0, r.stderr);
    const onWork = withT5(t).f;
    const w = await runIn(onWork, "builder", [...PLACE, "--task", "6", "--base", "work/unitconv"]);
    assert.equal(w.code, 0, w.stderr);
  });

  test("a 0.4.0 run with a head and no own-commits file refuses the next --task run, bad-run-record (R125)", async (t) => {
    const { f, main } = withT5(t);
    const h = commitOn(f, main, "unfiled");
    f.git("update-ref", "refs/heads/factory/r0058", h);
    writeRun(f, rec("r0058", main, { head: h, task: "7" }));
    const next = await runIn(f, "builder", [...PLACE, "--task", "6", "--base", "work/unitconv"]);
    assert.equal(next.code, 65, next.stderr);
    assert.match(next.stderr, /bad-run-record: runs\/r0058\/run\.json has a head and no own-commits file/);
    assert.deepEqual(runsOf(f), ["r0057", "r0058"]);
  });

  test("a run from before 0.4.0 with a head and no own-commits file lets the next run start, and still refuses a base on its head", async (t) => {
    const { f, main } = withT5(t);
    const h = commitOn(f, main, "unfiled");
    f.git("update-ref", "refs/heads/factory/r0058", h);
    const { commits: _c, ...old } = rec("r0058", main, { head: h, task: "7" });
    writeRun(f, old);
    const next = await runIn(f, "builder", [...PLACE, "--task", "6", "--base", "work/unitconv"]);
    assert.equal(next.code, 0, next.stderr);
    const onIt = await runIn(f, "builder", [...PLACE, "--task", "6", "--base", "factory/r0058"]);
    assert.equal(onIt.code, 65, onIt.stderr);
    assert.match(onIt.stderr, /^factory-run: sibling-base: .*r0058.*\bT7\b/m);
  });

  test("a bad record in runs/ refuses a --task run, bad-run-record, before an id is claimed", async (t) => {
    const { f, main } = withT5(t);
    writeRun(f, rec("r0058", main, { work: "../x" }));
    const r = await runIn(f, "builder", [...PLACE, "--task", "6"]);
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /bad-run-record/);
    assert.deepEqual(runsOf(f), ["r0057", "r0058"]);
  });
});

describe("the shared records", { skip: process.platform !== "darwin" }, () => {
  const SHA = "a".repeat(40);
  const good = (): RunRecord => rec("r0002", "b".repeat(40), { head: "c".repeat(64), merged: "d".repeat(40) });

  test("checkedRun takes a well-formed record and refuses each bad field, bad-run-record", () => {
    assert.equal(checkedRun(good(), "r0002").id, "r0002");
    assert.equal(checkedRun({ ...good(), branch: "spike/r0002" }, "r0002").branch, "spike/r0002");
    const bad: Record<string, unknown>[] = [
      { head: "HEAD" },
      { head: "--all" },
      { head: "a".repeat(39) },
      { base: "main" },
      { merged: "main" },
      { merged: "A".repeat(40) },
      { task: "T5" },
      { work: "../x" },
      { work: "Work/X" },
      { milestone: "M/2" },
      { role: "a/b" },
      { branch: "factory/r0001" },
      { branch: "work/r0002" },
      { id: "r0001" },
      { commits: "yes" },
    ];
    for (const change of bad) {
      assert.throws(() => checkedRun({ ...good(), ...change }, "r0002"), isCode("bad-run-record"), JSON.stringify(change));
    }
    assert.throws(() => checkedRun({ ...good(), id: "x" }, "x"), isCode("bad-run-record"));
    assert.throws(() => checkedRun(null, "r0002"), isCode("bad-run-record"));
    assert.throws(() => checkedRun([], "r0002"), isCode("bad-run-record"));
  });

  test("readRecords reads each folder in id order; a record with work ../x is refused before any git", (t) => {
    const f = factory(t);
    const main = f.git("rev-parse", "main");
    const runsDir = join(f.workspace, "runs");
    assert.deepEqual(readRecords(runsDir), []);
    writeRun(f, rec("r0010", main));
    writeRun(f, rec("r0002", main));
    assert.deepEqual(
      readRecords(runsDir).map((r) => r.id),
      ["r0002", "r0010"],
    );
    writeRun(f, rec("r0003", main, { work: "../x" }));
    const stand = loggingGit(t);
    const g = pinnedGit(f.repo, { ...gitEnv(f.home), ...stand.env });
    writeFileSync(stand.log, "");
    assert.throws(() => ownCommitsByRun(g, f.repo, runsDir, readRecords(runsDir)), isCode("bad-run-record"));
    assert.equal(stand.calls(), "");
  });

  test("readOwnCommits refuses a line that isn't a full sha; writeOwnCommits leaves no temp file and reads back", (t) => {
    const dir = tempDir(t);
    assert.equal(readOwnCommits(dir), undefined);
    const shas = [SHA, "e".repeat(64)];
    writeOwnCommits(dir, shas);
    assert.deepEqual(readdirSync(dir), [OWN_COMMITS]);
    assert.deepEqual(readOwnCommits(dir), shas);
    for (const line of ["a".repeat(39), "a".repeat(41), "A".repeat(40), "", "HEAD", `${SHA} x`]) {
      writeFileSync(join(dir, OWN_COMMITS), `${SHA}\n${line}\n`);
      assert.throws(() => readOwnCommits(dir), isCode("bad-run-record"), JSON.stringify(line));
    }
  });

  test("readOwnCommits refuses an own-commits file that is a link or a pipe as record-unreadable, never reading through it (S64)", (t) => {
    const dir = tempDir(t);
    const elsewhere = join(tempDir(t), "forged");
    writeFileSync(elsewhere, `${SHA}\n`);
    symlinkSync(elsewhere, join(dir, OWN_COMMITS));
    assert.throws(() => readOwnCommits(dir), isCode("record-unreadable"));
    rmSync(join(dir, OWN_COMMITS));
    const made = spawnSync("mkfifo", [join(dir, OWN_COMMITS)]);
    assert.equal(made.status, 0, String(made.stderr));
    assert.throws(() => readOwnCommits(dir), isCode("record-unreadable"));
  });

  test("batchCheck: a present commit, a pruned one missing, a broken repo ancestry-unknown", (t) => {
    const f = factory(t);
    const main = f.git("rev-parse", "main");
    const gone = commitOn(f, main, "gone");
    f.git("update-ref", "refs/heads/doomed", gone);
    f.git("update-ref", "-d", "refs/heads/doomed");
    f.git("reflog", "expire", "--expire=now", "--all");
    f.git("gc", "--prune=now", "--quiet");
    const g = pinnedGit(f.repo, gitEnv(f.home));
    const seen = batchCheck(g, f.repo, [main, gone]);
    assert.deepEqual([seen.get(main), seen.get(gone)], ["commit", "missing"]);
    assert.throws(() => batchCheck(g, f.repo, ["HEAD"]), isCode("bad-run-record"));
    rmSync(join(f.repo, ".git/objects"), { recursive: true, force: true });
    assert.throws(() => batchCheck(g, f.repo, [main]), isCode("ancestry-unknown"));
  });

  test("batchCheck reads through pinnedGit's own read, with the shas on standard input", (t) => {
    const f = factory(t);
    const main = f.git("rev-parse", "main");
    const g = pinnedGit(f.repo, gitEnv(f.home));
    assert.equal(g.read(f.repo, ["cat-file", "--batch-check"], { input: `${main}\n` }).stdout.trim().split(" ")[1], "commit");
    const asked: { args: string[]; input: string | undefined }[] = [];
    const spy = {
      ...g,
      read: (dir: string, args: string[], o?: { input?: string }) => {
        asked.push({ args, input: o?.input });
        return g.read(dir, args, o);
      },
    };
    assert.equal(batchCheck(spy, f.repo, [main]).get(main), "commit");
    assert.deepEqual(asked, [{ args: ["cat-file", "--batch-check"], input: `${main}\n` }]);
  });

  test("ownCommitsByRun: files, the fallback before 0.4.0, a missing head skipped, a 0.4.0 head with no file refused", (t) => {
    const f = factory(t);
    const main = f.git("rev-parse", "main");
    const runsDir = join(f.workspace, "runs");
    const c1 = commitOn(f, main, "one");
    const c2 = commitOn(f, c1, "two");
    f.git("update-ref", "refs/heads/factory/r0001", c2);
    const g = pinnedGit(f.repo, gitEnv(f.home));
    const { commits: _c, ...old } = rec("r0001", main, { head: c2 });
    writeRun(f, old);
    const { commits: _d, ...pruned } = rec("r0002", main, { head: "f".repeat(40) });
    writeRun(f, pruned);
    const filed = commitOn(f, main, "filed");
    writeRun(f, rec("r0003", main), [filed]);
    const by = ownCommitsByRun(g, f.repo, runsDir, readRecords(runsDir));
    assert.deepEqual(
      [...by.entries()].sort(),
      [
        [c1, "r0001"],
        [c2, "r0001"],
        [filed, "r0003"],
      ].sort(),
    );
    const unfiled = commitOn(f, main, "unfiled");
    writeRun(f, rec("r0004", main, { head: unfiled }));
    assert.throws(() => ownCommitsByRun(g, f.repo, runsDir, readRecords(runsDir)), isCode("bad-run-record"));
    writeRun(f, rec("r0004", main, { head: unfiled, commits: false }));
    assert.throws(() => ownCommitsByRun(g, f.repo, runsDir, readRecords(runsDir)), isCode("bad-run-record"));
    writeOwnCommits(join(runsDir, "r0004"), [unfiled]);
    const after = ownCommitsByRun(g, f.repo, runsDir, readRecords(runsDir));
    assert.deepEqual([...after.entries()].sort(), [...by.entries(), [unfiled, "r0004"]].sort());
  });
});
