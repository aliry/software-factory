import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FactoryError } from "../src/lib/errors.ts";
import { pinnedGit } from "../src/lib/pinned-git.ts";
import { run, runOk } from "../src/lib/proc.ts";
import { mergeRun, parseMergeArgs } from "../src/merge/cli.ts";
import type { MergeIo } from "../src/merge/cli.ts";
import { readRun, writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { writeFactoryVersion } from "../src/upgrade/state.ts";
import { taskStates, workState } from "../src/work/merged.ts";
import type { WorkState } from "../src/work/merged.ts";
import { readRecords, writeOwnCommits } from "../src/work/records.ts";
import { factory, PROJECT } from "./helpers/factory.ts";
import { gitEnv, tempDir } from "./helpers/tmp.ts";

/*
 * `factory-merge <run-id>` (spec 6.4 steps 1-3, 5-10 and 12, 10.1 #4; R138, R141): each test a
 * temporary workspace and product repo with an integration worktree on `work/unitconv`, run records
 * and own-commits files written as the runner writes them, and `mergeRun` in this process.
 */

const NONCE = "0123456789abcdef0123456789abcdef";
const PRUNED = "0123456789abcdef0123456789abcdef01234567";
const short = (sha: string): string => sha.slice(0, 7);

interface M {
  workspace: string;
  repo: string;
  integration: string;
  runsDir: string;
  env: NodeJS.ProcessEnv;
  /** The environment the test's own git calls get. */
  genv: NodeJS.ProcessEnv;
  /** The main branch's sha when the work branch was made. */
  base: string;
  git: (...args: string[]) => string;
  /** git in the integration worktree. */
  ig: (...args: string[]) => string;
  /** In the main checkout: checks out `branch` (made at `from` when given), writes `path`, commits; the new sha. */
  commit: (branch: string, path: string, from?: string, message?: string) => string;
  /** The coordinator's own commit on `work/unitconv`, in the integration worktree; the new sha. */
  coord: (path: string, text?: string) => string;
  write: (r: RunRecord, own?: readonly string[]) => RunRecord;
  /** Run `id` of `task`, one commit on `factory/<id>` from `from`, recorded with its head and own commits. */
  built: (id: string, task: string | undefined, from: string, path: string, extra?: Partial<RunRecord>) => RunRecord;
  merge: (id: string, io?: Partial<MergeIo>) => string;
  tip: () => string;
  record: (id: string) => RunRecord;
  state: () => WorkState;
}

/** A run record as the runner writes one, of run `id` of work unitconv's task 5, based on `base`. */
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

function setup(t: TestContext, o: { env?: NodeJS.ProcessEnv; plan?: boolean } = {}): M {
  const f = factory(t);
  const genv = gitEnv(f.home);
  const env = { ...f.env, ...o.env };
  const workspace = f.workspace;
  const repo = f.repo;
  const runsDir = join(workspace, "runs");
  mkdirSync(runsDir);
  const integration = join(f.worktreesRoot, PROJECT, "integration");
  let n = 0;
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env: genv }).stdout.trim();
  const ig = (...args: string[]): string => runOk("git", ["-C", integration, ...args], { env: genv }).stdout.trim();
  const commit: M["commit"] = (branch, path, from, message) => {
    git("checkout", "-q", ...(from === undefined ? [branch] : ["-B", branch, from]));
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    n += 1;
    writeFileSync(join(repo, path), `${branch} ${path} ${n}\n`);
    git("add", "--", path);
    git("commit", "-q", "-m", message ?? `${branch}: ${path} (${n})`);
    return git("rev-parse", "HEAD");
  };
  if (o.plan === true) {
    mkdirSync(join(repo, "docs/plans"), { recursive: true });
    writeFileSync(join(repo, "docs/plans/unitconv.md"), "# The plan\n\nTask 5.\n");
    git("add", "docs/plans/unitconv.md");
    git("commit", "-q", "-m", "the plan");
    mkdirSync(join(workspace, "proposals/unitconv"), { recursive: true });
    writeFileSync(join(workspace, "proposals/unitconv/plan-v1.md"), "# The plan\n\nTask 5.\n");
    writeFileSync(join(workspace, "proposals/unitconv/STATUS.md"), "plan-v1: promoted 1f2e3d4\n");
  }
  git("branch", "work/unitconv", "main");
  mkdirSync(dirname(integration), { recursive: true });
  git("worktree", "add", "-q", integration, "work/unitconv");
  const coord: M["coord"] = (path, text) => {
    mkdirSync(dirname(join(integration, path)), { recursive: true });
    n += 1;
    writeFileSync(join(integration, path), text ?? `coordinator ${path} ${n}\n`);
    ig("add", "--", path);
    ig("commit", "-q", "-m", `coordinator: ${path} (${n})`);
    return ig("rev-parse", "HEAD");
  };
  const write: M["write"] = (r, own) => {
    const dir = join(runsDir, r.id);
    mkdirSync(dir, { recursive: true });
    writeStatus(dir, r);
    if (own !== undefined) writeOwnCommits(dir, own);
    return r;
  };
  const built: M["built"] = (id, task, from, path, extra = {}) => {
    const head = commit(`factory/${id}`, path, from);
    return write(rec(id, from, { task, head, ...extra }), [head]);
  };
  const merge: M["merge"] = (id, io = {}) =>
    mergeRun({ run: id, workspace }, env, { stdout: () => {}, nonce: () => NONCE, lockWaitMs: 100, ...io });
  const g = pinnedGit(repo, genv);
  return {
    workspace,
    repo,
    integration,
    runsDir,
    env,
    genv,
    base: git("rev-parse", "main"),
    git,
    ig,
    commit,
    coord,
    write,
    built,
    merge,
    tip: () => git("rev-parse", "refs/heads/work/unitconv"),
    record: (id) => readRun(join(runsDir, id)),
    state: () => workState(g, repo, runsDir, "unitconv", "main", readRecords(runsDir)),
  };
}

const refused =
  (code: string, message?: RegExp | string, exitCode = 65) =>
  (e: unknown): boolean => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, code, e.message);
    assert.equal(e.exitCode, exitCode);
    if (typeof message === "string") assert.equal(e.message, message);
    else if (message !== undefined) assert.match(e.message, message);
    return true;
  };

/** What a refusal must leave as it was: the work branch, the integration worktree's state, every record. */
function snapshot(m: M): string {
  const files = readdirSync(m.runsDir, { recursive: true, encoding: "utf8" }).sort();
  const records = files.map((p) => (p.endsWith("run.json") ? `${p}:${readFileSync(join(m.runsDir, p), "utf8")}` : p));
  const status = m.ig("status", "--porcelain", "--untracked-files=all");
  const merging = existsSync(join(m.repo, ".git/worktrees/integration/MERGE_HEAD"));
  return JSON.stringify({ tip: m.tip(), status, merging, records });
}

/** A stand-in `git` first on PATH that logs each call's arguments, then runs the real git. */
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

/** The logged calls less `useRecordedRepo`'s read of the workspace's own `.git/config`. */
const repoCalls = (calls: string): string[] => calls.split("\n").filter((l) => l !== "" && !l.startsWith("config --file "));

describe("factory-merge's arguments", () => {
  test("one run id, or --main <slug>, and --workspace; anything else is usage (64)", (t) => {
    assert.deepEqual(parseMergeArgs(["r0057"], "/w"), { run: "r0057", workspace: "/w" });
    assert.deepEqual(parseMergeArgs(["--main", "unitconv", "--workspace", "ws"], "/w"), { main: "unitconv", workspace: "/w/ws" });
    for (const argv of [
      [],
      ["r57"],
      ["factory/r0057"],
      ["r0057", "r0058"],
      ["r0057", "--main", "unitconv"],
      ["--main", "Unit/conv"],
      ["--main"],
      ["--no-ff", "r0057"],
      ["r0057", "--workspace", ""],
    ]) {
      assert.throws(() => parseMergeArgs(argv, "/w"), refused("usage", undefined, 64), JSON.stringify(argv));
    }
    const m = setup(t);
    assert.throws(
      () => mergeRun({ main: "unitconv", workspace: m.workspace }, m.env, { stdout: () => {}, nonce: () => NONCE }),
      refused("usage", undefined, 64),
    );
  });
});

describe("step 1: the record", () => {
  test("unknown-run, run-live, not-mergeable and no-head, in order, nothing written", (t) => {
    const m = setup(t);
    const head = m.commit("factory/r0057", "a.txt", m.base);
    assert.throws(() => m.merge("r0057"), refused("unknown-run"));
    const live = { state: "running" as const, pid: process.pid, startedAt: new Date().toISOString() };
    m.write(rec("r0057", m.base, { ...live, work: undefined }));
    assert.throws(() => m.merge("r0057"), refused("run-live"));
    m.write(rec("r0057", m.base, { work: undefined, head }), [head]);
    assert.throws(() => m.merge("r0057"), refused("not-mergeable"));
    m.write(rec("r0057", m.base, { branch: "spike/r0057", head }), [head]);
    assert.throws(() => m.merge("r0057"), refused("not-mergeable"));
    m.write(rec("r0057", m.base));
    assert.throws(() => m.merge("r0057"), refused("no-head"));
    m.write(rec("r0057", m.base, { head: PRUNED }), [PRUNED]);
    assert.throws(() => m.merge("r0057"), refused("no-head"));
    assert.equal(m.tip(), m.base);
    assert.equal(m.record("r0057").merged, undefined);
  });

  test("bad-run-record: a head of HEAD, and a work of ../x, which reaches no git in the repo", (t) => {
    const spy = loggingGit(t);
    const m = setup(t, { env: spy.env });
    for (const bad of [{ head: "HEAD" }, { work: "../x" }]) {
      m.write(rec("r0057", m.base, bad));
      spy.reset();
      assert.throws(() => m.merge("r0057"), refused("bad-run-record"), JSON.stringify(bad));
      assert.deepEqual(repoCalls(spy.calls()), [], JSON.stringify(bad));
    }
  });
});

describe("step 2: the integration worktree", () => {
  test("not-on-work names the branch it is on, escaped, and a detached worktree", (t) => {
    const m = setup(t);
    m.built("r0057", "5", m.base, "a.txt");
    m.ig("switch", "-q", "-c", "other");
    const before = snapshot(m);
    assert.throws(() => m.merge("r0057"), refused("not-on-work", /"other"/));
    m.ig("switch", "-q", "--detach");
    assert.throws(() => m.merge("r0057"), refused("not-on-work", /detached/));
    assert.equal(snapshot(m), before);
  });

  test("integration-dirty for a change, an untracked file, and a merge stopped halfway", (t) => {
    const m = setup(t);
    const r = m.built("r0057", "5", m.base, "README.md");
    writeFileSync(join(m.integration, "README.md"), "changed\n");
    assert.throws(() => m.merge("r0057"), refused("integration-dirty"));
    m.ig("checkout", "--", "README.md");
    writeFileSync(join(m.integration, "new.txt"), "untracked\n");
    assert.throws(() => m.merge("r0057"), refused("integration-dirty"));
    rmSync(join(m.integration, "new.txt"));
    m.coord("README.md", "the coordinator's\n");
    const stopped = run("git", ["-C", m.integration, "merge", "-q", "--no-edit", r.head ?? ""], { env: m.genv });
    assert.equal(stopped.status, 1);
    assert.throws(() => m.merge("r0057"), refused("integration-dirty"));
    assert.equal(m.record("r0057").merged, undefined);
  });

  test("no-integration when the integration worktree isn't there", (t) => {
    const m = setup(t);
    m.built("r0057", "5", m.base, "a.txt");
    m.git("worktree", "remove", "--force", m.integration);
    assert.throws(() => m.merge("r0057"), refused("no-integration"));
    assert.equal(m.record("r0057").merged, undefined);
  });
});

describe("steps 3 to 5: already merged, in-work, unrecorded merges", () => {
  test("a second call prints already merged and writes nothing to git", (t) => {
    const spy = loggingGit(t);
    const m = setup(t, { env: spy.env });
    m.built("r0057", "5", m.base, "a.txt");
    m.merge("r0057");
    const merged = m.record("r0057").merged ?? "";
    assert.equal(merged, m.tip());
    spy.reset();
    const before = snapshot(m);
    assert.equal(m.merge("r0057"), `r0057 T5 already merged in ${short(merged)}`);
    assert.equal(snapshot(m), before);
    assert.doesNotMatch(spy.calls(), /(?:^| )(?:merge|reset|update-ref|commit)(?: |$)/m);
  });

  test("a recorded merge moved off the branch is merged again and its record replaced", (t) => {
    const m = setup(t);
    m.built("r0057", "5", m.base, "a.txt");
    m.merge("r0057");
    const old = m.record("r0057").merged ?? "";
    m.ig("reset", "-q", "--hard", m.base);
    m.coord("c.txt");
    const out = m.merge("r0057");
    const merged = m.record("r0057").merged ?? "";
    assert.notEqual(merged, old);
    assert.equal(merged, m.tip());
    assert.match(out, new RegExp(`^r0057 T5 merged in ${short(merged)} onto work/unitconv `));
  });

  test("the head already on T with no merge of its own is in-work, with the spec's message", (t) => {
    const m = setup(t);
    const r = m.built("r0057", "5", m.base, "a.txt");
    m.ig("merge", "-q", "--ff-only", r.head ?? "");
    const before = snapshot(m);
    const why = `r0057's head ${short(r.head ?? "")} is on work/unitconv with no merge of its own; ask the owner`;
    assert.throws(() => m.merge("r0057"), refused("in-work", why));
    assert.equal(snapshot(m), before);
  });

  test("an unrecorded merge on T is refused before any merge", (t) => {
    const m = setup(t);
    m.built("r0057", "5", m.base, "a.txt");
    const sib = m.built("r0058", "6", m.base, "b.txt");
    m.ig("merge", "-q", "--no-ff", "--no-edit", sib.head ?? "");
    const raw = m.tip();
    const before = snapshot(m);
    const why = `${short(raw)} on work/unitconv merged r0058's head (T6) with no record; factory-merge r0058 adopts it if it passes, else ask the owner`;
    assert.throws(() => m.merge("r0057"), refused("unrecorded-merge", why));
    assert.equal(snapshot(m), before);
  });
});

describe("step 6.1: the line", () => {
  test("a worker that merged the work branch passes", (t) => {
    const m = setup(t);
    m.coord("c.txt");
    const own = m.commit("factory/r0057", "a.txt", m.base);
    m.git("merge", "-q", "--no-ff", "--no-edit", "work/unitconv");
    const head = m.git("rev-parse", "HEAD");
    m.write(rec("r0057", m.base, { head }), [own, head]);
    assert.match(m.merge("r0057"), /; line r0057; 2 commits; /);
  });

  test("one that merged an unmerged sibling is refused, and passes once the sibling is merged first", (t) => {
    for (const rev of ["factory/r0057", "factory/r0057~1"]) {
      const m = setup(t);
      const a1 = m.commit("factory/r0057", "a1.txt", m.base);
      const a2 = m.commit("factory/r0057", "a2.txt");
      m.write(rec("r0057", m.base, { head: a2 }), [a1, a2]);
      const own = m.commit("factory/r0058", "b.txt", m.base);
      m.git("merge", "-q", "--no-ff", "--no-edit", rev);
      const head = m.git("rev-parse", "HEAD");
      m.write(rec("r0058", m.base, { task: "6", head }), [own, head]);
      const brought = rev === "factory/r0057" ? a2 : a1;
      const before = snapshot(m);
      assert.throws(
        () => m.merge("r0058"),
        refused("sibling-ancestor", new RegExp(`^r0058 \\(T6\\) brings in ${short(brought)}, an own commit of r0057 \\(T5\\)$`)),
        rev,
      );
      assert.equal(snapshot(m), before);
      m.merge("r0057");
      assert.match(m.merge("r0058"), /^r0058 T6 merged in /, rev);
    }
  });

  test("a run based on a sibling's head, whichever spelling its --base named, is sibling-ancestor", (t) => {
    const m = setup(t);
    const sib = m.built("r0057", "5", m.base, "a.txt");
    const head = sib.head ?? "";
    for (const spelling of ["factory/r0057~0", "factory/r0057^0", "refs/heads/factory/r0057", short(head)]) {
      // As the runner resolves --base: to the commit's full sha.
      const base = m.git("rev-parse", "--verify", "--end-of-options", `${spelling}^{commit}`);
      assert.equal(base, head);
      const own = m.commit("factory/r0065", "b.txt", base);
      m.write(rec("r0065", base, { task: "6", head: own }), [own]);
      const why = `r0065 (T6) is based on r0057's head ${short(head)} (T5)`;
      assert.throws(() => m.merge("r0065"), refused("sibling-ancestor", why), spelling);
    }
    assert.equal(m.tip(), m.base);
  });

  test("a run of no task walks only through runs of no task", (t) => {
    const m = setup(t);
    const a = m.built("r0070", undefined, m.base, "a.txt");
    m.built("r0071", undefined, a.head ?? "", "b.txt");
    m.built("r0072", "5", a.head ?? "", "c.txt");
    const t5 = m.built("r0073", "5", m.base, "d.txt");
    m.built("r0074", undefined, t5.head ?? "", "e.txt");
    const why = (id: string, tn: string, of: RunRecord, ofTn: string): string =>
      `${id} (${tn}) is based on ${of.id}'s head ${short(of.head ?? "")} (${ofTn})`;
    assert.throws(() => m.merge("r0072"), refused("sibling-ancestor", why("r0072", "T5", a, "-")));
    assert.throws(() => m.merge("r0074"), refused("sibling-ancestor", why("r0074", "-", t5, "T5")));
    assert.match(m.merge("r0071"), /^r0071 - merged in [0-9a-f]{7} onto work\/unitconv [0-9a-f]{7}; line r0070 r0071; 2 commits; /);
  });
});

describe("step 6.2: the commit set", () => {
  test("a partial merge and a reset onto a sibling's own commit are refused, naming the commit", (t) => {
    const m = setup(t);
    const a1 = m.commit("factory/r0057", "a1.txt", m.base);
    const a2 = m.commit("factory/r0057", "a2.txt");
    m.write(rec("r0057", m.base, { head: a2 }), [a1, a2]);
    const why = `r0066 (T7) brings in ${short(a1)}, an own commit of r0057 (T5)`;

    const own = m.commit("factory/r0066", "c.txt", m.base);
    m.git("merge", "-q", "--no-ff", "--no-edit", "factory/r0057~1");
    const partial = m.git("rev-parse", "HEAD");
    m.write(rec("r0066", m.base, { task: "7", head: partial }), [own, partial]);
    assert.throws(() => m.merge("r0066"), refused("sibling-ancestor", why));

    const reset = m.commit("factory/r0066", "c.txt", a1);
    m.write(rec("r0066", m.base, { task: "7", head: reset }), [reset]);
    assert.throws(() => m.merge("r0066"), refused("sibling-ancestor", why));
    assert.equal(m.tip(), m.base);
  });

  test("another work's own commit, a spike's head, another work's unmerged head and a run with no --work are refused", (t) => {
    const m = setup(t);
    const o1 = m.commit("factory/r0080", "o1.txt", m.base);
    const o2 = m.commit("factory/r0080", "o2.txt");
    m.write(rec("r0080", m.base, { work: "other", head: o2 }), [o1, o2]);
    m.built("r0081", undefined, m.base, "s.txt", { work: undefined, branch: "spike/r0081" });
    m.git("branch", "spike/r0081", "factory/r0081");
    m.built("r0082", "5", m.base, "p.txt", { work: "other" });
    m.built("r0083", undefined, m.base, "n.txt", { work: undefined, milestone: undefined });
    const offenders: [string, string, string][] = [
      ["factory/r0080~1", o1, "r0080 (T5)"],
      ["spike/r0081", m.record("r0081").head ?? "", "r0081 (-)"],
      ["factory/r0082", m.record("r0082").head ?? "", "r0082 (T5)"],
      ["factory/r0083", m.record("r0083").head ?? "", "r0083 (-)"],
    ];
    for (const [rev, sha, owner] of offenders) {
      const own = m.commit("factory/r0066", "c.txt", m.base);
      m.git("merge", "-q", "--no-ff", "--no-edit", rev);
      const head = m.git("rev-parse", "HEAD");
      m.write(rec("r0066", m.base, { task: "7", head }), [own, head]);
      const why = `r0066 (T7) brings in ${short(sha)}, an own commit of ${owner}`;
      assert.throws(() => m.merge("r0066"), refused("sibling-ancestor", why), rev);
    }
    assert.equal(m.tip(), m.base);
  });

  test("a rebuild that merged its own task's old line is refused, naming the old runs", (t) => {
    const m = setup(t);
    const old = m.built("r0057", "5", m.base, "a.txt");
    const fix = m.built("r0059", "5", old.head ?? "", "b.txt");
    const own = m.commit("factory/r0060", "c.txt", m.base);
    m.git("merge", "-q", "--no-ff", "--no-edit", "factory/r0059");
    const head = m.git("rev-parse", "HEAD");
    m.write(rec("r0060", m.base, { head }), [own, head]);
    const why =
      `r0060 (T5) brings in ${short(old.head ?? "")}, an own commit of r0057 (T5); ` +
      `${short(fix.head ?? "")}, an own commit of r0059 (T5)`;
    assert.throws(() => m.merge("r0060"), refused("sibling-ancestor", why));
  });

  test("the main branch's commits a conflict builder brought in don't count", (t) => {
    const m = setup(t);
    m.commit("main", "owner.txt");
    const own = m.commit("factory/r0064", "a.txt", m.base);
    m.git("merge", "-q", "--no-ff", "--no-edit", "main");
    const head = m.git("rev-parse", "HEAD");
    m.write(rec("r0064", m.base, { task: "8", head }), [own, head]);
    assert.match(m.merge("r0064"), /; line r0064; 2 commits; /);
  });

  test("a killed run's commits (own-commits, no head) name that run, its own task's continue run included", (t) => {
    const m = setup(t);
    const k = m.commit("factory/r0090", "k.txt", m.base);
    m.write(rec("r0090", m.base, { fetched: false, state: "failed" }), [k]);
    const own = m.commit("factory/r0091", "c.txt", m.base);
    m.git("merge", "-q", "--no-ff", "--no-edit", "factory/r0090");
    const head = m.git("rev-parse", "HEAD");
    m.write(rec("r0091", m.base, { task: "6", head }), [own, head]);
    const why = (id: string, tn: string): string => `${id} (${tn}) brings in ${short(k)}, an own commit of r0090 (T5)`;
    assert.throws(() => m.merge("r0091"), refused("sibling-ancestor", why("r0091", "T6")));
    m.built("r0092", "5", k, "d.txt");
    assert.throws(() => m.merge("r0092"), refused("sibling-ancestor", why("r0092", "T5")));
  });
});

describe("step 7: the merge, dry", () => {
  test("a conflict is merge-conflict naming the files, with nothing written", (t) => {
    const m = setup(t);
    m.built("r0064", "8", m.base, "README.md");
    const T = m.coord("README.md", "the coordinator's\n");
    const before = snapshot(m);
    const why = `r0064 (T8) and work/unitconv ${short(T)} conflict in "README.md"; nothing was written`;
    assert.throws(() => m.merge("r0064"), refused("merge-conflict", why));
    assert.equal(snapshot(m), before);
    assert.equal(existsSync(join(m.repo, ".git/worktrees/integration/MERGE_HEAD")), false);
  });

  test("conflicted files' names print escaped on one line, at most ten, then and <n> more", (t) => {
    const m = setup(t);
    const names = ["a\nr0057 T5 merged in 4c5d6e7", "b\x1b[2J"];
    const conflicting = (id: string, files: string[]): void => {
      m.git("checkout", "-q", "-B", `factory/${id}`, m.base);
      for (const name of files) writeFileSync(join(m.repo, name), `${id}\n`);
      m.git("add", "-A");
      m.git("commit", "-q", "-m", `${id}: its files`);
      m.write(rec(id, m.base, { head: m.git("rev-parse", "HEAD") }), [m.git("rev-parse", "HEAD")]);
    };
    conflicting("r0057", names);
    for (const name of names) writeFileSync(join(m.integration, name), "the coordinator's\n");
    m.ig("add", "-A");
    m.ig("commit", "-q", "-m", "coordinator: the same names");
    assert.throws(
      () => m.merge("r0057"),
      (e: unknown) => {
        refused("merge-conflict")(e);
        const text = (e as Error).message;
        assert.doesNotMatch(text, /[\n\x1b]/);
        assert.ok(text.includes('"a\\nr0057 T5 merged in 4c5d6e7"'), text);
        assert.ok(text.includes('"b\\u001b[2J"'), text);
        return true;
      },
    );
    m.ig("reset", "-q", "--hard", m.base);
    const twelve = Array.from({ length: 12 }, (_, i) => `f${String(i + 1).padStart(2, "0")}.txt`);
    conflicting("r0058", twelve);
    for (const name of twelve) writeFileSync(join(m.integration, name), "the coordinator's\n");
    m.ig("add", "-A");
    m.ig("commit", "-q", "-m", "coordinator: twelve files");
    const listed = twelve.slice(0, 10).map((n) => `"${n}"`).join(", ");
    assert.throws(() => m.merge("r0058"), refused("merge-conflict", new RegExp(`conflict in ${listed} and 2 more; nothing was written$`)));
  });

  test("merge-tree failing otherwise is git-failed (70)", (t) => {
    const real = runOk("/bin/sh", ["-c", "command -v git"]).stdout.trim();
    const dir = tempDir(t);
    const script = join(dir, "git");
    writeFileSync(script, `#!/bin/sh\ncase " $* " in *" merge-tree "*) echo 'fatal: no' >&2; exit 3;; esac\nexec '${real}' "$@"\n`);
    chmodSync(script, 0o755);
    const m = setup(t, { env: { PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}` } });
    m.built("r0057", "5", m.base, "a.txt");
    const before = snapshot(m);
    assert.throws(() => m.merge("r0057"), refused("git-failed", /fatal: no/, 70));
    assert.equal(snapshot(m), before);
  });
});

describe("step 8: the plan", () => {
  test("a branch that changes the plan file is plan-drift", (t) => {
    const m = setup(t, { plan: true });
    m.built("r0057", "5", m.base, "docs/plans/unitconv.md");
    const before = snapshot(m);
    assert.throws(() => m.merge("r0057"), refused("plan-drift", /merging factory\/r0057 would change docs\/plans\/unitconv\.md/));
    assert.equal(snapshot(m), before);
  });

  test("the coordinator's own commit on T that changes it is plan-drift too", (t) => {
    const m = setup(t, { plan: true });
    m.built("r0057", "5", m.base, "a.txt");
    m.coord("docs/plans/unitconv.md");
    const why = /^work\/unitconv:docs\/plans\/unitconv\.md differs from proposals\/unitconv\/plan-v1\.md \(promoted 1f2e3d4\); last changed in [0-9a-f]+$/;
    assert.throws(() => m.merge("r0057"), refused("plan-drift", why));
  });

  test("bytes on the branch that aren't UTF-8 are plan-drift, even where they read back as the approved copy's U+FFFD (security m6)", (t) => {
    const m = setup(t, { plan: true });
    writeFileSync(join(m.workspace, "proposals/unitconv/plan-v1.md"), "# The plan\n\nTask 5 \uFFFD.\n");
    writeFileSync(join(m.integration, "docs/plans/unitconv.md"), Buffer.from("# The plan\n\nTask 5 \xFF.\n", "latin1"));
    m.ig("add", "docs/plans/unitconv.md");
    m.ig("commit", "-q", "-m", "coordinator: a byte that isn't UTF-8");
    m.built("r0057", "5", m.base, "a.txt");
    const before = snapshot(m);
    const why = /^work\/unitconv:docs\/plans\/unitconv\.md differs from proposals\/unitconv\/plan-v1\.md \(promoted 1f2e3d4\); last changed in [0-9a-f]+$/;
    assert.throws(() => m.merge("r0057"), refused("plan-drift", why));
    assert.equal(snapshot(m), before);
  });

  test("with the plan unchanged the merge goes on; small work, with no promoted plan, skips the step", (t) => {
    const m = setup(t, { plan: true });
    m.built("r0057", "5", m.base, "a.txt");
    assert.match(m.merge("r0057"), /^r0057 T5 merged in /);
    const s = setup(t);
    s.built("r0057", "5", s.base, "docs/plans/unitconv.md");
    assert.match(s.merge("r0057"), /^r0057 T5 merged in /);
  });
});

describe("step 9: the guard", () => {
  test("a finding id in a commit message is guard-hit, naming only the slug and the run id", (t) => {
    const m = setup(t);
    const head = m.commit("factory/r0057", "a.txt", m.base, "fixes VER-M2-01 as asked");
    m.write(rec("r0057", m.base, { head }), [head]);
    const before = snapshot(m);
    const why = /^1 hit\(s\) \(finding-id\) in work\/unitconv\.\.factory\/r0057: factory-guard work\/unitconv\.\.factory\/r0057 lists them$/;
    assert.throws(() => m.merge("r0057"), refused("guard-hit", why));
    assert.equal(snapshot(m), before);
  });

  test("a finding in an unmerged earlier round's commit is guard-hit when the fix round is merged", (t) => {
    const m = setup(t);
    const first = m.commit("factory/r0057", "a.txt", m.base, "fixes VER-M2-01 as asked");
    m.write(rec("r0057", m.base, { head: first }), [first]);
    m.built("r0060", "5", first, "b.txt");
    assert.throws(() => m.merge("r0060"), refused("guard-hit", /factory-guard work\/unitconv\.\.factory\/r0060 lists them$/));
  });
});

describe("steps 10 and 12: the merge and its record", () => {
  test("the merge's parents are T and the head, its subject the fixed one; merged written by a rename", (t) => {
    const m = setup(t);
    const r = m.built("r0057", "5", m.base, "a.txt");
    const T = m.coord("c.txt");
    m.merge("r0057");
    const M = m.tip();
    assert.equal(m.git("log", "-1", "--format=%P", M), `${T} ${r.head ?? ""}`);
    assert.equal(m.git("log", "-1", "--format=%s", M), "Merge factory/r0057 (M2 T5) into work/unitconv");
    assert.deepEqual(m.record("r0057"), { ...r, merged: M });
    assert.deepEqual(readdirSync(join(m.runsDir, "r0057")).sort(), ["own-commits", "run.json", "status"]);
  });

  test("a refusing pre-merge-commit hook is git-failed (70), with merge --abort done", (t) => {
    const m = setup(t);
    m.built("r0057", "5", m.base, "a.txt");
    const hook = join(m.repo, ".git/hooks/pre-merge-commit");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\necho 'error: the hook says no' >&2\nexit 1\n", { mode: 0o755 });
    const before = snapshot(m);
    assert.throws(() => m.merge("r0057"), refused("git-failed", /"error: the hook says no"/, 70));
    assert.equal(snapshot(m), before);
  });

  test("a failed merge whose merge --abort fails too is git-failed (70), never said to be undone", (t) => {
    const real = runOk("/bin/sh", ["-c", "command -v git"]).stdout.trim();
    const dir = tempDir(t);
    const script = join(dir, "git");
    writeFileSync(
      script,
      `#!/bin/sh\ncase " $* " in *" merge --abort "*) echo 'fatal: the abort says no' >&2; exit 128;; esac\nexec '${real}' "$@"\n`,
    );
    chmodSync(script, 0o755);
    const m = setup(t, { env: { PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}` } });
    m.built("r0057", "5", m.base, "a.txt");
    const hook = join(m.repo, ".git/hooks/pre-merge-commit");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\necho 'error: the hook says no' >&2\nexit 1\n", { mode: 0o755 });
    assert.throws(
      () => m.merge("r0057"),
      refused(
        "git-failed",
        'git merge of r0057 failed ("error: the hook says no"), and could not be undone: "fatal: the abort says no"; the integration worktree may hold a merge stopped halfway: ask the owner',
        70,
      ),
    );
    assert.equal(m.record("r0057").merged, undefined);
  });

  test("the success line's counts, as R141 defines them", (t) => {
    const m = setup(t);
    const a1 = m.commit("factory/r0057", "a1.txt", m.base);
    const a2 = m.commit("factory/r0057", "a2.txt");
    const a3 = m.commit("factory/r0057", "a3.txt");
    m.write(rec("r0057", m.base, { head: a3 }), [a1, a2, a3]);
    for (let i = 0; i < 10; i += 1) m.built(`r00${60 + i}`, String(6 + i), m.base, `o${i}.txt`);
    m.write(rec("r0070", m.base, { task: "20", head: PRUNED }), [PRUNED]);
    m.write(rec("r0071", m.base, { task: "21", fetched: false }));
    const T = m.tip();
    const out = m.merge("r0057");
    const line = `r0057 T5 merged in ${short(m.tip())} onto work/unitconv ${short(T)}; line r0057; 3 commits; 11 other runs, 1 head missing`;
    assert.equal(out, line);
  });

  test("io.faultAt('merged') throwing leaves the merge on the branch and no merged in the record", (t) => {
    const m = setup(t);
    const r = m.built("r0057", "5", m.base, "a.txt");
    assert.throws(
      () =>
        m.merge("r0057", {
          faultAt: (at) => {
            throw new Error(`crash at ${at}`);
          },
        }),
      /crash at merged/,
    );
    assert.equal(m.git("log", "-1", "--format=%P", m.tip()), `${m.base} ${r.head ?? ""}`);
    assert.deepEqual(m.record("r0057"), r);
  });
});

describe("also merged", () => {
  test("a fix round's and a continue run's on the run's own line, and a fix task's", (t) => {
    const m = setup(t);
    const first = m.built("r0057", "5", m.base, "a.txt");
    const fix = m.built("r0060", "5", first.head ?? "", "b.txt");
    m.built("r0061", "5", fix.head ?? "", "c.txt");
    assert.match(m.merge("r0061"), /; line r0057 r0060 r0061; 3 commits; 0 other runs, 0 head missing$/);
    m.built("r0062", "F1", m.tip(), "d.txt");
    assert.match(m.merge("r0062"), /^r0062 F1 merged in .*; line r0062; 1 commits; 3 other runs, 0 head missing$/);
  });

  test("two siblings that share only the wave base, and one beside a run whose head is missing", (t) => {
    const m = setup(t);
    m.built("r0057", "5", m.base, "a.txt");
    m.built("r0058", "6", m.base, "b.txt");
    m.write(rec("r0059", m.base, { task: "7", head: PRUNED }), [PRUNED]);
    assert.match(m.merge("r0057"), /^r0057 T5 merged in /);
    assert.match(m.merge("r0058"), /^r0058 T6 merged in .*; 2 other runs, 1 head missing$/);
  });

  test("passed, the documented gap: a cherry-pick and a merge --squash of a sibling's commit", (t) => {
    const m = setup(t);
    const sib = m.built("r0057", "5", m.base, "a.txt");
    const own = m.commit("factory/r0058", "b.txt", m.base);
    m.git("cherry-pick", sib.head ?? "");
    const picked = m.git("rev-parse", "HEAD");
    m.write(rec("r0058", m.base, { task: "6", head: picked }), [own, picked]);
    assert.match(m.merge("r0058"), /^r0058 T6 merged in /);
    m.git("checkout", "-q", "-B", "factory/r0059", m.base);
    m.git("merge", "-q", "--squash", "factory/r0057");
    m.git("commit", "-q", "-m", "r0059: squashed");
    const squashed = m.git("rev-parse", "HEAD");
    m.write(rec("r0059", m.base, { task: "7", head: squashed }), [squashed]);
    assert.match(m.merge("r0059"), /^r0059 T7 merged in /);
  });

  test("after a twin commit, merging its owner leaves the other task not in-work (A's M8)", (t) => {
    const m = setup(t);
    m.built("r0057", "5", m.base, "a.txt");
    // r0058 made the same commit; present at its lookup, it had none of its own: no head, no file.
    m.write(rec("r0058", m.base, { task: "6", fetched: false }));
    m.merge("r0057");
    const records = readRecords(m.runsDir);
    const states = taskStates(records, m.state(), () => false);
    assert.equal(states.get("5"), "merged");
    assert.notEqual(states.get("6"), "in-work");
  });
});

describe("the lock and the workspace", () => {
  test("a held lock is waited for, then lock-busy (75), with nothing written", (t) => {
    const m = setup(t);
    m.built("r0057", "5", m.base, "a.txt");
    writeFileSync(join(m.runsDir, ".lock"), `${process.pid}\n`);
    const before = snapshot(m);
    const started = Date.now();
    assert.throws(() => m.merge("r0057", { lockWaitMs: 300 }), refused("lock-busy", undefined, 75));
    assert.ok(Date.now() - started >= 300);
    assert.equal(snapshot(m), before);
  });

  test("upgrade-pending before any git", (t) => {
    const spy = loggingGit(t);
    const m = setup(t, { env: spy.env });
    m.built("r0057", "5", m.base, "a.txt");
    writeFactoryVersion(m.workspace, { madeBy: "0.1.0", migrations: [] });
    spy.reset();
    assert.throws(() => m.merge("r0057"), refused("upgrade-pending"));
    assert.equal(spy.calls(), "");
    assert.equal(m.tip(), m.base);
  });
});
