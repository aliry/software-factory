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
import { batchCheck, ownCommitsByRun, readOwnCommits, readRecords } from "../work/records.ts";

/*
 * `factory-merge <run-id>` (spec 6.4, calls 21, S31, S32, S39; R138, R141): makes every merge onto a
 * work branch, in the integration worktree, as the git commands it builds itself, after its own
 * checks; the merge and every check of the run and the work branch run under the runs' lock, against
 * the tip it then merges. It takes a run id only: the slug is the run's record's `work`, never an
 * argument, and nothing else a caller names reaches git.
 * Step 4's adoption and `--main` are Task 14's.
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

/**
 * Merges run `args.run`'s head onto its work branch (spec 6.4 `factory-merge`, steps 1-3 and 5-12;
 * Task 14 adds step 4's adoption and `--main`, which until then is a usage error). Before any
 * git, the workspace's checks (`workContext`, `upgrade-pending` among them) and step 1's record
 * checks, then `checkIntegration` (`no-integration`); then, under one `withLock`, every step in the
 * spec's order, each git call in the Global Constraints' forms: the integration worktree's through
 * `inIntegration`, the product repo's through `pinnedGit`. Returns the line to print.
 */
export function mergeRun(args: MergeArgs, env: NodeJS.ProcessEnv, io: MergeIo): string {
  if (args.run === undefined) throw usage("--main is not yet a mode of factory-merge");
  const id = args.run;
  const ctx = workContext(args.workspace, env);
  const project = ctx.c.values.get("project")?.value ?? "";
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `not a project name: ${project}`);
  // Before any git: a record that can't be read, or isn't mergeable, reaches none.
  theRecord(ctx, project, id);

  const { g, repo, runsDir, mainBranch } = ctx;
  const l = layout(env);
  const integration = join(l.worktreesRoot, project, "integration");
  // Its real path, as git prints a top folder: the folder itself, through no link below the root.
  const expected = join(real(l.worktreesRoot) ?? l.worktreesRoot, project, "integration");
  const gitDir = checkIntegration(integration, expected, repo, g);
  const i = inIntegration(g, gitDir, expected);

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

      // 3. Already merged: a recorded merge that counts. One that doesn't is set aside; step 12 replaces it.
      const ws = workState(g, repo, runsDir, slug, mainBranch, records);
      const state = ws.runs.get(id);
      if (state === "merged" && r.merged !== undefined) return `${id} ${tn(r)} already merged in ${short(r.merged)}`;

      // 4. The head already on T: Task 14 adopts a merge that passes; until then, in-work.
      if (state === "in-work") {
        throw refuse("in-work", `${id}'s head ${short(head)} is on ${branch} with no merge of its own; ask the owner`);
      }

      // 5. No unrecorded merge on T.
      const own = ownCommitsByRun(g, repo, runsDir, records);
      const [first, ...others] = ws.unrecorded;
      if (first !== undefined) throw refuse("unrecorded-merge", unrecordedMessage(first, others.length, records, own, branch));

      // 6.1. Its line.
      const line = lineOf(r, records);

      // 6.2. The commit set, less the main branch's: none of it another run's own, off the line.
      const set = g.read(repo, ["rev-list", "--end-of-options", head, `^${T}`, `^refs/heads/${mainBranch}`]);
      if (set.status !== 0) throw gitFailed(`git can't list what merging ${id} would bring in`, set);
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
        throw refuse("sibling-ancestor", `${id} (${tn(r)}) brings in ${bounded(named, "; ")}`);
      }

      // 7. The merge, dry: `<tree>\0<conflicted names>\0\0<messages>` on a conflict.
      const dry = i.read(["merge-tree", "--write-tree", "-z", "--name-only", "--end-of-options", T, head]);
      const fields = dry.stdout.split("\0");
      const tree = fields[0] ?? "";
      if (dry.status === 1 && OID.test(tree)) {
        const end = fields.indexOf("", 1);
        const names = [...new Set(fields.slice(1, end === -1 ? fields.length : end))].map(escaped);
        throw refuse("merge-conflict", `${id} (${tn(r)}) and ${branch} ${short(T)} conflict in ${bounded(names)}; nothing was written`);
      }
      if (dry.status !== 0 || !OID.test(tree)) throw gitFailed(`git merge-tree of ${id} failed`, dry);

      // 8. The plan: the approved copy, byte for byte, in T and in the merge's tree.
      const plan = approvedPlan(ctx.workspace, slug);
      if (plan !== undefined) {
        const file = `${ctx.planDir === "" ? "" : `${ctx.planDir}/`}${slug}.md`;
        const same = (rev: string): boolean => {
          const blob = i.read(["cat-file", "blob", "--end-of-options", `${rev}:${file}`]);
          // Bytes that aren't UTF-8 read back with U+FFFD in them: they fail closed, as a drift.
          return blob.status === 0 && !blob.stdout.includes("\uFFFD") && Buffer.from(blob.stdout, "utf8").equals(plan.text);
        };
        const approved = `${plan.path} (promoted ${plan.promoted})`;
        if (!same(T)) {
          const said = driftMessage(ctx, slug, plan, T);
          const why = said?.startsWith(`${T}:`) === true ? `${branch}:${said.slice(T.length + 1)}` : `${branch}:${file} differs from ${approved}`;
          throw refuse("plan-drift", why);
        }
        if (!same(tree)) throw refuse("plan-drift", `merging factory/${id} would change ${file}, which must stay ${approved}`);
      }

      // 9. The guard, over exactly the range merged.
      const hits = scanRange(repo, `${T}..${head}`, loadPatterns(ctx.workspace, ctx.c, env), env);
      if (hits.length > 0) {
        const kinds = [...new Set(hits.map((h) => h.kind))].sort().join(", ");
        const range = `${branch}..factory/${id}`;
        throw refuse("guard-hit", `${hits.length} hit(s) (${kinds}) in ${range}: factory-guard ${range} lists them`);
      }

      // 10. The merge, of the head by its sha, never a fast-forward, its message ending in a trailer
      // whose nonce is drawn for this try and kept only here; a failed one undone. A merge that is a
      // run's own commit (a worker wrote it first) is moved back off, and made again with a new nonce.
      const of = [r.milestone, r.task === undefined ? undefined : tn(r)].filter((s) => s !== undefined).join(" ");
      const subject = `Merge factory/${id}${of === "" ? "" : ` (${of})`} into ${branch}`;
      const readTip = (what: string): string => {
        const now = i.read(["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"]);
        const sha = now.stdout.trim();
        if (now.status !== 0 || !OID.test(sha)) throw gitFailed(`git can't read ${branch}'s ${what}`, now);
        return sha;
      };
      let M = "";
      for (let tries = 1; ; tries += 1) {
        const nonce = io.nonce();
        if (!NONCE.test(nonce)) throw new FactoryError("git-failed", `the nonce for ${id}'s merge isn't 32 hex; nothing was merged`, 70);
        const made = i.run(["merge", "--no-ff", "--no-edit", "-m", subject, "-m", `Factory-Merge: ${nonce}`, "--end-of-options", head]);
        if (made.status !== 0) {
          const undone = i.run(["merge", "--abort"]);
          if (undone.status === 0) throw gitFailed(`git merge of ${id} failed, and was undone`, made);
          // An abort that fails leaves the merge halfway: never say it was undone.
          const why = `git merge of ${id} failed${gitSaid(made, (l) => ` (${l})`)}`;
          throw new FactoryError(
            "git-failed",
            `${why}, and could not be undone${gitSaid(undone, (l) => `: ${l}`)}; the integration worktree may hold a merge stopped halfway: ask the owner`,
            70,
          );
        }
        const sha = readTip("new tip");
        if (sha === T) throw new FactoryError("git-failed", `git merge of ${id} left ${branch} at ${short(T)}`, 70);
        const owner = own.get(sha);
        if (owner === undefined) {
          M = sha;
          break;
        }
        const at = `git merge of ${id} made ${short(sha)}, an own commit of ${owner}`;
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

      // 11. The check after: the merge is the one checked, its parents T and the head, its tree step 7's.
      const after = i.read(["rev-list", "--parents", "-n", "1", "--end-of-options", M]);
      const parents = after.stdout.trim().split(" ");
      const treeOf = i.read(["rev-parse", "--verify", "--end-of-options", `${M}^{tree}`]);
      if (after.status !== 0 || treeOf.status !== 0) {
        throw gitFailed(`git can't read ${short(M)}, the merge of ${id}; nothing was recorded`, after.status !== 0 ? after : treeOf);
      }
      const sameParents = parents.length === 3 && parents[0] === M && parents[1] === T && parents[2] === head;
      if (!sameParents || treeOf.stdout.trim() !== tree) {
        const what = sameParents ? "its tree isn't the one merge-tree gave" : `its parents aren't ${short(T)} and ${short(head)}`;
        throw new FactoryError(
          "git-failed",
          `the merge of ${id}, ${short(M)} on ${branch}, isn't the merge checked: ${what}; nothing was recorded: ask the owner`,
          70,
        );
      }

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
    io.stdout(mergeRun(args, env, io));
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
