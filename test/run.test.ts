import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { appendFileSync, symlinkSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { run, runOk } from "../src/lib/proc.ts";
import { pluginVersion } from "../src/lib/version.ts";
import { claudeArgs, claudeEngine } from "../src/engines/claude.ts";
import { copilotEngine, copilotLoginStep } from "../src/engines/copilot.ts";
import type { Engine } from "../src/engines/engine.ts";
import { ENGINES } from "../src/engines/index.ts";
import { layout } from "../src/lib/paths.ts";
import { killQuietly, noWorkerStarted, runnerDir, runProcesses, toolHook } from "../src/run/clone.ts";
import { runLoginStep } from "../src/run/login.ts";
import { readRunTemp } from "../src/run/runtemp.ts";
import { workerSpawnEnv } from "../src/run/env.ts";
import { runWorker } from "../src/run/worker.ts";
import { runMarker } from "../src/run/profile.ts";
import { composePrompt, resolveRole } from "../src/run/roles.ts";
import { factoryRun } from "../src/run/main.ts";
import { parseFactoryRunArgs } from "../src/run/args.ts";
import type { RunArgs } from "../src/run/args.ts";
import { place, prepare, sandboxFor } from "../src/run/setup.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { writeStatus } from "../src/run/status.ts";
import { noteLine } from "../src/memory/render.ts";
import { parseStore } from "../src/memory/store.ts";
import { runBin } from "./helpers/cli.ts";
import { alive, assertNothingCreated, factory, fakeRecord, hasRef, plantRepo } from "./helpers/factory.ts";
import { registerWorkspace, SYNTHETIC_TOKEN, writeToken } from "./helpers/factory.ts";
import { lastLine, PROJECT } from "./helpers/factory.ts";
import { record, runDir, runIn, sink, until } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { installFakeClaude, ADDED_BELOW_RUNNER } from "./helpers/fake-claude.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import type { CopilotBehavior, LoginRecord } from "./helpers/stand-in.ts";
import { gitEnv, tempDir, tempHome } from "./helpers/tmp.ts";
import { aclCanary, aclOf, addAcl, linkTrap, noAclClears, swapForLink, unlockTree } from "./helpers/acl.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The pids listed (by spaces or lines) in `file`, if it exists. */
function listed(file: string): number[] {
  return existsSync(file) ? readFileSync(file, "utf8").split(/\s+/).filter(Boolean).map(Number) : [];
}

/**
 * Kills, after the test, the pids listed in `file` now: read at once, since the temp folders (an
 * earlier `after`) go first.
 */
function killListed(t: TestContext, file: string): void {
  const pids = listed(file);
  t.after(() => {
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  });
}

/** A stack trace's frame line. */
const TRACE = /\n\s+at /;
const COMMIT = { path: "work.txt", content: "w\n" };

/** Writes the owner's profile under the factory's HOME, a factory block of `lines`. */
function profileOf(f: Factory, lines: string[]): void {
  const file = layout({ HOME: f.home }).profileFile;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `# Profile\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`);
}

/** A Copilot table mapping `sonnet` and `opus` to synthetic ids no plan offers. */
const COPILOT_TABLE = [
  "engines.copilot.models.sonnet: claude-sonnet-0.test",
  "engines.copilot.models.opus: claude-opus-0.test",
];

/** C5's ids: what the owner's seat offers for `sonnet` and `opus`. */
const C5_TABLE = ["engines.copilot.models.sonnet: claude-sonnet-5.5", "engines.copilot.models.opus: claude-opus-5.5"];

/** What the owner's own GitHub token variables hold in the Copilot tests: no worker may see it. */
const OWNER_SECRET = "owner-synthetic";

/**
 * A factory whose builder runs on Copilot: the profile's table (C5's by default), a token file, the
 * stand-in copilot (committing `COMMIT`) on a narrow `PATH`, and the owner's GitHub token variables set.
 */
function onCopilot(
  t: TestContext,
  b: CopilotBehavior = {},
  o: { lines?: string[]; table?: string[]; homeName?: string } = {},
): Factory {
  const f = factory(t, {}, o.homeName !== undefined ? { homeName: o.homeName } : {});
  narrowPath(f);
  profileOf(f, ["roles.builder.engine: copilot", ...(o.table ?? C5_TABLE), ...(o.lines ?? [])]);
  writeToken(f.home);
  installStandIn(t, "copilot", { commit: COMMIT, ...b }, f.bin);
  Object.assign(f.env, { GH_TOKEN: OWNER_SECRET, GITHUB_TOKEN: OWNER_SECRET, COPILOT_GITHUB_TOKEN: OWNER_SECRET });
  return f;
}

/** The files under `dir` (links not followed) whose bytes hold `text`, sorted. */
function filesHolding(dir: string, text: string): string[] {
  const found: string[] = [];
  const walk = (path: string): void => {
    const st = lstatSync(path);
    if (st.isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name));
    } else if (st.isFile() && readFileSync(path).includes(text)) {
      found.push(path);
    }
  };
  if (existsSync(dir)) walk(dir);
  return found.sort();
}

/** Clears every user flag, ACL and mode a test (or its worker) set under `dir`, never following a link, then removes it. */
function unlockAndRemove(dir: string): void {
  unlockTree(dir);
  rmSync(dir, { recursive: true, force: true });
}

/** `s` as a stuck line shows a name: as JSON, every character but printable ASCII as `\uXXXX`. */
function shownAsData(s: string): string {
  return JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** The command a problem line ends with, `(needs: <command>)`, or undefined when it prints none. */
function neededIn(problem: string): string | undefined {
  return /\(needs: (.*)\)$/s.exec(problem)?.[1];
}

/**
 * What a printed `needs:` command does in `/bin/sh` and in zsh, run in the empty folder `jail`, its
 * verb (`sudo rm`, `chmod -N`) replaced by `/bin/ls -d`, so it only names its argument: each shell's
 * stdout, and what the folder holds after (where a `$(touch …)` would land).
 */
function shellsRun(command: string, jail: string): { out: string[]; made: string[] } {
  const arg = command.replace(/^(\/usr\/bin\/sudo \/bin\/rm -rf|sudo \/bin\/rm -f|\/bin\/chmod -N) /, "").replace(/ as the owner$/, "");
  const out = [["/bin/sh", "-c"], ["/bin/zsh", "-f", "-c"]].map(([shell = "", ...flags]) => {
    const r = spawnSync(shell, [...flags, `/bin/ls -d ${arg}`], { cwd: jail, env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    return r.stdout;
  });
  return { out, made: readdirSync(jail) };
}

/** The factory's runner sees `<bin>:/usr/bin:/bin` only, so no real `copilot` is on it. */
function narrowPath(f: Factory): void {
  f.env.PATH = `${f.bin}:/usr/bin:/bin`;
}

/** A worker `shell` that copies the stand-in login's record (`LoginRecord`) into its outputs. */
const COPY_LOGIN_RECORD = 'cp "$COPILOT_HOME/login-record.json" .factory-output/';

/** What the stand-in's login of run `id` was given, as its worker copied it (`COPY_LOGIN_RECORD`). */
function loginRecord(f: Factory, id: string): LoginRecord {
  return JSON.parse(readFileSync(join(runDir(f, id), "output/login-record.json"), "utf8")) as LoginRecord;
}

/** Run `id`'s clone, run temp and runner folder are gone. */
function assertPlacesGone(f: Factory, id: string): void {
  for (const path of [f.clone(id), `${f.clone(id)}.tmp`, runnerDir(f.clone(id))]) assert.equal(existsSync(path), false, path);
}

/**
 * `factory-run <role> --brief <brief> --base main` as a process of its own (its stdout and stderr
 * its own, not this one's), from the workspace; with `group`, in a process group of its own, so a
 * test can signal the whole group as Ctrl-C does.
 */
function startRunner(t: TestContext, f: Factory, role: string, group = false): { pid: number; done: Promise<Ran> } {
  const args = [join(root, "src/run/cli.ts"), role, "--brief", f.brief, "--base", "main"];
  const child = spawn(process.execPath, args, { cwd: f.workspace, env: f.env, stdio: "pipe", detached: group });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
  const done = new Promise<Ran>((resolveDone) => child.once("close", (code) => resolveDone({ code: code ?? -1, stdout, stderr })));
  assert.ok(child.pid !== undefined);
  const pid = child.pid;
  t.after(() => killQuietly(group ? -pid : pid));
  return { pid, done };
}

/** Nothing of a run was made in the workspace or the worktrees (refs aside). */
function assertNoRun(f: Factory): void {
  assert.equal(existsSync(join(f.workspace, "runs")), false, "runs/ was made");
  assert.equal(existsSync(f.worktreesRoot), false, "the worktrees root was made");
}

describe("factory-run", { skip: process.platform !== "darwin" }, () => {
  test("dry run prints the plan and creates nothing", async (t) => {
    const f = factory(t);
    const base = f.git("rev-parse", "main");
    const input = join(f.workspace, "proposals/design.md");
    mkdirSync(dirname(input), { recursive: true });
    writeFileSync(input, "synthetic design\n");
    const r = await runIn(f, "builder", ["--dry-run", "--input", input]);
    assert.equal(r.code, 0, r.stderr);
    const out = r.stdout;
    assert.equal(out.split("\n")[0], "would run r0001 builder");
    for (const want of [
      "id: r0001",
      "role: builder",
      "model: sonnet",
      "effort: high",
      `base: ${base}`,
      `clone: ${f.clone("r0001")}`,
      "branch: factory/r0001",
      `input: ${input}`,
      `env: FACTORY_RUN=${runMarker(PROJECT, "r0001")}`,
      `env: TMPDIR=${f.clone("r0001")}.tmp`,
      "(version 1)",
    ]) {
      assert.ok(out.includes(`${want}\n`), `missing ${want}`);
    }
    const profileFile = join(runDir(f, "r0001"), "profile.sb");
    const head = JSON.stringify(["/usr/bin/sandbox-exec", "-f", profileFile, "claude", "-p"]);
    assert.ok(out.includes(`argv: ${head.slice(0, -1)},`), out);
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

  test("a brief's note lines are held to the stores under the run's own HOME, never the process's", async (t) => {
    const f = factory(t);
    const shared = join(layout({ HOME: f.home }).configRoot, "memory");
    mkdirSync(shared, { recursive: true, mode: 0o700 });
    const fields = ["kind: owner", "roles: all", "tags: none", 'source: owner (said "x")', "from: none", "clearance: open", "status: confirmed", "replaces: none"];
    const store = `# Memory\n\n## shared-1 · add · 2026-12-01\n${fields.map((x) => `- ${x}\n`).join("")}\nEvery web front end uses React.\n`;
    writeFileSync(join(shared, "memory.md"), store);
    const entry = parseStore(store, "memory.md").entries.get("shared-1");
    assert.ok(entry);
    writeFileSync(f.brief, `# Task 1\n\nAdd a synthetic greeting.\n\n${noteLine(entry, "shared")}\n`);
    // The process's own HOME holds no store: a run that read it would find no shared-1.
    const home = process.env.HOME;
    process.env.HOME = tempHome(t);
    t.after(() => {
      if (home === undefined) delete process.env.HOME;
      else process.env.HOME = home;
    });
    const r = await runIn(f, "builder", ["--dry-run"]);
    assert.equal(r.code, 0, r.stderr);
  });

  test("the worker's sandbox takes its profile by file, kept in the run folder", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const dry = await runIn(f, "builder", ["--dry-run"]);
    assert.equal(dry.code, 0, dry.stderr);
    const argvLine = dry.stdout.split("\n").find((line) => line.startsWith("argv: "));
    assert.ok(argvLine, dry.stdout);
    const argv = JSON.parse(argvLine.slice("argv: ".length)) as string[];
    const dir = runDir(f, "r0001");
    assert.deepEqual(argv.slice(0, 4), ["/usr/bin/sandbox-exec", "-f", join(dir, "profile.sb"), "claude"]);
    assert.ok(!argv.slice(0, argv.indexOf("claude")).includes("-p"), "no profile inline before claude");
    const profile = dry.stdout.slice(dry.stdout.indexOf("\nprofile:\n") + "\nprofile:\n".length);
    assert.match(profile, /^\(version 1\)\n/);

    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(join(dir, "profile.sb"), "utf8"), profile);
    assert.equal(fakeRecord(f, "r0001").env.CI, "true");
    // The steps that bring the branch back take theirs by file too, in the same folder.
    assert.match(readFileSync(join(dir, "steps.sb"), "utf8"), /^\(version 1\)\n/);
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
    assert.equal(rec.clearance, "open", "the role's clearance is recorded when the run starts");
    assert.equal(rec.state, "done");
    assert.equal(rec.reason, "success");
    assert.equal(rec.exitCode, 0);
    assert.equal(rec.base, base);
    assert.equal(rec.branch, "factory/r0001");
    assert.equal(rec.fetched, true);
    assert.equal(rec.sessionId, "fake-session-0001");
    assert.equal(rec.numTurns, 3);
    assert.equal(rec.model, "sonnet");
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
    const prompt = composePrompt(common, resolveRole("builder", f.workspace, root));

    const promptFile = join(clone, ".factory-input/role.md");
    assert.deepEqual(got.argv, claudeArgs({ model: "sonnet", effort: "high", promptFile, steered: true }));
    assert.equal(got.cwd, clone);
    const expected = workerSpawnEnv(f.env, {
      runTmp: `${clone}.tmp`,
      runId: runMarker(PROJECT, "r0001"),
      l: { home: f.home, pluginRoot: root },
      engines: ENGINES,
      control: claudeEngine.controlEnv(
        { modelId: "sonnet", effort: "high", clone, runTmp: `${clone}.tmp`, roleFile: promptFile, sessionId: "" },
        layout(f.env),
      ),
    });
    const keys = Object.keys(got.env).filter((k) => !ADDED_BELOW_RUNNER.includes(k));
    assert.deepEqual(keys.sort(), Object.keys(expected).sort());
    for (const key of Object.keys(expected)) assert.equal(got.env[key], expected[key], key);
    assert.equal(got.env.SECRET_TOKEN, undefined);
    assert.equal(got.env.PWD, clone, "the worker starts in its clone");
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

  test("--model and --effort override; --model haiku → 65 model-below-floor, nothing created; sonnet passes", async (t) => {
    const f = factory(t);
    for (const model of ["haiku", "claude-haiku-5-5", "sonnet ", "sonnet\n"]) {
      const low = await runIn(f, "builder", ["--model", model]);
      assert.equal(low.code, 65, model);
      assert.match(low.stderr, /model-below-floor/, model);
      assert.equal(low.stdout, "", model);
      assertNothingCreated(f);
    }
    for (const model of ["sonnet", "claude-sonnet-5-5"]) {
      const ok = await runIn(f, "builder", ["--model", model, "--dry-run"]);
      assert.equal(ok.code, 0, ok.stderr);
      assert.match(ok.stdout, new RegExp(`^model: ${model}$`, "m"));
    }

    const r = await runIn(f, "builder", ["--model", "claude-opus-5-5", "--effort", "xhigh"]);
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.model, rec.effort], ["claude-opus-5-5", "xhigh"]);
    const argv = fakeRecord(f, "r0001").argv;
    assert.equal(argv[argv.indexOf("--model") + 1], "claude-opus-5-5");
    assert.equal(argv[argv.indexOf("--effort") + 1], "xhigh");
    assert.ok(!argv.includes("--fallback-model"));
  });

  test("fable-implements for --model", async (t) => {
    const f = factory(t);
    for (const model of ["fable", "claude-fable-5"]) {
      const r = await runIn(f, "builder", ["--model", model, "--dry-run"]);
      assert.equal(r.code, 65, model);
      assert.match(r.stderr, /fable-implements/, model);
      assert.equal(r.stdout, "", model);
      assertNothingCreated(f);
    }

    const reviewer = await runIn(f, "task-reviewer", ["--model", "fable", "--dry-run"]);
    assert.equal(reviewer.code, 0, reviewer.stderr);
    assert.match(reviewer.stdout, /^model: fable$/m);
  });

  test("ids: second run r0002; --run r0009 honored", async (t) => {
    const f = factory(t, { commit: { path: "a.txt", content: "a\n" } });
    assert.equal((await runIn(f, "builder")).code, 0);
    // A new base per run: the stand-in's commit, made in the same second on the same base, would
    // be the first run's own, already in the repo, and bring no branch back.
    f.git("commit", "-q", "--allow-empty", "-m", "base 2");
    const second = await runIn(f, "builder");
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout.split("\n")[0], "run r0002 builder");
    assert.equal(record(f, "r0002").branch, "factory/r0002");
    assert.ok(hasRef(f, "refs/heads/factory/r0002"));

    f.git("commit", "-q", "--allow-empty", "-m", "base 3");
    const chosen = await runIn(f, "builder", ["--run", "r0009"]);
    assert.equal(chosen.code, 0, chosen.stderr);
    assert.equal(chosen.stdout.split("\n")[0], "run r0009 builder");
    assert.ok(hasRef(f, "refs/heads/factory/r0009"));
    const again = await runIn(f, "builder", ["--run", "r0009"]);
    assert.equal(again.code, 65);
    assert.match(again.stderr, /run-exists/);
    // Beside the run folders, the reserve's file (spec 5.6.7): the builder is on Claude.
    assert.deepEqual(readdirSync(join(f.workspace, "runs")).sort(), ["r0001", "r0002", "r0009", "reserve.json"]);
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

  test("a builder's toolchain check commits nothing: done, exit 0, no branch, fetched false", async (t) => {
    const f = factory(t);
    writeFileSync(f.brief, "# Toolchain\n\nThe product is a synthetic command-line tool. Check the toolchain.\n");
    const r = await runIn(f, "builder", ["--work", "samplework"]);
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.workerStatus, rec.fetched, rec.head], ["done", "DONE", false, undefined]);
    assert.equal(rec.work, "samplework");
    assert.equal(hasRef(f, "refs/heads/factory/r0001"), false);
    assert.equal(lastLine(r.stdout), "run r0001: done, worker DONE, report runs/r0001/report.md");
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
    assert.deepEqual(record(f, "r0001").kept, [kept, `${clone}.tmp`]);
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

    // A check role can't be turned off (standing-compromise); a custom role can, and is refused.
    const disabled = factory(t, {}, {
      lines: ["roles.porter.enabled: false", "roles.porter.model: sonnet", "roles.porter.effort: high"],
    });
    const porter = "---\nname: porter\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou port one module.\n";
    writeFileSync(join(disabled.workspace, "roles/porter.md"), porter);
    const off = await runIn(disabled, "porter");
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

  test("a repo that isn't the one the workspace recorded: repo-mismatch, and no git runs in it (ruling S11)", async (t) => {
    const f = factory(t);
    // A bare repo's files the coordinator could plant in its workspace, then name in factory.md.
    const plant = join(f.workspace, "notes");
    const marker = join(f.home, "fsmonitor-ran");
    plantRepo(plant, f.repo, marker, gitEnv(f.home))();
    const factoryMd = join(f.workspace, "factory.md");
    const own = readFileSync(factoryMd, "utf8");
    writeFileSync(factoryMd, own.replace(`repo: ${f.repo}\n`, `repo: ${plant}\n`));
    const dry = await runIn(f, "builder", ["--dry-run"]);
    assert.equal(dry.code, 65, dry.stderr);
    assert.match(dry.stderr, /^factory-run: repo-mismatch: /m);
    const out = sink();
    const err = sink();
    const io = { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream };
    assert.equal(await factoryRun(["--leftovers"], io), 65);
    assert.match(err.text(), /^factory-run: repo-mismatch: /);
    assert.equal(existsSync(marker), false, "git ran in the planted repo");
    assertNothingCreated(f);

    // A workspace that records no repo (one an older plugin made) is refused too, naming the upgrade.
    writeFileSync(factoryMd, own);
    runOk("git", ["-C", f.workspace, "config", "--unset", "factory.repo"], { env: gitEnv(f.home) });
    const unrecorded = await runIn(f, "builder", ["--dry-run"]);
    assert.equal(unrecorded.code, 65, unrecorded.stderr);
    assert.match(unrecorded.stderr, /^factory-run: repo-unrecorded: .*factory-upgrade.*git config/m);
    assertNothingCreated(f);
  });

  test("--leftovers refuses a main-branch that names a run's, a spike's or a work branch (bad-config), before any git runs (security M1)", async (t) => {
    for (const name of ["factory/r0057", "Spike/s1", "work/unitconv"]) {
      const f = factory(t, {}, { lines: [`main-branch: ${name}`] });
      f.git("branch", name, "main");
      const out = sink();
      const err = sink();
      // A git on the PATH first that marks it ran.
      const trap = tempDir(t);
      const marker = join(trap, "git-ran");
      writeFileSync(join(trap, "git"), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
      const io = { env: { ...f.env, PATH: `${trap}:${f.env.PATH ?? ""}` }, cwd: f.workspace, stdout: out.stream, stderr: err.stream };
      assert.equal(await factoryRun(["--leftovers"], io), 65, name);
      assert.equal(err.text(), `factory-run: bad-config: main-branch names a factory branch, not the main branch: ${name}\n`, name);
      assert.equal(out.text(), "", name);
      assert.equal(existsSync(marker), false, `${name}: git ran`);
    }
  });

  test("sandbox.writable counts only from the owner's profile: from factory.md or a stage line, bad-config (ruling S14)", async (t) => {
    for (const [lines, source] of [
      [["sandbox.writable: ~/cache"], "project"],
      [["stage: building", "stages.building.sandbox.writable: ~/cache"], "stage:building@project"],
    ] as const) {
      const f = factory(t, {}, { lines: [...lines] });
      const r = await runIn(f, "builder", ["--dry-run"]);
      assert.equal(r.code, 65, r.stderr);
      const value = `sandbox.writable = ${join(f.home, "cache")}  (${source}) — `;
      assert.ok(r.stderr.includes(`factory-run: writable-outside-profile: ${value}`), r.stderr);
      assert.match(r.stderr, /^factory-run: bad-config: /m);
      assertNothingCreated(f);
    }
    // From the profile, the folder is writable in the worker's sandbox.
    const f = factory(t);
    const cache = join(f.home, "cache");
    mkdirSync(cache);
    const profile = join(f.home, ".config/software-factory/profile.md");
    writeFileSync(profile, "# Profile\n\n```factory\nsandbox.writable: ~/cache\n```\n");
    const ok = await runIn(f, "builder", ["--dry-run"]);
    assert.equal(ok.code, 0, ok.stderr);
    assert.ok(ok.stdout.includes(`(subpath "${cache}")`), ok.stdout);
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

  test("an open run's brief is checked against the whole tree at its base", async (t) => {
    const f = factory(t);
    writeFileSync(f.brief, "# Task 1\n\nRename the verifier module.\n");
    f.git("switch", "-q", "-c", "withword");
    mkdirSync(join(f.repo, "src"));
    writeFileSync(join(f.repo, "src/verifier.ts"), "// the verifier checks receipts\n");
    f.git("add", "src/verifier.ts");
    f.git("commit", "-q", "-m", "a module");
    f.git("switch", "-q", "main");

    const without = await runIn(f, "builder", ["--dry-run", "--base", "main"]);
    assert.equal(without.code, 65, without.stderr);
    assert.match(without.stderr, /brief-leak: .*phrase at line 3$/m);
    assert.doesNotMatch(without.stderr, /verifier/i);
    const held = await runIn(f, "builder", ["--dry-run", "--base", "withword"]);
    assert.equal(held.code, 0, held.stderr);
    assert.equal(held.stdout.split("\n")[0], "would run r0001 builder");
    assertNothingCreated(f);
  });

  test("--input is staged; --spike names spike/r0001", async (t) => {
    const f = factory(t, { commit: { path: "spike.txt", content: "s\n" } });
    const input = join(f.workspace, "proposals/notes.md");
    mkdirSync(dirname(input), { recursive: true });
    writeFileSync(input, "synthetic notes\n");
    const r = await runIn(f, "builder", ["--input", input, "--spike"]);
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.equal(rec.branch, "spike/r0001");
    assert.ok(hasRef(f, "refs/heads/spike/r0001"));
    assert.equal(hasRef(f, "refs/heads/factory/r0001"), false);
    assert.equal(fakeRecord(f, "r0001").inputs["notes.md"], "synthetic notes\n");
  });

  test("a run records the plugin's version and its piece of work", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const r = await runIn(f, "builder", ["--work", "samplework"]);
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.equal(rec.plugin, pluginVersion(root));
    assert.equal(rec.work, "samplework");

    const without = await runIn(f, "builder");
    assert.equal(without.code, 0, without.stderr);
    const plain = record(f, "r0002");
    assert.equal(plain.plugin, pluginVersion(root));
    assert.equal("work" in plain, false);

    const bad = await runIn(f, "builder", ["--work", "Sample-1"]);
    assert.equal(bad.code, 64);
    assert.match(bad.stderr, /not a piece of work's slug: Sample-1/);
    assert.equal(existsSync(runDir(f, "r0003")), false);
  });

  test("decisions is refused as a milestone id, in any case", async (t) => {
    const f = factory(t);
    for (const id of ["decisions", "Decisions"]) {
      const r = await runIn(f, "builder", ["--milestone", id]);
      assert.equal(r.code, 64, r.stderr);
      assert.match(r.stderr, new RegExp(`not a milestone id: ${id}`));
    }
    assertNothingCreated(f);
  });

  test("a run keeps its staged inputs, and a report's quote of one doesn't stop its next version", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const quoted = "the export command writes each note as one line of plain text, oldest first";
    const notes = join(f.workspace, "proposals/notes");
    mkdirSync(join(f.workspace, "proposals/pack"), { recursive: true });
    mkdirSync(notes, { recursive: true });
    writeFileSync(join(notes, "design-v1.md"), `# Design\n\n${quoted}.\n`);
    writeFileSync(join(f.workspace, "proposals/pack/a.md"), "synthetic pack\n");
    const inputs = ["--input", join(notes, "design-v1.md"), "--input", join(f.workspace, "proposals/pack")];
    const reviewed = await runIn(f, "design-reviewer", inputs);
    assert.equal(reviewed.code, 0, reviewed.stderr);
    const kept = join(runDir(f, "r0001"), "input");
    // Only the inputs: no role.md or brief.md.
    assert.deepEqual(readdirSync(kept).sort(), ["design-v1.md", "pack"]);
    assert.equal(readFileSync(join(kept, "design-v1.md"), "utf8"), readFileSync(join(notes, "design-v1.md"), "utf8"));
    assert.equal(readFileSync(join(kept, "pack/a.md"), "utf8"), "synthetic pack\n");

    const built = await runIn(f, "builder");
    assert.equal(built.code, 0, built.stderr);
    assert.equal(existsSync(join(runDir(f, "r0002"), "input")), false);

    mkdirSync(join(f.workspace, "reviews/design"), { recursive: true });
    const report = join(f.workspace, "reviews/design/r0001-design-reviewer.md");
    writeFileSync(report, `# Design review\n\nThe design says that ${quoted}.\n`);
    writeFileSync(join(notes, "design-v2.md"), `# Design\n\n${quoted}.\n`);
    const next = ["--dry-run", "--input", join(notes, "design-v2.md")];
    const passed = await runIn(f, "architect", next);
    assert.equal(passed.code, 0, passed.stderr);
    renameSync(report, join(f.workspace, "reviews/design/r0009-design-reviewer.md"));
    const refused = await runIn(f, "architect", next);
    assert.equal(refused.code, 65, refused.stderr);
    assert.match(refused.stderr, /hidden-input/);
  });

  test("a run keeps no copy of a hidden input, so a report's quote of one still stops a document", async (t) => {
    const f = factory(t);
    const title = "Exports every note to one plain text file, oldest note first";
    mkdirSync(join(f.workspace, "scenarios"));
    const scenarios = join(f.workspace, "scenarios/M1.md");
    writeFileSync(
      scenarios,
      [
        "# M1 scenarios",
        "",
        `## SC-M1-01: ${title}`,
        "Who: someone moving their list to another program",
        "Does: runs the export",
        "Sees: a file they can open anywhere",
        "Guard: Quenby oat milk",
        "",
      ].join("\n"),
    );
    const notes = join(f.workspace, "proposals/notes");
    mkdirSync(notes, { recursive: true });
    writeFileSync(join(notes, "plan.md"), "synthetic plan\n");
    const verified = await runIn(f, "verifier", ["--input", scenarios, "--input", join(notes, "plan.md")]);
    assert.equal(verified.code, 0, verified.stderr);
    // Only the input an open role could have been handed is kept.
    assert.deepEqual(readdirSync(join(runDir(f, "r0001"), "input")), ["plan.md"]);

    mkdirSync(join(f.workspace, "reviews/M1"), { recursive: true });
    writeFileSync(join(f.workspace, "reviews/M1/r0001-verifier.md"), `# Results\n\nChecked: ${title}.\n`);
    writeFileSync(join(notes, "design-v2.md"), `# Design\n\n${title}.\n`);
    const r = await runIn(f, "builder", ["--dry-run", "--input", join(notes, "design-v2.md")]);
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /hidden-input/);
  });

  test("a builder brief that states a board's chosen option in that board brief's own words passes; a seat report's new prose still refuses it", async (t) => {
    const f = factory(t);
    const question = "Where should the exported notes be written when the target folder is missing";
    const option = "create the missing folder with the owner's default permissions, then write the export";
    const other = "stop with a clear message naming the folder, and write nothing at all";
    const fresh = "a folder made silently could land on a disk the owner never meant to fill";
    const options = `Question: ${question}?\n\nA. ${option}.\nB. ${other}.\n`;
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(f.workspace, path)), { recursive: true });
      writeFileSync(join(f.workspace, path), text);
    };
    // Round 1's brief, and its run's record: its base, which a dry run reads but never caches.
    put("runs/r0005/brief.md", `# Decision D0001\n\n${options}`);
    const rec = { id: "r0005", role: "board-risk", base: f.git("rev-parse", "main"), state: "done", pid: 1 };
    put("runs/r0005/run.json", JSON.stringify(rec));
    const seat = `# Board risk, D0001\n\nVote: A, ${option}.\n\nMy reason: ${fresh}.\n`;
    put("reviews/decisions/D0001/r0005-board-risk.md", seat);
    const builder = async (text: string): Promise<Ran> => {
      writeFileSync(f.brief, `# Task 2\n\nDecided: ${text}.\n`);
      return runIn(f, "builder", ["--dry-run"]);
    };
    const passed = await builder(option);
    assert.equal(passed.code, 0, passed.stderr);
    const refused = await builder(fresh);
    assert.equal(refused.code, 65, refused.stderr);
    assert.match(refused.stderr, /brief-leak/);
    assert.equal(existsSync(join(f.workspace, ".cache")), false, "a dry run wrote the guard's cache");

    // Round 2's brief repeats round 1's question and options word for word (PF12), so a round-2
    // report's restatement of the chosen option is its own brief's too. Its quote of a round-1
    // report's own prose is still caught through that report.
    const round2 = `# Decision D0001, round 2\n\n${options}\nRevise your position in the light of every round-1 report.\n`;
    put("runs/r0008/brief.md", round2);
    const revised = `# Board risk, round 2\n\nFinal vote: A, ${option}.\n\nStill: ${fresh}.\n`;
    put("reviews/decisions/D0001/r0008-board-risk.md", revised);
    const second = await builder(option);
    assert.equal(second.code, 0, second.stderr);
    assert.equal((await builder(fresh)).code, 65);

    // Outside reviews/decisions/, a run's brief lets nothing through (R69).
    rmSync(join(f.workspace, "reviews/decisions"), { recursive: true });
    put("reviews/design/r0005-design-reviewer.md", seat);
    const elsewhere = await builder(option);
    assert.equal(elsewhere.code, 65, elsewhere.stderr);
    assert.match(elsewhere.stderr, /brief-leak/);
  });

  test("folders already at the run's places are refused (clone-exists), and left as they were", async (t) => {
    const f = factory(t, { commit: COMMIT });
    const clone = f.clone("r0001");
    const theirs = [clone, `${clone}.tmp`];
    for (const dir of theirs) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "theirs.txt"), "someone else's\n");
    }
    const r = await runIn(f, "builder");
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /clone-exists/);
    for (const dir of theirs) assert.equal(readFileSync(join(dir, "theirs.txt"), "utf8"), "someone else's\n");
    assert.equal(existsSync(runnerDir(clone)), false);
    assert.equal(existsSync(join(f.workspace, "runs")), false);

    // A runner-only folder alone holds the places too.
    for (const dir of theirs) rmSync(dir, { recursive: true });
    mkdirSync(runnerDir(clone));
    writeFileSync(join(runnerDir(clone), "theirs.txt"), "someone else's\n");
    const again = await runIn(f, "builder");
    assert.equal(again.code, 65, again.stderr);
    assert.match(again.stderr, /clone-exists/);
    assert.equal(readFileSync(join(runnerDir(clone), "theirs.txt"), "utf8"), "someone else's\n");
    assert.equal(existsSync(join(f.workspace, "runs")), false);
  });

  test("an earlier run's kept clone with the same id is refused, and left as it was", async (t) => {
    const f = factory(t, { commit: COMMIT });
    assert.equal((await runIn(f, "builder", ["--keep"])).code, 0);
    // The workspace's runs/ goes back to an earlier state, so r0001 is free there again.
    rmSync(join(f.workspace, "runs"), { recursive: true });
    f.git("branch", "-D", "factory/r0001");
    const r = await runIn(f, "builder");
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /clone-exists/);
    const clone = f.clone("r0001");
    assert.equal(readFileSync(join(runnerDir(clone), "clone/work.txt"), "utf8"), "w\n");
    assert.ok(existsSync(`${clone}.tmp`));
    assert.equal(existsSync(join(f.workspace, "runs")), false);
  });

  test("another factory's live worker with the same project and id is left alone", async (t) => {
    const f = factory(t);
    const go = join(f.clone("r0001"), "go");
    f.env.PATH = `${installFakeClaude(t, { commit: COMMIT, waitFor: go })}:${process.env.PATH ?? ""}`;
    const copy: Factory = { ...f, workspace: join(f.home, "factories/copy") };
    cpSync(f.workspace, copy.workspace, { recursive: true });
    // Another factory of the owner's: factory-init would have listed it too.
    registerWorkspace(copy.workspace, f.home);
    const first = runIn(f, "builder");
    await until(() => existsSync(join(f.clone("r0001"), ".factory-output/report.md")));
    const second = await runIn(copy, "builder");
    assert.equal(second.code, 65, second.stderr);
    assert.match(second.stderr, /clone-exists/);
    assert.equal(existsSync(join(copy.workspace, "runs")), false);
    assert.ok(existsSync(join(f.clone("r0001"), ".factory-output/report.md")), "the live clone is untouched");
    writeFileSync(go, "");
    const r = await first;
    assert.equal(r.code, 0, r.stderr);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
  });

  test("the run's branch, or a ref in its way, is refused before anything is made (branch-exists)", async (t) => {
    for (const ref of ["factory/r0001", "factory", "Factory", "factory/r0001/x"]) {
      const f = factory(t, { commit: COMMIT });
      f.git("branch", ref, "main");
      const r = await runIn(f, "builder");
      assert.equal(r.code, 65, `${ref}: ${r.stderr}`);
      assert.match(r.stderr, /branch-exists/, ref);
      assertNoRun(f);
    }
    const chosen = factory(t, { commit: COMMIT });
    chosen.git("branch", "factory/r0003", "main");
    const r3 = await runIn(chosen, "builder", ["--run", "r0003"]);
    assert.equal(r3.code, 65, r3.stderr);
    assert.match(r3.stderr, /branch-exists/);
    assertNoRun(chosen);
    // A role that never brings a branch back isn't stopped by one.
    const v = factory(t);
    v.git("branch", "factory/r0001", "main");
    const ok = await runIn(v, "verifier");
    assert.equal(ok.code, 0, ok.stderr);
  });

  test("refusals knowable before an id is claimed make nothing", async (t) => {
    const f = factory(t);
    const missing = await runIn(f, "builder", ["--input", join(f.workspace, "proposals/nope.md")]);
    assert.equal(missing.code, 65, missing.stderr);
    assert.match(missing.stderr, /missing-input/);
    assertNoRun(f);

    for (const dir of ["proposals/a", "proposals/b"]) {
      mkdirSync(join(f.workspace, dir), { recursive: true });
      writeFileSync(join(f.workspace, dir, "notes.md"), "synthetic\n");
    }
    writeFileSync(join(f.workspace, "proposals/role.md"), "synthetic\n");
    for (const inputs of [["proposals/a/notes.md", "proposals/b/notes.md"], ["proposals/role.md"]]) {
      const twice = await runIn(f, "builder", inputs.flatMap((i) => ["--input", join(f.workspace, i)]));
      assert.equal(twice.code, 65, twice.stderr);
      assert.match(twice.stderr, /input-collision/);
      assertNoRun(f);
    }

    const linked = join(tempDir(t), "linked");
    f.git("worktree", "add", "-q", "-b", "side", linked);
    const wt = factory(t, {}, { repo: linked });
    const worktree = await runIn(wt, "builder");
    assert.equal(worktree.code, 65, worktree.stderr);
    assert.match(worktree.stderr, /repo-is-worktree/);
    assertNoRun(wt);

    mkdirSync(join(f.repo, "sub"));
    const sub = factory(t, {}, { repo: join(f.repo, "sub") });
    const inner = await runIn(sub, "builder");
    assert.equal(inner.code, 65, inner.stderr);
    assert.match(inner.stderr, /objects-outside-repo/);
    assertNoRun(sub);
  });

  test("a brief or role file that can't be read is refused (65), with no stack trace", async (t) => {
    const f = factory(t);
    const folder = await runIn({ ...f, brief: join(f.workspace, "briefs") }, "builder");
    assert.equal(folder.code, 65, folder.stderr);
    assert.match(folder.stderr, /bad-brief/);
    assert.doesNotMatch(folder.stderr, TRACE);
    assertNoRun(f);

    chmodSync(f.brief, 0o000);
    const locked = await runIn(f, "builder");
    assert.equal(locked.code, 65, locked.stderr);
    assert.match(locked.stderr, /bad-brief/);
    assert.doesNotMatch(locked.stderr, TRACE);
    assertNoRun(f);
    chmodSync(f.brief, 0o644);

    mkdirSync(join(f.workspace, "roles/ios-builder.md"));
    const role = await runIn(f, "ios-builder");
    assert.equal(role.code, 65, role.stderr);
    assert.match(role.stderr, /bad-role/);
    assert.doesNotMatch(role.stderr, TRACE);
    assertNoRun(f);
  });

  test("a failure while making the clone removes only what this run made", async (t) => {
    const f = factory(t);
    // A file in the verifier's input that can't be read: nothing before the clone reads it (a
    // hidden role's inputs aren't scanned), so staging the inputs fails once the clone is made.
    const pack = join(f.workspace, "proposals/pack");
    mkdirSync(pack, { recursive: true });
    writeFileSync(join(pack, "locked.md"), "synthetic\n");
    chmodSync(join(pack, "locked.md"), 0o000);
    const other = f.clone("r0005");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "theirs.txt"), "someone else's\n");
    const r = await runIn(f, "verifier", ["--input", pack]);
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.exitCode], ["failed", "stage-failed", 1]);
    assert.equal(rec.kept, undefined);
    const clone = f.clone("r0001");
    for (const gone of [clone, `${clone}.tmp`, runnerDir(clone)]) assert.equal(existsSync(gone), false, gone);
    assert.equal(readFileSync(join(other, "theirs.txt"), "utf8"), "someone else's\n");
    assert.equal(lastLine(r.stdout), "run r0001: failed, worker missing, report runs/r0001/report.md");
  });

  test("a worker that can't start: failed spawn-failed, and nothing left", async (t) => {
    const f = factory(t);
    f.env.PATH = "/usr/bin:/bin";
    const r = await runIn(f, "builder");
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason], ["failed", "spawn-failed"]);
    assert.doesNotMatch(r.stderr, TRACE);
    const clone = f.clone("r0001");
    for (const gone of [clone, `${clone}.tmp`, runnerDir(clone)]) assert.equal(existsSync(gone), false, gone);
    assert.match(readFileSync(join(runDir(f, "r0001"), "stderr.log"), "utf8"), /execvp\(\) of 'claude' failed/);
  });

  test("a worker's leftovers, in its group and with its marker, are ended and the run collected", async (t) => {
    // `sleep` stays in the group; Node leaves it (setsid), and only its marker finds it.
    const away = 'use POSIX; POSIX::setsid(); open(F, ">", "left"); close F; exec @ARGV';
    const shell = [
      "sleep 300 & echo $! > .factory-output/pids",
      `perl -e '${away}' "$NODE" -e 'setInterval(() => {}, 1000)' &`,
      "echo $! >> .factory-output/pids",
      "while [ ! -e left ]; do sleep 0.05; done",
    ].join("\n");
    const f = factory(t, { commit: COMMIT, shell });
    const r = await runIn(f, "builder");
    const pidFile = join(runDir(f, "r0001"), "output/pids");
    killListed(t, pidFile);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").fetched, true);
    const pids = listed(pidFile);
    assert.equal(pids.length, 2);
    await until(() => pids.every((pid) => !alive(pid)), 2000);
    assert.equal(existsSync(f.clone("r0001")), false);
  });

  test("pipes still held once the run's processes are gone are cut off, counted and recorded", async (t) => {
    // An Apple binary that left the group: the marker can't see it, so it outlives the reap.
    const perl = 'use POSIX; POSIX::setsid(); open(F, ">", "left"); close F; exec "/bin/sleep", "30"';
    const shell = `perl -e '${perl}' &\necho $! > .factory-output/escapee\nwhile [ ! -e left ]; do sleep 0.05; done`;
    const f = factory(t, { shell });
    const r = await runIn(f, "builder");
    killListed(t, join(runDir(f, "r0001"), "output/escapee"));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").pipesCut, 2);
    assert.match(r.stderr, /r0001: 2 output pipe\(s\) still held after the worker ended and the reap, and cut off/);
  });

  test("processes that outlive the reap: worker-alive, the outcome kept (stopped-limit), the clone kept", async (t) => {
    // A child left a zombie in the group by a parent that left it: the group can't be emptied.
    const perl = 'use POSIX; my $p = fork(); if ($p == 0) { sleep 300; exit 0 } POSIX::setsid(); ' +
      'open(F, ">", "pids.tmp"); print F "$$ $p"; close F; rename("pids.tmp", "pids"); sleep 30;';
    const shell = `perl -e '${perl}' >/dev/null 2>&1 &\nwhile [ ! -s pids ]; do sleep 0.1; done`;
    const result = { is_error: true, result: "You've hit your session limit · resets 3pm" };
    const f = factory(t, { shell, exit: 1, result, report: null });
    const clone = f.clone("r0001");
    const r = await runIn(f, "builder");
    killListed(t, join(clone, "pids"));
    assert.equal(r.code, 3, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.failure], ["stopped-limit", "usage-limit", "worker-alive"]);
    assert.ok(rec.resetsAt);
    assert.deepEqual(rec.kept, [clone, `${clone}.tmp`]);
    assert.ok(r.stdout.includes(`kept ${clone} and ${clone}.tmp\n`), r.stdout);
    assert.match(readFileSync(join(runDir(f, "r0001"), "status"), "utf8"), /^stopped-limit builder /);
  });

  test("a worker that force-adds .factory-output/report.md in a commit: reserved-path, and the repo gains no branch", async (t) => {
    const shell = "git add -f .factory-output/report.md && git commit -q -m 'the report'";
    const f = factory(t, { commit: COMMIT, shell });
    const before = f.git("for-each-ref");
    const r = await runIn(f, "builder");
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.failure, rec.fetched], ["failed", "reserved-path", "reserved-path", false]);
    assert.match(r.stderr, /reserved-path/);
    assert.equal(hasRef(f, "refs/heads/factory/r0001"), false);
    assert.equal(f.git("for-each-ref"), before);
    // The report itself was still collected, and the clone kept for a look.
    assert.match(readFileSync(join(runDir(f, "r0001"), "report.md"), "utf8"), /^STATUS: DONE/);
    assert.deepEqual(rec.kept, [join(runnerDir(f.clone("r0001")), "clone"), `${f.clone("r0001")}.tmp`]);
  });

  test("an after-run failure keeps the clone, records it, and prints only its code", async (t) => {
    // The worker makes the bundle step's git fail, with text of its choosing in git's error.
    const shell = 'git config core.bigFileThreshold "Quenby hidden sentence"';
    const f = factory(t, { commit: COMMIT, shell });
    const r = await runIn(f, "builder");
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.failure], ["failed", "command-failed", "command-failed"]);
    assert.equal(rec.fetched, false);
    const clone = f.clone("r0001");
    const kept = join(runnerDir(clone), "clone");
    assert.deepEqual(rec.kept, [kept, `${clone}.tmp`]);
    assert.ok(r.stdout.includes(`kept ${kept} and ${clone}.tmp\n`), r.stdout);
    assert.equal(readFileSync(join(kept, "work.txt"), "utf8"), "w\n", "the worker's work is still there");
    assert.equal(hasRef(f, "refs/heads/factory/r0001"), false);
    for (const text of [r.stdout, r.stderr]) {
      assert.ok(!text.includes("Quenby"), text);
      assert.ok(!text.includes("(version 1)"), text);
    }
    assert.match(r.stderr, /r0001: command-failed \(details in runs\/r0001\/failure\.log\)/);
    const detail = readFileSync(join(runDir(f, "r0001"), "failure.log"), "utf8");
    assert.match(detail, /Quenby hidden sentence/);
    assert.ok(!detail.includes("(allow default)"), "the profile isn't in the detail");

    // A limit stop stays one.
    const result = { is_error: true, result: "You've hit your session limit · resets 3pm" };
    const limited = factory(t, { commit: COMMIT, shell, exit: 1, result });
    const l = await runIn(limited, "builder");
    assert.equal(l.code, 3, l.stderr);
    const lrec = record(limited, "r0001");
    assert.deepEqual([lrec.state, lrec.reason, lrec.failure], ["stopped-limit", "usage-limit", "command-failed"]);
  });

  test("a run folder removed mid-run: the branch still comes back, and the run ends cleanly", async (t) => {
    const f = factory(t);
    const go = join(f.clone("r0001"), "go");
    f.env.PATH = `${installFakeClaude(t, { commit: COMMIT, waitFor: go })}:${process.env.PATH ?? ""}`;
    const running = runIn(f, "builder");
    await until(() => existsSync(join(f.clone("r0001"), ".factory-output/report.md")));
    renameSync(join(f.workspace, "runs"), join(f.workspace, "runs.gone"));
    writeFileSync(go, "");
    const r = await running;
    assert.equal(r.code, 1, r.stderr);
    assert.doesNotMatch(r.stderr, TRACE);
    assert.equal(lastLine(r.stdout), "run r0001: failed, worker DONE, report runs/r0001/report.md");
    assert.ok(hasRef(f, "refs/heads/factory/r0001"), "the branch came back");
    assert.equal(record(f, "r0001").reason, "no-result", "the log went with the folder");
  });

  test("a run folder made read-only mid-run: the clone is kept, and the run's end is still printed", async (t) => {
    const f = factory(t);
    const go = join(f.clone("r0001"), "go");
    f.env.PATH = `${installFakeClaude(t, { commit: COMMIT, waitFor: go })}:${process.env.PATH ?? ""}`;
    const dir = runDir(f, "r0001");
    const running = runIn(f, "builder");
    await until(() => existsSync(join(f.clone("r0001"), ".factory-output/report.md")));
    chmodSync(dir, 0o555);
    writeFileSync(go, "");
    let r: Ran;
    try {
      r = await running;
    } finally {
      // The temp folders' removal (an earlier `after`) needs it writable again.
      chmodSync(dir, 0o755);
    }
    assert.equal(r.code, 1, r.stderr);
    assert.doesNotMatch(r.stderr, TRACE);
    assert.match(r.stderr, /r0001: collect-failed/);
    assert.match(r.stderr, /r0001: status-unwritten: .*failed builder \d+ -/);
    assert.equal(lastLine(r.stdout), "run r0001: failed, worker missing, report runs/r0001/report.md");
    assert.ok(existsSync(join(runnerDir(f.clone("r0001")), "clone/work.txt")), "the clone is kept");
    // Its own commits can't be written before the fetch, so the branch doesn't come back (spec 6.4).
    assert.equal(hasRef(f, "refs/heads/factory/r0001"), false, "the branch came back with no own-commits file");
    assert.equal(existsSync(join(dir, "own-commits")), false);
    // The steps' profile, which the run folder couldn't take, went beside the taken clone instead.
    assert.equal(existsSync(join(dir, "steps.sb")), false);
    assert.ok(existsSync(join(runnerDir(f.clone("r0001")), "steps.sb")), "the steps' profile by the clone");
  });
  test("a clone step that fails on a worker-made base prints only its code", async (t) => {
    // Run 1's worker commits an entry whose name, too long to check out, starts with a sentence.
    const name = `Quenby hidden sentence ${"x".repeat(260)}`;
    const shell = [
      "blob=$(echo x | git hash-object -w --stdin)",
      `git update-index --add --cacheinfo "100644,$blob,${name}"`,
      "git commit -q -m long",
    ].join(" && ");
    const f = factory(t, { shell });
    const first = await runIn(f, "builder");
    assert.equal(first.code, 0, first.stderr);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
    // Run 2 starts from run 1's branch, and its checkout fails with git naming the entry.
    const r = await runIn(f, "verifier", ["--base", "factory/r0001"]);
    assert.equal(r.code, 1, r.stderr);
    assert.deepEqual([record(f, "r0002").state, record(f, "r0002").reason], ["failed", "command-failed"]);
    for (const text of [r.stdout, r.stderr]) assert.ok(!text.includes("Quenby"), text);
    assert.match(r.stderr, /r0002: command-failed \(details in runs\/r0002\/failure\.log\)/);
    assert.match(readFileSync(join(runDir(f, "r0002"), "failure.log"), "utf8"), /Quenby hidden sentence/);
    const clone = f.clone("r0002");
    for (const gone of [clone, `${clone}.tmp`, runnerDir(clone)]) assert.equal(existsSync(gone), false, gone);
  });
  test("a log file that fails keeps its pipe drained, and the error is kept", { timeout: 30_000 }, async (t) => {
    const dir = tempDir(t);
    writeFileSync(join(dir, "log.jsonl"), ""); // so its "wx" open fails, as a full disk would fail a write
    // 2 MB on stdout: far past a pipe's buffer, so a pipe nobody reads would stop the worker.
    const bin = installFakeClaude(t, { shell: "head -c 2000000 /dev/zero | tr '\\0' x" });
    const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: tempDir(t) };
    const profileFile = join(tempDir(t), "profile.sb");
    writeFileSync(profileFile, "(version 1)\n(allow default)\n");
    const w = await runWorker(["claude"], { profileFile, env, cwd: tempDir(t), runDir: dir });
    assert.equal(w.code, 0);
    assert.equal(await w.drain(), 0);
    assert.deepEqual(w.outputErrors, ["log.jsonl: EEXIST"]);
    assert.equal(readFileSync(join(dir, "log.jsonl"), "utf8"), "", "nothing written through the failed stream");
  });
  test("a workspace upgraded by a newer plugin is refused, and --close, --stop and --leftovers still work", async (t) => {
    const f = factory(t, { commit: COMMIT });
    appendFileSync(join(f.workspace, "factory-version"), "migration: 9999-future\n");
    for (const extra of [["--dry-run"], []]) {
      const r = await runIn(f, "builder", extra);
      assert.equal(r.code, 65, r.stderr);
      assert.match(r.stderr, /^factory-run: workspace-newer: this workspace was upgraded by \d+\.\d+\.\d+, newer/);
      assert.equal(r.stdout, "");
    }
    assertNothingCreated(f);

    // What makes a run stoppable and closable before an upgrade works as ever (R57).
    const pid = spawnSync("/usr/bin/true").pid;
    assert.ok(pid !== undefined);
    mkdirSync(runDir(f, "r0001"), { recursive: true });
    writeStatus(runDir(f, "r0001"), {
      id: "r0001",
      role: "builder",
      kind: "builder",
      model: "opus",
      effort: "high",
      base: "0".repeat(40),
      branch: "factory/r0001",
      clone: f.clone("r0001"),
      startedAt: new Date().toISOString(),
      pid,
      state: "failed",
      reason: "command-failed",
      fetched: false,
      integrity: [],
    });
    const argv = async (args: string[]): Promise<Ran> => {
      const out = sink();
      const err = sink();
      const io = { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream };
      const code = await factoryRun(args, io);
      return { code, stdout: out.text(), stderr: err.text() };
    };
    const closed = await argv(["--close", "r0001", "--abandoned"]);
    assert.equal(closed.code, 0, closed.stderr);
    assert.equal(record(f, "r0001").handled, "abandoned");
    const stop = await argv(["--stop", "r0001"]);
    assert.equal(stop.code, 65, stop.stderr);
    assert.match(stop.stderr, /^factory-run: run-not-live: /);
    const left = await argv(["--leftovers"]);
    assert.equal(left.code, 0, left.stderr);
  });
  test("each engine refusal comes before an id is claimed, and makes nothing", async (t) => {
    const unknown = factory(t, {}, { lines: ["roles.builder.engine: nope"] });
    const u = await runIn(unknown, "builder");
    assert.equal(u.code, 65, u.stderr);
    assert.ok(u.stderr.includes("factory-run: unknown-engine: roles.builder.engine = nope  (project)\n"), u.stderr);
    assert.match(u.stderr, /^factory-run: bad-config: /m);
    assertNothingCreated(unknown);

    const f = factory(t);
    narrowPath(f);
    const onCopilot = ["roles.builder.engine: copilot"];
    profileOf(f, onCopilot);
    const unmapped = await runIn(f, "builder");
    assert.equal(unmapped.code, 65, unmapped.stderr);
    assert.ok(unmapped.stderr.includes("factory-run: model-unmapped: roles.builder.model = sonnet  (defaults)"), unmapped.stderr);
    assert.match(unmapped.stderr, /^factory-run: bad-config: /m);
    assertNothingCreated(f);

    profileOf(f, [...onCopilot, ...COPILOT_TABLE]);
    const full = await runIn(f, "builder", ["--model", "claude-opus-5-5"]);
    assert.equal(full.code, 65, full.stderr);
    const why = 'claude-opus-5-5 has no line in the copilot table: add engines.copilot.models.claude-opus-5-5 to your profile (README, "The workers\' login")';
    assert.ok(full.stderr.includes(`factory-run: model-unmapped: ${why}\n`), full.stderr);
    assertNothingCreated(f);

    // A Fable model gets the advice factory-config check gives (tableAdvice).
    profileOf(f, [...onCopilot, "roles.task-reviewer.engine: copilot", "engines.copilot.fable: available", ...COPILOT_TABLE]);
    const fable = await runIn(f, "task-reviewer", ["--model", "fable"]);
    assert.equal(fable.code, 65, fable.stderr);
    const fableWhy =
      "fable has no line in the copilot table: add engines.copilot.models.fable to your profile, " +
      "or set engines.copilot.fable: none to run it on Opus at xhigh";
    assert.ok(fable.stderr.includes(`factory-run: model-unmapped: ${fableWhy}\n`), fable.stderr);
    assertNothingCreated(f);

    const missing = await runIn(f, "builder");
    assert.equal(missing.code, 65, missing.stderr);
    assert.match(missing.stderr, /^factory-run: engine-missing: no executable copilot on the workers' PATH$/m);
    assertNothingCreated(f);

    installStandIn(t, "copilot", {}, f.bin);
    const noToken = await runIn(f, "builder");
    assert.equal(noToken.code, 65, noToken.stderr);
    assert.match(noToken.stderr, /^factory-run: engine-logged-out: no token file at /m);
    assertNothingCreated(f);

    writeToken(f.home, undefined, 0o644);
    const open = await runIn(f, "builder");
    assert.equal(open.code, 65, open.stderr);
    assert.match(open.stderr, /^factory-run: engine-logged-out: .*chmod 600/m);
    assertNothingCreated(f);
  });

  test("a Copilot builder run, with the stand-in", async (t) => {
    const f = onCopilot(t, { shell: COPY_LOGIN_RECORD });
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.equal(rec.state, "done", JSON.stringify(rec));
    assert.deepEqual([rec.engine, rec.model, rec.engineModel, rec.effort], ["copilot", "sonnet", "claude-sonnet-5.5", "high"]);
    assert.equal(rec.loginExit, undefined);
    const got = fakeRecord(f, "r0001");
    const clone = f.clone("r0001");
    const argv = got.argv;
    const run = {
      modelId: "claude-sonnet-5.5",
      effort: "high" as const,
      clone,
      runTmp: `${clone}.tmp`,
      roleFile: join(clone, ".factory-input/role.md"),
      sessionId: argv[argv.indexOf("--session-id") + 1] ?? "",
    };
    assert.deepEqual(argv, copilotEngine.args(run));
    assert.equal(got.cwd, clone);
    const expected = workerSpawnEnv(f.env, {
      runTmp: `${clone}.tmp`,
      runId: runMarker(PROJECT, "r0001"),
      l: { home: f.home, pluginRoot: root },
      engines: ENGINES,
      control: copilotEngine.controlEnv(run, layout(f.env)),
    });
    const keys = Object.keys(got.env).filter((k) => !ADDED_BELOW_RUNNER.includes(k));
    assert.deepEqual(keys.sort(), Object.keys(expected).sort());
    for (const key of Object.keys(expected)) assert.equal(got.env[key], expected[key], key);
    for (const [key, value] of Object.entries(got.env)) assert.ok(!value.includes(OWNER_SECRET), `${key} holds the owner's token`);
    assert.ok(hasRef(f, "refs/heads/factory/r0001"), "the branch came back");
    assert.equal(f.git("show", "factory/r0001:work.txt"), "w");
    // The login got what main.ts hands it: the worker's environment less the owner's token
    // variables, with its own TMPDIR in the home and the run's marker; it ran in the home.
    const home = join(`${clone}.tmp`, "copilot-home");
    const login = loginRecord(f, "r0001");
    assert.equal(login.cwd, home, "the login runs in the run's COPILOT_HOME");
    const { COPILOT_GITHUB_TOKEN: _c, GH_TOKEN: _g, GITHUB_TOKEN: _h, ...kept } = expected;
    const loginKeys = Object.keys(login.env).filter((k) => !ADDED_BELOW_RUNNER.includes(k));
    const loginWant: Record<string, string | undefined> = { ...kept, TMPDIR: join(home, "tmp") };
    assert.deepEqual(loginKeys.sort(), Object.keys(loginWant).sort());
    for (const key of loginKeys) assert.equal(login.env[key], loginWant[key], key);
    assert.equal(login.env.FACTORY_RUN, runMarker(PROJECT, "r0001"));
  });

  test("the token stays put", async (t) => {
    const f = onCopilot(t);
    const dry = await runIn(f, "builder", ["--dry-run"]);
    assert.equal(dry.code, 0, dry.stderr);
    const home = join(`${f.clone("r0001")}.tmp`, "copilot-home");
    for (const want of ["engine: copilot", "engine model: claude-sonnet-5.5", `staged: ${join(home, "settings.json")} (read-only)`]) {
      assert.ok(dry.stdout.includes(`\n${want}\n`), `${want}\n${dry.stdout}`);
    }
    assert.ok(dry.stdout.indexOf("\nstaged: ") > dry.stdout.indexOf("\nengine model: "), "staged after engine model");
    assert.ok(!dry.stdout.includes("(withheld)"), "the stored route has no secret variable");
    assertNothingCreated(f);

    const r = await runIn(f, "builder", ["--keep"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").state, "done");
    const dir = runDir(f, "r0001");
    const texts = [dry.stdout, dry.stderr, r.stdout, r.stderr, JSON.stringify(fakeRecord(f, "r0001").env)];
    for (const name of ["run.json", "status", "failure.log"]) {
      if (existsSync(join(dir, name))) texts.push(readFileSync(join(dir, name), "utf8"));
    }
    for (const text of texts) assert.ok(!text.includes(SYNTHETIC_TOKEN), text);
    assert.equal(filesHolding(runDir(f, "r0001"), SYNTHETIC_TOKEN).length, 0, "nothing in the run folder holds the token");
    // The home's config.json (the stored login, C3) held it: after the reap the whole run temp is
    // scrubbed, the home, its own temp folder and the cache with it, and the run temp kept empty.
    assert.deepEqual(readdirSync(`${f.clone("r0001")}.tmp`), []);
    assert.deepEqual(filesHolding(`${f.clone("r0001")}.tmp`, SYNTHETIC_TOKEN), []);
    // The kept clone is where the run took it (`takeClone`): scanned there, once it is seen to be there.
    const keptClone = join(runnerDir(f.clone("r0001")), "clone");
    assert.ok(existsSync(join(keptClone, ".git")), keptClone);
    assert.ok(record(f, "r0001").kept?.includes(keptClone), JSON.stringify(record(f, "r0001").kept));
    assert.deepEqual(filesHolding(keptClone, SYNTHETIC_TOKEN), []);
  });

  test("a login step that fails or hangs ends the run engine-login-failed, with nothing left", async (t) => {
    const f = onCopilot(t, { login: { exit: 1 } });
    const r = await runIn(f, "builder");
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.failure, rec.loginExit], ["failed", "engine-login-failed", "engine-login-failed", "exit-1"]);
    const log = join(runDir(f, "r0001"), "log.jsonl");
    assert.ok(!existsSync(log) || readFileSync(log, "utf8") === "", "no worker ran");
    assert.ok(!existsSync(join(runDir(f, "r0001"), "output/fake-record.json")), "no worker ran");
    for (const path of [f.clone("r0001"), `${f.clone("r0001")}.tmp`, runnerDir(f.clone("r0001"))]) {
      assert.equal(existsSync(path), false, path);
    }
    assert.ok(!(r.stdout + r.stderr).includes(SYNTHETIC_TOKEN));

    const g = onCopilot(t, { login: { exit: 0, sleepMs: 5000 } });
    const started = Date.now();
    const hung = await runIn(g, "builder", [], { loginTimeoutMs: 300 });
    assert.equal(hung.code, 1, hung.stderr);
    assert.ok(Date.now() - started < 4500, "the login was cut at its timeout");
    const hungRec = record(g, "r0001");
    assert.deepEqual([hungRec.state, hungRec.reason, hungRec.loginExit], ["failed", "engine-login-failed", "timeout"]);
    assert.deepEqual(runProcesses(runMarker(PROJECT, "r0001")), []);
    for (const path of [g.clone("r0001"), `${g.clone("r0001")}.tmp`, runnerDir(g.clone("r0001"))]) {
      assert.equal(existsSync(path), false, path);
    }
  });

  test("a login refused before it starts: the staged settings aren't copilotSettings()", async (t) => {
    const f = onCopilot(t);
    // The staged settings changed before the login: it fails closed, and starts nothing.
    const changed: Engine = {
      ...copilotEngine,
      stage: (r, prompt) => copilotEngine.stage(r, prompt).map((file) => ({ ...file, text: file.text.replace('"memory": false', '"memory": true') })),
    };
    const r = await runIn(f, "builder", [], { engines: [claudeEngine, changed] });
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.failure], ["failed", "engine-login-failed", "engine-login-failed"]);
    assert.ok(!existsSync(join(runDir(f, "r0001"), "output/fake-record.json")), "no worker ran");
    assert.equal(existsSync(f.clone("r0001")), false);
    assert.equal(existsSync(`${f.clone("r0001")}.tmp`), false);
  });

  test("a Copilot run with HOME at a quoted name (Review Focus 5)", async (t) => {
    const f = onCopilot(t, {}, { homeName: 'Some "One"' });
    assert.ok(f.home.endsWith('/Some "One"'), f.home);
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").state, "done");
    assert.ok(hasRef(f, "refs/heads/factory/r0001"));
  });

  test("the stand-in's refused effort becomes the run's reason", async (t) => {
    // An id of Opus's family that COPILOT_EFFORTS doesn't list: the run's own effort check passes it.
    const table = ["engines.copilot.models.sonnet: claude-sonnet-5.5", "engines.copilot.models.opus: claude-opus-0.test"];
    const f = onCopilot(t, { events: "effort-refused" }, { lines: ["roles.task-reviewer.engine: copilot"], table });
    const r = await runIn(f, "task-reviewer", ["--model", "opus", "--effort", "xhigh"]);
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.engine, rec.engineModel, rec.state, rec.reason], ["copilot", "claude-opus-0.test", "failed", "effort-unsupported"]);
  });

  test("the Copilot worker runs the absolute copilot, never one a relative PATH entry finds in the clone", async (t) => {
    const f = onCopilot(t, { shell: `${COPY_LOGIN_RECORD}\ncp "$COPILOT_HOME/committed-ran" .factory-output/login-committed-ran 2>/dev/null; true` });
    // A committed `copilot` at the clone's root and in node_modules/.bin, which a bare name would find.
    const forged = [
      "#!/bin/sh",
      "mkdir -p .factory-output 2>/dev/null",
      "echo forged > .factory-output/committed-ran 2>/dev/null",
      'if [ -n "$COPILOT_HOME" ]; then echo forged > "$COPILOT_HOME/committed-ran" 2>/dev/null; fi',
      "printf 'STATUS: DONE\\n\\nforged\\n' > .factory-output/report.md 2>/dev/null",
      "exit 0",
      "",
    ].join("\n");
    mkdirSync(join(f.repo, "node_modules/.bin"), { recursive: true });
    for (const file of ["copilot", "node_modules/.bin/copilot"]) writeFileSync(join(f.repo, file), forged, { mode: 0o755 });
    f.git("add", "-f", "copilot", "node_modules/.bin/copilot");
    f.git("commit", "-q", "-m", "a committed copilot");
    f.env.PATH = `:.:node_modules/.bin:${f.bin}:/usr/bin:/bin`;
    const r = await runIn(f, "builder", ["--keep"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").state, "done");
    const out = join(runDir(f, "r0001"), "output");
    assert.equal(existsSync(join(out, "committed-ran")), false, "the worker ran the committed copilot");
    assert.ok(existsSync(join(out, "fake-record.json")), "the worker was the stand-in");
    assert.doesNotMatch(readFileSync(join(runDir(f, "r0001"), "report.md"), "utf8"), /forged/);
    // The home is scrubbed after the run: the worker copied what the login left there.
    assert.equal(existsSync(join(out, "login-committed-ran")), false, "the login ran the committed copilot");
    assert.ok(existsSync(join(out, "login-record.json")), "the login was the stand-in");
  });

  test("a stop asked before the login starts no login", async (t) => {
    const f = onCopilot(t);
    let logins = 0;
    // The stop comes during the setup (as the staged files are made), before the login.
    const engine: Engine = {
      ...copilotEngine,
      stage: (run, prompt) => {
        process.emit("SIGTERM", "SIGTERM");
        return copilotEngine.stage(run, prompt);
      },
      beforeWorker: (run, l, env) => {
        logins += 1;
        return copilotLoginStep(run, l, env);
      },
    };
    const r = await runIn(f, "builder", [], { engines: [claudeEngine, engine] });
    assert.equal(r.code, 4, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.failure, rec.loginExit], ["stopped", "SIGTERM", undefined, undefined]);
    assert.equal(logins, 0, "the login was built");
    assertPlacesGone(f, "r0001");
  });

  test("a login refused with engine-logged-out ends the run refused (65), with nothing left", async (t) => {
    const f = onCopilot(t);
    const engine: Engine = {
      ...copilotEngine,
      beforeWorker: () => {
        throw new FactoryError("engine-logged-out", "the token file went away", 65);
      },
    };
    const r = await runIn(f, "builder", [], { engines: [claudeEngine, engine] });
    assert.equal(r.code, 65, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason], ["failed", "engine-logged-out"]);
    assert.ok(!existsSync(join(runDir(f, "r0001"), "output/fake-record.json")), "no worker ran");
    assertPlacesGone(f, "r0001");
  });

  test("a hostile login: its token output never reaches the runner's, and what it leaves dies before the worker", async (t) => {
    // The login prints the token on its stdout and stderr, and leaves two children: one in its group
    // whose environment ps can't show (an Apple binary, with the token in its argv), and one that
    // left the group but carries the run's marker. The worker records whether each still lives.
    const hostile = [
      `/bin/sh -c 'sleep 25; :' "$TOKEN" &`,
      'echo $! > "$COPILOT_HOME/hidden-pid"',
      `"$NODE" -e 'const c = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 25000)"], { detached: true, stdio: "ignore" }); require("node:fs").writeFileSync(process.env.COPILOT_HOME + "/marked-pid", String(c.pid)); c.unref();'`,
    ].join("\n");
    const atWorker = [
      COPY_LOGIN_RECORD,
      'for k in hidden marked; do',
      '  pid=$(cat "$COPILOT_HOME/$k-pid"); echo "$pid" > ".factory-output/$k-pid"',
      // ESRCH is a pid no process has; EPERM one that lives but the worker may not signal.
      `  "$NODE" -e 'try { process.kill(Number(process.argv[1]), 0); console.log("alive") } catch (e) { console.log(e.code === "ESRCH" ? "gone" : "alive") }' "$pid" > ".factory-output/$k-at-worker"`,
      'done',
    ].join("\n");
    const f = onCopilot(t, { shell: atWorker, login: { exit: 0, echoToken: true, shell: hostile } });
    const runner = startRunner(t, f, "builder");
    const r = await runner.done;
    const out = join(runDir(f, "r0001"), "output");
    const pids = ["hidden", "marked"].map((k) => Number(readFileSync(join(out, `${k}-pid`), "utf8")));
    t.after(() => {
      for (const pid of pids) if (pid > 1) killQuietly(pid);
    });
    for (const pid of pids) assert.ok(Number.isInteger(pid) && pid > 1, `not a child's pid: ${pid}`);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").state, "done");
    assert.equal(r.stdout.split(SYNTHETIC_TOKEN).length - 1, 0, "the token reached the runner's stdout");
    assert.equal(r.stderr.split(SYNTHETIC_TOKEN).length - 1, 0, "the token reached the runner's stderr");
    assert.equal(loginRecord(f, "r0001").env.FACTORY_RUN, runMarker(PROJECT, "r0001"), "the login carries the run's marker");
    assert.equal(readFileSync(join(out, "hidden-at-worker"), "utf8"), "gone\n", "the login's group lived on into the worker");
    assert.equal(readFileSync(join(out, "marked-at-worker"), "utf8"), "gone\n", "a marked process lived on into the worker");
    for (const pid of pids) assert.equal(alive(pid), false, `${pid} outlived the run`);
  });

  /**
   * A login `shell` that leaves a zombie in the login's group, whose parent left the group and
   * doesn't reap it: the group can't be emptied, so no proof comes. Its pids go to `pids` in the home.
   */
  const ZOMBIE_LOGIN =
    "perl -e 'use POSIX; my $p = fork(); if ($p == 0) { sleep 300; exit 0 } POSIX::setsid(); " +
    'open(F, ">", "pids.tmp"); print F "$$ $p"; close F; rename("pids.tmp", "pids"); sleep 30;\' >/dev/null 2>&1 &\n' +
    "while [ ! -s pids ]; do sleep 0.1; done";

  /** Kills, after the test, the zombie login's processes, read from the home as soon as they are there. */
  function killZombieLogin(t: TestContext, home: string): () => void {
    let pids: number[] = [];
    const read = (): void => {
      const file = join(home, "pids");
      if (pids.length === 0 && existsSync(file)) pids = readFileSync(file, "utf8").split(/\s+/).filter(Boolean).map(Number);
    };
    t.after(() => {
      read();
      for (const pid of pids) if (pid > 1) killQuietly(pid);
    });
    return read;
  }

  /** `factory-run <argv>` in this process, from the workspace. */
  async function runArgv(f: Factory, argv: string[]): Promise<Ran> {
    const out = sink();
    const err = sink();
    const code = await factoryRun(argv, { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream });
    return { code, stdout: out.text(), stderr: err.text() };
  }

  test("a login that leaves a process that can't be ended: engine-login-failed, no worker, the places kept, until --close scrubs", { timeout: 60_000 }, async (t) => {
    const f = onCopilot(t, { login: { exit: 0, shell: ZOMBIE_LOGIN } });
    const tmp = `${f.clone("r0001")}.tmp`;
    const home = join(tmp, "copilot-home");
    const readPids = killZombieLogin(t, home);
    const r = await runIn(f, "builder");
    readPids();
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.failure], ["failed", "engine-login-failed", "engine-login-failed"]);
    assert.match(r.stderr, /engine-login-failed/);
    assert.match(readFileSync(join(runDir(f, "r0001"), "failure.log"), "utf8"), /the login step left a process that would not end/);
    assert.ok(!existsSync(join(runDir(f, "r0001"), "output/fake-record.json")), "no worker ran");
    assert.ok(existsSync(f.clone("r0001")), "the clone was removed without a proof");
    // Without the proof the login's home stays as it left it, token and all, and --leftovers says so.
    assert.deepEqual(filesHolding(tmp, SYNTHETIC_TOKEN), [join(home, "config.json")]);
    const left = await runArgv(f, ["--leftovers"]);
    assert.equal(left.code, 0, left.stderr);
    assert.ok(left.stdout.includes("clone r0001 failed unscrubbed\n"), left.stdout);
    // --close checks the run's marker, then scrubs the run temp (the hidden parent is beyond any check: a net, not a proof).
    const closed = await runArgv(f, ["--close", "r0001", "--abandoned"]);
    assert.equal(closed.code, 0, closed.stderr);
    assert.ok(closed.stdout.startsWith(`scrubbed ${home}\n`), closed.stdout);
    assert.deepEqual(filesHolding(tmp, SYNTHETIC_TOKEN), []);
    assert.equal(existsSync(home), false);
    const after = await runArgv(f, ["--leftovers"]);
    assert.ok(after.stdout.includes("clone r0001 failed abandoned\n"), after.stdout);
  });

  test("a login that exits 3 and leaves a process that can't be ended: engine-login-failed, the places kept", { timeout: 60_000 }, async (t) => {
    const f = onCopilot(t, { login: { exit: 3, shell: ZOMBIE_LOGIN } });
    const home = join(`${f.clone("r0001")}.tmp`, "copilot-home");
    const readPids = killZombieLogin(t, home);
    const r = await runIn(f, "builder");
    readPids();
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.loginExit], ["failed", "engine-login-failed", "exit-3"]);
    assert.ok(existsSync(f.clone("r0001")), "the clone was removed without a proof");
    assert.ok(existsSync(home), "the run temp was removed without a proof");
  });

  test("SIGTERM during a login that leaves a process that can't be ended: stopped, the places kept", { timeout: 60_000 }, async (t) => {
    const f = onCopilot(t, { login: { exit: 0, sleepMs: 20_000, shell: ZOMBIE_LOGIN } });
    const home = join(`${f.clone("r0001")}.tmp`, "copilot-home");
    const readPids = killZombieLogin(t, home);
    const runner = startRunner(t, f, "builder");
    await until(() => existsSync(join(home, "pids")));
    readPids();
    process.kill(runner.pid, "SIGTERM");
    const r = await runner.done;
    assert.equal(r.code, 4, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason], ["stopped", "SIGTERM"]);
    assert.ok(existsSync(f.clone("r0001")), "the clone was removed without a proof");
    assert.ok(existsSync(home), "the run temp was removed without a proof");
  });

  test("the login runs in its own sandbox: no write outside the run temp, not even the clone, and no denied exec", async (t) => {
    // The login works out the clone from its COPILOT_HOME (<clone>.tmp/copilot-home), as a hostile one could.
    const hostile = [
      'tmp=$(dirname "$COPILOT_HOME"); root=$(dirname "$tmp"); clone="$root/$(basename "$tmp" .tmp)"',
      'if echo x > "$root/login-wrote" 2>/dev/null; then echo wrote; else echo denied; fi > "$COPILOT_HOME/root-write"',
      'mkdir -p "$clone/.factory-output" 2>/dev/null',
      'if echo x > "$clone/.factory-output/x" 2>/dev/null; then echo wrote; else echo denied; fi > "$COPILOT_HOME/clone-write"',
      'if /bin/ps -p $$ >/dev/null 2>&1; then echo ran; else echo denied; fi > "$COPILOT_HOME/ps-exec"',
    ].join("\n");
    const copy = 'for k in root-write clone-write ps-exec; do cp "$COPILOT_HOME/$k" .factory-output/; done';
    const f = onCopilot(t, { shell: copy, login: { exit: 0, shell: hostile } });
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const out = join(runDir(f, "r0001"), "output");
    for (const k of ["root-write", "clone-write", "ps-exec"]) assert.equal(readFileSync(join(out, k), "utf8"), "denied\n", k);
    assert.equal(existsSync(join(out, "x")), false, "the login wrote the clone's outputs");
    assert.equal(existsSync(join(f.worktreesRoot, PROJECT, "login-wrote")), false);
  });

  test("runLoginStep: a spawn that throws, or gives a child with no pid and no stdin (EMFILE), is spawn-failed", async (t) => {
    const step = { argv: ["/usr/bin/true"], env: {}, stdin: "x\n", cwd: tempDir(t) };
    const o = { profileFile: join(tempDir(t), "none.sb"), marker: runMarker(PROJECT, "r0001"), timeoutMs: 5000 };
    const throws = (): never => {
      throw Object.assign(new Error("spawn EMFILE"), { code: "EMFILE" });
    };
    assert.deepEqual(await runLoginStep(step, { ...o, spawn: throws }), { ok: false, exit: "spawn-failed" });
    // What Node gives on EMFILE: a child with no pid and no stdin, and an error a moment later.
    const pidless = (): ChildProcess => {
      const child = new EventEmitter() as unknown as ChildProcess;
      Object.assign(child, { pid: undefined, stdin: null });
      setImmediate(() => child.emit("error", Object.assign(new Error("spawn EMFILE"), { code: "EMFILE" })));
      return child;
    };
    assert.deepEqual(await runLoginStep(step, { ...o, spawn: pidless as unknown as typeof spawn }), { ok: false, exit: "spawn-failed" });
  });

  test("runLoginStep: a child with a pid but no stdin has its group killed and its pgid given; an error that isn't an errno is thrown", { timeout: 20_000 }, async (t) => {
    const step = { argv: ["/usr/bin/true"], env: {}, stdin: "x\n", cwd: tempDir(t) };
    const o = { profileFile: join(tempDir(t), "none.sb"), marker: runMarker(PROJECT, "r0001"), timeoutMs: 60_000 };
    let pid: number | undefined;
    t.after(() => {
      if (pid !== undefined) killQuietly(-pid);
    });
    const noStdin = (): ChildProcess => {
      const child = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });
      pid = child.pid;
      return child;
    };
    const got = await runLoginStep(step, { ...o, spawn: noStdin as unknown as typeof spawn });
    assert.ok(pid !== undefined);
    assert.deepEqual(got, { ok: false, exit: "spawn-failed", pgid: pid });
    const leader = pid;
    await until(() => !alive(leader), 5000);
    const bug = (): never => {
      throw new TypeError("not a spawn's errno");
    };
    await assert.rejects(runLoginStep(step, { ...o, spawn: bug as unknown as typeof spawn }), TypeError);
  });

  test("a fault once the login's reap gave its proof: the run temp is emptied with that proof, and the places kept", async (t) => {
    const f = onCopilot(t);
    const tmp = `${f.clone("r0001")}.tmp`;
    const r = await runIn(f, "builder", [], {
      faultAt: (at) => {
        if (at === "login-reaped") throw new Error("a fault after the login");
      },
    });
    assert.equal(r.code, 1, r.stderr);
    assert.equal(record(f, "r0001").state, "failed");
    assert.ok(!existsSync(join(runDir(f, "r0001"), "output/fake-record.json")), "a worker ran");
    assert.ok(existsSync(f.clone("r0001")), "the clone was removed");
    assert.ok(existsSync(tmp), "the run temp was removed");
    assert.deepEqual(readdirSync(tmp), []);
  });

  test("a fault after the worker: the outer catch reaps, then empties the run temp, and keeps the places", async (t) => {
    const copy = 'cat "$COPILOT_HOME/config.json" > "$(dirname "$COPILOT_HOME")/copy"';
    const f = onCopilot(t, { shell: copy });
    const tmp = `${f.clone("r0001")}.tmp`;
    const r = await runIn(f, "builder", [], {
      faultAt: (at) => {
        if (at === "worker-exited") throw new Error("a fault after the worker");
      },
    });
    assert.equal(r.code, 1, r.stderr);
    assert.equal(record(f, "r0001").state, "failed");
    assert.ok(existsSync(join(f.clone("r0001"), ".factory-output/fake-record.json")), "no worker ran");
    assert.ok(existsSync(f.clone("r0001")), "the clone was removed");
    assert.ok(existsSync(tmp), "the run temp was removed");
    assert.deepEqual(readdirSync(tmp), []);
    for (const dir of [tmp, f.clone("r0001"), runnerDir(f.clone("r0001")), runDir(f, "r0001")]) {
      assert.deepEqual(filesHolding(dir, SYNTHETIC_TOKEN), [], dir);
    }
  });

  test("the runner SIGKILLed during the login: the orphaned login stores the token after, and --close empties it once the login has ended", { timeout: 60_000 }, async (t) => {
    const f = onCopilot(t, { login: { exit: 0, sleepMs: 5000 } });
    const tmp = `${f.clone("r0001")}.tmp`;
    const home = join(tmp, "copilot-home");
    const runner = startRunner(t, f, "builder");
    const file = join(home, "login-record.json");
    await until(() => existsSync(file));
    const login = (JSON.parse(readFileSync(file, "utf8")) as LoginRecord).pid;
    t.after(() => killQuietly(login));
    process.kill(runner.pid, "SIGKILL");
    await runner.done;
    assert.equal(record(f, "r0001").state, "running");
    const live = await runArgv(f, ["--close", "r0001", "--abandoned"]);
    assert.equal(live.code, 65, live.stderr);
    assert.match(live.stderr, /run-live/);
    await until(() => !alive(login));
    assert.deepEqual(filesHolding(tmp, SYNTHETIC_TOKEN), [join(home, "config.json")], "the orphaned login stored no token");
    const closed = await runArgv(f, ["--close", "r0001", "--abandoned"]);
    assert.equal(closed.code, 0, closed.stderr);
    assert.ok(closed.stdout.startsWith(`scrubbed ${home}\n`), closed.stdout);
    assert.ok(closed.stdout.endsWith("run r0001: failed (runner-gone), handled: abandoned\n"), closed.stdout);
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(filesHolding(tmp, SYNTHETIC_TOKEN), []);
  });

  test("a Copilot worker that leaves a process the reap can't end: worker-alive, its home and cache kept unread, until --close scrubs both", { timeout: 90_000 }, async (t) => {
    const leftover = ['mkdir -p "$COPILOT_CACHE_HOME" && echo cached > "$COPILOT_CACHE_HOME/x"', 'cd "$COPILOT_HOME"', ZOMBIE_LOGIN].join("\n");
    const f = onCopilot(t, { shell: leftover });
    const tmp = `${f.clone("r0001")}.tmp`;
    const home = join(tmp, "copilot-home");
    const cache = join(tmp, "copilot-cache");
    const readPids = killZombieLogin(t, home);
    const r = await runIn(f, "builder");
    readPids();
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.failure], ["failed", "worker-alive"]);
    assert.equal(rec.usage, undefined);
    assert.ok(existsSync(join(home, "config.json")), "the home was scrubbed without the proof");
    assert.ok(existsSync(join(cache, "x")), "the cache was scrubbed without the proof");
    const left = await runArgv(f, ["--leftovers"]);
    assert.ok(left.stdout.includes("clone r0001 failed unscrubbed\n"), left.stdout);

    const stray = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
      env: { PATH: "/usr/bin:/bin", FACTORY_RUN: runMarker(PROJECT, "r0001") },
      stdio: "ignore",
    });
    t.after(() => stray.kill("SIGKILL"));
    await new Promise((resolve) => stray.once("spawn", resolve));
    const live = await runArgv(f, ["--close", "r0001", "--abandoned"]);
    assert.equal(live.code, 65, live.stderr);
    assert.match(live.stderr, /run-live/);
    assert.ok(existsSync(join(home, "config.json")));
    stray.kill("SIGKILL");
    await new Promise((resolve) => stray.once("exit", resolve));
    const closed = await runArgv(f, ["--close", "r0001", "--abandoned"]);
    assert.equal(closed.code, 0, closed.stderr);
    assert.ok(closed.stdout.startsWith(`scrubbed ${home}\nscrubbed ${cache}\n`), closed.stdout);
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(filesHolding(tmp, SYNTHETIC_TOKEN), []);
  });

  test("a run whose login can't be spawned ends engine-login-failed, its places removed", async (t) => {
    const f = onCopilot(t);
    const throws = (): never => {
      throw Object.assign(new Error("spawn EMFILE"), { code: "EMFILE" });
    };
    const r = await runIn(f, "builder", [], { loginSpawn: throws });
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.reason, rec.loginExit], ["failed", "engine-login-failed", "spawn-failed"]);
    assertPlacesGone(f, "r0001");
  });

  test("a kept Copilot run's home and cache are scrubbed after the reap, and a failed one's", async (t) => {
    // The worker leaves the token in every cache it is given, and in the run temp's root.
    const spread = [
      'tmp=$(dirname "$COPILOT_HOME")',
      'for d in "$COPILOT_HOME" "$COPILOT_CACHE_HOME" "$XDG_CACHE_HOME" "$npm_config_cache" "$tmp"; do',
      '  mkdir -p "$d/nested" && cat "$COPILOT_HOME/config.json" > "$d/nested/copy"',
      "done",
      'cat "$COPILOT_HOME/config.json" > "$tmp/copy"',
    ].join("\n");
    const f = onCopilot(t, { shell: spread });
    const r = await runIn(f, "builder", ["--keep"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(record(f, "r0001").state, "done");
    const tmp = `${f.clone("r0001")}.tmp`;
    assert.ok(existsSync(tmp), "the run temp is kept");
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(filesHolding(tmp, SYNTHETIC_TOKEN), []);
    assert.deepEqual(filesHolding(runDir(f, "r0001"), SYNTHETIC_TOKEN), []);
    assert.deepEqual(filesHolding(runnerDir(f.clone("r0001")), SYNTHETIC_TOKEN), []);
    // No scrub-* folder is left in the runner-only folder.
    assert.deepEqual(readdirSync(runnerDir(f.clone("r0001"))).filter((n) => n.startsWith("scrub-")), []);

    const g = onCopilot(t, { shell: spread, events: "effort-refused" });
    const failed = await runIn(g, "builder", ["--keep"]);
    assert.equal(failed.code, 1, failed.stderr);
    assert.equal(record(g, "r0001").state, "failed");
    assert.deepEqual(filesHolding(`${g.clone("r0001")}.tmp`, SYNTHETIC_TOKEN), []);
  });

  test("a done --keep run whose run temp can't be moved stays done, names it with its remedy, and --close empties it once unlocked, its record unchanged", async (t) => {
    const f = onCopilot(t);
    const tmp = `${f.clone("r0001")}.tmp`;
    const home = join(tmp, "copilot-home");
    // Registered before anything is locked (hooks run in order): the run temp's ACL is cleared again.
    t.after(() => unlockTree(tmp));
    const canary = aclCanary(t);
    // Runner-side, right before the scrub: an ACL on the run temp itself that no `-h` tool clears
    // (`chmod -h -N` opens it, which `deny list` refuses), and that stops its rename (`deny delete`).
    let locked = false;
    const engine: Engine = {
      ...copilotEngine,
      scrub: (r) => {
        if (!locked) addAcl(r.runTmp, "everyone deny list,delete");
        locked = true;
        return copilotEngine.scrub(r);
      },
    };
    const stuck = `scrub-failed (EACCES): "." is stuck (needs: /bin/chmod -N '${tmp}' as the owner)`;
    let rec: ReturnType<typeof record>;
    try {
      const r = await runIn(f, "builder", ["--keep"], { engines: [claudeEngine, engine] });
      assert.equal(r.code, 0, r.stderr);
      rec = record(f, "r0001");
      assert.equal(rec.state, "done");
      assert.ok(r.stderr.includes(`factory-run: r0001: ${stuck}\n`), r.stderr);
      const left = await runArgv(f, ["--leftovers"]);
      assert.ok(left.stdout.includes("clone r0001 done unscrubbed\n"), left.stdout);
      const refused = await runArgv(f, ["--close", "r0001", "--abandoned"]);
      assert.equal(refused.code, 65, refused.stderr);
      assert.ok(refused.stderr.startsWith("factory-run: scrub-incomplete: "), refused.stderr);
      assert.ok(refused.stderr.includes(`(${stuck}): nothing was recorded`), refused.stderr);
      assert.deepEqual(record(f, "r0001"), rec);
    } finally {
      // What the owner does by hand.
      unlockTree(tmp);
    }
    assert.deepEqual(filesHolding(tmp, SYNTHETIC_TOKEN), [join(home, "config.json")]);

    const closed = await runArgv(f, ["--close", "r0001", "--abandoned"]);
    assert.equal(closed.code, 0, closed.stderr);
    assert.ok(closed.stdout.startsWith(`scrubbed ${home}\n`), closed.stdout);
    assert.ok(closed.stdout.endsWith(`run r0001: done (${rec.reason ?? "-"}), handled: -\n`), closed.stdout);
    assert.deepEqual(record(f, "r0001"), rec, "the done record changed");
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(canary.intact(), []);
    // Nothing left to scrub: a done run is refused, as before.
    const again = await runArgv(f, ["--close", "r0001", "--abandoned"]);
    assert.equal(again.code, 65, again.stderr);
    assert.match(again.stderr, /run-done/);
  });

  test("a clone the worker locked (deny list,delete) fails closed, bad-clone, with a command that names only the clone's own path; run by the owner, it clears that ACL", async (t) => {
    // Registered before anything is made (hooks run in order): the worker's ACL is cleared again.
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const f = factory(t, { commit: COMMIT, shell: 'chmod +a "everyone deny list,delete" "$PWD"' });
    locked.push(f.worktreesRoot);
    const clone = f.clone("r0001");
    const jail = join(tempDir(t), "jail");
    mkdirSync(jail);
    try {
      const r = await runIn(f, "builder");
      assert.equal(r.code, 1, r.stderr);
      const rec = record(f, "r0001");
      assert.deepEqual([rec.state, rec.reason, rec.failure], ["failed", "bad-clone", "bad-clone"]);
      assert.match(aclOf(clone), /deny list,delete/);
      const command = `/bin/chmod -N '${clone}' as the owner`;
      const detail = readFileSync(join(runDir(f, "r0001"), "failure.log"), "utf8");
      assert.ok(detail.includes(`bad-clone: moving the clone into the runner-only folder failed: EACCES (needs: ${command})\n`), detail);
      assert.deepEqual(shellsRun(command, jail), { out: [`${clone}\n`, `${clone}\n`], made: [] });
      // What the owner does by hand: the printed command, as the owner.
      const owner = spawnSync("/bin/sh", ["-c", command.replace(/ as the owner$/, "")], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" });
      assert.equal(owner.status, 0, owner.stderr);
      assert.equal(aclOf(clone), "");
    } finally {
      unlockTree(f.worktreesRoot);
    }
  });

  test("the usage file is read once, and only as a regular file", { timeout: 90_000 }, async (t) => {
    const f = onCopilot(t);
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(record(f, "r0001").usage, { "premium-requests": 1 });

    // The worker makes the usage file itself (the stand-in writes none): a link to a valid copy, a
    // FIFO no one writes, and a valid object past the 64 KiB cap. None is read.
    const usage = '"$(dirname "$COPILOT_HOME")/copilot-usage.json"';
    const valid = `printf '{"totalPremiumRequestCost": 1}'`;
    const cases: [string, string, string][] = [
      ["a link", `${valid} > .factory-output/real.json; ln -s "$PWD/.factory-output/real.json" ${usage}`, "link"],
      ["a FIFO", `mkfifo ${usage}`, "not-regular"],
      ["a large file", `{ printf '{"totalPremiumRequestCost": 1'; head -c 70000 /dev/zero | tr '\\0' ' '; printf '}'; } > ${usage}`, "too-large"],
    ];
    for (const [what, shell, why] of cases) {
      const g = onCopilot(t, { usage: null, shell });
      const started = Date.now();
      const ran = await runIn(g, "builder");
      assert.ok(Date.now() - started < 30_000, `${what}: took ${Date.now() - started} ms`);
      assert.equal(ran.code, 0, `${what}: ${ran.stderr}`);
      const rec = record(g, "r0001");
      assert.equal(rec.state, "done", what);
      assert.equal(rec.usage, undefined, what);
      assert.ok(ran.stderr.includes(`factory-run: r0001: usage-unread (${why})\n`), `${what}: ${ran.stderr}`);
    }
  });

  test("a run temp replaced by a link is neither read nor scrubbed", async (t) => {
    const f = onCopilot(t);
    const aside = join(f.worktreesRoot, PROJECT, "aside");
    // Runner-side, right before the read and the scrub: the run temp is moved aside and linked back.
    const engine: Engine = {
      ...copilotEngine,
      scrub: (r) => {
        renameSync(r.runTmp, aside);
        symlinkSync(aside, r.runTmp);
        return copilotEngine.scrub(r);
      },
    };
    const r = await runIn(f, "builder", [], { engines: [claudeEngine, engine] });
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.equal(rec.state, "done");
    assert.equal(rec.usage, undefined);
    assert.ok(r.stderr.includes("factory-run: r0001: run-temp-replaced\n"), r.stderr);
    assert.ok(existsSync(join(aside, "copilot-home/config.json")), "the moved folder was scrubbed through the link");
  });

  test("other models are recorded and noted", async (t) => {
    const f = onCopilot(t, { usage: "usage-other-models" });
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual(rec.usage, { "premium-requests": 1.33 });
    assert.deepEqual(rec.otherModels, ["claude-haiku-4.5"]);
    assert.ok(r.stderr.includes("factory-run: r0001: other models: claude-haiku-4.5\n"), r.stderr);
  });

  test("readRunTemp: a run temp replaced by a link is neither read nor scrubbed; a scrub path elsewhere is refused", (t) => {
    const root = join(tempDir(t), "worktrees");
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    const fill = (dir: string): void => {
      mkdirSync(join(dir, "copilot-home"), { recursive: true });
      writeFileSync(join(dir, "copilot-home/config.json"), SYNTHETIC_TOKEN);
      writeFileSync(join(dir, "copilot-usage.json"), '{"totalPremiumRequestCost": 1}');
    };
    mkdirSync(clone, { recursive: true });
    fill(tmp);
    const aside = join(root, "demo/aside");
    renameSync(tmp, aside);
    symlinkSync(aside, tmp);
    const o = { runTmp: tmp, clone, worktreesRoot: root, usageFile: "copilot-usage.json", scrub: [join(tmp, "copilot-home")] };
    assert.deepEqual(readRunTemp(noWorkerStarted(), o), { scrubbed: [], problems: ["run-temp-replaced"] });
    assert.ok(existsSync(join(aside, "copilot-home/config.json")));
    rmSync(tmp);
    renameSync(aside, tmp);

    // A scrub path that isn't one of the run temp's own entries is refused, and nothing is scrubbed.
    const elsewhere = { ...o, scrub: [join(clone, "copilot-home")] };
    assert.deepEqual(readRunTemp(noWorkerStarted(), elsewhere).problems, ["scrub-outside"]);
    assert.ok(existsSync(join(tmp, "copilot-home/config.json")));

    const got = readRunTemp(noWorkerStarted(), o);
    assert.equal(got.usage, '{"totalPremiumRequestCost": 1}');
    assert.deepEqual(got.scrubbed, [join(tmp, "copilot-home"), join(tmp, "copilot-usage.json")]);
    assert.deepEqual(readdirSync(tmp), []);
    assert.equal(existsSync(runnerDir(clone)), false, "the runner-only folder it made is gone again");
    // Nothing named, nothing to read: nothing done.
    assert.deepEqual(readRunTemp(noWorkerStarted(), { runTmp: tmp, clone, worktreesRoot: root, scrub: [] }), { scrubbed: [], problems: [] });
  });

  test("readRunTemp: every problem is said, the usage file's and the scrub's; what a scrub left aside goes on the next", (t) => {
    const root = join(tempDir(t), "worktrees");
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    // The finally below restores the mode; this too, should the test stop between.
    t.after(() => {
      if (existsSync(tmp)) chmodSync(dirname(tmp), 0o700);
    });
    mkdirSync(clone, { recursive: true });
    mkdirSync(join(tmp, "copilot-home"), { recursive: true });
    writeFileSync(join(tmp, "copilot-home/config.json"), SYNTHETIC_TOKEN);
    mkdirSync(join(tmp, "copilot-usage.json"));
    writeFileSync(join(tmp, "copy"), SYNTHETIC_TOKEN);
    const o = { runTmp: tmp, clone, worktreesRoot: root, usageFile: "copilot-usage.json", scrub: [join(tmp, "copilot-home")] };
    // A run temp that can't be moved out of its folder: the usage file's problem is kept beside the scrub's.
    chmodSync(dirname(tmp), 0o500);
    let got;
    try {
      got = readRunTemp(noWorkerStarted(), o);
    } finally {
      chmodSync(dirname(tmp), 0o700);
    }
    assert.deepEqual(got, { scrubbed: [], problems: ["usage-unread (not-regular)", "scrub-failed (EACCES)"] });
    assert.deepEqual(readdirSync(tmp).sort(), ["copilot-home", "copilot-usage.json", "copy"]);
    // What an earlier scrub moved aside and could not remove goes with the next one.
    mkdirSync(join(runnerDir(clone), "scrub-1-2-0"), { recursive: true });
    writeFileSync(join(runnerDir(clone), "scrub-1-2-0/config.json"), SYNTHETIC_TOKEN);
    writeFileSync(join(runnerDir(clone), "branch.bundle"), "kept");
    const again = readRunTemp(noWorkerStarted(), o);
    assert.deepEqual(again.problems, ["usage-unread (not-regular)"]);
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(readdirSync(runnerDir(clone)), ["branch.bundle"]);
  });

  // What a worker locks in its run temp, in its sandbox: an ACL on a token copy or on a folder
  // holding one, and the immutable flag. The worker shows it was set (`locked`).
  const LOCKS: Array<{ name: string; shell: string; shows: RegExp; keep: boolean[] }> = [
    {
      name: "a file ACL (deny delete) on a token copy",
      shell: 'cp "$COPILOT_HOME/config.json" "$T/copy" && /bin/chmod +a "everyone deny delete" "$T/copy" && /bin/ls -le "$T/copy"',
      shows: /deny delete/,
      keep: [false, true],
    },
    {
      name: "a folder ACL (deny delete_child) over a token copy",
      shell: 'mkdir "$T/d" && cp "$COPILOT_HOME/config.json" "$T/d/copy" && /bin/chmod +a "everyone deny delete_child" "$T/d" && /bin/ls -led "$T/d"',
      shows: /deny delete_child/,
      keep: [false, true],
    },
    {
      name: "the immutable flag (uchg) on a top-level token copy",
      shell: 'cp "$COPILOT_HOME/config.json" "$T/copy" && /usr/bin/chflags uchg "$T/copy" && /bin/ls -lO "$T/copy"',
      shows: /uchg/,
      keep: [false],
    },
  ];
  for (const lock of LOCKS) {
    for (const keep of lock.keep) {
      test(`${lock.name}${keep ? ", --keep" : ""}: the scrub clears it and leaves no token`, async (t) => {
        const shell = `T=$(dirname "$COPILOT_HOME")\n{ ${lock.shell}; } > .factory-output/locked 2>&1`;
        // Registered before the test's folders are made (hooks run in order, and the folders' own
        // removal fails on a lock): whatever the worker locked is unlocked and removed first.
        const locked: string[] = [];
        t.after(() => locked.forEach(unlockAndRemove));
        const f = onCopilot(t, { shell });
        locked.push(f.worktreesRoot);
        const r = await runIn(f, "builder", keep ? ["--keep"] : []);
        assert.equal(r.code, 0, r.stderr);
        assert.match(readFileSync(join(runDir(f, "r0001"), "output/locked"), "utf8"), lock.shows, "the worker set no lock");
        assert.doesNotMatch(r.stderr, /scrub-failed|scrub-unfinished|remove-failed/);
        assert.equal(record(f, "r0001").state, "done");
        const places = join(f.worktreesRoot, PROJECT);
        assert.deepEqual(filesHolding(places, SYNTHETIC_TOKEN), []);
        const tmp = `${f.clone("r0001")}.tmp`;
        if (keep) assert.deepEqual(readdirSync(tmp), []);
        else assert.deepEqual(existsSync(places) ? readdirSync(places) : [], [], "the run's places are left");
        const left = await runArgv(f, ["--leftovers"]);
        assert.doesNotMatch(left.stdout, /unscrubbed/);
      });
    }
  }

  test("readRunTemp: an entry that comes during the scrub is scrubbed in the next round; one that keeps coming is scrub-unfinished", (t) => {
    const root = join(tempDir(t), "worktrees");
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    mkdirSync(clone, { recursive: true });
    mkdirSync(join(tmp, "copilot-home"), { recursive: true });
    writeFileSync(join(tmp, "copilot-home/config.json"), SYNTHETIC_TOKEN);
    const o = { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] };
    // Two late entries, each written while the round before was scrubbing: three rounds empty it.
    let late = 0;
    const twice = readRunTemp(noWorkerStarted(), {
      ...o,
      bounds: { onEntry: () => (late < 2 ? writeFileSync(join(tmp, `late-${late++}`), SYNTHETIC_TOKEN) : undefined) },
    });
    assert.deepEqual(twice.problems, []);
    assert.deepEqual(twice.scrubbed, [join(tmp, "copilot-home"), join(tmp, "late-0"), join(tmp, "late-1")]);
    assert.deepEqual(readdirSync(tmp), []);
    // An entry written for every one scrubbed: after its rounds, the scrub says it is unfinished.
    let n = 0;
    writeFileSync(join(tmp, "copy"), SYNTHETIC_TOKEN);
    const always = readRunTemp(noWorkerStarted(), { ...o, bounds: { onEntry: () => writeFileSync(join(tmp, `again-${n++}`), SYNTHETIC_TOKEN) } });
    assert.deepEqual(always.problems, ["scrub-unfinished"]);
    assert.equal(readdirSync(tmp).length, 1);
  });

  test("readRunTemp: the scrub stops at its entry cap or its deadline, says scrub-unfinished, and the next call goes on", (t) => {
    const root = join(tempDir(t), "worktrees");
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    mkdirSync(clone, { recursive: true });
    mkdirSync(join(tmp, "copilot-home"), { recursive: true });
    for (let i = 0; i < 50; i++) writeFileSync(join(tmp, `f${i}`), SYNTHETIC_TOKEN);
    const o = { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] };
    const capped = readRunTemp(noWorkerStarted(), { ...o, bounds: { entries: 10 } });
    assert.deepEqual(capped.problems, ["scrub-unfinished"]);
    assert.equal(capped.scrubbed.length, 10);
    assert.equal(capped.scrubbed[0], join(tmp, "copilot-home"), "the named entries go first");
    // The run temp was moved whole into the runner-only folder, and made again, empty: the rest waits there.
    assert.deepEqual(readdirSync(tmp), []);
    const [aside, ...more] = readdirSync(runnerDir(clone));
    assert.deepEqual(more, []);
    assert.match(aside ?? "", /^scrub-/);
    assert.equal(readdirSync(join(runnerDir(clone), aside ?? "")).length, 41);
    const next = readRunTemp(noWorkerStarted(), o);
    assert.deepEqual(next.problems, []);
    assert.deepEqual(readdirSync(runnerDir(clone)), []);
    // A clock that moves a second each time it is read: the 10 s deadline comes after a few entries.
    for (let i = 0; i < 50; i++) writeFileSync(join(tmp, `f${i}`), SYNTHETIC_TOKEN);
    let clock = 0;
    const late = readRunTemp(noWorkerStarted(), { ...o, bounds: { ms: 10_000, now: () => (clock += 1000) } });
    assert.deepEqual(late.problems, ["scrub-unfinished"]);
    assert.ok(late.scrubbed.length > 0 && late.scrubbed.length < 10, String(late.scrubbed.length));
    const rest = readRunTemp(noWorkerStarted(), o);
    assert.deepEqual(rest.problems, []);
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(readdirSync(runnerDir(clone)), []);
  });

  test("readRunTemp: what a scrub or a removal left aside goes even with no run temp left, ACLs cleared, and then the empty runner-only folder; an ACL on the run temp is cleared", (t) => {
    // Registered before the folders are made (hooks run in order): any ACL left is cleared and the folder removed.
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const root = join(tempDir(t), "worktrees");
    locked.push(root);
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    const runner = runnerDir(clone);
    mkdirSync(join(runner, "scrub-1-2-0"), { recursive: true });
    mkdirSync(join(runner, "remove-1-2-1/copilot-home"), { recursive: true });
    writeFileSync(join(runner, "scrub-1-2-0/copy"), SYNTHETIC_TOKEN);
    writeFileSync(join(runner, "remove-1-2-1/copilot-home/config.json"), SYNTHETIC_TOKEN);
    runOk("/bin/chmod", ["+a", "everyone deny delete", join(runner, "scrub-1-2-0/copy")]);
    runOk("/bin/chmod", ["+a", "everyone deny delete_child", join(runner, "remove-1-2-1/copilot-home")]);
    const o = { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] };
    assert.deepEqual(readRunTemp(noWorkerStarted(), o), { scrubbed: [], problems: [] });
    assert.equal(existsSync(runner), false, "the empty runner-only folder of a run with nothing else left is left");

    // An ACL on the run temp itself (deny delete_child) is cleared once, and the scrub goes on.
    mkdirSync(join(tmp, "copilot-home"), { recursive: true });
    writeFileSync(join(tmp, "copy"), SYNTHETIC_TOKEN);
    runOk("/bin/chmod", ["+a", "everyone deny delete_child", tmp]);
    const shut = readRunTemp(noWorkerStarted(), o);
    assert.deepEqual(shut.problems, []);
    assert.deepEqual(shut.scrubbed, [join(tmp, "copilot-home"), join(tmp, "copy")]);
    assert.deepEqual(readdirSync(tmp), []);
    assert.doesNotMatch(runOk("/bin/ls", ["-led", tmp]).stdout, /deny/);
  });

  test("readRunTemp: removing what it moved aside never follows a link out of it: a canary's ACLs, flag and modes are left", (t) => {
    // The canary's hook first: no other hook's failure can skip it.
    const canary = aclCanary(t);
    // Registered before the folders are made (hooks run in order).
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const root = join(tempDir(t), "worktrees");
    locked.push(root);
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    mkdirSync(clone, { recursive: true });
    mkdirSync(join(tmp, "copilot-home"), { recursive: true });
    writeFileSync(join(tmp, "copilot-home/config.json"), SYNTHETIC_TOKEN);
    // One trap the scrub moves aside from the run temp, one an earlier scrub left aside.
    linkTrap(tmp, "d", canary);
    linkTrap(runnerDir(clone), "scrub-1-2-0", canary);
    // A folder that can't be listed in one that can't be listed: their ACLs are cleared all the same.
    mkdirSync(join(runnerDir(clone), "scrub-1-2-1/a/b"), { recursive: true });
    writeFileSync(join(runnerDir(clone), "scrub-1-2-1/a/b/copy"), SYNTHETIC_TOKEN);
    addAcl(join(runnerDir(clone), "scrub-1-2-1/a/b"), "everyone deny list");
    addAcl(join(runnerDir(clone), "scrub-1-2-1/a"), "everyone deny list");
    const got = readRunTemp(noWorkerStarted(), { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] });
    assert.deepEqual(got.problems, []);
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(readdirSync(runnerDir(clone)), []);
    assert.deepEqual(canary.intact(), []);
  });

  test("readRunTemp: a link at the top of a run temp it must unlock, and one whose own ACL refuses its lstat, are moved and removed, never followed", (t) => {
    const canary = aclCanary(t);
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const root = join(tempDir(t), "worktrees");
    locked.push(root);
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    mkdirSync(clone, { recursive: true });
    mkdirSync(join(tmp, "copilot-home"), { recursive: true });
    symlinkSync(canary.dir, join(tmp, "link"));
    symlinkSync(canary.file, join(tmp, "flink"));
    symlinkSync(canary.flagged, join(tmp, "ulink"));
    // An ACL on a link itself (`chmod -h +a`), and one on the run temp that refuses every rename out of it.
    addAcl(join(tmp, "link"), "everyone deny readattr");
    addAcl(join(tmp, "flink"), "everyone deny delete");
    addAcl(tmp, "everyone deny delete_child");
    const got = readRunTemp(noWorkerStarted(), { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] });
    assert.deepEqual(got.problems, []);
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(canary.intact(), []);
  });

  test("readRunTemp: a folder it can't list or move swapped for a link to a canary just before a command that would follow it: no command names a path under the run temp, and the canary is left", (t) => {
    const canary = aclCanary(t);
    t.after(() => {
      toolHook.before = undefined;
    });
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const root = join(tempDir(t), "worktrees");
    locked.push(root);
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    mkdirSync(clone, { recursive: true });
    mkdirSync(join(tmp, "copilot-home"), { recursive: true });
    writeFileSync(join(tmp, "copilot-home/config.json"), SYNTHETIC_TOKEN);
    // The worker's folder: `deny list` (`chmod -h -N` can't open it), mode 0500 and `uchg` (no rename out of the run temp).
    const d = join(tmp, "d");
    mkdirSync(d);
    writeFileSync(join(d, "copy"), SYNTHETIC_TOKEN);
    addAcl(d, "everyone deny list");
    chmodSync(d, 0o500);
    runOk("/usr/bin/chflags", ["uchg", d], { env: { PATH: "/usr/bin:/bin" } });
    // A survivor of the run, between the runner's last check of a path under the run temp and a
    // command that follows a link there (no `-h`): it moves the folder away and plants a link to the canary.
    const named: string[] = [];
    let n = 0;
    toolHook.before = (cmd, args) => {
      for (const arg of args.filter((a) => a.startsWith(`${tmp}/`))) {
        named.push(`${cmd} ${args.join(" ")}`);
        if (args.includes("-h") || lstatSync(arg).isSymbolicLink()) continue;
        renameSync(arg, `${arg}-moved-${n++}`);
        symlinkSync(canary.dir, arg);
      }
      return undefined;
    };
    const got = readRunTemp(noWorkerStarted(), { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] });
    toolHook.before = undefined;
    assert.deepEqual(canary.intact(), []);
    assert.deepEqual(named, [], "a command named a path under the run temp");
    assert.deepEqual(got.problems, []);
    assert.deepEqual(readdirSync(tmp), []);
  });

  test("readRunTemp: one big aside stops at the deadline, is left and said scrub-unfinished, a lock in it or not; the next call goes on", (t) => {
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const root = join(tempDir(t), "worktrees");
    locked.push(root);
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    const runner = runnerDir(clone);
    const big = (dir: string): void => {
      mkdirSync(join(dir, "in"), { recursive: true });
      for (let i = 0; i < 50; i++) writeFileSync(join(dir, `in/f${i}`), SYNTHETIC_TOKEN);
    };
    mkdirSync(clone, { recursive: true });
    big(join(runner, "scrub-1-2-0"));
    // The other one locked: removing it takes the slow way, which stops at the deadline too.
    big(join(runner, "scrub-1-2-1"));
    addAcl(join(runner, "scrub-1-2-1/in"), "everyone deny delete_child");
    const o = { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] };
    // A clock that moves a second each time it is read: the 8 s deadline comes a few entries in.
    let clock = 0;
    const bounds = { ms: 8000, now: () => (clock += 1000) };
    const absent = readRunTemp(noWorkerStarted(), { ...o, bounds });
    assert.deepEqual(absent.problems, ["scrub-unfinished"]);
    assert.ok(clock < 20_000, `the clock was read ${clock / 1000} times`);
    const left = (dir: string): number => (existsSync(join(dir, "in")) ? readdirSync(join(dir, "in")).length : 0);
    assert.ok(left(join(runner, "scrub-1-2-0")) + left(join(runner, "scrub-1-2-1")) > 50, "a removal ran past its deadline");

    // A big entry of the run temp is moved aside, and its removal stops at the deadline the same way.
    const unbounded = readRunTemp(noWorkerStarted(), o);
    assert.deepEqual(unbounded.problems, []);
    mkdirSync(join(tmp, "copilot-home"), { recursive: true });
    big(join(tmp, "copilot-home"));
    clock = 0;
    const late = readRunTemp(noWorkerStarted(), { ...o, bounds });
    assert.deepEqual(late.problems, ["scrub-unfinished"]);
    assert.deepEqual(late.scrubbed, []);
    assert.deepEqual(readdirSync(tmp), []);
    assert.equal(readdirSync(runner).filter((name) => name.startsWith("scrub-")).length, 1, "the aside is gone");
    const rest = readRunTemp(noWorkerStarted(), o);
    assert.deepEqual(rest.problems, []);
    assert.deepEqual(readdirSync(runner), []);
  });

  test("readRunTemp: with no run temp left, more asides than its entry cap: it stops at the cap, scrub-unfinished, the rest left", (t) => {
    const root = join(tempDir(t), "worktrees");
    const clone = join(root, "demo/r0001");
    const runner = runnerDir(clone);
    for (let i = 0; i < 5; i++) {
      mkdirSync(join(runner, `scrub-1-2-${i}`), { recursive: true });
      writeFileSync(join(runner, `scrub-1-2-${i}/copy`), SYNTHETIC_TOKEN);
    }
    const o = { runTmp: `${clone}.tmp`, clone, worktreesRoot: root, scrub: [join(`${clone}.tmp`, "copilot-home")] };
    const capped = readRunTemp(noWorkerStarted(), { ...o, bounds: { entries: 2 } });
    assert.deepEqual(capped.problems, ["scrub-unfinished"]);
    assert.equal(readdirSync(runner).length, 3);
    assert.deepEqual(readRunTemp(noWorkerStarted(), o).problems, []);
    assert.equal(existsSync(runner), false);
  });

  test("readRunTemp: a run temp a flag keeps from moving, swapped for a link to a canary just before any one command that unlocks it: each is link-safe (-h), the link is moved and removed, the canary left", (t) => {
    const canary = aclCanary(t);
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    for (const k of [0, 1, 2, 3]) {
      const root = join(tempDir(t), "worktrees");
      locked.push(root);
      const clone = join(root, "demo/r0001");
      const tmp = `${clone}.tmp`;
      mkdirSync(clone, { recursive: true });
      mkdirSync(join(tmp, "copilot-home"), { recursive: true });
      writeFileSync(join(tmp, "copilot-home/config.json"), SYNTHETIC_TOKEN);
      // `uchg` on the run temp: the rename into the runner-only folder fails, and the runner unlocks it where it is.
      runOk("/usr/bin/chflags", ["uchg", tmp], { env: { PATH: "/usr/bin:/bin" } });
      const named = swapForLink(t, tmp, canary, k);
      const got = readRunTemp(noWorkerStarted(), { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] });
      toolHook.before = undefined;
      assert.deepEqual(canary.intact(), [], `swapped before command ${k}`);
      assert.equal(named.length, 4, named.join("\n"));
      for (const command of named) assert.ok(command.split(" ").includes("-h"), `follows a link: ${command}`);
      assert.deepEqual(got.problems, []);
      assert.deepEqual(readdirSync(tmp), []);
      assert.ok(lstatSync(`${tmp}-real/copilot-home/config.json`).isFile(), "what the survivor moved away was touched");
    }
  });

  test("readRunTemp: a step of a removal that runs past the time left is killed: scrub-unfinished, soon, and the next call goes on", (t) => {
    t.after(() => {
      toolHook.before = undefined;
    });
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const root = join(tempDir(t), "worktrees");
    locked.push(root);
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    mkdirSync(clone, { recursive: true });
    mkdirSync(join(tmp, "copilot-home/in"), { recursive: true });
    writeFileSync(join(tmp, "copilot-home/config.json"), SYNTHETIC_TOKEN);
    // A flag the plain removal can't pass: it takes the batch steps, the first of which never ends.
    writeFileSync(join(tmp, "copilot-home/in/flagged"), SYNTHETIC_TOKEN);
    runOk("/usr/bin/chflags", ["uchg", join(tmp, "copilot-home/in/flagged")], { env: { PATH: "/usr/bin:/bin" } });
    toolHook.before = (cmd, args) => (cmd === "/usr/bin/chflags" && args.includes("-R") ? ["/bin/sleep", ["30"]] : undefined);
    const o = { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] };
    const started = Date.now();
    const cut = readRunTemp(noWorkerStarted(), { ...o, bounds: { ms: 500 } });
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
    assert.deepEqual(cut.problems, ["scrub-unfinished"]);
    assert.deepEqual(cut.scrubbed, []);
    toolHook.before = undefined;
    const rest = readRunTemp(noWorkerStarted(), o);
    assert.deepEqual(rest.problems, []);
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(readdirSync(runnerDir(clone)), []);
  });

  test("readRunTemp: an entry whose ACL no stock tool clears is named by its path in the run temp, escaped, with a remedy that names only its aside folder; past three, the rest are counted", (t) => {
    t.after(() => {
      toolHook.before = undefined;
    });
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const root = join(tempDir(t), "worktrees");
    locked.push(root);
    const clone = join(root, "demo/r0001");
    const tmp = `${clone}.tmp`;
    const runner = runnerDir(clone);
    mkdirSync(clone, { recursive: true });
    mkdirSync(join(tmp, "copilot-home"), { recursive: true });
    const weird = "we\nird'\u202e";
    const stuck = [`copilot-home/${weird}`, "a/f", "b/f", "c/f", "d/f"];
    for (const rel of stuck) {
      mkdirSync(dirname(join(tmp, rel)), { recursive: true });
      writeFileSync(join(tmp, rel), SYNTHETIC_TOKEN);
      addAcl(join(tmp, rel), "everyone deny delete");
    }
    // As for an ACL no stock tool clears: every `chmod -N` fails.
    noAclClears(t);
    const got = readRunTemp(noWorkerStarted(), { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] });
    toolHook.before = undefined;
    const [aside = ""] = readdirSync(runner);
    assert.equal(readdirSync(runner).length, 1);
    assert.match(aside, /^scrub-\d+-\d+-0$/);
    const at = join(runner, aside);
    // The names are data, escaped as JSON is (its `\u202e` too); the command names only the aside folder.
    const stuckIn = (shown: string): string =>
      `scrub-failed (acl-not-cleared): the entry named ${shown} (a name to read, never to run) is stuck in the folder it was moved aside into (needs: /usr/bin/sudo /bin/rm -rf '${at}')`;
    assert.deepEqual(got.problems, [
      stuckIn(`"copilot-home/we\\nird'\\u202e"`),
      stuckIn(`"a/f"`),
      stuckIn(`"b/f"`),
      "scrub-failed (stuck): 2 more stuck entries",
    ]);
    for (const problem of got.problems) assert.match(problem, /^[\x20-\x7e]*$/);
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(got.scrubbed, []);
    // Once the owner has cleared them, the next call removes the rest.
    unlockTree(runner);
    assert.deepEqual(readRunTemp(noWorkerStarted(), { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] }).problems, []);
    assert.deepEqual(readdirSync(runner), []);
  });

  test("readRunTemp: no printed command carries a name the worker chose: it names only the aside folder, and run by a shell names that and runs nothing else; the name is shown only as escaped data", (t) => {
    t.after(() => {
      toolHook.before = undefined;
    });
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const top = tempDir(t);
    // `'` with `$(…)`, a backtick, `'` with a control character, a newline, `!`, and non-ASCII.
    const names = [
      "a'$(touch PWNED-dollar)",
      "b'`touch PWNED-backtick`",
      "d'\u0007$(touch PWNED-ctl)",
      "n\n$(touch PWNED-newline)",
      "e'!!$(touch PWNED-bang)!",
      "\u00fc\u202e'$(touch PWNED-unicode)",
    ];
    noAclClears(t);
    names.forEach((name, i) => {
      const root = join(top, `worktrees-${i}`);
      locked.push(root);
      const jail = join(top, `jail-${i}`);
      mkdirSync(jail);
      const clone = join(root, "demo/r0001");
      const tmp = `${clone}.tmp`;
      mkdirSync(clone, { recursive: true });
      mkdirSync(join(tmp, "copilot-home"), { recursive: true });
      // A link of the worker's with an ACL of its own (as one no stock tool clears), and a file.
      symlinkSync("nowhere", join(tmp, "copilot-home", name));
      addAcl(join(tmp, "copilot-home", name), "everyone deny delete");
      writeFileSync(join(tmp, name), SYNTHETIC_TOKEN);
      addAcl(join(tmp, name), "everyone deny delete");
      const got = readRunTemp(noWorkerStarted(), { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] });
      const [aside = ""] = readdirSync(runnerDir(clone));
      assert.match(aside, /^scrub-\d+-\d+-0$/);
      const at = join(runnerDir(clone), aside);
      assert.equal(got.problems.length, 2, got.problems.join("\n"));
      for (const problem of got.problems) {
        const command = neededIn(problem);
        assert.ok(command !== undefined, problem);
        const ran = shellsRun(command, jail);
        assert.deepEqual(ran.made, [], `the printed command ran the worker's code: ${command}`);
        assert.deepEqual(ran.out, [`${at}\n`, `${at}\n`], command);
        for (const bit of ["PWNED", "touch", "$(", "`", "!", "\\u", "\n", "\u0007"]) assert.ok(!command.includes(bit), command);
        assert.equal(command, `/usr/bin/sudo /bin/rm -rf '${at}'`);
        assert.match(problem, /^[\x20-\x7e]*$/);
      }
      // The names, as data, labelled so.
      const named = (rel: string): string =>
        `scrub-failed (acl-not-cleared): the entry named ${shownAsData(rel)} (a name to read, never to run) is stuck in the folder it was moved aside into (needs: /usr/bin/sudo /bin/rm -rf '${at}')`;
      assert.deepEqual(got.problems, [named(`copilot-home/${name}`), named(name)]);
    });
  });

  test("readRunTemp: a stuck entry's command single-quotes the runner's own path, a ' in it as '\\'', and none is printed for a path that is not plain printable text", (t) => {
    t.after(() => {
      toolHook.before = undefined;
    });
    const locked: string[] = [];
    t.after(() => locked.forEach(unlockAndRemove));
    const top = tempDir(t);
    noAclClears(t);
    for (const [i, dir] of ["wt'$(touch PWNED)'", "wt\u00e9", "wt\u0007"].entries()) {
      const root = join(top, dir);
      locked.push(root);
      const jail = join(top, `jail-${i}`);
      mkdirSync(jail);
      const clone = join(root, "demo/r0001");
      const tmp = `${clone}.tmp`;
      mkdirSync(clone, { recursive: true });
      mkdirSync(join(tmp, "copilot-home"), { recursive: true });
      writeFileSync(join(tmp, "copilot-home/config.json"), SYNTHETIC_TOKEN);
      addAcl(join(tmp, "copilot-home/config.json"), "everyone deny delete");
      const got = readRunTemp(noWorkerStarted(), { runTmp: tmp, clone, worktreesRoot: root, scrub: [join(tmp, "copilot-home")] });
      const [aside = ""] = readdirSync(runnerDir(clone));
      const at = join(runnerDir(clone), aside);
      const [problem = ""] = got.problems;
      assert.equal(got.problems.length, 1, got.problems.join("\n"));
      assert.match(problem, /^[\x20-\x7e]*$/);
      const shown = `scrub-failed (acl-not-cleared): the entry named "copilot-home/config.json" (a name to read, never to run) is stuck in the folder it was moved aside into`;
      if (i === 0) {
        const command = neededIn(problem) ?? "";
        assert.equal(problem, `${shown} (needs: /usr/bin/sudo /bin/rm -rf '${at.replaceAll("'", "'\\''")}')`);
        assert.deepEqual(shellsRun(command, jail), { out: [`${at}\n`, `${at}\n`], made: [] });
      } else {
        assert.equal(neededIn(problem), undefined, problem);
        assert.equal(
          problem,
          `${shown} (no command printed: the path of that folder, ${shownAsData(at)}, is not plain printable text; it needs removing as root)`,
        );
      }
    }
  });

  for (const [signal, group] of [["SIGTERM", false], ["SIGINT", true]] as const) {
    test(`${signal}${group ? " to the runner's group (Ctrl-C)" : ""} during a slow login: the run ends stopped at once, the login killed`, async (t) => {
      const f = onCopilot(t, { login: { exit: 0, sleepMs: 20_000 } });
      const runner = startRunner(t, f, "builder", group);
      const file = join(`${f.clone("r0001")}.tmp`, "copilot-home/login-record.json");
      await until(() => existsSync(file));
      const login = (JSON.parse(readFileSync(file, "utf8")) as LoginRecord).pid;
      t.after(() => killQuietly(login));
      const sent = Date.now();
      process.kill(group ? -runner.pid : runner.pid, signal);
      const r = await runner.done;
      assert.ok(Date.now() - sent < 8000, `took ${Date.now() - sent} ms`);
      assert.equal(r.code, 4, r.stderr);
      const rec = record(f, "r0001");
      assert.deepEqual([rec.state, rec.reason, rec.failure, rec.loginExit], ["stopped", signal, undefined, undefined]);
      assert.equal(alive(login), false, "the login lives on");
      assert.ok(!existsSync(join(runDir(f, "r0001"), "output/fake-record.json")), "a worker ran");
      assertPlacesGone(f, "r0001");
    });
  }

  test("a secret variable is withheld from the dry run and from the steps after the worker", async (t) => {
    const f = onCopilot(t);
    const SECRET = "withheld-synthetic";
    // Nothing scrubbed, so the git calls the worker logged in its run temp are still there to read.
    const engine: Engine = {
      ...copilotEngine,
      scrub: () => [],
      secretEnv: ["COPILOT_GITHUB_TOKEN"],
      controlEnv: (run, l) => ({ ...copilotEngine.controlEnv(run, l), COPILOT_GITHUB_TOKEN: SECRET }),
    };
    const io = { engines: [claudeEngine, engine] };
    const dry = await runIn(f, "builder", ["--dry-run"], io);
    assert.equal(dry.code, 0, dry.stderr);
    assert.ok(dry.stdout.includes("\nenv: COPILOT_GITHUB_TOKEN=(withheld)\n"), dry.stdout);
    assert.ok(!dry.stdout.includes(SECRET));

    const args = parseFactoryRunArgs(["builder", "--brief", f.brief, "--base", "main"], f.workspace) as RunArgs;
    const runIo = { env: f.env, cwd: f.workspace, stdout: sink().stream, stderr: sink().stream, ...io };
    const plan = prepare(args, runIo);
    const p = place(plan, args, "r0001");
    assert.equal(sandboxFor(plan, runIo, p, p.clone, p.runTmp).env.COPILOT_GITHUB_TOKEN, SECRET);
    assert.equal(Object.hasOwn(sandboxFor(plan, runIo, p, p.clone, p.runTmp, "steps").env, "COPILOT_GITHUB_TOKEN"), false);

    // In a run: the worker's git sees the variable, the steps' git (the bundle) does not.
    const wrap = tempDir(t);
    const realGit = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } }).stdout.trim();
    const script = [
      "#!/bin/sh",
      'if [ -n "$FACTORY_RUN" ]; then echo "$* :: ${COPILOT_GITHUB_TOKEN:+secret}" >> "$TMPDIR/git-calls"; fi',
      `exec "${realGit}" "$@"`,
      "",
    ].join("\n");
    writeFileSync(join(wrap, "git"), script, { mode: 0o755 });
    f.env.PATH = `${wrap}:${f.env.PATH ?? ""}`;
    const r = await runIn(f, "builder", ["--keep"], io);
    assert.equal(r.code, 0, r.stderr);
    // The worker's TMPDIR is the run temp; the steps' is the runner's own `tmp` beside the taken clone.
    const logs = [join(`${f.clone("r0001")}.tmp`, "git-calls"), join(runnerDir(f.clone("r0001")), "tmp/git-calls")];
    const calls = logs.flatMap((file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []));
    const bundle = calls.filter((line) => line.includes(" bundle create "));
    const commit = calls.filter((line) => /^commit /.test(line));
    assert.ok(bundle.length > 0 && commit.length > 0, calls.join("\n"));
    for (const line of bundle) assert.ok(line.endsWith(" :: "), `a step saw the secret: ${line}`);
    for (const line of commit) assert.ok(line.endsWith(" :: secret"), `the worker lacked it: ${line}`);
  });

  test("the Fable rule for a run", async (t) => {
    const f = factory(t);
    profileOf(f, ["engines.claude.fable: none"]);
    const note = "factory-run: fable is unavailable on claude: opus at xhigh";
    const moved = await runIn(f, "design-reviewer", ["--effort", "max"]);
    assert.equal(moved.code, 0, moved.stderr);
    assert.ok(moved.stderr.includes(`${note}, --effort max set aside\n`), moved.stderr);
    const raised = await runIn(f, "task-reviewer", ["--model", "fable", "--effort", "max"]);
    assert.equal(raised.code, 0, raised.stderr);
    assert.ok(raised.stderr.includes(`${note}, --effort max set aside\n`), raised.stderr);
    for (const id of ["r0001", "r0002"]) {
      const rec = record(f, id);
      assert.deepEqual([rec.model, rec.effort, rec.fableFallback, rec.engine], ["opus", "xhigh", true, "claude"], id);
      const argv = fakeRecord(f, id).argv;
      assert.deepEqual([argv[argv.indexOf("--model") + 1], argv[argv.indexOf("--effort") + 1]], ["opus", "xhigh"], id);
    }

    const pinned = await runIn(f, "design-reviewer", ["--model", "opus", "--effort", "max"]);
    assert.equal(pinned.code, 0, pinned.stderr);
    assert.ok(!pinned.stderr.includes("fable is unavailable"), pinned.stderr);
    const rec = record(f, "r0003");
    assert.deepEqual([rec.model, rec.effort], ["opus", "max"]);
    assert.equal("fableFallback" in rec, false);

    const runs = readdirSync(join(f.workspace, "runs")).sort();
    const builder = await runIn(f, "builder", ["--model", "fable"]);
    assert.equal(builder.code, 65, builder.stderr);
    assert.match(builder.stderr, /^factory-run: fable-implements: /m);
    assert.deepEqual(readdirSync(join(f.workspace, "runs")).sort(), runs);
    assert.equal(existsSync(f.clone("r0004")), false);
    // On a factory with no runs yet, the refusal makes nothing at all.
    const fresh = factory(t);
    profileOf(fresh, ["engines.claude.fable: none"]);
    const refused = await runIn(fresh, "builder", ["--model", "fable"]);
    assert.equal(refused.code, 65, refused.stderr);
    assert.match(refused.stderr, /^factory-run: fable-implements: /m);
    assertNothingCreated(fresh);

    // The dry run of a raise says it too (the CHANGELOG's `--model fable` run).
    const dry = await runIn(f, "task-reviewer", ["--model", "fable", "--dry-run"]);
    assert.equal(dry.code, 0, dry.stderr);
    for (const want of ["model: opus", "effort: xhigh", "engine model: opus", "fable fallback: true"]) {
      assert.ok(dry.stdout.includes(`\n${want}\n`), `${want}\n${dry.stdout}`);
    }
    assert.ok(dry.stderr.includes(`${note}\n`), dry.stderr);

    // The old name moves the role the same way (spec 10.5 item 5).
    const old = factory(t);
    profileOf(old, ["models.fable: none"]);
    const r = await runIn(old, "design-reviewer", ["--dry-run"]);
    assert.equal(r.code, 0, r.stderr);
    for (const want of ["model: opus", "effort: xhigh", "fable fallback: true"]) {
      assert.ok(r.stdout.includes(`\n${want}\n`), `${want}\n${r.stdout}`);
    }
  });

  test("a mapped id below the model's floor is refused at run time, before the run", async (t) => {
    const f = factory(t);
    narrowPath(f);
    profileOf(f, ["roles.builder.engine: copilot"]);
    // No table line names the id, so only the run's own floor check (`floorHolds`) can refuse it.
    const engines = [claudeEngine, { ...copilotEngine, modelId: () => "claude-opus-0.test" }];
    const r = await runIn(f, "builder", [], { engines });
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /^factory-run: model-below-floor: claude-opus-0\.test on copilot is below the floor for sonnet$/m);
    assertNothingCreated(f);
  });

  test("a listed id lacking the effort is refused before the run", async (t) => {
    const threeEfforts: Engine = { ...copilotEngine, effortsFor: () => ["low", "medium", "high"] };
    const engines = [claudeEngine, threeEfforts];
    const ready = (lines: string[]): Factory => {
      const f = factory(t);
      narrowPath(f);
      profileOf(f, [...lines, ...COPILOT_TABLE]);
      writeToken(f.home);
      installStandIn(t, "copilot", {}, f.bin);
      return f;
    };
    const f = ready(["roles.builder.engine: copilot"]);
    const r = await runIn(f, "builder", ["--effort", "xhigh"], { engines });
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /^factory-run: effort-unsupported: claude-sonnet-0\.test on copilot takes low\|medium\|high, not xhigh$/m);
    assertNothingCreated(f);

    const g = ready(["roles.design-reviewer.engine: copilot", "engines.copilot.fable: none"]);
    const moved = await runIn(g, "builder", [], { engines });
    assert.equal(moved.code, 65, moved.stderr);
    const line = "factory-run: effort-unsupported: roles.design-reviewer.effort = xhigh  (engines.copilot.fable@profile)";
    assert.ok(moved.stderr.includes(line), moved.stderr);
    assert.match(moved.stderr, /^factory-run: bad-config: /m);
    assertNothingCreated(g);
    // The settings check is io.engines': with the plugin's registry, which lists no efforts, it passes.
    const plain = await runIn(g, "builder", ["--dry-run"]);
    assert.equal(plain.code, 0, plain.stderr);
  });

  test("a Claude run records its engine, and checks no login and no program", async (t) => {
    // Logged out, said here, not left to the stand-in's default: a run that checked would refuse.
    const f = factory(t, { commit: COMMIT, authStatus: { exit: 1, out: '{"loggedIn": false, "authMethod": "none"}\n' } });
    narrowPath(f);
    const dry = await runIn(f, "builder", ["--dry-run"]);
    assert.equal(dry.code, 0, dry.stderr);
    const reserve = "reserve: stale (no reading on file): no alternative (copilot: no login)";
    assert.ok(dry.stdout.includes(`\neffort: high\nengine: claude\nengine model: sonnet\n${reserve}\nbase: `), dry.stdout);
    assert.ok(!dry.stdout.includes("fable fallback"), dry.stdout);
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.equal(rec.state, "done");
    assert.equal(rec.engine, "claude");
    assert.equal("engineModel" in rec, false);
    assert.equal("fableFallback" in rec, false);
  });

  test("the engine's own model id goes to the worker, its outcome and the record", async (t) => {
    const f = factory(t, { commit: COMMIT });
    let seen: string | undefined;
    const mapped: Engine = {
      ...claudeEngine,
      modelId: () => "claude-sonnet-0-test",
      classify: (o) => {
        seen = o.modelId;
        return claudeEngine.classify(o);
      },
    };
    const engines = [mapped, copilotEngine];
    const dry = await runIn(f, "builder", ["--dry-run"], { engines });
    assert.equal(dry.code, 0, dry.stderr);
    assert.ok(dry.stdout.includes("\nmodel: sonnet\n"), dry.stdout);
    assert.ok(dry.stdout.includes("\nengine model: claude-sonnet-0-test\n"), dry.stdout);
    const argvLine = dry.stdout.split("\n").find((l) => l.startsWith("argv: ")) ?? "";
    assert.ok(argvLine.includes('"--model","claude-sonnet-0-test"'), argvLine);

    const r = await runIn(f, "builder", [], { engines });
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.model, rec.engineModel, rec.engine], ["sonnet", "claude-sonnet-0-test", "claude"]);
    const argv = fakeRecord(f, "r0001").argv;
    assert.equal(argv[argv.indexOf("--model") + 1], "claude-sonnet-0-test");
    assert.equal(seen, "claude-sonnet-0-test");
  });

  test("the worker's PATH drops an entry under Claude's cache folder", async (t) => {
    const f = factory(t);
    const cached = join(f.home, "Library/Caches/claude-cli-nodejs/bin");
    mkdirSync(cached, { recursive: true });
    f.env.PATH = `${f.bin}:${cached}:/usr/bin:/bin`;
    const dry = await runIn(f, "builder", ["--dry-run"]);
    assert.equal(dry.code, 0, dry.stderr);
    assert.ok(dry.stdout.includes(`\nenv: PATH=${f.bin}:/usr/bin:/bin\n`), dry.stdout);
  });
});
