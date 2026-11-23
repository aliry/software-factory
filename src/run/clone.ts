import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { runOk } from "../lib/proc.ts";

/*
 * A worker's clone (R3): its own `.git`, objects shared with the product repo through
 * alternates, one branch at the base, and no remote. Once a worker has run in it, its config and
 * hooks are the worker's, so the runner never again runs git there outside the sandbox: the
 * branch leaves as a bundle made under the sandbox, and the clone is removed with plain file
 * operations. Nothing the worker made is followed through a symlink.
 */

const INPUT = ".factory-input";
const OUTPUT = ".factory-output";

/** `lstat`, or undefined when nothing is there. */
function lstatOrNone(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/** Makes the clone at `dir`, which must not exist yet, on `branch` at `base` (a commit in `repo`). */
export function createClone(o: {
  repo: string;
  dir: string;
  branch: string;
  base: string;
  env?: NodeJS.ProcessEnv;
}): void {
  // A folder already there could hold a previous worker's hooks, which `checkout` would run.
  if (lstatOrNone(o.dir)) throw new FactoryError("clone-exists", `the clone's folder already exists: ${o.dir}`, 65);
  const git = (...args: string[]): void => {
    runOk("git", args, { env: o.env });
  };
  git("init", "-q", o.dir);
  const dir = realpathSync(o.dir);
  const gitDir = join(dir, ".git");
  mkdirSync(join(gitDir, "objects/info"), { recursive: true });
  writeFileSync(join(gitDir, "objects/info/alternates"), `${realpathSync(join(o.repo, ".git/objects"))}\n`);
  git("-C", dir, "update-ref", `refs/heads/${o.branch}`, o.base);
  git("-C", dir, "checkout", "-q", o.branch);
  const config: [string, string][] = [
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
    // An empty value resets the list, so no helper from the owner's config is asked.
    ["credential.helper", ""],
    ["push.default", "nothing"],
    ["core.hooksPath", join(gitDir, "hooks")],
  ];
  for (const [key, value] of config) git("-C", dir, "config", "--local", key, value);
  mkdirSync(join(gitDir, "hooks"), { recursive: true });
  writeFileSync(join(gitDir, "hooks/pre-push"), '#!/bin/sh\necho "pushing is not allowed here" >&2\nexit 1\n');
  chmodSync(join(gitDir, "hooks/pre-push"), 0o755);
  const exclude = join(gitDir, "info/exclude");
  mkdirSync(join(gitDir, "info"), { recursive: true });
  const before = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  appendFileSync(exclude, `${before === "" || before.endsWith("\n") ? "" : "\n"}${INPUT}/\n${OUTPUT}/\n`);
}

/** Writes `.factory-input/role.md` and `brief.md`, and copies each input there by its basename. */
export function stageInputs(clone: string, rolePrompt: string, brief: string, inputs: string[]): void {
  const names = new Set(["role.md", "brief.md"]);
  for (const input of inputs) {
    if (!existsSync(input)) throw new FactoryError("missing-input", `no such input: ${input}`, 65);
    const name = basename(input);
    if (names.has(name)) throw new FactoryError("input-collision", `two inputs would both be ${INPUT}/${name}`, 65);
    names.add(name);
  }
  const dir = join(clone, INPUT);
  // The folder is never tracked; one the base commit brought (a symlink, say) is refused, not written through.
  if (lstatOrNone(dir)) throw new FactoryError("input-folder-exists", `${INPUT} already exists in the clone`, 65);
  mkdirSync(dir);
  writeFileSync(join(dir, "role.md"), rolePrompt);
  writeFileSync(join(dir, "brief.md"), brief);
  for (const input of inputs) cpSync(input, join(dir, basename(input)), { recursive: true, dereference: true });
}

/** Moves a regular file the worker made; anything else (a symlink, a hard link, a device) stays behind. */
function moveFile(from: string, to: string, st: Stats): void {
  if (!st.isFile() || st.nlink !== 1) return;
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    copyFileSync(from, to);
    unlinkSync(from);
  }
}

/** Moves the regular files under `from` to the same places under `to`, making folders as needed. */
function moveTree(from: string, to: string, skip: Set<string> = new Set()): void {
  for (const name of readdirSync(from)) {
    if (skip.has(name)) continue;
    const src = join(from, name);
    const st = lstatSync(src);
    if (st.isDirectory()) moveTree(src, join(to, name));
    else moveFile(src, join(to, name), st);
  }
}

/** Moves `.factory-output/report.md` to `runDir/report.md`, and everything else to `runDir/output/`. */
export function collectOutputs(clone: string, runDir: string): void {
  const out = join(clone, OUTPUT);
  if (!lstatOrNone(out)?.isDirectory()) return;
  const report = join(out, "report.md");
  const st = lstatOrNone(report);
  if (st) moveFile(report, join(runDir, "report.md"), st);
  moveTree(out, join(runDir, "output"), new Set(["report.md"]));
}

/**
 * Brings the clone's `branch` into `repo` through a bundle at `bundlePath`. Every git command in
 * the clone runs under `sandboxPrefix`; the fetch into the repo reads only the bundle, and takes
 * no tags from it. Returns the branch's head in the repo, or null (and makes no ref) when the
 * branch has no commits beyond `base`.
 */
export function bringBranchBack(o: {
  repo: string;
  clone: string;
  branch: string;
  base: string;
  sandboxPrefix: string[];
  env: NodeJS.ProcessEnv;
  bundlePath: string;
}): { head: string } | null {
  const ref = `refs/heads/${o.branch}`;
  const git = (argv: string[]): string => runOk(argv[0]!, argv.slice(1), { env: o.env }).stdout.trim();
  const inClone = (...args: string[]): string => git([...o.sandboxPrefix, "git", "-C", o.clone, ...args]);
  const inRepo = (...args: string[]): string => git(["git", "-C", o.repo, ...args]);
  if (!(Number(inClone("rev-list", "--count", `${o.base}..${ref}`)) > 0)) return null;
  inClone("bundle", "create", o.bundlePath, ref, `^${o.base}`);
  // A tag in the bundle would otherwise be fetched along with the branch (git follows tags).
  inRepo("fetch", "-q", "--no-tags", o.bundlePath, `${ref}:${ref}`);
  return { head: inRepo("rev-parse", "--verify", `${ref}^{commit}`) };
}

/** Makes every folder under `path` writable by its owner (a worker may leave some read-only), following no symlink. */
function makeWritable(path: string): void {
  if (!lstatOrNone(path)?.isDirectory()) return;
  chmodSync(path, 0o700);
  for (const name of readdirSync(path)) makeWritable(join(path, name));
}

/** Removes the clone and its temp folder. Removing what is already gone is fine. */
export function removeClone(dir: string, tmp: string): void {
  for (const path of [dir, tmp]) {
    if (!isAbsolute(path)) throw new FactoryError("bad-path", `not an absolute path: ${path}`);
  }
  for (const path of [dir, tmp]) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      makeWritable(path);
      rmSync(path, { recursive: true, force: true });
    }
  }
}
