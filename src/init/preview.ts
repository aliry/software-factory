import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { runOk } from "../lib/proc.ts";
import { ownerGitEnv } from "../run/clone.ts";

/** A file over this size is `large` (R33: 5 MiB). */
export const LARGE_BYTES = 5 * 1024 * 1024;

/** What a first `git add -A` of a folder would commit, by name and size, and what of it is flagged (spec 4.2, R33). */
export interface Preview {
  /** The files, `/`-joined and relative to the folder, as git names them; nested repos are in `nested`. */
  paths: string[];
  /** The files' total size, from lstat. */
  bytes: number;
  /** Files whose name matches a secret pattern. */
  secrets: string[];
  /** Each build folder at its top-most place, as `<folder>/`, and each `.DS_Store` file. */
  builds: string[];
  /** Files over `LARGE_BYTES` that aren't under a build folder. */
  large: { path: string; bytes: number }[];
  /** Folders holding a git repo of their own, as `<folder>/`. */
  nested: string[];
  /** Whether the folder has a top-level `.gitignore`. */
  gitignore: boolean;
  /** The suggested `.gitignore` lines, covering what was flagged. */
  suggested: string[];
}

/** The example forms of `.env`, which aren't secrets; the suggestion keeps them when it ignores `.env.*`. */
const ENV_EXAMPLES = [".env.example", ".env.sample", ".env.template"];
/** R33's secret patterns, in its order, each matched against a file's name, ignoring case. */
const SECRET_PATTERNS: { line: string; test: (name: string) => boolean }[] = [
  { line: ".env", test: (n) => n === ".env" },
  { line: ".env.*", test: (n) => n.startsWith(".env.") && !ENV_EXAMPLES.includes(n) },
  ...[".pem", ".key", ".p12", ".pfx"].map((ext) => ({ line: `*${ext}`, test: (n: string) => n.endsWith(ext) })),
  ...["id_rsa", "id_ed25519", "credentials"].map((s) => ({ line: `${s}*`, test: (n: string) => n.startsWith(s) })),
  { line: "secrets.*", test: (n) => n.startsWith("secrets.") },
  { line: ".npmrc", test: (n) => n === ".npmrc" },
  { line: ".netrc", test: (n) => n === ".netrc" },
];
/** R33's build folders, in its order. */
const BUILD_FOLDERS = ["node_modules", "dist", "build", "target", ".venv", "__pycache__"];
const DS_STORE = ".ds_store";

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/**
 * Where `dir` stands to git: in a work tree, at `top`; in git's own folders (`git-dir`: a bare
 * repo, or a repo's `.git` or a folder in it), where `--show-toplevel` fails just as outside any
 * repo; in no repo (`none`); or `refused`, with git's first line, when git fails for another
 * reason: a repo it won't read for its owner (`safe.directory`), a `.git` file that points
 * nowhere, or no git at all. Only git's own "not a git repository (or any …)" is `none`, read in
 * the C locale so its words are git's English ones.
 */
export type GitPlace =
  | { kind: "work-tree"; top: string }
  | { kind: "git-dir" }
  | { kind: "none" }
  | { kind: "refused"; message: string };

const NOT_A_REPO = /^fatal: not a git repository \(or any (?:of the parent directories|parent up to mount point [^)]*)\)/m;

export function gitPlace(dir: string, gitEnv: NodeJS.ProcessEnv): GitPlace {
  const run = (args: string[]): { status: number | null; out: string; err: string } => {
    const r = spawnSync("git", ["--no-optional-locks", "-C", dir, ...args], {
      env: { ...gitEnv, LC_ALL: "C" },
      encoding: "utf8",
    });
    return { status: r.error ? null : r.status, out: (r.stdout ?? "").trim(), err: r.error ? r.error.message : (r.stderr ?? "") };
  };
  const top = run(["rev-parse", "--show-toplevel"]);
  if (top.status === 0) return { kind: "work-tree", top: top.out };
  if (run(["rev-parse", "--git-dir"]).status === 0) return { kind: "git-dir" };
  if (top.status !== null && NOT_A_REPO.test(top.err)) return { kind: "none" };
  const first = top.err.split("\n").find((line) => line.trim() !== "") ?? `exit ${top.status ?? "?"}`;
  return { kind: "refused", message: first.replace(/^fatal: /, "").trim() };
}

/**
 * The folder `folder` names, realpathed. Refuses (65) a missing path (`repo-missing`), anything
 * but a folder (`repo-not-folder`), a folder that is in a git repo, in git's own folders (a bare
 * repo, a `.git`) or holds a `.git` (`repo-is-git`), and one git refuses to read
 * (`repo-git-refused`), which is never taken for a folder outside any repo.
 */
function checkFolder(folder: string, gitEnv: NodeJS.ProcessEnv): string {
  const st = statSync(folder, { throwIfNoEntry: false });
  if (st === undefined) throw refuse("repo-missing", `${folder} does not exist`);
  if (!st.isDirectory()) throw refuse("repo-not-folder", `${folder} is not a folder`);
  const dir = realpathSync.native(folder);
  const place = gitPlace(dir, gitEnv);
  const ownGit = lstatSync(join(dir, ".git"), { throwIfNoEntry: false }) !== undefined;
  if (place.kind === "work-tree" || place.kind === "git-dir" || ownGit) {
    throw refuse("repo-is-git", `${dir} is in a git repo or git's own folders already; adopt a repo's top folder with --repo`);
  }
  if (place.kind === "refused") {
    throw refuse("repo-git-refused", `git can't say whether ${dir} is in a repo: ${place.message}`);
  }
  return dir;
}

/**
 * What `git add -A` would list in `dir`: the untracked paths of a throwaway repo under the system's
 * temp folder whose work tree is `dir`, with the owner's git environment, so their excludes count
 * as they would. A nested repo ends in `/`. The throwaway repo is removed afterwards, by any path.
 */
function untracked(dir: string, gitEnv: NodeJS.ProcessEnv): string[] {
  const tmp = mkdtempSync(join(tmpdir(), "sf-preview-"));
  try {
    runOk("git", ["init", "-q", tmp], { env: gitEnv });
    const out = runOk(
      "git",
      [
        `--git-dir=${join(tmp, ".git")}`,
        `--work-tree=${dir}`,
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
        // The throwaway dir takes its case-folding from the temp volume, not the folder's: compare
        // case exactly, so a name a case-sensitive volume would commit is listed (more flags, never fewer).
        "-c",
        "core.ignoreCase=false",
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
      ],
      { env: gitEnv, cwd: dir },
    ).stdout;
    return out.split("\0").filter((p) => p !== "");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The top-most build folder `path` is under, as `<folder>/`, or undefined. */
function buildFolder(path: string): string | undefined {
  const parts = path.split("/");
  // A nested repo's path ends in `/`, so its own name is a folder too.
  for (let i = 0; i < parts.length - 1; i++) {
    if (BUILD_FOLDERS.includes((parts[i] ?? "").toLowerCase())) return `${parts.slice(0, i + 1).join("/")}/`;
  }
  return undefined;
}

/**
 * A `.gitignore` pattern for exactly `path`, anchored at the top: glob characters and a trailing
 * space are escaped, and a control character, which no pattern can hold, matches as `?`.
 */
function anchored(path: string): string {
  const escaped = path
    .replace(/[\\*?[]/g, (c) => `\\${c}`)
    .replace(/[\u0000-\u001f\u007f]/g, "?")
    .replace(/ $/, "\\ ");
  return `/${escaped}`;
}

/**
 * Previews a first commit of `folder` (spec 4.2): what `git add -A` would commit, listed through
 * a throwaway git dir so the folder isn't touched, each size from `lstat`. No file is ever opened.
 * Flags R33's secrets, build output, large files and nested repos, and suggests the `.gitignore`
 * lines that cover them. Refuses (65) as `checkFolder` does.
 */
export function previewFolder(folder: string, env: NodeJS.ProcessEnv = process.env): Preview {
  const gitEnv = ownerGitEnv(env);
  const dir = checkFolder(folder, gitEnv);
  const p: Preview = {
    paths: [],
    bytes: 0,
    secrets: [],
    builds: [],
    large: [],
    nested: [],
    gitignore: false,
    suggested: [],
  };
  const secretLines = new Set<string>();
  const buildNames = new Set<string>();
  let dsStore = false;
  const builds = new Set<string>();
  for (const path of untracked(dir, gitEnv)) {
    const build = buildFolder(path);
    if (build !== undefined) {
      builds.add(build);
      buildNames.add(basename(build).toLowerCase());
    }
    if (path.endsWith("/")) {
      p.nested.push(path);
      continue;
    }
    const st = lstatSync(join(dir, path), { throwIfNoEntry: false });
    if (st === undefined) continue;
    p.paths.push(path);
    p.bytes += st.size;
    const name = basename(path).toLowerCase();
    const matched = SECRET_PATTERNS.filter((s) => s.test(name));
    if (matched.length > 0) p.secrets.push(path);
    for (const s of matched) secretLines.add(s.line);
    if (name === DS_STORE) {
      builds.add(path);
      dsStore = true;
    }
    if (st.size > LARGE_BYTES && build === undefined) p.large.push({ path, bytes: st.size });
  }
  p.secrets.sort();
  p.builds = [...builds].sort();
  p.large.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  p.nested.sort();
  p.gitignore = lstatSync(join(dir, ".gitignore"), { throwIfNoEntry: false }) !== undefined;
  for (const s of SECRET_PATTERNS) {
    if (!secretLines.has(s.line)) continue;
    p.suggested.push(s.line);
    if (s.line === ".env.*") p.suggested.push(...ENV_EXAMPLES.map((n) => `!${n}`));
  }
  for (const name of BUILD_FOLDERS) if (buildNames.has(name)) p.suggested.push(`${name}/`);
  if (dsStore) p.suggested.push(".DS_Store");
  for (const l of p.large) p.suggested.push(anchored(l.path));
  for (const n of p.nested) p.suggested.push(anchored(n));
  return p;
}

/** Every flagged path, sorted, each once: the secrets, build output, large files and nested repos. */
export function flaggedPaths(p: Preview): string[] {
  return [...new Set([...p.secrets, ...p.builds, ...p.large.map((l) => l.path), ...p.nested])].sort();
}

/** `<n> B` below 1 KiB, else `<x.x> KB` below 1 MiB, else `<x.x> MB`. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A path as printed: as it is, or JSON-quoted when it holds a control character, so it stays on its line. */
export function shown(path: string): string {
  return /[\u0000-\u001f\u007f]/.test(path) ? JSON.stringify(path) : path;
}

/** The preview's lines: the count and size, each kind's flags by path, the `.gitignore`, and the suggestion. */
export function previewLines(p: Preview): string[] {
  const out = [`files: ${p.paths.length}, ${formatSize(p.bytes)}`];
  for (const s of p.secrets) out.push(`secret? ${shown(s)}`);
  for (const b of p.builds) out.push(`build? ${shown(b)}`);
  for (const l of p.large) out.push(`large: ${shown(l.path)} ${formatSize(l.bytes)}`);
  for (const n of p.nested) out.push(`nested-repo? ${shown(n)}`);
  out.push(`gitignore: ${p.gitignore ? "present" : "absent"}`);
  if (p.suggested.length === 0) out.push("suggested .gitignore: none");
  else out.push("suggested .gitignore:", ...p.suggested.map((line) => `  ${line}`));
  return out;
}
