import { spawnSync } from "node:child_process";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { ownerGitEnv } from "../run/clone.ts";

/*
 * Every git command the guard runs on the product repo. Workers made what these read, so none of
 * it reaches git's arguments: only object ids, fixed flags, the coordinator's range (after
 * `--end-of-options`) and the promotion folders' names. Replace refs are ignored, so the guard
 * reads the objects a fetch would, and a failure is `scan-failed` (exit 70), never a clean scan.
 */

/** A blob bigger than this is not read whole (`binary-too-large` when binary). */
export const BLOB_CAP = 8 * 1024 * 1024;
const MAX_OUTPUT = 512 * 1024 * 1024;
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export interface Git {
  /** The command's stdout as bytes; `input` goes to its stdin. Throws `scan-failed` (exit 70). */
  bytes: (args: string[], input?: string) => Buffer;
  text: (args: string[], input?: string) => string;
  /** At most `BLOB_CAP` bytes of a blob: all of it (`whole`), or a prefix of at least 8000 bytes. */
  blob: (oid: string) => { bytes: Buffer; whole: boolean };
}

function scanFailed(what: string, how: string): FactoryError {
  return new FactoryError("scan-failed", `git ${what} ${how}`, 70);
}

/**
 * git in `repo`, with the owner's environment less any GIT_* or XDG_* variable, never taking a
 * lock or reading replace refs, reading pathspecs literally.
 */
export function gitIn(repo: string, env: NodeJS.ProcessEnv): Git {
  const e = ownerGitEnv(env);
  const pre = ["--no-replace-objects", "--no-optional-locks", "--literal-pathspecs", "-C", repo];
  const what = (args: string[]): string => args.find((a) => /^[a-z][a-z-]*$/.test(a)) ?? "command";
  const spawn = (args: string[], maxBuffer: number, input?: string) =>
    spawnSync("git", [...pre, ...args], { env: e, input, maxBuffer, stdio: ["pipe", "pipe", "pipe"] });
  const bytes = (args: string[], input?: string): Buffer => {
    const r = spawn(args, MAX_OUTPUT, input);
    if (r.error) throw scanFailed(what(args), `did not run (${(r.error as NodeJS.ErrnoException).code ?? "error"})`);
    if (r.status !== 0) throw scanFailed(what(args), `exited ${r.status ?? r.signal ?? "?"}`);
    return r.stdout;
  };
  return {
    bytes,
    text: (args, input) => bytes(args, input).toString("utf8"),
    blob: (oid) => {
      const r = spawn(["cat-file", "blob", oid], BLOB_CAP);
      const capped = (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS";
      if (capped && r.stdout.length >= 8000) return { bytes: r.stdout, whole: false };
      if (r.error || r.status !== 0) throw scanFailed("cat-file", "could not read a blob");
      return { bytes: r.stdout, whole: true };
    },
  };
}

function badRange(range: string, why: string): FactoryError {
  return new FactoryError("bad-range", `${why}: ${range}`, 64);
}

/**
 * The commits of `range` (oldest first), and its bases: the commits it excludes (`A` of `A..B`, the
 * merge base of `A...B`), none for a single revision. Every revision must name a commit (a tag is
 * peeled to its commit). Throws `bad-range` (exit 64) when git can't read the range as revisions of
 * the repo, when one names a tree or a blob, or when the range holds no commit; `git-failed`
 * (exit 70) when git can't be run at all.
 */
export function resolveRange(
  repo: string,
  range: string,
  env: NodeJS.ProcessEnv = process.env,
): { commits: string[]; bases: string[] } {
  const e = ownerGitEnv(env);
  const pre = ["--no-replace-objects", "--no-optional-locks", "-C", repo];
  const git = (args: string[]): { status: number | null; stdout: string } => {
    const r = spawnSync("git", [...pre, ...args], { env: e, encoding: "utf8", maxBuffer: MAX_OUTPUT });
    if (r.error || r.status === null) {
      const how = (r.error as NodeJS.ErrnoException | undefined)?.code ?? r.signal ?? "error";
      throw new FactoryError("git-failed", `git ${args[0] ?? ""} did not run (${how})`, 70);
    }
    return r;
  };
  const parsed = git(["rev-parse", "--revs-only", "--end-of-options", range]);
  if (parsed.status !== 0) throw badRange(range, "not a range of commits in the repo");
  const revs = parsed.stdout.split("\n").filter((l) => l !== "");
  const include: string[] = [];
  const bases: string[] = [];
  for (const rev of revs) {
    const oid = rev.replace(/^\^/, "");
    if (!OID.test(oid)) throw badRange(range, "not a range of commits in the repo");
    const peeled = git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${oid}^{commit}`]);
    const commit = peeled.stdout.trim();
    if (peeled.status !== 0 || !OID.test(commit)) throw badRange(range, "not a commit");
    (rev.startsWith("^") ? bases : include).push(commit);
  }
  if (include.length === 0) throw badRange(range, "not a range of commits in the repo");
  const listed = git(["rev-list", "--reverse", "--end-of-options", ...include, ...bases.map((b) => `^${b}`)]);
  if (listed.status !== 0) throw badRange(range, "not a range of commits in the repo");
  const commits = listed.stdout.split("\n").filter((l) => l !== "");
  if (commits.length === 0) throw new FactoryError("nothing-to-scan", `no commits in ${range}`, 64);
  return { commits, bases };
}

/** At most this many bytes of blobs are read as base text (R35); the files past it are not. */
export const BASE_TEXT_CAP = 128 * 1024 * 1024;

/**
 * The text of every tracked file at each of `bases` (or only under the repo-relative folders
 * `o.paths`), one string per distinct blob, in the bases' order and then git's path order: what
 * the guard and the runner's checks take as already in the repo. Links, submodules, blobs over
 * `BLOB_CAP` and files holding a NUL are left out. Files are read in that order until the next
 * would take the bytes read past `o.cap`: that one and every file after it are not read. Every
 * blob is read through one `git cat-file --batch`. A git failure is `scan-failed` (exit 70).
 */
export function baseText(
  repo: string,
  bases: string[],
  env: NodeJS.ProcessEnv = process.env,
  o: { paths?: string[]; cap?: number } = {},
): string[] {
  if (o.paths?.length === 0) return [];
  const git = gitIn(repo, env);
  const cap = o.cap ?? BASE_TEXT_CAP;
  const oids: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  listing: for (const base of bases) {
    const args = ["ls-tree", "-r", "-z", "-l", "--full-tree", "--end-of-options", base];
    const entries = git.text(o.paths ? [...args, "--", ...o.paths] : args).split("\0");
    for (const entry of entries) {
      const tab = entry.indexOf("\t");
      const [mode, type, oid, size] = entry.slice(0, tab).split(/ +/);
      if (tab < 0 || type !== "blob" || mode === "120000" || oid === undefined || !OID.test(oid)) continue;
      // A blob git can't read is listed with the size "BAD".
      if (!/^\d+$/.test(size ?? "")) throw scanFailed("ls-tree", "could not size a blob");
      const bytes = Number(size);
      if (bytes > BLOB_CAP || seen.has(oid)) continue;
      if (total + bytes > cap) break listing;
      total += bytes;
      seen.add(oid);
      oids.push(oid);
    }
  }
  if (oids.length === 0) return [];
  const out = git.bytes(["cat-file", "--batch"], `${oids.join("\n")}\n`);
  const texts: string[] = [];
  let at = 0;
  for (const oid of oids) {
    const eol = out.indexOf(0x0a, at);
    const header = eol < 0 ? "" : out.toString("latin1", at, eol);
    const m = /^([0-9a-f]+) blob (\d+)$/.exec(header);
    const end = eol + 1 + Number(m?.[2]);
    if (m?.[1] !== oid || out[end] !== 0x0a) throw scanFailed("cat-file", "gave a record it wasn't asked for");
    const blob = out.subarray(eol + 1, end);
    if (!blob.includes(0)) texts.push(blob.toString("utf8"));
    at = end + 1;
  }
  return texts;
}

/**
 * The text of every file under the promotion folders (`promote.design-dir`, `promote.plan-dir`) at
 * each of `bases`, joined: what the guard and the runner's brief check take as already in the repo.
 * Links, submodules and files with a NUL byte are left out.
 */
export function baseDocsText(
  repo: string,
  bases: string[],
  c: Effective,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const git = gitIn(repo, env);
  const dirs = [
    c.values.get("promote.design-dir")?.value ?? "docs/design",
    c.values.get("promote.plan-dir")?.value ?? "docs/plans",
  ];
  const texts: string[] = [];
  for (const base of bases) {
    const listing = git.text(["ls-tree", "-r", "-z", "--full-tree", "--end-of-options", base, "--", ...dirs]);
    for (const entry of listing.split("\0")) {
      const tab = entry.indexOf("\t");
      const [mode, type, oid] = entry.slice(0, tab).split(" ");
      if (tab < 0 || type !== "blob" || mode === "120000" || oid === undefined || !OID.test(oid)) continue;
      const text = git.text(["cat-file", "blob", oid]);
      if (!text.includes("\0")) texts.push(text);
    }
  }
  return texts.join("\n\n");
}
