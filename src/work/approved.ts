import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { gitFailed } from "../lib/pinned-git.ts";
import type { PinnedGit } from "../lib/pinned-git.ts";
import { WORK_SLUG } from "../run/args.ts";
import type { WorkContext } from "./context.ts";

/*
 * The approved plan (spec 6.4, `graph --work` steps 1-3; S39, R127): the text in force is the
 * workspace's `proposals/<slug>/plan-v<n>.md`, which every worker is denied, never the work branch's
 * copy; a copy that isn't byte for byte the approved one is `plan-drift`.
 */

export interface ApprovedPlan {
  /** `<n>` of the last `plan-v<n>: promoted <sha7>` line. */
  version: number;
  /** That line's `<sha7>`. */
  promoted: string;
  /** `proposals/<slug>/plan-v<n>.md`, relative to the workspace. */
  path: string;
  /** Its bytes. */
  text: Buffer;
}

/** A promoted plan's line of `STATUS.md`, whole. */
const PROMOTED = /^plan-v([1-9]\d{0,5}): promoted ([0-9a-f]{7,64})$/;

/** `slug`, or `usage` (64) for one `WORK_SLUG` refuses: checked before it reaches a path or git. */
function checkedSlug(slug: string): string {
  if (!WORK_SLUG.test(slug)) throw new FactoryError("usage", `not a piece of work's slug: ${slug}`, 64);
  return slug;
}

const errCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? "error";

/**
 * The plan in force for `slug`: the last `plan-v<n>: promoted <sha7>` line of
 * `<workspace>/proposals/<slug>/STATUS.md`, and the bytes of `plan-v<n>.md` beside it. Undefined when
 * there is no such line, or no `STATUS.md`. A line naming a plan file that can't be read is
 * `plan-unpromoted` (65); a `slug` `WORK_SLUG` refuses is `usage` (64).
 */
export function approvedPlan(workspace: string, slug: string): ApprovedPlan | undefined {
  const folder = `proposals/${checkedSlug(slug)}`;
  let status: string;
  try {
    status = readFileSync(join(workspace, folder, "STATUS.md"), "utf8");
  } catch (e) {
    if (errCode(e) === "ENOENT") return undefined;
    throw new FactoryError("plan-unpromoted", `can't read ${folder}/STATUS.md (${errCode(e)})`, 65);
  }
  let last: RegExpExecArray | undefined;
  for (const line of status.split("\n")) {
    const m = PROMOTED.exec(line.endsWith("\r") ? line.slice(0, -1) : line);
    if (m) last = m;
  }
  if (last === undefined) return undefined;
  const version = Number(last[1]);
  const promoted = last[2] ?? "";
  const path = `${folder}/plan-v${version}.md`;
  let text: Buffer;
  try {
    text = readFileSync(join(workspace, path));
  } catch (e) {
    const why = `${folder}/STATUS.md says plan-v${version}: promoted ${promoted}, but ${path} can't be read (${errCode(e)})`;
    throw new FactoryError("plan-unpromoted", why, 65);
  }
  return { version, promoted, path, text };
}

/** A blob's bytes, never text, by its id, with `pinnedGit`'s pins: `pinnedGit`'s `read` gives only text. */
function blobBytes(g: PinnedGit, repo: string, oid: string): Buffer {
  const pins = ["-C", repo, "-c", `core.hooksPath=${g.hooks}`, "-c", "core.fsmonitor=false", "--no-optional-locks"];
  const r = spawnSync("git", [...pins, "cat-file", "blob", oid], { env: g.env, maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) {
    const stderr = `${r.stderr?.toString("utf8") ?? ""}${r.error ? `${r.error.message}\n` : ""}`;
    throw gitFailed(`git can't read the blob ${oid.slice(0, 7)}`, { status: r.status, stdout: "", stderr });
  }
  return r.stdout;
}

/** A regular file's entry of `git ls-tree -z --full-tree`: its blob's id. */
const FILE_ENTRY = /^(?:100644|100755) blob ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t/;

/**
 * Why the copy of `slug`'s plan at `rev` (a commit: `work/<slug>`, say) isn't the approved one, as
 * `plan-drift`'s message without its code, or undefined when it is byte for byte the approved copy.
 * The copy is `<rev>:<promote.plan-dir>/<slug>.md`; no such file (or not a regular file) differs.
 * The message names both and the commit that last changed the copy at `rev` (`git log -1
 * --format=%h`), or `none`: `work/unitconv:docs/plans/unitconv.md differs from
 * proposals/unitconv/plan-v2.md (promoted 1f2e3d4); last changed in 7c8d9e0`. Every git call is
 * `ctx.g`'s, each revision after `--end-of-options`; a git failure is `git-failed` (70). A `slug`
 * `WORK_SLUG` refuses is `usage` (64), before any git.
 */
export function driftMessage(ctx: WorkContext, slug: string, plan: ApprovedPlan, rev: string): string | undefined {
  const file = `${ctx.planDir === "" ? "" : `${ctx.planDir}/`}${checkedSlug(slug)}.md`;
  const where = `${rev}:${file}`;
  // Pathspecs read literally: the folder's name is the setting's, never a pathspec's magic.
  const read = (args: string[]) => ctx.g.read(ctx.repo, ["--literal-pathspecs", ...args]);
  const entry = read(["ls-tree", "-z", "--full-tree", "--end-of-options", rev, "--", file]);
  if (entry.status !== 0) throw gitFailed(`git can't list ${rev}`, entry);
  const listed = FILE_ENTRY.exec(entry.stdout);
  const oid = listed !== null && entry.stdout === `${listed[0]}${file}\0` ? listed[1] : undefined;
  if (oid !== undefined && blobBytes(ctx.g, ctx.repo, oid).equals(plan.text)) return undefined;
  const log = read(["log", "-1", "--format=%h", "--end-of-options", rev, "--", file]);
  if (log.status !== 0) throw gitFailed(`git can't read the history of ${where}`, log);
  const changed = log.stdout.trim() === "" ? "none" : log.stdout.trim();
  const how = oid === undefined ? "is missing, against" : "differs from";
  return `${where} ${how} ${plan.path} (promoted ${plan.promoted}); last changed in ${changed}`;
}

/** `plan-drift` (65, S39) with `driftMessage`'s message when the copy at `rev` isn't the approved one. */
export function checkDrift(ctx: WorkContext, slug: string, plan: ApprovedPlan, rev: string): void {
  const message = driftMessage(ctx, slug, plan, rev);
  if (message !== undefined) throw new FactoryError("plan-drift", message, 65);
}
