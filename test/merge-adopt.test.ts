import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FactoryError } from "../src/lib/errors.ts";
import { pinnedGit } from "../src/lib/pinned-git.ts";
import { run, runOk } from "../src/lib/proc.ts";
import type { RunResult } from "../src/lib/proc.ts";
import { mergeMain, mergeRun } from "../src/merge/cli.ts";
import type { MergeIo } from "../src/merge/cli.ts";
import { readRun, writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { checkWorkMerges, taskStates, workState } from "../src/work/merged.ts";
import type { UnrecordedMerge, WorkState } from "../src/work/merged.ts";
import { ownCommitsByRun, readRecords, writeOwnCommits } from "../src/work/records.ts";
import { factory, PROJECT } from "./helpers/factory.ts";
import { gitEnv, tempDir } from "./helpers/tmp.ts";

/*
 * `factory-merge`'s step 4, the adoption of a merge already on the work branch, and
 * `factory-merge --main <slug>` (spec 6.4, calls 25 and 29). Each test a temporary workspace and
 * product repo with an integration worktree on `work/unitconv`, run records and own-commits files
 * written as the runner writes them; the tool in this process, but for the hooks, run through
 * `bin/factory-merge` as a child. A fixed commit date comes from a stand-in `git` first on PATH.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REAL_GIT = runOk("/bin/sh", ["-c", "command -v git"]).stdout.trim();
const D = "@1780000000 +0200";
const NONCE = "0123456789abcdef0123456789abcdef";
const N1 = "11111111111111111111111111111111";
const N2 = "22222222222222222222222222222222";
const short = (sha: string): string => sha.slice(0, 7);
const withTrailer = (subject: string, nonce: string): string => `${subject}\n\nFactory-Merge: ${nonce}\n`;
const bringIn = (sha: string): string => `Merge main ${short(sha)} into work/unitconv`;
const inWorkWhy = (head: string, id = "r0057"): string => `${id}'s head ${short(head)} is on work/unitconv with no merge of its own; ask the owner`;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Step 4's refusal when the one candidate fails step 6, 8 or 9 at `C^1`: `in-work`, the step's reason after the spec's text. */
const notAdopted = (head: string, C: string, why: string, id = "r0057"): RegExp =>
  new RegExp(`^${escapeRe(inWorkWhy(head, id))} \\(${short(C)} isn't adopted: ${why}\\)$`);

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

/** A stand-in `git` that logs each call and commits at `D`, then execs the real git. */
function standInGit(t: TestContext): { dir: string; calls: () => string[] } {
  const dir = tempDir(t);
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  const body = [
    "#!/bin/sh",
    `printf '%s\\n' "$*" >> '${log}'`,
    `GIT_COMMITTER_DATE='${D}'; GIT_AUTHOR_DATE='${D}'; export GIT_COMMITTER_DATE GIT_AUTHOR_DATE`,
    `exec '${REAL_GIT}' "$@"`,
  ].join("\n");
  writeFileSync(join(dir, "git"), `${body}\n`);
  chmodSync(join(dir, "git"), 0o755);
  return { dir, calls: () => readFileSync(log, "utf8").split("\n").filter((l) => l !== "") };
}

interface W {
  repo: string;
  workspace: string;
  integration: string;
  runsDir: string;
  env: NodeJS.ProcessEnv;
  genv: NodeJS.ProcessEnv;
  base: string;
  git: (...args: string[]) => string;
  ig: (...args: string[]) => string;
  /** In the main checkout: `branch` (made at `from` when given), `path` written and committed; back on main; the new sha. */
  commit: (branch: string, path: string, from?: string, message?: string) => string;
  /** The coordinator's own commit on `work/unitconv`. */
  coord: (path: string, text?: string) => string;
  write: (r: RunRecord, own?: readonly string[]) => RunRecord;
  built: (id: string, task: string, from: string, path: string, message?: string) => RunRecord;
  merge: (id: string, io?: Partial<MergeIo>) => string;
  main: (io?: Partial<MergeIo>) => string;
  child: (argv: string[]) => RunResult;
  tip: () => string;
  record: (id: string) => RunRecord;
  state: () => WorkState;
  unrecorded: () => UnrecordedMerge[];
}

function setup(t: TestContext, o: { path?: string; plan?: boolean } = {}): W {
  const f = factory(t);
  const genv = gitEnv(f.home);
  const env = { ...f.env, ...(o.path === undefined ? {} : { PATH: `${o.path}:${f.env.PATH ?? ""}` }) };
  const { repo, workspace } = f;
  const runsDir = join(workspace, "runs");
  mkdirSync(runsDir);
  const integration = join(f.worktreesRoot, PROJECT, "integration");
  let n = 0;
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env: genv }).stdout.trim();
  const ig = (...args: string[]): string => runOk("git", ["-C", integration, ...args], { env: genv }).stdout.trim();
  const commit: W["commit"] = (branch, path, from, message) => {
    git("checkout", "-q", ...(from === undefined ? [branch] : ["-B", branch, from]));
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    n += 1;
    writeFileSync(join(repo, path), `${branch} ${path} ${n}\n`);
    git("add", "--", path);
    git("commit", "-q", "-m", message ?? `${branch}: ${path} (${n})`);
    const sha = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    return sha;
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
  const coord: W["coord"] = (path, text) => {
    mkdirSync(dirname(join(integration, path)), { recursive: true });
    n += 1;
    writeFileSync(join(integration, path), text ?? `coordinator ${path} ${n}\n`);
    ig("add", "--", path);
    ig("commit", "-q", "-m", `coordinator: ${path} (${n})`);
    return ig("rev-parse", "HEAD");
  };
  const write: W["write"] = (r, own) => {
    const dir = join(runsDir, r.id);
    mkdirSync(dir, { recursive: true });
    writeStatus(dir, r);
    if (own !== undefined) writeOwnCommits(dir, own);
    return r;
  };
  const built: W["built"] = (id, task, from, path, message) => {
    const head = commit(`factory/${id}`, path, from, message);
    return write(rec(id, from, { task, head }), [head]);
  };
  const io = (over: Partial<MergeIo>): MergeIo => ({ stdout: () => {}, nonce: () => NONCE, lockWaitMs: 100, ...over });
  const g = pinnedGit(repo, genv);
  const records = (): RunRecord[] => readRecords(runsDir);
  return {
    repo,
    workspace,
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
    merge: (id, over = {}) => mergeRun({ run: id, workspace }, env, io(over)),
    main: (over = {}) => mergeMain({ main: "unitconv", workspace }, env, io(over)),
    child: (argv) => run(join(root, "bin/factory-merge"), [...argv, "--workspace", workspace], { env, cwd: workspace }),
    tip: () => git("rev-parse", "refs/heads/work/unitconv"),
    record: (id) => readRun(join(runsDir, id)),
    state: () => workState(g, repo, runsDir, "unitconv", "main", records()),
    unrecorded: () =>
      checkWorkMerges(g, repo, records(), ownCommitsByRun(g, repo, runsDir, records()), "refs/heads/work/unitconv", "refs/heads/main"),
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

/** The work branch, the integration worktree's state and every file under runs/. */
function snapshot(w: W): string {
  const files = readdirSync(w.runsDir, { recursive: true, encoding: "utf8" }).sort();
  const records = files.map((p) => (p.endsWith("run.json") || p.endsWith("own-commits") ? `${p}:${readFileSync(join(w.runsDir, p), "utf8")}` : p));
  const status = w.ig("status", "--porcelain", "--untracked-files=all");
  const merging = existsSync(join(w.repo, ".git/worktrees/integration/MERGE_HEAD"));
  return JSON.stringify({ tip: w.tip(), status, merging, records });
}

function messageOf(w: W, sha: string): string {
  const raw = runOk("git", ["-C", w.repo, "cat-file", "commit", sha], { env: w.genv }).stdout;
  return raw.slice(raw.indexOf("\n\n") + 2);
}

/** A commit on main in the main checkout: the new main. */
function onMain(w: W, path: string, message?: string): string {
  return w.commit("main", path, undefined, message);
}

/** The owner's raw merge of `rev` in the integration worktree, git's own message; the new tip. */
function rawMerge(w: W, rev: string): string {
  w.ig("merge", "-q", "--no-ff", "--no-edit", rev);
  return w.tip();
}

const count = (calls: readonly string[], pattern: RegExp): number => calls.filter((c) => pattern.test(c)).length;
const MERGE_CALL = / merge --no-ff --no-edit -m /;
const RESET_KEEP = / reset --keep --end-of-options [0-9a-f]{40}$/;

function nonces(...ns: string[]): () => string {
  let i = 0;
  return () => {
    const v = ns[i];
    i += 1;
    if (v === undefined) throw new Error(`nonce asked for a try past the ${ns.length}th`);
    return v;
  };
}

describe("step 4: a merge on the work branch that passes is adopted", () => {
  test("a crash before the record (faultAt): the next call prints adopted, records it, and it is no longer reported", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const boom = (): void => {
      throw new Error("crash at merged");
    };
    assert.throws(() => w.merge("r0057", { faultAt: boom }), /crash at merged/);
    const C = w.tip();
    assert.equal(w.record("r0057").merged, undefined);
    assert.deepEqual(w.unrecorded(), [{ sha: C, run: "r0057" }]);
    assert.equal(w.merge("r0057"), `r0057 T5 adopted ${short(C)}`);
    assert.equal(w.tip(), C, "no new merge");
    assert.deepEqual(w.record("r0057"), { ...r, merged: C });
    assert.deepEqual(w.unrecorded(), []);
    assert.equal(w.state().runs.get("r0057"), "merged");
    assert.equal(w.merge("r0057"), `r0057 T5 already merged in ${short(C)}`);
  });

  test("the owner's raw merge --no-ff of the head, which passes steps 6, 8 and 9 at C^1, is adopted", (t) => {
    const w = setup(t, { plan: true });
    const r = w.built("r0057", "5", w.base, "a.txt");
    w.coord("c.txt");
    const C = rawMerge(w, r.head ?? "");
    assert.equal(w.merge("r0057"), `r0057 T5 adopted ${short(C)}`);
    assert.equal(w.record("r0057").merged, C);
    assert.deepEqual(w.unrecorded(), []);
  });

  test("step 5 doesn't block it: two raw merges on the branch, each adopted in turn", (t) => {
    const w = setup(t);
    const a = w.built("r0057", "5", w.base, "a.txt");
    const b = w.built("r0058", "6", w.base, "b.txt");
    const Ca = rawMerge(w, a.head ?? "");
    const Cb = rawMerge(w, b.head ?? "");
    assert.equal(w.unrecorded().length, 2);
    assert.equal(w.merge("r0057"), `r0057 T5 adopted ${short(Ca)}`);
    assert.equal(w.merge("r0058"), `r0058 T6 adopted ${short(Cb)}`);
    assert.deepEqual(w.unrecorded(), []);
  });

  test("steps 8 and 9 at C^1: a raw merge that changes the plan, or with a finding, is in-work with the step's reason; nothing recorded", (t) => {
    const p = setup(t, { plan: true });
    const r = p.built("r0057", "5", p.base, "docs/plans/unitconv.md");
    const Cp = rawMerge(p, r.head ?? "");
    const before = snapshot(p);
    const drift = "plan-drift: merging factory/r0057 would change docs/plans/unitconv\\.md";
    assert.throws(() => p.merge("r0057"), refused("in-work", notAdopted(r.head ?? "", Cp, `${drift}.*`)));
    assert.equal(snapshot(p), before);

    const g = setup(t);
    const s = g.built("r0057", "5", g.base, "a.txt", "fixes VER-M2-01 as asked");
    const C = rawMerge(g, s.head ?? "");
    const at = g.git("rev-parse", `${C}^1`);
    const was = snapshot(g);
    const hit = `guard-hit: 1 hit\\(s\\) \\(finding-id\\) in ${at}\\.\\.factory/r0057: .*`;
    assert.throws(() => g.merge("r0057"), refused("in-work", notAdopted(s.head ?? "", C, hit)));
    assert.equal(snapshot(g), was);
  });

  test("step 6 at C^1: a raw merge of a branch that merged another task's own commit is in-work, naming that commit", (t) => {
    const w = setup(t);
    const a1 = w.commit("factory/r0057", "a1.txt", w.base);
    const a2 = w.commit("factory/r0057", "a2.txt", a1);
    w.write(rec("r0057", w.base, { task: "5", head: a2 }), [a1, a2]);
    const b = w.commit("factory/r0058", "b.txt", w.base);
    w.git("checkout", "-q", "factory/r0058");
    w.git("merge", "-q", "--no-ff", "--no-edit", a1);
    const head = w.git("rev-parse", "HEAD");
    w.git("checkout", "-q", "main");
    w.write(rec("r0058", w.base, { task: "6", head }), [b, head]);
    const C = rawMerge(w, head);
    const before = snapshot(w);
    const why = `sibling-ancestor: r0058 \\(T6\\) brings in ${short(a1)}, an own commit of r0057 \\(T5\\)`;
    assert.throws(() => w.merge("r0058"), refused("in-work", notAdopted(head, C, why, "r0058")));
    assert.equal(snapshot(w), before);
    assert.deepEqual(w.unrecorded(), [{ sha: C, run: "r0058" }]);
  });

  test("a git failure in steps 6, 8 or 9 at C^1 stays git-failed (70), never in-work; nothing recorded (security m6)", (t) => {
    const dir = tempDir(t);
    const w = setup(t, { path: dir });
    const r = w.built("r0057", "5", w.base, "a.txt");
    const head = r.head ?? "";
    rawMerge(w, head);
    // Step 6's listing at C^1 fails; every other call is git's.
    const script = [
      "#!/bin/sh",
      `case "$*" in *"rev-list --end-of-options ${head} ^"*) echo 'fatal: synthetic' >&2; exit 128;; esac`,
      `exec '${REAL_GIT}' "$@"`,
    ].join("\n");
    writeFileSync(join(dir, "git"), `${script}\n`, { mode: 0o755 });
    const before = snapshot(w);
    assert.throws(() => w.merge("r0057"), refused("git-failed", /^git can't list what merging r0057 would bring in/, 70));
    assert.equal(snapshot(w), before);
  });
});

describe("step 4: anything else is in-work, nothing recorded", () => {
  const inWork = (w: W, head: string): void => {
    const before = snapshot(w);
    assert.throws(() => w.merge("r0057"), refused("in-work", inWorkWhy(head)));
    assert.equal(snapshot(w), before);
  };

  test("a fast-forward to the head", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    w.ig("merge", "-q", "--ff-only", r.head ?? "");
    inWork(w, r.head ?? "");
  });

  test("a raw merge with an extra file: its tree isn't merge-tree's", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    w.ig("merge", "-q", "--no-ff", "--no-commit", r.head ?? "");
    writeFileSync(join(w.integration, "extra.txt"), "extra\n");
    w.ig("add", "extra.txt");
    w.ig("commit", "-q", "--no-edit");
    inWork(w, r.head ?? "");
  });

  test("a branch built on the head, merged", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    rawMerge(w, w.commit("owner/x", "x.txt", r.head));
    inWork(w, r.head ?? "");
  });

  test("a merge of another task's branch that brought the head in", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const own = w.commit("factory/r0058", "b.txt", w.base);
    w.git("checkout", "-q", "factory/r0058");
    w.git("merge", "-q", "--no-ff", "--no-edit", r.head ?? "");
    const head = w.git("rev-parse", "HEAD");
    w.git("checkout", "-q", "main");
    w.write(rec("r0058", w.base, { task: "6", head }), [own, head]);
    rawMerge(w, head);
    inWork(w, r.head ?? "");
  });

  test("a fast-forward onto a worker's own commit that is exactly git's merge of the head (call 29)", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const T = w.tip();
    const tree = w.git("merge-tree", "--write-tree", T, r.head ?? "").split("\n")[0] ?? "";
    const planted = w.git("commit-tree", tree, "-p", T, "-p", r.head ?? "", "-m", "Merge factory/r0057 (M2 T5) into work/unitconv");
    const octopus = w.git("commit-tree", `${w.base}^{tree}`, "-p", w.base, "-p", planted, "-m", "r0058: octopus");
    w.git("update-ref", "refs/heads/factory/r0058", octopus);
    w.write(rec("r0058", w.base, { task: "6", head: octopus }), [octopus, planted]);
    w.ig("merge", "-q", "--ff-only", planted);
    inWork(w, r.head ?? "");
    assert.deepEqual(w.unrecorded(), [{ sha: planted, run: "r0058" }]);
  });

  test("two merges of the head", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const C1 = rawMerge(w, r.head ?? "");
    const C2 = w.ig("commit-tree", `${C1}^{tree}`, "-p", C1, "-p", r.head ?? "", "-m", "again");
    w.ig("merge", "-q", "--ff-only", C2);
    inWork(w, r.head ?? "");
  });

  test("an octopus with the head second, its tree git's merge of C^1 and the head: adoption takes a merge of two parents only (security m6)", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const head = r.head ?? "";
    const T = w.tip();
    const other = w.commit("owner/x", "x.txt", w.base);
    const tree = w.git("merge-tree", "--write-tree", T, head).split("\n")[0] ?? "";
    const C = w.git("commit-tree", tree, "-p", T, "-p", head, "-p", other, "-m", "Merge factory/r0057 (M2 T5) into work/unitconv");
    w.ig("merge", "-q", "--ff-only", C);
    inWork(w, head);
  });

  test("a merge of the head off the first-parent line, brought in by a second merge, is never adopted (security m6)", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const head = r.head ?? "";
    const T = w.tip();
    const tree = w.git("merge-tree", "--write-tree", T, head).split("\n")[0] ?? "";
    // C passes every check of a merge to adopt but one: it is the second parent of the commit on the line.
    const C = w.git("commit-tree", tree, "-p", T, "-p", head, "-m", "Merge factory/r0057 (M2 T5) into owner/side");
    const above = w.git("commit-tree", tree, "-p", T, "-p", C, "-m", "Merge owner/side into work/unitconv");
    w.ig("merge", "-q", "--ff-only", above);
    inWork(w, head);
  });

  test("a merge of the head whose first parent already holds it (commit-tree): in-work (65), not nothing-to-scan (64)", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const head = r.head ?? "";
    w.ig("merge", "-q", "--ff-only", head);
    const at = w.coord("notes.md");
    // Git's merge won't make it ("Already up to date"); commit-tree does, with at's tree, merge-tree's of at and the head.
    const C = w.ig("commit-tree", `${at}^{tree}`, "-p", at, "-p", head, "-m", "Merge factory/r0057 (M2 T5) into work/unitconv");
    assert.equal(w.git("merge-tree", "--write-tree", at, head), w.git("rev-parse", `${C}^{tree}`));
    w.ig("merge", "-q", "--ff-only", C);
    const before = snapshot(w);
    const why = `${inWorkWhy(head)} (${short(C)} isn't adopted: its first parent ${short(at)} already holds the head)`;
    assert.throws(() => w.merge("r0057"), refused("in-work", why));
    assert.equal(snapshot(w), before);
    const r2 = w.child(["r0057"]);
    assert.equal(r2.status, 65, r2.stderr);
    assert.equal(r2.stderr, `factory-merge: in-work: ${why}\n`);
    assert.equal(snapshot(w), before);
  });

  test("an earlier round of a merged task: in-work, no unrecorded merge, its task merged", (t) => {
    const w = setup(t);
    const first = w.built("r0057", "5", w.base, "a.txt");
    w.built("r0060", "5", first.head ?? "", "b.txt");
    w.merge("r0060");
    inWork(w, first.head ?? "");
    assert.deepEqual(w.unrecorded(), []);
    assert.equal(taskStates(readRecords(w.runsDir), w.state(), () => false).get("5"), "merged");
  });

  test("a raw merge, made first, of a branch refused for carrying a sibling's head: never adopted, the sibling in-work", (t) => {
    const w = setup(t);
    const sib = w.built("r0057", "5", w.base, "a.txt");
    const r = w.built("r0058", "6", sib.head ?? "", "b.txt");
    const C = rawMerge(w, r.head ?? "");
    const before = snapshot(w);
    const why = `sibling-ancestor: r0058 \\(T6\\) is based on r0057's head ${short(sib.head ?? "")} \\(T5\\)`;
    assert.throws(() => w.merge("r0058"), refused("in-work", notAdopted(r.head ?? "", C, why, "r0058")));
    assert.equal(snapshot(w), before);
    assert.deepEqual(w.unrecorded(), [{ sha: C, run: "r0058" }]);
    inWork(w, sib.head ?? "");
    assert.equal(w.state().runs.get("r0057"), "in-work");
  });
});

describe("--main <slug>: the main branch brought in", () => {
  test("a clean bring-in: the bring-in's message and trailer, no guard scan, no record; checkWorkMerges passes it", (t) => {
    const w = setup(t);
    w.built("r0057", "5", w.base, "a.txt");
    const T = w.coord("c.txt");
    const S = onMain(w, "m.txt", "fixes VER-M2-01 as asked");
    const runs = snapshot(w);
    const out = w.main();
    const M = w.tip();
    assert.equal(w.git("log", "-1", "--format=%P", M), `${T} ${S}`);
    assert.equal(messageOf(w, M), withTrailer(bringIn(S), NONCE));
    assert.equal(out, `main ${short(S)} brought into work/unitconv in ${short(M)} onto ${short(T)}`);
    assert.equal(JSON.parse(snapshot(w)).records.join("\n"), JSON.parse(runs).records.join("\n"));
    assert.deepEqual(w.unrecorded(), []);
    assert.equal(w.state().runs.get("r0057"), "unmerged");
  });

  test("the main branch already on T prints up to date and writes nothing", (t) => {
    const w = setup(t);
    const before = snapshot(w);
    assert.equal(w.main(), "up to date");
    assert.equal(snapshot(w), before);
    onMain(w, "m.txt");
    w.main();
    const after = snapshot(w);
    assert.equal(w.main(), "up to date");
    assert.equal(snapshot(w), after);
  });

  test("a conflict is merge-conflict, nothing written", (t) => {
    const w = setup(t);
    const T = w.coord("a.txt", "work\n");
    const S = onMain(w, "a.txt");
    const before = snapshot(w);
    const why = `main ${short(S)} and work/unitconv ${short(T)} conflict in "a.txt"; nothing was written`;
    assert.throws(() => w.main(), refused("merge-conflict", why));
    assert.equal(snapshot(w), before);
  });

  test("a dirty integration worktree, and an unrecorded merge on it, refuse as steps 2 and 5", (t) => {
    const w = setup(t);
    onMain(w, "m.txt");
    writeFileSync(join(w.integration, "loose.txt"), "x\n");
    assert.throws(() => w.main(), refused("integration-dirty"));
    const v = setup(t);
    const r = v.built("r0057", "5", v.base, "a.txt");
    const C = rawMerge(v, r.head ?? "");
    onMain(v, "m.txt");
    const before = snapshot(v);
    assert.throws(() => v.main(), refused("unrecorded-merge", new RegExp(`^${short(C)} on work/unitconv merged r0057's head \\(T5\\)`)));
    assert.equal(snapshot(v), before);
  });

  test("a bring-in made by hand with more in it than git's merge is unrecorded-merge", (t) => {
    const w = setup(t);
    const S = onMain(w, "m.txt");
    w.ig("merge", "-q", "--no-ff", "--no-commit", S);
    writeFileSync(join(w.integration, "extra.txt"), "extra\n");
    w.ig("add", "extra.txt");
    w.ig("commit", "-q", "--no-edit");
    const C = w.tip();
    assert.deepEqual(w.unrecorded(), [{ sha: C, run: undefined }]);
    onMain(w, "n.txt");
    assert.throws(() => w.main(), refused("unrecorded-merge", `${short(C)} on work/unitconv is a merge no run's record names; ask the owner`));
  });

  test("an octopus of the main branch and a sibling's head, its tree git's merge of T and main, is no bring-in: unrecorded-merge (security m6)", (t) => {
    const w = setup(t);
    const sib = w.built("r0058", "6", w.base, "b.txt");
    const T = w.tip();
    const S = onMain(w, "m.txt");
    const tree = w.git("merge-tree", "--write-tree", T, S).split("\n")[0] ?? "";
    const O = w.git("commit-tree", tree, "-p", T, "-p", S, "-p", sib.head ?? "", "-m", bringIn(S));
    w.ig("merge", "-q", "--ff-only", O);
    assert.deepEqual(w.unrecorded(), [{ sha: O, run: undefined }]);
    onMain(w, "n.txt");
    const before = snapshot(w);
    assert.throws(() => w.main(), refused("unrecorded-merge", `${short(O)} on work/unitconv is a merge no run's record names; ask the owner`));
    assert.equal(snapshot(w), before);
  });

  test("a held runs' lock is waited for, then lock-busy (75), with nothing written (code M11)", (t) => {
    const w = setup(t);
    onMain(w, "m.txt");
    writeFileSync(join(w.runsDir, ".lock"), `${process.pid}\n`);
    const before = snapshot(w);
    const started = Date.now();
    assert.throws(() => w.main({ lockWaitMs: 300 }), refused("lock-busy", undefined, 75));
    assert.ok(Date.now() - started >= 300);
    assert.equal(snapshot(w), before);
    assert.equal(w.tip(), w.base);
  });

  test("a slug that isn't one, and a main-branch naming a factory branch, are refused before any git (code M11)", (t) => {
    const git = standInGit(t);
    const w = setup(t, { path: git.dir });
    onMain(w, "m.txt");
    const before = git.calls().length;
    assert.throws(() => mergeMain({ main: "../x", workspace: w.workspace }, w.env, { stdout: () => {}, nonce: () => NONCE }), refused("usage", undefined, 64));
    const md = join(w.workspace, "factory.md");
    writeFileSync(md, readFileSync(md, "utf8").replace("```factory\n", "```factory\nmain-branch: factory/r0057\n"));
    assert.throws(() => w.main(), refused("bad-config", "main-branch names a factory branch, not the main branch: factory/r0057"));
    const repoCalls = git.calls().slice(before).filter((l) => !l.startsWith("config --file "));
    assert.deepEqual(repoCalls, []);
    assert.equal(w.tip(), w.base);
  });

  test("bin/factory-merge --main runs it (child), and a slug that isn't one is usage (64)", (t) => {
    const w = setup(t);
    const S = onMain(w, "m.txt");
    const out = w.child(["--main", "unitconv"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, new RegExp(`^main ${short(S)} brought into work/unitconv in [0-9a-f]{7} onto ${short(w.base)}\\n$`));
    assert.match(messageOf(w, w.tip()), new RegExp(`^${bringIn(S)}\\n\\nFactory-Merge: [0-9a-f]{32}\\n$`));
    assert.equal(w.child(["--main", "../x"]).status, 64);
  });

  test("a main-branch that names a run's, a spike's or a work branch is bad-config, nothing written", (t) => {
    const w = setup(t);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const md = join(w.workspace, "factory.md");
    const text = readFileSync(md, "utf8");
    for (const name of ["factory/r0057", "Factory/r0057", "spike/x", "work/unitconv"]) {
      writeFileSync(md, text.replace("```factory\n", `\`\`\`factory\nmain-branch: ${name}\n`));
      const before = snapshot(w);
      assert.throws(() => w.main(), refused("bad-config", `main-branch names a factory branch, not the main branch: ${name}`), name);
      assert.equal(snapshot(w), before, name);
    }
    assert.equal(w.tip(), w.base);
    assert.notEqual(r.head, w.base);
  });

  test("factory-merge <run> and workState refuse a main-branch that names a run's, a spike's or a work branch (security M1)", (t) => {
    const w = setup(t);
    // r0058 (T6) built on r0057's (T5) unmerged head: under main-branch factory/r0057 its sibling's commits would be below main.
    const r57 = w.built("r0057", "5", w.base, "a.txt");
    assert.ok(r57.head !== undefined);
    w.built("r0058", "6", r57.head, "b.txt");
    const md = join(w.workspace, "factory.md");
    const text = readFileSync(md, "utf8");
    const g = pinnedGit(w.repo, w.genv);
    for (const name of ["factory/r0057", "Work/x", "spike/s1"]) {
      writeFileSync(md, text.replace("```factory\n", `\`\`\`factory\nmain-branch: ${name}\n`));
      const before = snapshot(w);
      const why = `main-branch names a factory branch, not the main branch: ${name}`;
      assert.throws(() => w.merge("r0058"), refused("bad-config", why), name);
      assert.equal(snapshot(w), before, name);
      assert.throws(() => workState(g, w.repo, w.runsDir, "unitconv", name, readRecords(w.runsDir)), refused("bad-config", why), name);
    }
    assert.equal(w.tip(), w.base);
    assert.equal(w.record("r0058").merged, undefined);
  });

  test("a main checkout that isn't on the main branch is not-on-main, nothing written", (t) => {
    const w = setup(t);
    onMain(w, "m.txt");
    w.git("checkout", "-q", "-b", "elsewhere");
    const before = snapshot(w);
    assert.throws(() => w.main(), refused("not-on-main", `the main checkout at ${w.repo} isn't on main: the owner switches it back`));
    assert.equal(snapshot(w), before);
    w.git("checkout", "-q", "--detach");
    assert.throws(() => w.main(), refused("not-on-main"));
    assert.equal(snapshot(w), before);
  });
});

describe("--main gets 13b's controls", () => {
  test("a planted twin of the bring-in, a sibling's own commit, is found and made again with the next nonce", (t) => {
    const git = standInGit(t);
    const w = setup(t, { path: git.dir });
    const T = w.tip();
    const S = onMain(w, "m.txt");
    const tree = w.git("merge-tree", "--write-tree", T, S).split("\n")[0] ?? "";
    const env = { ...w.genv, GIT_AUTHOR_DATE: D, GIT_COMMITTER_DATE: D };
    const planted = runOk("git", ["-C", w.repo, "commit-tree", tree, "-p", T, "-p", S], { env, input: withTrailer(bringIn(S), N1) }).stdout.trim();
    const octopus = w.git("commit-tree", `${w.base}^{tree}`, "-p", w.base, "-p", planted, "-m", "r0058: octopus");
    w.git("update-ref", "refs/heads/factory/r0058", octopus);
    w.write(rec("r0058", w.base, { task: "6", head: octopus }), [octopus, planted]);
    w.main({ nonce: nonces(N1, N2) });
    const M = w.tip();
    assert.notEqual(M, planted);
    assert.equal(messageOf(w, M), withTrailer(bringIn(S), N2));
    assert.equal(w.git("log", "-1", "--format=%P", M), `${T} ${S}`);
    assert.equal(count(git.calls(), MERGE_CALL), 2);
    assert.equal(count(git.calls(), RESET_KEEP), 1);
    assert.deepEqual(w.unrecorded(), []);
  });

  // git 2.54.0 writes the merge's tree before pre-merge-commit runs (as Task 13b found): a hook's
  // `git add` there leaves the file staged, which the check after finds. A post-merge hook can still
  // change the branch's tip.
  test("a post-merge hook in <common>/hooks that replaces the bring-in with a file added (child): git-failed (70), nothing else written", (t) => {
    const w = setup(t);
    const hook = join(w.repo, ".git/hooks/post-merge");
    mkdirSync(dirname(hook), { recursive: true });
    const body = "echo extra > extra.txt && git add extra.txt && n=$(git commit-tree $(git write-tree) -p HEAD^1 -p HEAD^2 -m changed) && git update-ref HEAD $n";
    writeFileSync(hook, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const T = w.tip();
    const S = onMain(w, "m.txt");
    const runs = snapshot(w);
    const out = w.child(["--main", "unitconv"]);
    assert.equal(out.status, 70, out.stderr);
    assert.match(out.stderr, /^factory-merge: git-failed: the merge of main [0-9a-f]{7}, [0-9a-f]{7} on work\/unitconv, isn't the merge checked: its tree /);
    const M = w.tip();
    assert.equal(w.git("log", "-1", "--format=%P", M), `${T} ${S}`, "the bring-in is left on the branch");
    assert.deepEqual(JSON.parse(snapshot(w)).records, JSON.parse(runs).records);
    assert.deepEqual(w.unrecorded(), [{ sha: M, run: undefined }]);
  });

  test("a pre-merge-commit hook in <common>/hooks that writes a file and git-adds it (child): git-failed (70), the bring-in left on the branch, nothing else written", (t) => {
    const w = setup(t);
    const hook = join(w.repo, ".git/hooks/pre-merge-commit");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\necho extra > extra.txt && git add extra.txt\n", { mode: 0o755 });
    const T = w.tip();
    const S = onMain(w, "m.txt");
    const runs = snapshot(w);
    const out = w.child(["--main", "unitconv"]);
    assert.equal(out.status, 70, out.stderr);
    const changes = "left the integration worktree with changes; nothing was recorded: ask the owner\n$";
    assert.match(out.stderr, new RegExp(`^factory-merge: git-failed: the merge of main ${short(S)}, [0-9a-f]{7} on work/unitconv, ${changes}`));
    const M = w.tip();
    assert.equal(w.git("log", "-1", "--format=%P", M), `${T} ${S}`, "the bring-in is left on the branch");
    assert.equal(w.git("ls-tree", "--name-only", M).split("\n").includes("extra.txt"), false);
    assert.deepEqual(JSON.parse(snapshot(w)).records, JSON.parse(runs).records);
    assert.equal(w.ig("status", "--porcelain"), "A  extra.txt", "only the hook's file");
    assert.deepEqual(w.unrecorded(), []);
  });

  test("the same hook on a run's merge (child): git-failed (70), nothing recorded, reported unrecorded; once cleared, adopted", (t) => {
    const w = setup(t);
    const hook = join(w.repo, ".git/hooks/pre-merge-commit");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\necho extra > extra.txt && git add extra.txt\n", { mode: 0o755 });
    const r = w.built("r0057", "5", w.base, "a.txt");
    const T = w.tip();
    const out = w.child(["r0057"]);
    assert.equal(out.status, 70, out.stderr);
    assert.match(out.stderr, /^factory-merge: git-failed: the merge of r0057, [0-9a-f]{7} on work\/unitconv, left the integration worktree with changes; /);
    const C = w.tip();
    assert.equal(w.git("log", "-1", "--format=%P", C), `${T} ${r.head ?? ""}`);
    assert.equal(w.record("r0057").merged, undefined);
    assert.deepEqual(w.unrecorded(), [{ sha: C, run: "r0057" }]);
    w.ig("rm", "-q", "--cached", "extra.txt");
    rmSync(join(w.integration, "extra.txt"));
    assert.equal(w.merge("r0057"), `r0057 T5 adopted ${short(C)}`);
    assert.deepEqual(w.unrecorded(), []);
  });
});
