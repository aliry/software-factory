import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../src/lib/errors.ts";
import { pinnedGit } from "../src/lib/pinned-git.ts";
import type { PinnedGit } from "../src/lib/pinned-git.ts";
import { runOk } from "../src/lib/proc.ts";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { checkWorkMerges, latestRun, taskStates, workState } from "../src/work/merged.ts";
import type { WorkState } from "../src/work/merged.ts";
import { ownCommitsByRun, writeOwnCommits } from "../src/work/records.ts";
import { gitEnv, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";

/*
 * What is merged (spec 5.4, 6.4 "What counts as merged", "The work branch's merges", `in-work`,
 * calls 18, 20, 29): each test a temporary repo with a work branch, run records and own-commit
 * files written as the runner and `factory-merge` write them.
 */

const WORK = "refs/heads/work/unitconv";
const MAIN = "refs/heads/main";

interface Repo {
  repo: string;
  runsDir: string;
  env: NodeJS.ProcessEnv;
  g: PinnedGit;
  git: (...args: string[]) => string;
  /** Checks out `branch` (made at `from` when given), writes `path` and commits it; the new sha. */
  commit: (branch: string, path: string, message: string, from?: string) => string;
  /** On `work/unitconv`, `git merge --no-ff` of `rev` (with `env` for its dates); the merge's sha. */
  merge: (rev: string, message: string, env?: NodeJS.ProcessEnv) => string;
  /** Writes run `r`'s record and, when given, its own commits, as the runner does. */
  write: (r: RunRecord, own?: string[]) => RunRecord;
  state: (records: readonly RunRecord[]) => WorkState;
  unrecorded: (records: readonly RunRecord[]) => { sha: string; run: string | undefined }[];
}

function setup(t: TestContext, extraEnv: NodeJS.ProcessEnv = {}): Repo {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const runsDir = join(tempDir(t), "runs");
  mkdirSync(runsDir);
  const genv = gitEnv(home);
  const env = { ...genv, ...extraEnv };
  const g = pinnedGit(repo, env);
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env: genv }).stdout.trim();
  git("branch", "work/unitconv", "main");
  const commit: Repo["commit"] = (branch, path, message, from) => {
    git("checkout", "-q", ...(from === undefined ? [branch] : ["-B", branch, from]));
    writeFileSync(join(repo, path), `${message}\n`);
    git("add", path);
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const merge: Repo["merge"] = (rev, message, menv = {}) => {
    git("checkout", "-q", "work/unitconv");
    runOk("git", ["-C", repo, "merge", "-q", "--no-ff", "-m", message, rev], { env: { ...genv, ...menv } });
    return git("rev-parse", "HEAD");
  };
  const write: Repo["write"] = (r, own) => {
    const dir = join(runsDir, r.id);
    mkdirSync(dir, { recursive: true });
    writeStatus(dir, r);
    if (own !== undefined) writeOwnCommits(dir, own);
    return r;
  };
  const state = (records: readonly RunRecord[]): WorkState => workState(g, repo, runsDir, "unitconv", "main", records);
  const unrecorded: Repo["unrecorded"] = (records) =>
    checkWorkMerges(g, repo, records, ownCommitsByRun(g, repo, runsDir, records), WORK, MAIN);
  return { repo, runsDir, env, g, git, commit, merge, write, state, unrecorded };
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

/** A builder run `id` of `task` that commits `path` on `factory/<id>` from `from`, recorded with its head. */
function built(r: Repo, id: string, task: string, from: string, path: string): { rec: RunRecord; head: string } {
  const head = r.commit(`factory/${id}`, path, `${id} ${path}`, from);
  return { rec: rec(id, from, { task, head }), head };
}

const isCode =
  (code: string) =>
  (e: unknown): boolean =>
    e instanceof FactoryError && e.code === code && e.exitCode === 65;

const PRUNED = "0123456789abcdef0123456789abcdef01234567";

/** A stand-in `git` first on PATH that logs each call's arguments to its log and runs the real git. */
function loggingGit(t: TestContext): { env: NodeJS.ProcessEnv; reset: () => void; calls: () => string } {
  const real = runOk("/bin/sh", ["-c", "command -v git"]).stdout.trim();
  const dir = tempDir(t);
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  const script = join(dir, "git");
  writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(script, 0o755);
  return {
    env: { PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}` },
    reset: () => writeFileSync(log, ""),
    calls: () => readFileSync(log, "utf8"),
  };
}

describe("what counts as merged", () => {
  test("a recorded merge counts when present, two-parented with the head second, and on work/<slug>", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    const a = built(r, "r0057", "5", main, "a.txt");
    const m = r.merge("factory/r0057", "merge r0057");
    const records = [r.write({ ...a.rec, merged: m }, [a.head])];
    const s = r.state(records);
    assert.deepEqual([...s.runs], [["r0057", "merged"]]);
    assert.deepEqual(s.unrecorded, []);
    assert.equal(s.headsMissing, 0);

    // A landed work's merge is below the first-parent list, on the main branch: still merged.
    r.git("update-ref", MAIN, m);
    assert.deepEqual([...r.state(records).runs], [["r0057", "merged"]]);
  });

  test("a merge moved off the work branch reads unmerged; a pruned head or merge reads missing", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    const a = built(r, "r0057", "5", main, "a.txt");
    const m = r.merge("factory/r0057", "merge r0057");
    const records = [r.write({ ...a.rec, merged: m }, [a.head])];
    r.git("update-ref", WORK, `${m}^1`);
    const s = r.state(records);
    assert.deepEqual([...s.runs], [["r0057", "unmerged"]]);
    assert.deepEqual(s.unrecorded, []);

    const gone = rec("r0058", main, { task: "6", head: PRUNED });
    const goneMerge = rec("r0059", main, { task: "7", head: a.head, merged: PRUNED });
    const more = [...records, r.write(gone, [PRUNED]), r.write(goneMerge, [])];
    const s2 = r.state(more);
    assert.equal(s2.runs.get("r0058"), "missing");
    assert.equal(s2.runs.get("r0059"), "missing");
    assert.equal(s2.headsMissing, 1);
  });

  test("a recorded merge whose second parent isn't the run's head is bad-run-record", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    const a = built(r, "r0057", "5", main, "a.txt");
    const b = built(r, "r0058", "6", main, "b.txt");
    const m = r.merge("factory/r0057", "merge r0057");
    const records = [r.write(a.rec, [a.head]), r.write({ ...b.rec, merged: m }, [b.head])];
    assert.throws(() => r.state(records), isCode("bad-run-record"));
    assert.throws(() => r.unrecorded(records), isCode("bad-run-record"));
  });

  test("three merges dated out of their order are each paired with their own parents (Review Focus 3)", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    const dates = ["2026-01-03T10:00:00Z", "2026-01-01T10:00:00Z", "2026-01-02T10:00:00Z"];
    const records: RunRecord[] = [];
    const merges: string[] = [];
    for (const [i, id] of ["r0057", "r0058", "r0059"].entries()) {
      const run = built(r, id, String(5 + i), main, `${id}.txt`);
      const date = dates[i] ?? "";
      const m = r.merge(`factory/${id}`, `merge ${id}`, { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date });
      merges.push(m);
      records.push(r.write({ ...run.rec, merged: m }, [run.head]));
    }
    // Every merge moved off the first-parent list, so each is read through `--no-walk`'s output alone.
    r.git("update-ref", MAIN, merges[2] ?? "");
    const s = r.state(records);
    assert.deepEqual([...s.runs], [
      ["r0057", "merged"],
      ["r0058", "merged"],
      ["r0059", "merged"],
    ]);
  });
});

describe("the work branch's merges", () => {
  test("a recorded merge, a bring-in of the main branch and the coordinator's one-parent commits pass", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    r.commit("work/unitconv", "plan.md", "promote the plan");
    const a = built(r, "r0057", "5", r.git("rev-parse", "work/unitconv"), "a.txt");
    const m = r.merge("factory/r0057", "merge r0057");
    r.commit("main", "m.txt", "main moves on");
    r.merge("main", "Merge main into work/unitconv");
    r.commit("work/unitconv", "docs.md", "onboarding documents");
    const records = [r.write({ ...a.rec, merged: m }, [a.head])];
    assert.deepEqual(r.unrecorded(records), []);
    assert.deepEqual(r.state(records).unrecorded, []);
    assert.notEqual(main, r.git("rev-parse", "main"));
  });

  test("a raw merge of a run's head is unrecorded-merge naming the run, and the run reads in-work", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    const a = built(r, "r0058", "6", main, "b.txt");
    const raw = r.merge("factory/r0058", "the owner's raw merge");
    const records = [r.write(a.rec, [a.head])];
    assert.deepEqual(r.unrecorded(records), [{ sha: raw, run: "r0058" }]);
    const s = r.state(records);
    assert.deepEqual(s.unrecorded, [{ sha: raw, run: "r0058" }]);
    assert.equal(s.runs.get("r0058"), "in-work");
  });

  test("a bring-in with an extra file, and an octopus, are unrecorded", (t) => {
    const r = setup(t);
    r.commit("main", "m.txt", "main moves on");
    r.git("checkout", "-q", "work/unitconv");
    runOk("git", ["-C", r.repo, "merge", "-q", "--no-ff", "--no-commit", "main"], { env: r.env });
    writeFileSync(join(r.repo, "extra.txt"), "more\n");
    r.git("add", "extra.txt");
    r.git("commit", "-q", "-m", "Merge main, and more");
    const extra = r.git("rev-parse", "HEAD");
    assert.deepEqual(r.unrecorded([]), [{ sha: extra, run: undefined }]);

    r.git("update-ref", WORK, `${extra}^1`);
    const main = r.git("rev-parse", "main");
    const a = built(r, "r0057", "5", main, "a.txt");
    const b = built(r, "r0058", "6", main, "b.txt");
    r.git("checkout", "-q", "work/unitconv");
    r.git("merge", "-q", "--no-ff", "-m", "octopus", "factory/r0057", "factory/r0058");
    const octopus = r.git("rev-parse", "HEAD");
    assert.equal(r.git("rev-list", "--no-walk", "--parents", octopus).split(" ").length, 4);
    const records = [r.write(a.rec, [a.head]), r.write(b.rec, [b.head])];
    assert.deepEqual(r.unrecorded(records), [{ sha: octopus, run: "r0057" }]);
  });

  test("a run's own commit on the first-parent line is unrecorded-merge naming its run, whatever its parents (call 29)", (t) => {
    const r = setup(t);
    const tip = r.git("rev-parse", "work/unitconv");
    // A worker's commit shaped as git's merge of the main branch, fast-forwarded onto the work branch.
    r.commit("main", "m.txt", "main moves on");
    const own = r.commit("factory/r0059", "c.txt", "r0059 c", tip);
    runOk("git", ["-C", r.repo, "merge", "-q", "--no-ff", "-m", "looks like a bring-in", "main"], { env: r.env });
    const shaped = r.git("rev-parse", "HEAD");
    const records = [r.write(rec("r0059", tip, { task: "7", head: shaped }), [own, shaped])];
    r.git("update-ref", WORK, own);
    assert.deepEqual(r.unrecorded(records), [{ sha: own, run: "r0059" }]);
    r.git("update-ref", WORK, shaped);
    assert.deepEqual(r.unrecorded(records), [
      { sha: shaped, run: "r0059" },
      { sha: own, run: "r0059" },
    ]);
  });
});

describe("in-work and the task states", () => {
  test("an earlier round under a merged task is in-work on its run line, and its task merged", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    const round1 = built(r, "r0057", "5", main, "a.txt");
    const round2 = built(r, "r0059", "5", round1.head, "a2.txt");
    const m = r.merge("factory/r0059", "merge r0059");
    const records = [
      r.write(round1.rec, [round1.head]),
      r.write(rec("r0058", round1.head, { role: "task-reviewer", commits: false }), undefined),
      r.write({ ...round2.rec, merged: m }, [round2.head]),
    ];
    const s = r.state(records);
    assert.deepEqual([...s.runs], [
      ["r0057", "in-work"],
      ["r0058", "-"],
      ["r0059", "merged"],
    ]);
    assert.deepEqual(s.unrecorded, []);
    assert.deepEqual([...taskStates(records, s, () => false)], [["5", "merged"]]);
  });

  test("the task states in 5.4's order: merged, in-work, live, dropped, ended; the latest run by id, of any role", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    const t8 = built(r, "r0060", "8", main, "h.txt");
    r.merge("factory/r0060", "the owner's raw merge");
    const records = [
      r.write(t8.rec, [t8.head]),
      r.write(rec("r0061", main, { task: "8", state: "running" })),
      r.write(rec("r0062", main, { task: "6", state: "running" })),
      r.write(rec("r0063", main, { task: "7", handled: "dropped" })),
      r.write(rec("r0064", main, { task: "9", handled: "dropped" })),
      r.write(rec("r0065", main, { task: "9", role: "task-reviewer", commits: false })),
      r.write(rec("r0066", main, { task: "F1" })),
      r.write(rec("r0067", main, { task: "3", work: "other" })),
      r.write(rec("r0068", main, { task: undefined })),
    ];
    const s = r.state(records);
    assert.equal(s.runs.get("r0060"), "in-work");
    assert.equal(s.runs.has("r0067"), false);
    const live = (x: RunRecord): boolean => x.state === "running";
    assert.deepEqual([...taskStates(records, s, live)], [
      ["8", "in-work"],
      ["6", "live"],
      ["7", "dropped"],
      ["9", "ended"],
      ["F1", "ended"],
    ]);
    assert.equal(latestRun(records, "unitconv", "9")?.id, "r0065");
    assert.equal(latestRun(records, "unitconv", "7")?.id, "r0063");
    assert.equal(latestRun(records, "unitconv", "3"), undefined);
  });
});

describe("refusals", () => {
  test("a broken repo is ancestry-unknown", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    const a = built(r, "r0057", "5", main, "a.txt");
    const records = [r.write(a.rec, [a.head])];
    rmSync(join(r.repo, ".git", "HEAD"));
    assert.throws(() => r.state(records), isCode("ancestry-unknown"));
    assert.throws(
      () => checkWorkMerges(r.g, r.repo, records, new Map(), WORK, MAIN),
      isCode("ancestry-unknown"),
    );
  });

  test("no git call is made for a sha that fails OID", (t) => {
    const spy = loggingGit(t);
    const r = setup(t, spy.env);
    const main = r.git("rev-parse", "main");
    for (const bad of [{ head: "--output=/tmp/x" }, { head: "HEAD" }, { merged: `${main}^` }, { base: "main" }]) {
      const records = [rec("r0057", main, bad)];
      spy.reset();
      assert.throws(() => r.state(records), isCode("bad-run-record"));
      assert.throws(() => checkWorkMerges(r.g, r.repo, records, new Map(), WORK, MAIN), isCode("bad-run-record"));
      assert.equal(spy.calls(), "", JSON.stringify(bad));
    }
  });

  test("a record with commits: true, a head and no own-commits file is bad-run-record (R125)", (t) => {
    const r = setup(t);
    const main = r.git("rev-parse", "main");
    const a = built(r, "r0057", "5", main, "a.txt");
    const records = [r.write(a.rec)];
    assert.throws(() => r.state(records), isCode("bad-run-record"));
  });
});
