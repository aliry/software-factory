import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkIntegration } from "../branch/cli.ts";
import { PROJECT_NAME } from "../config/resolve.ts";
import { loadPatterns } from "../guard/patterns.ts";
import { OID } from "../guard/repo.ts";
import { scanRange } from "../guard/scan.ts";
import { escaped } from "../lib/escape.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";
import type { RunResult } from "../lib/proc.ts";
import { RUN_ID_FORM, WORK_SLUG } from "../run/args.ts";
import { whyRunMayLive } from "../run/control.ts";
import { withLock } from "../run/lock.ts";
import { writeAtomic } from "../run/status.ts";
import type { RunRecord } from "../run/status.ts";
import { approvedPlan, driftMessage } from "../work/approved.ts";
import { workContext } from "../work/context.ts";
import type { WorkContext } from "../work/context.ts";
import { workState } from "../work/merged.ts";
import type { WorkState } from "../work/merged.ts";
import { batchCheck, ownCommitsByRun, readOwnCommits, readRecords } from "../work/records.ts";

/*
 * `factory-merge <run-id>` (spec 6.4, calls 21, S31, S32, S39; R138, R141): makes every merge onto a
 * work branch, in the integration worktree, as the git commands it builds itself, after its own
 * checks; the merge and every check of the run and the work branch run under the runs' lock, against
 * the tip it then merges. It takes a run id only: the slug is the run's record's `work`, never an
 * argument, and nothing else a caller names reaches git. Step 4 adopts a merge of the head already
 * on the work branch that passes its checks; `--main <slug>` brings the main branch in.
 */

export const MERGE_USAGE = "usage: factory-merge <run-id> | --main <slug> [--workspace <dir>]";

/** A merge's nonce: 128 bits, as 32 hex (spec 6.4, "The nonce"). */
const NONCE = /^[0-9a-f]{32}$/;
/** How many merges step 10 makes before it stops, each found to be a run's own commit. */
const MERGE_TRIES = 3;

export interface MergeArgs {
  /** The run to merge (`RUN_ID_FORM`). */
  run?: string;
  /** `--main <slug>` (`WORK_SLUG`): the main branch into `work/<slug>`. */
  main?: string;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

export interface MergeIo {
  stdout: (line: string) => void;
  /** 32 hex for a merge's trailer, drawn at each try of the merge and kept nowhere else (R113). */
  nonce: () => string;
  /** How long to wait for a held `runs/.lock` (`withLock`'s default when not given). */
  lockWaitMs?: number;
  /** Tests only: called after the merge, before its record is written. */
  faultAt?: (at: "merged") => void;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/** `git-failed` (70), with git's first `error:` or `fatal:` line, else its last, escaped: git may quote a worker's names. */
function gitFailed(what: string, r: RunResult): FactoryError {
  return new FactoryError("git-failed", `${what}${gitSaid(r, (l) => `: ${l}`)}`, 70);
}

/** git's first `error:` or `fatal:` line, else its last, escaped and put in `form`; else ` (exit <n>)`. */
function gitSaid(r: RunResult, form: (line: string) => string): string {
  const lines = r.stderr.trim().split("\n").filter((l) => l !== "");
  const line = lines.find((l) => /^(?:error|fatal): /.test(l)) ?? lines.at(-1);
  return line === undefined ? ` (exit ${r.status === null ? "signal" : String(r.status)})` : form(escaped(line));
}

/** At most ten of `items`, joined, then `and <n> more`. */
function bounded(items: readonly string[], sep = ", "): string {
  const shown = items.slice(0, 10).join(sep);
  return items.length > 10 ? `${shown} and ${items.length - 10} more` : shown;
}

/**
 * One run id (`RUN_ID_FORM`), or `--main <slug>` (`WORK_SLUG`), and `--workspace`, made absolute
 * against `cwd`; anything else, an option git knows included, throws `usage` (64) before anything runs.
 */
export function parseMergeArgs(argv: string[], cwd: string = process.cwd()): MergeArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { main: { type: "string" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const { main, workspace } = parsed.values;
  const [run, ...more] = parsed.positionals;
  if (more.length > 0) throw usage(`unexpected argument: ${more[0] ?? ""}`);
  if (workspace === "") throw usage("--workspace is empty");
  const ws = resolve(cwd, workspace ?? ".");
  if (main !== undefined) {
    if (run !== undefined) throw usage("a run id or --main, not both");
    if (!WORK_SLUG.test(main)) throw usage(`not a piece of work's slug: ${main}`);
    return { main, workspace: ws };
  }
  if (run === undefined) throw usage("no run id");
  if (!RUN_ID_FORM.test(run)) throw usage(`not a run id: ${run}`);
  return { run, workspace: ws };
}

/**
 * git in the integration worktree, as `createWorkBranch` runs it: `-C <integration>`, with the git
 * folder `checkIntegration` returned and the work tree named first, never what its `.git` file says.
 */
export function inIntegration(
  g: PinnedGit,
  gitDir: string,
  integration: string,
): { run(args: string[]): RunResult; read(args: string[]): RunResult } {
  const checked = [`--git-dir=${gitDir}`, `--work-tree=${integration}`];
  return {
    run: (args) => g.run(integration, [...checked, ...args]),
    read: (args) => g.read(integration, [...checked, ...args]),
  };
}

/** A run's task as the tool prints it: `T5`, `F2`, `suite`, or `-` for none. */
const tn = (r: RunRecord): string => (r.task === undefined ? "-" : /^\d+$/.test(r.task) ? `T${r.task}` : r.task);
const short = (sha: string): string => sha.slice(0, 7);

/** `path` realpathed, in its on-disk case, or undefined when it can't be. */
function real(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

type Mergeable = RunRecord & { work: string; head: string };

/**
 * Step 1's record checks, records only, no git: run `id`'s record, and every record through
 * `checkedRun` (`readRecords`). `unknown-run`, `bad-run-record`, `run-live`, `not-mergeable` (no
 * `work`, or a spike's), and `no-head` for a record with none.
 */
function theRecord(ctx: WorkContext, project: string, id: string): { r: Mergeable; records: RunRecord[] } {
  if (!existsSync(join(ctx.runsDir, id, "run.json"))) throw refuse("unknown-run", `no run ${id} in runs/`);
  const records = readRecords(ctx.runsDir);
  const r = records.find((x) => x.id === id);
  if (r === undefined) throw refuse("unknown-run", `no run ${id} in runs/`);
  const live = whyRunMayLive(r, project);
  if (live !== undefined) throw refuse("run-live", `${live}: merge it once it has ended`);
  if (r.branch !== `factory/${id}`) throw refuse("not-mergeable", `${id} is a spike (${r.branch}): a spike is never merged`);
  if (r.work === undefined) throw refuse("not-mergeable", `${id} has no work: only a run of a piece of work is merged`);
  if (r.head === undefined) throw refuse("no-head", `${id} brought no branch back`);
  return { r: { ...r, work: r.work, head: r.head }, records };
}

/** Step 5's refusal for the first unrecorded commit on `branch`, and how many more there are. */
function unrecordedMessage(
  first: { sha: string; run: string | undefined },
  more: number,
  records: readonly RunRecord[],
  own: Map<string, string>,
  branch: string,
): string {
  const by = first.run === undefined ? undefined : records.find((x) => x.id === first.run);
  const at = `${short(first.sha)} on ${branch}`;
  const what =
    by === undefined
      ? `${at} is a merge no run's record names; ask the owner`
      : own.get(first.sha) === by.id
        ? `${at} is an own commit of ${by.id} (${tn(by)}) with no record; ask the owner`
        : `${at} merged ${by.id}'s head (${tn(by)}) with no record; factory-merge ${by.id} adopts it if it passes, else ask the owner`;
  return more > 0 ? `${what} (and ${more} more)` : what;
}

/**
 * Step 6.1, records only: the run's line, from its `base` to the run whose `head` it is, and so on,
 * only through runs of the same `work` and `task` (no task only through no task). Reaching another
 * task's run is `sibling-ancestor`. Returns the line, the run itself included.
 */
function lineOf(r: Mergeable, records: readonly RunRecord[]): Map<string, RunRecord> {
  const line = new Map<string, RunRecord>([[r.id, r]]);
  const queue: RunRecord[] = [r];
  for (let from = queue.shift(); from !== undefined; from = queue.shift()) {
    const base = from.base;
    for (const s of records) {
      if (line.has(s.id) || s.head !== base) continue;
      if (s.work !== r.work || s.task !== r.task) {
        const via = from.id === r.id ? "" : `, through ${from.id},`;
        throw refuse("sibling-ancestor", `${r.id} (${tn(r)}) is based${via} on ${s.id}'s head ${short(base)} (${tn(s)})`);
      }
      line.set(s.id, s);
      queue.push(s);
    }
  }
  return line;
}

type Integration = ReturnType<typeof inIntegration>;

/** The workspace's checks (`workContext`, `upgrade-pending` among them) and its project's name, before any git. */
function opened(workspace: string, env: NodeJS.ProcessEnv): { ctx: WorkContext; project: string } {
  const ctx = workContext(workspace, env);
  const project = ctx.c.values.get("project")?.value ?? "";
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `not a project name: ${project}`);
  return { ctx, project };
}

/** `checkIntegration` (`no-integration`), then git in the integration worktree through `inIntegration`. */
function integrationOf(ctx: WorkContext, project: string, env: NodeJS.ProcessEnv): { i: Integration; integration: string } {
  const l = layout(env);
  const integration = join(l.worktreesRoot, project, "integration");
  // Its real path, as git prints a top folder: the folder itself, through no link below the root.
  const expected = join(real(l.worktreesRoot) ?? l.worktreesRoot, project, "integration");
  const gitDir = checkIntegration(integration, expected, ctx.repo, ctx.g);
  return { i: inIntegration(ctx.g, gitDir, expected), integration };
}

/** Step 2: the integration worktree is on `branch`, nothing uncommitted or untracked. Returns its tip, `T`. */
function onWork(i: Integration, branch: string, integration: string): string {
  const on = i.read(["symbolic-ref", "--quiet", "HEAD"]);
  if (on.status !== 0 && on.status !== 1) throw gitFailed("git can't read the integration worktree's HEAD", on);
  if (on.status === 1) throw refuse("not-on-work", `the integration worktree's HEAD is detached, not on ${branch}: ask the owner`);
  const ref = on.stdout.trim();
  if (ref !== `refs/heads/${branch}`) {
    const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
    throw refuse("not-on-work", `the integration worktree is on ${escaped(name)}, not ${branch}: ask the owner`);
  }
  const status = i.read(["status", "--porcelain", "-z", "--untracked-files=normal"]);
  if (status.status !== 0) throw gitFailed("git status failed in the integration worktree", status);
  if (status.stdout !== "") {
    throw refuse("integration-dirty", `${integration} has changes, or a merge stopped halfway: ask the owner`);
  }
  const tip = i.read(["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"]);
  const T = tip.stdout.trim();
  if (tip.status !== 0 || !OID.test(T)) throw gitFailed(`git can't read ${branch}'s tip`, tip);
  return T;
}

/** Step 5: no unrecorded merge on `T`. */
function noUnrecorded(ws: WorkState, records: readonly RunRecord[], own: Map<string, string>, branch: string): void {
  const [first, ...others] = ws.unrecorded;
  if (first !== undefined) throw refuse("unrecorded-merge", unrecordedMessage(first, others.length, records, own, branch));
}

/** `git merge-tree --write-tree -z --name-only <a> <b>` in the integration worktree: the tree, or the conflicted names. */
function dryMerge(i: Integration, a: string, b: string, what: string): { tree: string } | { conflicted: string[] } {
  const dry = i.read(["merge-tree", "--write-tree", "-z", "--name-only", "--end-of-options", a, b]);
  // `<tree>\0<conflicted names>\0\0<messages>` on a conflict.
  const fields = dry.stdout.split("\0");
  const tree = fields[0] ?? "";
  if (dry.status === 1 && OID.test(tree)) {
    const end = fields.indexOf("", 1);
    return { conflicted: [...new Set(fields.slice(1, end === -1 ? fields.length : end))].map(escaped) };
  }
  if (dry.status !== 0 || !OID.test(tree)) throw gitFailed(`git merge-tree of ${what} failed`, dry);
  return { tree };
}

/**
 * Step 4's merge to adopt (spec 6.4, call 29): the one commit `C` on `T`'s first-parent line above
 * the main branch with two parents, the second `head`; no run's recorded merge and no run's own
 * commit (a worker's commit a fast-forward put there); its tree git's own merge of `C^1` and the
 * head (`merge-tree --write-tree`, in the integration worktree, as step 7's). Returns `C`, its first
 * parent and its tree; `undefined` for anything else (no such commit or two, a tree with more in it,
 * a conflict), which the caller refuses `in-work`. Its message is never read.
 */
export function adoptable(
  i: Integration,
  records: readonly RunRecord[],
  own: Map<string, string>,
  T: string,
  head: string,
  mainBranch: string,
): { merge: string; at: string; tree: string } | undefined {
  const l = i.read(["rev-list", "--first-parent", "--parents", "--end-of-options", T, `^refs/heads/${mainBranch}`]);
  if (l.status !== 0) throw gitFailed("git can't list the work branch's first-parent line", l);
  const listed = l.stdout.split("\n").filter((x) => x !== "").map((x) => x.split(" "));
  if (!listed.every((f) => f.every((s) => OID.test(s)))) {
    throw new FactoryError("git-failed", "git rev-list printed a line that isn't a commit", 70);
  }
  const found = listed.filter((f) => f.length === 3 && f[2] === head);
  const [C, at] = found[0] ?? [];
  if (found.length !== 1 || C === undefined || at === undefined) return undefined;
  if (records.some((x) => x.merged === C) || own.has(C)) return undefined;
  const dry = dryMerge(i, at, head, `${short(C)}'s parents`);
  if (!("tree" in dry)) return undefined;
  const treeOf = i.read(["rev-parse", "--verify", "--end-of-options", `${C}^{tree}`]);
  if (treeOf.status !== 0) throw gitFailed(`git can't read ${short(C)}'s tree`, treeOf);
  return treeOf.stdout.trim() === dry.tree ? { merge: C, at, tree: dry.tree } : undefined;
}

/** What steps 6, 8 and 9 read of a run's merge onto its work branch. */
interface Merging {
  ctx: WorkContext;
  env: NodeJS.ProcessEnv;
  r: Mergeable;
  records: RunRecord[];
  own: Map<string, string>;
  branch: string;
}

/** Step 6 against `at`: the run's line (6.1), and the commit set less the main branch's (6.2), none another run's own off the line. */
function commitSet(m: Merging, at: string): { line: Map<string, RunRecord>; commits: string[] } {
  const { ctx, r, records, own } = m;
  const line = lineOf(r, records);
  const set = ctx.g.read(ctx.repo, ["rev-list", "--end-of-options", r.head, `^${at}`, `^refs/heads/${ctx.mainBranch}`]);
  if (set.status !== 0) throw gitFailed(`git can't list what merging ${r.id} would bring in`, set);
  const commits = set.stdout.split("\n").filter((s) => s !== "");
  if (!commits.every((s) => OID.test(s))) throw new FactoryError("git-failed", "git rev-list printed a line that isn't a sha", 70);
  const brought = new Map<string, string>();
  for (const sha of commits) {
    const owner = own.get(sha);
    if (owner !== undefined && !line.has(owner) && !brought.has(owner)) brought.set(owner, sha);
  }
  if (brought.size > 0) {
    const named = [...brought.keys()].sort().map((owner) => {
      const o = records.find((x) => x.id === owner);
      return `${short(brought.get(owner) ?? "")}, an own commit of ${owner} (${o === undefined ? "-" : tn(o)})`;
    });
    throw refuse("sibling-ancestor", `${r.id} (${tn(r)}) brings in ${bounded(named, "; ")}`);
  }
  return { line, commits };
}

/** Step 8: the approved plan, byte for byte, in `at` (named `label`) and in the merge's `tree`. */
function planHolds(m: Merging, at: string, tree: string, label: string, i: Integration): void {
  const { ctx, r } = m;
  const slug = r.work;
  const plan = approvedPlan(ctx.workspace, slug);
  if (plan === undefined) return;
  const file = `${ctx.planDir === "" ? "" : `${ctx.planDir}/`}${slug}.md`;
  const same = (rev: string): boolean => {
    const blob = i.read(["cat-file", "blob", "--end-of-options", `${rev}:${file}`]);
    // Bytes that aren't UTF-8 read back with U+FFFD in them: they fail closed, as a drift.
    return blob.status === 0 && !blob.stdout.includes("\uFFFD") && Buffer.from(blob.stdout, "utf8").equals(plan.text);
  };
  const approved = `${plan.path} (promoted ${plan.promoted})`;
  if (!same(at)) {
    const said = driftMessage(ctx, slug, plan, at);
    const why = said?.startsWith(`${at}:`) === true ? `${label}:${said.slice(at.length + 1)}` : `${label}:${file} differs from ${approved}`;
    throw refuse("plan-drift", why);
  }
  if (!same(tree)) throw refuse("plan-drift", `merging factory/${r.id} would change ${file}, which must stay ${approved}`);
}

/** Step 9: the guard over exactly `at..<head>`; a hit names `range` for `factory-guard`. */
function guardPasses(m: Merging, at: string, range: string): void {
  const { ctx, env, r } = m;
  const hits = scanRange(ctx.repo, `${at}..${r.head}`, loadPatterns(ctx.workspace, ctx.c, env), env);
  if (hits.length > 0) {
    const kinds = [...new Set(hits.map((h) => h.kind))].sort().join(", ");
    throw refuse("guard-hit", `${hits.length} hit(s) (${kinds}) in ${range}: factory-guard ${range} lists them`);
  }
}

/**
 * Steps 10 and 11: the merge of `head` onto `T` in the integration worktree, by its sha, never a
 * fast-forward, its message `subject` then a trailer whose nonce is drawn for this try and kept only
 * here; a failed one undone. A merge that is a run's own commit (a worker wrote it first) is moved
 * back off and made again with a new nonce, three tries at most. Then the check after: its parents
 * `T` and `head`, its tree `tree`, and the integration worktree left clean (a hook's staged or
 * untracked file fails it, the merge left on the branch). `what` names the merge in a message.
 * Returns the merge's sha.
 */
function mergeChecked(
  i: Integration,
  io: MergeIo,
  own: Map<string, string>,
  o: { T: string; head: string; tree: string; subject: string; what: string; branch: string },
): string {
  const { T, head, tree, subject, what, branch } = o;
  const readTip = (which: string): string => {
    const now = i.read(["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"]);
    const sha = now.stdout.trim();
    if (now.status !== 0 || !OID.test(sha)) throw gitFailed(`git can't read ${branch}'s ${which}`, now);
    return sha;
  };
  let M = "";
  for (let tries = 1; ; tries += 1) {
    const nonce = io.nonce();
    if (!NONCE.test(nonce)) throw new FactoryError("git-failed", `the nonce for the merge of ${what} isn't 32 hex; nothing was merged`, 70);
    const made = i.run(["merge", "--no-ff", "--no-edit", "-m", subject, "-m", `Factory-Merge: ${nonce}`, "--end-of-options", head]);
    if (made.status !== 0) {
      const undone = i.run(["merge", "--abort"]);
      if (undone.status === 0) throw gitFailed(`git merge of ${what} failed, and was undone`, made);
      // An abort that fails leaves the merge halfway: never say it was undone.
      const why = `git merge of ${what} failed${gitSaid(made, (l) => ` (${l})`)}`;
      throw new FactoryError(
        "git-failed",
        `${why}, and could not be undone${gitSaid(undone, (l) => `: ${l}`)}; the integration worktree may hold a merge stopped halfway: ask the owner`,
        70,
      );
    }
    const sha = readTip("new tip");
    if (sha === T) throw new FactoryError("git-failed", `git merge of ${what} left ${branch} at ${short(T)}`, 70);
    const owner = own.get(sha);
    if (owner === undefined) {
      M = sha;
      break;
    }
    const at = `git merge of ${what} made ${short(sha)}, an own commit of ${owner}`;
    // The undo moves the branch back only over the merge just made: anything else on top stays.
    const again = readTip("tip before the undo");
    if (again !== sha) {
      throw new FactoryError(
        "git-failed",
        `${at}, and ${branch} is now at ${short(again)}, not that merge; nothing was moved or recorded: ask the owner`,
        70,
      );
    }
    const undo = i.run(["reset", "--keep", "--end-of-options", T]);
    if (undo.status !== 0) throw gitFailed(`${at}, and git reset --keep to ${short(T)} failed; nothing was recorded: ask the owner`, undo);
    if (tries >= MERGE_TRIES) {
      throw new FactoryError(
        "git-failed",
        `${at}, on each of ${MERGE_TRIES} tries; ${branch} is back at ${short(T)}, nothing was recorded: ask the owner`,
        70,
      );
    }
  }

  // 11. The check after: the merge is the one checked, its parents T and the head, its tree the dry merge's.
  const after = i.read(["rev-list", "--parents", "-n", "1", "--end-of-options", M]);
  const parents = after.stdout.trim().split(" ");
  const treeOf = i.read(["rev-parse", "--verify", "--end-of-options", `${M}^{tree}`]);
  if (after.status !== 0 || treeOf.status !== 0) {
    throw gitFailed(`git can't read ${short(M)}, the merge of ${what}; nothing was recorded`, after.status !== 0 ? after : treeOf);
  }
  const sameParents = parents.length === 3 && parents[0] === M && parents[1] === T && parents[2] === head;
  if (!sameParents || treeOf.stdout.trim() !== tree) {
    const why = sameParents ? "its tree isn't the one merge-tree gave" : `its parents aren't ${short(T)} and ${short(head)}`;
    throw new FactoryError(
      "git-failed",
      `the merge of ${what}, ${short(M)} on ${branch}, isn't the merge checked: ${why}; nothing was recorded: ask the owner`,
      70,
    );
  }
  // git writes the merge's tree before pre-merge-commit runs: a hook's `git add` is left staged, not merged. Step 2's check again.
  const status = i.read(["status", "--porcelain", "-z", "--untracked-files=normal"]);
  if (status.status !== 0) throw gitFailed(`git status failed in the integration worktree after the merge of ${what}; nothing was recorded`, status);
  if (status.stdout !== "") {
    throw new FactoryError(
      "git-failed",
      `the merge of ${what}, ${short(M)} on ${branch}, left the integration worktree with changes; nothing was recorded: ask the owner`,
      70,
    );
  }
  return M;
}

/**
 * Merges run `args.run`'s head onto its work branch (spec 6.4 `factory-merge`, steps 1-12); a
 * `--main` is `mergeMain`'s, and here a usage error. Before any git, the workspace's checks
 * (`workContext`, `upgrade-pending` among them) and step 1's record checks, then `checkIntegration`
 * (`no-integration`); then, under one `withLock`, every step in the spec's order, each git call in
 * the Global Constraints' forms: the integration worktree's through `inIntegration`, the product
 * repo's through `pinnedGit`. Step 4 adopts a merge of the head already on the branch that passes
 * (`adoptable`, then steps 6, 8 and 9 at its first parent), and step 5 doesn't block it. Returns
 * the line to print.
 */
export function mergeRun(args: MergeArgs, env: NodeJS.ProcessEnv, io: MergeIo): string {
  if (args.run === undefined) throw usage("no run id: --main is mergeMain's");
  const id = args.run;
  const { ctx, project } = opened(args.workspace, env);
  // Before any git: a record that can't be read, or isn't mergeable, reaches none.
  theRecord(ctx, project, id);

  const { g, repo, runsDir, mainBranch } = ctx;
  const { i, integration } = integrationOf(ctx, project, env);

  return withLock(
    runsDir,
    () => {
      // 1. The record, read again under the lock, and its head in the repo.
      const { r, records } = theRecord(ctx, project, id);
      const slug = r.work;
      const head = r.head;
      const branch = `work/${slug}`;
      if (batchCheck(g, repo, [head]).get(head) !== "commit") {
        throw refuse("no-head", `${id}'s head ${short(head)} is no longer in the repo`);
      }

      // 2. The integration worktree: on work/<slug>, nothing uncommitted or untracked. Its tip is T.
      const T = onWork(i, branch, integration);

      // 3. Already merged: a recorded merge that counts. One that doesn't is set aside; step 12 replaces it.
      const ws = workState(g, repo, runsDir, slug, mainBranch, records);
      const state = ws.runs.get(id);
      if (state === "merged" && r.merged !== undefined) return `${id} ${tn(r)} already merged in ${short(r.merged)}`;

      const own = ownCommitsByRun(g, repo, runsDir, records);
      const m: Merging = { ctx, env, r, records, own, branch };

      // 4. The head already on T: a merge of it that passes is adopted, before step 5, which reports it.
      if (state === "in-work") {
        const inWork = `${id}'s head ${short(head)} is on ${branch} with no merge of its own; ask the owner`;
        const adopt = adoptable(i, records, own, T, head, mainBranch);
        if (adopt === undefined) throw refuse("in-work", inWork);
        // An `in-work` run is adopted or refused `in-work` (spec 6.4), whatever step refuses its merge; a git failure stays one.
        try {
          commitSet(m, adopt.at);
          planHolds(m, adopt.at, adopt.tree, short(adopt.at), i);
          guardPasses(m, adopt.at, `${adopt.at}..factory/${id}`);
        } catch (e) {
          if (!(e instanceof FactoryError) || e.exitCode !== 65) throw e;
          throw refuse("in-work", `${inWork} (${short(adopt.merge)} isn't adopted: ${e.code}: ${e.message})`);
        }
        writeAtomic(join(runsDir, id, "run.json"), `${JSON.stringify({ ...r, merged: adopt.merge }, null, 2)}\n`);
        return `${id} ${tn(r)} adopted ${short(adopt.merge)}`;
      }

      // 5. No unrecorded merge on T.
      noUnrecorded(ws, records, own, branch);

      // 6. Its line, and the commit set less the main branch's: none of it another run's own, off the line.
      const { line, commits } = commitSet(m, T);

      // 7. The merge, dry.
      const dry = dryMerge(i, T, head, id);
      if (!("tree" in dry)) {
        throw refuse("merge-conflict", `${id} (${tn(r)}) and ${branch} ${short(T)} conflict in ${bounded(dry.conflicted)}; nothing was written`);
      }
      const tree = dry.tree;

      // 8. The plan: the approved copy, byte for byte, in T and in the merge's tree.
      planHolds(m, T, tree, branch, i);

      // 9. The guard, over exactly the range merged.
      guardPasses(m, T, `${branch}..factory/${id}`);

      // 10 and 11. The merge, its nonce, the own-commit check and its retries, and the check after.
      const of = [r.milestone, r.task === undefined ? undefined : tn(r)].filter((s) => s !== undefined).join(" ");
      const subject = `Merge factory/${id}${of === "" ? "" : ` (${of})`} into ${branch}`;
      const M = mergeChecked(i, io, own, { T, head, tree, subject, what: id, branch });

      io.faultAt?.("merged");

      // 12. The record, through a temp file and a rename.
      writeAtomic(join(runsDir, id, "run.json"), `${JSON.stringify({ ...r, merged: M }, null, 2)}\n`);

      // R141: the runs off the line whose own commits were compared, and those whose recorded head git lacks.
      const compared = records.filter((s) => !line.has(s.id) && (s.head !== undefined || readOwnCommits(join(runsDir, s.id)) !== undefined));
      const heads = batchCheck(g, repo, compared.flatMap((s) => (s.head === undefined ? [] : [s.head])));
      const missing = compared.filter((s) => s.head !== undefined && heads.get(s.head) === "missing").length;
      const ids = [...line.keys()].sort().join(" ");
      const counts = `${commits.length} commits; ${compared.length} other runs, ${missing} head missing`;
      return `${id} ${tn(r)} merged in ${short(M)} onto ${branch} ${short(T)}; line ${ids}; ${counts}`;
    },
    io.lockWaitMs,
  );
}

/**
 * `factory-merge --main <slug>` (spec 6.4): brings the main branch's tip, `S`, into `work/<slug>`.
 * The workspace's checks, a `main-branch` that names a `factory/`, `spike/` or `work/` branch
 * (`bad-config`), and `checkIntegration` before any git; then under the lock, the main checkout on
 * the main branch (`not-on-main`, as `factory-land`'s), step 2 (its tip `T`) and step 5; `up to date` when `S` is already on `T`; then `merge-tree --write-tree T S`
 * (a conflict is `merge-conflict`, nothing written) and steps 10 and 11 with the bring-in's subject
 * and `S` as the head. No guard scan (the main branch is the owner's) and no record: the check of
 * the work branch's merges knows a bring-in by its shape. Returns the line to print.
 */
export function mergeMain(args: MergeArgs, env: NodeJS.ProcessEnv, io: MergeIo): string {
  const slug = args.main;
  if (slug === undefined || !WORK_SLUG.test(slug)) throw usage("--main needs a piece of work's slug");
  const { ctx, project } = opened(args.workspace, env);
  const { g, repo, runsDir, mainBranch } = ctx;
  // The coordinator can edit main-branch: one naming a run's, a spike's or a work branch brings in no main.
  if (/^(factory|spike|work)\//.test(mainBranch.toLowerCase())) {
    throw refuse("bad-config", `main-branch names a factory branch, not the main branch: ${mainBranch}`);
  }
  const { i, integration } = integrationOf(ctx, project, env);

  return withLock(
    runsDir,
    () => {
      const branch = `work/${slug}`;
      // The owner's checkout on the main branch ties main-branch to the branch the owner works on, as factory-land's.
      const on = g.read(repo, ["symbolic-ref", "--quiet", "HEAD"]);
      if (on.status !== 0 && on.status !== 1) throw gitFailed("git can't read the main checkout's HEAD", on);
      if (on.status === 1 || on.stdout.trim() !== `refs/heads/${mainBranch}`) {
        throw refuse("not-on-main", `the main checkout at ${repo} isn't on ${mainBranch}: the owner switches it back`);
      }

      // 2. The integration worktree.
      const T = onWork(i, branch, integration);

      // 5. No unrecorded merge on T.
      const records = readRecords(runsDir);
      const ws = workState(g, repo, runsDir, slug, mainBranch, records);
      const own = ownCommitsByRun(g, repo, runsDir, records);
      noUnrecorded(ws, records, own, branch);

      // The main branch's tip, and whether T has it already.
      const tip = g.read(repo, ["rev-parse", "--verify", "--end-of-options", `refs/heads/${mainBranch}^{commit}`]);
      const S = tip.stdout.trim();
      if (tip.status !== 0 || !OID.test(S)) throw gitFailed(`git can't read ${mainBranch}'s tip`, tip);
      const has = i.read(["merge-base", "--is-ancestor", "--end-of-options", S, T]);
      if (has.status === 0) return "up to date";
      if (has.status !== 1) throw gitFailed(`git can't tell whether ${branch} has ${mainBranch} ${short(S)}`, has);

      // The merge, dry.
      const what = `${mainBranch} ${short(S)}`;
      const dry = dryMerge(i, T, S, what);
      if (!("tree" in dry)) {
        throw refuse("merge-conflict", `${what} and ${branch} ${short(T)} conflict in ${bounded(dry.conflicted)}; nothing was written`);
      }

      // Steps 10 and 11, with the bring-in's subject.
      const M = mergeChecked(i, io, own, { T, head: S, tree: dry.tree, subject: `Merge ${what} into ${branch}`, what, branch });
      return `${what} brought into ${branch} in ${short(M)} onto ${short(T)}`;
    },
    io.lockWaitMs,
  );
}

/** Exits 0 once merged; 64 on a usage error, 65 on a refusal, 70 on a git failure, 75 on a held lock. */
export function main(argv: string[], io: MergeIo, env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): number {
  let args: MergeArgs;
  try {
    args = parseMergeArgs(argv, cwd);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-merge: ${e.message}\n${MERGE_USAGE}\n`);
    return e.exitCode;
  }
  try {
    io.stdout(args.main === undefined ? mergeRun(args, env, io) : mergeMain(args, env, io));
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-merge: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) {
  const stdout = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  process.exitCode = main(process.argv.slice(2), { stdout, nonce: () => randomBytes(16).toString("hex") });
}
