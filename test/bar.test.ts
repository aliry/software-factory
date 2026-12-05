import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { USAGE, main, parseBarArgs } from "../src/bar/cli.ts";
import { appendWaiver } from "../src/bar/waivers.ts";
import { recordProject } from "../src/config/repo-record.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { GATE_TAIL, tokenName } from "../src/lib/owner-gate.ts";
import type { GateIo, Proc, TtyIo } from "../src/lib/owner-gate.ts";
import { layout } from "../src/lib/paths.ts";
import type { RunRecord } from "../src/run/status.ts";
import { barFixture, mergeRun, writeRun } from "./helpers/bar-records.ts";
import type { BarFixture } from "./helpers/bar-records.ts";
import { runBin } from "./helpers/cli.ts";
import { recordWorkspaceRepo, registerWorkspace, writeCurrentVersion } from "./helpers/factory.ts";
import { tempDir } from "./helpers/tmp.ts";

/*
 * `factory-bar` (spec 5.1.3, 5.2, 5.4, 5.7 item 5, 6.4; 10.1 #4): `show`, `restore` and what is
 * refused before the gate run `bin/factory-bar` as a child; every call that reaches the owner gate
 * runs `main` in this process with a fake `GateIo`.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SLUG = "notesexport";
/** The project the workspace records in its git config. */
const PROJECT = "notesapp";
/** factory.md's `project`, which the waivers' path never follows. */
const MD_PROJECT = "notesweb";

const BASE_LINES = readFileSync(join(root, "defaults/factory.md"), "utf8")
  .split("\n")
  .flatMap((l) => {
    const m = /^roles\.([a-z-]+)\.(model|effort): (\S+)$/.exec(l);
    return m ? [[`${m[1]}.${m[2]}`, m[3] ?? ""] as const] : [];
  });
const floorValue = (role: string, attr: "model" | "effort"): string => BASE_LINES.find(([k]) => k === `${role}.${attr}`)?.[1] ?? "";

interface W extends BarFixture {
  home: string;
  configRoot: string;
  /** `waivers/<PROJECT>/<SLUG>.md`. */
  waivers: string;
  ledger: string;
}

/** A workspace `factory-init` made, its project recorded as `notesapp` (factory.md says `notesweb`), with a work branch. */
function work(t: TestContext, lines: string[] = [], slug = SLUG): W {
  const f = barFixture(t, slug);
  const home = f.c.home;
  const ws = f.workspace;
  mkdirSync(join(ws, "ledger"));
  const block = [`project: ${MD_PROJECT}`, `repo: ${f.repo}`, ...lines].join("\n");
  writeFileSync(join(ws, "factory.md"), `# Notes\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
  writeFileSync(join(ws, "ledger/progress.md"), "# Progress\n");
  writeCurrentVersion(ws);
  recordWorkspaceRepo(ws, f.repo, f.env);
  registerWorkspace(ws, home);
  recordProject(ws, PROJECT, f.env);
  const configRoot = layout(f.env).configRoot;
  for (const p of [PROJECT, MD_PROJECT]) mkdirSync(join(configRoot, "waivers", p), { recursive: true, mode: 0o700 });
  mkdirSync(join(configRoot, "gate"), { recursive: true, mode: 0o700 });
  return { ...f, home, configRoot, waivers: join(configRoot, "waivers", PROJECT, `${slug}.md`), ledger: join(ws, "ledger/progress.md") };
}

const sha7 = (s: string): string => s.slice(0, 7);
const mainSha = (w: W): string => w.git("rev-parse", "main");
const tip = (w: W): string => w.git("rev-parse", `work/${SLUG}`);

function check(w: W, id: string, role: string, r: Partial<RunRecord> = {}): RunRecord {
  return writeRun(w.workspace, { id, role, work: SLUG, model: floorValue(role, "model"), effort: floorValue(role, "effort"), base: tip(w), ...r });
}

function built(w: W, id: string, files?: Record<string, string | null>, r: Partial<RunRecord> = {}): string {
  check(w, id, "builder", { task: id.slice(-1), ...r });
  return mergeRun(w, id, files).head ?? "";
}

function bar(w: W, args: string[], env: NodeJS.ProcessEnv = w.env): { status: number | null; stdout: string; stderr: string } {
  return runBin("factory-bar", args, { cwd: w.workspace, env });
}

/** `show --work`'s output, which must succeed. */
function shown(w: W): string[] {
  const r = bar(w, ["show", "--work", SLUG]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  return r.stdout.trimEnd().split("\n");
}

function nothingWritten(w: W, ledger = "# Progress\n"): void {
  assert.equal(existsSync(w.waivers), false, "a waivers file was written");
  assert.equal(readFileSync(w.ledger, "utf8"), ledger);
}

// ---------------------------------------------------------------------------------------------
// The gate's fakes, as test/owner-gate.test.ts builds them

const p = (pid: number, ppid: number, tty: string, etimeS: number, command: string): Proc => ({ pid, ppid, tty, etimeS, command });
const LAUNCHD = p(1, 0, "??", 99999, "/sbin/launchd");
const TERMINAL = p(400, 1, "??", 9000, "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal");
const LOGIN = p(450, 400, "ttys003", 8000, "login -pf someone");
const ZSH = p(500, 450, "ttys003", 8000, "-zsh");
const CLAUDE = p(800, 500, "ttys003", 600, "claude");
const SHELL = p(900, 800, "ttys003", 1, "/bin/zsh -c -l source ~/.claude/shell-snapshots/snapshot-zsh.sh && eval 'factory-bar waive x' < /dev/null");
const SELF = p(950, 900, "ttys003", 0, "node /opt/plugin/src/bar/cli.ts waive x");
const BASE = [LAUNCHD, TERMINAL, LOGIN, ZSH, CLAUDE];
const DIRECT = [...BASE, SHELL, SELF];
const OWN_TERMINAL = [LAUNCHD, TERMINAL, LOGIN, ZSH, { ...SELF, ppid: 500 }];
const WRAPPED = [...BASE, SHELL, p(930, 900, "ttys003", 0, "timeout 30 factory-bar waive x"), { ...SELF, ppid: 930 }];

function psText(table: Proc[]): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  const etime = (s: number): string => `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
  return `${table.map((x) => `${x.pid} ${x.ppid} ${x.tty} ${etime(x.etimeS)} ${x.command}`).join("\n")}\n`;
}

class FakeTty implements TtyIo {
  out = "";
  answer: string;
  constructor(answer: string) {
    this.answer = answer;
  }
  write(s: string): void {
    this.out += s;
  }
  readLine(): string | undefined {
    return this.answer;
  }
  close(): void {}
}

interface Called {
  code: number;
  stdout: string;
  stderr: string;
}

/** `main` in this process from the workspace, the lease naming CLAUDE, the clock at `nowMs`. */
function inProcess(w: W, argv: string[], g: { table?: Proc[]; tty?: FakeTty; hookShipped?: boolean; nowMs?: number; lockWaitMs?: number } = {}): Called {
  const nowMs = g.nowMs ?? 1_800_000_000_400;
  const nowS = Math.floor(nowMs / 1000);
  writeFileSync(join(w.workspace, "coordinator.lease"), `session: abc\npid: 800\nstart: ${nowS - 600}\nsince: 2027-01-15 08:00\n`);
  let stdout = "";
  let stderr = "";
  const io: Partial<GateIo> & { stdout: (s: string) => void; stderr: (s: string) => void; lockWaitMs?: number } = {
    cwd: w.workspace,
    ps: () => psText(g.table ?? DIRECT),
    selfPid: 950,
    home: w.home,
    nowMs: () => nowMs,
    readText: () => undefined,
    openTty: () => g.tty,
    stdout: (s) => {
      stdout += s;
    },
    stderr: (s) => {
      stderr += s;
    },
  };
  if (g.hookShipped !== undefined) io.hookShipped = g.hookShipped;
  if (g.lockWaitMs !== undefined) io.lockWaitMs = g.lockWaitMs;
  const code = main(argv, w.env, io);
  return { code, stdout, stderr };
}

const WORDS = "this export is for me alone";
const waiveArgv = (said = WORDS, items = "security-review"): string[] => ["waive", SLUG, items, "--said", said];

/** The blocks of the waivers file, by kind. */
function blocks(w: W): string[] {
  return existsSync(w.waivers) ? [...readFileSync(w.waivers, "utf8").matchAll(/^## .* · (waive|restore)$/gm)].map((m) => m[1] ?? "") : [];
}

// ---------------------------------------------------------------------------------------------

describe("parseBarArgs", () => {
  test("show, waive and restore, --workspace resolved against cwd", () => {
    assert.deepEqual(parseBarArgs(["show"], "/w"), { command: "show", workspace: "/w" });
    assert.deepEqual(parseBarArgs(["show", "--work", SLUG, "--workspace", "x"], "/w"), { command: "show", work: SLUG, workspace: "/w/x" });
    assert.deepEqual(parseBarArgs(waiveArgv(), "/w"), { command: "waive", slug: SLUG, items: ["security-review"], said: WORDS, workspace: "/w" });
    assert.deepEqual(parseBarArgs(["restore", SLUG, "scenarios,final-review"], "/w"), {
      command: "restore",
      slug: SLUG,
      items: ["scenarios", "final-review"],
      workspace: "/w",
    });
  });

  test("a usage error is 64", () => {
    for (const argv of [
      [],
      ["list"],
      ["show", "extra"],
      ["show", "--work", "Bad"],
      ["show", "--said", "x"],
      ["waive", SLUG, "security-review"],
      ["waive", "Bad", "security-review", "--said", "x"],
      ["waive", SLUG, "--said", "x"],
      ["restore", SLUG, "scenarios", "--said", "x"],
      ["restore", SLUG],
      ["--workspace", "w", "waive", SLUG, "security-review", "--said", "x"],
    ]) {
      assert.throws(
        () => parseBarArgs(argv, "/w"),
        (e: unknown) => e instanceof FactoryError && e.exitCode === 64,
        argv.join(" "),
      );
    }
  });
});

describe("show with no --work", () => {
  test("the floor, each library role's floor and what it runs, each check role's state, and the two keys", (t) => {
    const w = work(t);
    const r = bar(w, ["show"]);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0);
    const lines = r.stdout.trimEnd().split("\n");
    assert.equal(lines[0], "floor: sonnet medium");
    assert.ok(lines.includes("builder: floor sonnet high; runs sonnet high"), r.stdout);
    assert.ok(lines.includes("security-reviewer: floor fable high; runs fable high (waivable)"), r.stdout);
    assert.ok(lines.includes("task-reviewer: floor opus xhigh; runs opus xhigh"), r.stdout);
    assert.ok(lines.includes("verifier: floor opus medium; runs opus medium (waivable)"), r.stdout);
    assert.equal(lines.filter((l) => /^[a-z-]+: floor /.test(l)).length, 14);
    assert.ok(lines.includes("checks: design-checker on"), r.stdout);
    assert.ok(lines.includes("checks: task-reviewer on"), r.stdout);
    assert.equal(lines.filter((l) => l.startsWith("checks: ")).length, 9);
    assert.ok(lines.includes("scenarios.depth: standard"), r.stdout);
    assert.ok(lines.includes("security.review-designs: true"), r.stdout);
  });

  test("a standing compromise shows on its check role's line, and on the key's own", (t) => {
    const w = work(t, ["roles.verifier.enabled: false", "roles.security-reviewer.effort: low", "roles.builder.model: opus", "scenarios.depth: none"]);
    const r = bar(w, ["show"]);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trimEnd().split("\n");
    const line = (start: string): string => lines.find((l) => l.startsWith(start)) ?? "";
    assert.match(line("checks: verifier "), /^checks: verifier off; standing compromise: roles\.verifier\.enabled = false {2}\(project\): /);
    assert.match(line("checks: security-reviewer "), /^checks: security-reviewer on; standing compromise: roles\.security-reviewer\.effort = low {2}\(project\): below the plugin's high$/);
    assert.equal(line("security-reviewer: "), "security-reviewer: floor fable high; runs fable low (waivable)");
    assert.equal(line("builder: "), "builder: floor sonnet high; runs opus high");
    assert.match(line("scenarios.depth: "), /^scenarios\.depth: none; standing compromise: scenarios\.depth = none {2}\(project\): /);
  });

  test("a workspace role file's standing compromise shows on its role's line, or on its own", (t) => {
    const w = work(t);
    mkdirSync(join(w.workspace, "roles"));
    for (const f of ["security-reviewer.md", "builder.md", "foo.add.md"]) writeFileSync(join(w.workspace, "roles", f), "# x\n");
    const r = bar(w, ["show"]);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trimEnd().split("\n");
    const line = (start: string): string => lines.find((l) => l.startsWith(start)) ?? "";
    assert.match(line("checks: security-reviewer "), /^checks: security-reviewer on; standing compromise: roles\/security-reviewer\.md {2}\(workspace\): a workspace can't replace a library role; /);
    assert.equal(line("security-reviewer: "), "security-reviewer: floor fable high; runs fable high (waivable)");
    assert.match(line("builder: "), /^builder: floor sonnet high; runs sonnet high; standing compromise: roles\/builder\.md {2}\(workspace\): /);
    assert.ok(lines.includes("standing compromise: roles/foo.add.md  (workspace): foo is no library role; a custom role is edited in its own file, roles/foo.md"), r.stdout);
  });

  test("a role's model that isn't one is bad-config (65)", (t) => {
    const w = work(t, ["roles.verifier.effort: loud"]);
    const r = bar(w, ["show"]);
    assert.equal(r.status, 65);
    assert.match(r.stderr, /^factory-bar: bad-config: /);
  });
});

describe("show --work", () => {
  test("5.1.3's light example: the lane, the task review, the missing security review, the suite run, the run set aside, waived: none", (t) => {
    const w = work(t);
    w.status("size: small\nchange-v1: approved\n");
    const head = built(w, "r0211", undefined, { base: mainSha(w) });
    check(w, "r0212", "task-reviewer", { base: head });
    check(w, "r0213", "security-reviewer", { workerStatus: "BLOCKED" });
    check(w, "r0214", "builder", { task: "suite" });
    assert.deepEqual(shown(w), [
      "work: notesexport  lane: light (change-v1 approved; no plan, no milestone)",
      `task review: r0212 reviewed builder r0211 (${sha7(head)})`,
      `security review: missing: none at or after ${sha7(head)}`,
      `suite run: r0214 at ${sha7(tip(w))}`,
      "set aside: r0213 security-reviewer: BLOCKED",
      "waived: none",
    ]);
  });

  test("a waived check prints with the owner's words, once on the check's line and once under waived:", (t) => {
    const w = work(t);
    w.status("size: small\nchange-v1: approved\n");
    const head = built(w, "r0001", undefined, { base: mainSha(w) });
    check(w, "r0002", "task-reviewer", { base: head });
    const r = inProcess(w, waiveArgv(), { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(shown(w), [
      "work: notesexport  lane: light (change-v1 approved; no plan, no milestone)",
      `task review: r0002 reviewed builder r0001 (${sha7(head)})`,
      `security review: waived ("${WORDS}")`,
      `suite run: missing: none at or after ${sha7(head)}`,
      `waived: security-review ("${WORDS}")`,
    ]);
  });

  test("a light work of docs and tests only: its security review is not required, and not under waived:", (t) => {
    const w = work(t);
    w.status("size: small\nchange-v1: approved\n");
    const a = built(w, "r0001", { "docs/a.md": "a\n" }, { base: mainSha(w) });
    const b = built(w, "r0002", { "test/a.test.ts": "x\n" });
    check(w, "r0003", "task-reviewer", { base: a });
    check(w, "r0004", "task-reviewer", { base: b });
    check(w, "r0005", "builder", { task: "suite" });
    const lines = shown(w);
    assert.ok(lines.includes("security review: not required: docs and tests only (2 paths)"), lines.join("\n"));
    assert.equal(lines.at(-1), "waived: none");
  });

  test("a full work's milestone of docs only: security review M2 is not required; a missing check is listed", (t) => {
    const w = work(t);
    const plan = "# notesexport plan\n\n## Milestone 1: one\n\n### Task 1: one\n\n## Milestone 2: two\n\n### Task 2: two\n";
    const promoted = w.commit(`work/${SLUG}`, { "docs/plans/notesexport.md": plan }, "docs: the plan");
    w.status(`size: large\nplan-v1: promoted ${sha7(promoted)}\n`);
    writeFileSync(join(w.workspace, "proposals", SLUG, "plan-v1.md"), plan);
    const h1 = built(w, "r0001", { "src/a.ts": "export {};\n" }, { base: mainSha(w), milestone: "M1" });
    check(w, "r0002", "task-reviewer", { base: h1, milestone: "M1" });
    const docs = Object.fromEntries(Array.from({ length: 12 }, (_, k) => [`docs/d${k}.md`, `${k}\n`]));
    const h2 = built(w, "r0003", docs, { milestone: "M2", task: "2" });
    check(w, "r0004", "task-reviewer", { base: h2, milestone: "M2" });
    let n = 10;
    for (const role of ["design-checker", "design-reviewer", "security-reviewer"]) check(w, `r00${++n}`, role);
    for (const m of ["M1", "M2"]) {
      for (const role of ["architecture-reviewer", "security-reviewer", "scenario-writer", "verifier"]) {
        if (!(m === "M2" && role === "security-reviewer")) check(w, `r00${++n}`, role, { milestone: m });
      }
    }
    const lines = shown(w);
    assert.equal(lines[0], "work: notesexport  lane: full (a promoted plan)");
    assert.ok(lines.includes("security review M2: not required: docs and tests only (12 paths)"), lines.join("\n"));
    assert.ok(lines.includes("security review M1: r0015"), lines.join("\n"));
    assert.ok(lines.includes("final review: missing: none"), lines.join("\n"));
    assert.equal(lines.at(-1), "waived: none");
  });

  test("a full work with no plan copy prints the plan as missing and exits 0", (t) => {
    const w = work(t);
    w.status("size: large\nplan-v1: approved\n");
    built(w, "r0001", undefined, { base: mainSha(w), milestone: "M1" });
    const lines = shown(w);
    assert.match(lines[0] ?? "", /^work: notesexport {2}lane: full /);
    assert.ok(lines.some((l) => l.startsWith("plan: missing: ")), lines.join("\n"));
  });

  test("a coordinator commit outside the promotion paths prints as uncovered", (t) => {
    const w = work(t);
    w.status("size: small\nchange-v1: approved\n");
    const sha = w.commit(`work/${SLUG}`, { "src/x.ts": "x\n" }, "the coordinator's own");
    const lines = shown(w);
    assert.ok(lines.includes(`uncovered: ${sha7(sha)} "src/x.ts"`), lines.join("\n"));
  });

  test("the survey lane: its survey review, met by a design-reviewer run, or waived by design-review", (t) => {
    const w = work(t, [], "onboarding");
    writeRun(w.workspace, { id: "r0001", role: "design-reviewer", work: "onboarding", model: floorValue("design-reviewer", "model"), effort: floorValue("design-reviewer", "effort"), base: w.git("rev-parse", "work/onboarding") });
    const r = bar(w, ["show", "--work", "onboarding"]);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trimEnd().split("\n");
    assert.equal(lines[0], "work: onboarding  lane: survey (a survey's slug)");
    assert.ok(lines.some((l) => l.startsWith("survey review: r0001")), r.stdout);
    assert.equal(lines.at(-1), "waived: none");
    const v = work(t, [], "onboarding");
    const waived = inProcess(v, ["waive", "onboarding", "design-review", "--said", WORDS], { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false });
    assert.equal(waived.code, 0, waived.stderr);
    const after = bar(v, ["show", "--work", "onboarding"]);
    assert.equal(after.status, 0, after.stderr);
    assert.deepEqual(after.stdout.trimEnd().split("\n"), [
      "work: onboarding  lane: survey (a survey's slug)",
      `survey review: waived ("${WORDS}")`,
      `waived: design-review ("${WORDS}")`,
    ]);
  });

  test("a survey's slug shown light adds its survey review to the lane line", (t) => {
    const w = work(t, [], "resurvey20261203");
    w.status("size: small\nchange-v1: approved\n");
    const r = bar(w, ["show", "--work", "resurvey20261203"]);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trimEnd().split("\n");
    assert.equal(lines[0], "work: resurvey20261203  lane: light (change-v1 approved; no plan, no milestone; and its survey review)");
    assert.ok(lines.some((l) => l.startsWith("survey review: missing: ")), r.stdout);
  });

  test("the none lane: nothing shows a lane, waived: none", (t) => {
    const lines = shown(work(t));
    assert.equal(lines[0], "work: notesexport  lane: none (nothing shows a lane)");
    assert.equal(lines.at(-1), "waived: none");
  });

  test("a full work with scenarios waived: the scenario writer's and the verifier's lines, in phase 1", (t) => {
    const w = work(t);
    const plan = "# notesexport plan\n\n## Milestone 1: one\n\n### Task 1: one\n";
    const promoted = w.commit(`work/${SLUG}`, { "docs/plans/notesexport.md": plan }, "docs: the plan");
    w.status(`size: large\nplan-v1: promoted ${sha7(promoted)}\n`);
    writeFileSync(join(w.workspace, "proposals", SLUG, "plan-v1.md"), plan);
    const h1 = built(w, "r0001", { "src/a.ts": "export {};\n" }, { base: mainSha(w), milestone: "M1" });
    check(w, "r0002", "task-reviewer", { base: h1, milestone: "M1" });
    const r = inProcess(w, waiveArgv(WORDS, "scenarios"), { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false });
    assert.equal(r.code, 0, r.stderr);
    const lines = shown(w);
    const writer = lines.indexOf(`scenario writer M1: waived ("${WORDS}")`);
    const verifier = lines.indexOf(`verifier M1: waived ("${WORDS}")`);
    assert.ok(writer > 0 && verifier === writer + 1, lines.join("\n"));
    assert.ok(lines.findIndex((l) => l.startsWith("design check")) < writer, lines.join("\n"));
    assert.ok(lines.findIndex((l) => l.startsWith("task review:")) > verifier, lines.join("\n"));
    assert.ok(lines.findIndex((l) => l.startsWith("final review")) > verifier, lines.join("\n"));
    assert.equal(lines.filter((l) => /^(scenario writer|verifier)( M\d+)?: missing/.test(l)).length, 0, lines.join("\n"));
    assert.equal(lines.at(-1), `waived: scenarios ("${WORDS}")`);
  });

  test("a waived check prints only where the lane needs it, once per milestone (review-1 Minor 4)", (t) => {
    const light = work(t);
    light.status("size: small\nchange-v1: approved\n");
    const r = inProcess(light, waiveArgv(), { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false });
    assert.equal(r.code, 0, r.stderr);
    const lightLines = shown(light);
    assert.equal(lightLines.filter((l) => l.startsWith("security review")).length, 0, lightLines.join("\n"));
    assert.equal(lightLines.at(-1), `waived: security-review ("${WORDS}")`);

    const w = work(t);
    const plan = "# notesexport plan\n\n## Milestone 1: one\n\n### Task 1: one\n\n## Milestone 2: two\n\n### Task 2: two\n";
    const promoted = w.commit(`work/${SLUG}`, { "docs/plans/notesexport.md": plan }, "docs: the plan");
    w.status(`size: large\nplan-v1: promoted ${sha7(promoted)}\n`);
    writeFileSync(join(w.workspace, "proposals", SLUG, "plan-v1.md"), plan);
    const waived = inProcess(w, waiveArgv(WORDS, "security-review"), { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false });
    assert.equal(waived.code, 0, waived.stderr);
    const lines = shown(w).filter((l) => l.startsWith("security review"));
    assert.deepEqual(lines, [`security review M1: waived ("${WORDS}")`, `security review M2: waived ("${WORDS}")`]);
  });

  describe("refusals, each 65", () => {
    const refused = (w: W, code: string, env?: NodeJS.ProcessEnv): void => {
      const r = bar(w, ["show", "--work", SLUG], env);
      assert.equal(r.status, 65, r.stderr);
      assert.match(r.stderr, new RegExp(`^factory-bar: ${code}: `));
      assert.equal(r.stdout, "");
    };
    const light = (t: TestContext, lines: string[] = []): W => {
      const w = work(t, lines);
      w.status("size: small\nchange-v1: approved\n");
      const head = built(w, "r0001", undefined, { base: mainSha(w) });
      check(w, "r0002", "task-reviewer", { base: head });
      check(w, "r0003", "security-reviewer");
      return w;
    };

    test("bad-config", (t) => refused(light(t, ["promote.plan-dir: /abs"]), "bad-config"));

    test("bad-run-record", (t) => {
      const w = light(t);
      mkdirSync(join(w.workspace, "runs", "r0009"));
      writeFileSync(join(w.workspace, "runs", "r0009", "run.json"), "{ not json");
      refused(w, "bad-run-record");
    });

    test("record-unreadable", (t) => {
      const w = light(t);
      symlinkSync(join(w.workspace, "runs", "r0003"), join(w.workspace, "runs", "r0009"));
      refused(w, "record-unreadable");
    });

    test("ancestry-unknown", (t) => {
      const w = light(t);
      const real = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
      const dir = tempDir(t);
      writeFileSync(join(dir, "git"), `#!/bin/sh\ncase " $* " in *" merge-base "*) exit 128;; esac\nexec '${real}' "$@"\n`);
      chmodSync(join(dir, "git"), 0o755);
      refused(w, "ancestry-unknown", { ...w.env, PATH: `${dir}:${w.env.PATH ?? ""}` });
    });

    test("bad-waiver", (t) => {
      const w = light(t);
      writeFileSync(w.waivers, "# Waivers: notesexport\n\nnot a block\n", { mode: 0o600 });
      refused(w, "bad-waiver");
    });

    test("waiver-unreadable", (t) => {
      const w = light(t);
      const elsewhere = join(tempDir(t), "x.md");
      writeFileSync(elsewhere, "# Waivers: notesexport\n");
      symlinkSync(elsewhere, w.waivers);
      refused(w, "waiver-unreadable");
    });
  });
});

describe("waive: refused before the gate (64), nothing written", () => {
  test("the gated subcommand after an option", (t) => {
    const w = work(t);
    const r = bar(w, ["--workspace", w.workspace, "waive", SLUG, "security-review", "--said", "x"]);
    assert.equal(r.status, 64);
    assert.match(r.stderr, /^factory-bar: usage: "waive" must come first/);
    nothingWritten(w);
  });

  test("a repeated option: the owner may have read only its first value", (t) => {
    const w = work(t);
    for (const argv of [
      [...waiveArgv(), "--said", "something else"],
      [...waiveArgv(), "--workspace", w.workspace, "--workspace", w.workspace],
      ["show", "--work", SLUG, "--work", SLUG],
    ]) {
      const r = bar(w, argv);
      assert.equal(r.status, 64, argv.join(" "));
      assert.match(r.stderr, /^factory-bar: usage: --(said|workspace|work) is given twice: give each option once/, argv.join(" "));
    }
    nothingWritten(w);
  });

  test("a bad item is bad-waiver-item; the task review is never one", (t) => {
    const w = work(t);
    for (const item of ["security-reviews", "task-review", "model:builder=fable", "security-review,"]) {
      const r = bar(w, waiveArgv("x", item));
      assert.equal(r.status, 64, item);
      assert.match(r.stderr, /^factory-bar: bad-waiver-item: /, item);
    }
    nothingWritten(w);
  });

  test("--said empty, or over 500 bytes", (t) => {
    const w = work(t);
    for (const said of ["", "   ", "x".repeat(501)]) {
      const r = bar(w, waiveArgv(said));
      assert.equal(r.status, 64, said);
      assert.match(r.stderr, /^factory-bar: usage: --said /);
    }
    nothingWritten(w);
  });
});

describe("waive through the gate, in this process", () => {
  test("from the owner's terminal, y writes the block and the ledger line, under the project the git config records", (t) => {
    const w = work(t);
    const tty = new FakeTty("y");
    const r = inProcess(w, waiveArgv(), { table: OWN_TERMINAL, tty, hookShipped: false });
    assert.equal(r.code, 0, r.stderr);
    assert.match(tty.out, /- items: security-review\n- said: "this export is for me alone"\n.*\nWrite this\? \[y\/N\] $/s);
    assert.deepEqual(blocks(w), ["waive"]);
    assert.match(readFileSync(w.waivers, "utf8"), /^# Waivers: notesexport\n\n## \d{4}-\d{2}-\d{2} \d{2}:\d{2} · waive\n- items: security-review\n- said: "this export is for me alone"\n/);
    assert.deepEqual(readdirSync(join(w.configRoot, "waivers", MD_PROJECT)), []);
    assert.match(readFileSync(w.ledger, "utf8"), /^# Progress\n\n## \d{4}-\d{2}-\d{2} \d{2}:\d{2} — waiver: notesexport security-review "this export is for me alone"\n$/);
    assert.equal(r.stdout, `waived: security-review ("${WORDS}")\n`);
  });

  test("answering N writes nothing (gate-declined)", (t) => {
    const w = work(t);
    const r = inProcess(w, waiveArgv(), { table: OWN_TERMINAL, tty: new FakeTty("N"), hookShipped: false });
    assert.equal(r.code, 65);
    assert.match(r.stderr, /^factory-bar: gate-declined: /);
    assert.ok(r.stderr.trimEnd().endsWith(GATE_TAIL));
    nothingWritten(w);
  });

  test("the lock held: lock-busy, and no ledger line", (t) => {
    const w = work(t);
    writeFileSync(join(w.configRoot, "waivers", PROJECT, ".lock"), `${process.pid}\n`);
    const r = inProcess(w, waiveArgv(), { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false, lockWaitMs: 50 });
    assert.equal(r.code, 75, r.stderr);
    assert.match(r.stderr, /^factory-bar: lock-busy: .*waivers\/notesapp/);
    nothingWritten(w);
  });

  test("a direct call from the session, with ordinary settings, writes", (t) => {
    const w = work(t);
    const r = inProcess(w, waiveArgv(), { hookShipped: false });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(blocks(w), ["waive"]);
  });

  test("a wrapped call is gate-wrapped, nothing written", (t) => {
    const w = work(t);
    const r = inProcess(w, waiveArgv(), { table: WRAPPED, hookShipped: false });
    assert.equal(r.code, 65);
    assert.match(r.stderr, /^factory-bar: gate-wrapped: /);
    nothingWritten(w);
  });

  test("a second waiver of a waived item writes its block, with a note", (t) => {
    const w = work(t);
    assert.equal(inProcess(w, waiveArgv(), { hookShipped: false }).code, 0);
    const r = inProcess(w, waiveArgv("again, for me", "security-review,scenarios"), { hookShipped: false });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(blocks(w), ["waive", "waive"]);
    assert.equal(r.stdout, 'note: security-review is already waived for notesexport\nwaived: security-review ("again, for me"), scenarios ("again, for me")\n');
    assert.equal(readFileSync(w.ledger, "utf8").match(/— waiver: /g)?.length, 2);
  });

  test("no project recorded: project-unrecorded (65), nothing written", (t) => {
    const w = work(t);
    spawnSync("git", ["-C", w.workspace, "config", "--unset", "factory.project"], { env: w.env });
    const r = inProcess(w, waiveArgv(), { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false });
    assert.equal(r.code, 65);
    assert.match(r.stderr, /^factory-bar: project-unrecorded: /);
    nothingWritten(w);
  });

  test("the hook's token is spent first: one left for a waive refused before the gate is gone after", (t) => {
    const w = work(t);
    const gate = join(w.configRoot, "gate");
    const cases: [string[], string][] = [
      [waiveArgv(WORDS, "model:builder=fable"), "bad-waiver-item"],
      [waiveArgv(WORDS, "security-reviews"), "bad-waiver-item"],
      [waiveArgv("   "), "usage"],
    ];
    for (const [argv, code] of cases) {
      writeFileSync(join(gate, tokenName(w.workspace, ["factory-bar", ...argv])), "1800000000400");
      const r = inProcess(w, argv);
      assert.equal(r.code, 64, `${argv.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, new RegExp(`^factory-bar: ${code}: `), argv.join(" "));
      assert.deepEqual(readdirSync(gate), [], argv.join(" "));
    }
    nothingWritten(w);
  });
});

describe("the ledger line under the waivers' lock", () => {
  test("appendWaiver's after runs under the same lock, after the block is written", (t) => {
    const w = work(t);
    const lock = join(w.configRoot, "waivers", PROJECT, ".lock");
    const seen: [boolean, string][] = [];
    appendWaiver(layout(w.env), PROJECT, SLUG, { at: "", kind: "waive", items: ["security-review"], said: WORDS }, {
      after: () => {
        seen.push([existsSync(lock), readFileSync(w.waivers, "utf8")]);
      },
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.[0], true, "the lock was let go before after ran");
    assert.match(seen[0]?.[1] ?? "", /- said: "this export is for me alone"\n/);
    assert.equal(existsSync(lock), false);
  });

  test("a ledger that can't be written: ledger-unwritten (65), the waiver block kept, its message naming the ledger", (t) => {
    const w = work(t);
    rmSync(w.ledger);
    mkdirSync(w.ledger);
    const r = inProcess(w, waiveArgv(), { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false });
    assert.equal(r.code, 65, r.stderr);
    assert.match(r.stderr, /^factory-bar: ledger-unwritten: the waiver block was written to .*waivers\/notesapp\/notesexport\.md/);
    assert.ok(r.stderr.includes(w.ledger), r.stderr);
    assert.match(r.stderr, /waiver: notesexport security-review "this export is for me alone"/);
    assert.deepEqual(blocks(w), ["waive"]);
    assert.equal(existsSync(join(w.configRoot, "waivers", PROJECT, ".lock")), false);
  });

  test("a ledger that is a link or a FIFO: ledger-unwritten (65), never followed or waited on, the waiver block kept", (t) => {
    for (const kind of ["link", "fifo"]) {
      const w = work(t);
      const elsewhere = join(tempDir(t), "elsewhere.md");
      writeFileSync(elsewhere, "# Elsewhere\n");
      rmSync(w.ledger);
      if (kind === "link") symlinkSync(elsewhere, w.ledger);
      else assert.equal(spawnSync("/usr/bin/mkfifo", [w.ledger]).status, 0);
      const r = inProcess(w, waiveArgv(), { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false });
      assert.equal(r.code, 65, `${kind}: ${r.stderr}`);
      assert.match(r.stderr, /^factory-bar: ledger-unwritten: the waiver block was written to /, kind);
      assert.deepEqual(blocks(w), ["waive"], kind);
      assert.equal(readFileSync(elsewhere, "utf8"), "# Elsewhere\n", kind);
      assert.equal(existsSync(join(w.configRoot, "waivers", PROJECT, ".lock")), false, kind);
    }
  });

  test("a ledger with no final newline gets one before the waiver's heading", (t) => {
    const w = work(t);
    writeFileSync(w.ledger, "# Progress");
    assert.equal(inProcess(w, waiveArgv(), { table: OWN_TERMINAL, tty: new FakeTty("y"), hookShipped: false }).code, 0);
    assert.match(readFileSync(w.ledger, "utf8"), /^# Progress\n\n## \d{4}-\d\d-\d\d \d\d:\d\d — waiver: notesexport security-review "this export is for me alone"\n$/);
  });

  test("two waives in sequence keep their blocks and their ledger lines in the same order", (t) => {
    const w = work(t);
    assert.equal(inProcess(w, waiveArgv("first words"), { hookShipped: false }).code, 0);
    assert.equal(inProcess(w, waiveArgv("second words", "scenarios"), { hookShipped: false }).code, 0);
    const saids = [...readFileSync(w.waivers, "utf8").matchAll(/^- said: "(.*)"$/gm)].map((m) => m[1]);
    const lines = [...readFileSync(w.ledger, "utf8").matchAll(/— waiver: \S+ \S+ "(.*)"$/gm)].map((m) => m[1]);
    assert.deepEqual(saids, ["first words", "second words"]);
    assert.deepEqual(lines, saids);
  });
});

describe("waive end to end with the hook's token (HOOK_SHIPPED)", () => {
  /** The words `sh -c` hands a stand-in `factory-bar` for `command`, as the Bash tool's shell would. */
  function shellArgv(t: TestContext, command: string): string[] {
    const dir = tempDir(t);
    writeFileSync(join(dir, "factory-bar"), "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\0' \"$a\"; done\n");
    chmodSync(join(dir, "factory-bar"), 0o755);
    const r = spawnSync("/bin/sh", ["-c", command], { env: { PATH: `${dir}:/usr/bin:/bin` }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.split("\0").slice(0, -1);
  }

  function hook(w: W, command: string): string {
    const raw = JSON.stringify({
      session_id: "0b6f1c2e-0000-4000-8000-000000000001",
      cwd: w.workspace,
      permission_mode: "default",
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command, description: "a step" },
    });
    const r = spawnSync("/bin/bash", [join(root, "bin", "factory-gate"), "--hook"], {
      input: raw,
      env: { HOME: w.home, PATH: w.env.PATH ?? "" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  }

  const command = (w: W, said: string): string => `factory-bar waive notesexport security-review --said "${said}" --workspace ${w.workspace}`;

  test("the hook's token for the very command lets the direct call write, once", (t) => {
    const w = work(t);
    assert.match(hook(w, command(w, "for me alone")), /"permissionDecision":"ask"/);
    assert.equal(readdirSync(join(w.configRoot, "gate")).length, 1);
    const argv = shellArgv(t, command(w, "for me alone"));
    assert.deepEqual(argv, ["waive", SLUG, "security-review", "--said", "for me alone", "--workspace", w.workspace]);
    const r = inProcess(w, argv, { nowMs: Date.now() });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(blocks(w), ["waive"]);
    assert.equal(readdirSync(join(w.configRoot, "gate")).length, 0);
  });

  test("other words than the hook saw are gate-unconfirmed, nothing written", (t) => {
    const w = work(t);
    hook(w, command(w, "for me alone"));
    const r = inProcess(w, shellArgv(t, command(w, "for them")), { nowMs: Date.now() });
    assert.equal(r.code, 65);
    assert.match(r.stderr, /^factory-bar: gate-unconfirmed: /);
    nothingWritten(w);
  });
});

describe("restore", () => {
  test("needs no gate, appends its block alone, and show lists the check as required again", (t) => {
    const w = work(t);
    w.status("size: small\nchange-v1: approved\n");
    const head = built(w, "r0001", undefined, { base: mainSha(w) });
    check(w, "r0002", "task-reviewer", { base: head });
    check(w, "r0003", "builder", { task: "suite" });
    assert.equal(inProcess(w, waiveArgv(), { hookShipped: false }).code, 0);
    const ledger = readFileSync(w.ledger, "utf8");
    assert.ok(shown(w).includes(`security review: waived ("${WORDS}")`));
    const r = bar(w, ["restore", SLUG, "security-review,scenarios"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "note: scenarios is not waived for notesexport\nwaived: none\n");
    assert.deepEqual(blocks(w), ["waive", "restore"]);
    assert.equal(readFileSync(w.ledger, "utf8"), ledger);
    const lines = shown(w);
    assert.ok(lines.includes(`security review: missing: none at or after ${sha7(head)}`), lines.join("\n"));
    assert.equal(lines.at(-1), "waived: none");
  });

  test("a bad item is bad-waiver-item (64), nothing written", (t) => {
    const w = work(t);
    const r = bar(w, ["restore", SLUG, "task-review"]);
    assert.equal(r.status, 64);
    nothingWritten(w);
  });
});

test("USAGE is printed on a usage error", (t) => {
  const r = bar(work(t), ["frobnicate"]);
  assert.equal(r.status, 64);
  assert.ok(r.stderr.includes(`${USAGE}\n`), r.stderr);
});
