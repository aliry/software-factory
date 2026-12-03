import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runOk } from "../src/lib/proc.ts";
import { mergeRun } from "../src/merge/cli.ts";
import type { MergeIo } from "../src/merge/cli.ts";
import { factoryRun } from "../src/run/main.ts";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { writeOwnCommits } from "../src/work/records.ts";
import { factory, PROJECT, sink } from "./helpers/factory.ts";
import { gitEnv } from "./helpers/tmp.ts";

/*
 * The resume (spec 7.7, 10.1 #5): what `factory-run --tasks <slug>` says from the run records and
 * git alone. Each test a temporary workspace whose ledger holds no entry for the work, a product
 * repo with an integration worktree on `work/unitconv`, run records written as the runner writes
 * them, and merges made by `mergeRun` with a fixed nonce.
 */

const NONCE = "0123456789abcdef0123456789abcdef";
const short = (sha: string): string => sha.slice(0, 7);

const PLAN = [
  "# Unitconv",
  "",
  "## Milestone 1: units",
  "",
  "### Task 5: length",
  "### Task 6: mass",
  "### Task 8: format",
  "### Task 9: the cli's units",
  "",
].join("\n");

interface W {
  workspace: string;
  runsDir: string;
  git: (...args: string[]) => string;
  built: (id: string, task: string, from: string, path: string) => RunRecord;
  write: (r: RunRecord) => RunRecord;
  merge: (id: string, io?: Partial<MergeIo>) => string;
  tip: () => string;
  tasks: () => Promise<string>;
}

function rec(id: string, base: string, extra: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    role: "builder",
    kind: "builder",
    commits: true,
    model: "opus",
    effort: "high",
    milestone: "M1",
    work: "unitconv",
    task: "5",
    base,
    branch: `factory/${id}`,
    clone: `/nonexistent/${id}`,
    startedAt: "2026-12-01T10:00:00.000Z",
    // No runner of this pid, and the record's state is final: the run ended with no session open.
    pid: 99999,
    state: "done",
    fetched: true,
    integrity: [],
    ...extra,
  };
}

function setup(t: TestContext): W {
  const f = factory(t);
  const genv = gitEnv(f.home);
  const { workspace, repo, env } = f;
  const runsDir = join(workspace, "runs");
  mkdirSync(runsDir);
  const integration = join(f.worktreesRoot, PROJECT, "integration");
  let n = 0;
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env: genv }).stdout.trim();
  mkdirSync(join(repo, "docs/plans"), { recursive: true });
  writeFileSync(join(repo, "docs/plans/unitconv.md"), PLAN);
  git("add", "docs/plans/unitconv.md");
  git("commit", "-q", "-m", "the plan");
  mkdirSync(join(workspace, "proposals/unitconv"), { recursive: true });
  writeFileSync(join(workspace, "proposals/unitconv/plan-v1.md"), PLAN);
  writeFileSync(join(workspace, "proposals/unitconv/STATUS.md"), "plan-v1: promoted 0a1b2c3\n");
  git("branch", "work/unitconv", "main");
  mkdirSync(dirname(integration), { recursive: true });
  git("worktree", "add", "-q", integration, "work/unitconv");
  const write: W["write"] = (r) => {
    const dir = join(runsDir, r.id);
    mkdirSync(dir, { recursive: true });
    writeStatus(dir, r);
    if (r.head !== undefined) writeOwnCommits(dir, [r.head]);
    return r;
  };
  const built: W["built"] = (id, task, from, path) => {
    git("checkout", "-q", "-B", `factory/${id}`, from);
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    n += 1;
    writeFileSync(join(repo, path), `${id} ${path} ${n}\n`);
    git("add", "--", path);
    git("commit", "-q", "-m", `${id}: ${path}`);
    const head = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    return write(rec(id, from, { task, head }));
  };
  const merge: W["merge"] = (id, io = {}) =>
    mergeRun({ run: id, workspace }, env, { stdout: () => {}, nonce: () => NONCE, lockWaitMs: 100, ...io });
  const tasks = async (): Promise<string> => {
    const out = sink();
    const err = sink();
    const code = await factoryRun(["--tasks", "unitconv"], { env, cwd: workspace, stdout: out.stream, stderr: err.stream });
    assert.equal(err.text(), "");
    assert.equal(code, 0);
    return out.text();
  };
  return { workspace, runsDir, git, built, write, merge, tip: () => git("rev-parse", "refs/heads/work/unitconv"), tasks };
}

/** The ledger holds no entry: only the empty progress file the workspace starts with. */
function noLedgerEntry(w: W): void {
  assert.deepEqual(readdirSync(join(w.workspace, "ledger")), ["progress.md"]);
  assert.equal(readFileSync(join(w.workspace, "ledger/progress.md"), "utf8"), "# Progress\n");
}

describe("the resume reads records and git, not the ledger (10.1 #5)", () => {
  test("a builder that ended done with no session open is listed ended and unmerged: its review is next, not a second builder", async (t) => {
    const w = setup(t);
    const W0 = w.tip();
    const h5 = w.built("r0057", "5", W0, "src/units/length.ts").head ?? "";
    noLedgerEntry(w);

    const out = await w.tasks();
    assert.equal(
      out,
      [`run r0057 builder T5 M1 done base ${short(W0)} head ${short(h5)} unmerged`, "task 5 ended", "merged:", ""].join("\n"),
    );
    assert.doesNotMatch(out, /^task 5 live$/m);
    assert.doesNotMatch(out, /runner-gone/);
  });

  test("a task merged and recorded with no ledger entry is merged, and the work branch's head is a merge with no suite run at it", async (t) => {
    const w = setup(t);
    const W0 = w.tip();
    const h5 = w.built("r0057", "5", W0, "src/units/length.ts").head ?? "";
    w.merge("r0057");
    const M5 = w.tip();
    noLedgerEntry(w);

    // The head is a merge: its parents are the base and the run's head.
    assert.deepEqual(w.git("rev-list", "--parents", "-n", "1", M5).split(" "), [M5, W0, h5]);
    const out = await w.tasks();
    assert.equal(
      out,
      [`run r0057 builder T5 M1 done base ${short(W0)} head ${short(h5)} merged ${short(M5)}`, "task 5 merged", "merged: 5", ""].join("\n"),
    );
    // No run of task `suite` is based at the head, so its suite run is due.
    assert.doesNotMatch(out, new RegExp(`^run r\\d+ \\S+ suite \\S+ \\S+ base ${short(M5)} `, "m"));
  });

  test("a crash between factory-merge's merge and its record: unrecorded-merge, adopted by factory-merge, then merged", async (t) => {
    const w = setup(t);
    const W0 = w.tip();
    w.built("r0057", "5", W0, "src/units/length.ts");
    assert.throws(
      () => w.merge("r0057", { faultAt: () => { throw new Error("crash at merged"); } }),
      /crash at merged/,
    );
    const M5 = w.tip();
    assert.notEqual(M5, W0);
    noLedgerEntry(w);

    const before = await w.tasks();
    assert.equal(before.split("\n")[0], `unrecorded-merge ${short(M5)} r0057`);
    assert.match(before, /^task 5 in-work$/m);
    assert.match(before, /^merged:$/m);

    assert.match(w.merge("r0057"), /adopted/);
    assert.equal(w.tip(), M5);
    const after = await w.tasks();
    assert.doesNotMatch(after, /unrecorded-merge/);
    assert.match(after, new RegExp(`^run r0057 builder T5 M1 done base ${short(W0)} head [0-9a-f]{7} merged ${short(M5)}$`, "m"));
    assert.match(after, /^task 5 merged$/m);
    assert.match(after, /^merged: 5$/m);
  });

  test("a builder that ended done with no head is head - -, its task ended, never in-work", async (t) => {
    const w = setup(t);
    const W0 = w.tip();
    w.write(rec("r0057", W0, { task: "9", fetched: false }));
    noLedgerEntry(w);

    const out = await w.tasks();
    assert.equal(out, [`run r0057 builder T9 M1 done base ${short(W0)} head - -`, "task 9 ended", "merged:", ""].join("\n"));
    assert.doesNotMatch(out, /in-work|unrecorded-merge/);
  });
});
