import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FactoryError } from "../src/lib/errors.ts";
import { runOk } from "../src/lib/proc.ts";
import { mergeMain, mergeRun } from "../src/merge/cli.ts";
import type { MergeIo } from "../src/merge/cli.ts";
import { graphWork, parsePlanArgs, taskWork, USAGE } from "../src/plan/cli.ts";
import { taskText } from "../src/plan/read.ts";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { listTasks } from "../src/run/tasks.ts";
import { writeOwnCommits } from "../src/work/records.ts";
import { runBin } from "./helpers/cli.ts";
import { factory, PROJECT } from "./helpers/factory.ts";
import { gitEnv, tempDir } from "./helpers/tmp.ts";

/*
 * `factory-plan graph --work <slug>` and `task --work <slug> <n> --out <file>` (spec 5.4, 6.4, 10.1
 * #7, S39, R130): each test a temporary workspace and product repo with an integration worktree on
 * `work/unitconv`, run records and own-commits files written as the runner writes them, and merges
 * made by `mergeRun` with a fixed nonce. Both forms run from the workspace, with no `--workspace`.
 */

const NONCE = "0123456789abcdef0123456789abcdef";
const short = (sha: string): string => sha.slice(0, 7);

/** A synthetic task in the architect's template form. */
interface T {
  n: number;
  files: string[];
  consumes?: string[];
  produces?: string[];
  depends: string;
  alone?: string;
}

function taskBody(t: T): string[] {
  const names = (list: string[] | undefined) => (list === undefined || list.length === 0 ? "none" : list.map((x) => `\`${x}\``).join(", "));
  const out = [`### Task ${t.n}: T${t.n}`, "", "**Files:**", ...t.files.map((f) => `- Modify: \`${f}\``), ""];
  out.push("**Interfaces:**", `- Consumes: ${names(t.consumes)}`, `- Produces: ${names(t.produces)}`, "");
  out.push(`**Depends on:** ${t.depends}`, "");
  if (t.alone !== undefined) out.push(`**Alone:** ${t.alone}`, "");
  out.push("- [ ] **Step 1: Do it.**", "");
  return out;
}

const plain = (n: number): T => ({ n, files: [`src/t${n}.ts`], depends: "none" });

/** Spec 5.4's synthetic unit-conversion plan. */
const PLAN = [
  "# Unitconv",
  "",
  "## Milestone 1: the base",
  "",
  ...[1, 2, 3, 4].flatMap((n) => taskBody(plain(n))),
  "## Milestone 2: units",
  "",
  ...[
    { n: 5, files: ["src/units/length.ts", "test/length.test.ts"], produces: ["toMetres"], depends: "Task 2" },
    { n: 6, files: ["src/units/mass.ts", "test/mass.test.ts"], produces: ["toGrams"], depends: "Task 2" },
    { n: 7, files: ["src/cli.ts", "test/cli.test.ts"], consumes: ["toMetres"], depends: "Task 5" },
    { n: 8, files: ["src/format.ts", "./package.json"], produces: ["formatQuantity"], depends: "none" },
    {
      n: 9,
      files: ["src/cli.ts", "test/cli.test.ts", "./README.md"],
      consumes: ["toGrams", "formatQuantity"],
      depends: "Task 6 and Task 8",
      alone: "it changes how the CLI parses untrusted input",
    },
  ].flatMap(taskBody),
].join("\n");

const PLAN_LINE = "plan proposals/unitconv/plan-v2.md, promoted 1f2e3d4, the same on work/unitconv";

/** Spec 5.4's example lines for Milestone 2, Tasks 1 to 4 merged. */
const MILESTONE_2 = [
  "milestone 2: tasks 5 6 7 8 9",
  "edge 5 7 stated, consumes toMetres",
  "edge 6 9 stated, consumes toGrams",
  "edge 7 9 file src/cli.ts, file test/cli.test.ts, unstated",
  "edge 8 9 stated, consumes formatQuantity",
  "barrier 9 alone",
];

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
  /** Milestone 1's four tasks, built and merged one at a time, as r0051 to r0054. */
  mergeM1: () => void;
  /** `graphWork`, run from the workspace. */
  graph: (slug?: string, env?: NodeJS.ProcessEnv) => string;
  /** `taskWork`, run from the workspace. */
  task: (n: number, out: string, slug?: string, env?: NodeJS.ProcessEnv) => void;
  /** `listTasks`' `merged:` line. */
  listedMerged: () => string;
  /** `bin/factory-plan` run as a child process in the workspace. */
  bin: (args: string[], env?: NodeJS.ProcessEnv) => { status: number | null; stdout: string; stderr: string };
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

/** Runs `f` with the process in `dir`, as the tool runs from the workspace (R130). */
function inDir<R>(dir: string, f: () => R): R {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return f();
  } finally {
    process.chdir(before);
  }
}

function setup(t: TestContext, o: { lines?: string[]; planDir?: string; status?: string } = {}): W {
  const f = factory(t, {}, { lines: o.lines ?? [] });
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
  const planDir = o.planDir ?? "docs/plans";
  mkdirSync(join(repo, planDir), { recursive: true });
  writeFileSync(join(repo, planDir, "unitconv.md"), PLAN);
  git("add", "--", `${planDir}/unitconv.md`);
  git("commit", "-q", "-m", "the plan");
  mkdirSync(join(workspace, "proposals/unitconv"), { recursive: true });
  writeFileSync(join(workspace, "proposals/unitconv/plan-v2.md"), PLAN);
  writeFileSync(join(workspace, "proposals/unitconv/STATUS.md"), o.status ?? "plan-v1: promoted 0a1b2c3\nplan-v2: promoted 1f2e3d4\n");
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
  const tip = (): string => git("rev-parse", "refs/heads/work/unitconv");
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
    tip,
    mergeM1: () => {
      for (const task of ["1", "2", "3", "4"]) {
        built(`r005${task}`, task, tip(), `src/t${task}.ts`, { milestone: "M1" });
        merge(`r005${task}`);
      }
    },
    graph: (slug = "unitconv", e = env) => inDir(workspace, () => graphWork(slug, e)),
    task: (k, out, slug = "unitconv", e = env) => inDir(workspace, () => taskWork(slug, k, out, e)),
    listedMerged: () => listTasks({ tasks: "unitconv", workspace }, env).split("\n").find((l) => l.startsWith("merged:")) ?? "",
    bin: (args, e = env) => runBin("factory-plan", args, { cwd: workspace, env: e }),
  };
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

function refusal(f: () => unknown, code: string, exitCode = 65): FactoryError {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, code, e.message);
    assert.equal(e.exitCode, exitCode);
    return e;
  }
  assert.fail(`expected ${code}`);
}

const lines = (...l: string[]): string => l.map((x) => `${x}\n`).join("");
const BRIEF = "briefs/M2-T5-task.md";

describe("the arguments", () => {
  test("graph --work <slug> and task --work <slug> <n> --out <file>; the usage names all five forms", () => {
    assert.equal(
      USAGE,
      "usage: factory-plan check <plan> | task <plan> <n> --out <file> | task --work <slug> <n> --out <file> | graph <plan> | graph --work <slug>",
    );
    assert.deepEqual(parsePlanArgs(["graph", "--work", "unitconv"]), { command: "graph", work: "unitconv" });
    assert.deepEqual(parsePlanArgs(["graph", "--work=unitconv"]), { command: "graph", work: "unitconv" });
    assert.deepEqual(parsePlanArgs(["task", "--work", "unitconv", "5", "--out", BRIEF]), { command: "task", work: "unitconv", n: 5, out: BRIEF });
    assert.deepEqual(parsePlanArgs(["graph", "plan.md"]), { command: "graph", plan: "plan.md" });
    for (const argv of [
      ["graph", "--work"],
      ["graph", "--work", ""],
      ["graph", "--work", "unitconv", "plan.md"],
      ["graph", "--work", "unitconv", "--out", BRIEF],
      ["check", "--work", "unitconv"],
      ["task", "--work", "unitconv", "5"],
      ["task", "--work", "unitconv", "five", "--out", BRIEF],
      ["task", "--work", "unitconv", "5", "6", "--out", BRIEF],
      ["graph", "--work", "unitconv", "--workspace", "ws"],
      // A slug WORK_SLUG refuses, at parse time.
      ["graph", "--work", "Unitconv"],
      ["graph", "--work", "../x"],
      ["graph", "--work", "-x"],
      ["task", "--work", "a/b", "5", "--out", BRIEF],
    ]) {
      assert.throws(() => parsePlanArgs(argv), (e: unknown) => e instanceof FactoryError && e.exitCode === 64, argv.join(" "));
    }
  });

  test("a slug WORK_SLUG refuses is 64 and reaches no git, from the CLI and from each function", (t) => {
    const w = setup(t);
    const spy = loggingGit(t);
    const e = { ...w.env, PATH: spy.path };
    for (const args of [["graph", "--work", "Unitconv"], ["graph", "--work", "../x"], ["task", "--work", "unrecorded/x", "5", "--out", BRIEF]]) {
      const r = w.bin(args, e);
      assert.equal(r.status, 64, r.stderr);
      assert.equal(r.stdout, "");
      assert.ok(r.stderr.includes(`${USAGE}\n`), r.stderr);
    }
    refusal(() => w.graph("Unitconv", e), "usage", 64);
    refusal(() => w.task(5, BRIEF, "../x", e), "usage", 64);
    assert.equal(spy.calls(), "");
    assert.equal(existsSync(join(w.workspace, BRIEF)), false);
    // The spy's positive control: a graph --work that passes reaches git through it.
    w.graph("unitconv", e);
    assert.notEqual(spy.calls(), "");
  });
});

describe("graph --work", () => {
  test("prints the plan line, merged:, then the first open milestone's edges, barriers and waves (spec 5.4's example)", (t) => {
    const w = setup(t);
    w.mergeM1();
    const expected = lines(PLAN_LINE, "merged: 1 2 3 4", ...MILESTONE_2, "wave 1: 5 6 8", "wave 2: 7", "wave 3: 9");
    assert.equal(w.graph(), expected);
    // The CLI prints the same, exit 0.
    const r = w.bin(["graph", "--work", "unitconv"]);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0);
    assert.equal(r.stdout, expected);
  });

  test("with nothing merged, Milestone 1 is the open one, and nothing of Milestone 2 is printed", (t) => {
    const w = setup(t);
    assert.equal(w.graph(), lines(PLAN_LINE, "merged:", "milestone 1: tasks 1 2 3 4", "wave 1: 1 2 3 4"));
  });

  test("reads parallel.shared-files from the project's settings and a non-default promote.plan-dir", (t) => {
    const w = setup(t, { lines: ["promote.plan-dir: docs/approved", "parallel.shared-files: src/units/"], planDir: "docs/approved" });
    w.mergeM1();
    assert.equal(
      w.graph(),
      lines(
        PLAN_LINE,
        "merged: 1 2 3 4",
        "milestone 2: tasks 5 6 7 8 9",
        "edge 5 6 shared src/units/, unstated",
        ...MILESTONE_2.slice(1),
        "wave 1: 5 8",
        "wave 2: 6 7",
        "wave 3: 9",
      ),
    );
    // The copy is read at promote.plan-dir: a change there is plan-drift, naming that folder.
    const head = w.built("r0060", "8", w.tip(), "docs/approved/unitconv.md", {}, `${PLAN}### Task 10: smuggled\n`).head ?? "";
    w.ig("merge", "-q", "--ff-only", head);
    const e = refusal(() => w.graph(), "plan-drift");
    assert.equal(
      e.message,
      `work/unitconv:docs/approved/unitconv.md differs from proposals/unitconv/plan-v2.md (promoted 1f2e3d4); last changed in ${short(head)}`,
    );
  });

  test("with no open milestone, only the dropped lines follow merged:", (t) => {
    const w = setup(t);
    w.mergeM1();
    for (const n of [5, 6, 7, 8, 9]) {
      w.write(rec(`r00${60 + n}`, w.tip(), { task: String(n), state: "failed", handled: "dropped", fetched: false }));
    }
    assert.equal(w.graph(), lines(PLAN_LINE, "merged: 1 2 3 4", "dropped 5", "dropped 6", "dropped 7", "dropped 8", "dropped 9"));
  });

  test("a builder that recorded no head keeps its task in its wave", (t) => {
    const w = setup(t);
    w.mergeM1();
    w.write(rec("r0057", w.tip(), { task: "5", fetched: false }));
    assert.equal(w.graph(), lines(PLAN_LINE, "merged: 1 2 3 4", ...MILESTONE_2, "wave 1: 5 6 8", "wave 2: 7", "wave 3: 9"));
  });

  test("a merged task leaves the waves; moving work/<slug> back past its merge puts it back", (t) => {
    const w = setup(t);
    w.mergeM1();
    const before = w.tip();
    w.built("r0057", "5", before, "src/units/length.ts");
    w.merge("r0057");
    assert.equal(
      w.graph(),
      lines(
        PLAN_LINE,
        "merged: 1 2 3 4 5",
        "milestone 2: tasks 6 7 8 9",
        ...MILESTONE_2.slice(2),
        "wave 1: 6 7 8",
        "wave 2: 9",
      ),
    );
    w.ig("reset", "-q", "--hard", before);
    assert.equal(w.graph(), lines(PLAN_LINE, "merged: 1 2 3 4", ...MILESTONE_2, "wave 1: 5 6 8", "wave 2: 7", "wave 3: 9"));
  });

  test("a dropped task and its dependents leave the waves, with dropped and held lines", (t) => {
    const w = setup(t);
    w.mergeM1();
    w.write(rec("r0057", w.tip(), { task: "5", state: "failed", handled: "dropped", fetched: false }));
    assert.equal(
      w.graph(),
      lines(
        PLAN_LINE,
        "merged: 1 2 3 4",
        "milestone 2: tasks 5 6 7 8 9",
        "dropped 5",
        "held 7 waits-for 5",
        "held 9 waits-for 5",
        ...MILESTONE_2.slice(1),
        "wave 1: 6 8",
      ),
    );
  });

  test("a task of an earlier milestone that is dropped holds its dependents as unmerged-dependency", (t) => {
    const w = setup(t);
    for (const task of ["1", "3", "4"]) {
      w.built(`r005${task}`, task, w.tip(), `src/t${task}.ts`, { milestone: "M1" });
      w.merge(`r005${task}`);
    }
    w.write(rec("r0052", w.tip(), { task: "2", milestone: "M1", state: "failed", handled: "dropped", fetched: false }));
    const out = w.graph();
    assert.match(out, /^merged: 1 3 4\nmilestone 2: tasks 5 6 7 8 9\ndropped 2\nheld 5 unmerged-dependency 2\nheld 6 unmerged-dependency 2\n/m);
    assert.match(out, /^barrier 5 unmerged-dependency 2$/m);
    assert.doesNotMatch(out, /^wave /m);
  });

  test("reads the approved copy, never the work branch's: a builder commit that changes it is plan-drift naming that commit", (t) => {
    const w = setup(t);
    w.mergeM1();
    const head = w.built("r0057", "5", w.tip(), "docs/plans/unitconv.md", {}, `${PLAN}### Task 10: smuggled\n`).head ?? "";
    w.ig("merge", "-q", "--ff-only", head);
    const e = refusal(() => w.graph(), "plan-drift");
    assert.equal(
      e.message,
      `work/unitconv:docs/plans/unitconv.md differs from proposals/unitconv/plan-v2.md (promoted 1f2e3d4); last changed in ${short(head)}`,
    );
    const r = w.bin(["graph", "--work", "unitconv"]);
    assert.equal(r.status, 65);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, `factory-plan: plan-drift: ${e.message}\n`);
  });

  test("no promote line, or no STATUS.md, is plan-unpromoted", (t) => {
    const w = setup(t, { status: "plan-v1: approved\n" });
    refusal(() => w.graph(), "plan-unpromoted");
    rmSync(join(w.workspace, "proposals/unitconv/STATUS.md"));
    refusal(() => w.graph(), "plan-unpromoted");
    const r = w.bin(["graph", "--work", "unitconv"]);
    assert.equal(r.status, 65);
    assert.match(r.stderr, /^factory-plan: plan-unpromoted: /);
  });

  test("an unrecorded-merge on the work branch is refused, 65, with nothing printed", (t) => {
    const w = setup(t);
    w.mergeM1();
    w.built("r0057", "5", w.tip(), "src/units/length.ts");
    w.ig("merge", "-q", "--no-ff", "-m", "a raw merge", "factory/r0057");
    const raw = w.tip();
    const e = refusal(() => w.graph(), "unrecorded-merge");
    assert.equal(
      e.message,
      `${short(raw)} on work/unitconv merged r0057's head (T5) with no record; factory-merge r0057 adopts it if it passes, else ask the owner`,
    );
    const r = w.bin(["graph", "--work", "unitconv"]);
    assert.equal(r.status, 65);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, `factory-plan: unrecorded-merge: ${e.message}\n`);
  });

  test("a merge no run's record names, and more after it, is worded as factory-merge words it", (t) => {
    const w = setup(t);
    w.mergeM1();
    w.built("r0057", "5", w.tip(), "src/units/length.ts");
    const raws: string[] = [];
    for (const path of ["src/side1.ts", "src/side2.ts"]) {
      const side = w.commit(`side/${raws.length}`, path, w.tip());
      w.ig("merge", "-q", "--no-ff", "-m", "a raw merge", side);
      raws.push(w.tip());
    }
    const e = refusal(() => w.graph(), "unrecorded-merge");
    assert.equal(e.message, `${short(raws[1] ?? "")} on work/unitconv is a merge no run's record names; ask the owner (and 1 more)`);
    assert.equal(refusal(() => w.merge("r0057"), "unrecorded-merge").message, e.message);
  });

  test("a fast-forward onto a run's own commit is unrecorded-merge naming the run", (t) => {
    const w = setup(t);
    w.mergeM1();
    const head = w.built("r0057", "5", w.tip(), "src/units/length.ts").head ?? "";
    w.ig("merge", "-q", "--ff-only", head);
    const e = refusal(() => w.graph(), "unrecorded-merge");
    assert.equal(e.message, `${short(head)} on work/unitconv is an own commit of r0057 (T5) with no record; ask the owner`);
  });

  test("a broken repo is ancestry-unknown", (t) => {
    const w = setup(t);
    w.built("r0057", "5", w.tip(), "src/units/length.ts");
    rmSync(join(w.repo, ".git", "HEAD"));
    refusal(() => w.graph(), "ancestry-unknown");
  });

  test("the workspace's checks run before any git: an unregistered workspace", (t) => {
    const w = setup(t);
    const spy = loggingGit(t);
    writeFileSync(join(w.env.HOME ?? "", ".config/software-factory/workspaces"), "", { mode: 0o600 });
    const e = { ...w.env, PATH: spy.path };
    refusal(() => w.graph("unitconv", e), "workspace-unregistered");
    const r = w.bin(["graph", "--work", "unitconv"], e);
    assert.equal(r.status, 65);
    assert.match(r.stderr, /^factory-plan: workspace-unregistered: /);
    assert.equal(spy.calls(), "");
  });
});

describe("task --work", () => {
  test("writes Task 5's text from the approved copy, byte for byte as taskText gives it", (t) => {
    const w = setup(t);
    w.mergeM1();
    w.task(5, BRIEF);
    const approved = readFileSync(join(w.workspace, "proposals/unitconv/plan-v2.md"), "utf8");
    assert.equal(readFileSync(join(w.workspace, BRIEF), "utf8"), taskText(approved, 5));
    rmSync(join(w.workspace, BRIEF));
    const r = w.bin(["task", "--work", "unitconv", "5", "--out", BRIEF]);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0);
    const text = taskText(approved, 5);
    assert.equal(r.stdout, `task 5: ${text.split("\n").length - 1} lines\n`);
    assert.equal(readFileSync(join(w.workspace, BRIEF), "utf8"), text);
  });

  test("refuses as graph --work does, writing nothing: plan-drift, plan-unpromoted, unrecorded-merge", (t) => {
    const w = setup(t);
    w.mergeM1();
    const head = w.built("r0057", "5", w.tip(), "docs/plans/unitconv.md", {}, `${PLAN}### Task 10: smuggled\n`).head ?? "";
    w.ig("merge", "-q", "--ff-only", head);
    const e = refusal(() => w.task(5, BRIEF), "plan-drift");
    assert.match(e.message, new RegExp(`last changed in ${short(head)}$`));
    const r = w.bin(["task", "--work", "unitconv", "5", "--out", BRIEF]);
    assert.equal(r.status, 65);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^factory-plan: plan-drift: /);
    assert.equal(existsSync(join(w.workspace, BRIEF)), false);

    // Back to the merges, then a raw merge: unrecorded-merge.
    w.ig("reset", "-q", "--hard", `${head}~1`);
    w.built("r0058", "6", w.tip(), "src/units/mass.ts");
    w.ig("merge", "-q", "--no-ff", "-m", "a raw merge", "factory/r0058");
    refusal(() => w.task(5, BRIEF), "unrecorded-merge");
    assert.equal(existsSync(join(w.workspace, BRIEF)), false);

    writeFileSync(join(w.workspace, "proposals/unitconv/STATUS.md"), "plan-v2: approved\n");
    refusal(() => w.task(5, BRIEF), "plan-unpromoted");
    assert.equal(existsSync(join(w.workspace, BRIEF)), false);
  });

  test("a broken repo is ancestry-unknown, with no file written", (t) => {
    const w = setup(t);
    w.built("r0057", "5", w.tip(), "src/units/length.ts");
    rmSync(join(w.repo, ".git", "HEAD"));
    refusal(() => w.task(5, BRIEF), "ancestry-unknown");
    assert.equal(existsSync(join(w.workspace, BRIEF)), false);
  });

  test("a task the approved copy lacks is refused as task <plan> refuses it", (t) => {
    const w = setup(t);
    refusal(() => w.task(10, BRIEF), "task-missing");
    const r = w.bin(["task", "--work", "unitconv", "10", "--out", BRIEF]);
    assert.equal(r.status, 65, r.stderr);
    assert.match(r.stderr, /^factory-plan: task-missing: /);
    assert.equal(existsSync(join(w.workspace, BRIEF)), false);
  });

  test("--out is confined as task <plan>'s is, checked before any git", (t) => {
    const w = setup(t);
    const spy = loggingGit(t);
    const e = { ...w.env, PATH: spy.path };
    for (const out of ["../x.md", "task.md", "ledger/x.md", join(w.repo, "x.md")]) {
      refusal(() => w.task(5, out, "unitconv", e), "out-outside");
      const r = w.bin(["task", "--work", "unitconv", "5", "--out", out], e);
      assert.equal(r.status, 65, out);
      assert.match(r.stderr, /^factory-plan: out-outside: /, out);
    }
    assert.equal(spy.calls(), "");
  });

  test("--out naming a symlink or a file with a second link in briefs/ is out-outside, with nothing written through it (code M11)", (t) => {
    const w = setup(t);
    w.mergeM1();
    const outside = tempDir(t);
    writeFileSync(join(outside, "target.md"), "kept\n");
    const briefs = join(w.workspace, "briefs");
    mkdirSync(briefs, { recursive: true });
    symlinkSync(join(outside, "target.md"), join(briefs, "link.md"));
    writeFileSync(join(briefs, "once.md"), "kept\n");
    linkSync(join(briefs, "once.md"), join(briefs, "twice.md"));
    const cases: [string, string][] = [
      ["briefs/link.md", "--out must not name a symlink"],
      ["briefs/twice.md", "--out must name a new file or a regular file with one link"],
    ];
    for (const [out, why] of cases) {
      assert.equal(refusal(() => w.task(5, out), "out-outside").message, why, out);
      const r = w.bin(["task", "--work", "unitconv", "5", "--out", out]);
      assert.equal(r.status, 65, out);
      assert.equal(r.stderr, `factory-plan: out-outside: ${why}\n`, out);
    }
    assert.equal(readFileSync(join(outside, "target.md"), "utf8"), "kept\n");
    assert.equal(readFileSync(join(briefs, "once.md"), "utf8"), "kept\n");
  });
});

describe("graph --work and --tasks agree (10.1 #4, A's M8)", () => {
  test("after a merge, already merged, a crash before the record, an adoption, a refusal and a --main bring-in; and a move back", (t) => {
    const w = setup(t);
    const mergedLine = (): string => w.graph().split("\n").find((l) => l.startsWith("merged:")) ?? "";
    const agree = (expected: string): void => {
      assert.equal(mergedLine(), expected);
      assert.equal(w.listedMerged(), expected);
    };
    const main = w.tip();

    // A merge, then the same merge again: already merged.
    w.built("r0051", "1", main, "src/t1.ts", { milestone: "M1" });
    w.merge("r0051");
    const M1 = w.tip();
    agree("merged: 1");
    assert.match(w.merge("r0051"), /already merged/);
    agree("merged: 1");

    // A crash between the merge and its record: graph --work refuses it, and --tasks counts it unmerged.
    const h2 = w.built("r0052", "2", M1, "src/t2.ts", { milestone: "M1" }).head ?? "";
    assert.throws(() => w.merge("r0052", { faultAt: () => { throw new Error("crash at merged"); } }), /crash at merged/);
    refusal(() => w.graph(), "unrecorded-merge");
    assert.equal(w.listedMerged(), "merged: 1");
    // An adoption.
    assert.match(w.merge("r0052"), /adopted/);
    agree("merged: 1 2");

    // A refusal: a sibling's head as a base merges nothing.
    w.built("r0053", "3", h2, "src/t3.ts", { milestone: "M1" });
    assert.throws(() => w.merge("r0053"), /sibling-ancestor|based on/);
    agree("merged: 1 2");

    // The main branch brought in.
    w.commit("main", "upstream.ts");
    assert.match(mergeMain({ main: "unitconv", workspace: w.workspace }, w.env, { stdout: () => {}, nonce: () => NONCE, lockWaitMs: 100 }), /brought into/);
    agree("merged: 1 2");

    // The owner moves work/unitconv back past r0052's merge: task 2 is unmerged in both.
    w.ig("reset", "-q", "--hard", M1);
    agree("merged: 1");
  });
});
