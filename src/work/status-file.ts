import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";

/*
 * A piece of work's `proposals/<slug>/STATUS.md`, as the tools read it: a regular file, or nothing.
 * Every caller fails closed with its own refusal (`code`), so a link, a folder or anything but a
 * regular file at `STATUS.md` never reads as no `STATUS.md`. Its lines are the coordinator's own,
 * and a tool can't tell them from a rewrite: this guards against a slip or a stray link, not
 * against the coordinator.
 */

const errCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? "error";

/**
 * `proposals/<slug>/STATUS.md` in `workspace`, read only when it is a regular file: each part
 * checked by `lstat`, then opened with `O_NOFOLLOW` (and `O_NONBLOCK`, so a pipe put there never
 * waits) and checked again on the open file. `undefined` when there is none (no `proposals/`, no
 * work folder, or no file). A link, a folder or anything else that isn't a regular file, and any
 * read error, throws `code` (65).
 */
export function readStatus(workspace: string, slug: string, code: string): string | undefined {
  const where = `proposals/${slug}/STATUS.md`;
  const refuse = (why: string): FactoryError => new FactoryError(code, `${where} ${why}`, 65);
  const proposals = join(workspace, "proposals");
  const folder = join(proposals, slug);
  const file = join(folder, "STATUS.md");
  for (const dir of [proposals, folder]) {
    let st;
    try {
      st = lstatSync(dir, { throwIfNoEntry: false });
    } catch (e) {
      throw refuse(`can't be read (${errCode(e)})`);
    }
    if (st === undefined) return undefined;
    if (!st.isDirectory()) throw refuse("is under a link or a file, not a folder");
  }
  let st;
  try {
    st = lstatSync(file, { throwIfNoEntry: false });
  } catch (e) {
    throw refuse(`can't be read (${errCode(e)})`);
  }
  if (st === undefined) return undefined;
  if (!st.isFile()) throw refuse("is not a regular file");
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    throw refuse(`can't be read (${errCode(e)})`);
  }
  try {
    if (!fstatSync(fd).isFile()) throw refuse("is not a regular file");
    return readFileSync(fd, "utf8");
  } catch (e) {
    if (e instanceof FactoryError) throw e;
    throw refuse(`can't be read (${errCode(e)})`);
  } finally {
    closeSync(fd);
  }
}

/** Whether `status` has a line that starts `stopped:`; a version's `plan-v2: stopped`, or `stopped` in prose, is not one. */
export function isStopped(status: string): boolean {
  return status.split("\n").some((line) => line.startsWith("stopped:"));
}
