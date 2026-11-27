import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistered, useRecordedRepo } from "../config/repo-record.ts";
import { loadConfig } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { layout } from "../lib/paths.ts";
import { checkUpgradeState } from "../upgrade/state.ts";
import type { Effective } from "../config/resolve.ts";
import { loadPatterns } from "./patterns.ts";
import { baseText, resolveCommit } from "./repo.ts";
import { baseWords, resolveRange, scanRange, wordsIn } from "./scan.ts";

export const USAGE = "usage: factory-guard <range>|--base-words <commit>|--words <file> [--workspace <dir>]";

/**
 * A range to scan, or (`--base-words`) a commit whose hidden words to list, or (`--words`) a file
 * whose hidden words to list. `workspace` is absolute; the current folder when not given.
 */
export type GuardArgs =
  | { range: string; workspace: string }
  | { baseWords: string; workspace: string }
  | { words: string; workspace: string };

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/**
 * One range (`A..B`, `A...B` or one revision), `--base-words <commit>` or `--words <file>`, and an
 * optional workspace. Throws `usage` (exit 64).
 */
export function parseGuardArgs(argv: string[]): GuardArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { workspace: { type: "string" }, "base-words": { type: "string" }, words: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const workspace = resolve(parsed.values.workspace ?? ".");
  const baseWords = parsed.values["base-words"];
  const words = parsed.values.words;
  if (baseWords !== undefined && words !== undefined) throw usage("--base-words or --words, not both");
  if (words !== undefined) {
    if (words === "") throw usage("no file");
    if (parsed.positionals.length > 0) throw usage("a range or --words, not both");
    return { words, workspace };
  }
  if (baseWords !== undefined) {
    if (baseWords === "") throw usage("no commit");
    if (parsed.positionals.length > 0) throw usage("a range or --base-words, not both");
    return { baseWords, workspace };
  }
  const [range, ...rest] = parsed.positionals;
  if (range === undefined || range === "") throw usage("no range");
  if (rest.length > 0) throw usage("one range only");
  return { range, workspace };
}

/**
 * `--base-words`: one `base-word <phrase>` line per hidden phrase the commit's whole tracked tree
 * holds, then `base-ids <n>`, its count of id-shaped strings (design 4.9, step 3). These lists are
 * the plugin's and the coordinator's own; no file's text is printed. Reads `factory.md` only, never
 * `scenarios/` or `reviews/`.
 */
function printBaseWords(repo: string, rev: string, c: Effective, env: NodeJS.ProcessEnv): void {
  const commit = resolveCommit(repo, rev, env);
  const { words, ids } = baseWords(baseText(repo, [commit], env), c);
  process.stdout.write([...words.map((w) => `base-word ${w}\n`), `base-ids ${ids}\n`].join(""));
}

/**
 * `--words`: one `word <phrase>` line per hidden or brief-only phrase the file holds, less what
 * `guard.allow` lets through (R70), with no id count. No text of the file is printed. A file that
 * can't be read is `bad-file` (65).
 */
function printWords(file: string, c: Effective): void {
  let text: string;
  try {
    text = readFileSync(resolve(file), "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unreadable";
    throw new FactoryError("bad-file", `can't read the file (${code})`, 65);
  }
  process.stdout.write(wordsIn(text, c).map((w) => `word ${w}\n`).join(""));
}

/**
 * Scans the range of the factory's product repo and returns the exit code: 0 and
 * `guard: clean (<n> commits)`, or 1 and one `<kind>  <where>` line per hit (never the text that
 * matched); 64 on a usage error, a bad or empty range or no `factory.md`; 65 on a scenario file
 * that doesn't parse, a bad `factory-version`, or a workspace that needs an upgrade
 * (`upgrade-pending`) or is newer than this plugin (`workspace-newer`), a workspace `factory-init`
 * didn't make (`workspace-unregistered`), or a repo that isn't the one the workspace recorded
 * (`repo-unrecorded`, `repo-mismatch`); 70 when git or the guard itself fails. With `--base-words`,
 * lists the hidden words the commit holds and exits 0; 64 when it names no commit, 65 for a workspace
 * or a repo refused as a scan's are, 70 when git fails. With `--words`, lists the
 * hidden words a file holds and exits 0; 65 when the file can't be read. Neither list checks the
 * workspace's upgrades (R57).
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
    const l = layout(env);
    const loaded = loadConfig(args.workspace, l);
    if ("words" in args) {
      printWords(args.words, loaded);
      return 0;
    }
    // The modes that run git: only in a workspace factory-init made (ruling S13).
    checkRegistered(loaded.workspace, l);
    const named = loaded.values.get("repo")?.value;
    if (named === undefined) throw new FactoryError("no-repo", "factory.md names no repo", 65);
    // git runs in the repo only once it is the one the workspace recorded, and then in the recorded
    // path, never factory.md's string (rulings S11, S12).
    if ("baseWords" in args) {
      const { c, repo } = useRecordedRepo(loaded, named, env);
      printBaseWords(repo, args.baseWords, c, env);
      return 0;
    }
    // A range scan gates what reaches the repo: never from a workspace that needs an upgrade or
    // is newer than this plugin (R57). The word lists above are informational, and still work.
    checkUpgradeState(loaded.workspace, l.pluginRoot);
    const { c, repo } = useRecordedRepo(loaded, named, env);
    const { commits } = resolveRange(repo, args.range, env);
    // The workspace as loadConfig resolved it, and checked, never the name given (ruling S15).
    const hits = scanRange(repo, args.range, loadPatterns(c.workspace, c, env), env);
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
