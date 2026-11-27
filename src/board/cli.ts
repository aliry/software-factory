import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistered } from "../config/repo-record.ts";
import { loadConfig } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { readTally, resultLine, tally, withResults } from "./tally.ts";
import type { TallyExpected } from "./tally.ts";

export const USAGE = "usage: factory-tally <tally-file>";

export interface TallyArgs {
  file: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** One tally file, and nothing else. Throws `usage` (exit 64) otherwise. */
export function parseTallyArgs(argv: string[]): TallyArgs {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: {}, strict: true, allowPositionals: true });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const [file, ...more] = parsed.positionals;
  if (file === undefined || file === "") throw usage("no tally file");
  if (more.length > 0) throw usage(`unexpected argument: ${more[0] ?? ""}`);
  return { file };
}

/** The folder of a factory workspace that holds the boards' folders, `<id>/`, each with its `tally.md`. */
const DECISIONS = join("reviews", "decisions");
const TALLY = "tally.md";
const DECISION_ID = /^D\d{4,}$/;

function outside(why: string): FactoryError {
  return new FactoryError("tally-outside", why, 65);
}

function badFile(e: unknown): FactoryError {
  const code = (e as NodeJS.ErrnoException).code ?? "unreadable";
  return new FactoryError("bad-file", `can't read or write the tally file (${code})`, 65);
}

/**
 * The tally file `file` names, confined as `factory-plan` confines `--out` (Task 16's rulings), and
 * what it must hold: its decision's id and the workspace's `board.size`. The current folder must
 * hold `factory.md` and be a workspace `factory-init` made, as `loadConfig` resolves it
 * (`checkRegistered`, `workspace-unregistered`, rulings S13, S15), and the real path of the file's
 * folder must be a decision's folder, `reviews/decisions/D<NNNN>/`, with the file its `tally.md`; no
 * part of the path as given may be `.git` or `.claude`, in any case. Refuses `tally-outside` (65)
 * otherwise, `bad-file` (65) for a folder that isn't there, and `bad-config` (65) for a `board.size`
 * that isn't 3 or 5, besides `loadConfig`'s own refusals.
 */
export function confinedTally(
  file: string,
  env: NodeJS.ProcessEnv = process.env,
): { file: string; expected: Required<TallyExpected> } {
  const cwd = realpathSync.native(process.cwd());
  if (lstatSync(join(cwd, "factory.md"), { throwIfNoEntry: false })?.isFile() !== true) {
    throw outside("factory-tally runs only in a factory workspace, on a tally.md under its reviews/decisions/");
  }
  const l = layout(env);
  const c = loadConfig(cwd, l);
  checkRegistered(c.workspace, l);
  const here = c.workspace;
  const size = c.values.get("board.size")?.value;
  if (size !== "3" && size !== "5") {
    throw new FactoryError("bad-config", `board.size is 3 or 5, not ${size ?? "unset"}`, 65);
  }
  if (file.split(/[\\/]/).some((part) => /^\.(git|claude)$/i.test(part))) {
    throw outside("the tally file must not be in a .git or .claude folder");
  }
  const target = resolve(file);
  let folder: string;
  try {
    folder = realpathSync.native(dirname(target));
  } catch (e) {
    throw badFile(e);
  }
  const real = join(folder, basename(target));
  const inDecisions = relative(join(here, DECISIONS), real);
  const [id = "", name, ...more] = inDecisions.split(sep);
  if (isAbsolute(inDecisions) || !DECISION_ID.test(id) || name !== TALLY || more.length > 0) {
    throw outside("the tally file is a decision's tally.md, as reviews/decisions/D0001/tally.md");
  }
  return { file: real, expected: { id, size: Number(size) } };
}

const NOT_A_FILE = "the tally file must be a regular file with one link";

/**
 * Opens the tally file for reading and writing: a regular file with one link, and anything else
 * there (a symlink, a folder, a pipe, a file with a second link) is refused (`tally-outside`). The
 * open takes `O_NOFOLLOW` and `O_NONBLOCK`, so a symlink or a pipe put there since the check is
 * refused too, and never waited on, and the open file is checked again.
 */
function openTally(file: string): number {
  let there: Stats | undefined;
  try {
    there = lstatSync(file);
  } catch (e) {
    throw badFile(e);
  }
  if (there.isSymbolicLink()) throw outside("the tally file must not be a symlink");
  if (!there.isFile() || there.nlink !== 1) throw outside(NOT_A_FILE);
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ELOOP") throw outside("the tally file must not be a symlink");
    if (code === "ENXIO" || code === "EISDIR") throw outside(NOT_A_FILE);
    throw badFile(e);
  }
  const st = fstatSync(fd);
  if (!st.isFile() || st.nlink !== 1) {
    closeSync(fd);
    throw outside(NOT_A_FILE);
  }
  return fd;
}

/** Replaces the open file's content with `text`, from its start. */
function rewrite(fd: number, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  ftruncateSync(fd, 0);
  let done = 0;
  while (done < bytes.length) done += writeSync(fd, bytes, done, bytes.length - done, done);
}

/**
 * Counts the tally file's votes and returns the exit code. It prints one result line per question
 * (`resultLine`) and writes the same lines at the file's end, in place of the ones a previous count
 * wrote there (PF26), then exits 0, a paused decision included. Exits 64 on a usage error, and 65
 * on a refusal: `tally-format` for a file not in R79's form, one whose title names another decision
 * than its folder, a board of other than `board.size` seats, or a round 1 that isn't unanimous
 * without every seat's round 2; `bad-config` for a `board.size` that isn't 3 or 5; `tally-outside`
 * for a file anywhere but a decision's `tally.md` in the workspace's `reviews/decisions/`, checked
 * before it is opened, or a symlink, pipe or linked file there; `workspace-unregistered` in a
 * workspace `factory-init` didn't make; and `bad-file` for a file that can't be read or written.
 * Nothing is written on a refusal.
 */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env): number {
  let args: TallyArgs;
  try {
    args = parseTallyArgs(argv);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-tally: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    const { file, expected } = confinedTally(args.file, env);
    const fd = openTally(file);
    try {
      let text: string;
      try {
        text = readFileSync(fd, "utf8");
      } catch (e) {
        throw badFile(e);
      }
      const results = readTally(text, expected).map((q) => resultLine(q, tally(q)));
      const next = withResults(text, results);
      if (next !== text) {
        try {
          rewrite(fd, next);
        } catch (e) {
          throw badFile(e);
        }
      }
      process.stdout.write(`${results.join("\n")}\n`);
      return 0;
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-tally: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
