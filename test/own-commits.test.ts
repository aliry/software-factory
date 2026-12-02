import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { run, runOk } from "../src/lib/proc.ts";
import { runnerDir } from "../src/run/clone.ts";
import { OWN_COMMITS, readOwnCommits } from "../src/work/records.ts";
import { factory, hasRef, record, runDir, runIn, until } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import type { FakeBehavior } from "./helpers/fake-claude.ts";
import { tempDir } from "./helpers/tmp.ts";

/*
 * A run's own commits (spec 6.4 "Own commits", call 22): the commits of its branch the product repo
 * lacked before the fetch, looked up in the product repo (never in `check.git`) under the runs'
 * lock, and written to `runs/<id>/own-commits` before the fetch; a branch with none comes back with
 * no head.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMMIT = { path: "work.txt", content: "w\n" };
const REF = (id: string): string => `refs/heads/factory/${id}`;
const REAL_GIT = runOk("/bin/sh", ["-c", "command -v git"]).stdout.trim();

/** Commits `a.txt`, then `b.txt`: two commits of the worker's own. */
const TWO_COMMITS =
  "echo a > a.txt && git add a.txt && git commit -q -m a && echo b > b.txt && git add b.txt && git commit -q -m b";

/** Puts a stand-in worker that does `b` first on `f`'s PATH. */
function worker(t: TestContext, f: Factory, b: FakeBehavior): void {
  f.env.PATH = `${installFakeClaude(t, b)}:${f.env.PATH ?? ""}`;
}

/**
 * A stand-in `git` first on `f`'s PATH: a sh script in a folder of its own, that runs `body` (with
 * `$real` the real git's absolute path, `$repo` the product repo, `$spy` a folder for what it
 * records, and the arguments as "$@") and then execs the real git. Returns the spy folder.
 */
function standInGit(t: TestContext, f: Factory, body: string): string {
  const dir = tempDir(t);
  const spy = join(dir, "spy");
  mkdirSync(spy);
  const script = join(dir, "git");
  const head = [`#!/bin/sh`, `real='${REAL_GIT}'`, `repo='${f.repo}'`, `spy='${spy}'`].join("\n");
  writeFileSync(script, `${head}\n${body}\nexec "$real" "$@"\n`);
  chmodSync(script, 0o755);
  f.env.PATH = `${dir}:${f.env.PATH ?? ""}`;
  return spy;
}

/** Matches the runner's lookup of the own commits in the product repo. */
const LOOKUP = `*" -C $repo "*" cat-file --batch-check"*`;
/** Matches the runner's fetch of the bundle into the product repo. */
const FETCH = `*" -C $repo -c transfer.fsckObjects=true fetch "*`;

/** The record shows no branch brought back: no head, not fetched, no ref and no own-commits file. */
function assertNoneOwn(f: Factory, id: string, r: Ran): void {
  assert.equal(r.code, 0, r.stderr);
  const rec = record(f, id);
  assert.deepEqual([rec.state, rec.fetched, rec.head], ["done", false, undefined]);
  assert.equal(hasRef(f, REF(id)), false);
  assert.equal(existsSync(join(runDir(f, id), OWN_COMMITS)), false);
}

/** Two commits on the work branch made by the repo, a third merging them, and a fourth after it. */
function workBranch(f: Factory): { merge: string; tip: string } {
  const main = f.git("rev-parse", "main");
  const tree = `${main}^{tree}`;
  const w0 = f.git("commit-tree", tree, "-p", main, "-m", "work");
  const other = f.git("commit-tree", tree, "-p", main, "-m", "another task");
  const merge = f.git("commit-tree", tree, "-p", w0, "-p", other, "-m", "merge another task");
  const tip = f.git("commit-tree", tree, "-p", merge, "-m", "after");
  f.git("update-ref", "refs/heads/work/unitconv", tip);
  return { merge, tip };
}

const lines = (text: string): string[] => text.split("\n").filter((l) => l !== "");

describe("own commits", { skip: process.platform !== "darwin" }, () => {
  test("two new commits: own-commits holds exactly those, looked up in the product repo, not check.git", async (t) => {
    const f = factory(t);
    worker(t, f, { shell: TWO_COMMITS });
    const spy = standInGit(
      t,
      f,
      [
        `case " $* " in`,
        `${LOOKUP})`,
        `  input=$(cat); printf '%s\\n' "$input" > "$spy/asked"`,
        `  printf '%s\\n' "$input" | "$real" "$@" > "$spy/answered"; st=$?; cat "$spy/answered"; exit $st;;`,
        `*"/check.git rev-list "*)`,
        `  prev=; for a in "$@"; do [ "$prev" = -C ] && check=$a; prev=$a; done`,
        `  out=$("$real" "$@") || exit $?`,
        `  printf '%s\\n' "$out" | "$real" -C "$check" cat-file --batch-check > "$spy/in-check"`,
        `  printf '%s\\n' "$out"; exit 0;;`,
        `esac`,
      ].join("\n"),
    );
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const rec = record(f, "r0001");
    const head = f.git("rev-parse", REF("r0001"));
    const older = f.git("rev-parse", `${head}^`);
    assert.equal(f.git("rev-parse", `${head}^^`), f.git("rev-parse", "main"));
    assert.deepEqual([rec.state, rec.fetched, rec.head], ["done", true, head]);
    const text = readFileSync(join(runDir(f, "r0001"), OWN_COMMITS), "utf8");
    assert.equal(text, `${head}\n${older}\n`);
    assert.deepEqual(readOwnCommits(runDir(f, "r0001")), [head, older]);
    // The product repo lacked both before its fetch; check.git, through the bundle, held both.
    assert.deepEqual(lines(readFileSync(join(spy, "asked"), "utf8")), [head, older]);
    assert.deepEqual(lines(readFileSync(join(spy, "answered"), "utf8")), [`${head} missing`, `${older} missing`]);
    const inCheck = lines(readFileSync(join(spy, "in-check"), "utf8"));
    assert.equal(inCheck.length, 2);
    for (const [i, sha] of [head, older].entries()) assert.match(inCheck[i] ?? "", new RegExp(`^${sha} commit \\d+$`));
  });

  test("the file is written before the fetch: a fetch that fails leaves it, and no ref", async (t) => {
    const f = factory(t);
    worker(t, f, { commit: COMMIT });
    standInGit(t, f, `case " $* " in ${FETCH}) echo "fatal: stand-in fetch failed" >&2; exit 1;; esac`);
    const r = await runIn(f, "builder");
    assert.equal(r.code, 1, r.stderr);
    const rec = record(f, "r0001");
    assert.deepEqual([rec.state, rec.fetched, rec.head], ["failed", false, undefined]);
    assert.equal(hasRef(f, REF("r0001")), false);
    const own = readOwnCommits(runDir(f, "r0001"));
    assert.equal(own?.length, 1);
    assert.notEqual(run("git", ["-C", f.repo, "cat-file", "-e", `${own?.[0]}^{commit}`]).status, 0, "the repo lacks it");
  });

  test("a branch reset onto the work branch's merge of another task: none of its own, no head", async (t) => {
    const f = factory(t);
    const { merge } = workBranch(f);
    worker(t, f, { shell: `git reset -q --hard ${merge}` });
    const r = await runIn(f, "builder");
    assertNoneOwn(f, "r0001", r);
  });

  test("a branch fast-forwarded to the work branch's tip with nothing committed: none of its own, no head", async (t) => {
    const f = factory(t);
    const { tip } = workBranch(f);
    worker(t, f, { shell: `git merge -q --ff-only ${tip}` });
    const r = await runIn(f, "builder");
    assertNoneOwn(f, "r0001", r);
  });

  test("fast-forwarded to the tip with one commit after it: that one is its own and its head", async (t) => {
    const f = factory(t);
    const { tip } = workBranch(f);
    worker(t, f, { shell: `git merge -q --ff-only ${tip} && echo z > z.txt && git add z.txt && git commit -q -m z` });
    const r = await runIn(f, "builder");
    assert.equal(r.code, 0, r.stderr);
    const head = f.git("rev-parse", REF("r0001"));
    assert.equal(f.git("rev-parse", `${head}^`), tip);
    assert.equal(record(f, "r0001").head, head);
    assert.deepEqual(readOwnCommits(runDir(f, "r0001")), [head]);
  });

  test("a second run reset onto the first's head after the first came back: none of its own, no head", async (t) => {
    const f = factory(t);
    worker(t, f, { commit: COMMIT });
    const first = await runIn(f, "builder");
    assert.equal(first.code, 0, first.stderr);
    const h1 = record(f, "r0001").head;
    assert.ok(h1 !== undefined);
    assert.deepEqual(readOwnCommits(runDir(f, "r0001")), [h1]);
    worker(t, f, { shell: `git reset -q --hard ${h1}` });
    const second = await runIn(f, "builder");
    assertNoneOwn(f, "r0002", second);
  });

  for (const [name, body] of [
    ["answers blob", `while read sha; do echo "$sha blob 10"; done; exit 0`],
    ["exits non-zero", `cat > /dev/null; echo "fatal: stand-in lookup failed" >&2; exit 128`],
  ] as const) {
    test(`a lookup that ${name}: failed, collect-failed, nothing fetched, no file, the clone kept`, async (t) => {
      const f = factory(t);
      worker(t, f, { commit: COMMIT });
      standInGit(t, f, `case " $* " in ${LOOKUP}) ${body};; esac`);
      const r = await runIn(f, "builder");
      assert.equal(r.code, 1, r.stderr);
      const rec = record(f, "r0001");
      assert.deepEqual(
        [rec.state, rec.reason, rec.failure, rec.fetched, rec.head],
        ["failed", "collect-failed", "collect-failed", false, undefined],
      );
      assert.ok(rec.kept && rec.kept.length > 0, "the clone is kept");
      assert.equal(hasRef(f, REF("r0001")), false);
      assert.equal(existsSync(join(runDir(f, "r0001"), OWN_COMMITS)), false);
    });
  }
});

interface Bin {
  pid: number;
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }>;
}

/**
 * `bin/factory-run builder --brief <brief> --base main` as a process of its own, from the
 * workspace, with its own pid in `SF_RUNNER_PID` (the shell execs the shim, which execs node).
 */
function startBin(t: TestContext, f: Factory): Bin {
  const argv = ["builder", "--brief", f.brief, "--base", "main"];
  const sh = `SF_RUNNER_PID=$$; export SF_RUNNER_PID; exec "$0" "$@"`;
  const child = spawn("/bin/sh", ["-c", sh, join(root, "bin/factory-run"), ...argv], {
    cwd: f.workspace,
    env: f.env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  let finished = false;
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
  const done = new Promise<Awaited<Bin["done"]>>((resolveDone) =>
    child.once("close", (code, signal) => {
      finished = true;
      resolveDone({ code, signal, stderr });
    }),
  );
  assert.ok(child.pid !== undefined);
  const pid = child.pid;
  t.after(() => {
    try {
      if (!finished) process.kill(pid, "SIGKILL");
    } catch {}
  });
  return { pid, done };
}

describe("own commits across a kill and a race", { skip: process.platform !== "darwin" }, () => {
  for (const [point, body] of [
    ["at the fetch", `case " $* " in ${FETCH}) kill -KILL "$SF_RUNNER_PID"; exit 1;; esac`],
    ["after the fetch", `case " $* " in ${FETCH}) "$real" "$@"; st=$?; kill -KILL "$SF_RUNNER_PID"; exit $st;; esac`],
  ] as const) {
    test(`a SIGKILL of the runner ${point}: the file stays and reads back, the record has no head`, async (t) => {
      const f = factory(t);
      worker(t, f, { commit: COMMIT });
      standInGit(t, f, body);
      const runner = startBin(t, f);
      const r = await runner.done;
      assert.equal(r.signal, "SIGKILL", r.stderr);
      const own = readOwnCommits(runDir(f, "r0001"));
      assert.equal(own?.length, 1, r.stderr);
      assert.equal(record(f, "r0001").head, undefined);
      assert.equal(hasRef(f, REF("r0001")), point === "after the fetch");
      if (point === "after the fetch") assert.equal(f.git("rev-parse", REF("r0001")), own?.[0]);
    });
  }

  test("two runs bringing back the same commit at once: the second waits, finds it present, no head", async (t) => {
    const gate = tempDir(t);
    const go = join(gate, "go");
    // tempDir's own hook removes the gate first; a paused stand-in also ends when the gate is gone.
    t.after(() => {
      if (existsSync(gate)) writeFileSync(go, "");
    });
    const f = factory(t);
    const profile = join(f.home, ".config/software-factory");
    mkdirSync(profile, { recursive: true });
    const block = ["parallel.mode: auto", "parallel.builders: 2"].join("\n");
    writeFileSync(join(profile, "profile.md"), `# Profile\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
    const who = "GIT_AUTHOR_NAME=T GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=T GIT_COMMITTER_EMAIL=t@example.invalid";
    const when = "GIT_AUTHOR_DATE='2026-01-01T00:00:00Z' GIT_COMMITTER_DATE='2026-01-01T00:00:00Z'";
    worker(t, f, { shell: `echo same > same.txt && git add same.txt && ${who} ${when} git commit -q -m same` });
    // Neither run takes the lock before both are at the bring-back (a start that met the held lock
    // would give up), then the first lookup (whichever run makes it) pauses after it has answered,
    // the lock held, until `go`.
    const [b1, b2] = ["r0001", "r0002"].map((id) => join(runnerDir(f.clone(id)), "branch.bundle"));
    const spy = standInGit(
      t,
      f,
      [
        `case " $* " in`,
        `*" -C $repo bundle verify "*)`,
        `  n=0; while [ -d '${gate}' ] && ! { [ -e '${b1}' ] && [ -e '${b2}' ]; } && [ $n -lt 6000 ]; do sleep 0.05; n=$((n+1)); done;;`,
        `esac`,
        `case " $* " in`,
        `${LOOKUP})`,
        `  input=$(cat); out=$(printf '%s\\n' "$input" | "$real" "$@"); st=$?`,
        `  if mkdir "$spy/first" 2>/dev/null; then`,
        `    printf '%s\\n' "$out" > "$spy/first/answered"`,
        `    n=0; while [ -d '${gate}' ] && [ ! -e '${go}' ] && [ $n -lt 6000 ]; do sleep 0.05; n=$((n+1)); done`,
        `  else printf '%s\\n' "$out" > "$spy/second-answered"; fi`,
        `  printf '%s\\n' "$out"; exit $st;;`,
        `esac`,
      ].join("\n"),
    );
    const one = startBin(t, f);
    await until(() => existsSync(join(f.clone("r0001"), ".factory-output/fake-record.json")));
    const two = startBin(t, f);
    await until(() => existsSync(join(spy, "first/answered")), 60_000);
    // Both are at the bring-back: the one that looked up first holds the lock, the other waits for it.
    await until(() => ["r0001", "r0002"].every((id) => existsSync(join(runnerDir(f.clone(id)), "branch.bundle"))), 60_000);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(existsSync(join(spy, "second-answered")), false, "the second looked up while the first held the lock");
    writeFileSync(go, "");
    const [a, b] = await Promise.all([one.done, two.done]);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(b.code, 0, b.stderr);
    const recs = ["r0001", "r0002"].map((id) => record(f, id));
    const withHead = recs.filter((r) => r.head !== undefined);
    assert.equal(withHead.length, 1, JSON.stringify(recs.map((r) => [r.id, r.head, r.fetched])));
    const winner = withHead[0]!;
    const loser = recs.find((r) => r.id !== winner.id)!;
    assert.deepEqual(readOwnCommits(runDir(f, winner.id)), [winner.head]);
    assert.deepEqual([loser.state, loser.fetched, loser.head], ["done", false, undefined]);
    assert.equal(existsSync(join(runDir(f, loser.id), OWN_COMMITS)), false);
    assert.equal(hasRef(f, REF(loser.id)), false);
    assert.match(readFileSync(join(spy, "second-answered"), "utf8"), new RegExp(`^${winner.head} commit \\d+$`, "m"));
  });
});
