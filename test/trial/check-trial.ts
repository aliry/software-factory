/*
 * node test/trial/check-trial.ts --workspace <dir> [--planted <sha>]
 *
 * Whether the end-to-end trial met design §12 (plan Task 20), and the trial of 0.2.0 its spec 11
 * (R88), and of 0.3.0 its spec 10.4 (R109): exits 0 and prints `trial: all 11 checks met`, or exits 1 and prints one
 * `unmet <check>: <why>` line per check it didn't meet, each guard hit under it on a line of its
 * own (`  <kind>  <sha7> <place>`, as `factory-guard` names it). When scenario-caught is met, a
 * `caught:` line names the result, the fix run and the re-run. A usage error prints the usage and exits 64; a HOME that is unset or relative
 * exits 65.
 *
 * The checks:
 * - roles-done: every role the plugin's `shape: product` enables has a run whose state is `done`,
 *   but the decision board's seats, which run only when a major decision comes up (spec 13.4)
 * - guard-clean: the leak guard finds nothing in the merged range, from the earliest run's base to
 *   the main branch
 * - scenario-caught: a milestone's verifier result has a scenario not satisfied, its triage row
 *   makes a fix task, the fix task's builder run ends `done` after it, and a later verifier result
 *   has every scenario it ran satisfied. With `--planted <sha>` (the owner's planted commit), the
 *   catching run's base must also hold that commit, and the satisfied re-run's base the fix run's
 *   head.
 * - limit-resumed: a run stopped on the simulated limit is followed by a run that ends `done` and
 *   whose base is the branch it brought back; or, when its branch didn't come back, by the run the
 *   ledger replaces it with, on the same base
 * - rulings: `ledger/rulings.md` has entries, in the old `Ruling:` form or the decision form
 *   (`D<NNNN>`, with a board finding's id after it when there is one)
 * - branches-merged: every `factory/` branch of the repo is merged into the main branch, unless the
 *   ledger parks it: an entry `<run-id> replaced by <run-id>` or `<run-id> abandoned` for its run,
 *   or for the run of a later branch it sits under
 * - parked-leaks: no parked branch holds a `guard-value` or `scenario-id` hit, a leak that was
 *   caught and parked rather than merged
 * - plugin-recorded: every run's record names the version of the copy running this check, so the
 *   trial ran on the release under test; a record with none (before 0.2.0) is `unrecorded`
 * - toolchain-probed: some builder run's copy of its brief, `runs/<id>/brief.md`, says
 *   `check the toolchain`
 * - light-lane: some piece of work (`work` in its runs' records) had an architect run whose brief
 *   says `write a change note`, no run of a design or milestone check (design checker, design reviewer,
 *   scenario writer, verifier, architecture, security or final reviewer), tagged with the work
 *   or not tagged and later than the change note's run, and was merged: one of its runs has a head
 *   in the main branch, and its `work/<slug>` is in it, or, once deleted, the ledger has its
 *   `merge: work/<slug> fast-forwarded` entry
 * - copilot-leg: some piece of work was merged (as for light-lane) and its runs hold a `builder` run
 *   and a `task-reviewer` run, each with `engine` `copilot`, state `done` and a `usage` with an
 *   amount above 0
 *
 * It reads only facts in fixed forms, never a report's or a scenario's text, and prints only ids,
 * codes and counts:
 * - `runs/<id>/run.json`, through `readRun`: the role, state, reason, base, head, work, plugin,
 *   engine and usage amounts
 * - `runs/<id>/brief.md`: whether it holds a mode's fixed words, `check the toolchain` or
 *   `write a change note`, which the coordinator's brief carries in those words (briefs.md)
 * - the plugin's own manifest, through `pluginVersion`: this copy's version
 * - the product repo (`repo` in `factory.md`) and the main branch (`main-branch`): its `factory/`
 *   refs, ancestry, and the guard's own scan (`loadPatterns`, `scanRange`), which names a hit by its
 *   kind and place, never its text
 * - `ledger/progress.md`: its `## ` headings (`<date> <time> — <where>: <what>`) and their
 *   `- run: <run-id> …` lines
 * - `ledger/rulings.md`: the lines in the rulings or the decisions format
 * - `reviews/<m>/<run-id>-verifier.md`: the `Satisfaction: <k>/<n> (<pct>%)` line, and the
 *   `VER-<m>-<n>` ids
 * - `reviews/<m>/triage.md`: the id, decision and task cells of its rows
 *
 * The guard scan drops the 10-word runs the promoted design and plan hold at the main branch's
 * head, as the coordinator's own runs did at their base: the scenarios are written from the
 * design, and reviews quote it. Only runs are dropped there (R38): a phrase, id or guard value
 * merged during the trial still hits. `scanRange` lets through what the whole tree holds at the
 * range's own base (`withBase`). A `report-text` hit can still be a review quoting product text
 * merged after that base; the runbook (step 8) says how to tell.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseFactoryBlock } from "../../src/config/parse.ts";
import { ROLES, loadConfig, resolveLayers, roleConfig } from "../../src/config/resolve.ts";
import type { Effective } from "../../src/config/resolve.ts";
import { loadPatterns, withoutShingles } from "../../src/guard/patterns.ts";
import type { PatternSet } from "../../src/guard/patterns.ts";
import { baseText, promotionDirs, scanRange } from "../../src/guard/scan.ts";
import type { Hit } from "../../src/guard/scan.ts";
import { FactoryError, toFactoryError } from "../../src/lib/errors.ts";
import { layout } from "../../src/lib/paths.ts";
import type { Layout } from "../../src/lib/paths.ts";
import { run } from "../../src/lib/proc.ts";
import { pluginVersion } from "../../src/lib/version.ts";
import { MILESTONE_ID } from "../../src/run/args.ts";
import { ownerGitEnv } from "../../src/run/clone.ts";
import { readRun, runFolders } from "../../src/run/status.ts";
import type { RunRecord } from "../../src/run/status.ts";

export const USAGE = "usage: node test/trial/check-trial.ts --workspace <dir> [--planted <sha>]";

export interface CheckTrialArgs {
  workspace: string;
  /** The planted commit, as given: 7 to 40 hex digits. */
  planted?: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** `--workspace <dir>`, required, and `--planted <sha>`, optional. Throws `usage` (exit 64). */
export function parseCheckTrialArgs(argv: string[]): CheckTrialArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { workspace: { type: "string" }, planted: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  if (parsed.positionals.length > 0) throw usage(`unexpected argument: ${parsed.positionals[0] ?? ""}`);
  const workspace = parsed.values.workspace;
  if (workspace === undefined || workspace === "") throw usage("--workspace is required");
  const planted = parsed.values.planted;
  if (planted === undefined) return { workspace };
  if (!/^[0-9a-f]{7,40}$/.test(planted)) throw usage("--planted is a commit's sha: 7 to 40 hex digits");
  return { workspace, planted };
}

/** What every check reads: the workspace, its runs, its settings and git in its repo. */
interface Trial {
  workspace: string;
  l: Layout;
  env: NodeJS.ProcessEnv;
  /** The readable run records, by run number. */
  runs: RunRecord[];
  /** The settings, or the error that kept them from loading. */
  config: Effective | FactoryError;
  /** The ledger's entries, oldest first. */
  ledger: LedgerEntry[];
  /** `--planted`, as given. */
  planted?: string;
  /** Lines a met check adds after the summary (ids only). */
  notes: string[];
}

/**
 * One check's verdict: undefined when met, else why not (ids, codes and counts only), as one line,
 * or with detail lines under it (guard hits, by kind and place).
 */
type Verdict = string | { why: string; details: string[] } | undefined;

const num = (id: string): number => Number(id.slice(1));

function readOr(path: string, fallback: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return fallback;
  }
}

/** The runs' readable records, by number; unreadable ones are left out. */
function readRuns(workspace: string): RunRecord[] {
  const dir = join(workspace, "runs");
  if (!existsSync(dir)) return [];
  const out: RunRecord[] = [];
  for (const name of runFolders(dir)) {
    try {
      const r = readRun(join(dir, name));
      if (r.id === name) out.push(r);
    } catch {
      // A folder with no readable record is no run.
    }
  }
  return out;
}

interface LedgerEntry {
  /** `<where>` of `## <date> <time> — <where>: <what>`, as `M1 F1`. */
  where: string;
  what: string;
  /** The run id of the entry's `- run:` line, if it names one. */
  run?: string;
}

const HEADING = /^## \d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})? — (.+?): (.+)$/;
const RUN_LINE = /^- run: (r\d{4,})\b/;

/** `ledger/progress.md`'s entries: their headings and `- run:` lines, nothing else. */
function readLedger(workspace: string): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  for (const line of readOr(join(workspace, "ledger/progress.md"), "").split(/\r?\n/)) {
    const h = HEADING.exec(line);
    if (h?.[1] !== undefined && h[2] !== undefined) {
      entries.push({ where: h[1], what: h[2].trim() });
      continue;
    }
    const r = RUN_LINE.exec(line);
    const last = entries.at(-1);
    if (r?.[1] !== undefined && last !== undefined && last.run === undefined) last.run = r[1];
  }
  return entries;
}

/** The run ids the ledger has dealt with: `<id> replaced by <id>` (with the new id) or `<id> abandoned`. */
function handled(ledger: LedgerEntry[]): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  for (const e of ledger) {
    const m = /^(r\d{4,}) (?:replaced by (r\d{4,})|abandoned)$/.exec(e.what);
    if (m?.[1] !== undefined) out.set(m[1], m[2]);
  }
  return out;
}

function setting(c: Effective, key: string): string {
  const v = c.values.get(key)?.value;
  if (v === undefined || v === "") throw new FactoryError("no-setting", `${key} is unset`, 65);
  return v;
}

function git(t: Trial, repo: string, args: string[]): { status: number | null; stdout: string } {
  return run("git", ["-C", repo, ...args], { env: ownerGitEnv(t.env) });
}

/** The decision board's seats: a trial need not meet a major decision, so they may never run. */
const BOARD_SEATS: ReadonlySet<string> = new Set(["board-product", "board-architecture", "board-risk"]);

/** The roles `shape: product` enables, from the plugin's defaults alone, but the board's seats. */
function productRoles(t: Trial): string[] {
  const defaults = parseFactoryBlock(readFileSync(join(t.l.pluginRoot, "defaults/factory.md"), "utf8"), "defaults");
  const project = { source: "project", entries: new Map([["shape", "product"]]) };
  const c = resolveLayers({ defaults, profile: undefined, project }, t.workspace, t.l);
  return ROLES.filter((role) => !BOARD_SEATS.has(role) && roleConfig(c, role).enabled);
}

function rolesDone(t: Trial): Verdict {
  const done = new Set(t.runs.filter((r) => r.state === "done").map((r) => r.role));
  const missing = productRoles(t).filter((role) => !done.has(role));
  return missing.length === 0 ? undefined : `no run done for ${missing.join(", ")}`;
}

/** The settings, the repo and the main branch; throws the settings' error when they didn't load. */
function repoOf(t: Trial): { c: Effective; repo: string; main: string } {
  if (t.config instanceof FactoryError) throw t.config;
  return { c: t.config, repo: setting(t.config, "repo"), main: setting(t.config, "main-branch") };
}

/**
 * The guard's patterns, less the 10-word runs the promoted docs hold at the main branch (see the
 * top). Only the promotion folders are read there, and only their runs are dropped (R38): the main
 * branch's head is the end of the range the guard check audits, so a phrase, id or guard value
 * merged into those folders during the trial must still hit. Those are let through only by what
 * `scanRange`'s own base holds.
 */
function patterns(t: Trial): PatternSet {
  const { c, repo, main } = repoOf(t);
  let set = loadPatterns(t.workspace, c, t.env);
  for (const text of baseText(repo, [main], t.env, { paths: promotionDirs(c) })) set = withoutShingles(set, text);
  return set;
}

/** `<kind> <count>` for each kind of `hits`, in the order first seen. */
function byKind(hits: Hit[]): string {
  const kinds = new Map<string, number>();
  for (const h of hits) kinds.set(h.kind, (kinds.get(h.kind) ?? 0) + 1);
  return [...kinds].map(([k, n]) => `${k} ${n}`).join(", ");
}

function guardClean(t: Trial): Verdict {
  const { repo, main } = repoOf(t);
  const first = t.runs[0];
  if (first === undefined) return "no runs";
  const range = `${first.base}..${main}`;
  const hits = scanRange(repo, range, patterns(t), t.env);
  if (hits.length === 0) return undefined;
  const why = `${hits.length} hit(s) over ${first.base.slice(0, 7)}..${main}: ${byKind(hits)}`;
  return { why, details: hits.map((h) => `${h.kind}  ${h.where}`) };
}

const SATISFACTION = /^Satisfaction: (\d+)\/(\d+) \(\d+%\)\s*$/m;
const BUILDERS = new Set(["builder", "stand-in-builder"]);

/** A verifier result filed in `reviews/<m>/`: its run, score and `VER-<m>-<n>` ids. */
interface Result {
  id: string;
  run: number;
  k: number;
  n: number;
  ids: string[];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The verifier results of milestone `m` whose run's record says a verifier ended `done`, by run. */
function verifierResults(t: Trial, m: string): Result[] {
  const dir = join(t.workspace, "reviews", m);
  const done = new Set(t.runs.filter((r) => r.role === "verifier" && r.state === "done").map((r) => r.id));
  const ver = new RegExp(`\\bVER-${escapeRe(m)}-\\d+\\b`, "g");
  const out: Result[] = [];
  for (const name of readdirSync(dir).sort()) {
    const id = /^(r\d{4,})-verifier\.md$/.exec(name)?.[1];
    if (id === undefined || !done.has(id)) continue;
    const text = readOr(join(dir, name), "");
    const s = SATISFACTION.exec(text);
    if (s?.[1] === undefined || s[2] === undefined) continue;
    out.push({ id, run: num(id), k: Number(s[1]), n: Number(s[2]), ids: [...new Set(text.match(ver) ?? [])] });
  }
  return out.sort((a, b) => a.run - b.run);
}

/** `reviews/<m>/triage.md`'s fix-now rows: each finding id's task. */
function fixTasks(t: Trial, m: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of readOr(join(t.workspace, "reviews", m, "triage.md"), "").split(/\r?\n/)) {
    const cells = line.split("|").map((c) => c.trim());
    // `| id | severity | decision | task |` splits into ["", id, severity, decision, task, ""].
    const [, id, , decision, task] = cells;
    if (id && decision?.startsWith("fix now") && task) out.set(id, task);
  }
  return out;
}

/** The planted commit's full sha (undefined without `--planted`), or why it can't be used. */
function plantedCommit(t: Trial): { sha?: string } | { why: string } {
  if (t.planted === undefined) return {};
  const { repo } = repoOf(t);
  const r = git(t, repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${t.planted}^{commit}`]);
  const sha = r.stdout.trim();
  if (r.status !== 0 || !/^[0-9a-f]{40,64}$/.test(sha)) {
    return { why: `the planted commit ${t.planted.slice(0, 7)} is not a commit of the repo` };
  }
  return { sha };
}

function isAncestor(t: Trial, a: string, b: string): boolean {
  const { repo } = repoOf(t);
  return git(t, repo, ["merge-base", "--is-ancestor", "--end-of-options", a, b]).status === 0;
}

/**
 * How far a milestone got: 0 nothing caught; 1 caught, but not after the planted commit; 2 caught;
 * 3 a fix task; 4 its builder done; 5 satisfied again (with `note`, the `caught:` line).
 */
function caughtIn(t: Trial, m: string, planted: string | undefined): { stage: number; why: string; note?: string } {
  const results = verifierResults(t, m);
  const tasks = fixTasks(t, m);
  const records = new Map(t.runs.map((r) => [r.id, r]));
  const baseOf = (id: string): string => records.get(id)?.base ?? "";
  let best = { stage: 0, why: "no verifier result shows a scenario not satisfied" };
  const reach = (stage: number, why: string): void => {
    if (stage > best.stage) best = { stage, why };
  };
  for (const caught of results.filter((r) => r.k < r.n && r.ids.length > 0)) {
    if (planted !== undefined && !isAncestor(t, planted, baseOf(caught.id))) {
      reach(1, `the catching run ${caught.id}'s base doesn't contain the planted commit ${planted.slice(0, 7)}`);
      continue;
    }
    for (const id of caught.ids) {
      const task = tasks.get(id);
      if (task === undefined) {
        reach(2, `${id} has no fix task in reviews/${m}/triage.md`);
        continue;
      }
      const fixes = t.ledger
        .filter((e) => e.where === task && e.run !== undefined)
        .map((e) => records.get(e.run ?? ""))
        .filter((r): r is RunRecord => r !== undefined && BUILDERS.has(r.role) && r.state === "done")
        .filter((r) => num(r.id) > caught.run);
      if (fixes.length === 0) {
        reach(3, `fix task ${task} has no builder run done after ${caught.id}`);
        continue;
      }
      for (const fix of fixes) {
        const satisfied = results.filter((r) => r.run > num(fix.id) && r.n > 0 && r.k === r.n);
        const rerun =
          planted === undefined
            ? satisfied[0]
            : satisfied.find((r) => fix.head !== undefined && isAncestor(t, fix.head, baseOf(r.id)));
        if (rerun !== undefined) {
          const where = `reviews/${m}/${caught.id}-verifier.md`;
          const note = `caught: ${id} in ${where}, fixed by ${fix.id} (${task}), satisfied in ${rerun.id}`;
          return { stage: 5, why: "", note };
        }
        if (planted !== undefined && satisfied.length > 0) {
          reach(4, `no satisfied verifier re-run after ${fix.id} is based on its head`);
        } else {
          reach(4, `no verifier result after ${fix.id}, fix task ${task}'s builder run, has every scenario satisfied`);
        }
      }
    }
  }
  return best;
}

function scenarioCaught(t: Trial): Verdict {
  const given = plantedCommit(t);
  if ("why" in given) return given.why;
  const planted = given.sha;
  const reviews = join(t.workspace, "reviews");
  if (!existsSync(reviews)) return "no reviews/ folder";
  const milestones = readdirSync(reviews)
    .filter((name) => MILESTONE_ID.test(name) && statSync(join(reviews, name)).isDirectory())
    .sort();
  let best = { stage: 0, why: "no verifier result shows a scenario not satisfied" };
  for (const m of milestones) {
    const got = caughtIn(t, m, planted);
    if (got.note !== undefined) {
      t.notes.push(got.note);
      return undefined;
    }
    if (got.stage > best.stage) best = { stage: got.stage, why: `${m}: ${got.why}` };
  }
  return best.why;
}

function limitResumed(t: Trial): Verdict {
  const stops = t.runs.filter((r) => r.state === "stopped-limit" && r.reason === "simulated-limit");
  if (stops.length === 0) return "no run stopped with reason simulated-limit";
  const replaced = handled(t.ledger);
  for (const s of stops) {
    const later = t.runs.filter((r) => num(r.id) > num(s.id) && r.state === "done");
    if (s.head !== undefined && later.some((r) => r.base === s.head)) return undefined;
    const next = replaced.get(s.id);
    if (s.head === undefined && later.some((r) => r.id === next && r.base === s.base)) return undefined;
  }
  const ids = stops.map((s) => s.id).join(", ");
  return `${ids}: no later run that ended done continues from the stopped run`;
}

const RULING = /^- \d{4}-\d{2}-\d{2} \[[^\]]+\] Ruling: .+ — .+ — .+$/;
/** R76's decision line, with a board finding's id after the decision's when there is one (Task 29). */
const DECISION =
  /^- \d{4}-\d{2}-\d{2} \[[^\]]+\] D\d{4}(?: [A-Z]+-\S+)? (minor|major|floor) (owner|coordinator|board): .+ — .+ — .+$/;

function rulings(t: Trial): Verdict {
  const lines = readOr(join(t.workspace, "ledger/rulings.md"), "").split(/\r?\n/);
  return lines.some((l) => RULING.test(l) || DECISION.test(l)) ? undefined : "ledger/rulings.md has no entries";
}

/** The repo's unmerged `factory/` branches: those the ledger parks (or that sit under one it parks), and the rest. */
function unmergedBranches(t: Trial): { parked: string[]; loose: string[] } {
  const { repo, main } = repoOf(t);
  const refs = git(t, repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads/factory/"]);
  if (refs.status !== 0) throw new FactoryError("git-failed", "git for-each-ref failed");
  const branches = refs.stdout.split("\n").filter((b) => b !== "");
  const unmerged = branches.filter((b) => !isAncestor(t, b, main));
  const named = [...handled(t.ledger).keys()].map((id) => `factory/${id}`).filter((b) => unmerged.includes(b));
  const isParked = (b: string): boolean => named.includes(b) || named.some((p) => isAncestor(t, b, p));
  return { parked: unmerged.filter(isParked), loose: unmerged.filter((b) => !isParked(b)) };
}

function branchesMerged(t: Trial): Verdict {
  const { loose } = unmergedBranches(t);
  return loose.length === 0 ? undefined : `${loose.join(", ")} unmerged, and the ledger doesn't park it`;
}

const LEAK_KINDS = new Set(["guard-value", "scenario-id"]);

function parkedLeaks(t: Trial): Verdict {
  const { repo, main } = repoOf(t);
  const set = patterns(t);
  const said: string[] = [];
  const details: string[] = [];
  for (const b of unmergedBranches(t).parked) {
    const hits = scanRange(repo, `${main}..${b}`, set, t.env).filter((h) => LEAK_KINDS.has(h.kind));
    if (hits.length === 0) continue;
    said.push(`${b}: ${byKind(hits)}`);
    details.push(...hits.map((h) => `${b}  ${h.kind}  ${h.where}`));
  }
  return said.length === 0 ? undefined : { why: said.join("; "), details };
}

function pluginRecorded(t: Trial): Verdict {
  if (t.runs.length === 0) return "no runs";
  const v = pluginVersion(t.l.pluginRoot);
  const off = t.runs.filter((r) => r.plugin !== v).map((r) => `${r.id}: plugin ${r.plugin ?? "unrecorded"}`);
  return off.length === 0 ? undefined : `${off.join("; ")} (this copy is ${v})`;
}

/** Whether run `id`'s copy of its brief holds `words`. */
function briefSays(t: Trial, id: string, words: string): boolean {
  return readOr(join(t.workspace, "runs", id, "brief.md"), "").includes(words);
}

function toolchainProbed(t: Trial): Verdict {
  const probed = t.runs.some((r) => r.role === "builder" && briefSays(t, r.id, "check the toolchain"));
  return probed ? undefined : "no builder run's brief says check the toolchain";
}

/** The roles of the full lane's design and milestone checks, none of which the light lane runs (spec 6.1). */
const FULL_LANE_CHECKS: ReadonlySet<string> = new Set([
  "design-checker",
  "design-reviewer",
  "scenario-writer",
  "verifier",
  "architecture-reviewer",
  "security-reviewer",
  "final-reviewer",
]);

/**
 * Whether `work/<slug>` merged into the main branch. The work's own record has to show it: some
 * run of the slug has a head that is in the main branch. And the merge has to be shown too: the
 * branch is in it, or, once the branch is deleted after the merge (final-and-merge.md), the ledger
 * has its merge entry.
 */
function workMerged(t: Trial, slug: string): boolean {
  const { repo, main } = repoOf(t);
  if (!t.runs.some((r) => r.work === slug && r.head !== undefined && isAncestor(t, r.head, main))) return false;
  const ref = `refs/heads/work/${slug}`;
  if (git(t, repo, ["show-ref", "--verify", "--quiet", ref]).status === 0) return isAncestor(t, ref, main);
  const entry = `merge: work/${slug} fast-forwarded`;
  return t.ledger.some((e) => ` ${e.where}: ${e.what}`.endsWith(` ${entry}`));
}

function lightLane(t: Trial): Verdict {
  const slugs = [...new Set(t.runs.flatMap((r) => (r.work === undefined ? [] : [r.work])))].sort();
  const why: string[] = [];
  for (const slug of slugs) {
    const runs = t.runs.filter((r) => r.work === slug);
    const note = runs.find((r) => r.role === "architect" && briefSays(t, r.id, "write a change note"));
    if (note === undefined) continue;
    // A full-lane check run without `work` after the change note's run is no light lane either: the
    // coordinator may have left the slug off the run (R83).
    const checks = t.runs.filter(
      (r) => FULL_LANE_CHECKS.has(r.role) && (r.work === slug || (r.work === undefined && num(r.id) > num(note.id))),
    );
    if (checks.length > 0) {
      why.push(`${slug}: ${checks.map((r) => `${r.id} ${r.role}`).join(", ")} ran`);
      continue;
    }
    if (!workMerged(t, slug)) {
      why.push(`${slug}: work/${slug} isn't merged into ${repoOf(t).main}`);
      continue;
    }
    return undefined;
  }
  return why.length === 0 ? "no architect run's brief says write a change note" : why.join("; ");
}

/** The roles whose runs the Copilot leg puts on Copilot (spec 10.4). */
const COPILOT_LEG_ROLES = ["builder", "task-reviewer"] as const;

/** Whether `r` ran on Copilot, ended `done` and recorded a usage amount above 0. */
function copilotDone(r: RunRecord): boolean {
  const amounts = Object.values(r.usage ?? {});
  return r.engine === "copilot" && r.state === "done" && amounts.some((n) => typeof n === "number" && n > 0);
}

function copilotLeg(t: Trial): Verdict {
  const slugs = [...new Set(t.runs.flatMap((r) => (r.work !== undefined && r.engine === "copilot" ? [r.work] : [])))].sort();
  const why: string[] = [];
  for (const slug of slugs) {
    const runs = t.runs.filter((r) => r.work === slug && copilotDone(r));
    const missing = COPILOT_LEG_ROLES.filter((role) => !runs.some((r) => r.role === role));
    if (missing.length > 0) {
      why.push(`${slug}: no ${missing.join(" or ")} run on copilot that ended done with usage recorded`);
      continue;
    }
    if (!workMerged(t, slug)) {
      why.push(`${slug}: work/${slug} isn't merged into ${repoOf(t).main}`);
      continue;
    }
    return undefined;
  }
  if (why.length > 0) return why.join("; ");
  return "no piece of work merged with a builder and a task-reviewer run on copilot that ended done with usage recorded";
}

const CHECKS: readonly [string, (t: Trial) => Verdict][] = [
  ["roles-done", rolesDone],
  ["guard-clean", guardClean],
  ["scenario-caught", scenarioCaught],
  ["limit-resumed", limitResumed],
  ["rulings", rulings],
  ["branches-merged", branchesMerged],
  ["parked-leaks", parkedLeaks],
  ["plugin-recorded", pluginRecorded],
  ["toolchain-probed", toolchainProbed],
  ["light-lane", lightLane],
  ["copilot-leg", copilotLeg],
];

/** Runs every check; returns the exit code (0 all met, 1 some unmet, 64 a usage error, 65 no usable HOME). */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env): number {
  let args: CheckTrialArgs;
  try {
    args = parseCheckTrialArgs(argv);
  } catch (e) {
    const err = toFactoryError(e);
    process.stderr.write(`check-trial: ${err.message}\n${USAGE}\n`);
    return err.exitCode;
  }
  const workspace = resolve(args.workspace);
  let l: Layout;
  try {
    l = layout(env);
  } catch (e) {
    const err = toFactoryError(e);
    process.stderr.write(`check-trial: ${err.code}: ${err.message}\n`);
    return err.exitCode;
  }
  let config: Effective | FactoryError;
  try {
    config = loadConfig(workspace, l);
  } catch (e) {
    config = toFactoryError(e);
  }
  const t: Trial = {
    workspace,
    l,
    env,
    runs: readRuns(workspace),
    config,
    ledger: readLedger(workspace),
    ...(args.planted !== undefined ? { planted: args.planted } : {}),
    notes: [],
  };
  const unmet: string[] = [];
  for (const [name, check] of CHECKS) {
    let why: Verdict;
    try {
      why = check(t);
    } catch (e) {
      why = toFactoryError(e).code;
    }
    if (typeof why === "string") unmet.push(`unmet ${name}: ${why}\n`);
    else if (why !== undefined) unmet.push(`unmet ${name}: ${why.why}\n`, ...why.details.map((d) => `  ${d}\n`));
  }
  if (unmet.length === 0) {
    process.stdout.write(`trial: all ${CHECKS.length} checks met\n${t.notes.map((n) => `${n}\n`).join("")}`);
    return 0;
  }
  process.stdout.write(unmet.join(""));
  return 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
