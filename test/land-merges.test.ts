import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { land } from "../src/land/cli.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { runOk } from "../src/lib/proc.ts";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { readRecords, writeOwnCommits } from "../src/work/records.ts";
import { writeRun } from "./helpers/bar-records.ts";
import { runBin } from "./helpers/cli.ts";
import { PROJECT, factory, until } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { gitEnv, listing, tempDir } from "./helpers/tmp.ts";

/*
 * `factory-land`'s check of the work branch's merges (spec 6.4 "The work branch's merges", S31):
 * after its guard scan, under the runs' lock, over the range it scanned (`<tip> ^<old>`), a merge
 * or a fast-forward on the work branch that `factory-merge` didn't make and record lands nothing.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCENARIOS = join(root, "test/fixtures/scenarios/M1.md");
const short = (sha: string): string => sha.slice(0, 7);

interface MergesFactory extends Factory {
  integration: string;
  runsDir: string;
  /** git in the integration worktree, where `work/<slug>` is checked out. */
  inI: (...args: string[]) => string;
  /** Commits `files` on the branch checked out in the integration worktree; the new head. */
  commit: (files: Record<string, string>, message?: string) => string;
  /** Run `id`'s branch `factory/<id>`, from `from`, with one commit of `files`; its head. Leaves `work` checked out. */
  runBranch: (id: string, from: string, files: Record<string, string>, work?: string) => string;
  /** Writes run `r`'s record and, when given, its own-commits file, as the runner does. */
  write: (r: RunRecord, own?: string[]) => void;
}

function mergesFactory(t: TestContext): MergesFactory {
  const f = factory(t);
  const integration = join(f.worktreesRoot, PROJECT, "integration");
  f.git("worktree", "add", "-q", "-b", "work/samplework", integration, "main");
  const runsDir = join(f.workspace, "runs");
  const inI = (...args: string[]): string =>
    runOk("git", ["-C", integration, ...args], { env: gitEnv(f.home) }).stdout.trim();
  const commit: MergesFactory["commit"] = (files, message = "feat: a synthetic change") => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(integration, path)), { recursive: true });
      writeFileSync(join(integration, path), content);
      inI("add", "-f", "--", path);
    }
    inI("commit", "-q", "-m", message);
    return inI("rev-parse", "HEAD");
  };
  const runBranch: MergesFactory["runBranch"] = (id, from, files, work = "work/samplework") => {
    inI("switch", "-q", "-c", `factory/${id}`, from);
    const head = commit(files, `feat: ${id}'s change`);
    inI("switch", "-q", work);
    return head;
  };
  const write: MergesFactory["write"] = (r, own) => {
    const dir = join(runsDir, r.id);
    mkdirSync(dir, { recursive: true });
    writeStatus(dir, r);
    if (own !== undefined) writeOwnCommits(dir, own);
  };
  // A promotion path (5.1.3): the coordinator's own commit, which the bar lets land.
  commit({ "docs/design/samplework-notes.md": "the coordinator's notes\n" });
  return { ...f, integration, runsDir, inI, commit, runBranch, write };
}

/**
 * The bar of work `slug` met as the light lane needs (`test/helpers/bar-records.ts`): `change-v1:
 * approved`, a task review at each recorded head, and a security review and a suite run at the
 * work's tip, each at or above every floor, from r0100 on.
 */
function meetBar(f: MergesFactory, slug = "samplework"): void {
  mkdirSync(join(f.workspace, "proposals", slug), { recursive: true });
  writeFileSync(join(f.workspace, "proposals", slug, "STATUS.md"), "size: small\nchange-v1: approved\n");
  const check = (role: string, base: string): void => {
    const id = `r${String(100 + readRecords(f.runsDir).length).padStart(4, "0")}`;
    writeRun(f.workspace, { id, role, work: slug, model: "fable", effort: "xhigh", base });
  };
  const heads = readRecords(f.runsDir).flatMap((r) => (r.work === slug && r.head !== undefined ? [r.head] : []));
  for (const head of heads) check("task-reviewer", head);
  const tip = f.git("rev-parse", `work/${slug}`);
  check("security-reviewer", tip);
  check("builder", tip);
}

/** What `factory-land` prints for a work whose bar `meetBar` met. */
const LANE = "lane: light (change-v1 approved; no plan, no milestone)\n";

/** A builder's ended record, as the runner writes one, of run `id` of task `task`, based on `base`. */
function rec(id: string, task: string, base: string, extra: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    role: "builder",
    kind: "builder",
    commits: true,
    model: "opus",
    effort: "high",
    work: "samplework",
    task,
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

/** A run of task `task` built on the work branch's tip and merged as `factory-merge` merges it, recorded. */
function mergedRun(f: MergesFactory, id: string, task: string, path: string): { head: string; merged: string } {
  const base = f.inI("rev-parse", "HEAD");
  const head = f.runBranch(id, base, { [path]: `${id}\n` });
  f.inI("merge", "-q", "--no-ff", "-m", `merge ${id}\n\nFactory-Merge: ${"ab".repeat(16)}`, "--end-of-options", head);
  const merged = f.inI("rev-parse", "HEAD");
  f.write(rec(id, task, base, { head, merged }), [head]);
  return { head, merged };
}

function landBin(f: Factory, args: string[] = ["samplework"], env: NodeJS.ProcessEnv = f.env) {
  return runBin("factory-land", args, { env, cwd: f.workspace });
}

/** The main checkout, byte for byte, and the workspace's runs: what a refusal leaves as it was. */
function snapshot(f: MergesFactory): string[] {
  return [...listing(f.repo), ...(existsSync(f.runsDir) ? listing(f.runsDir) : [])];
}

/** Lands and checks the success line and that main is now the work branch's tip. */
function assertLands(f: MergesFactory): void {
  const old = f.git("rev-parse", "main");
  const tip = f.git("rev-parse", "work/samplework");
  const r = landBin(f);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `${LANE}work/samplework: landed on main, ${short(old)}..${short(tip)}\n`);
  assert.equal(f.git("rev-parse", "main"), tip);
}

/** Refused with `code` and `exit`, the stderr matching `message`, main and the checkout unchanged. */
function assertRefused(
  f: MergesFactory,
  code: string,
  exit: number,
  message: RegExp,
  env: NodeJS.ProcessEnv = f.env,
  name = code,
): void {
  const before = snapshot(f);
  const old = f.git("rev-parse", "main");
  const r = landBin(f, ["samplework"], env);
  assert.equal(r.status, exit, `${name}: ${r.stderr}`);
  assert.equal(r.stdout, "", name);
  assert.match(r.stderr, new RegExp(`^factory-land: ${code}: `), name);
  assert.match(r.stderr, message, name);
  assert.equal(f.git("rev-parse", "main"), old, name);
  assert.deepEqual(snapshot(f), before, name);
}

test("a work branch whose merges are all recorded lands as today", (t) => {
  const f = mergesFactory(t);
  mergedRun(f, "r0001", "1", "src/one.ts");
  mergedRun(f, "r0002", "2", "src/two.ts");
  f.commit({ "docs/design/samplework-later.md": "the coordinator's own commit\n" });
  meetBar(f);
  assertLands(f);
});

test("a work with recorded merges and the main branch brought in lands", (t) => {
  const f = mergesFactory(t);
  mergedRun(f, "r0001", "1", "src/one.ts");
  writeFileSync(join(f.repo, "owner.md"), "# the owner's commit\n");
  f.git("add", "owner.md");
  f.git("commit", "-q", "-m", "the owner's commit");
  f.inI("merge", "-q", "--no-ff", "--no-edit", "main");
  mergedRun(f, "r0002", "2", "src/two.ts");
  meetBar(f);
  assertLands(f);
});

test("a work lands beside a run that recorded no head, and beside another work's landed runs", (t) => {
  const f = mergesFactory(t);
  // Another work, merged by the tool and landed first: its runs' own commits are now on main.
  f.inI("switch", "-q", "-c", "work/otherwork", "main");
  const otherBase = f.inI("rev-parse", "HEAD");
  const otherHead = f.runBranch("r0001", otherBase, { "src/other.ts": "other\n" }, "work/otherwork");
  f.inI("merge", "-q", "--no-ff", "-m", "merge r0001", "--end-of-options", otherHead);
  const otherMerged = f.inI("rev-parse", "HEAD");
  f.write(rec("r0001", "1", otherBase, { work: "otherwork", head: otherHead, merged: otherMerged }), [otherHead]);
  f.inI("switch", "-q", "work/samplework");
  meetBar(f, "otherwork");
  const first = landBin(f, ["otherwork"]);
  assert.equal(first.status, 0, first.stderr);
  // A run whose worker reset its branch onto a commit of the work branch: no head, nothing of its own.
  const tip = f.inI("rev-parse", "HEAD");
  f.write(rec("r0002", "2", tip, { head: undefined }), []);
  f.inI("merge", "-q", "--no-ff", "--no-edit", "main");
  mergedRun(f, "r0003", "3", "src/three.ts");
  meetBar(f);
  assertLands(f);
});

test("an unrecorded merge on the range is refused (unrecorded-merge), naming its run, with nothing moved", (t) => {
  const f = mergesFactory(t);
  mergedRun(f, "r0001", "1", "src/one.ts");
  const base = f.inI("rev-parse", "HEAD");
  const head = f.runBranch("r0002", base, { "src/two.ts": "two\n" });
  f.write(rec("r0002", "2", base, { head }), [head]);
  f.inI("merge", "-q", "--no-ff", "--no-edit", "factory/r0002");
  const raw = f.inI("rev-parse", "HEAD");
  meetBar(f);
  const why = `${short(raw)} on work/samplework merged r0002's head \\(T2\\) with no record; factory-merge r0002 adopts it`;
  assertRefused(f, "unrecorded-merge", 65, new RegExp(why));
});

test("a merge no run's record names is refused (unrecorded-merge)", (t) => {
  const f = mergesFactory(t);
  f.inI("switch", "-q", "-c", "owner-topic", "main");
  // A promotion path, so the bar, which comes first, lets it through to the check.
  f.commit({ "docs/design/samplework-topic.md": "topic\n" });
  f.inI("switch", "-q", "work/samplework");
  f.inI("merge", "-q", "--no-ff", "--no-edit", "owner-topic");
  const raw = f.inI("rev-parse", "HEAD");
  meetBar(f);
  assertRefused(f, "unrecorded-merge", 65, new RegExp(`${short(raw)} on work/samplework is a merge no run's record names`));
});

test("a run's own commit fast-forwarded onto the work branch is refused (unrecorded-merge)", (t) => {
  const f = mergesFactory(t);
  const base = f.inI("rev-parse", "HEAD");
  const head = f.runBranch("r0001", base, { "src/one.ts": "one\n" });
  f.write(rec("r0001", "1", base, { head }), [head]);
  f.inI("merge", "-q", "--ff-only", "factory/r0001");
  assert.equal(f.git("rev-parse", "work/samplework"), head);
  meetBar(f);
  assertRefused(f, "unrecorded-merge", 65, new RegExp(`${short(head)} on work/samplework is an own commit of r0001 \\(T1\\)`));
});

test("another work's unlanded run's own commit fast-forwarded onto the work branch is refused (unrecorded-merge), whatever its work (security m6)", (t) => {
  const f = mergesFactory(t);
  mergedRun(f, "r0001", "1", "src/one.ts");
  const base = f.inI("rev-parse", "HEAD");
  const head = f.runBranch("r0002", base, { "src/other.ts": "other\n" });
  f.write(rec("r0002", "2", base, { work: "otherwork", head }), [head]);
  f.inI("merge", "-q", "--ff-only", "factory/r0002");
  assert.equal(f.git("rev-parse", "work/samplework"), head);
  meetBar(f);
  assertRefused(f, "unrecorded-merge", 65, new RegExp(`${short(head)} on work/samplework is an own commit of r0002 \\(T2\\)`));
});

test("the check comes after the guard scan: a guard hit is refused first", (t) => {
  const f = mergesFactory(t);
  mkdirSync(join(f.workspace, "scenarios"));
  copyFileSync(SCENARIOS, join(f.workspace, "scenarios/M1.md"));
  const base = f.inI("rev-parse", "HEAD");
  const head = f.runBranch("r0001", base, { "notes.md": "Quenby oat milk\n" });
  f.write(rec("r0001", "1", base, { head }), [head]);
  f.inI("merge", "-q", "--no-ff", "--no-edit", "factory/r0001");
  meetBar(f);
  assertRefused(f, "guard-hit", 65, /hit\(s\) \(guard-value\)/);
});

test("the check runs under the runs' lock: a held lock is lock-busy, not unrecorded-merge", (t) => {
  const f = mergesFactory(t);
  const base = f.inI("rev-parse", "HEAD");
  const head = f.runBranch("r0001", base, { "src/one.ts": "one\n" });
  f.write(rec("r0001", "1", base, { head }), [head]);
  f.inI("merge", "-q", "--no-ff", "--no-edit", "factory/r0001");
  writeFileSync(join(f.runsDir, ".lock"), `${process.pid}\n`);
  const before = snapshot(f);
  const busy = (e: unknown): boolean => e instanceof FactoryError && e.code === "lock-busy" && e.exitCode === 75;
  assert.throws(() => land({ slug: "samplework", workspace: f.workspace }, f.env, { lockWaitMs: 100 }), busy);
  assert.deepEqual(snapshot(f), before);
});

test("the records are read under the runs' lock: a run that ends while the landing waits for it is seen (code M11)", async (t) => {
  const f = mergesFactory(t);
  const base = f.inI("rev-parse", "HEAD");
  const head = f.runBranch("r0001", base, { "src/one.ts": "one\n" });
  f.inI("merge", "-q", "--ff-only", "factory/r0001");
  meetBar(f);
  const old = f.git("rev-parse", "main");
  mkdirSync(f.runsDir, { recursive: true });
  writeFileSync(join(f.runsDir, ".lock"), `${process.pid}\n`);
  const child = spawn(join(root, "bin/factory-land"), ["samplework"], { cwd: f.workspace, env: f.env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
  const done = new Promise<number | null>((resolveDone) => child.once("close", (code) => resolveDone(code)));
  t.after(() => child.kill("SIGKILL"));
  // withLock writes runs/.lock.<pid>.tmp before it waits: the landing is in the wait.
  await until(() => readdirSync(f.runsDir).some((n) => /^\.lock\.\d+\.tmp$/.test(n)));
  // The run ends meanwhile: its record and own commits are written, then the lock is let go.
  f.write(rec("r0001", "1", base, { head }), [head]);
  rmSync(join(f.runsDir, ".lock"));
  assert.equal(await done, 65, stderr);
  assert.match(stderr, new RegExp(`^factory-land: unrecorded-merge: ${short(head)} on work/samplework is an own commit of r0001 \\(T1\\)`));
  assert.equal(f.git("rev-parse", "main"), old);
});

test("a run record it can't read is refused (bad-run-record), never skipped", (t) => {
  // Each case's own message (code M11): the head's case has an own-commits file, so only the head check refuses it.
  const cases: [string, (f: MergesFactory) => void, RegExp][] = [
    ["a record that isn't JSON", (f) => {
      mkdirSync(join(f.runsDir, "r0009"), { recursive: true });
      writeFileSync(join(f.runsDir, "r0009/run.json"), "{ not json\n");
    }, /^factory-land: bad-run-record: runs\/r0009\/run\.json is not JSON\n$/],
    ["a head that isn't a sha", (f) => {
      const base = f.inI("rev-parse", "HEAD");
      f.write({ ...rec("r0009", "9", base), head: "--output=/tmp/x" }, []);
    }, /^factory-land: bad-run-record: runs\/r0009\/run\.json: head is not a sha\n$/],
    ["an own-commits line that isn't a sha", (f) => {
      const base = f.inI("rev-parse", "HEAD");
      f.write(rec("r0009", "9", base));
      writeFileSync(join(f.runsDir, "r0009/own-commits"), "HEAD~1\n");
    }, /^factory-land: bad-run-record: \/.*\/runs\/r0009\/own-commits holds a line that isn't a sha\n$/],
    ["a head with no own-commits file", (f) => {
      const base = f.inI("rev-parse", "HEAD");
      const head = f.runBranch("r0009", base, { "src/nine.ts": "nine\n" });
      f.write(rec("r0009", "9", base, { head }));
    }, /^factory-land: bad-run-record: runs\/r0009\/run\.json has a head and no own-commits file\n$/],
  ];
  for (const [name, make, message] of cases) {
    const f = mergesFactory(t);
    mergedRun(f, "r0001", "1", "src/one.ts");
    make(f);
    assertRefused(f, "bad-run-record", 65, message, undefined, name);
  }
});

test("a git failure in the check is git-failed (70), with nothing moved", (t) => {
  const f = mergesFactory(t);
  mergedRun(f, "r0001", "1", "src/one.ts");
  meetBar(f);
  // A stand-in git that fails the check's first-parent listing only (by sha; the bar's, before it,
  // names the main branch by name), and runs git for everything else.
  const real = runOk("/usr/bin/which", ["git"], { env: f.env }).stdout.trim();
  const dir = tempDir(t);
  const fail = `fp=; byname=; for a; do [ "$a" = --first-parent ] && fp=1; case "$a" in ^refs/*) byname=1;; esac; done`;
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh\n${fail}\nif [ -n "$fp" ] && [ -z "$byname" ]; then echo 'fatal: synthetic' >&2; exit 128; fi\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  );
  const why = /^factory-land: git-failed: git rev-list of the work branch's first-parent line failed \(exit 128\)\n$/;
  assertRefused(f, "git-failed", 70, why, { ...f.env, PATH: `${dir}:${f.env.PATH ?? ""}` });
});

test("the check reads the range the landing scanned, by sha, not the branch by name", (t) => {
  const f = mergesFactory(t);
  mergedRun(f, "r0001", "1", "src/one.ts");
  meetBar(f);
  const real = runOk("/usr/bin/which", ["git"], { env: f.env }).stdout.trim();
  const dir = tempDir(t);
  const log = join(dir, "calls.log");
  writeFileSync(join(dir, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const old = f.git("rev-parse", "main");
  const tip = f.git("rev-parse", "work/samplework");
  const r = landBin(f, ["samplework"], { ...f.env, PATH: `${dir}:${f.env.PATH ?? ""}` });
  assert.equal(r.status, 0, r.stderr);
  // The bar's own listing, before the check, names the main branch by name (`barState` reads
  // work/<slug> at the landing's tip, by sha).
  const firstParent = readFileSync(log, "utf8").split("\n").filter((l) => l.includes("--first-parent") && !l.includes(" ^refs/"));
  assert.equal(firstParent.length, 1, firstParent.join("\n"));
  const call = firstParent[0] ?? "";
  assert.ok(call.endsWith(`--end-of-options ${tip} ^${old}`), call);
});

test("factory-land's unrecorded-merge refusal is factory-merge's, word for word", (t) => {
  // The two tools each hold a copy of the refusal's wording (src/merge/cli.ts, src/land/cli.ts):
  // this pins them together until one shared helper replaces both: each of the three forms, alone
  // and with `(and N more)`, and each of a task's four spellings (`T2`, `F2`, `suite`, `-`).
  const ownerMerge = (f: MergesFactory, topic: string): void => {
    f.inI("switch", "-q", "-c", topic, "main");
    f.commit({ [`docs/design/samplework-${topic}.md`]: `${topic}\n` });
    f.inI("switch", "-q", "work/samplework");
    f.inI("merge", "-q", "--no-ff", "--no-edit", topic);
  };
  const headMerged = (f: MergesFactory, extra: Partial<RunRecord>): void => {
    const base = f.inI("rev-parse", "HEAD");
    const head = f.runBranch("r0002", base, { "src/two.ts": "two\n" });
    f.write(rec("r0002", "2", base, { head, ...extra }), [head]);
    f.inI("merge", "-q", "--no-ff", "--no-edit", "factory/r0002");
  };
  const cases: [string, RegExp, (f: MergesFactory) => void][] = [
    ["a merge of a run's head", /merged r0002's head \(T2\) with no record; factory-merge r0002 adopts it/, (f) => {
      headMerged(f, {});
    }],
    [
      "a merge of a fix's run's head, and one more",
      /merged r0002's head \(F2\) with no record; factory-merge r0002 adopts it if it passes, else ask the owner \(and 1 more\)\n$/,
      (f) => {
        ownerMerge(f, "owner-topic");
        headMerged(f, { task: "F2" });
      },
    ],
    ["a merge of the head of a run with no task", /merged r0002's head \(-\) with no record/, (f) => {
      headMerged(f, { task: undefined });
    }],
    ["a merge no record names, and one more", /is a merge no run's record names; ask the owner \(and 1 more\)\n$/, (f) => {
      ownerMerge(f, "owner-topic");
      ownerMerge(f, "owner-other");
    }],
    ["a run's own commit fast-forwarded on", /is an own commit of r0002 \(T2\) with no record/, (f) => {
      const base = f.inI("rev-parse", "HEAD");
      const head = f.runBranch("r0002", base, { "src/two.ts": "two\n" });
      f.write(rec("r0002", "2", base, { head }), [head]);
      f.inI("merge", "-q", "--ff-only", "factory/r0002");
    }],
    [
      "a suite run's two own commits fast-forwarded on",
      /is an own commit of r0002 \(suite\) with no record; ask the owner \(and 1 more\)\n$/,
      (f) => {
        const base = f.inI("rev-parse", "HEAD");
        const first = f.runBranch("r0002", base, { "src/two.ts": "two\n" });
        f.inI("switch", "-q", "factory/r0002");
        const head = f.commit({ "src/two.ts": "two, again\n" });
        f.inI("switch", "-q", "work/samplework");
        f.write(rec("r0002", "suite", base, { head }), [head, first]);
        f.inI("merge", "-q", "--ff-only", "factory/r0002");
      },
    ],
  ];
  for (const [name, says, make] of cases) {
    const f = mergesFactory(t);
    mergedRun(f, "r0001", "1", "src/one.ts");
    // A run to merge whose head is off the work branch, so factory-merge reaches its step 5.
    const base = f.inI("rev-parse", "HEAD");
    const head = f.runBranch("r0009", base, { "src/nine.ts": "nine\n" });
    f.write(rec("r0009", "9", base, { head }), [head]);
    make(f);
    meetBar(f);
    const merged = runBin("factory-merge", ["r0009"], { env: f.env, cwd: f.workspace });
    const landed = landBin(f);
    const prefix = (tool: string): RegExp => new RegExp(`^factory-${tool}: unrecorded-merge: `);
    assert.equal(merged.status, 65, `${name}: ${merged.stderr}`);
    assert.equal(landed.status, 65, `${name}: ${landed.stderr}`);
    assert.match(merged.stderr, prefix("merge"), name);
    assert.match(landed.stderr, prefix("land"), name);
    assert.match(landed.stderr, says, name);
    assert.equal(landed.stderr.replace(prefix("land"), ""), merged.stderr.replace(prefix("merge"), ""), name);
  }
});

test("a main-branch that names a run's, a spike's or a work branch is refused (bad-config) before any git runs", (t) => {
  const f = mergesFactory(t);
  mergedRun(f, "r0001", "1", "src/one.ts");
  const md = join(f.workspace, "factory.md");
  const text = readFileSync(md, "utf8");
  for (const name of ["factory/r0001", "Work/x", "spike/s1"]) {
    writeFileSync(md, text.replace("```factory\n", `\`\`\`factory\nmain-branch: ${name}\n`));
    const why = new RegExp(`^factory-land: bad-config: main-branch names a factory branch, not the main branch: ${name}\\n$`);
    assertRefused(f, "bad-config", 65, why, f.env, name);
  }
});

test("a work with a task whose latest run reads in-work, and no unrecorded merge, is refused (in-work), naming it (security M1)", (t) => {
  const f = mergesFactory(t);
  // r0057 (T5) is built, never merged; r0058 (T6) is built on r0057's head and merged by the tool,
  // as a main-branch of factory/r0057 let it be, then main-branch is put back. Nothing on the
  // first-parent line is unrecorded, but r0057's own commit is in the work by ancestry alone.
  const base = f.inI("rev-parse", "HEAD");
  const h57 = f.runBranch("r0057", base, { "src/five.ts": "five\n" });
  f.write(rec("r0057", "5", base, { head: h57 }), [h57]);
  const h58 = f.runBranch("r0058", h57, { "src/six.ts": "six\n" });
  f.inI("merge", "-q", "--no-ff", "-m", `merge r0058\n\nFactory-Merge: ${"ab".repeat(16)}`, "--end-of-options", h58);
  const merged = f.inI("rev-parse", "HEAD");
  f.write(rec("r0058", "6", h57, { head: h58, merged }), [h58]);
  meetBar(f);
  const why = `r0057 \\(T5\\)'s head ${short(h57)} is in work/samplework with no merge of its own: it stops the work as an unrecorded-merge does; ask the owner`;
  assertRefused(f, "in-work", 65, new RegExp(`${why}\\n$`));

  // A later run of T5 with no head (a reviewer's) leaves the task in-work: still refused.
  f.write(rec("r0059", "5", h57, { role: "task-reviewer", kind: "reviewer", commits: false, head: undefined }));
  assertRefused(f, "in-work", 65, new RegExp(why));
});
