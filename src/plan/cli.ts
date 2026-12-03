import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistered } from "../config/repo-record.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { plainGraph } from "./graph.ts";
import { outline, readPlan, taskText } from "./read.ts";
import { checkDependencies } from "./task-lines.ts";

export const USAGE = "usage: factory-plan check <plan> | task <plan> <n> --out <file> | graph <plan>";

export type PlanArgs =
  | { command: "check"; plan: string }
  | { command: "graph"; plan: string }
  | { command: "task"; plan: string; n: number; out: string };

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** `check <plan>`, `graph <plan>`, or `task <plan> <n> --out <file>` with `<n>` a number. Throws `usage` (exit 64) on anything else. */
export function parsePlanArgs(argv: string[]): PlanArgs {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { out: { type: "string" } }, strict: true, allowPositionals: true });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const { out } = parsed.values;
  const [command, plan, ...rest] = parsed.positionals;
  if (command !== "check" && command !== "graph" && command !== "task") {
    throw usage(command === undefined ? "no command" : `no command ${command}`);
  }
  if (plan === undefined || plan === "") throw usage("no plan");
  if (command === "check" || command === "graph") {
    if (rest.length > 0 || out !== undefined) throw usage(`${command} takes a plan and nothing else`);
    return { command, plan };
  }
  const [n, ...more] = rest;
  if (n === undefined || !/^\d+$/.test(n)) throw usage(n === undefined ? "no task number" : `not a task number: ${n}`);
  if (more.length > 0) throw usage(`unexpected argument: ${more[0] ?? ""}`);
  if (out === undefined || out === "") throw usage("task needs --out <file>");
  return { command, plan, n: Number(n), out };
}

/** The folder of a factory workspace that `--out` writes into. */
const BRIEFS = "briefs";

function outside(why: string): FactoryError {
  return new FactoryError("out-outside", why, 65);
}

/**
 * The file `out` names, confined to the `briefs/` folder of the factory workspace the tool runs in
 * (rulings S6, S7): the current folder must hold `factory.md`, and be a workspace `factory-init`
 * made, as its real path resolves now (`checkRegistered`, `workspace-unregistered`, rulings S13,
 * S15), the real path of `out`'s folder must be its `briefs/` or inside it, and no part of the path,
 * as given or as resolved, may be `.git` or `.claude` in any case. Refuses `out-outside` (65)
 * otherwise, and `bad-file` (65) for a folder that isn't there. `writeOut` then refuses anything
 * there but a regular file with one link.
 */
export function confinedOut(out: string, env: NodeJS.ProcessEnv = process.env): string {
  const here = realpathSync.native(process.cwd());
  if (lstatSync(join(here, "factory.md"), { throwIfNoEntry: false })?.isFile() !== true) {
    throw outside("--out is written only in a factory workspace, in its briefs/ folder");
  }
  checkRegistered(here, layout(env));
  const target = resolve(out);
  let folder: string;
  try {
    folder = realpathSync.native(dirname(target));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unwritable";
    throw new FactoryError("bad-file", `can't write --out (${code})`, 65);
  }
  const file = join(folder, basename(target));
  const inBriefs = relative(join(here, BRIEFS), file);
  if (inBriefs === "" || inBriefs === ".." || inBriefs.startsWith(`..${sep}`) || isAbsolute(inBriefs)) {
    throw outside("--out must name a file in the workspace's briefs/ folder");
  }
  const parts = [...out.split(/[\\/]/), ...relative(here, file).split(sep)];
  if (parts.some((part) => /^\.(git|claude)$/i.test(part))) {
    throw outside("--out must not name a .git or .claude folder");
  }
  return file;
}

const NOT_A_FILE = "--out must name a new file or a regular file with one link";

/**
 * Writes `text` to `file`: a new file, or an existing regular file with one link, and anything else
 * there (a symlink, a folder, a pipe, a file with a second link) is refused (`out-outside`) before it
 * is opened, since opening a pipe for writing waits for a reader. The open then takes `O_NOFOLLOW`
 * and `O_NONBLOCK`, so a symlink or a pipe put there since is refused too, and the file is emptied
 * only once it is checked again.
 */
function writeOut(file: string, text: string): void {
  let there: Stats | undefined;
  try {
    there = lstatSync(file, { throwIfNoEntry: false });
  } catch (e) {
    throw new FactoryError("bad-file", `can't write --out (${(e as NodeJS.ErrnoException).code ?? "unwritable"})`, 65);
  }
  if (there?.isSymbolicLink()) throw outside("--out must not name a symlink");
  if (there !== undefined && (!there.isFile() || there.nlink !== 1)) throw outside(NOT_A_FILE);
  let fd: number;
  try {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    fd = openSync(file, flags, 0o644);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unwritable";
    if (code === "ELOOP") throw outside("--out must not name a symlink");
    // A pipe with no reader, opened without waiting.
    if (code === "ENXIO") throw outside(NOT_A_FILE);
    throw new FactoryError("bad-file", `can't write --out (${code})`, 65);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw outside(NOT_A_FILE);
    ftruncateSync(fd, 0);
    writeFileSync(fd, text);
  } catch (e) {
    if (e instanceof FactoryError) throw e;
    const code = (e as NodeJS.ErrnoException).code ?? "unwritable";
    throw new FactoryError("bad-file", `can't write --out (${code})`, 65);
  } finally {
    closeSync(fd);
  }
}

/**
 * Runs one command and returns its exit code. `check` prints the plan's outline; `graph` prints
 * every milestone's edges, barriers and waves (`plainGraph`); `task` writes Task `<n>`'s text to
 * `--out`, a file in the workspace's `briefs/` (`confinedOut`), and prints `task <n>: <lines> lines`.
 * Each exits 0, 65 on a refusal (the plan's: R71's codes, and for `check` and `graph` the
 * `dependency-*` ones of `checkDependencies`; `out-outside`
 * for an `--out` anywhere else, checked before anything is read, or a symlink, pipe or linked file there,
 * `workspace-unregistered` for `task` run in a workspace `factory-init` didn't make, or `bad-file`
 * for a file that can't be read or written), 64 on a usage error.
 * Nothing of the plan's text goes to stdout or stderr but the outline's titles, and `graph`'s task
 * numbers, paths, names and barrier spans.
 */
export function main(argv: string[]): number {
  let args: PlanArgs;
  try {
    args = parsePlanArgs(argv);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-plan: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    const out = args.command === "task" ? confinedOut(args.out) : "";
    let text: string;
    try {
      text = readFileSync(resolve(args.plan), "utf8");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "unreadable";
      throw new FactoryError("bad-file", `can't read the plan (${code})`, 65);
    }
    if (args.command === "check") {
      const plan = readPlan(text);
      checkDependencies(plan, text);
      process.stdout.write(outline(plan));
      return 0;
    }
    if (args.command === "graph") {
      process.stdout.write(plainGraph(text));
      return 0;
    }
    const task = taskText(text, args.n);
    writeOut(out, task);
    process.stdout.write(`task ${args.n}: ${task.split("\n").length - 1} lines\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-plan: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
