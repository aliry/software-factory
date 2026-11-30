import { chmodSync, copyFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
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
   * The version `<cli> --version` prints, in that CLI's words. Only Claude's stand-in handles
   * `--version` (as `<version> (Claude Code)`; `installFakeClaude` gives `VERIFIED_CLAUDE` when it
   * is left out); the others ignore it.
   */
  version?: string;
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
  /** What the CLI writes before the shared work. */
  start(argv: string[], b: B): void;
  /** What the CLI writes after the shared work. */
  end(argv: string[], b: B): void;
}

/** Each stand-in CLI's behaviour: the shared one, and what that CLI's own part reads. */
export interface StandInBehaviors {
  claude: FakeBehavior;
  copilot: StandInBehavior;
}

const HERE = dirname(fileURLToPath(import.meta.url));

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Puts a stand-in `cli` into `bin` (a new temp folder by default): a sh shim `<cli>` that runs a
 * copy of `stand-in-impl.ts` for that CLI, a copy of `stand-in-<cli>.ts`, and `<cli>.behavior.json`.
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
  writeFileSync(join(bin, `${cli}.behavior.json`), `${JSON.stringify(b)}\n`);
  const shim = join(bin, cli);
  writeFileSync(shim, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(impl)} ${cli} "$@"\n`);
  chmodSync(shim, 0o755);
  return bin;
}
