import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appendWaiver } from "../src/bar/waivers.ts";
import { recordProject } from "../src/config/repo-record.ts";
import { loadConfig } from "../src/config/resolve.ts";
import { layout } from "../src/lib/paths.ts";
import { pinnedGit } from "../src/lib/pinned-git.ts";
import { runOk } from "../src/lib/proc.ts";
import type { RunRecord } from "../src/run/status.ts";
import { mergeRun, writeRun } from "./helpers/bar-records.ts";
import type { BarFixture } from "./helpers/bar-records.ts";
import { runBin } from "./helpers/cli.ts";
import { PROJECT, factory } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { gitEnv, tempDir } from "./helpers/tmp.ts";

/*
 * The landing's bar (spec 5.1.3, 5.7 item 5, 6.4; S42, S43, S68; 10.1 #7): `factory-land` refuses
 * `bar-unmet` inside its lock, after every earlier refusal and before the guard's scan, and on
 * success prints each security review not required and the lane. Temporary repos, with records
 * written as the runner and `factory-merge` write them (`test/helpers/bar-records.ts`).
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCENARIOS = join(root, "test/fixtures/scenarios/M1.md");
const SLUG = "notesexport";
const sha7 = (s: string): string => s.slice(0, 7);

/** A test factory as `factory-init` leaves it, its project recorded, with `work/<slug>` in the integration worktree. */
interface LandBar extends BarFixture {
  factory: Factory;
  integration: string;
}

function landBar(t: TestContext, slug = SLUG): LandBar {
  const fa = factory(t);
  const env = gitEnv(fa.home);
  recordProject(fa.workspace, PROJECT, env);
  mkdirSync(join(layout({ HOME: fa.home }).configRoot, "waivers", PROJECT), { recursive: true, mode: 0o700 });
  mkdirSync(join(fa.workspace, "proposals", slug), { recursive: true });
  const integration = join(fa.worktreesRoot, PROJECT, "integration");
  fa.git("worktree", "add", "-q", "-b", `work/${slug}`, integration, "main");
  // The coordinator's git: in the integration worktree, never the owner's main checkout.
  const git = (...args: string[]): string => runOk("git", ["-C", integration, ...args], { env }).stdout.trim();
  const commit: BarFixture["commit"] = (branch, files, message, from) => {
    git("checkout", "-q", ...(from === undefined ? [branch] : ["-B", branch, from]));
    for (const [path, text] of Object.entries(files)) {
      if (text === null) {
        git("rm", "-q", "--", path);
        continue;
      }
      mkdirSync(dirname(join(integration, path)), { recursive: true });
      writeFileSync(join(integration, path), text);
      git("add", "-f", "--", path);
    }
    git("commit", "-q", "--allow-empty", "-m", message);
    const head = git("rev-parse", "HEAD");
    git("checkout", "-q", `work/${slug}`);
    return head;
  };
  const status = (text: string): void => writeFileSync(join(fa.workspace, "proposals", slug, "STATUS.md"), text);
  const c = loadConfig(fa.workspace, layout({ HOME: fa.home }));
  const g = pinnedGit(fa.repo, env);
  return { workspace: fa.workspace, repo: fa.repo, slug, main: "main", env, g, c, git, commit, status, factory: fa, integration };
}

const tip = (f: LandBar): string => f.git("rev-parse", `work/${f.slug}`);
const mainSha = (f: LandBar): string => f.factory.git("rev-parse", "main");

/** A run of `role` for the work, at or above every floor (`fable`, `xhigh`), at the work's tip unless `r` says. */
function check(f: LandBar, id: string, role: string, r: Partial<RunRecord> = {}): RunRecord {
  return writeRun(f.workspace, { id, role, work: f.slug, model: "fable", effort: "xhigh", base: tip(f), ...r });
}

/** A builder run of the work changing `files`, made at the work's tip and merged as `factory-merge` merges; its head. */
function built(f: LandBar, id: string, files: Record<string, string>, r: Partial<RunRecord> = {}): string {
  check(f, id, "builder", { task: id.slice(-1), ...r });
  return mergeRun(f, id, files).head ?? "";
}

function landBin(f: LandBar): { status: number | null; stdout: string; stderr: string } {
  return runBin("factory-land", [f.slug], { env: f.factory.env, cwd: f.workspace });
}

const ledger = (f: LandBar): string => readFileSync(join(f.workspace, "ledger/progress.md"), "utf8");

/** `factory-land` refused `code` with nothing landed: main's head and the ledger as they were. */
function refused(f: LandBar, code: string): string {
  const old = mainSha(f);
  const before = ledger(f);
  const r = landBin(f);
  assert.equal(r.status, 65, r.stderr);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, new RegExp(`^factory-land: ${code}: `));
  assert.equal(mainSha(f), old, "main moved");
  // factory-land writes no ledger line on any path (src/land/ never touches it): this guards a regression.
  assert.equal(ledger(f), before, "a ledger line was written");
  return r.stderr;
}

/** `factory-land` landed the work; its output's lines before the last. */
function landed(f: LandBar): string[] {
  const old = mainSha(f);
  const work = tip(f);
  const r = landBin(f);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  const lines = r.stdout.split("\n");
  assert.equal(lines.pop(), "");
  assert.equal(lines.pop(), `work/${f.slug}: landed on main, ${sha7(old)}..${sha7(work)}`);
  assert.equal(mainSha(f), work);
  return lines;
}

const LIGHT_LANE = "lane: light (change-v1 approved; no plan, no milestone)";

/** A light work (`change-v1: approved`): builder r0001 changing `src/a.ts`, merged; its task review r0002; the suite run r0004. */
function lightWork(t: TestContext): { f: LandBar; head: string } {
  const f = landBar(t);
  f.status("size: small\nchange-v1: approved\n");
  const head = built(f, "r0001", { "src/a.ts": "export const a = 1;\n" }, { base: mainSha(f) });
  check(f, "r0002", "task-reviewer", { base: head });
  check(f, "r0004", "builder", { task: "suite" });
  return { f, head };
}

describe("factory-land checks the bar (S42)", () => {
  test("a light work missing its security review is bar-unmet with 5.1.3's message, nothing landed", (t) => {
    const { f, head } = lightWork(t);
    const err = refused(f, "bar-unmet");
    assert.equal(
      err,
      "factory-land: bar-unmet: notesexport (light lane: change-v1 approved) is missing: security review " +
        `(no counted security-reviewer run of this work, with no milestone, at or after r0001's head ${sha7(head)}); ` +
        "run it: only the owner can waive a check\n",
    );
    assert.ok(!err.includes("factory-bar waive"));
  });

  test("it lands once a counted security-reviewer run is recorded, and prints its lane", (t) => {
    const { f } = lightWork(t);
    // One below its floor doesn't count.
    check(f, "r0003", "security-reviewer", { model: "sonnet", effort: "high" });
    assert.match(refused(f, "bar-unmet"), /r0003 set aside: below its floor/);
    check(f, "r0005", "security-reviewer");
    assert.deepEqual(landed(f), [LIGHT_LANE]);
  });

  test("it lands once the owner waives the security review", (t) => {
    const { f } = lightWork(t);
    appendWaiver(layout({ HOME: f.factory.home }), PROJECT, f.slug, { at: "", kind: "waive", items: ["security-review"], said: "for me alone" });
    assert.deepEqual(landed(f), [LIGHT_LANE]);
  });

  test("a full work lands with its checks and prints lane: full (a promoted plan)", (t) => {
    const f = landBar(t);
    const plan = "# notesexport plan\n\n## Milestone 1: export\n\n### Task 1: one\n\nText.\n";
    const promoted = f.commit(`work/${f.slug}`, { "docs/plans/notesexport.md": plan }, "docs: notesexport plan");
    f.status(`size: large\nplan-v1: promoted ${sha7(promoted)}\n`);
    writeFileSync(join(f.workspace, "proposals", f.slug, "plan-v1.md"), plan);
    const head = built(f, "r0001", { "src/a.ts": "export const a = 1;\n" }, { base: mainSha(f), milestone: "M1" });
    check(f, "r0002", "task-reviewer", { base: head, milestone: "M1" });
    check(f, "r0011", "design-checker");
    check(f, "r0012", "design-reviewer");
    check(f, "r0013", "security-reviewer");
    check(f, "r0014", "architecture-reviewer", { milestone: "M1" });
    check(f, "r0015", "scenario-writer", { milestone: "M1" });
    check(f, "r0016", "verifier", { milestone: "M1" });
    // Without M1's security review it is refused, naming the lane and the check.
    assert.match(refused(f, "bar-unmet"), /^factory-land: bar-unmet: notesexport \(full lane: a promoted plan\) is missing: security review M1 \(/);
    check(f, "r0017", "final-reviewer");
    check(f, "r0018", "security-reviewer", { milestone: "M1" });
    assert.deepEqual(landed(f), ["lane: full (a promoted plan)"]);
  });

  test("a survey's slug in the light lane lands with its survey review, and its lane says so", (t) => {
    const f = landBar(t, "onboarding");
    f.status("size: small\nchange-v1: approved\n");
    const head = built(f, "r0001", { "src/a.ts": "export const a = 1;\n" }, { base: mainSha(f) });
    check(f, "r0002", "task-reviewer", { base: head });
    check(f, "r0003", "security-reviewer");
    check(f, "r0004", "builder", { task: "suite" });
    assert.match(refused(f, "bar-unmet"), /^factory-land: bar-unmet: onboarding \(light lane: change-v1 approved\) is missing: survey review \(/);
    check(f, "r0005", "design-reviewer");
    assert.deepEqual(landed(f), ["lane: light (change-v1 approved; no plan, no milestone; and its survey review)"]);
  });
});

/** A `running` record of run `id`, whose runner is this test process. */
function liveRecord(workspace: string, id: string): void {
  mkdirSync(join(workspace, "runs", id), { recursive: true });
  const record = {
    id,
    role: "builder",
    model: "opus",
    effort: "high",
    base: "0".repeat(40),
    branch: `factory/${id}`,
    clone: "/nowhere",
    startedAt: new Date().toISOString(),
    pid: process.pid,
    state: "running",
    fetched: false,
    integrity: [],
  };
  writeFileSync(join(workspace, "runs", id, "run.json"), `${JSON.stringify(record, null, 2)}\n`);
}

describe("the bar's place: after every earlier refusal, before the guard", () => {
  test("a live run still refuses first", (t) => {
    const { f } = lightWork(t);
    liveRecord(f.workspace, "r0009");
    refused(f, "run-live");
  });

  test("a missing work branch with no records is no-branch, not bar-unmet", (t) => {
    const f = landBar(t);
    refused({ ...f, slug: "otherwork" }, "no-branch");
  });

  test("a guard hit in a work that also fails the bar is bar-unmet", (t) => {
    const f = landBar(t);
    mkdirSync(join(f.workspace, "scenarios"));
    copyFileSync(SCENARIOS, join(f.workspace, "scenarios/M1.md"));
    f.status("size: small\nchange-v1: approved\n");
    const head = built(f, "r0001", { "src/notes.ts": "// Quenby oat milk\n// SC-M1-02\n" }, { base: mainSha(f) });
    check(f, "r0002", "task-reviewer", { base: head });
    check(f, "r0004", "builder", { task: "suite" });
    const err = refused(f, "bar-unmet");
    for (const secret of ["Quenby", "SC-M1-02"]) assert.ok(!err.includes(secret), secret);
    // With the bar met, the guard's hit is what refuses.
    check(f, "r0005", "security-reviewer");
    refused(f, "guard-hit");
  });
});

test("a work branch moved while the bar reads it lands nothing (git-failed)", (t) => {
  const { f } = lightWork(t);
  check(f, "r0005", "security-reviewer");
  const judged = tip(f);
  // One the bar takes as well (a promotion path), so only the move itself can refuse it.
  const other = f.commit(`work/${f.slug}`, { "docs/design/notesexport-notes.md": "notes\n" }, "an unjudged commit");
  f.git("reset", "-q", "--hard", judged);
  // A stand-in git that moves work/<slug> once, at the bar's first object lookup, then runs git.
  const real = runOk("/usr/bin/which", ["git"], { env: f.env }).stdout.trim();
  const dir = tempDir(t);
  const once = join(dir, "moved");
  const move = `[ -e '${once}' ] || { touch '${once}'; '${real}' -C '${f.repo}' update-ref refs/heads/work/${f.slug} ${other}; }`;
  writeFileSync(join(dir, "git"), `#!/bin/sh\nfor a; do if [ "$a" = --batch-check ]; then ${move}; break; fi; done\nexec '${real}' "$@"\n`, {
    mode: 0o755,
  });
  const old = mainSha(f);
  const r = runBin("factory-land", [f.slug], { env: { ...f.factory.env, PATH: `${dir}:${f.factory.env.PATH ?? ""}` }, cwd: f.workspace });
  assert.equal(r.status, 70, r.stderr);
  assert.equal(r.stderr, `factory-land: git-failed: work/${f.slug} moved from ${sha7(judged)} to ${sha7(other)} while the bar was read\n`);
  assert.equal(mainSha(f), old);
});

test("a work branch moved A to B and back while the bar reads it can't make the bar judge B (the controller's ruling on T13)", (t) => {
  const { f } = lightWork(t);
  check(f, "r0005", "security-reviewer");
  // B, off the work branch: a promotion path only, which the bar lets land.
  const b = f.commit("elsewhere", { "docs/design/notesexport-notes.md": "notes\n" }, "a clean commit", tip(f));
  // A, the work branch's tip: the coordinator's commit to src/, which no check covers.
  const a = f.commit(`work/${f.slug}`, { "src/coord.ts": "export {};\n" }, "coordinator: a change");
  // A stand-in git that logs each call, moves work/<slug> to B at land's own ancestry check (after land
  // read A, before the bar runs) and back to A at the bar's listing of the coordinator's commits
  // (rev-list --parents), then runs git. A bar that read the branch by name would judge B and let it land.
  const real = runOk("/usr/bin/which", ["git"], { env: f.env }).stdout.trim();
  const dir = tempDir(t);
  const log = join(dir, "calls.log");
  const [toB, toA] = [join(dir, "to-b"), join(dir, "to-a")];
  const move = (marker: string, to: string): string =>
    `touch '${marker}'; '${real}' -C '${f.repo}' update-ref refs/heads/work/${f.slug} ${to}`;
  const script = [
    "#!/bin/sh",
    `printf '%s\\n' "$*" >> '${log}'`,
    "anc=; rl=; par=; other=",
    'for a; do case "$a" in --is-ancestor) anc=1;; rev-list) rl=1;; --parents) par=1;; --first-parent|--no-walk) other=1;; esac; done',
    `if [ -n "$anc" ] && [ ! -e '${toB}' ]; then ${move(toB, b)}; fi`,
    `if [ -n "$rl" ] && [ -n "$par" ] && [ -z "$other" ] && [ -e '${toB}' ] && [ ! -e '${toA}' ]; then ${move(toA, a)}; fi`,
    `exec '${real}' "$@"`,
  ];
  writeFileSync(join(dir, "git"), `${script.join("\n")}\n`, { mode: 0o755 });
  const old = mainSha(f);
  const r = runBin("factory-land", [f.slug], { env: { ...f.factory.env, PATH: `${dir}:${f.factory.env.PATH ?? ""}` }, cwd: f.workspace });
  assert.equal(r.status, 65, r.stderr);
  assert.equal(
    r.stderr,
    `factory-land: bar-unmet: notesexport (light lane: change-v1 approved) a commit no check covers: ${sha7(a)} "src/coord.ts"; ` +
      "run it: only the owner can waive a check\n",
  );
  assert.equal(mainSha(f), old);
  assert.equal(tip(f), a, "the stand-in moved work/<slug> to B and back to A");
  const calls = readFileSync(log, "utf8").split("\n").filter((l) => l !== "");
  const first = calls.findIndex((l) => l.includes("merge-base --is-ancestor"));
  assert.ok(first >= 0, calls.join("\n"));
  const bar = calls.slice(first + 1);
  assert.ok(bar.some((l) => l.includes(a)), bar.join("\n"));
  for (const l of bar) {
    assert.ok(!l.includes(`work/${f.slug}`), l);
    assert.ok(!l.includes(b), l);
  }
});

test("the main branch moved to C and back while the bar reads can't hide C (the controller's ruling on T13)", (t) => {
  const { f } = lightWork(t);
  check(f, "r0005", "security-reviewer");
  const old = mainSha(f);
  // C, on the work branch: the coordinator's commit to src/, which no check covers; then a clean
  // commit above it, so the tip is not C.
  const c = f.commit(`work/${f.slug}`, { "src/coord.ts": "export {};\n" }, "coordinator: a change");
  f.commit(`work/${f.slug}`, { "docs/design/notesexport-notes.md": "notes\n" }, "a clean commit");
  // A stand-in git that logs each call, moves main to C at land's own ancestry check (after land read
  // `old`, before the bar runs) and back to `old` at the bar's listing of the coordinator's commits
  // (rev-list --parents), then runs git. A bar that read main by name would judge `<tip> ^C` and let C land.
  const real = runOk("/usr/bin/which", ["git"], { env: f.env }).stdout.trim();
  const dir = tempDir(t);
  const log = join(dir, "calls.log");
  const [toC, toOld] = [join(dir, "to-c"), join(dir, "to-old")];
  const move = (marker: string, to: string): string => `touch '${marker}'; '${real}' -C '${f.repo}' update-ref refs/heads/main ${to}`;
  const script = [
    "#!/bin/sh",
    `printf '%s\\n' "$*" >> '${log}'`,
    "anc=; rl=; par=; other=",
    'for a; do case "$a" in --is-ancestor) anc=1;; rev-list) rl=1;; --parents) par=1;; --first-parent|--no-walk) other=1;; esac; done',
    `if [ -n "$anc" ] && [ ! -e '${toC}' ]; then ${move(toC, c)}; fi`,
    `if [ -n "$rl" ] && [ -n "$par" ] && [ -z "$other" ] && [ -e '${toC}' ] && [ ! -e '${toOld}' ]; then ${move(toOld, old)}; fi`,
    `exec '${real}' "$@"`,
  ];
  writeFileSync(join(dir, "git"), `${script.join("\n")}\n`, { mode: 0o755 });
  const r = runBin("factory-land", [f.slug], { env: { ...f.factory.env, PATH: `${dir}:${f.factory.env.PATH ?? ""}` }, cwd: f.workspace });
  assert.equal(r.status, 65, r.stderr);
  assert.equal(
    r.stderr,
    `factory-land: bar-unmet: notesexport (light lane: change-v1 approved) a commit no check covers: ${sha7(c)} "src/coord.ts"; ` +
      "run it: only the owner can waive a check\n",
  );
  assert.equal(mainSha(f), old);
  const calls = readFileSync(log, "utf8").split("\n").filter((l) => l !== "");
  const first = calls.findIndex((l) => l.includes("merge-base --is-ancestor"));
  assert.ok(first >= 0, calls.join("\n"));
  assert.ok(existsSync(toOld), "the stand-in moved main to C and back");
  const bar = calls.slice(first + 1);
  assert.ok(bar.some((l) => l.includes(`^${old}`)), bar.join("\n"));
  for (const l of bar) {
    assert.ok(!l.includes("refs/heads/main"), l);
    assert.ok(!l.includes(`^${c}`), l);
  }
});

test("a git read only the bar makes failing refuses the landing (ancestry-unknown), nothing landed", (t) => {
  const { f } = lightWork(t);
  check(f, "r0005", "security-reviewer");
  // A stand-in git that fails the bar's object lookup at the work's tip (`cat-file --batch-check` asked
  // `<tip>:<path>`; no other caller asks with a `:`), then runs git for every other call.
  const real = runOk("/usr/bin/which", ["git"], { env: f.env }).stdout.trim();
  const dir = tempDir(t);
  const failed = join(dir, "failed");
  const script = [
    "#!/bin/sh",
    `for a; do if [ "$a" = --batch-check ]; then in=$(cat); case "$in" in *:*) : > '${failed}'; exit 128;; esac; printf '%s\\n' "$in" | exec '${real}' "$@"; fi; done`,
    `exec '${real}' "$@"`,
  ];
  writeFileSync(join(dir, "git"), `${script.join("\n")}\n`, { mode: 0o755 });
  const old = mainSha(f);
  const before = ledger(f);
  const r = runBin("factory-land", [f.slug], { env: { ...f.factory.env, PATH: `${dir}:${f.factory.env.PATH ?? ""}` }, cwd: f.workspace });
  assert.ok(existsSync(failed), "the stand-in never failed the bar's read");
  assert.equal(r.status, 65, r.stderr);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, `factory-land: ancestry-unknown: git cat-file --batch-check at work/${f.slug}'s tip failed (exit 128)\n`);
  assert.equal(mainSha(f), old);
  assert.equal(ledger(f), before);
});

describe("records and waivers the bar can't read refuse the landing", () => {
  test("a waivers file that is a link is waiver-unreadable", (t) => {
    const { f } = lightWork(t);
    const real = join(tempDir(t), "waivers.md");
    writeFileSync(real, "");
    symlinkSync(real, join(layout({ HOME: f.factory.home }).configRoot, "waivers", PROJECT, `${f.slug}.md`));
    refused(f, "waiver-unreadable");
  });

  test("a waivers file that doesn't parse is bad-waiver", (t) => {
    const { f } = lightWork(t);
    writeFileSync(join(layout({ HOME: f.factory.home }).configRoot, "waivers", PROJECT, `${f.slug}.md`), "not a waivers file\n");
    refused(f, "bad-waiver");
  });

  test("a STATUS.md that is a link is record-unreadable", (t) => {
    const { f } = lightWork(t);
    const status = join(f.workspace, "proposals", f.slug, "STATUS.md");
    const real = join(tempDir(t), "STATUS.md");
    writeFileSync(real, readFileSync(status, "utf8"));
    rmSync(status);
    symlinkSync(real, status);
    refused(f, "record-unreadable");
  });
});

describe("docs and tests (10.1 #7; spec 5.7 item 5; S68)", () => {
  /** A light work whose builders r0001 (`docs/a.md`) and r0002 (`test/a.test.ts`) merged, each with its task review, and a suite run. */
  function docsWork(t: TestContext): LandBar {
    const f = landBar(t);
    f.status("size: small\nchange-v1: approved\n");
    const a = built(f, "r0001", { "docs/a.md": "a\n" }, { base: mainSha(f) });
    const b = built(f, "r0002", { "test/a.test.ts": "x\n" });
    check(f, "r0003", "task-reviewer", { base: a });
    check(f, "r0004", "task-reviewer", { base: b });
    check(f, "r0005", "builder", { task: "suite" });
    return f;
  }

  test("a light work of docs and tests only lands with no security review, and says why", (t) => {
    const f = docsWork(t);
    assert.deepEqual(landed(f), ["security review: not required: docs and tests only (2 paths)", LIGHT_LANE]);
  });

  test("one more run touching src/a.ts is bar-unmet until a security review at a base holding its head", (t) => {
    const f = docsWork(t);
    const before = tip(f);
    const code = built(f, "r0006", { "src/a.ts": "export {};\n" });
    check(f, "r0007", "task-reviewer", { base: code });
    check(f, "r0008", "builder", { task: "suite" });
    assert.match(refused(f, "bar-unmet"), new RegExp(`missing: security review \\(.*at or after r0006's head ${sha7(code)}\\)`));
    check(f, "r0009", "security-reviewer", { base: before });
    refused(f, "bar-unmet");
    check(f, "r0010", "security-reviewer");
    assert.deepEqual(landed(f), [LIGHT_LANE]);
  });

  test("with security.review-docs-and-tests: true in the profile, the docs work is bar-unmet", (t) => {
    const f = docsWork(t);
    const file = layout({ HOME: f.factory.home }).profileFile;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "# Profile\n\n```factory\nsecurity.review-docs-and-tests: true\n```\n");
    assert.match(refused(f, "bar-unmet"), /is missing: security review \(/);
  });

  const PLAN2 = "# notesexport plan\n\n## Milestone 1: export\n\n### Task 1: one\n\nText.\n\n## Milestone 2: docs\n\n### Task 2: two\n\nText.\n";

  /** A full work of two milestones: M1's builder changed code, M2's `m2Files`; every check but M2's security review. */
  function twoMilestones(t: TestContext, m2Files: Record<string, string>): LandBar {
    const f = landBar(t);
    const promoted = f.commit(`work/${f.slug}`, { "docs/plans/notesexport.md": PLAN2 }, "docs: notesexport plan");
    f.status(`size: large\nplan-v1: promoted ${sha7(promoted)}\n`);
    writeFileSync(join(f.workspace, "proposals", f.slug, "plan-v1.md"), PLAN2);
    const h1 = built(f, "r0001", { "src/a.ts": "export {};\n" }, { base: mainSha(f), milestone: "M1" });
    check(f, "r0002", "task-reviewer", { base: h1, milestone: "M1" });
    const h2 = built(f, "r0003", m2Files, { milestone: "M2", task: "2" });
    check(f, "r0004", "task-reviewer", { base: h2, milestone: "M2" });
    let n = 10;
    const next = (): string => `r00${(n += 1)}`;
    for (const role of ["design-checker", "design-reviewer", "security-reviewer", "final-reviewer"]) check(f, next(), role);
    for (const m of ["M1", "M2"]) {
      for (const role of ["architecture-reviewer", "security-reviewer", "scenario-writer", "verifier"]) {
        if (!(m === "M2" && role === "security-reviewer")) check(f, next(), role, { milestone: m });
      }
    }
    return f;
  }

  test("a full work's milestone of docs and tests only lands with no security review for it, and says why", (t) => {
    const f = twoMilestones(t, { "docs/a.md": "a\n", "test/a.test.ts": "x\n" });
    assert.deepEqual(landed(f), ["security review M2: not required: docs and tests only (2 paths)", "lane: full (a promoted plan)"]);
  });

  test("a full work's milestone with a code run is bar-unmet until its own security review", (t) => {
    const f = twoMilestones(t, { "docs/a.md": "a\n", "src/b.ts": "export {};\n" });
    assert.match(refused(f, "bar-unmet"), /is missing: security review M2 \(/);
    check(f, "r0040", "security-reviewer", { milestone: "M2" });
    assert.deepEqual(landed(f), ["lane: full (a promoted plan)"]);
  });
});
