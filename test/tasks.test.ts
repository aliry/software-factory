import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runOk } from "../src/lib/proc.ts";
import { mergeMain, mergeRun } from "../src/merge/cli.ts";
import type { MergeIo } from "../src/merge/cli.ts";
import { parseFactoryRunArgs, parseTasksArgs } from "../src/run/args.ts";
import { factoryRun } from "../src/run/main.ts";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { listTasks, runLine } from "../src/run/tasks.ts";
import { writeOwnCommits } from "../src/work/records.ts";
import { factory, PROJECT, sink } from "./helpers/factory.ts";
import { gitEnv, tempDir } from "./helpers/tmp.ts";

/*
 * `factory-run --tasks <slug>` (spec 6.4 `--tasks`, 7.7, call 26): each test a temporary workspace
 * and product repo with an integration worktree on `work/unitconv`, run records and own-commits files
 * written as the runner writes them, and merges made by `mergeRun` with a fixed nonce.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NONCE = "0123456789abcdef0123456789abcdef";
const PRUNED = "0123456789abcdef0123456789abcdef01234567";
const short = (sha: string): string => sha.slice(0, 7);

const PLAN = [
  "# Unitconv",
  "",
  "## Milestone 1: the base",
  "",
  "### Task 1: one",
  "### Task 2: two",
  "### Task 3: three",
  "### Task 4: four",
  "",
  "## Milestone 2: units",
  "",
  "### Task 5: length",
  "### Task 6: mass",
  "### Task 7: the cli",
  "### Task 8: format",
  "### Task 9: the cli's units",
  "",
].join("\n");

interface W {
  workspace: string;
  repo: string;
  integration: string;
  runsDir: string;
  env: NodeJS.ProcessEnv;
  git: (...args: string[]) => string;
  ig: (...args: string[]) => string;
  commit: (branch: string, path: string, from?: string, text?: string) => string;
  write: (r: RunRecord, own?: readonly string[]) => RunRecord;
  built: (id: string, task: string | undefined, from: string, path: string, extra?: Partial<RunRecord>, text?: string) => RunRecord;
  merge: (id: string, io?: Partial<MergeIo>) => string;
  tip: () => string;
  tasks: (argv?: string[], env?: NodeJS.ProcessEnv) => Promise<{ code: number; stdout: string; stderr: string }>;
}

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

/** A task reviewer's record: it commits nothing, so it has no head. */
const reviewer = (id: string, base: string, task: string): RunRecord =>
  rec(id, base, { role: "task-reviewer", kind: "reviewer", commits: false, task, fetched: false });

function setup(t: TestContext, o: { plan?: boolean } = {}): W {
  const f = factory(t);
  const genv = gitEnv(f.home);
  const { workspace, repo, env } = f;
  const runsDir = join(workspace, "runs");
  mkdirSync(runsDir);
  const integration = join(f.worktreesRoot, PROJECT, "integration");
  let n = 0;
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env: genv }).stdout.trim();
  const ig = (...args: string[]): string => runOk("git", ["-C", integration, ...args], { env: genv }).stdout.trim();
  const commit: W["commit"] = (branch, path, from, text) => {
    git("checkout", "-q", ...(from === undefined ? [branch] : ["-B", branch, from]));
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    n += 1;
    writeFileSync(join(repo, path), text ?? `${branch} ${path} ${n}\n`);
    git("add", "--", path);
    git("commit", "-q", "-m", `${branch}: ${path} (${n})`);
    const sha = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    return sha;
  };
  if (o.plan !== false) {
    mkdirSync(join(repo, "docs/plans"), { recursive: true });
    writeFileSync(join(repo, "docs/plans/unitconv.md"), PLAN);
    git("add", "docs/plans/unitconv.md");
    git("commit", "-q", "-m", "the plan");
    mkdirSync(join(workspace, "proposals/unitconv"), { recursive: true });
    writeFileSync(join(workspace, "proposals/unitconv/plan-v2.md"), PLAN);
    writeFileSync(join(workspace, "proposals/unitconv/STATUS.md"), "plan-v1: promoted 0a1b2c3\nplan-v2: promoted 1f2e3d4\n");
  }
  git("branch", "work/unitconv", "main");
  mkdirSync(dirname(integration), { recursive: true });
  git("worktree", "add", "-q", integration, "work/unitconv");
  const write: W["write"] = (r, own) => {
    const dir = join(runsDir, r.id);
    mkdirSync(dir, { recursive: true });
    writeStatus(dir, r);
    if (own !== undefined) writeOwnCommits(dir, own);
    return r;
  };
  const built: W["built"] = (id, task, from, path, extra = {}, text) => {
    const head = commit(`factory/${id}`, path, from, text);
    return write(rec(id, from, { task, head, ...extra }), [head]);
  };
  const merge: W["merge"] = (id, io = {}) =>
    mergeRun({ run: id, workspace }, env, { stdout: () => {}, nonce: () => NONCE, lockWaitMs: 100, ...io });
  const tasks: W["tasks"] = async (argv = ["--tasks", "unitconv"], e = env) => {
    const out = sink();
    const err = sink();
    const code = await factoryRun(argv, { env: e, cwd: workspace, stdout: out.stream, stderr: err.stream });
    return { code, stdout: out.text(), stderr: err.text() };
  };
  return {
    workspace,
    repo,
    integration,
    runsDir,
    env,
    git,
    ig,
    commit,
    write,
    built,
    merge,
    tip: () => git("rev-parse", "refs/heads/work/unitconv"),
    tasks,
  };
}

/** The stdout of a `--tasks` that must succeed. */
async function listed(w: W): Promise<string> {
  const r = await w.tasks();
  assert.equal(r.stderr, "");
  assert.equal(r.code, 0);
  return r.stdout;
}

/** A stand-in `git` first on PATH that logs each call's arguments, then runs the real git. */
function loggingGit(t: TestContext): { path: string; calls: () => string } {
  const real = runOk("/bin/sh", ["-c", "command -v git"]).stdout.trim();
  const dir = tempDir(t);
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  const script = join(dir, "git");
  writeFileSync(script, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(script, 0o755);
  return { path: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}`, calls: () => readFileSync(log, "utf8") };
}

describe("--tasks' arguments", () => {
  test("a slug and --workspace; parseFactoryRunArgs dispatches on --tasks", () => {
    assert.deepEqual(parseTasksArgs(["--tasks", "unitconv"], "/w"), { tasks: "unitconv", workspace: "/w" });
    assert.deepEqual(parseTasksArgs(["--tasks=unitconv", "--workspace", "ws"], "/w"), { tasks: "unitconv", workspace: "/w/ws" });
    assert.deepEqual(parseFactoryRunArgs(["--tasks", "unitconv"], "/w"), { tasks: "unitconv", workspace: "/w" });
    for (const argv of [["--tasks"], ["--tasks", "Unit"], ["--tasks", "unrecorded"], ["--tasks", "a/b"], ["--tasks", "x", "y"], ["--tasks", "x", "--keep"]]) {
      assert.throws(() => parseTasksArgs(argv, "/w"), (e: unknown) => (e as { exitCode?: number }).exitCode === 64, argv.join(" "));
    }
  });

  test("a slug WORK_SLUG refuses is a usage error (64) that reaches no git", async (t) => {
    const w = setup(t);
    const spy = loggingGit(t);
    for (const slug of ["Unitconv", "../x", "-x", "unrecorded"]) {
      const r = await w.tasks(["--tasks", slug], { ...w.env, PATH: spy.path });
      assert.equal(r.code, 64, slug);
      assert.equal(r.stdout, "");
      assert.match(r.stderr, /usage: factory-run --tasks <slug> \[--workspace <dir>\]/);
    }
    assert.equal(spy.calls(), "");
  });
});

describe("--tasks' listing", () => {
  test("6.4's Milestone 2 example, byte for byte", async (t) => {
    const w = setup(t);
    // Milestone 1's tasks, merged one at a time.
    for (const [i, task] of ["1", "2", "3", "4"].entries()) {
      w.built(`r005${i}`, task, w.tip(), `src/m1/${task}.ts`, { milestone: "M1" });
      w.merge(`r005${i}`);
    }
    const W0 = w.tip();
    const h5 = w.built("r0057", "5", W0, "src/units/length.ts").head ?? "";
    const h6 = w.built("r0058", "6", W0, "src/units/mass.ts").head ?? "";
    w.write(reviewer("r0059", h5, "5"));
    const h8 = w.built("r0060", "8", W0, "src/format.ts").head ?? "";
    w.write(reviewer("r0061", h6, "6"));
    w.merge("r0057");
    const M5 = w.tip();
    w.merge("r0058");
    const M6 = w.tip();
    w.write(rec("r0062", M5, { task: "suite", fetched: false }));
    w.write(rec("r0063", M6, { task: "suite", fetched: false }));
    w.write(rec("r0064", M6, { task: "8", state: "running", pid: process.pid, startedAt: new Date().toISOString(), fetched: false }));

    const spec = [
      "run r0057 builder T5 M2 done base 9f8e7d6 head 3a4b5c6 merged 4b5c6d7",
      "run r0058 builder T6 M2 done base 9f8e7d6 head 1a2b3c4 merged 5d6e7f8",
      "run r0059 task-reviewer T5 M2 done base 3a4b5c6 head - -",
      "run r0060 builder T8 M2 done base 9f8e7d6 head 7d8e9f0 unmerged",
      "run r0061 task-reviewer T6 M2 done base 1a2b3c4 head - -",
      "run r0062 builder suite M2 done base 4b5c6d7 head - -",
      "run r0063 builder suite M2 done base 5d6e7f8 head - -",
      "run r0064 builder T8 M2 running base 5d6e7f8 head - -",
      "task 5 merged",
      "task 6 merged",
      "task 8 live",
      "merged: 1 2 3 4 5 6",
    ].join("\n");
    const real: Record<string, string> = { "9f8e7d6": W0, "3a4b5c6": h5, "4b5c6d7": M5, "1a2b3c4": h6, "5d6e7f8": M6, "7d8e9f0": h8 };
    const expected = spec.replace(/\b[0-9a-f]{7}\b/g, (s) => short(real[s] ?? s));

    const out = await listed(w);
    const lines = out.split("\n");
    assert.equal(lines.at(-1), "");
    // Milestone 1's four runs come first, each merged; then the example's run lines, its task lines after M1's.
    assert.equal(lines.slice(0, 4).every((l, i) => new RegExp(`^run r005${i} builder T${i + 1} M1 done base [0-9a-f]{7} head [0-9a-f]{7} merged [0-9a-f]{7}$`).test(l)), true, out);
    assert.deepEqual(lines.slice(12, 16), ["task 1 merged", "task 2 merged", "task 3 merged", "task 4 merged"]);
    assert.equal([...lines.slice(4, 12), ...lines.slice(16, -1)].join("\n"), expected);
  });

  test("a run line's every field", async (t) => {
    const w = setup(t);
    const main = w.tip();
    const fix = w.built("r0057", "F1", main, "fix.ts");
    w.write(rec("r0058", main, { task: "suite", fetched: false }));
    w.write(rec("r0059", main, { task: undefined, milestone: undefined, kind: undefined, commits: undefined, fetched: false }));
    w.write(rec("r0060", main, { task: "6", state: "failed", handled: "replaced-by r0061", fetched: false }));
    w.write(rec("r0061", main, { task: "6", head: PRUNED }), [PRUNED]);
    // A merge git no longer has, of a head it has.
    const h7 = w.built("r0062", "7", main, "seven.ts").head ?? "";
    w.write(rec("r0062", main, { task: "7", head: h7, merged: PRUNED }), [h7]);
    // A head on the work branch with no merge of its own: a fast-forward.
    const h8 = w.built("r0063", "8", main, "eight.ts").head ?? "";
    w.ig("merge", "-q", "--ff-only", h8);
    // A builder with no head: it brought no commit of its own back.
    w.write(rec("r0064", h8, { task: "9", fetched: false }));

    const out = await listed(w);
    assert.equal(
      out,
      [
        `unrecorded-merge ${short(h8)} r0063`,
        `run r0057 builder F1 M2 done base ${short(main)} head ${short(fix.head ?? "")} unmerged`,
        `run r0058 builder suite M2 done base ${short(main)} head - -`,
        `run r0059 builder - - done base ${short(main)} head - -`,
        `run r0060 builder T6 M2 failed replaced-by r0061 base ${short(main)} head - -`,
        `run r0061 builder T6 M2 done base ${short(main)} head ${short(PRUNED)} missing`,
        `run r0062 builder T7 M2 done base ${short(main)} head ${short(h7)} missing`,
        `run r0063 builder T8 M2 done base ${short(main)} head ${short(h8)} in-work`,
        `run r0064 builder T9 M2 done base ${short(h8)} head - -`,
        "task 6 ended",
        "task 7 ended",
        "task 8 in-work",
        "task 9 ended",
        "merged:",
        "",
      ].join("\n"),
    );
    // Never ancestry-unknown for a pruned head or merge.
    assert.doesNotMatch(out, /ancestry-unknown/);
  });

  test("runLine: a running run whose runner is gone says so", () => {
    const r = rec("r0064", PRUNED, { task: "8", state: "running" });
    assert.equal(runLine(r, "-", true), `run r0064 builder T8 M2 running base ${short(PRUNED)} head - -`);
    assert.equal(runLine(r, "-", false), `run r0064 builder T8 M2 running runner-gone base ${short(PRUNED)} head - -`);
    const m = rec("r0057", PRUNED, { head: PRUNED, merged: PRUNED });
    assert.equal(runLine(m, "merged", false), `run r0057 builder T5 M2 done base ${short(PRUNED)} head ${short(PRUNED)} merged ${short(PRUNED)}`);
  });

  test("unrecorded-merge lines come first, exit 0; a dropped task; a task with no run isn't listed", async (t) => {
    const w = setup(t);
    const main = w.tip();
    w.built("r0057", "5", main, "five.ts");
    w.merge("r0057");
    const side = w.commit("side", "side.ts", w.tip());
    w.ig("merge", "-q", "--no-ff", "-m", "a raw merge", side);
    const raw = w.tip();
    w.built("r0058", "6", main, "six.ts");
    w.write(rec("r0059", main, { task: "6", state: "failed", handled: "dropped", fetched: false }));
    const out = await listed(w);
    const lines = out.split("\n");
    assert.equal(lines[0], `unrecorded-merge ${short(raw)} -`);
    assert.match(lines[1] ?? "", /^run r0057 /);
    assert.deepEqual(lines.slice(-4), ["task 5 merged", "task 6 dropped", "merged: 5", ""]);
    assert.doesNotMatch(out, /^task [1-4789] /m);
  });

  test("small work (no promoted plan) has no task lines", async (t) => {
    const w = setup(t, { plan: false });
    const main = w.tip();
    w.built("r0057", undefined, main, "a.ts", { milestone: undefined });
    w.merge("r0057");
    const out = await listed(w);
    assert.match(out, /^run r0057 builder - - done base [0-9a-f]{7} head [0-9a-f]{7} merged [0-9a-f]{7}\n$/);
  });

  test("a builder commit that changes the work branch's plan copy: plan-drift before the run lines, the approved copy's tasks, exit 0", async (t) => {
    const w = setup(t);
    const main = w.tip();
    w.built("r0057", "5", main, "five.ts");
    w.merge("r0057");
    const head = w.built("r0058", "6", w.tip(), "docs/plans/unitconv.md", {}, `${PLAN}### Task 10: smuggled\n`).head ?? "";
    w.ig("merge", "-q", "--ff-only", head);
    // A run of the smuggled task: listed as a run, but the approved copy has no task 10.
    w.write(rec("r0059", main, { task: "10", fetched: false }));
    const out = await listed(w);
    const lines = out.split("\n");
    assert.equal(lines[0], `unrecorded-merge ${short(head)} r0058`);
    assert.equal(
      lines[1],
      `plan-drift: work/unitconv:docs/plans/unitconv.md differs from proposals/unitconv/plan-v2.md (promoted 1f2e3d4); last changed in ${short(head)}`,
    );
    assert.match(lines[2] ?? "", /^run r0057 /);
    assert.match(out, /^run r0059 builder T10 M2 done base [0-9a-f]{7} head - -$/m);
    assert.deepEqual(lines.slice(-4), ["task 5 merged", "task 6 in-work", "merged: 5", ""]);
    assert.doesNotMatch(out, /^task 10 /m);
  });
});

describe("--tasks writes nothing", () => {
  /** Every file under the workspace with its bytes, the repo's refs and the integration worktree's state. */
  const snapshot = (w: W): string => {
    const files = readdirSync(w.workspace, { recursive: true, encoding: "utf8" })
      .sort()
      .map((p) => {
        const full = join(w.workspace, p);
        return statSync(full).isFile() ? `${p} ${readFileSync(full).toString("base64")}` : `${p}/`;
      });
    return [...files, w.git("for-each-ref"), w.ig("rev-parse", "HEAD"), w.ig("status", "--porcelain", "--ignored")].join("\n");
  };

  test("runs/, the repo's refs and the integration worktree are the same after a listing", async (t) => {
    const w = setup(t);
    const main = w.tip();
    w.built("r0057", "5", main, "five.ts");
    w.merge("r0057");
    const head = w.built("r0058", "6", w.tip(), "docs/plans/unitconv.md", {}, `${PLAN}### Task 10: smuggled\n`).head ?? "";
    w.ig("merge", "-q", "--ff-only", head);
    w.write(rec("r0059", main, { task: "8", state: "running", pid: process.pid, startedAt: new Date().toISOString(), fetched: false }));
    const before = snapshot(w);
    const out = await listed(w);
    assert.match(out, /^unrecorded-merge /);
    assert.match(out, /^plan-drift: /m);
    assert.equal(snapshot(w), before);
  });

  test("the README's factory-run line says what --tasks does, and no more", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    const line = readme.split("\n").find((l) => l.startsWith("- `factory-run` "));
    assert.ok(line !== undefined, "the README has no factory-run line");
    for (const phrase of [
      "`--tasks <slug>` lists a piece of work's runs and tasks as the run records and git account for them, and writes nothing:",
      "a line per run of the work, in id order, with its task, milestone, state, base, head and whether its head is merged (only a merge `factory-merge` made and recorded counts), `in-work`, `unmerged` or `missing`;",
      "then, for a work with a promoted plan, a line per task of the approved plan that has a run, `merged`, `in-work`, `live`, `dropped` or `ended`, and the merged tasks.",
      "A merge on the work branch the tool didn't make (`unrecorded-merge`) and a work branch whose copy of the plan isn't the approved one (`plan-drift`) are printed before the run lines, and it still exits 0.",
    ]) {
      assert.ok(line.includes(phrase), phrase);
    }
  });
});

describe("--tasks' refusals", () => {
  const nothingElse = (r: { code: number; stdout: string; stderr: string }, code: string): void => {
    assert.equal(r.code, 65, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, new RegExp(`^factory-run: ${code}: [^\\n]*\\n$`));
  };

  test("a broken repo is ancestry-unknown, with nothing else printed", async (t) => {
    const w = setup(t);
    w.built("r0057", "5", w.tip(), "five.ts");
    rmSync(join(w.repo, ".git", "HEAD"));
    nothingElse(await w.tasks(), "ancestry-unknown");
  });

  test("a non-sha head, a merged whose second parent isn't its head, a bad own-commits line: bad-run-record", async (t) => {
    const w = setup(t);
    const main = w.tip();
    w.built("r0057", "5", main, "five.ts");
    w.merge("r0057");
    const M5 = w.tip();
    const h6 = w.built("r0058", "6", main, "six.ts").head ?? "";

    w.write(rec("r0059", main, { task: "7", head: "HEAD" as string }));
    nothingElse(await w.tasks(), "bad-run-record");
    rmSync(join(w.runsDir, "r0059"), { recursive: true });

    w.write(rec("r0058", main, { task: "6", head: h6, merged: M5 }));
    nothingElse(await w.tasks(), "bad-run-record");
    w.write(rec("r0058", main, { task: "6", head: h6 }));

    writeFileSync(join(w.runsDir, "r0058", "own-commits"), `${h6}\n--all\n`);
    nothingElse(await w.tasks(), "bad-run-record");
    w.write(rec("r0058", main, { task: "6", head: h6 }), [h6]);
    assert.equal((await w.tasks()).code, 0);
  });

  test("--leftovers' checks run first: an unregistered workspace is refused before git", async (t) => {
    const w = setup(t);
    const spy = loggingGit(t);
    writeFileSync(join(w.env.HOME ?? "", ".config/software-factory/workspaces"), "", { mode: 0o600 });
    const r = await w.tasks(["--tasks", "unitconv"], { ...w.env, PATH: spy.path });
    nothingElse(r, "workspace-unregistered");
    assert.equal(spy.calls(), "");
  });
});

describe("--tasks after factory-merge (10.1 #4)", () => {
  test("agrees with each merge, adoption, refusal and bring-in, and moving work/<slug> back unmerges", async (t) => {
    const w = setup(t);
    const main = w.tip();
    const merged = async (): Promise<string[]> => {
      const out = await listed(w);
      return out.split("\n").filter((l) => /^(?:task |merged:|unrecorded-merge )/.test(l));
    };

    // A merge, then the same merge again: already merged.
    w.built("r0057", "5", main, "five.ts");
    w.merge("r0057");
    const M5 = w.tip();
    assert.deepEqual(await merged(), ["task 5 merged", "merged: 5"]);
    assert.match(w.merge("r0057"), /already merged/);
    assert.deepEqual(await merged(), ["task 5 merged", "merged: 5"]);

    // A crash between the merge and its record: unrecorded, then adopted.
    const h6 = w.built("r0058", "6", M5, "six.ts").head ?? "";
    assert.throws(() => w.merge("r0058", { faultAt: () => { throw new Error("crash at merged"); } }), /crash at merged/);
    const M6 = w.tip();
    assert.deepEqual(await merged(), [`unrecorded-merge ${short(M6)} r0058`, "task 5 merged", "task 6 in-work", "merged: 5"]);
    assert.match(w.merge("r0058"), /adopted/);
    assert.deepEqual(await merged(), ["task 5 merged", "task 6 merged", "merged: 5 6"]);

    // A refusal: a sibling's head as a base merges nothing.
    w.built("r0059", "7", h6, "seven.ts");
    assert.throws(() => w.merge("r0059"), /sibling-ancestor|based on/);
    assert.deepEqual(await merged(), ["task 5 merged", "task 6 merged", "task 7 ended", "merged: 5 6"]);

    // The main branch brought in: no unrecorded merge.
    w.commit("main", "upstream.ts");
    assert.match(mergeMain({ main: "unitconv", workspace: w.workspace }, w.env, { stdout: () => {}, nonce: () => NONCE, lockWaitMs: 100 }), /brought into/);
    assert.deepEqual(await merged(), ["task 5 merged", "task 6 merged", "task 7 ended", "merged: 5 6"]);

    // The owner moves work/unitconv back past r0058's merge: task 6 is unmerged.
    w.ig("reset", "-q", "--hard", M5);
    const out = await listed(w);
    assert.match(out, /^run r0058 builder T6 M2 done base [0-9a-f]{7} head [0-9a-f]{7} unmerged$/m);
    assert.deepEqual(await merged(), ["task 5 merged", "task 6 ended", "task 7 ended", "merged: 5"]);
  });
});
