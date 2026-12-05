import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { ALLOWED_MODEL, EFFORTS } from "../config/resolve.ts";
import { realpathLoose } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { shellWord } from "../lib/shell.ts";
import { passedEnv } from "../run/env.ts";
import { BRIEF_PROMPT } from "./engine.ts";
import type { BudgetUnit, ClaudeAccountIo, Engine, Meter, Outcome } from "./engine.ts";
import { isoInZone, localZone, parseReset } from "./reset.ts";

export type { ClaudeAccountIo } from "./engine.ts";

/**
 * The `claude` arguments for a worker. The role prompt goes in by file (verified Q5), and R5's
 * permission flags work under `-p` (verified Q7). The model must be at the floor or above (R10):
 * anything else throws `model-below-floor` (exit 65), and `--fallback-model` is never passed.
 * The effort always goes in, and must be a known one (`bad-effort`, exit 65). A steered run's
 * (spec 5.6.4) takes `--input-format stream-json` where `BRIEF_PROMPT` was: its prompt comes on
 * its standard input, as Q31 ran it.
 */
export function claudeArgs(o: { model: string; effort: string; promptFile: string; steered?: boolean }): string[] {
  if (!ALLOWED_MODEL.test(o.model)) {
    throw new FactoryError("model-below-floor", `model ${o.model} is below the floor`, 65);
  }
  if (!EFFORTS.some((e) => e === o.effort)) {
    throw new FactoryError("bad-effort", `effort ${o.effort} is not one of ${EFFORTS.join("|")}`, 65);
  }
  return [
    "-p",
    "--model",
    o.model,
    "--effort",
    o.effort,
    "--permission-mode",
    "auto",
    "--permission-prompts",
    "none",
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--append-system-prompt-file",
    o.promptFile,
    "--output-format",
    "stream-json",
    "--verbose",
    ...(o.steered === true ? ["--input-format", "stream-json"] : [BRIEF_PROMPT]),
  ];
}

/**
 * The usage-limit texts of an error `result` (verified Q12): `You've hit your <limit> · resets …`,
 * in either apostrophe, and the related phrases the binary carries. A fallback only: the
 * structured `rate_limit_event` comes first.
 */
export const LIMIT_PATTERNS: readonly RegExp[] = [
  /You['’]ve hit your [^·]*limit/,
  /usage limit reached/i,
  /You['’]ve reached your [^·]*limit/,
  /You['’]re out of usage credits/,
];

/** An error `result` that starts this way is a missing login, never a limit (verified Q10). */
export const NOT_LOGGED_IN = /^Not logged in/;

/** What a reason or a session id may look like, so no content reaches the run record. */
const CODE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const SESSION_ID = /^[A-Za-z0-9-]{1,128}$/;

export type Json = Record<string, unknown>;

export function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A log line's JSON object, or undefined when it isn't one. */
export function parseLine(line: string): Json | undefined {
  if (!line.startsWith("{")) return undefined;
  try {
    const v: unknown = JSON.parse(line);
    return isObject(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function sessionOf(e: Json | undefined): string | undefined {
  const id = e?.session_id;
  return typeof id === "string" && SESSION_ID.test(id) ? id : undefined;
}

/** The largest distance from the epoch, in ms, that a Date can hold. */
const MAX_DATE_MS = 8.64e15;

export function finiteNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/**
 * The run's outcome, from claude's exit code, its stream-json log and its stderr. Success or
 * failure comes from the last `result` event's `is_error`, never its `subtype` (verified Q6).
 * An error result is a usage limit when the last `rate_limit_event` was `rejected`, or its text
 * says so (verified Q12), and a missing login when its text says that (verified Q10). A
 * `sandbox_apply` failure in stderr means the runner itself was already in a sandbox.
 */
export function classify(exit: number | null, logLines: string[], stderr: string, now: Date): Outcome {
  if (stderr.includes("sandbox_apply")) return { state: "failed", reason: "nested-sandbox" };
  let init: Json | undefined;
  let result: Json | undefined;
  let rateLimit: Json | undefined;
  for (const line of logLines) {
    const e = parseLine(line.trim());
    if (e?.type === "system" && e.subtype === "init") init = e;
    else if (e?.type === "result") result = e;
    else if (e?.type === "rate_limit_event") rateLimit = rateLimitInfo(e);
  }
  const details: Pick<Outcome, "sessionId" | "numTurns" | "costUsd"> = {};
  const sessionId = sessionOf(result) ?? sessionOf(init);
  const numTurns = finiteNumber(result?.num_turns);
  const costUsd = finiteNumber(result?.total_cost_usd);
  if (sessionId !== undefined) details.sessionId = sessionId;
  if (numTurns !== undefined) details.numTurns = numTurns;
  if (costUsd !== undefined) details.costUsd = costUsd;

  if (!result) return { state: "failed", reason: "no-result", ...details };
  if (result.is_error === true) {
    const text = typeof result.result === "string" ? result.result : "";
    if (NOT_LOGGED_IN.test(text)) return { state: "failed", reason: "not-logged-in", ...details };
    const rejected = rateLimit?.status === "rejected";
    if (rejected || LIMIT_PATTERNS.some((p) => p.test(text))) {
      const epoch = rejected ? finiteNumber(rateLimit?.resetsAt) : undefined;
      // An epoch outside what a Date can hold counts as absent (Intl would throw on it).
      const ms = epoch !== undefined && Math.abs(epoch * 1000) <= MAX_DATE_MS ? epoch * 1000 : undefined;
      const resetsAt = ms !== undefined ? isoInZone(ms, localZone()) : parseReset(text, now);
      return { state: "stopped-limit", reason: "usage-limit", ...(resetsAt ? { resetsAt } : {}), ...details };
    }
    const named = result.subtype !== "success" ? result.subtype : result.terminal_reason;
    return { state: "failed", reason: typeof named === "string" && CODE.test(named) ? named : "is-error", ...details };
  }
  if (exit === 0) return { state: "done", reason: "success", ...details };
  return { state: "failed", reason: exit === null ? "killed" : `exit-${exit}`, ...details };
}

// ---------------------------------------------------------------------------------------------
// The sandbox's places

/**
 * What Claude Code itself writes outside its config folder, its temp folder and its log folder:
 * the login Keychain (it refreshes its token there with `security add-generic-password -U`) and
 * the version locks (the one denial verified Q11 observed). Never the binary's own folder,
 * `~/.local/share/claude/versions/`, which stays read-only.
 */
export function claudeWritable(home: string): string[] {
  return [join(home, "Library/Keychains"), join(home, ".local/state/claude/locks")];
}

/**
 * What Claude Code loads from its config folder as instructions or settings (its user memory,
 * skills, agents, commands, rules, hooks, output styles, plugins and settings): in the workers'
 * folder these are write-denied, so a worker can't plant instructions for the workers after it.
 * Files, then folders, relative to the folder. The sandbox matches them in any case, as the file
 * system does.
 */
export const WORKER_INSTRUCTION_FILES: readonly string[] = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  "settings.json",
  "settings.local.json",
];
export const WORKER_INSTRUCTION_FOLDERS: readonly string[] = [
  "skills",
  "agents",
  "commands",
  "rules",
  "hooks",
  "output-styles",
  "plugins",
];

/**
 * The one place under the denied folders that Claude Code writes itself during a run (verified
 * Q8): a built-in plugin's state, `plugins/store/`. Its other writes there (`.claude.json`,
 * `sessions/`, `session-env/`, `cache/`, `projects/`) are outside every denied name.
 */
export const WORKER_PLUGIN_STATE = "plugins/store";

/** Claude Code's cache folder. It holds a log folder per working folder, every session's (verified Q14). */
export function claudeCacheRoot(home: string): string {
  return join(home, "Library/Caches/claude-cli-nodejs");
}

/** Java's `String.hashCode` of `s`, over its UTF-16 code units: the hash in a long log folder's name. */
function javaHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return h;
}

/**
 * The worker's own log folder in `claudeCacheRoot`, by its exact name. Claude Code names it after
 * its working folder, the clone: every character outside `[a-zA-Z0-9]` becomes `-`, and a name
 * past 200 characters is cut there and given `-<hash>`, the absolute value of the working folder's
 * Java-style string hash in base 36. No environment variable moves the folder on macOS (from the
 * binary, verified Q14; the trial's Q11 re-run confirms it).
 */
export function claudeLogFolder(home: string, clone: string): string {
  const cwd = realpathLoose(clone);
  const name = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  const folder = name.length <= 200 ? name : `${name.slice(0, 200)}-${Math.abs(javaHash(cwd)).toString(36)}`;
  return join(claudeCacheRoot(realpathLoose(home)), folder);
}

// ---------------------------------------------------------------------------------------------
// The workers' login

/**
 * R6's controls, which the runner sets itself and never inherits: the workers' Claude folder, no
 * auto memory, no updater, and Claude's temp folder in the run's own. `CLAUDE_CODE_RETRY_WATCHDOG`
 * is never set (verified Q12), so a usage limit ends the run.
 */
export const CLAUDE_CONTROL_ENV = [
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
  "DISABLE_AUTOUPDATER",
  "CLAUDE_CODE_TMPDIR",
] as const;

/** The Claude Code version this plugin's behavior was verified on (`docs/verified-cli.md`'s header). */
export const VERIFIED_CLAUDE = "2.1.332";

/**
 * The environment of the login check: a worker's (`passedEnv`: `PASSED_ENV` from `env`, `USER`
 * filled in from the account when unset, verified Q10) and the workers' `CLAUDE_CONFIG_DIR`. None
 * of the owner's other variables reach it, so a key or token in theirs (`ANTHROPIC_API_KEY`, say)
 * can't make the workers look logged in.
 */
export function loginCheckEnv(l: Layout, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...passedEnv(env), CLAUDE_CONFIG_DIR: l.workerClaudeDir };
}

/**
 * Whether the workers' own Claude login exists (R4, verified Q9): `claude auth status`, in the
 * workers' environment (`loginCheckEnv`), exits 0 with `"loggedIn": true` when it does,
 * and 1 with `"loggedIn": false` when it doesn't. Anything else is `unknown`. A folder that isn't
 * there yet is `missing` without running claude. Its output is read for that one field and
 * dropped: it names the account.
 */
export function workerLoggedIn(l: Layout, env: NodeJS.ProcessEnv): "ok" | "missing" | "unknown" {
  if (!existsSync(l.workerClaudeDir)) return "missing";
  const r = spawnSync("claude", ["auth", "status"], {
    env: loginCheckEnv(l, env),
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
  });
  if (r.error || r.status === null) return "unknown";
  let loggedIn: unknown;
  try {
    const data: unknown = JSON.parse(r.stdout);
    loggedIn = isObject(data) ? data.loggedIn : undefined;
  } catch {
    return "unknown";
  }
  if (r.status === 0 && loggedIn === true) return "ok";
  if (r.status === 1 && loggedIn === false) return "missing";
  return "unknown";
}

/** The command that logs the workers in, for the owner to run in their own terminal (verified Q9). */
export function loginCommand(l: Layout): string {
  return `CLAUDE_CONFIG_DIR=${shellWord(l.workerClaudeDir)} claude auth login --claudeai`;
}

/**
 * The `check worker-login:` line, and, unless the login is ok, the login command for the owner to
 * run in a terminal of their own.
 */
function loginLines(l: Layout, env: NodeJS.ProcessEnv): string[] {
  const login = workerLoggedIn(l, env);
  const out = [`check worker-login: ${login}`];
  if (login !== "ok") {
    out.push("  the workers have a login of their own; the owner runs this in a terminal:");
    out.push(`  ${loginCommand(l)}`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The reserve's account and reading (spec 5.6.7; Q34)

/**
 * Whether a config folder's account fields can't be written by its owner, so that two folders
 * naming different accounts are two accounts. Q34's `account` FAIL (2026-12-03,
 * docs/verified-cli.md): a folder's `.claude.json` names what `auth status` prints, so a difference
 * proves nothing and `auto` never decides `separate` on it.
 */
export const ACCOUNT_FIELDS_UNWRITABLE = false;

/**
 * The `authMethod` values of an API key's login, which never draws on the subscription. Q34's
 * `method` FAIL (2026-12-03, docs/verified-cli.md, `api-auth-methods: none`): none is known.
 */
export const API_AUTH_METHODS: readonly string[] = [];

/**
 * The `rate_limit_event` statuses the strict reading takes: the three the spec names and those
 * Q34's `statuses` line recorded (2026-12-03, docs/verified-cli.md: `allowed`).
 */
export const RATE_LIMIT_STATUSES: readonly string[] = ["allowed", "allowed_warning", "rejected"];

/** The `auth status` fields `auto` compares between the two folders (Q34). */
const ACCOUNT_FIELDS = ["email", "orgId"] as const;

/** How long one `auth status` call may take. */
const AUTH_STATUS_CAP_MS = 60_000;

/** The account check's real reach: `claude auth status`, and Q34's constants. */
export const claudeAccountIo: ClaudeAccountIo = {
  authStatus(env, capMs) {
    const r = spawnSync("claude", ["auth", "status"], {
      env,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: capMs,
      killSignal: "SIGKILL",
    });
    const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ETIMEDOUT") return "timeout";
    return { exit: r.error ? null : r.status, stdout: typeof r.stdout === "string" ? r.stdout : "" };
  },
  fieldsUnwritable: ACCOUNT_FIELDS_UNWRITABLE,
  apiAuthMethods: API_AUTH_METHODS,
};

/** One side's `auth status` as an object, when it exited 0 with one; anything else is none. */
function statusObject(io: ClaudeAccountIo, env: NodeJS.ProcessEnv): Json | undefined {
  const r = io.authStatus(env, AUTH_STATUS_CAP_MS);
  if (r === "timeout" || r.exit !== 0) return undefined;
  try {
    const data: unknown = JSON.parse(r.stdout);
    return isObject(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the workers' login is the coordinator's account (spec 5.6.7's `auto`). The coordinator's
 * side runs in `ownerEnv` as it is; an `authMethod` of an API key's (`io.apiAuthMethods`) is
 * `separate`, and anything but `claude.ai` is `unknown`. The workers' side runs in
 * `loginCheckEnv`. Both must name each compared field; the same values are `shared`, and different
 * ones `separate` only when the fields can't be written (`io.fieldsUnwritable`), else `shared`.
 * Neither side's output is kept, logged or thrown: it names the account.
 */
export function claudeSharesCoordinator(
  l: Layout,
  ownerEnv: NodeJS.ProcessEnv,
  io: ClaudeAccountIo = claudeAccountIo,
): "shared" | "separate" | "unknown" {
  if (!existsSync(l.workerClaudeDir)) return "unknown";
  const owner = statusObject(io, ownerEnv);
  const method = owner?.authMethod;
  if (owner === undefined || typeof method !== "string") return "unknown";
  if (method !== "none" && method !== "claude.ai" && io.apiAuthMethods.includes(method)) return "separate";
  if (method !== "claude.ai") return "unknown";
  const workers = statusObject(io, loginCheckEnv(l, ownerEnv));
  if (workers === undefined) return "unknown";
  let same = true;
  for (const field of ACCOUNT_FIELDS) {
    const a = owner[field];
    const b = workers[field];
    if (typeof a !== "string" || a === "" || typeof b !== "string" || b === "") return "unknown";
    if (a !== b) same = false;
  }
  if (same) return "shared";
  return io.fieldsUnwritable ? "separate" : "shared";
}

/** A top-level `rate_limit_event`'s `rate_limit_info`, when it is an object. */
export function rateLimitInfo(e: Json): Json | undefined {
  return e.type === "rate_limit_event" && isObject(e.rate_limit_info) ? e.rate_limit_info : undefined;
}

/** One window of the strict reading: its share used (0 to 1), its reset (Unix seconds) and status. */
export interface Window {
  utilization: number;
  resetsAt: number;
  status: string;
}

/** The strict reading of one `rate_limit_event` (spec 5.6.7): its status and both windows. */
export interface RateLimitReading {
  status: string;
  fiveHour: Window;
  sevenDay: Window;
}

const knownStatus = (v: unknown): v is string => typeof v === "string" && RATE_LIMIT_STATUSES.includes(v);

function windowOf(v: unknown): Window | undefined {
  if (!isObject(v)) return undefined;
  const { utilization, resetsAt, status } = v;
  if (typeof utilization !== "number" || !(utilization >= 0 && utilization <= 1)) return undefined;
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt) || resetsAt < 0 || resetsAt * 1000 > MAX_DATE_MS) return undefined;
  if (!knownStatus(status)) return undefined;
  return { utilization, resetsAt, status };
}

/**
 * The strict reading of one log line (spec 5.6.7): undefined unless the line is itself a
 * `rate_limit_event` (the same JSON inside another event, a tool result say, is none); `unknown`
 * unless its info has a known top-level status and both unified windows, each well formed. It
 * gives those fields alone.
 */
export function readRateLimit(line: string): RateLimitReading | "unknown" | undefined {
  return rateLimitOf(parseLine(line.trim()));
}

/** `readRateLimit` of a line already parsed (`parseLine`'s value, or a line's text). */
export function rateLimitOf(event: unknown): RateLimitReading | "unknown" | undefined {
  const e = typeof event === "string" ? parseLine(event.trim()) : event;
  if (!isObject(e)) return undefined;
  if (e.type !== "rate_limit_event") return undefined;
  const info = rateLimitInfo(e);
  if (info === undefined || !knownStatus(info.status)) return "unknown";
  const windows = info.unifiedWindows;
  if (!isObject(windows)) return "unknown";
  const fiveHour = windowOf(windows.five_hour);
  const sevenDay = windowOf(windows.seven_day);
  if (fiveHour === undefined || sevenDay === undefined) return "unknown";
  return { status: info.status, fiveHour, sevenDay };
}

// ---------------------------------------------------------------------------------------------
// The meter (spec 5.6.3, call 38; Q30)

/** Q30's per-message usage keys: input, cache writes, cache reads, output. */
const MESSAGE_USAGE_KEYS = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"] as const;
/** The same four in a `result`'s `modelUsage` and `model_usage_since_last_result`, per model. */
const MODEL_USAGE_KEYS = ["inputTokens", "cacheCreationInputTokens", "cacheReadInputTokens", "outputTokens"] as const;

/** A count: a finite number, not below 0; anything else is none. */
export function countOf(v: unknown): number | undefined {
  const n = finiteNumber(v);
  return n !== undefined && n >= 0 ? n : undefined;
}

/** `keys` of `u` summed, each a count; 0 for a `u` that isn't an object. */
function sumOf(u: unknown, keys: readonly string[]): number {
  return isObject(u) ? keys.reduce((a, k) => a + (countOf(u[k]) ?? 0), 0) : 0;
}

/** A per-model usage object (`modelUsage`), summed over its models. */
function modelsSum(v: unknown): number {
  return isObject(v) ? Object.values(v).reduce((a: number, m) => a + sumOf(m, MODEL_USAGE_KEYS), 0) : 0;
}

/**
 * Claude's meter (Q30): every `assistant` event's `message.usage`, a subagent's included, each
 * `message.id` once at the largest figure seen for each key (a message comes as an event per
 * content block, each carrying the whole message's usage), the four keys summed. A `result` line
 * counts nothing here: its usage is the final account's. An event with no id counts on its own.
 */
export function claudeMeter(): Meter {
  const largest = new Map<string, number[]>();
  let total = 0;
  let unnamed = 0;
  return {
    line(event) {
      const e = typeof event === "string" ? parseLine(event.trim()) : event;
      if (!isObject(e) || e.type !== "assistant" || !isObject(e.message)) return;
      const usage = e.message.usage;
      if (!isObject(usage)) return;
      const figures = MESSAGE_USAGE_KEYS.map((k) => countOf(usage[k]) ?? 0);
      const id = typeof e.message.id === "string" && e.message.id !== "" ? `id:${e.message.id}` : `unnamed:${unnamed++}`;
      const before = largest.get(id) ?? MESSAGE_USAGE_KEYS.map(() => 0);
      const after = figures.map((n, i) => Math.max(n, before[i] ?? 0));
      total += after.reduce((a, n, i) => a + n - (before[i] ?? 0), 0);
      largest.set(id, after);
    },
    total: () => ({ tokens: total }),
  };
}

/**
 * Claude's own account of a run (Q30's record): the larger of its `result` lines' `usage` summed
 * (each covers the main thread since the one before), the last `result`'s `modelUsage` (the
 * subagents included) and its results' `model_usage_since_last_result` summed; empty with no
 * `result` line.
 */
export function claudeFinalAccount(o: { log: string[] }): Partial<Record<BudgetUnit, number>> {
  const results = o.log.map((line) => parseLine(line.trim())).filter((e) => e?.type === "result");
  const last = results.at(-1);
  if (last === undefined) return {};
  const usage = results.reduce((a, e) => a + sumOf(e?.usage, MESSAGE_USAGE_KEYS), 0);
  const parts = results.reduce((a, e) => a + modelsSum(e?.model_usage_since_last_result), 0);
  return { tokens: Math.max(usage, modelsSum(last.modelUsage), parts) };
}

// ---------------------------------------------------------------------------------------------
// The engine

/** Claude Code as an engine: 0.2.0's worker, unchanged. */
export const claudeEngine: Engine = {
  name: "claude",
  command: "claude",
  title: "Claude Code",
  verifiedVersion: VERIFIED_CLAUDE,
  execPatterns: ["/claude$", "/\\.local/share/claude/versions/[^/]+$"],
  modelTable: false,
  modelId: (_c, model) => model,
  floorHolds: (_model, id) => ALLOWED_MODEL.test(id),
  effortsFor: () => EFFORTS,
  args: (r) => claudeArgs({ model: r.modelId, effort: r.effort, promptFile: r.roleFile, steered: r.steered === true }),
  stage: () => [],
  controlEnv: (r, l) => ({
    CLAUDE_CONFIG_DIR: l.workerClaudeDir,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_TMPDIR: realpathLoose(r.runTmp),
  }),
  secretEnv: [],
  sandbox: (r, l) => ({
    writable: [l.workerClaudeDir, ...claudeWritable(l.home)],
    allowBack: [l.workerClaudeDir, claudeLogFolder(l.home, r.clone)],
    readOnly: {
      literals: [l.workerClaudeDir, ...WORKER_INSTRUCTION_FILES.map((name) => join(l.workerClaudeDir, name))],
      subpaths: WORKER_INSTRUCTION_FOLDERS.map((name) => join(l.workerClaudeDir, name)),
      except: [join(l.workerClaudeDir, WORKER_PLUGIN_STATE)],
    },
    denied: [],
  }),
  ownerPrivate: (home) => [join(home, ".claude"), join(home, ".claude.json*"), claudeCacheRoot(home)],
  workersFolder: (l) => ({ dir: l.workerClaudeDir }),
  checkEnv: loginCheckEnv,
  setupLines: (l, env) => loginLines(l, env),
  scrub: () => [],
  sharesCoordinator: claudeSharesCoordinator,
  // Q30: meter and silence PASS (2026-12-03, docs/verified-cli.md).
  stallMeaningful: true,
  // Q31: steering PASS (2026-12-03, docs/verified-cli.md).
  steerable: true,
  metered: ["tokens"],
  meter: claudeMeter,
  finalAccount: claudeFinalAccount,
  classify: (o) => classify(o.exit, o.log, o.stderr, o.now),
};
