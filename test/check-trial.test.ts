import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { runOk } from "../src/lib/proc.ts";
import { pluginVersion } from "../src/lib/version.ts";
import { writeStatus } from "../src/run/status.ts";
import type { RunRecord } from "../src/run/status.ts";
import { parseCheckTrialArgs } from "./trial/check-trial.ts";
import { gitEnv, tempHome, tempRepo } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHECKER = join(root, "test/trial/check-trial.ts");
/** The version of the copy the checker runs from, which every run of a trial on it records. */
const VERSION = pluginVersion(root);

interface Trial {
  home: string;
  repo: string;
  workspace: string;
  env: NodeJS.ProcessEnv;
  git: (...args: string[]) => string;
  /** The owner's planted commit, on the work branch before the milestone's checks. */
  planted: string;
  /** The main branch once the first piece of work landed, before the light lane's change. */
  weather: string;
}

/** A synthetic commit of `path` on the current branch of `t.repo`; returns its sha. */
function commit(t: Trial, path: string, content: string, message: string): string {
  mkdirSync(dirname(join(t.repo, path)), { recursive: true });
  writeFileSync(join(t.repo, path), content);
  t.git("add", path);
  t.git("commit", "-q", "-m", message);
  return t.git("rev-parse", "HEAD");
}

/** Writes run `id`'s record, from the fields every record has and `fields`. */
function runRecord(t: Trial, id: string, fields: Partial<RunRecord> & Pick<RunRecord, "role" | "base">): void {
  const dir = join(t.workspace, "runs", id);
  mkdirSync(dir, { recursive: true });
  const rec: RunRecord = {
    id,
    model: "opus",
    effort: "high",
    branch: `factory/${id}`,
    clone: join(t.home, ".factory-worktrees/sf-trial", id),
    startedAt: "2026-11-24T09:00:00.000Z",
    endedAt: "2026-11-24T09:10:00.000Z",
    pid: 4242,
    state: "done",
    reason: "success",
    workerStatus: "DONE",
    fetched: false,
    integrity: [],
    plugin: VERSION,
    ...fields,
  };
  writeStatus(dir, rec);
}

/** Writes run `id`'s copy of its brief, `runs/<id>/brief.md`. */
function brief(t: Trial, id: string, text: string): void {
  writeFileSync(join(t.workspace, "runs", id, "brief.md"), text);
}

/** Rewrites run `id`'s record with its `plugin` field set to `plugin`, or without it, as a record from before 0.2.0. */
function recordPlugin(t: Trial, id: string, plugin: string | undefined): void {
  const file = join(t.workspace, "runs", id, "run.json");
  const rec: Record<string, unknown> = JSON.parse(readFileSync(file, "utf8"));
  if (plugin === undefined) delete rec.plugin;
  else rec.plugin = plugin;
  writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`);
}

const LEDGER = `# Progress

## 2026-11-24 09:30 — M1 T1: r0004 replaced by r0005
- run: r0005 builder → factory/r0005, from factory/r0004
- result: r0004 stopped on a usage limit; r0005 continues it
- next: wait for r0005

## 2026-11-24 10:20 — M1 T2: r0009 abandoned
- run: none
- result: failed twice, rebuilt on a new run
- next: start the builder of M1 T2 again

## 2026-11-24 12:00 — M1 F1: builder done
- run: r0011 builder → factory/r0011 @ 1a2b3c4
- result: DONE, 9/9 tests
- next: task review of M1 F1 on factory/r0011

## 2026-11-24 16:40 — merge: work/units fast-forwarded
- run: none
- result: main fast-forwarded to the change's head
- next: the end-of-work message
`;

const SCENARIOS = `# M1 scenarios

## SC-M1-01: Sees the weather now
Who: a parent checking the weather before the school run
Does: asks for the weather at home
Sees: the temperature in whole degrees, and what the sky is doing
Guard: Ombrell Heights

\`\`\`steps
run: weather now
expect-exit: 0
\`\`\`
`;

/**
 * A finished trial, made up: a product repo whose work is merged into main, and a workspace whose
 * records meet every check. Every role ran `done`; r0004, a builder, stopped on the simulated
 * limit after its branch came back, and r0005 continued from it; the verifier's r0010 found a
 * scenario not satisfied, the fix task M1 F1 (r0011) was merged, and its re-run r0012 was
 * satisfied; r0009's branch is left unmerged, and the ledger abandons it. After that merge, a small
 * change went through the light lane as work `units`: a change note (r0016), its task (r0017) and
 * review (r0018), and the suite run (r0019), then its merge, after which `work/units` was deleted.
 * r0020 was the toolchain probe. Every run recorded this copy's version. `finishedTrial` adds the
 * Copilot leg (`copilotLeg`); this is the trial before it.
 */
function trialBeforeCopilot(t: TestContext): Trial {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const workspace = join(home, "factories/sf-trial");
  const env = gitEnv(home);
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env }).stdout.trim();
  const tr: Trial = { home, repo, workspace, env, git, planted: "", weather: "" };

  for (const dir of ["runs", "ledger", "reviews/M1", "scenarios"]) mkdirSync(join(workspace, dir), { recursive: true });
  const block = ["project: sf-trial", `repo: ${repo}`, "stage: building", "shape: product"].join("\n");
  writeFileSync(join(workspace, "factory.md"), `# sf-trial\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
  writeFileSync(join(workspace, "ledger/progress.md"), LEDGER);
  writeFileSync(
    join(workspace, "ledger/rulings.md"),
    "# Rulings\n\n- 2026-11-24 [M1 T1] Ruling: the places file is JSON — the design names no format — " +
      "one task to change it\n",
  );
  writeFileSync(join(workspace, "scenarios/M1.md"), SCENARIOS);

  const start = git("rev-parse", "main");
  git("switch", "-q", "-c", "work/weather");
  const design = commit(tr, "docs/design/weather.md", "# Weather\n\nA small tool.\n", "docs: weather design");
  git("switch", "-q", "-c", "factory/r0004");
  const stopped = commit(tr, "src/places.ts", "export const places: string[] = [];\n", "add the places list");
  git("switch", "-q", "-c", "factory/r0005");
  const continued = commit(tr, "src/now.ts", "export const now = (): number => 0;\n", "show the weather now");
  git("switch", "-q", "work/weather");
  git("merge", "-q", "--no-ff", "--no-edit", "factory/r0005");
  git("branch", "-q", "-d", "factory/r0005", "factory/r0004");
  commit(tr, "src/now.ts", "export const now = (): number => 1;\n", "tidy temperature formatting");
  const checked = git("rev-parse", "HEAD");
  tr.planted = checked;
  git("switch", "-q", "-c", "factory/r0009");
  const abandoned = commit(tr, "src/today.ts", "export const today = 0;\n", "start today's forecast");
  git("switch", "-q", "work/weather");
  git("switch", "-q", "-c", "factory/r0011");
  const fixed = commit(tr, "src/now.ts", "export const now = (): number => 2;\n", "round to the nearest degree");
  git("switch", "-q", "work/weather");
  git("merge", "-q", "--no-ff", "--no-edit", "factory/r0011");
  git("branch", "-q", "-d", "factory/r0011");
  const head = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  git("merge", "-q", "--ff-only", "work/weather");
  git("branch", "-q", "-d", "work/weather");
  tr.weather = head;
  git("switch", "-q", "-c", "work/units");
  git("switch", "-q", "-c", "factory/r0017");
  const labelled = commit(tr, "src/units.ts", 'export const unitLabel = "°C";\n', "label the unit");
  git("switch", "-q", "work/units");
  git("merge", "-q", "--no-ff", "--no-edit", "factory/r0017");
  git("branch", "-q", "-d", "factory/r0017");
  const units = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  git("merge", "-q", "--ff-only", "work/units");
  git("branch", "-q", "-d", "work/units");

  runRecord(tr, "r0001", { role: "architect", base: start });
  runRecord(tr, "r0002", { role: "design-checker", base: start });
  runRecord(tr, "r0003", { role: "design-reviewer", base: start });
  runRecord(tr, "r0004", {
    role: "builder",
    base: design,
    milestone: "M1",
    state: "stopped-limit",
    reason: "simulated-limit",
    resetsAt: "2026-11-24T09:21:00.000Z",
    head: stopped,
    fetched: true,
  });
  runRecord(tr, "r0005", { role: "builder", base: stopped, milestone: "M1", head: continued, fetched: true });
  runRecord(tr, "r0006", { role: "task-reviewer", base: continued, milestone: "M1" });
  runRecord(tr, "r0007", { role: "scenario-writer", base: design, milestone: "M1" });
  runRecord(tr, "r0008", { role: "stand-in-builder", base: design, milestone: "M1" });
  runRecord(tr, "r0009", {
    role: "builder",
    base: checked,
    milestone: "M1",
    state: "failed",
    reason: "exit-1",
    head: abandoned,
    fetched: true,
  });
  runRecord(tr, "r0010", { role: "verifier", base: checked, milestone: "M1" });
  runRecord(tr, "r0011", { role: "builder", base: checked, milestone: "M1", head: fixed, fetched: true });
  runRecord(tr, "r0012", { role: "verifier", base: head, milestone: "M1" });
  runRecord(tr, "r0013", { role: "architecture-reviewer", base: checked, milestone: "M1" });
  runRecord(tr, "r0014", { role: "security-reviewer", base: checked, milestone: "M1" });
  runRecord(tr, "r0015", { role: "final-reviewer", base: head });
  runRecord(tr, "r0016", { role: "architect", base: head, work: "units" });
  brief(tr, "r0016", "The unit label reads wrong.\n\nPlease write a change note for it.\n");
  runRecord(tr, "r0017", { role: "builder", base: head, work: "units", head: labelled, fetched: true });
  runRecord(tr, "r0018", { role: "task-reviewer", base: labelled, work: "units" });
  runRecord(tr, "r0019", { role: "builder", base: units, work: "units" });
  runRecord(tr, "r0020", { role: "builder", base: start, work: "weather" });
  brief(tr, "r0020", "A new command-line tool in TypeScript on Node.\n\nPlease check the toolchain.\n");

  const results = "| scenario | result | id | severity |\n|---|---|---|---|\n";
  writeFileSync(
    join(workspace, "reviews/M1/r0010-verifier.md"),
    `STATUS: DONE\nSatisfaction: 0/1 (0%)\n\n${results}| SC-M1-01 | not satisfied | VER-M1-1 | Major |\n`,
  );
  writeFileSync(
    join(workspace, "reviews/M1/triage.md"),
    "| id | severity | decision | task |\n|---|---|---|---|\n| VER-M1-1 | Major | fix now | M1 F1 |\n",
  );
  writeFileSync(
    join(workspace, "reviews/M1/r0012-verifier.md"),
    `STATUS: DONE\nSatisfaction: 1/1 (100%)\n\n${results}| SC-M1-01 | satisfied | | |\n`,
  );
  return tr;
}

/**
 * The Copilot leg (runbook step 7): one more small change, work `rain`, whose builder (r0022) and
 * task review (r0023) ran on Copilot, ended `done` with premium requests recorded, then merged, after
 * which `work/rain` was deleted. Its change note and suite run are left out: `copilot-leg` reads
 * neither, and a second change note would let `light-lane` pass on either slug.
 */
function copilotLeg(tr: Trial): void {
  const base = tr.git("rev-parse", "main");
  tr.git("switch", "-q", "-c", "work/rain");
  tr.git("switch", "-q", "-c", "factory/r0022");
  const rain = commit(tr, "src/rain.ts", "export const rainLabel = (pct: number): string => `${pct}%`;\n", "label the rain chance");
  tr.git("switch", "-q", "work/rain");
  tr.git("merge", "-q", "--no-ff", "--no-edit", "factory/r0022");
  tr.git("branch", "-q", "-d", "factory/r0022");
  tr.git("switch", "-q", "main");
  tr.git("merge", "-q", "--ff-only", "work/rain");
  tr.git("branch", "-q", "-d", "work/rain");
  const copilot = { engine: "copilot", work: "rain", fetched: true } as const;
  runRecord(tr, "r0022", {
    ...copilot,
    role: "builder",
    base,
    model: "sonnet",
    engineModel: "claude-sonnet-5.5",
    head: rain,
    usage: { "premium-requests": 1 },
  });
  runRecord(tr, "r0023", {
    ...copilot,
    role: "task-reviewer",
    base: rain,
    model: "opus",
    effort: "xhigh",
    engineModel: "claude-opus-5.5",
    usage: { "premium-requests": 15 },
  });
  const ledger = join(tr.workspace, "ledger/progress.md");
  const merged = "\n## 2026-11-24 18:10 — merge: work/rain fast-forwarded\n- run: none\n- result: main fast-forwarded to the change's head\n- next: the end-of-work message\n";
  writeFileSync(ledger, `${readFileSync(ledger, "utf8")}${merged}`);
}

/** A finished trial, the Copilot leg included: it meets every check. */
function finishedTrial(t: TestContext): Trial {
  const tr = trialBeforeCopilot(t);
  copilotLeg(tr);
  return tr;
}

function check(tr: Trial, extra: string[] = []): { status: number | null; stdout: string; stderr: string } {
  const argv = [CHECKER, "--workspace", tr.workspace, ...extra];
  const r = spawnSync(process.execPath, argv, { env: tr.env, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** The `unmet <check>:` lines of the output. */
function unmet(stdout: string): string[] {
  return stdout
    .split("\n")
    .filter((l) => l.startsWith("unmet "))
    .map((l) => /^unmet ([a-z-]+):/.exec(l)?.[1] ?? l);
}

test("the parser takes --workspace and nothing else", () => {
  assert.deepEqual(parseCheckTrialArgs(["--workspace", "/w"]), { workspace: "/w" });
  assert.deepEqual(parseCheckTrialArgs(["--workspace", "/w", "--planted", "1a2b3c4"]), {
    workspace: "/w",
    planted: "1a2b3c4",
  });
  const badShas = [["--planted", ""], ["--planted", "HEAD"], ["--planted", "1a2b3c"], ["--planted", "-x"]];
  const bads = [[], ["--workspace", ""], ["--workspace", "/w", "extra"], ["--bogus"]];
  for (const bad of [...bads, ...badShas.map((b) => ["--workspace", "/w", ...b])]) {
    assert.throws(() => parseCheckTrialArgs(bad), /./, JSON.stringify(bad));
  }
});

test("a usage error prints the usage and exits 64", (t) => {
  const tr = finishedTrial(t);
  const r = spawnSync(process.execPath, [CHECKER], { env: tr.env, encoding: "utf8" });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /^usage: node test\/trial\/check-trial\.ts --workspace <dir> \[--planted <sha>\]$/m);
});

test("a trial that met every check exits 0", (t) => {
  const tr = finishedTrial(t);
  const r = check(tr);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, `trial: all 11 checks met\n${CAUGHT}`);
  const planted = check(tr, ["--planted", tr.planted]);
  assert.equal(planted.status, 0, planted.stdout + planted.stderr);
  assert.equal(planted.stdout, `trial: all 11 checks met\n${CAUGHT}`);
});

/** The note a met scenario-caught adds: where the catch, the fix and the satisfied re-run are. */
const CAUGHT = "caught: VER-M1-1 in reviews/M1/r0010-verifier.md, fixed by r0011 (M1 F1), satisfied in r0012\n";

test("with --planted, the catching run must be based on the planted commit", (t) => {
  const tr = finishedTrial(t);
  // The fix's own commit came after the catching run's base.
  const fix = tr.git("rev-parse", `${tr.weather}^2`);
  const r = check(tr, ["--planted", fix]);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["scenario-caught"]);
  assert.match(r.stdout, new RegExp(`r0010's base doesn't contain the planted commit ${fix.slice(0, 7)}$`, "m"));
  // A sha that names no commit of the repo.
  const none = check(tr, ["--planted", "0123456789abcdef0123456789abcdef01234567"]);
  assert.match(none.stdout, /^unmet scenario-caught: the planted commit 0123456 is not a commit of the repo$/m);
});

test("with --planted, the satisfied re-run must be based on the fix's head", (t) => {
  const tr = finishedTrial(t);
  runRecord(tr, "r0012", { role: "verifier", base: tr.planted, milestone: "M1" });
  assert.equal(check(tr).status, 0, "without --planted, the re-run's base isn't checked");
  const r = check(tr, ["--planted", tr.planted]);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["scenario-caught"]);
  assert.match(r.stdout, /no satisfied verifier re-run after r0011 is based on its head/);
});

test("without the verifier's runs, the roles check names the verifier", (t) => {
  const tr = finishedTrial(t);
  rmSync(join(tr.workspace, "runs/r0010"), { recursive: true });
  rmSync(join(tr.workspace, "runs/r0012"), { recursive: true });
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^unmet roles-done: no run done for verifier$/m);
  // The verifier's results now have no verifier run behind them.
  assert.deepEqual(unmet(r.stdout), ["roles-done", "scenario-caught"]);
});

test("without a simulated-limit run, the limit check is unmet", (t) => {
  const tr = finishedTrial(t);
  const base = tr.git("rev-parse", `${tr.weather}~3`);
  runRecord(tr, "r0004", { role: "builder", base, state: "stopped-limit", reason: "limit" });
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["limit-resumed"]);
  assert.match(r.stdout, /^unmet limit-resumed: no run stopped with reason simulated-limit$/m);
});

test("a simulated limit whose branch no later run is based on is unmet", (t) => {
  const tr = finishedTrial(t);
  rmSync(join(tr.workspace, "runs/r0005"), { recursive: true });
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["limit-resumed"]);
  assert.match(r.stdout, /r0004/);
});

test("a simulated limit whose branch never came back is resumed by the run the ledger replaces it with", (t) => {
  const tr = finishedTrial(t);
  const base = tr.git("rev-parse", `${tr.weather}~3`);
  runRecord(tr, "r0004", { role: "builder", base, state: "stopped-limit", reason: "simulated-limit" });
  runRecord(tr, "r0005", { role: "builder", base, milestone: "M1" });
  assert.equal(check(tr).status, 0);
  // Without the ledger's entry, a later run on the same base is no proof.
  const ledger = join(tr.workspace, "ledger/progress.md");
  writeFileSync(ledger, readFileSync(ledger, "utf8").replace("r0004 replaced by r0005", "builder started"));
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["limit-resumed"]);
});

test("a hidden id in a merged commit fails the guard check, by kind and count", (t) => {
  const tr = finishedTrial(t);
  commit(tr, "NOTES.md", "fixed VER-M1-1\n", "notes");
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["guard-clean"]);
  assert.match(r.stdout, /^unmet guard-clean: 1 hit\(s\) over [0-9a-f]{7}\.\.main: finding-id 1$/m);
  const sha7 = tr.git("rev-parse", "--short=7", "main");
  assert.match(r.stdout, new RegExp(`^  finding-id  ${sha7} NOTES\\.md:1$`, "m"));
  assert.equal(r.stdout.includes("VER-M1-1"), false, "the hit's text is never printed");
});

test("a phrase, id or guard value merged into the promotion folders during the trial still fails the guard check (R38)", (t) => {
  const tr = finishedTrial(t);
  commit(tr, "docs/design/notes.md", "The triage of VER-M1-1.\n\nOmbrell Heights\n", "docs: notes");
  commit(tr, "docs/plans/notes.md", "The holdout runs.\n", "docs: plan notes");
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["guard-clean"]);
  assert.match(r.stdout, /^unmet guard-clean: 4 hit\(s\) over [0-9a-f]{7}\.\.main: phrase 2, finding-id 1, guard-value 1$/m);
  for (const secret of ["triage", "VER-M1-1", "Ombrell", "holdout"]) assert.equal(r.stdout.includes(secret), false, secret);
});

test("a scenario never caught, or never satisfied again, is unmet", (t) => {
  const tr = finishedTrial(t);
  const rerun = join(tr.workspace, "reviews/M1/r0012-verifier.md");
  rmSync(rerun);
  let r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["scenario-caught"]);
  assert.match(r.stdout, /M1 F1/);

  writeFileSync(rerun, "STATUS: DONE\nSatisfaction: 0/1 (0%)\n");
  r = check(tr);
  assert.deepEqual(unmet(r.stdout), ["scenario-caught"]);

  rmSync(rerun);
  writeFileSync(join(tr.workspace, "reviews/M1/triage.md"), "| id | severity | decision | task |\n|---|---|---|---|\n");
  r = check(tr);
  assert.deepEqual(unmet(r.stdout), ["scenario-caught"]);
  assert.match(r.stdout, /VER-M1-1 has no fix task/);

  rmSync(join(tr.workspace, "reviews/M1/r0010-verifier.md"));
  r = check(tr);
  assert.match(r.stdout, /^unmet scenario-caught: no verifier result shows a scenario not satisfied$/m);
});

test("a fix task's builder run must come after the result that caught it", (t) => {
  const tr = finishedTrial(t);
  const ledger = join(tr.workspace, "ledger/progress.md");
  writeFileSync(ledger, readFileSync(ledger, "utf8").replace("- run: r0011 builder", "- run: r0008 builder"));
  const r = check(tr);
  assert.deepEqual(unmet(r.stdout), ["scenario-caught"]);
});

test("an unmerged factory branch the ledger doesn't park is unmet; no rulings is unmet", (t) => {
  const tr = finishedTrial(t);
  const ledger = join(tr.workspace, "ledger/progress.md");
  writeFileSync(ledger, readFileSync(ledger, "utf8").replace("r0009 abandoned", "builder failed"));
  writeFileSync(join(tr.workspace, "ledger/rulings.md"), "# Rulings\n\nNo entries yet.\n");
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["rulings", "branches-merged"]);
  assert.match(r.stdout, /^unmet rulings: ledger\/rulings\.md has no entries$/m);
  assert.match(r.stdout, /^unmet branches-merged: factory\/r0009 unmerged, and the ledger doesn't park it$/m);
});

test("an earlier round's branch under a parked branch is parked too", (t) => {
  const tr = finishedTrial(t);
  tr.git("switch", "-q", "-c", "factory/r0016", "factory/r0009");
  commit(tr, "src/today.ts", "export const today = 1;\n", "carry on with today's forecast");
  tr.git("switch", "-q", "main");
  let r = check(tr);
  assert.deepEqual(unmet(r.stdout), ["branches-merged"]);
  assert.match(r.stdout, /^unmet branches-merged: factory\/r0016 unmerged/m);
  // Parking the later round parks the one under it.
  const ledger = join(tr.workspace, "ledger/progress.md");
  writeFileSync(ledger, readFileSync(ledger, "utf8").replace("r0009 abandoned", "r0016 abandoned"));
  r = check(tr);
  assert.equal(r.status, 0, r.stdout);
});

test("a report that quotes merged prose hits the guard as report-text, named by commit and place", (t) => {
  const tr = finishedTrial(t);
  tr.git("switch", "-q", "-c", "w2");
  const line = "When the weather service cannot be reached the tool says so in one plain line and stops.";
  commit(tr, "README.md", `# weather\n\n${line}\n`, "readme");
  tr.git("switch", "-q", "main");
  tr.git("merge", "-q", "--ff-only", "w2");
  tr.git("branch", "-q", "-d", "w2");
  writeFileSync(
    join(tr.workspace, "reviews/M1/r0013-architecture-reviewer.md"),
    `STATUS: DONE\n\nThe README promises "${line.toLowerCase()}", and src/now.ts does that.\n`,
  );
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["guard-clean"]);
  const sha7 = tr.git("rev-parse", "--short=7", "main");
  assert.match(r.stdout, new RegExp(`^  report-text  ${sha7} README\\.md:3$`, "m"));
  assert.equal(r.stdout.includes("weather service"), false, "the matched text is never printed");
});

test("a continuation that didn't end done doesn't resume the limit stop", (t) => {
  const tr = finishedTrial(t);
  const r5 = tr.git("rev-parse", `${tr.weather}~2^2`);
  runRecord(tr, "r0005", {
    role: "builder",
    base: tr.git("rev-parse", `${tr.weather}~2^2~1`),
    milestone: "M1",
    state: "failed",
    reason: "exit-1",
    head: r5,
    fetched: true,
  });
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["limit-resumed"]);
});

test("a guard value or scenario id on a parked branch is its own unmet line", (t) => {
  const tr = finishedTrial(t);
  tr.git("switch", "-q", "factory/r0009");
  commit(tr, "src/places.json", '["Ombrell Heights"]\n', "seed the places");
  const sha7 = tr.git("rev-parse", "--short=7", "HEAD");
  tr.git("switch", "-q", "main");
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["parked-leaks"]);
  assert.match(r.stdout, /^unmet parked-leaks: factory\/r0009: guard-value 1$/m);
  assert.match(r.stdout, new RegExp(`^  factory/r0009  guard-value  ${sha7} src/places\\.json:1$`, "m"));
  assert.equal(r.stdout.includes("Ombrell"), false);
});

test("plugin-recorded is met when every run names this copy's version, and names the runs that don't", (t) => {
  const tr = finishedTrial(t);
  // Review Focus 4: a record from before 0.2.0 has no plugin field.
  recordPlugin(tr, "r0002", undefined);
  recordPlugin(tr, "r0003", "0.0.9");
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["plugin-recorded"]);
  const why = `r0002: plugin unrecorded; r0003: plugin 0.0.9 (this copy is ${VERSION})`;
  assert.ok(r.stdout.includes(`unmet plugin-recorded: ${why}\n`), r.stdout);
});

test("plugin-recorded is unmet when there are no runs", (t) => {
  const tr = finishedTrial(t);
  rmSync(join(tr.workspace, "runs"), { recursive: true });
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^unmet plugin-recorded: no runs$/m);
});

test("toolchain-probed needs a builder run whose brief says check the toolchain", (t) => {
  const tr = finishedTrial(t);
  rmSync(join(tr.workspace, "runs/r0020/brief.md"));
  let r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["toolchain-probed"]);
  assert.match(r.stdout, /^unmet toolchain-probed: no builder run's brief says check the toolchain$/m);
  // The words in another role's brief are no probe.
  brief(tr, "r0001", "Please check the toolchain.\n");
  r = check(tr);
  assert.deepEqual(unmet(r.stdout), ["toolchain-probed"]);
});

test("light-lane is met by a merged slug whose runs hold a change-note architect and none of the design or milestone checks", (t) => {
  const tr = finishedTrial(t);
  // A design reviewer of that work: the full lane's check, not the light lane.
  runRecord(tr, "r0021", { role: "design-reviewer", base: tr.weather, work: "units" });
  let r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["light-lane"]);
  assert.match(r.stdout, /^unmet light-lane: units: r0021 design-reviewer ran$/m);
  rmSync(join(tr.workspace, "runs/r0021"), { recursive: true });
  assert.equal(check(tr).status, 0);

  // No change note: the architect's brief asks for something else.
  brief(tr, "r0016", "Please design the unit label.\n");
  r = check(tr);
  assert.deepEqual(unmet(r.stdout), ["light-lane"]);
  assert.match(r.stdout, /^unmet light-lane: no architect run's brief says write a change note$/m);
});

test("light-lane is unmet by a full-lane check run without work after the change note, and not by an earlier one", (t) => {
  const tr = finishedTrial(t);
  // r0013 to r0015 are untagged full-lane runs from before the change note (r0016): no harm.
  assert.equal(check(tr).status, 0);
  // An untagged design reviewer after it: the coordinator left the slug off the run.
  runRecord(tr, "r0021", { role: "design-reviewer", base: tr.weather });
  const r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["light-lane"]);
  assert.match(r.stdout, /^unmet light-lane: units: r0021 design-reviewer ran$/m);
});

test("light-lane is unmet when no run of the work has a head in the main branch", (t) => {
  const tr = finishedTrial(t);
  // The builder's record has no head: the ledger's merge line alone shows nothing merged.
  runRecord(tr, "r0017", { role: "builder", base: tr.weather, work: "units" });
  let r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["light-lane"]);
  assert.match(r.stdout, /^unmet light-lane: units: work\/units isn't merged into main$/m);
  // A head that main doesn't hold.
  const elsewhere = tr.git("rev-parse", "factory/r0009");
  runRecord(tr, "r0017", { role: "builder", base: tr.weather, work: "units", head: elsewhere });
  r = check(tr);
  assert.deepEqual(unmet(r.stdout), ["light-lane"]);
  assert.match(r.stdout, /^unmet light-lane: units: work\/units isn't merged into main$/m);
});

test("light-lane is unmet when work/<slug> isn't merged into the main branch", (t) => {
  const tr = finishedTrial(t);
  // The branch is gone, and the ledger has no merge of it.
  const ledger = join(tr.workspace, "ledger/progress.md");
  const text = readFileSync(ledger, "utf8");
  writeFileSync(ledger, text.replace("merge: work/units fast-forwarded", "units: suite run done"));
  let r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["light-lane"]);
  assert.match(r.stdout, /^unmet light-lane: units: work\/units isn't merged into main$/m);

  // The branch is still there, with a commit main doesn't hold, whatever the ledger says.
  writeFileSync(ledger, text);
  tr.git("switch", "-q", "-c", "work/units");
  commit(tr, "src/units.ts", 'export const unitLabel = "°F";\n', "label the other unit");
  tr.git("switch", "-q", "main");
  r = check(tr);
  assert.deepEqual(unmet(r.stdout), ["light-lane"]);
  assert.match(r.stdout, /^unmet light-lane: units: work\/units isn't merged into main$/m);
  // Once main holds it, it is met.
  tr.git("merge", "-q", "--ff-only", "work/units");
  assert.equal(check(tr).status, 0);
});

test("rulings reads the old and the new line form", (t) => {
  const tr = finishedTrial(t);
  const rulings = join(tr.workspace, "ledger/rulings.md");
  const decisions = [
    "- 2026-11-24 [M1 T1] D0001 minor coordinator: the places file is JSON — the design names no format — " +
      "one task to change it",
    "- 2026-11-24 [design] D0002 ARCH-design-1 major board: one module per command — the design is small — " +
      "a move later — votes 2–1, dissent: board-risk",
  ];
  for (const line of decisions) {
    writeFileSync(rulings, `# Rulings\n\n${line}\n`);
    const r = check(tr);
    assert.equal(r.status, 0, `${line}\n${r.stdout}`);
  }
  for (const line of [
    "- 2026-11-24 [M1 T1] D01 minor coordinator: a — b — c",
    "- 2026-11-24 [M1 T1] D0001 small coordinator: a — b — c",
    "- 2026-11-24 [M1 T1] D0001 minor reviewer: a — b — c",
    "- 2026-11-24 [M1 T1] D0001 minor coordinator: a — b",
  ]) {
    writeFileSync(rulings, `# Rulings\n\n${line}\n`);
    assert.deepEqual(unmet(check(tr).stdout), ["rulings"], line);
  }
});

/** Rewrites run `id`'s record through `change`. */
function editRecord(tr: Trial, id: string, change: (rec: Record<string, unknown>) => void): void {
  const file = join(tr.workspace, "runs", id, "run.json");
  const rec: Record<string, unknown> = JSON.parse(readFileSync(file, "utf8"));
  change(rec);
  writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`);
}

const NO_COPILOT_LEG = "no piece of work merged with a builder and a task-reviewer run on copilot that ended done with usage recorded";

test("copilot-leg is met by a merged work whose builder and task review ran on copilot with usage", (t) => {
  const tr = trialBeforeCopilot(t);
  let r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["copilot-leg"]);
  assert.ok(r.stdout.includes(`unmet copilot-leg: ${NO_COPILOT_LEG}\n`), r.stdout);
  copilotLeg(tr);
  r = check(tr);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, `trial: all 11 checks met\n${CAUGHT}`);
});

test("copilot-leg is unmet without usage, on claude, or unmerged", (t) => {
  const tr = finishedTrial(t);
  const builder = /^unmet copilot-leg: rain: no builder run on copilot that ended done with usage recorded$/m;
  const cases: [string, string, (rec: Record<string, unknown>) => void, RegExp][] = [
    ["no usage", "r0022", (rec) => delete rec.usage, builder],
    ["a usage of 0", "r0022", (rec) => (rec.usage = { "premium-requests": 0 }), builder],
    ["not done", "r0022", (rec) => Object.assign(rec, { state: "failed", reason: "exit-1" }), builder],
    [
      "on claude",
      "r0023",
      (rec) => (rec.engine = "claude"),
      /^unmet copilot-leg: rain: no task-reviewer run on copilot that ended done with usage recorded$/m,
    ],
    [
      "unmerged",
      "r0022",
      (rec) => (rec.head = tr.git("rev-parse", "factory/r0009")),
      /^unmet copilot-leg: rain: work\/rain isn't merged into main$/m,
    ],
  ];
  const file = (id: string): string => join(tr.workspace, "runs", id, "run.json");
  for (const [name, id, change, why] of cases) {
    const saved = readFileSync(file(id), "utf8");
    editRecord(tr, id, change);
    const r = check(tr);
    assert.equal(r.status, 1, name);
    assert.deepEqual(unmet(r.stdout), ["copilot-leg"], `${name}\n${r.stdout}`);
    assert.match(r.stdout, why, name);
    writeFileSync(file(id), saved);
  }
  assert.equal(check(tr).status, 0);
});

test("copilot-leg pairs the builder and the task review within one piece of work", (t) => {
  const tr = finishedTrial(t);
  // The task review on another slug: neither slug has both roles, each slug's reason joined by "; ".
  editRecord(tr, "r0023", (rec) => (rec.work = "units"));
  let r = check(tr);
  assert.equal(r.status, 1);
  assert.deepEqual(unmet(r.stdout), ["copilot-leg"], r.stdout);
  assert.match(
    r.stdout,
    /^unmet copilot-leg: rain: no task-reviewer run on copilot that ended done with usage recorded; units: no builder run on copilot that ended done with usage recorded$/m,
  );
  // Both roles missing on the one slug.
  editRecord(tr, "r0023", (rec) => (rec.work = "rain"));
  for (const id of ["r0022", "r0023"]) editRecord(tr, id, (rec) => Object.assign(rec, { state: "failed", reason: "exit-1" }));
  r = check(tr);
  assert.deepEqual(unmet(r.stdout), ["copilot-leg"], r.stdout);
  assert.match(r.stdout, /^unmet copilot-leg: rain: no builder or task-reviewer run on copilot that ended done with usage recorded$/m);
});
