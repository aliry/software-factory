import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { run, runOk } from "../lib/proc.ts";
import { ownerGitEnv } from "./clone.ts";
import { WORKER_INSTRUCTION_FILES, WORKER_INSTRUCTION_FOLDERS, WORKER_PLUGIN_STATE } from "../engines/claude.ts";

/*
 * The integrity check (design §10 step 5, narrowed by §15 item 4): the main checkout and the
 * workspace's control files, before the run and after it. The coordinator's own writes (the
 * ledger, briefs, reviews, runs/) are not control files, so they never trip it; nor do the files
 * the coordinator writes during runs (`preferences.md`, `factory-changes.md`), nor the format of
 * `.claude/settings.local.json`. The main checkout's working tree is never
 * hashed: the sandbox keeps workers out of it, and the owner's own edits there are theirs, as are
 * its HEAD, branch and status, which only mark the run's record (`mainCheckoutChanged`, spec 7.1).
 * Its git config and hooks are hashed, since a change there would run code on the owner's next git
 * command.
 * The instruction files of the workers' Claude folder are checked too: the sandbox makes them
 * read-only to workers, and this catches any write path it misses.
 */

/** The workspace's control files: these files, and everything under these folders. */
const CONTROL = ["CLAUDE.md", "CLAUDE.local.md", "factory.md", ".mcp.json", "roles", ".claude"];
/**
 * Claude Code writes `.claude/settings.local.json` when the owner approves a permission during a
 * run, possibly reformatting it, so it counts by its parsed content (`settingsEntry`).
 */
const LOCAL_SETTINGS = ".claude/settings.local.json";

export interface Snapshot {
  /** The main checkout's HEAD commit, its symbolic ref ("" when detached), and its porcelain status. */
  head: string;
  symbolicRef: string;
  status: string;
  /**
   * The main checkout's git config and hooks: `.git/config`, `.git/config.worktree` and
   * `.git/hooks/…` (of the common git folder), and, when `core.hooksPath` points elsewhere,
   * `core.hooksPath/…`.
   */
  git: Record<string, string>;
  /** Each control file's entry, by its path relative to the workspace (`roles/builder.md`). */
  files: Record<string, string>;
  /**
   * Each instruction file's entry in the workers' Claude folder (`WORKER_INSTRUCTION_FILES` and
   * `_FOLDERS`, less Claude Code's own `plugins/store`), by its path relative to the folder.
   */
  workerConfig: Record<string, string>;
  /** True when the workers' folder held more entries than the walk's cap: the check fails closed. */
  workerConfigCapped: boolean;
}

const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/** One walk: where it reads, the key (and name in messages) of each path, and what it found. */
interface Walk {
  root: string;
  key: (rel: string) => string;
  out: Record<string, string>;
  seen: Set<string>;
  /** A path (relative to the root) never looked at, nor anything under it. */
  skip?: (rel: string) => boolean;
  /** Any link the walk meets is refused, with this code and message (after the entry's key), exit 65. */
  noLinks?: { code: string; why: string };
  /** At most this many entries are added; past it, `capped` is set and the walk stops. */
  limit?: number;
  capped?: boolean;
  /** How many entries the walk has taken on so far. */
  count?: number;
}

function unreadable(name: string, e: unknown): FactoryError {
  const code = (e as NodeJS.ErrnoException).code ?? "error";
  const why = `${name} can't be read (${code}): the integrity check needs it`;
  return new FactoryError("control-file-unreadable", why, 65);
}

/**
 * Adds `rel` (under the walk's root) to its `out`, if it exists, and what is under it. A file
 * counts by its mode and sha256, a folder by its mode, and anything else by its kind. A link
 * counts by its target text, and also by what it resolves to: a file's mode and bytes, or a
 * folder's entries, walked under the link's own path. A folder already walked (by its real path)
 * isn't walked again, so a loop of links ends. Anything that can't be read throws
 * `control-file-unreadable` (65), naming it by its key.
 */
function add(w: Walk, rel: string): void {
  if (w.skip?.(rel) || w.capped) return;
  const path = join(w.root, rel);
  const key = w.key(rel);
  let st: Stats;
  try {
    st = lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw unreadable(key, e);
  }
  if (w.limit !== undefined) {
    w.count = (w.count ?? 0) + 1;
    if (w.count > w.limit) {
      w.capped = true;
      return;
    }
  }
  try {
    if (key === LOCAL_SETTINGS && st.isFile()) {
      w.out[key] = localSettings(path);
      return;
    }
    if (st.isSymbolicLink()) {
      if (w.noLinks) throw new FactoryError(w.noLinks.code, `${key} ${w.noLinks.why}`, 65);
      const link = `link:${sha256(readlinkSync(path))}`;
      let target: Stats;
      try {
        target = statSync(path);
      } catch {
        w.out[key] = `${link}:dangling`;
        return;
      }
      w.out[key] = `${link}:${target.isDirectory() ? folder(w, rel, target) : entry(path, target)}`;
      return;
    }
    w.out[key] = st.isDirectory() ? folder(w, rel, st) : entry(path, st);
  } catch (e) {
    throw e instanceof FactoryError ? e : unreadable(key, e);
  }
}

/**
 * `settings.local.json`'s entry: its whole parsed content, with the keys of every object sorted,
 * so formatting and key order don't count and every key does (no list to fall behind Claude
 * Code's). A file that won't parse counts by its bytes.
 */
function localSettings(path: string): string {
  const text = readFileSync(path, "utf8");
  try {
    return settingsEntry(JSON.parse(text));
  } catch {
    return `settings-unparsed:${sha256(text)}`;
  }
}

/** The entry of parsed settings `v`: its canonical JSON's sha256. An absent file counts as `{}`. */
function settingsEntry(v: unknown): string {
  return `settings:${sha256(JSON.stringify(sortedKeys(v)))}`;
}

/** `v` with the keys of every object in it sorted. */
function sortedKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortedKeys);
  if (typeof v !== "object" || v === null) return v;
  const o = v as Record<string, unknown>;
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortedKeys(o[k])]));
}

/** A file's entry, by its mode and sha256; anything else that isn't a folder, by its kind and mode. */
function entry(path: string, st: Stats): string {
  const mode = (st.mode & 0o7777).toString(8);
  return st.isFile() ? `file:${mode}:${sha256(readFileSync(path))}` : `special:${mode}`;
}

/** A folder's entry (its mode), with its entries added, unless its real path was walked already. */
function folder(w: Walk, rel: string, st: Stats): string {
  const real = realpathSync(join(w.root, rel));
  if (w.seen.has(real)) return "loop";
  w.seen.add(real);
  for (const name of readdirSync(join(w.root, rel)).sort()) add(w, join(rel, name));
  return `dir:${(st.mode & 0o7777).toString(8)}`;
}

/** The entries of `names` under `root`, and of everything under them, keyed by `key`. */
function entries(
  root: string,
  names: string[],
  key: (rel: string) => string = (rel) => rel,
  rules: Pick<Walk, "skip" | "noLinks" | "limit"> = {},
): Record<string, string> {
  return walk(root, names, key, rules).out;
}

/** The walk of `names` under `root` (`entries`), with whether it stopped at its cap. */
function walk(
  root: string,
  names: string[],
  key: (rel: string) => string,
  rules: Pick<Walk, "skip" | "noLinks" | "limit">,
): Walk {
  const w: Walk = { root, key, out: {}, seen: new Set(), ...rules };
  for (const name of names) add(w, name);
  return w;
}

/**
 * The main checkout's git config and hooks (`Snapshot.git`): the common git folder's `config`
 * and `hooks`, the checkout's own `config.worktree`, and the folder `core.hooksPath` names, when
 * it is another (git's `--git-path hooks` resolves it, from any config level).
 */
function gitEntries(repo: string, git: (...args: string[]) => string): Record<string, string> {
  const common = resolve(repo, git("rev-parse", "--git-common-dir").trim());
  const own = git("rev-parse", "--absolute-git-dir").trim();
  const hooks = resolve(repo, git("rev-parse", "--git-path", "hooks").trim());
  const dotGit = (rel: string): string => `.git/${rel}`;
  const out = { ...entries(common, ["config", "hooks"], dotGit), ...entries(own, ["config.worktree"], dotGit) };
  if (hooks !== join(common, "hooks")) {
    const named = (rel: string): string => `core.hooksPath${rel.slice(basename(hooks).length)}`;
    Object.assign(out, entries(dirname(hooks), [basename(hooks)], named));
  }
  return out;
}

/** Where the workers' Claude folder is. `limit` caps the walk (`WORKER_CONFIG_LIMIT` by default). */
export interface WorkersFolder {
  dir: string;
  limit?: number;
}

/**
 * The most entries the walk of the workers' instruction files takes on. Past it, a run is refused
 * before start (`workers-config-too-large`), and after one the check fails closed.
 */
export const WORKER_CONFIG_LIMIT = 20_000;

/**
 * The entries of the workers' Claude folder's instruction files, and whether the walk stopped at
 * its cap (`Snapshot.workerConfig`, `.workerConfigCapped`); none when it has none. Claude Code's
 * own `plugins/store`, which workers write, is never walked, so filling it can't slow the check.
 * No link is allowed among them, at any depth, dangling or not (`workers-config-link`, 65):
 * Claude Code makes none there, and one could lead a later worker's Claude Code to what a worker
 * wrote. So no link target is ever resolved.
 */
function workerConfigEntries(w: WorkersFolder | undefined): { out: Record<string, string>; capped: boolean } {
  if (w === undefined) return { out: {}, capped: false };
  const noLinks = {
    code: "workers-config-link",
    why: "in the workers' Claude folder is a link, and its instruction files hold none: make it a file of its own",
  };
  const skip = (rel: string): boolean => rel === WORKER_PLUGIN_STATE;
  const names = [...WORKER_INSTRUCTION_FILES, ...WORKER_INSTRUCTION_FOLDERS];
  const done = walk(w.dir, names, (rel) => rel, { skip, noLinks, limit: w.limit ?? WORKER_CONFIG_LIMIT });
  return { out: done.out, capped: done.capped === true };
}

/**
 * The main checkout's HEAD, symbolic ref and porcelain status (git run with `--no-optional-locks`,
 * so reading never rewrites the index), its git config and hooks (`gitEntries`), the entries
 * of the workspace's control files, and those of the instruction files of the workers' Claude
 * folder, `workers`, when given (`workerConfigEntries`). Throws `control-file-unreadable` (65) for one it can't read.
 */
export function snapshot(
  repo: string,
  workspace: string,
  env: NodeJS.ProcessEnv = process.env,
  workers?: WorkersFolder,
): Snapshot {
  const gitEnv = ownerGitEnv(env);
  const git = (...args: string[]): string =>
    runOk("git", ["--no-optional-locks", "-C", repo, ...args], { env: gitEnv }).stdout;
  const head = git("rev-parse", "--verify", "HEAD").trim();
  // symbolic-ref -q exits 1, saying nothing, on a detached HEAD.
  const ref = run("git", ["--no-optional-locks", "-C", repo, "symbolic-ref", "-q", "HEAD"], { env: gitEnv });
  if (ref.status !== 0 && ref.status !== 1) {
    const how = `git symbolic-ref HEAD failed in the main checkout (${String(ref.status)})`;
    throw new FactoryError("command-failed", how);
  }
  const symbolic = ref.status === 0 ? ref.stdout.trim() : "";
  const status = git("status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none");
  const files = entries(workspace, CONTROL);
  // An absent settings.local.json counts as an empty one: Claude Code making it empty changes nothing.
  files[LOCAL_SETTINGS] ??= settingsEntry({});
  const { out: workerConfig, capped: workerConfigCapped } = workerConfigEntries(workers);
  return { head, symbolicRef: symbolic, status, git: gitEntries(repo, git), files, workerConfig, workerConfigCapped };
}

/**
 * True when the main checkout's HEAD, symbolic ref or status differs from `a` to `b`: the owner's
 * own work there, which the run records (`mainCheckout: "changed"`) and never fails on (spec 7.1).
 */
export function mainCheckoutChanged(a: Snapshot, b: Snapshot): boolean {
  return a.head !== b.head || a.symbolicRef !== b.symbolicRef || a.status !== b.status;
}

/**
 * What changed from `a` to `b` that fails the run: `main-checkout-changed:<key>` for each change
 * in the main checkout's git config or hooks (`.git/config`, `.git/hooks/pre-commit`,
 * `core.hooksPath/pre-commit`), never its HEAD, branch or status (`mainCheckoutChanged`); then
 * `workspace-changed:<relative path>` for each control file changed, added or removed; then
 * `workers-config-changed:<relative path>` for each instruction file of the workers' Claude
 * folder changed, added or removed, or instead `workers-config-unchecked` alone when either walk of
 * it stopped at its cap. Each group is in path order.
 */
export function compare(a: Snapshot, b: Snapshot): string[] {
  const out: string[] = [];
  const changed = (x: Record<string, string>, y: Record<string, string>): string[] =>
    [...new Set([...Object.keys(x), ...Object.keys(y)])].sort().filter((path) => x[path] !== y[path]);
  for (const path of changed(a.git, b.git)) out.push(`main-checkout-changed:${path}`);
  for (const path of changed(a.files, b.files)) out.push(`workspace-changed:${path}`);
  if (a.workerConfigCapped || b.workerConfigCapped) out.push("workers-config-unchecked");
  else for (const path of changed(a.workerConfig, b.workerConfig)) out.push(`workers-config-changed:${path}`);
  return out;
}
