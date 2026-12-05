import type { Effective, Effort } from "../config/resolve.ts";
import type { Layout } from "../lib/paths.ts";
import type { WorkersFolder } from "../run/integrity.ts";

/** The task prompt every worker gets; the brief itself is staged as a file. */
export const BRIEF_PROMPT = "Your brief is .factory-input/brief.md. Read it first; it is your task.";

/** The usage counts an engine may report besides a cost. */
export const USAGE_KEYS = ["premium-requests", "ai-credits"] as const;
export type UsageKey = (typeof USAGE_KEYS)[number];

/** The units a run's budget may be set in (spec 5.6.3). */
export const BUDGET_UNITS = ["tokens", "premium-requests"] as const;
export type BudgetUnit = (typeof BUDGET_UNITS)[number];

/** A run's running total of its spending, fed each event of its log as it comes (spec 5.6.3, call 38). */
export interface Meter {
  /** One event of the log: its parsed object, or its line's text. Reads numbers only, never text. */
  line(event: unknown): void;
  total(): Partial<Record<BudgetUnit, number>>;
}

/** What an engine's name may look like. */
export const ENGINE_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** One worker's run, as an engine sees it. */
export interface EngineRun {
  /** The engine's own id for the model. */
  modelId: string;
  effort: Effort;
  clone: string;
  runTmp: string;
  /** The role prompt's file in the clone. */
  roleFile: string;
  sessionId: string;
  /**
   * A steerable run's (spec 5.6.4): the prompt goes on the worker's standard input, never as an
   * argument. Absent or false for every other run.
   */
  steered?: boolean;
}

/** A file the engine puts in place before the worker starts. */
export interface StagedFile {
  path: string;
  text: string;
  readOnly: boolean;
}

/** What an engine's worker needs of the sandbox beyond what every worker gets. */
export interface EngineSandbox {
  writable: string[];
  allowBack: string[];
  readOnly: { literals: string[]; subpaths: string[]; except: string[] };
  denied: string[];
}

export interface Outcome {
  state: "done" | "failed" | "stopped-limit";
  /** A code, never content. */
  reason: string;
  /** ISO 8601 with an offset. */
  resetsAt?: string;
  sessionId?: string;
  numTurns?: number;
  costUsd?: number;
  usage?: Partial<Record<UsageKey, number>>;
  otherModels?: string[];
}

export type Ready = "ok" | "no-program" | "missing" | "unusable";

export interface Readiness {
  state: Ready;
  /** "" when ok; never file content. */
  why: string;
}

/** A command the runner runs before the worker (a login, say), and what it gets. */
export interface LoginStep {
  argv: string[];
  env: Record<string, string>;
  stdin: string;
  /** The folder it runs in: never the clone, whose committed files it must not find. */
  cwd: string;
}

/** The account check's reach (spec 5.6.7): one `auth status` call, and what its probe recorded (Q34). */
export interface ClaudeAccountIo {
  /** `<command> auth status` in `env`, killed after `capMs`: its exit and stdout, or `timeout`. */
  authStatus(env: NodeJS.ProcessEnv, capMs: number): { exit: number | null; stdout: string } | "timeout";
  /** Whether a folder's account fields can't be written by its owner (Q34's `account` PASS). */
  readonly fieldsUnwritable: boolean;
  /** The `authMethod` values that are an API key's (Q34's `method` PASS); never `none` or `claude.ai`. */
  readonly apiAuthMethods: readonly string[];
}

/** A worker's CLI: everything the runner, `factory-init` and the settings need to know of it. */
export interface Engine {
  readonly name: string;
  readonly command: string;
  /**
   * The program the worker runs, by its absolute path, as found on `workerEnv`'s `PATH`; undefined
   * when there is none. Without it the worker runs `command`, found by the sandboxed exec.
   */
  program?(workerEnv: NodeJS.ProcessEnv): string | undefined;
  readonly title: string;
  readonly verifiedVersion: string;
  /** Patterns of the program's real paths the sandbox lets the worker exec. */
  readonly execPatterns: readonly string[];
  readonly modelTable: boolean;
  modelId(c: Effective, model: string): string | undefined;
  floorHolds(model: string, id: string): boolean;
  effortsFor(id: string): readonly Effort[] | undefined;
  args(r: EngineRun): string[];
  stage(r: EngineRun, prompt: string): StagedFile[];
  controlEnv(r: EngineRun, l: Layout): Record<string, string>;
  readonly secretEnv: readonly string[];
  sandbox(r: EngineRun, l: Layout): EngineSandbox;
  /** The owner's folders and files of this engine a worker never gets; a trailing `*` names a prefix. */
  ownerPrivate(home: string): string[];
  workersFolder(l: Layout): WorkersFolder | undefined;
  /**
   * The environment a check of the owner's (a version, a login) runs `command` in. `scratch` is a
   * fresh absolute folder of that check's own, removed after it: an engine that keeps state in a
   * home of its own (Copilot) puts that home there, never the owner's.
   */
  checkEnv(l: Layout, env: NodeJS.ProcessEnv, scratch: string): NodeJS.ProcessEnv;
  /** `env` is the owner's; `workerEnv` is it with the worker's `PATH`. */
  setupLines(l: Layout, env: NodeJS.ProcessEnv, workerEnv: NodeJS.ProcessEnv): string[];
  /** `workerEnv`'s PATH is the worker's. */
  ready?(l: Layout, workerEnv: NodeJS.ProcessEnv): Readiness;
  beforeWorker?(r: EngineRun, l: Layout, env: NodeJS.ProcessEnv): LoginStep;
  scrub(r: Pick<EngineRun, "runTmp">): string[];
  /**
   * Whether the workers' login is the coordinator's account (spec 5.6.7, the reserve's `auto`):
   * `shared`, `separate`, or `unknown` when it can't tell. `ownerEnv` is the coordinator's
   * environment. Only an engine whose workers can share the coordinator's subscription has it.
   */
  sharesCoordinator?(l: Layout, ownerEnv: NodeJS.ProcessEnv, io?: ClaudeAccountIo): "shared" | "separate" | "unknown";
  readonly usageFile?: string;
  /**
   * Whether the engine's events reach the log while its worker runs, so a silent log means
   * something (spec 5.6.2): `true` only on its probe's `silence` PASS (Q30, C21; R149).
   */
  readonly stallMeaningful: boolean;
  /**
   * Whether a run of a role that makes can be steered through its standard input (spec 5.6.4):
   * `true` only on its probe's `steering` PASS (Q31, C22; R149).
   */
  readonly steerable: boolean;
  /** The units its meter counts while a run runs: only those its probe's `meter` PASS names (R149). */
  readonly metered: readonly BudgetUnit[];
  /** A fresh meter for one run. */
  meter(): Meter;
  /** The run's own account at its end, from its log and usage file; empty when it has none. */
  finalAccount(o: { log: string[]; usage?: string }): Partial<Record<BudgetUnit, number>>;
  classify(o: { exit: number | null; log: string[]; stderr: string; usage?: string; now: Date; modelId: string }): Outcome;
}
