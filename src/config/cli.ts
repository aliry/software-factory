import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { builderRoles } from "../run/roles.ts";
import { knownRoles, loadConfig, validate } from "./resolve.ts";

export const USAGE = "usage: factory-config show|get <key>|check [--workspace <dir>]";

export interface ConfigArgs {
  command: "show" | "get" | "check";
  key?: string;
  workspace: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** The workspace defaults to the current folder. Throws `usage` (exit 64) on anything else. */
export function parseConfigArgs(argv: string[]): ConfigArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const workspace = resolve(parsed.values.workspace ?? ".");
  const [command, ...rest] = parsed.positionals;
  if ((command === "show" || command === "check") && rest.length === 0) return { command, workspace };
  if (command === "get" && rest.length === 1 && rest[0]) return { command, key: rest[0], workspace };
  throw usage(command === undefined ? "no command" : `bad arguments for ${command}`);
}

function byKey(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Runs one command and returns its exit code. `check` reports a settings file it can't load (bad
 * syntax, a duplicate, a key outside its layer) as one problem, and says on stderr that it stopped there.
 * It notes each old level name after the problems (`note renamed-level: …`); a note alone exits 0.
 */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env): number {
  let args: ConfigArgs;
  try {
    args = parseConfigArgs(argv);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-config: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    const l = layout(env);
    const c = loadConfig(args.workspace, l);
    if (args.command === "show") {
      const keys = [...c.values.keys()].sort(byKey);
      const lines = keys.map((key) => {
        const entry = c.values.get(key);
        return `${key} = ${entry?.value ?? ""}  (${entry?.source ?? ""})`;
      });
      process.stdout.write(lines.map((line) => `${line}\n`).join(""));
      return 0;
    }
    if (args.command === "get") {
      const entry = c.values.get(args.key ?? "");
      if (!entry) {
        process.stderr.write(`factory-config: not-set: ${args.key ?? ""}\n`);
        return 1;
      }
      process.stdout.write(`${entry.value}\n`);
      return 0;
    }
    const problems = validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot));
    const notes = c.renamed.map((r) => `note renamed-level: ${r.key} = ${r.from} → ${r.to}  (${r.source})`);
    process.stdout.write([...problems, ...notes].map((p) => `${p}\n`).join(""));
    return problems.length === 0 ? 0 : 1;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    if (args.command === "check" && e.exitCode !== 64) {
      process.stdout.write(`${e.code}: ${e.message}\n`);
      process.stderr.write(
        "factory-config: check stops at the first problem of this kind; fix it and run check again\n",
      );
      return 1;
    }
    process.stderr.write(`factory-config: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
