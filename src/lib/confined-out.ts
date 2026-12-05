import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, openSync, readFileSync, realpathSync, writeSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { checkRegistered } from "../config/repo-record.ts";
import { FactoryError } from "./errors.ts";
import { layout } from "./paths.ts";

/*
 * A file a tool writes into a factory workspace's `briefs/` folder, and nowhere else (rulings S6,
 * S7): `factory-plan task --out` and `factory-memory brief --append` (spec 5.3.6, 6.4). The flag's
 * name is in every message.
 */

export type ConfinedFlag = "--out" | "--append";

/** The folder of a factory workspace these flags write into. */
const BRIEFS = "briefs";

function outside(why: string): FactoryError {
  return new FactoryError("out-outside", why, 65);
}

function badFile(flag: ConfinedFlag, code: string): FactoryError {
  return new FactoryError("bad-file", `can't write ${flag} (${code})`, 65);
}

/**
 * The file `out` names, confined to the `briefs/` folder of the factory workspace `at.workspace`
 * (the current folder when not given; `out` is resolved from `at.cwd`, the current folder when not
 * given): the workspace must hold `factory.md`, and be a workspace `factory-init` made, as its real
 * path resolves now (`checkRegistered`, `workspace-unregistered`, rulings S13, S15), the real path
 * of `out`'s folder must be its `briefs/` or inside it, and no part of the path, as given or as
 * resolved, may be `.git` or `.claude` in any case. Refuses `out-outside` (65) otherwise, and
 * `bad-file` (65) for a folder that isn't there. `writeConfined` then refuses anything there but a
 * regular file with one link.
 */
export function confinedOut(
  out: string,
  flag: ConfinedFlag,
  env: NodeJS.ProcessEnv = process.env,
  at: { cwd?: string; workspace?: string } = {},
): string {
  const cwd = at.cwd ?? process.cwd();
  const here = realpathSync.native(at.workspace ?? cwd);
  if (lstatSync(join(here, "factory.md"), { throwIfNoEntry: false })?.isFile() !== true) {
    throw outside(`${flag} is written only in a factory workspace, in its briefs/ folder`);
  }
  checkRegistered(here, layout(env));
  const target = resolve(cwd, out);
  let folder: string;
  try {
    folder = realpathSync.native(dirname(target));
  } catch (e) {
    throw badFile(flag, (e as NodeJS.ErrnoException).code ?? "unwritable");
  }
  const file = join(folder, basename(target));
  const inBriefs = relative(join(here, BRIEFS), file);
  if (inBriefs === "" || inBriefs === ".." || inBriefs.startsWith(`..${sep}`) || isAbsolute(inBriefs)) {
    throw outside(`${flag} must name a file in the workspace's briefs/ folder`);
  }
  const parts = [...out.split(/[\\/]/), ...relative(here, file).split(sep)];
  if (parts.some((part) => /^\.(git|claude)$/i.test(part))) {
    throw outside(`${flag} must not name a .git or .claude folder`);
  }
  return file;
}

/**
 * Writes `file` (one `confinedOut` gave): `text`, or, when `text` is a function, what it returns
 * for the file's text as it is (`""` for a new file). A new file, or an existing regular file with
 * one link; anything else there (a symlink, a folder, a pipe, a file with a second link) is refused
 * (`out-outside`) before it is opened, since opening a pipe waits for its other end. The open then
 * takes `O_NOFOLLOW` and `O_NONBLOCK`, so a symlink or a pipe put there since is refused too, and
 * the file is read and emptied only once it is checked again.
 */
export function writeConfined(file: string, text: string | ((old: string) => string), flag: ConfinedFlag): void {
  const notAFile = `${flag} must name a new file or a regular file with one link`;
  let there: Stats | undefined;
  try {
    there = lstatSync(file, { throwIfNoEntry: false });
  } catch (e) {
    throw badFile(flag, (e as NodeJS.ErrnoException).code ?? "unwritable");
  }
  if (there?.isSymbolicLink()) throw outside(`${flag} must not name a symlink`);
  if (there !== undefined && (!there.isFile() || there.nlink !== 1)) throw outside(notAFile);
  let fd: number;
  try {
    const access = typeof text === "string" ? constants.O_WRONLY : constants.O_RDWR;
    fd = openSync(file, access | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unwritable";
    if (code === "ELOOP") throw outside(`${flag} must not name a symlink`);
    // A pipe with no reader, opened without waiting.
    if (code === "ENXIO") throw outside(notAFile);
    throw badFile(flag, code);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw outside(notAFile);
    const data = Buffer.from(typeof text === "string" ? text : text(readFileSync(fd, "utf8")));
    ftruncateSync(fd, 0);
    let done = 0;
    while (done < data.length) done += writeSync(fd, data, done, data.length - done, done);
  } catch (e) {
    if (e instanceof FactoryError) throw e;
    throw badFile(flag, (e as NodeJS.ErrnoException).code ?? "unwritable");
  } finally {
    closeSync(fd);
  }
}
