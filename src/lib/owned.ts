import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync } from "node:fs";
import type { Stats } from "node:fs";
import { FactoryError } from "./errors.ts";

/** A protected folder's mode: the owner's alone. */
export const OWNED_MODE = 0o700;

export interface OwnedOptions {
  /** The folder's reader's code, for a link or anything but a folder there (65). */
  code: string;
  /** Refuses a folder there already, made since the plan (65). */
  fresh?: { code: string; message: string };
  /** Sets a folder there already to 0700 too, as a folder this run made (a caller's check accepted it). */
  adopt?: boolean;
  /** Runs as soon as the mkdir succeeds, so an undo removes the folder whatever fails after. */
  onMade?: () => void;
}

function errnoCode(e: unknown): string {
  return (e as NodeJS.ErrnoException).code ?? "unknown";
}

/**
 * Makes the protected folder `path` (at `at`, its staged place when staged; `path` is what messages
 * name) with `mkdirSync(at, { mode: 0o700 })`, then `lstat`s it: a link or anything but a folder
 * there is refused with `o.code` (65). A folder there already is refused by `o.fresh` when given,
 * else kept as it is, never re-moded, unless `o.adopt`. A folder this run made, or adopts, is set to
 * 0700, whatever the umask, through a descriptor opened without following a link and checked to be
 * the folder the `lstat` saw. Any other failure is `mkdir-failed` or `chmod-failed`, naming the errno.
 * `factory-init` and migration 0003 share it (spec 5.2, 5.3.1, 5.4).
 */
export function makeOwned(path: string, at: string, o: OwnedOptions): void {
  let made = true;
  try {
    mkdirSync(at, { mode: OWNED_MODE });
  } catch (e) {
    if (errnoCode(e) !== "EEXIST") throw new FactoryError("mkdir-failed", `mkdir ${path}: ${errnoCode(e)}`);
    made = false;
  }
  if (made) o.onMade?.();
  let st: Stats;
  try {
    st = lstatSync(at);
  } catch (e) {
    throw new FactoryError("mkdir-failed", `mkdir ${path}: ${errnoCode(e)}`);
  }
  const notOwned = (what: string): FactoryError =>
    new FactoryError(o.code, `${path} is ${what}, where the factory keeps its own records; it makes none through it`, 65);
  if (!st.isDirectory()) throw notOwned(st.isSymbolicLink() ? "a link" : "not a folder");
  if (!made) {
    if (o.fresh !== undefined) throw new FactoryError(o.fresh.code, o.fresh.message, 65);
    if (o.adopt !== true) return;
  }
  const gone = made ? "no longer the folder this run made" : "no longer the folder this run checked";
  let fd: number;
  try {
    fd = openSync(at, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (e) {
    const errno = errnoCode(e);
    if (errno === "ELOOP" || errno === "ENOTDIR" || errno === "ENOENT") throw notOwned(gone);
    throw new FactoryError("chmod-failed", `chmod ${path}: ${errno}`);
  }
  try {
    const open = fstatSync(fd);
    if (open.dev !== st.dev || open.ino !== st.ino) throw notOwned(gone);
    try {
      fchmodSync(fd, OWNED_MODE);
    } catch (e) {
      throw new FactoryError("chmod-failed", `chmod ${path}: ${errnoCode(e)}`);
    }
  } finally {
    closeSync(fd);
  }
}
