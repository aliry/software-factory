import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { run, runOk } from "../src/lib/proc.ts";
import { claudeArgs } from "../src/run/claude.ts";
import { runnerDir } from "../src/run/clone.ts";
import { workerSpawnEnv } from "../src/run/env.ts";
import { factoryRun } from "../src/run/main.ts";
import { runMarker } from "../src/run/profile.ts";
import { composePrompt, parseRoleFile } from "../src/run/roles.ts";
import { readRun } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { runBin } from "./helpers/cli.ts";
import { installFakeClaude, ADDED_BELOW_RUNNER } from "./helpers/fake-claude.ts";
import type { FakeBehavior, FakeRecord } from "./helpers/fake-claude.ts";
import { gitEnv, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The test factory's project, named after this process so its run markers are no other process's. */
const PROJECT = `demo-${process.pid}`;

const BUILDER_ROLE = "---\nname: builder\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou build one task.\n";
const VERIFIER_ROLE = "---\nname: verifier\nkind: reviewer\nclearance: hidden\ncommits: false\n---\n\nYou verify.\n";

interface Factory {
  home: string;
  repo: string;
  workspace: string;
  brief: string;
  /** The environment the runner gets: the test's, a temp HOME, the fake first on PATH, and a secret. */
  env: NodeJS.ProcessEnv;
  git: (...args: string[]) => string;
  /** Where run `id`'s clone goes. */
  clone: (id: string) => string;
  worktreesRoot: string;
}

/**
 * A temp HOME, a product repo (on main, with one commit), and a workspace at
 * `~/factories/demo` holding a minimal `factory.md`, the ledger, a brief, and the test roles
 * `builder` (open, commits) and `verifier` (hidden, no commits). `lines` go in the factory block.
 */
function factory(t: TestContext, b: FakeBehavior = {}, o: { lines?: string[]; repo?: string } = {}): Factory {
  const home = tempHome(t);
  const repo = o.repo ?? tempRepo(t, home);
  const workspace = join(home, "factories/demo");
  mkdirSync(join(workspace, "ledger"), { recursive: true });
  mkdirSync(join(workspace, "roles"));
  mkdirSync(join(workspace, "briefs"));
  const block = [`project: ${PROJECT}`, `repo: ${repo}`, ...(o.lines ?? [])].join("\n");
  writeFileSync(join(workspace, "factory.md"), `# Demo\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
  writeFileSync(join(workspace, "ledger/progress.md"), "# Progress\n");
  writeFileSync(join(workspace, "roles/builder.md"), BUILDER_ROLE);
  writeFileSync(join(workspace, "roles/verifier.md"), VERIFIER_ROLE);
  const brief = join(workspace, "briefs/t1.md");
  writeFileSync(brief, "# Task 1\n\nAdd a synthetic greeting.\n");
  const bin = installFakeClaude(t, b);
  const env = { ...gitEnv(home), PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, SECRET_TOKEN: "synthetic" };
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env: gitEnv(home) }).stdout.trim();
  const worktreesRoot = join(home, ".factory-worktrees");
  const clone = (id: string): string => join(worktreesRoot, PROJECT, id);
  return { home, repo, workspace, brief, env, git, clone, worktreesRoot };
}

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

function sink(): { stream: Writable; text: () => string } {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done): void {
      chunks.push(Buffer.from(chunk));
      done();
    },
  });
  return { stream, text: () => Buffer.concat(chunks).toString("utf8") };
}

/** `factoryRun` in this process, from the workspace, with `role --brief <brief> --base main` and `extra`. */
async function runIn(f: Factory, role: string, extra: string[] = []): Promise<Ran> {
  const out = sink();
  const err = sink();
  const argv = [role, "--brief", f.brief, "--base", "main", ...extra];
  const code = await factoryRun(argv, { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream });
  return { code, stdout: out.text(), stderr: err.text() };
}

const runDir = (f: Factory, id: string): string => join(f.workspace, "runs", id);
const record = (f: Factory, id: string): RunRecord => readRun(runDir(f, id));
const fakeRecord = (f: Factory, id: string): FakeRecord =>
  JSON.parse(readFileSync(join(runDir(f, id), "output/fake-record.json"), "utf8")) as FakeRecord;
const hasRef = (f: Factory, ref: string): boolean =>
  run("git", ["-C", f.repo, "show-ref", "--verify", "--quiet", ref], { env: gitEnv(f.home) }).status === 0;

function lastLine(text: string): string {
  return text.trimEnd().split("\n").at(-1) ?? "";
}

/** Nothing of a run was made: no `runs/`, no clone folder, no branch. */
function assertNothingCreated(f: Factory): void {
  assert.equal(existsSync(join(f.workspace, "runs")), false, "runs/ was made");
  assert.equal(existsSync(f.worktreesRoot), false, "the worktrees root was made");
  assert.equal(f.git("for-each-ref", "--format=%(refname)", "refs/heads/factory", "refs/heads/spike"), "");
}

describe("factory-run", { skip: process.platform !== "darwin" }, () => {
  test("dry run prints the plan and creates nothing", async (t) => {
    const f = factory(t);
    const base = f.git("rev-parse", "main");
    const r = await runIn(f, "builder", ["--dry-run", "--input", f.brief]);
    assert.equal(r.code, 0, r.stderr);
    const out = r.stdout;
    assert.equal(out.split("\n")[0], "would run r0001 builder");
    for (const want of [
      "id: r0001",
      "role: builder",
      "model: opus",
      "effort: high",
      `base: ${base}`,
      `clone: ${f.clone("r0001")}`,
      "branch: factory/r0001",
      `input: ${f.brief}`,
      `env: FACTORY_RUN=${runMarker(PROJECT, "r0001")}`,
      `env: TMPDIR=${f.clone("r0001")}.tmp`,
      "(version 1)",
    ]) {
      assert.ok(out.includes(`${want}\n`), `missing ${want}`);
    }
    assert.match(out, /^argv: \["\/usr\/bin\/sandbox-exec","-p","<profile>","claude","-p",/m);
    assert.ok(!out.includes("SECRET_TOKEN"));
    assertNothingCreated(f);

    // Through the shim too.
    const bin = runBin("factory-run", ["builder", "--brief", f.brief, "--base", "main", "--dry-run"], {
      env: f.env,
      cwd: f.workspace,
    });
    assert.equal(bin.status, 0, bin.stderr);
    assert.equal(bin.stdout.split("\n")[0], "would run r0001 builder");
    assertNothingCreated(f);
  });

  test("usage errors exit 64, through the shim", (t) => {
    const f = factory(t);
    const r = runBin("factory-run", ["builder", "--base", "main"], { env: f.env, cwd: f.workspace });
    assert.equal(r.status, 64);
    assert.match(r.stderr, /--brief is required/);
    assert.match(r.stderr, /^usage: factory-run/m);
    assert.equal(r.stdout, "");
  });

  test("builder happy path", async (t) => {
    const f = factory(t, { commit: { path: "greeting.txt", content: "hello\n" } });
    const base = f.git("rev-parse", "main");
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.split("\n")[0], "run r0001 builder");
    assert.equal(lastLine(r.stdout), "run r0001: done, worker DONE, report runs/r0001/report.md");

    const dir = runDir(f, "r0001");
    const rec = record(f, "r0001");
    assert.equal(readFileSync(join(dir, "status"), "utf8"), `done builder ${process.pid} -\n`);
    assert.equal(rec.workerStatus, "DONE");
    assert.equal(rec.state, "done");
    assert.equal(rec.reason, "success");
    assert.equal(rec.exitCode, 0);
    assert.equal(rec.base, base);
    assert.equal(rec.branch, "factory/r0001");
    assert.equal(rec.fetched, true);
    assert.equal(rec.sessionId, "fake-session-0001");
    assert.equal(rec.numTurns, 3);
    assert.equal(rec.model, "opus");
    assert.equal(rec.effort, "high");
    assert.deepEqual(rec.integrity, []);
    assert.ok(rec.head && rec.head !== base);
    assert.equal(f.git("rev-parse", "refs/heads/factory/r0001"), rec.head);
    assert.equal(f.git("show", `${rec.head}:greeting.txt`), "hello");
    assert.equal(f.git("log", "-1", "--format=%an <%ae>", rec.head), "factory worker <worker@factory.invalid>");
    assert.ok(typeof rec.durationMs === "number" && rec.durationMs >= 0);

    const clone = f.clone("r0001");
    for (const gone of [clone, `${clone}.tmp`, runnerDir(clone)]) assert.equal(existsSync(gone), false, gone);
    for (const file of ["brief.md", "prompt.md", "report.md", "log.jsonl", "stderr.log", "status", "run.json"]) {
      assert.ok(existsSync(join(dir, file)), file);
    }
    assert.equal(readFileSync(join(dir, "brief.md"), "utf8"), readFileSync(f.brief, "utf8"));
    assert.match(readFileSync(join(dir, "report.md"), "utf8"), /^STATUS: DONE\n/);
    assert.match(readFileSync(join(dir, "log.jsonl"), "utf8"), /"type":"result"/);
    // The main checkout is where it was.
    assert.equal(f.git("symbolic-ref", "HEAD"), "refs/heads/main");
    assert.equal(f.git("status", "--porcelain=v1", "--untracked-files=all"), "");
  });

  test("what the worker got", async (t) => {
    const f = factory(t);
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const got = fakeRecord(f, "r0001");
    const clone = f.clone("r0001");
    const common = readFileSync(join(root, "roles/_common.md"), "utf8");
    const prompt = composePrompt(common, parseRoleFile(BUILDER_ROLE, "roles/builder.md"));

    const promptFile = join(clone, ".factory-input/role.md");
    assert.deepEqual(got.argv, claudeArgs({ model: "opus", effort: "high", promptFile }));
    assert.equal(got.cwd, clone);
    const expected = workerSpawnEnv(f.env, {
      workerClaudeDir: join(f.home, ".config/software-factory/claude"),
      runTmp: `${clone}.tmp`,
      runId: runMarker(PROJECT, "r0001"),
    });
    const keys = Object.keys(got.env).filter((k) => !ADDED_BELOW_RUNNER.includes(k));
    assert.deepEqual(keys.sort(), Object.keys(expected).sort());
    for (const key of Object.keys(expected)) assert.equal(got.env[key], expected[key], key);
    assert.equal(got.env.SECRET_TOKEN, undefined);
    assert.deepEqual(Object.keys(got.inputs).sort(), ["brief.md", "role.md"]);
    assert.equal(got.inputs["role.md"], prompt);
    assert.equal(got.inputs["brief.md"], readFileSync(f.brief, "utf8"));
    assert.equal(readFileSync(join(runDir(f, "r0001"), "prompt.md"), "utf8"), prompt);
  });

  test("the worker runs in the sandbox", async (t) => {
    const f = factory(t);
    const probes = [
      { op: "write" as const, path: join(f.home, "outside.txt") },
      { op: "read" as const, path: join(f.workspace, "factory.md") },
      { op: "write" as const, path: join(f.repo, "README.md") },
      { op: "write" as const, path: join(f.clone("r0001"), "inside.txt") },
    ];
    f.env.PATH = `${installFakeClaude(t, { probes })}:${process.env.PATH ?? ""}`;
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(
      fakeRecord(f, "r0001").probes.map((p) => p.ok),
      [false, false, false, true],
    );
    assert.equal(existsSync(join(f.home, "outside.txt")), false);
    assert.equal(readFileSync(join(f.repo, "README.md"), "utf8"), "# test repo\n");
  });

  test("--model fable --effort xhigh override; --model sonnet → 65 model-below-floor, nothing created", async (t) => {
    const f = factory(t);
    const low = await runIn(f, "builder", ["--model", "sonnet"]);
    assert.equal(low.code, 65);
    assert.match(low.stderr, /model-below-floor/);
    assert.equal(low.stdout, "");
    assertNothingCreated(f);

    const r = await runIn(f, "builder", ["--model", "fable", "--effort", "xhigh"]);
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.model, rec.effort], ["fable", "xhigh"]);
    const argv = fakeRecord(f, "r0001").argv;
    assert.equal(argv[argv.indexOf("--model") + 1], "fable");
    assert.equal(argv[argv.indexOf("--effort") + 1], "xhigh");
    assert.ok(!argv.includes("--fallback-model"));
  });

  test("ids: second run r0002; --run r0009 honored", async (t) => {
    const f = factory(t, { commit: { path: "a.txt", content: "a\n" } });
    assert.equal((await runIn(f, "builder")).code, 0);
    const second = await runIn(f, "builder");
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout.split("\n")[0], "run r0002 builder");
    assert.equal(record(f, "r0002").branch, "factory/r0002");
    assert.ok(hasRef(f, "refs/heads/factory/r0002"));

    const chosen = await runIn(f, "builder", ["--run", "r0009"]);
    assert.equal(chosen.code, 0, chosen.stderr);
    assert.equal(chosen.stdout.split("\n")[0], "run r0009 builder");
    assert.ok(hasRef(f, "refs/heads/factory/r0009"));
    const again = await runIn(f, "builder", ["--run", "r0009"]);
    assert.equal(again.code, 65);
    assert.match(again.stderr, /run-exists/);
    assert.deepEqual(readdirSync(join(f.workspace, "runs")).sort(), ["r0001", "r0002", "r0009"]);
  });

  test("a no-commits role that commits: no branch, fetched false", async (t) => {
    const f = factory(t, { commit: { path: "sneaky.txt", content: "x\n" } });
    const r = await runIn(f, "verifier");
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.equal(rec.fetched, false);
    assert.equal(rec.head, undefined);
    assert.equal(rec.state, "done");
    assert.equal(hasRef(f, "refs/heads/factory/r0001"), false);
    assert.equal(existsSync(f.clone("r0001")), false);
  });

  test("missing report → done with workerStatus missing", async (t) => {
    const f = factory(t, { report: null });
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").workerStatus, "missing");
    assert.equal(lastLine(r.stdout), "run r0001: done, worker missing, report runs/r0001/report.md");
    assert.equal(existsSync(join(runDir(f, "r0001"), "report.md")), false);
  });

  test("worker failure → exit 1 failed; limit text → exit 3, status stopped-limit verifier <pid> <iso>", async (t) => {
    const failing = factory(t, { exit: 1, result: { is_error: true, subtype: "error_during_execution" } });
    const r = await runIn(failing, "builder");
    assert.equal(r.code, 1, r.stderr);
    const rec = record(failing, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.exitCode], ["failed", "error_during_execution", 1]);
    assert.equal(lastLine(r.stdout), "run r0001: failed, worker DONE, report runs/r0001/report.md");

    const result = { is_error: true, result: "You've hit your session limit · resets 3pm" };
    const limited = factory(t, { exit: 1, result, report: null });
    const l = await runIn(limited, "verifier");
    assert.equal(l.code, 3, l.stderr);
    const status = readFileSync(join(runDir(limited, "r0001"), "status"), "utf8");
    const iso = "\\d{4}-\\d{2}-\\d{2}T15:00:00[+-]\\d{2}:\\d{2}";
    assert.match(status, new RegExp(`^stopped-limit verifier ${process.pid} ${iso}\\n$`));
    assert.equal(record(limited, "r0001").reason, "usage-limit");
  });

  test("--keep keeps the clone and temp folder", async (t) => {
    const f = factory(t, { commit: { path: "kept.txt", content: "k\n" } });
    const r = await runIn(f, "builder", ["--keep"]);
    assert.equal(r.code, 0, r.stderr);
    const clone = f.clone("r0001");
    const kept = join(runnerDir(clone), "clone");
    assert.ok(existsSync(join(kept, "kept.txt")));
    assert.ok(existsSync(`${clone}.tmp`));
    assert.ok(r.stdout.includes(`kept ${kept} and ${clone}.tmp\n`), r.stdout);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
  });

  test("refusals before start", async (t) => {
    const nope = factory(t);
    const bad = await runIn(nope, "builder", ["--base", "nope"]);
    assert.equal(bad.code, 65);
    assert.match(bad.stderr, /bad-base/);
    assertNothingCreated(nope);

    const option = await runIn(nope, "builder", ["--base=--output=x"]);
    assert.equal(option.code, 65);
    assert.match(option.stderr, /bad-base/);
    assertNothingCreated(nope);

    const unknown = await runIn(nope, "stranger");
    assert.equal(unknown.code, 65);
    assert.match(unknown.stderr, /unknown-role/);
    assertNothingCreated(nope);

    const home = tempHome(t);
    const empty = tempDir(t);
    runOk("git", ["init", "-q", "-b", "main", empty], { env: gitEnv(home) });
    const noCommits = factory(t, {}, { repo: empty });
    const none = await runIn(noCommits, "builder");
    assert.equal(none.code, 65);
    assert.match(none.stderr, /bad-base/);
    assert.equal(existsSync(join(noCommits.workspace, "runs")), false);
    assert.equal(existsSync(noCommits.worktreesRoot), false);

    const disabled = factory(t, {}, { lines: ["roles.verifier.enabled: false"] });
    const off = await runIn(disabled, "verifier");
    assert.equal(off.code, 65);
    assert.match(off.stderr, /role-disabled/);
    assertNothingCreated(disabled);

    const above = factory(t);
    writeFileSync(join(above.home, "CLAUDE.md"), "# stray\n");
    const ancestor = await runIn(above, "builder");
    assert.equal(ancestor.code, 65);
    assert.match(ancestor.stderr, /ancestor-claude-md/);
    assertNothingCreated(above);

    const local = factory(t);
    mkdirSync(local.worktreesRoot);
    writeFileSync(join(local.worktreesRoot, "CLAUDE.local.md"), "# stray\n");
    const inRoot = await runIn(local, "builder");
    assert.equal(inRoot.code, 65);
    assert.match(inRoot.stderr, /ancestor-claude-md/);

    const missing = factory(t);
    missing.brief = join(missing.workspace, "briefs/none.md");
    const noBrief = await runIn(missing, "builder");
    assert.equal(noBrief.code, 65);
    assert.match(noBrief.stderr, /missing-brief/);
    assertNothingCreated(missing);

    const broken = factory(t, {}, { lines: ["gates.merge: maybe"] });
    const config = await runIn(broken, "builder");
    assert.equal(config.code, 65);
    assert.match(config.stderr, /bad-value: gates\.merge = maybe/);
    assertNothingCreated(broken);
  });

  test("repo in an unusual state (Review Focus 3)", async (t) => {
    const f = factory(t, { commit: { path: "work.txt", content: "w\n" } });
    writeFileSync(join(f.repo, "second.txt"), "2\n");
    f.git("add", "second.txt");
    f.git("commit", "-q", "-m", "second");
    const main = f.git("rev-parse", "main");
    f.git("checkout", "-q", "--detach", "HEAD~1");
    writeFileSync(join(f.repo, "README.md"), "# edited, not committed\n");
    writeFileSync(join(f.repo, "untracked.txt"), "loose\n");
    const state = (): string[] => [
      f.git("rev-parse", "HEAD"),
      run("git", ["-C", f.repo, "symbolic-ref", "-q", "HEAD"], { env: gitEnv(f.home) }).stdout,
      runOk("git", ["-C", f.repo, "status", "--porcelain=v1", "--untracked-files=all"], { env: gitEnv(f.home) }).stdout,
      readFileSync(join(f.repo, "README.md"), "utf8"),
      readFileSync(join(f.repo, "untracked.txt"), "utf8"),
    ];
    const before = state();
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").base, main);
    assert.equal(f.git("rev-parse", "refs/heads/factory/r0001~1"), main);
    assert.deepEqual(state(), before);
  });

  test("--input is staged; --milestone stored; --spike names spike/r0001", async (t) => {
    const f = factory(t, { commit: { path: "spike.txt", content: "s\n" } });
    const input = join(f.workspace, "notes.md");
    writeFileSync(input, "synthetic notes\n");
    const r = await runIn(f, "builder", ["--input", input, "--milestone", "M1", "--spike"]);
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.equal(rec.milestone, "M1");
    assert.equal(rec.branch, "spike/r0001");
    assert.ok(hasRef(f, "refs/heads/spike/r0001"));
    assert.equal(hasRef(f, "refs/heads/factory/r0001"), false);
    assert.equal(fakeRecord(f, "r0001").inputs["notes.md"], "synthetic notes\n");
  });
});
