import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { builderRoles } from "../run/roles.ts";
import { ENGINES } from "../engines/index.ts";
import {
  CAP_KEYS,
  PACE_KEYS,
  SIZES,
  byKey,
  configNotes,
  floorOf,
  honouredCap,
  knownRoles,
  loadConfig,
  paceLines,
  profileBudgetNote,
  shownValue,
  validate,
} from "./resolve.ts";
import type { CapKey, Effective } from "./resolve.ts";
import { readWindow } from "./window.ts";

export const USAGE = "usage: factory-config show|get <key>|check [--size <size>] [--workspace <dir>]";

export interface ConfigArgs {
  command: "show" | "get" | "check";
  key?: string;
  /** A piece of work's size, which fills the budgets and the fix-round cap in place of the project's. */
  size?: string;
  workspace: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/**
 * The workspace defaults to the current folder. `--size` is `small`, `medium` or `large`. Throws `usage`
 * (exit 64) on anything else.
 */
export function parseConfigArgs(argv: string[]): ConfigArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { workspace: { type: "string" }, size: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const workspace = resolve(parsed.values.workspace ?? ".");
  const { size } = parsed.values;
  if (size !== undefined && !SIZES.includes(size)) throw usage(`--size is small, medium or large, not ${size}`);
  const sized = size === undefined ? {} : { size };
  const [command, ...rest] = parsed.positionals;
  if ((command === "show" || command === "check") && rest.length === 0) return { command, ...sized, workspace };
  if (command === "get" && rest.length === 1 && rest[0]) return { command, key: rest[0], ...sized, workspace };
  throw usage(command === undefined ? "no command" : `bad arguments for ${command}`);
}

function capKey(key: string): CapKey | undefined {
  return CAP_KEYS.find((k) => k === key);
}

/**
 * A key's value and source as `show` and `get` print them: a cap as `honouredCap` gives it (R123), its
 * source the ceiling's with `, clamped` when the ceiling won under `auto`; under `off` as it resolved,
 * though the runner holds committing runs to one whatever the builders cap says; any other key as it
 * resolved.
 */
function shown(c: Effective, key: string): { value: string; source: string } | undefined {
  const entry = c.values.get(key);
  const cap = capKey(key);
  if (entry === undefined || cap === undefined) return entry;
  const honoured = honouredCap(c, cap);
  return honoured.clamped ? { value: String(honoured.value), source: `${honoured.source}, clamped` } : entry;
}

/**
 * `show`'s annotation of a key: its source; for a library role's model or effort, `; floor <value>`
 * (spec 6.3); for a pace key with a strict value whose lines differ, `; the strictest of <source> <value>, …`,
 * each line highest first (R184); for a project's `run-budget` line, `; the profile's <n>` (spec 6.3).
 */
function annotation(c: Effective, key: string, source: string): string {
  const budget = profileBudgetNote(c, key);
  if (budget !== undefined) return `${source}; ${budget}`;
  if (PACE_KEYS.some((k) => k === key) && key !== "security.prompt-files") {
    const lines = paceLines(c, key);
    if (new Set(lines.map((l) => l.value)).size < 2) return source;
    return `${source}; the strictest of ${lines.map((l) => `${l.source} ${l.value}`).join(", ")}`;
  }
  const [, role = "", attr] = /^roles\.([^.]+)\.(model|effort)$/.exec(key) ?? [];
  const floor = attr === undefined ? undefined : floorOf(c.layers.defaults, role);
  if (floor === undefined) return source;
  return `${source}; floor ${attr === "model" ? floor.model : floor.effort}`;
}

/**
 * Runs one command and returns its exit code. `check` reports a settings file it can't load (bad
 * syntax, a duplicate, a key outside its layer) as one problem, and says on stderr that it stopped there.
 * It reports a malformed autonomy window, which the other commands ignore, as `bad-window:
 * autonomy-window:<line>` (R77). It notes each old level name after the problems (`note renamed-level:
 * …`), each old key name (`note renamed-key: …`) and each table id an enabled role uses with no
 * verified efforts (`note effort-unverified: …`), a shape that no longer turns a check off (`note
 * shape-unbarred: …`) and the parallel notes, all from `configNotes`; a note alone exits 0. `show` and
 * `get` print a cap the runner clamps as it honours it (R123); `show` adds a library role's floor to its
 * model and effort (spec 6.3), each pace key's lines where they differ (R184), and the profile's figure
 * beside a project's budget (spec 6.3). The reserve's three lines (`reserve.at`, `reserve.engines`,
 * `engines.claude.account`, spec 5.6.7) print as any key does, each with its source (spec 6.3).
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
    const c = loadConfig(args.workspace, l, args.size === undefined ? {} : { size: args.size });
    if (args.command === "show") {
      const keys = [...c.values.keys()].sort(byKey);
      const lines = keys.map((key) => {
        const entry = shown(c, key);
        return `${key} = ${shownValue(key, entry?.value ?? "")}  (${annotation(c, key, entry?.source ?? "")})`;
      });
      process.stdout.write(lines.map((line) => `${line}\n`).join(""));
      return 0;
    }
    if (args.command === "get") {
      const entry = shown(c, args.key ?? "");
      if (!entry) {
        process.stderr.write(`factory-config: not-set: ${args.key ?? ""}\n`);
        return 1;
      }
      process.stdout.write(`${shownValue(args.key ?? "", entry.value)}\n`);
      return 0;
    }
    const problems = validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot), ENGINES);
    const { problem } = readWindow(c.workspace, new Date());
    if (problem !== undefined) problems.push(`bad-window: ${problem}`);
    const notes = configNotes(c, ENGINES);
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
