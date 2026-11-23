import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { run, runOk } from "../lib/proc.ts";
import { ownerGitEnv } from "./clone.ts";

/*
 * The integrity check (design §10 step 5, narrowed by §15 item 4): the main checkout and the
 * workspace's control files, before the run and after it. The coordinator's own writes (the
 * ledger, briefs, reviews, runs/) are not control files, so they never trip it; nor do the files
 * the coordinator or Claude Code write during runs (`preferences.md`, `factory-changes.md`,
 * `.claude/settings.local.json`). The main checkout's working tree is never hashed: the sandbox
 * keeps workers out of it, and the owner's own edits there are theirs. Its `.git/config` and
 * `.git/hooks` are, since a change there would run code on the owner's next git command.
 */

/** The workspace's control files: these files, and everything under these folders. */
const CONTROL = ["CLAUDE.md", "CLAUDE.local.md", "factory.md", ".mcp.json", "roles", ".claude"];
/** What the coordinator and Claude Code write in the control folders during runs. */
const NOT_CONTROL: ReadonlySet<string> = new Set([".claude/settings.local.json"]);

export interface Snapshot {
  /** The main checkout's HEAD commit, its symbolic ref ("" when detached), and its porcelain status. */
  head: string;
  symbolicRef: string;
  status: string;
  /** The main checkout's `.git/config` and everything under `.git/hooks`, by `.git/<path>`. */
  git: Record<string, string>;
  /** Each control file's entry, by its path relative to the workspace (`roles/builder.md`). */
  files: Record<string, string>;
}

const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

function unreadable(rel: string, e: unknown): FactoryError {
  const code = (e as NodeJS.ErrnoException).code ?? "error";
  const why = `${rel} can't be read (${code}): the integrity check needs it`;
  return new FactoryError("control-file-unreadable", why, 65);
}

/**
 * Adds `rel` (under `root`) to `out`, if it exists, and what is under it. A file counts by its
 * mode and sha256, a folder by its mode, and anything else by its kind. A link counts by its
 * target text, and also by what it resolves to: a file's mode and bytes, or a folder's entries,
 * walked under the link's own path. A folder already walked (by its real path) isn't walked
 * again, so a loop of links ends. Anything that can't be read throws `control-file-unreadable` (65).
 */
function add(root: string, rel: string, out: Record<string, string>, seen: Set<string>): void {
  if (NOT_CONTROL.has(rel)) return;
  const path = join(root, rel);
  let st: Stats;
  try {
    st = lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw unreadable(rel, e);
  }
  try {
    if (st.isSymbolicLink()) {
      const link = `link:${sha256(readlinkSync(path))}`;
      let target: Stats;
      try {
        target = statSync(path);
      } catch {
        out[rel] = `${link}:dangling`;
        return;
      }
      if (target.isDirectory()) {
        out[rel] = `${link}:${folder(root, rel, target, out, seen)}`;
      } else {
        out[rel] = `${link}:${entry(path, target)}`;
      }
      return;
    }
    out[rel] = st.isDirectory() ? folder(root, rel, st, out, seen) : entry(path, st);
  } catch (e) {
    throw e instanceof FactoryError ? e : unreadable(rel, e);
  }
}

/** A file's entry, by its mode and sha256; anything else that isn't a folder, by its kind and mode. */
function entry(path: string, st: Stats): string {
  const mode = (st.mode & 0o7777).toString(8);
  return st.isFile() ? `file:${mode}:${sha256(readFileSync(path))}` : `special:${mode}`;
}

/** A folder's entry (its mode), with its entries added to `out`, unless its real path was walked already. */
function folder(root: string, rel: string, st: Stats, out: Record<string, string>, seen: Set<string>): string {
  const real = realpathSync(join(root, rel));
  if (seen.has(real)) return "loop";
  seen.add(real);
  for (const name of readdirSync(join(root, rel)).sort()) add(root, join(rel, name), out, seen);
  return `dir:${(st.mode & 0o7777).toString(8)}`;
}

/** The entries of `names` under `root`, and of everything under them. */
function entries(root: string, names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const name of names) add(root, name, out, seen);
  return out;
}

/**
 * The main checkout's HEAD, symbolic ref and porcelain status (git run with `--no-optional-locks`,
 * so reading never rewrites the index), its `.git/config` and `.git/hooks`, and the entries of
 * the workspace's control files. Throws `control-file-unreadable` (65) for one it can't read.
 */
export function snapshot(repo: string, workspace: string, env: NodeJS.ProcessEnv = process.env): Snapshot {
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
  const gitDir = git("rev-parse", "--absolute-git-dir").trim();
  const inGit = entries(gitDir, ["config", "hooks"]);
  const gitFiles = Object.fromEntries(Object.entries(inGit).map(([rel, value]) => [`.git/${rel}`, value]));
  return { head, symbolicRef: symbolic, status, git: gitFiles, files: entries(workspace, CONTROL) };
}

/**
 * What changed from `a` to `b`: `main-checkout-changed` once, when the checkout's HEAD, symbolic
 * ref or status differs; `main-checkout-changed:.git/<path>` for each change under `.git/config`
 * or `.git/hooks`; then `workspace-changed:<relative path>` for each control file changed, added
 * or removed. Each group is in path order.
 */
export function compare(a: Snapshot, b: Snapshot): string[] {
  const out: string[] = [];
  if (a.head !== b.head || a.symbolicRef !== b.symbolicRef || a.status !== b.status) out.push("main-checkout-changed");
  const changed = (x: Record<string, string>, y: Record<string, string>): string[] =>
    [...new Set([...Object.keys(x), ...Object.keys(y)])].sort().filter((path) => x[path] !== y[path]);
  for (const path of changed(a.git, b.git)) out.push(`main-checkout-changed:${path}`);
  for (const path of changed(a.files, b.files)) out.push(`workspace-changed:${path}`);
  return out;
}
