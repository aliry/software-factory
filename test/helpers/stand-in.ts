import { chmodSync, copyFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { VERIFIED_COPILOT, copilotProgram } from "../../src/engines/copilot.ts";
import { ENGINES } from "../../src/engines/index.ts";
import { layout } from "../../src/lib/paths.ts";
import { workerPathOf } from "../../src/run/env.ts";
import type { FakeBehavior } from "./fake-claude.ts";
import { tempDir } from "./tmp.ts";

/** What a stand-in CLI does, whichever CLI it stands in for. Each field is optional; see `stand-in-impl.ts`. */
export interface StandInBehavior {
  /** Its exit code (0). */
  exit?: number;
  /** `.factory-output/report.md` (`STATUS: DONE` and a line); null writes none. */
  report?: string | null;
  /** A file it writes and commits in its folder. */
  commit?: { path: string; content: string };
  /** How long it sleeps before it ends. */
  sleepMs?: number;
  /**
   * A `/bin/sh -c` script it runs in its folder once its outputs are written, with its stdout and
   * stderr (the runner's pipes) and `$NODE` set to Node's path.
   */
  shell?: string;
  /** A path it waits for, before it ends. */
  waitFor?: string;
  /** Whether it ignores SIGTERM, as a stubborn worker would. */
  ignoreTerm?: boolean;
  /** Text it writes to stderr. */
  stderr?: string;
  /** Reads and writes it tries; each comes back in the record with whether it worked. */
  probes?: { op: "read" | "write"; path: string }[];
  /**
   * The version `<cli> --version` prints, in that CLI's words: Claude's as `<version> (Claude Code)`
   * (`installFakeClaude` gives `VERIFIED_CLAUDE` when it is left out), Copilot's as
   * `GitHub Copilot CLI <version>.` (verified C1; `VERIFIED_COPILOT` when left out).
   */
  version?: string;
}

/** What the stand-in `copilot` does: the shared behaviour, and Copilot's own. Each field is optional. */
export interface CopilotBehavior extends StandInBehavior {
  /**
   * The events a logged-in `-p` run prints on stdout: `test/fixtures/copilot/<events>.jsonl`
   * (`success`), all but the last line before the shared work, the last (the `result`) after it.
   * Null is the silent stand-in the probe tests drive through `shell`: a `-p` run checks no login,
   * prints no events and writes no usage file.
   */
  events?: string | null;
  /** What a logged-in `-p` run writes at `--usage-output-file`'s path: `<usage>.json` (`usage`); null writes none. */
  usage?: string | null;
  /**
   * What `login --with-token` does (exit 0): it reads stdin, writes what it was given to
   * `<COPILOT_HOME>/login-record.json` (`LoginRecord`, so a test also sees it has started), with
   * `echoToken` prints the token on its stdout and stderr, runs `shell` (a `/bin/sh -c` script, in
   * its cwd, with `$NODE` and the token in `$TOKEN`: a hostile login), sleeps `sleepMs`, and with
   * exit 0 writes the token to `<COPILOT_HOME>/config.json` in plain text (as C3 recorded). It
   * refuses (exit 1, no `config.json`) unless `<COPILOT_HOME>/settings.json` holds
   * `storeTokenPlaintext: true`: without it the real login would use the owner's Keychain.
   */
  login?: { exit: number; sleepMs?: number; echoToken?: boolean; shell?: string };
  /** A file `--version` writes its whole environment to, as JSON, before it prints the version. */
  versionEnvFile?: string;
  /**
   * A `/bin/sh -c` script `--version` runs next, in its cwd, its stdout and stderr the stand-in's
   * (so a process it leaves running holds the check's stdout), before it prints the version.
   */
  versionShell?: string;
  /** What `--version` prints instead of `GitHub Copilot CLI <version>.`, newline included. */
  versionText?: string;
}

/** What the stand-in `copilot`'s login writes to `<COPILOT_HOME>/login-record.json`. */
export interface LoginRecord {
  pid: number;
  cwd: string;
  env: Record<string, string>;
}

/** What a stand-in writes to `.factory-output/fake-record.json`. */
export interface StandInRecord {
  /** Its pid: the worker's, and its group's id (`sandbox-exec` and the shim exec it). */
  pid: number;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  /** Each file in `.factory-input/` by name, with its text. */
  inputs: Record<string, string>;
  probes: { op: "read" | "write"; path: string; ok: boolean }[];
}

/** A CLI's own part of its stand-in (`stand-in-<cli>.ts`): what it says around the shared work. */
export interface CliOutput<B extends StandInBehavior = StandInBehavior> {
  /** Handles a subcommand (such as `--version`) and exits; false for a worker run. */
  command(argv: string[], b: B): boolean;
  /**
   * True when the CLI refuses the run at its start (not logged in): the shared work then still
   * records what it got and runs `shell`, but neither commits nor writes a report.
   */
  refuses?(argv: string[], b: B): boolean;
  /** What the CLI writes before the shared work. */
  start(argv: string[], b: B): void;
  /** What the CLI writes after the shared work; a number is the exit code, over the behaviour's. */
  end(argv: string[], b: B): number | void;
}

/** Each stand-in CLI's behaviour: the shared one, and what that CLI's own part reads. */
export interface StandInBehaviors {
  claude: FakeBehavior;
  copilot: CopilotBehavior;
}

const HERE = dirname(fileURLToPath(import.meta.url));

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** A fixture's name: a word of `test/fixtures/copilot/`. */
const FIXTURE_NAME = /^[a-z0-9-]+$/;

/**
 * Copies into `bin` the Copilot fixtures `b` names (and `not-logged-in.jsonl`), and gives the
 * behaviour its default version.
 */
function copilotBehavior(b: CopilotBehavior, bin: string): CopilotBehavior {
  const events = b.events === undefined ? "success" : b.events;
  const usage = b.usage === undefined ? "usage" : b.usage;
  for (const name of [events, usage]) {
    if (name !== null && !FIXTURE_NAME.test(name)) throw new Error(`not a fixture's name: ${name}`);
  }
  const names = events === null ? [] : [`${events}.jsonl`, "not-logged-in.jsonl", ...(usage === null ? [] : [`${usage}.json`])];
  for (const name of names) copyFileSync(join(HERE, "../fixtures/copilot", name), join(bin, name));
  return { version: VERIFIED_COPILOT, ...b };
}

/**
 * Puts a stand-in `cli` into `bin` (a new temp folder by default): a sh shim `<cli>` that runs a
 * copy of `stand-in-impl.ts` for that CLI, a copy of `stand-in-<cli>.ts`, and `<cli>.behavior.json`
 * (for `copilot`, also the event and usage fixtures its behaviour names).
 * The copies sit beside the shim, outside the plugin's source, which the workers' sandbox denies.
 * Returns `bin`; put it first on `PATH`.
 */
export function installStandIn<C extends keyof StandInBehaviors>(
  t: TestContext,
  cli: C,
  b: StandInBehaviors[C],
  bin: string = tempDir(t),
): string {
  const impl = join(bin, "stand-in-impl.ts");
  copyFileSync(join(HERE, "stand-in-impl.ts"), impl);
  copyFileSync(join(HERE, `stand-in-${cli}.ts`), join(bin, `stand-in-${cli}.ts`));
  const behavior: StandInBehavior = cli === "copilot" ? copilotBehavior(b as CopilotBehavior, bin) : b;
  writeFileSync(join(bin, `${cli}.behavior.json`), `${JSON.stringify(behavior)}\n`);
  const shim = join(bin, cli);
  writeFileSync(shim, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(impl)} ${cli} "$@"\n`);
  chmodSync(shim, 0o755);
  return bin;
}

/** The `copilot` factory-init's version check would run for `env`: found on the worker's `PATH`. */
export function workerCopilot(env: NodeJS.ProcessEnv): string | undefined {
  return copilotProgram({ PATH: workerPathOf(layout(env), env, ENGINES) });
}
