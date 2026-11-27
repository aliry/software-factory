import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistered, useRecordedRepo } from "../config/repo-record.ts";
import { loadConfig, PROJECT_NAME, profileOnlyProblem, remoteList } from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { repoHooks } from "../init/permissions.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { run } from "../lib/proc.ts";
import type { RunResult } from "../lib/proc.ts";
import { ownerGitEnv } from "../run/clone.ts";
import { whyRunMayLive } from "../run/control.ts";
import { withLock } from "../run/lock.ts";
import { readRun, runFolders } from "../run/status.ts";
import type { RunRecord } from "../run/status.ts";
import { checkUpgradeState } from "../upgrade/state.ts";

/*
 * `factory-push`: pushes the main branch, and nothing else, to the one remote `push.remote` names,
 * as the one git command it builds itself, with no force of any kind. An allow rule on `git push`
 * can't hold a push to that one form, since git takes options anywhere and negated (`--force`, a `+`
 * refspec, `--tags`, `--mirror`, `--delete`); a rule on this tool can, since it takes no argument
 * but `--workspace`, and what it pushes is fixed. It pushes only to a remote the owner confirmed
 * private: every URL a push to it goes to is on `push.private-remotes`, which only the owner's
 * profile sets, and, when `gh` is on the PATH, GitHub still says a GitHub one is `PRIVATE`. The
 * remote's URLs are never printed: refusals name the remote only. It decides nothing about the merge
 * gate: when to push is final-and-merge.md's.
 */

export const USAGE = "usage: factory-push [--workspace <dir>]";

export interface PushArgs {
  /** Absolute; the current folder when not given. */
  workspace: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/**
 * `--workspace`, made absolute against `cwd`, and nothing else: a positional or any other option, one
 * git knows included, throws `usage` (exit 64), before anything else runs.
 */
export function parsePushArgs(argv: string[], cwd: string = process.cwd()): PushArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const [extra] = parsed.positionals;
  if (extra !== undefined) throw usage(`unexpected argument: ${extra}`);
  const { workspace } = parsed.values;
  if (workspace === "") throw usage("--workspace is empty");
  return { workspace: resolve(cwd, workspace ?? ".") };
}

function setting(c: Effective, key: string): string {
  const value = c.values.get(key)?.value;
  if (value === undefined || value === "") throw refuse("bad-config", `${key} is not set`);
  return value;
}

/** git in `dir`, its `-C`, with the product repo's hooks folder pinned and no fsmonitor, whatever a config says. */
function git(dir: string, hooks: string, args: string[], env: NodeJS.ProcessEnv): RunResult {
  const pins = ["-c", `core.hooksPath=${hooks}`, "-c", "core.fsmonitor=false"];
  return run("git", ["-C", dir, ...pins, ...args], { env });
}

/** `git-failed` (70), with git's first `error:` or `fatal:` line, else its last line. Never for a read that may hold a URL. */
function gitFailed(what: string, r: RunResult): FactoryError {
  const lines = r.stderr.trim().split("\n");
  const said = lines.find((l) => /^(?:error|fatal): /.test(l)) ?? lines.at(-1) ?? "";
  return new FactoryError("git-failed", `${what}${said === "" ? "" : `: ${said}`}`, 70);
}

/**
 * Refuses `run-live` while any run may still live, as `factory-land` does: a `running` record whose
 * runner isn't shown gone, or a process carrying a run's marker (`whyRunMayLive`). A folder whose
 * record can't be read is passed over: under the runs' lock, which the push holds, every run that
 * starts has its record.
 */
function refuseLiveRuns(workspace: string, project: string): void {
  const runsDir = join(workspace, "runs");
  for (const name of runFolders(runsDir)) {
    let r: RunRecord;
    try {
      r = readRun(join(runsDir, name));
    } catch {
      continue;
    }
    const why = whyRunMayLive(r, project);
    if (why !== undefined) throw refuse("run-live", `${why}: push once no run is live (factory-run --stop stops one)`);
  }
}

/** A GitHub repo's owner and name, as `gh repo view` takes them. */
const GITHUB_OWNER = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const GITHUB_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * For a URL whose host is `github.com` (as `https://`, `ssh://` or `git@github.com:`), its
 * `<owner>/<name>`, or `null` when its path doesn't read as one; `undefined` for a URL off GitHub.
 */
export function githubRepo(url: string): string | null | undefined {
  const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d*)?(\/.*)?$/.exec(url);
  const scp = scheme ? null : /^(?:[^@/:]+@)?([^/:]+):(.*)$/.exec(url);
  const parts = scheme ?? scp;
  if (!parts || (parts[1] ?? "").toLowerCase() !== "github.com") return undefined;
  const path = (parts[2] ?? "").replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "");
  const [owner = "", name = "", ...more] = path.split("/");
  if (more.length > 0 || !GITHUB_OWNER.test(owner) || !GITHUB_NAME.test(name) || name === "." || name === "..") {
    return null;
  }
  return `${owner}/${name}`;
}

/** The first `gh` on the PATH's absolute folders that is an executable file, or undefined. */
function findGh(env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of (env.PATH ?? "").split(":")) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, "gh");
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * Refuses unless every URL a push to `remote` goes to is on `push.private-remotes`, by exact text
 * (`public-remote`), and, when `gh` is on the PATH, unless `gh repo view <owner/name> --json
 * visibility` says `PRIVATE` for each GitHub one (`public-remote` for any other visibility,
 * `visibility-unknown` when gh fails, says nothing it can read, or the URL names no owner and name).
 * The messages name the remote, never a URL.
 */
function refuseUnlessPrivate(remote: string, urls: string[], listed: string[], env: NodeJS.ProcessEnv): void {
  if (!urls.every((u) => listed.includes(u))) {
    const what = `a URL of remote ${remote} isn't on push.private-remotes in the owner's profile`;
    throw refuse("public-remote", `${what}: the owner pushes, or confirms it private and adds it there`);
  }
  // gh is looked up only for a GitHub URL; with none on the PATH, the owner's list alone decides.
  let gh: string | undefined;
  for (const url of urls) {
    const repo = githubRepo(url);
    if (repo === undefined) continue;
    gh ??= findGh(env);
    if (gh === undefined) return;
    const unknown = `GitHub can't say whether remote ${remote} is private`;
    if (repo === null) throw refuse("visibility-unknown", `${unknown}: its URL names no owner and repo`);
    const r = run(gh, ["repo", "view", repo, "--json", "visibility"], { env: { ...env, GH_PROMPT_DISABLED: "1" } });
    if (r.status !== 0) throw refuse("visibility-unknown", `${unknown}: gh repo view failed: the owner pushes`);
    let visibility: unknown;
    try {
      const said: unknown = JSON.parse(r.stdout);
      visibility = typeof said === "object" && said !== null && "visibility" in said ? said.visibility : undefined;
    } catch {
      visibility = undefined;
    }
    if (typeof visibility !== "string" || visibility === "") {
      throw refuse("visibility-unknown", `${unknown}: gh repo view gave no visibility: the owner pushes`);
    }
    if (visibility !== "PRIVATE") {
      const shown = /^[A-Z_]{1,20}$/.test(visibility) ? visibility : "something else";
      throw refuse("public-remote", `GitHub says remote ${remote} is ${shown}, not PRIVATE: the owner pushes`);
    }
  }
}

/** A push git rejected as not a fast-forward of the remote's branch (`non-fast-forward`, or `fetch first`). */
const REJECTED = /^\s*!\s+\[rejected\]\s.*\((?:non-fast-forward|fetch first)\)\s*$/m;

export interface PushOptions {
  /** How long to wait for a held `runs/.lock` (`withLock`'s default when not given). */
  lockWaitMs?: number;
}

/**
 * Pushes the main branch to the remote `push.remote` names, with exactly `git -C <repo> -c
 * core.hooksPath=<hooks> -c core.fsmonitor=false push --no-force-with-lease --no-follow-tags
 * --no-recurse-submodules --end-of-options <remote> refs/heads/<main>:refs/heads/<main>`, where
 * `<hooks>` is the product repo's own hooks folder (`repoHooks`). Returns the line to print. Before
 * any git runs, the workspace must be one `factory-init` made, as `loadConfig` resolved it
 * (`checkRegistered`), at the plugin's migrations (`checkUpgradeState`), and `push.remote` must name
 * a remote; then the repo must be the one it recorded, whose recorded path is the one git is run in
 * (`useRecordedRepo`).
 *
 * Refuses (65) `workspace-unregistered`, `upgrade-pending`, `workspace-newer`, `repo-unrecorded` and
 * `repo-mismatch` as those do; `no-push-remote` when `push.remote` is empty or absent; `bad-config`
 * for a project that isn't a project's name, a `main-branch` that isn't a branch of the repo, or a
 * `push.private-remotes` set anywhere but the owner's profile; `no-such-remote` when the repo has no
 * `remote.<name>.url`; `public-remote` and `visibility-unknown` (`refuseUnlessPrivate`), checking
 * every URL the push goes to: each `remote.<name>.pushurl`, else each `remote.<name>.url`. Then,
 * holding the runs' lock (`lock-busy`, 75, when it stays held), in this order: `run-live`;
 * `not-on-main` when the main checkout isn't on the main branch; `checkout-dirty` when it has
 * anything uncommitted, untracked files included. A refusal pushes nothing, and every read in the
 * main checkout runs with `--no-optional-locks`. A push the remote rejects as not a fast-forward is
 * `push-rejected` (65): resolving it would take a force-push or a merge the owner didn't see. Any
 * other git failure is `git-failed` (70); the push's own output, which names the URL, is never shown.
 */
export function push(args: PushArgs, env: NodeJS.ProcessEnv = process.env, o: PushOptions = {}): string {
  const l = layout(env);
  const loaded = loadConfig(args.workspace, l);
  checkRegistered(loaded.workspace, l);
  // It sends the repo away: never from a workspace that needs an upgrade or is newer than this plugin.
  checkUpgradeState(loaded.workspace, l.pluginRoot);
  const project = setting(loaded, "project");
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `not a project name: ${project}`);
  const main = setting(loaded, "main-branch");
  const remote = loaded.values.get("push.remote")?.value ?? "";
  if (remote === "") throw refuse("no-push-remote", "push.remote is not set: every push goes to the owner");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) throw refuse("bad-config", `not a remote's name: ${remote}`);
  // The owner's own list, from their profile alone; a line elsewhere is named by its layer, never its URLs.
  const privateRemotes = loaded.values.get("push.private-remotes");
  if (privateRemotes !== undefined && profileOnlyProblem(loaded, "push.private-remotes") !== undefined) {
    const why = "is honoured only from the owner's profile, ~/.config/software-factory/profile.md: the owner adds it there";
    throw refuse("bad-config", `remotes-outside-profile: push.private-remotes (${privateRemotes.source}) ${why}`);
  }
  const listed = remoteList(privateRemotes?.value ?? "");
  // From here on, the recorded repo's path, never factory.md's string.
  const { c, repo } = useRecordedRepo(loaded, setting(loaded, "repo"), env);
  const gitEnv = ownerGitEnv(env);
  const hooks = repoHooks(repo, env);
  const read = (gitArgs: string[]): RunResult => git(repo, hooks, ["--no-optional-locks", ...gitArgs], gitEnv);
  const mainRef = `refs/heads/${main}`;
  const hasMain = read(["show-ref", "--verify", "--quiet", mainRef]);
  if (hasMain.status === 1) throw refuse("bad-config", `main-branch ${main} is not a branch of the repo`);
  if (hasMain.status !== 0) throw gitFailed("git can't read the main branch", hasMain);
  // The remote's URLs, from the repo's config only: never printed, never factory.md's.
  const configured = (key: string): string[] => {
    const r = read(["config", "--get-all", `remote.${remote}.${key}`]);
    if (r.status === 1) return [];
    if (r.status !== 0) throw new FactoryError("git-failed", `git can't read remote ${remote}'s config`, 70);
    return r.stdout.split("\n").filter((u) => u !== "");
  };
  const urls = configured("url");
  if (urls.length === 0) {
    throw refuse("no-such-remote", `the repo has no remote ${remote}: the owner adds it, or push.remote names another`);
  }
  const pushUrls = configured("pushurl");
  refuseUnlessPrivate(remote, pushUrls.length > 0 ? pushUrls : urls, listed, env);

  return withLock(
    join(c.workspace, "runs"),
    () => {
      refuseLiveRuns(c.workspace, project);
      const head = read(["symbolic-ref", "--quiet", "HEAD"]);
      if (head.status !== 0 && head.status !== 1) throw gitFailed("git can't read the main checkout's HEAD", head);
      if (head.status === 1 || head.stdout.trim() !== mainRef) {
        throw refuse("not-on-main", `the main checkout at ${repo} isn't on ${main}: the owner switches it back`);
      }
      const status = read(["status", "--porcelain", "--untracked-files=normal"]);
      if (status.status !== 0) throw gitFailed("git status failed in the main checkout", status);
      if (status.stdout !== "") {
        const why = "has uncommitted changes: the owner commits or removes them";
        throw refuse("checkout-dirty", `the main checkout at ${repo} ${why}`);
      }
      const tip = read(["rev-parse", "--verify", "--end-of-options", `${mainRef}^{commit}`]);
      if (tip.status !== 0) throw gitFailed(`git can't read ${main}`, tip);

      const flags = ["--no-force-with-lease", "--no-follow-tags", "--no-recurse-submodules"];
      const refspec = `${mainRef}:${mainRef}`;
      // No prompt for credentials: a push that needs one fails, and the owner pushes.
      const pushEnv = { ...gitEnv, GIT_TERMINAL_PROMPT: "0" };
      const pushed = git(repo, hooks, ["push", ...flags, "--end-of-options", remote, refspec], pushEnv);
      if (pushed.status !== 0 && REJECTED.test(pushed.stderr)) {
        throw refuse(
          "push-rejected",
          `remote ${remote}'s ${main} has commits ${main} doesn't hold: the owner resolves it, since that takes a force-push or a merge`,
        );
      }
      if (pushed.status !== 0) {
        const how = pushed.status === null ? "did not start or was killed" : `exited ${pushed.status}`;
        throw new FactoryError("git-failed", `git push to remote ${remote} ${how}: the owner pushes, to see why`, 70);
      }
      return `${main} pushed to ${remote}: ${tip.stdout.trim().slice(0, 7)}`;
    },
    o.lockWaitMs,
  );
}

/** Exits 0 once pushed; 64 on a usage error, 65 on a refusal, 70 on a git failure, 75 on a held lock. */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): number {
  let args: PushArgs;
  try {
    args = parsePushArgs(argv, cwd);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-push: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    process.stdout.write(`${push(args, env)}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-push: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
