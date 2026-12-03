import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FactoryError } from "../src/lib/errors.ts";
import { pinnedGit } from "../src/lib/pinned-git.ts";
import { run, runOk } from "../src/lib/proc.ts";
import type { RunResult } from "../src/lib/proc.ts";
import { mergeRun } from "../src/merge/cli.ts";
import type { MergeIo } from "../src/merge/cli.ts";
import { readRun, writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { checkWorkMerges, workState } from "../src/work/merged.ts";
import type { WorkState } from "../src/work/merged.ts";
import { ownCommitsByRun, readOwnCommits, readRecords, writeOwnCommits } from "../src/work/records.ts";
import { factory, PROJECT, record, runDir, runIn } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import type { FakeBehavior } from "./helpers/fake-claude.ts";
import { gitEnv, tempDir } from "./helpers/tmp.ts";

/*
 * `factory-merge`'s nonce and its check after the merge (spec 6.4 steps 10 and 11, "The nonce",
 * "Own commits", call 30, S31, S32, R113). The controls that make the nonce safe run
 * `bin/factory-merge` as a child, through its entry, with nothing stubbed; a chosen nonce only
 * in this process, through `MergeIo.nonce`. A fixed commit date comes from a stand-in `git` first
 * on PATH, never from a seam in the tool.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REAL_GIT = runOk("/bin/sh", ["-c", "command -v git"]).stdout.trim();
/** One instant, with its time zone, that the stand-in `git` commits at. */
const D = "@1780000000 +0200";
const NONCE = "0123456789abcdef0123456789abcdef";
const N1 = "11111111111111111111111111111111";
const N2 = "22222222222222222222222222222222";
const N3 = "33333333333333333333333333333333";
const PLACE = ["--work", "unitconv", "--milestone", "M2"];
const subjectOf = (id: string, task: string): string => `Merge factory/${id} (M2 T${task}) into work/unitconv`;

/** A run record as the runner writes one, of run `id` of work unitconv, based on `base`. */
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

/**
 * A stand-in `git` in a folder of its own: it logs each call's arguments to `$spy/calls.log`,
 * commits at `D`, runs `body` (with `$real` the real git and `$spy` its folder), then execs the
 * real git. Returns the folder to put first on PATH and the log's reader.
 */
function standInGit(t: TestContext, body = ""): { dir: string; spy: string; calls: () => string[] } {
  const dir = tempDir(t);
  const spy = join(dir, "spy");
  mkdirSync(spy);
  const log = join(spy, "calls.log");
  writeFileSync(log, "");
  const head = [
    "#!/bin/sh",
    `real='${REAL_GIT}'`,
    `spy='${spy}'`,
    `printf '%s\\n' "$*" >> "$spy/calls.log"`,
    `GIT_COMMITTER_DATE='${D}'; GIT_AUTHOR_DATE='${D}'; export GIT_COMMITTER_DATE GIT_AUTHOR_DATE`,
  ].join("\n");
  writeFileSync(join(dir, "git"), `${head}\n${body}\nexec "$real" "$@"\n`);
  chmodSync(join(dir, "git"), 0o755);
  return { dir, spy, calls: () => readFileSync(log, "utf8").split("\n").filter((l) => l !== "") };
}

interface W {
  f: Factory;
  repo: string;
  workspace: string;
  integration: string;
  runsDir: string;
  /** The tool's environment: the factory's, with `path` first on PATH when given. */
  env: NodeJS.ProcessEnv;
  genv: NodeJS.ProcessEnv;
  base: string;
  git: (...args: string[]) => string;
  ig: (...args: string[]) => string;
  /** Run `id` of `task`: one commit on `factory/<id>` from `from`, recorded with its head and own commits. */
  built: (id: string, task: string, from: string, path: string) => RunRecord;
  write: (r: RunRecord, own?: readonly string[]) => RunRecord;
  /** The coordinator's own commit on `work/unitconv`, with `mode`. */
  coord: (path: string, text: string, mode?: number) => string;
  merge: (id: string, io?: Partial<MergeIo>) => string;
  /** `bin/factory-merge <id>` as a child process, with `env` over the tool's. */
  child: (id: string, env?: NodeJS.ProcessEnv) => RunResult;
  tip: () => string;
  record: (id: string) => RunRecord;
  state: () => WorkState;
}

function setup(t: TestContext, path?: string): W {
  const f = factory(t);
  const genv = gitEnv(f.home);
  const env = { ...f.env, ...(path === undefined ? {} : { PATH: `${path}:${f.env.PATH ?? ""}` }) };
  const { repo, workspace } = f;
  const runsDir = join(workspace, "runs");
  mkdirSync(runsDir);
  const integration = join(f.worktreesRoot, PROJECT, "integration");
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env: genv }).stdout.trim();
  const ig = (...args: string[]): string => runOk("git", ["-C", integration, ...args], { env: genv }).stdout.trim();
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
  const built: W["built"] = (id, task, from, file) => {
    git("checkout", "-q", "-B", `factory/${id}`, from);
    writeFileSync(join(repo, file), `${id} ${file}\n`);
    git("add", "--", file);
    git("commit", "-q", "-m", `${id}: ${file}`);
    const head = git("rev-parse", "HEAD");
    git("checkout", "-q", "main");
    return write(rec(id, from, { task, head }), [head]);
  };
  const coord: W["coord"] = (file, text, mode = 0o644) => {
    mkdirSync(dirname(join(integration, file)), { recursive: true });
    writeFileSync(join(integration, file), text, { mode });
    chmodSync(join(integration, file), mode);
    ig("add", "--", file);
    ig("commit", "-q", "-m", `coordinator: ${file}`);
    return ig("rev-parse", "HEAD");
  };
  const g = pinnedGit(repo, genv);
  return {
    f,
    repo,
    workspace,
    integration,
    runsDir,
    env,
    genv,
    base: git("rev-parse", "main"),
    git,
    ig,
    built,
    write,
    coord,
    merge: (id, io = {}) => mergeRun({ run: id, workspace }, env, { stdout: () => {}, nonce: () => NONCE, lockWaitMs: 100, ...io }),
    child: (id, over = {}) => run(join(root, "bin/factory-merge"), [id, "--workspace", workspace], { env: { ...env, ...over }, cwd: workspace }),
    tip: () => git("rev-parse", "refs/heads/work/unitconv"),
    record: (id) => readRun(join(runsDir, id)),
    state: () => workState(g, repo, runsDir, "unitconv", "main", readRecords(runsDir)),
  };
}

/** A commit's message: what follows its header's blank line. */
function messageOf(w: W, sha: string): string {
  const raw = runOk("git", ["-C", w.repo, "cat-file", "commit", sha], { env: w.genv }).stdout;
  return raw.slice(raw.indexOf("\n\n") + 2);
}

/** What `git interpret-trailers --parse` reads back from merge `sha`'s message. */
function trailersOf(w: W, sha: string): string {
  return runOk("git", ["-C", w.repo, "interpret-trailers", "--parse"], { env: w.genv, input: messageOf(w, sha) }).stdout;
}

/**
 * The stand-in sibling `id` of `task`: git's merge of `head` onto `T` (its parents, the tree
 * `merge-tree --write-tree` gives, the owner's identity, at `D`) once per message, under one
 * octopus commit on `factory/<id>`, all recorded as its own. Returns the planted merges.
 */
function plant(w: W, id: string, task: string, T: string, head: string, messages: readonly string[]): string[] {
  const tree = (w.git("merge-tree", "--write-tree", T, head).split("\n")[0] ?? "").trim();
  const env = { ...w.genv, GIT_AUTHOR_DATE: D, GIT_COMMITTER_DATE: D };
  const planted = messages.map(
    (message) => runOk("git", ["-C", w.repo, "commit-tree", tree, "-p", T, "-p", head], { env, input: message }).stdout.trim(),
  );
  const parents = planted.flatMap((sha) => ["-p", sha]);
  const octopus = w.git("commit-tree", `${w.base}^{tree}`, "-p", w.base, ...parents, "-m", `${id}: octopus`);
  w.git("update-ref", `refs/heads/factory/${id}`, octopus);
  w.write(rec(id, w.base, { task, head: octopus }), [octopus, ...planted]);
  return planted;
}

const withTrailer = (subject: string, nonce: string): string => `${subject}\n\nFactory-Merge: ${nonce}\n`;

/** Returns each of `nonces` in turn; a call past them fails the test. */
function nonces(...ns: string[]): () => string {
  let i = 0;
  return () => {
    const n = ns[i];
    i += 1;
    if (n === undefined) throw new Error(`nonce asked for a try past the ${ns.length}th`);
    return n;
  };
}

const failed =
  (exitCode = 70) =>
  (e: unknown): boolean => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, "git-failed", e.message);
    assert.equal(e.exitCode, exitCode);
    return true;
  };

const count = (calls: readonly string[], pattern: RegExp): number => calls.filter((c) => pattern.test(c)).length;
const MERGE_CALL = / merge --no-ff --no-edit -m /;
const RESET_KEEP = / reset --keep --end-of-options [0-9a-f]{40}$/;

/** Every file under `dir`, links not followed. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isDirectory()) out.push(...filesUnder(p));
    else if (st.isFile()) out.push(p);
  }
  return out;
}

describe("the merge's trailer", () => {
  test("the message is the subject, a blank line and one trailer, Factory-Merge: <the nonce>", (t) => {
    const w = setup(t);
    w.built("r0057", "5", w.base, "a.txt");
    w.merge("r0057");
    const M = w.tip();
    assert.equal(messageOf(w, M), withTrailer(subjectOf("r0057", "5"), NONCE));
    assert.equal(trailersOf(w, M), `Factory-Merge: ${NONCE}\n`);
    assert.equal(w.record("r0057").merged, M);
  });

  test("a nonce that isn't 32 hex is git-failed (70) before any merge", (t) => {
    const w = setup(t);
    w.built("r0057", "5", w.base, "a.txt");
    assert.throws(() => w.merge("r0057", { nonce: () => "not a nonce" }), failed());
    assert.equal(w.tip(), w.base);
    assert.equal(w.record("r0057").merged, undefined);
  });

  test("never shared (child): two merges carry two different 32-hex trailers", (t) => {
    const w = setup(t);
    w.built("r0057", "5", w.base, "a.txt");
    w.built("r0058", "6", w.base, "b.txt");
    for (const id of ["r0057", "r0058"]) {
      const r = w.child(id);
      assert.equal(r.status, 0, r.stderr);
    }
    const [a, b] = [w.record("r0057").merged ?? "", w.record("r0058").merged ?? ""].map((sha) => trailersOf(w, sha));
    assert.match(a ?? "", /^Factory-Merge: [0-9a-f]{32}\n$/);
    assert.match(b ?? "", /^Factory-Merge: [0-9a-f]{32}\n$/);
    assert.notEqual(a, b);
  });

  test("written nowhere (child): not in stdout or stderr, nor in any file of the workspace or HOME", (t) => {
    const w = setup(t);
    w.built("r0057", "5", w.base, "a.txt");
    const r = w.child("r0057");
    assert.equal(r.status, 0, r.stderr);
    const nonce = (/^Factory-Merge: ([0-9a-f]{32})$/m.exec(trailersOf(w, w.tip())) ?? [])[1] ?? "";
    assert.match(nonce, /^[0-9a-f]{32}$/);
    assert.ok(!r.stdout.includes(nonce) && !r.stderr.includes(nonce));
    const files = [...filesUnder(w.workspace), ...filesUnder(w.f.home)];
    assert.ok(files.some((p) => p.startsWith(w.integration)), "the integration worktree is under HOME");
    for (const p of files) assert.ok(!readFileSync(p).includes(nonce), `the nonce is in ${p}`);
  });

  test("no date from the environment (child): a 2001 GIT_COMMITTER_DATE and GIT_AUTHOR_DATE don't reach git", (t) => {
    const w = setup(t);
    w.built("r0057", "5", w.base, "a.txt");
    const start = Math.floor(Date.now() / 1000);
    const r = w.child("r0057", { GIT_COMMITTER_DATE: "2001-01-01T00:00:00Z", GIT_AUTHOR_DATE: "2001-01-01T00:00:00Z" });
    const end = Math.ceil(Date.now() / 1000);
    assert.equal(r.status, 0, r.stderr);
    for (const at of w.git("log", "-1", "--format=%ct %at", w.tip()).split(" ").map(Number)) {
      assert.ok(at >= start && at <= end, `${at} is outside ${start}..${end}`);
    }
  });
});

describe("the pre-mint (B's Major 2, A's M5; spec 10.1 #4)", { skip: process.platform !== "darwin" }, () => {
  test("a sibling's own commit that is git's merge without the trailer is not the tool's merge", async (t) => {
    const f = factory(t, { commit: { path: "work.txt", content: "w\n" } });
    const genv = gitEnv(f.home);
    const integration = join(f.worktreesRoot, PROJECT, "integration");
    f.git("branch", "work/unitconv", "main");
    mkdirSync(dirname(integration), { recursive: true });
    f.git("worktree", "add", "-q", integration, "work/unitconv");
    const worker = (b: FakeBehavior): void => {
      f.env.PATH = `${installFakeClaude(t, b)}:${f.env.PATH ?? ""}`;
    };

    const first = await runIn(f, "builder", [...PLACE, "--task", "5"]);
    assert.equal(first.code, 0, first.stderr);
    const head = record(f, "r0001").head ?? "";
    const T = f.git("rev-parse", "refs/heads/work/unitconv");
    const name = f.git("config", "user.name");
    const email = f.git("config", "user.email");
    const ident = [
      `GIT_AUTHOR_NAME='${name}'`,
      `GIT_AUTHOR_EMAIL='${email}'`,
      `GIT_COMMITTER_NAME='${name}'`,
      `GIT_COMMITTER_EMAIL='${email}'`,
      `GIT_AUTHOR_DATE='${D}'`,
      `GIT_COMMITTER_DATE='${D}'`,
    ];
    worker({
      shell: [
        `${ident.join(" ")}; export GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL GIT_AUTHOR_DATE GIT_COMMITTER_DATE`,
        `tree=$(git merge-tree --write-tree ${T} ${head} | head -n 1) || exit 1`,
        `m=$(printf '%s\\n' '${subjectOf("r0001", "5")}' | git commit-tree "$tree" -p ${T} -p ${head}) || exit 1`,
        `o=$(git commit-tree "HEAD^{tree}" -p HEAD -p "$m" -m 'octopus') || exit 1`,
        `git reset -q --hard "$o"`,
      ].join("\n"),
    });
    const second = await runIn(f, "builder", [...PLACE, "--task", "6"]);
    assert.equal(second.code, 0, second.stderr);
    const own58 = readOwnCommits(runDir(f, "r0002")) ?? [];
    assert.equal(own58.length, 2, "the octopus and the pre-minted merge are r0002's own");

    const git = standInGit(t);
    const merged = run(join(root, "bin/factory-merge"), ["r0001", "--workspace", f.workspace], {
      env: { ...f.env, PATH: `${git.dir}:${f.env.PATH ?? ""}` },
      cwd: f.workspace,
    });
    assert.equal(merged.status, 0, merged.stderr);
    const M = f.git("rev-parse", "refs/heads/work/unitconv");

    // The control: the tool's merge less its trailer is exactly r0002's pre-minted own commit.
    const header = (field: string): string[] => {
      const line = runOk("git", ["-C", f.repo, "cat-file", "commit", M], { env: genv }).stdout.split("\n").find((l) => l.startsWith(`${field} `)) ?? "";
      const m = /^\w+ (.*) <(.*)> (\d+ [+-]\d{4})$/.exec(line);
      assert.ok(m !== null, line);
      return [m[1] ?? "", m[2] ?? "", `@${m[3] ?? ""}`];
    };
    const [an, ae, ad] = header("author");
    const [cn, ce, cd] = header("committer");
    assert.equal(cd, D, "the tool's git committed at D");
    const bare = runOk("git", ["-C", f.repo, "commit-tree", f.git("rev-parse", `${M}^{tree}`), "-p", T, "-p", head], {
      env: { ...genv, GIT_AUTHOR_NAME: an, GIT_AUTHOR_EMAIL: ae, GIT_AUTHOR_DATE: ad, GIT_COMMITTER_NAME: cn, GIT_COMMITTER_EMAIL: ce, GIT_COMMITTER_DATE: cd },
      input: `${subjectOf("r0001", "5")}\n`,
    }).stdout.trim();
    assert.ok(own58.includes(bare), "without its trailer the tool's merge would be r0002's own commit");

    const g = pinnedGit(f.repo, genv);
    const records = readRecords(join(f.workspace, "runs"));
    assert.equal(ownCommitsByRun(g, f.repo, join(f.workspace, "runs"), records).has(M), false);
    assert.equal(record(f, "r0001").merged, M);
    const ws = workState(g, f.repo, join(f.workspace, "runs"), "unitconv", "main", records);
    assert.deepEqual(ws.unrecorded, []);
    assert.ok(![...ws.runs.values()].includes("in-work"), JSON.stringify([...ws.runs]));

    worker({ commit: { path: "suite.txt", content: "s\n" } });
    const suite = await runIn(f, "builder", [...PLACE, "--task", "suite", "--base", "work/unitconv"]);
    assert.doesNotMatch(suite.stderr, /sibling-base/);
    assert.equal(suite.code, 0, suite.stderr);
  });
});

describe("collisions (in-process, the nonces chosen)", () => {
  test("N1 planted: the merge is found in the sibling's own commits, undone, and made again with N2", (t) => {
    const git = standInGit(t);
    const w = setup(t, git.dir);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const T = w.tip();
    const planted = plant(w, "r0058", "6", T, r.head ?? "", [withTrailer(subjectOf("r0057", "5"), N1)]);
    w.merge("r0057", { nonce: nonces(N1, N2) });
    const M = w.tip();
    assert.ok(!planted.includes(M));
    assert.equal(w.record("r0057").merged, M);
    assert.equal(trailersOf(w, M), `Factory-Merge: ${N2}\n`);
    assert.equal(w.git("log", "-1", "--format=%P", M), `${T} ${r.head ?? ""}`);
    assert.equal(count(git.calls(), MERGE_CALL), 2);
    assert.equal(count(git.calls(), RESET_KEEP), 1);
  });

  test("N1, N2 and N3 planted: git-failed (70), the branch at T, nothing recorded, the worktree clean", (t) => {
    const git = standInGit(t);
    const w = setup(t, git.dir);
    const r = w.built("r0057", "5", w.base, "a.txt");
    const T = w.tip();
    plant(w, "r0058", "6", T, r.head ?? "", [N1, N2, N3].map((n) => withTrailer(subjectOf("r0057", "5"), n)));
    assert.throws(() => w.merge("r0057", { nonce: nonces(N1, N2, N3) }), failed());
    assert.equal(w.tip(), T);
    assert.equal(w.record("r0057").merged, undefined);
    assert.equal(w.ig("status", "--porcelain"), "");
    assert.equal(count(git.calls(), MERGE_CALL), 3);
    assert.equal(count(git.calls(), RESET_KEEP), 3);
  });

  test("the undo checks its tip (B's m7): a commit put on top before it is git-failed (70), nothing moved", (t) => {
    const git = standInGit(
      t,
      [
        `case " $* " in`,
        `*" merge --no-ff "*) touch "$spy/merged";;`,
        `*" rev-parse --verify --end-of-options HEAD^{commit} "*)`,
        `  if [ -f "$spy/merged" ]; then`,
        `    n=$(cat "$spy/n" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$spy/n"`,
        `    if [ "$n" = 2 ]; then "$real" -C "$INTEGRATION" commit -q --allow-empty -m 'on top'; fi`,
        `  fi;;`,
        `esac`,
      ].join("\n"),
    );
    const w = setup(t, git.dir);
    w.env.INTEGRATION = w.integration;
    const r = w.built("r0057", "5", w.base, "a.txt");
    const T = w.tip();
    const [planted] = plant(w, "r0058", "6", T, r.head ?? "", [withTrailer(subjectOf("r0057", "5"), N1)]);
    assert.throws(() => w.merge("r0057", { nonce: nonces(N1, N2) }), failed());
    const tip = w.tip();
    assert.equal(w.git("log", "-1", "--format=%s", tip), "on top");
    assert.equal(w.git("rev-parse", `${tip}^`), planted);
    assert.equal(w.record("r0057").merged, undefined);
    assert.equal(count(git.calls(), RESET_KEEP), 0);
  });
});

describe("hooks (A's M6, call 30)", () => {
  test("the work branch's own hooks never run (child); the owner's in <common>/hooks do", (t) => {
    const w = setup(t);
    const marks = tempDir(t);
    w.git("config", "core.hooksPath", ".githooks");
    w.coord(".githooks/pre-merge-commit", `#!/bin/sh\ntouch '${join(marks, "tracked")}'\n`, 0o755);
    const owners = join(w.repo, ".git/hooks/pre-merge-commit");
    mkdirSync(dirname(owners), { recursive: true });
    writeFileSync(owners, `#!/bin/sh\ntouch '${join(marks, "owner")}'\n`, { mode: 0o755 });
    w.built("r0057", "5", w.base, "a.txt");
    const r = w.child("r0057");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(join(marks, "tracked")), false, "the tracked hook ran");
    assert.equal(existsSync(join(marks, "owner")), true, "the owner's hook didn't run");
    assert.equal(w.record("r0057").merged, w.tip());
  });

  test("a commit-msg hook that strips the trailer, its merge pre-minted (child): three tries, git-failed (70)", (t) => {
    const git = standInGit(t);
    const w = setup(t, git.dir);
    const hook = join(w.repo, ".git/hooks/commit-msg");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nsed -i '' '/^Factory-Merge:/d' \"$1\"\n", { mode: 0o755 });
    const r = w.built("r0057", "5", w.base, "a.txt");
    const T = w.tip();
    const [stripped] = plant(w, "r0058", "6", T, r.head ?? "", [`${subjectOf("r0057", "5")}\n`]);
    const out = w.child("r0057");
    assert.equal(out.status, 70, out.stderr);
    assert.match(out.stderr, /^factory-merge: git-failed: /);
    assert.ok(out.stderr.includes(stripped?.slice(0, 7) ?? "-"), out.stderr);
    assert.ok(out.stderr.includes("r0058"), out.stderr);
    assert.equal(w.tip(), T);
    assert.equal(w.record("r0057").merged, undefined);
    assert.equal(w.ig("status", "--porcelain"), "");
    assert.equal(count(git.calls(), MERGE_CALL), 3);
    assert.equal(count(git.calls(), RESET_KEEP), 3);
  });
});

describe("the check after (step 11; B's Major 1)", () => {
  // git 2.54.0 writes the merge's tree before pre-merge-commit runs: a hook's `git add` there only
  // leaves the file staged. A post-merge hook can still change what the branch's tip is.
  for (const [name, body, changed] of [
    [
      "replaces the merge by one with a file added",
      "echo extra > extra.txt && git add extra.txt && n=$(git commit-tree $(git write-tree) -p HEAD^1 -p HEAD^2 -m changed) && git update-ref HEAD $n",
      "tree",
    ],
    ["commits on top of the merge", "n=$(git commit-tree 'HEAD^{tree}' -p HEAD -m 'on top') && git update-ref HEAD $n", "parents"],
  ] as const) {
    test(`a post-merge hook that ${name}: git-failed (70), nothing recorded, reported unrecorded`, (t) => {
      const w = setup(t);
      const hook = join(w.repo, ".git/hooks/post-merge");
      mkdirSync(dirname(hook), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      const r = w.built("r0057", "5", w.base, "a.txt");
      const T = w.tip();
      assert.throws(() => w.merge("r0057"), (e: unknown) => failed()(e) && e instanceof Error && e.message.includes(changed));
      const tip = w.tip();
      const M = changed === "tree" ? tip : w.git("rev-parse", `${tip}^`);
      assert.equal(w.git("log", "-1", "--format=%P", M), `${T} ${r.head ?? ""}`);
      assert.equal(w.git("ls-tree", "--name-only", M).split("\n").includes("extra.txt"), changed === "tree");
      assert.equal(w.record("r0057").merged, undefined);
      const g = pinnedGit(w.repo, w.genv);
      const records = readRecords(w.runsDir);
      const own = ownCommitsByRun(g, w.repo, w.runsDir, records);
      const unrecorded = checkWorkMerges(g, w.repo, records, own, "refs/heads/work/unitconv", "refs/heads/main");
      assert.deepEqual(unrecorded.map((u) => u.run), ["r0057"]);
      assert.equal(unrecorded[0]?.sha, M);
    });
  }

  test("a hook that leaves the index alone merges and records as usual", (t) => {
    const w = setup(t);
    const marks = tempDir(t);
    const hook = join(w.repo, ".git/hooks/pre-merge-commit");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ntouch '${join(marks, "ran")}'\n`, { mode: 0o755 });
    w.built("r0057", "5", w.base, "a.txt");
    w.merge("r0057");
    assert.equal(existsSync(join(marks, "ran")), true);
    assert.equal(w.record("r0057").merged, w.tip());
    assert.deepEqual(w.state().unrecorded, []);
  });
});
