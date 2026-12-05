import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { Effective } from "../../src/config/resolve.ts";
import { pinnedGit } from "../../src/lib/pinned-git.ts";
import type { PinnedGit } from "../../src/lib/pinned-git.ts";
import { run, runOk } from "../../src/lib/proc.ts";
import type { RoleKind } from "../../src/run/roles.ts";
import { writeAtomic } from "../../src/run/status.ts";
import type { RunRecord } from "../../src/run/status.ts";
import { checkedRun, readOwnCommits, writeOwnCommits } from "../../src/work/records.ts";
import { gitEnv, tempDir, tempHome, tempRepo } from "./tmp.ts";

/*
 * Records as the runner and 0.4.0's `factory-merge` write them, for the bar's tests: a temporary
 * product repo with a work branch, a workspace with `runs/` and `proposals/`, `run.json` files with
 * every field the runner sets (`writeAtomic`, each `checkedRun`-valid), and merges made as
 * `factory-merge` makes them (`--no-ff`, its subject and its `Factory-Merge` trailer).
 */

export interface BarFixture {
  workspace: string;
  repo: string;
  slug: string;
  /** The main branch's name. */
  main: string;
  env: NodeJS.ProcessEnv;
  g: PinnedGit;
  /** The settings the bar reads: `repo`, `main-branch`, `promote.plan-dir` and `promote.design-dir`. */
  c: Effective;
  /** git in the repo, under the test's HOME; its output trimmed. */
  git: (...args: string[]) => string;
  /** On `branch` (made at `from` when given): each file written (or, for `null`, removed) and committed; the new sha. */
  commit: (branch: string, files: Record<string, string | null>, message: string, from?: string) => string;
  /** Writes `proposals/<slug>/STATUS.md`. */
  status: (text: string) => void;
}

/** Roles whose kind isn't `reviewer`, as the plugin's role files say. */
const KINDS: Record<string, RoleKind> = {
  builder: "builder",
  "stand-in-builder": "builder",
  architect: "writer",
  "scenario-writer": "writer",
};

/** A repo with `main` and `work/<slug>` at its first commit, and a workspace beside it. */
export function barFixture(t: TestContext, slug: string, o: { planDir?: string; designDir?: string } = {}): BarFixture {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const workspace = tempDir(t);
  mkdirSync(join(workspace, "runs"));
  mkdirSync(join(workspace, "proposals", slug), { recursive: true });
  const env = gitEnv(home);
  const g = pinnedGit(repo, env);
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env }).stdout.trim();
  git("branch", `work/${slug}`, "main");
  const commit: BarFixture["commit"] = (branch, files, message, from) => {
    git("checkout", "-q", ...(from === undefined ? [branch] : ["-B", branch, from]));
    for (const [path, text] of Object.entries(files)) {
      if (text === null) {
        git("rm", "-q", "--", path);
        continue;
      }
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
      git("add", "--", path);
    }
    git("commit", "-q", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const values = new Map<string, { value: string; source: string }>([
    ["repo", { value: repo, source: "test" }],
    ["main-branch", { value: "main", source: "test" }],
    ["promote.plan-dir", { value: o.planDir ?? "docs/plans", source: "test" }],
    ["promote.design-dir", { value: o.designDir ?? "docs/design", source: "test" }],
  ]);
  const c: Effective = {
    values,
    renamed: [],
    renamedKeys: [],
    ceilings: new Map(),
    layers: { defaults: { source: "defaults", entries: new Map() }, profile: undefined, project: { source: "project", entries: new Map() } },
    workspace,
    home,
    factoriesRoot: join(home, "factories"),
    worktreesRoot: join(home, "worktrees"),
    pluginRoot: join(home, "plugins/software-factory"),
  };
  const status = (text: string): void => writeFileSync(join(workspace, "proposals", slug, "STATUS.md"), text);
  return { workspace, repo, slug, main: "main", env, g, c, git, commit, status };
}

/** A sha no repo of the tests holds, for a record's `base` when the test doesn't care. */
export const NO_SHA = "0123456789abcdef0123456789abcdef01234567";

/**
 * Writes `runs/<id>/run.json` in `workspace` as the runner ends a run: every field it sets, `done`
 * and `DONE` unless `r` says otherwise, through `writeAtomic`, checked by `checkedRun`. A record
 * with a `head` gets an `own-commits` file of that head when it has none (the runner writes it
 * before its fetch). Returns the record written.
 */
export function writeRun(workspace: string, r: Partial<RunRecord> & { id: string; role: string }): RunRecord {
  const kind = r.kind ?? KINDS[r.role] ?? "reviewer";
  const record: RunRecord = {
    clearance: "open",
    kind,
    commits: kind !== "reviewer",
    model: "opus",
    effort: "high",
    engine: "claude",
    timeoutMinutes: 60,
    plugin: "0.5.0",
    base: NO_SHA,
    branch: `factory/${r.id}`,
    clone: `/nonexistent/${r.id}`,
    startedAt: "2026-12-03T10:00:00.000Z",
    pid: 99999,
    state: "done",
    fetched: r.head !== undefined,
    integrity: [],
    workerStatus: "DONE",
    endedAt: "2026-12-03T10:30:00.000Z",
    durationMs: 1_800_000,
    exitCode: 0,
    ...r,
  };
  const dir = join(workspace, "runs", r.id);
  mkdirSync(dir, { recursive: true });
  checkedRun(record, r.id);
  writeAtomic(join(dir, "run.json"), `${JSON.stringify(record, null, 2)}\n`);
  writeAtomic(join(dir, "status"), `${record.state} ${record.role} ${record.pid} -\n`);
  if (record.head !== undefined && readOwnCommits(dir) === undefined) writeOwnCommits(dir, [record.head]);
  return record;
}

/** A run's record as written. */
export function readRun(workspace: string, id: string): RunRecord {
  return checkedRun(JSON.parse(readFileSync(join(workspace, "runs", id, "run.json"), "utf8")), id);
}

/**
 * Run `id` (already written, by `writeRun`) made and merged as 0.4.0 does: a commit of `files` on
 * `factory/<id>` (made at its record's `base` unless the test made it; by default one file of its
 * own), its `own-commits` (every commit from `base` to the head), then
 * `factory-merge`'s merge onto `work/<slug>` (`--no-ff`, `Merge factory/<id> (<milestone> T<task>)
 * into work/<slug>` and a `Factory-Merge` trailer) and the record's `head` and `merged`. Returns
 * the record.
 */
export function mergeRun(f: BarFixture, id: string, files?: Record<string, string | null>): RunRecord {
  const r = readRun(f.workspace, id);
  const made = run("git", ["-C", f.repo, "rev-parse", "--verify", "--quiet", `refs/heads/${r.branch}`], { env: f.env });
  const from = made.status === 0 ? undefined : r.base;
  const head = f.commit(r.branch, files ?? { [`src/${id}.txt`]: `${id}\n` }, `${id}: its work`, from);
  const dir = join(f.workspace, "runs", id);
  rmSync(join(dir, "own-commits"), { force: true });
  writeOwnCommits(dir, f.git("rev-list", head, `^${r.base}`).split("\n"));
  const of = [r.milestone, r.task === undefined ? undefined : /^\d+$/.test(r.task) ? `T${r.task}` : r.task]
    .filter((s) => s !== undefined)
    .join(" ");
  const branch = `work/${f.slug}`;
  f.git("checkout", "-q", branch);
  const subject = `Merge ${r.branch}${of === "" ? "" : ` (${of})`} into ${branch}`;
  const nonce = id.padEnd(32, "0").replace(/[^0-9a-f]/g, "0");
  f.git("merge", "-q", "--no-ff", "--no-edit", "-m", subject, "-m", `Factory-Merge: ${nonce}`, "--end-of-options", head);
  const merged = f.git("rev-parse", "HEAD");
  const next: RunRecord = { ...r, head, fetched: true, merged };
  writeAtomic(join(dir, "run.json"), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
