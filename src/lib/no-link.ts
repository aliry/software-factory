import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { FactoryError } from "./errors.ts";

/*
 * The `lstat` walk every reader of a protected file takes (spec 5.2, 5.3.1, 5.4 point 6; S64): from
 * its protected root down, each folder must be a folder and no link, and the file a regular file, so
 * a folder or a file the coordinator swapped for a link, or put in a file's place, is refused, never
 * read through.
 */

function refused(code: string, path: string, what: string): FactoryError {
  return new FactoryError(code, `${path} is ${what}, where the factory keeps its own records; it reads none through it`, 65);
}

function kindOf(st: Stats): string {
  if (st.isSymbolicLink()) return "a link";
  if (st.isDirectory()) return "a folder";
  if (st.isFIFO()) return "a pipe";
  if (st.isFile()) return "a file";
  return "not a regular file";
}

/** `root`, then each folder below it down to `path` itself, as absolute paths; refuses a `path` outside `root`. */
function steps(path: string, root: string): string[] {
  const rel = relative(root, path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new FactoryError("internal-error", `${path} is not under ${root}`, 70);
  }
  const out = [root];
  let at = root;
  for (const part of rel === "" ? [] : rel.split(sep)) {
    at = join(at, part);
    out.push(at);
  }
  return out;
}

/**
 * Walks `root` and each folder below it down to `path`: false at the first one absent; throws `code`
 * (65) at the first that is a link or anything but a folder. True when `path` is a folder, reached
 * through folders alone.
 */
export function checkDir(path: string, root: string, code: string): boolean {
  for (const at of steps(path, root)) {
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (st === undefined) return false;
    if (!st.isDirectory()) throw refused(code, at, kindOf(st));
  }
  return true;
}

/**
 * The text (UTF-8) of the regular file at `path`, under `root`, or undefined when it, or a folder on
 * the way, is absent. Throws `code` (65) when `root` or a folder below it down to the file is a link
 * or not a folder, or the file is a link, a folder, a pipe, anything but a regular file, or a file
 * with a second name (a hard link, which a write by its other name, outside the protected folder,
 * would change in place; a file the factory writes has one name). It catches a standing second name
 * only: a second name made, written through and removed again leaves one name, and no reader can
 * see that it was there. The file is then read by `readNoFollow`, so a link put in its place after
 * the walk is refused too, and a pipe can't hang the read.
 */
export function readRegular(path: string, root: string, code: string): string | undefined {
  const all = steps(path, root);
  if (all.length < 2) throw new FactoryError("internal-error", `${path} is the root, not a file under it`, 70);
  for (const at of all.slice(0, -1)) {
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (st === undefined) return undefined;
    if (!st.isDirectory()) throw refused(code, at, kindOf(st));
  }
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st === undefined) return undefined;
  if (!st.isFile()) throw refused(code, path, kindOf(st));
  if (st.nlink !== 1) throw refused(code, path, "a file with a second name");
  return readNoFollow(path, code);
}

/**
 * `readRegular`'s open and its re-check: the text (UTF-8) of the file at `path`, or undefined when
 * it is absent. The file is opened `O_NOFOLLOW | O_NONBLOCK`, so a link there is refused, never
 * followed, and a pipe can't hang the open; the open file must be a regular file with one name
 * (standing). Anything else is refused with `code` (65). Only `path`'s last part is guarded here:
 * `readRegular` walks the folders above it.
 */
export function readNoFollow(path: string, code: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const errno = (e as NodeJS.ErrnoException).code ?? "unknown";
    if (errno === "ENOENT") return undefined;
    if (errno === "ELOOP") throw refused(code, path, "a link");
    throw new FactoryError(code, `${path} can't be read: ${errno}`, 65);
  }
  try {
    const open = fstatSync(fd);
    if (!open.isFile()) throw refused(code, path, kindOf(open));
    if (open.nlink !== 1) throw refused(code, path, "a file with a second name");
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}
