import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { FactoryError } from "../lib/errors.ts";
import { outline, readPlan, taskText } from "./read.ts";

export const USAGE = "usage: factory-plan check <plan> | task <plan> <n> --out <file>";

export type PlanArgs = { command: "check"; plan: string } | { command: "task"; plan: string; n: number; out: string };

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** `check <plan>`, or `task <plan> <n> --out <file>` with `<n>` a number. Throws `usage` (exit 64) on anything else. */
export function parsePlanArgs(argv: string[]): PlanArgs {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { out: { type: "string" } }, strict: true, allowPositionals: true });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const { out } = parsed.values;
  const [command, plan, ...rest] = parsed.positionals;
  if (command !== "check" && command !== "task") {
    throw usage(command === undefined ? "no command" : `no command ${command}`);
  }
  if (plan === undefined || plan === "") throw usage("no plan");
  if (command === "check") {
    if (rest.length > 0 || out !== undefined) throw usage("check takes a plan and nothing else");
    return { command, plan };
  }
  const [n, ...more] = rest;
  if (n === undefined || !/^\d+$/.test(n)) throw usage(n === undefined ? "no task number" : `not a task number: ${n}`);
  if (more.length > 0) throw usage(`unexpected argument: ${more[0] ?? ""}`);
  if (out === undefined || out === "") throw usage("task needs --out <file>");
  return { command, plan, n: Number(n), out };
}

/**
 * Runs one command and returns its exit code. `check` prints the plan's outline; `task` writes Task
 * `<n>`'s text to `--out` and prints `task <n>: <lines> lines`. Both exit 0, 65 on a refusal (the
 * plan's: R71's codes, or `bad-file` for a file that can't be read or written), 64 on a usage error.
 * Nothing of the plan's text goes to stdout or stderr but the outline's titles.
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
    let text: string;
    try {
      text = readFileSync(resolve(args.plan), "utf8");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "unreadable";
      throw new FactoryError("bad-file", `can't read the plan (${code})`, 65);
    }
    if (args.command === "check") {
      process.stdout.write(outline(readPlan(text)));
      return 0;
    }
    const task = taskText(text, args.n);
    try {
      writeFileSync(resolve(args.out), task);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "unwritable";
      throw new FactoryError("bad-file", `can't write --out (${code})`, 65);
    }
    process.stdout.write(`task ${args.n}: ${task.split("\n").length - 1} lines\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-plan: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
