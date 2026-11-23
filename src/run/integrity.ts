import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { run, runOk } from "../lib/proc.ts";
import { ownerGitEnv } from "./clone.ts";

/*
 * The integrity check (design §10 step 5, narrowed by §15 item 4): the main checkout and the
 * workspace's control files, before the run and after it. The coordinator's own writes (the
 * ledger, briefs, reviews, runs/) are not control files, so they never trip it.
 */

/** The workspace's control files: these names, and everything under these folders. */
const CONTROL_FILES = ["CLAUDE.md", "factory.md", "preferences.md", "factory-changes.md"];
const CONTROL_FOLDERS = ["roles", ".claude"];

export interface Snapshot {
  /** The main checkout's HEAD commit, its symbolic ref ("" when detached), and its porcelain status. */
  head: string;
  symbolicRef: string;
  status: string;
  /** Each control file's sha256, by its path relative to the workspace (`roles/builder.md`). */
  files: Record<string, string>;
}

const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/**
 * Adds `rel` (relative to `workspace`) to `files`, if it exists: a file's sha256, a link's by its
 * target text (never followed), and a folder's entries, each in turn. Anything else counts by its
 * kind, so it still shows when it appears or goes.
 */
function add(workspace: string, rel: string, files: Record<string, string>): void {
  const path = join(workspace, rel);
  let st;
  try {
    st = lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  if (st.isDirectory()) {
    for (const name of readdirSync(path).sort()) add(workspace, join(rel, name), files);
  } else if (st.isSymbolicLink()) {
    files[rel] = `link:${sha256(readlinkSync(path))}`;
  } else if (st.isFile()) {
    files[rel] = sha256(readFileSync(path));
  } else {
    files[rel] = "special";
  }
}

/**
 * The main checkout's HEAD, symbolic ref and porcelain status (git run with `--no-optional-locks`,
 * so reading never rewrites the index), and the sha256 of each of the workspace's control files.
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
  const files: Record<string, string> = {};
  for (const name of [...CONTROL_FILES, ...CONTROL_FOLDERS]) add(workspace, name, files);
  return { head, symbolicRef: symbolic, status, files };
}

/**
 * What changed from `a` to `b`: `main-checkout-changed` once, when the checkout's HEAD, symbolic
 * ref or status differs, then `workspace-changed:<relative path>` for each control file changed,
 * added or removed, in path order.
 */
export function compare(a: Snapshot, b: Snapshot): string[] {
  const out: string[] = [];
  if (a.head !== b.head || a.symbolicRef !== b.symbolicRef || a.status !== b.status) out.push("main-checkout-changed");
  const paths = [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].sort();
  for (const path of paths) if (a.files[path] !== b.files[path]) out.push(`workspace-changed:${path}`);
  return out;
}
