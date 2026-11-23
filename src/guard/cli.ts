import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { loadPatterns } from "./patterns.ts";
import { resolveRange, scanRange } from "./scan.ts";

export const USAGE = "usage: factory-guard <range> [--workspace <dir>]";

export interface GuardArgs {
  range: string;
  /** Absolute; the current folder when not given. */
  workspace: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** One range (`A..B`, `A...B` or one revision) and an optional workspace. Throws `usage` (exit 64). */
export function parseGuardArgs(argv: string[]): GuardArgs {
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
  const [range, ...rest] = parsed.positionals;
  if (range === undefined || range === "") throw usage("no range");
  if (rest.length > 0) throw usage("one range only");
  return { range, workspace: resolve(parsed.values.workspace ?? ".") };
}

/**
 * Scans the range of the factory's product repo and returns the exit code: 0 and
 * `guard: clean (<n> commits)`, or 1 and one `<kind>  <where>` line per hit (never the text that
 * matched); 64 on a usage error, a bad or empty range or no `factory.md`; 65 on a scenario file
 * that doesn't parse; 70 when git or the guard itself fails.
 */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env): number {
  let args: GuardArgs;
  try {
    args = parseGuardArgs(argv);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-guard: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    const c = loadConfig(args.workspace, layout(env));
    const repo = c.values.get("repo")?.value;
    if (repo === undefined) throw new FactoryError("no-repo", "factory.md names no repo", 65);
    const { commits } = resolveRange(repo, args.range, env);
    const hits = scanRange(repo, args.range, loadPatterns(args.workspace, c, ""), c, env);
    if (hits.length === 0) {
      process.stdout.write(`guard: clean (${commits.length} commits)\n`);
      return 0;
    }
    process.stdout.write(hits.map((h) => `${h.kind}  ${h.where}\n`).join(""));
    process.stderr.write(`factory-guard: ${hits.length} hit(s) in ${commits.length} commits\n`);
    return 1;
  } catch (e) {
    // Never exit 1 (hits) or 0 for a failure: an unforeseen error is `internal-error`, exit 70,
    // in one line that names its code only.
    const err =
      e instanceof FactoryError
        ? e
        : new FactoryError("internal-error", (e as NodeJS.ErrnoException).code ?? "unexpected error", 70);
    process.stderr.write(`factory-guard: ${err.code}: ${err.message}\n`);
    return err.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
