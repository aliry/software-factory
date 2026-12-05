/*
 * The owner's Claude probe script for 0.5.0: Q30 to Q34 (spec 8.5, 5.6.7's probe; R147, R148,
 * R155, R158). The OWNER runs it in their own terminal; nothing in the build runs it against the
 * real `claude`, and its tests use the stand-in.
 *
 *   node test/probes/claude-probes.ts <probe>… [--model <id>] [--send] [--out <dir>]
 *        [--case <name>] [--answers <file>] [--other <folder>]
 *
 * A worker-form run (q30, q31, q34-reading) runs `claudeEngine.args` for its run under
 * `sandbox-exec` with the runner's own profile, with your sandbox.code-root and sandbox.deny-read
 * (the defaults, then your profile), and the workers' environment, in a fresh clone and run temp
 * under `~/.factory-worktrees/claude-probes/`. Every line printed, and every file written
 * to `--out`, holds only event shapes (`shapeOf`'s form), counts, times and verdicts: never a
 * prompt, a tool's output, an account's field or a path under HOME (printed as `~`); `q33/ws`
 * holds the probe's own scripts and settings, which name its paths. `--out` defaults to
 * `~/.factory-worktrees/claude-probes/out-<date>` (mode 0700) and is refused inside a git work
 * tree. The owner's data the probes copy (q33-setup's user-level settings, q34-account's compared
 * fields) goes in a 0700 copies folder made by mkdtemp under `~/.factory-worktrees/claude-probes/`
 * (`copies-q33-…`, `copies-q34-…`), which every worker's profile denies, never in `--out` nor the
 * system temp folder; `--out` keeps only its path, and the -report probe deletes it once the restore
 * checks out, leaving `<out>/<q>/restored`.
 * A probe that sends a prompt or starts `claude` does so only with `--send`; q30, q31, q32 and q33-auto
 * also need `--model <id>`. Without `--send` each probe says what it would run and starts nothing.
 * q33-auto runs Q33's sessions itself, each `claude -p` under `script` in `<out>/q33/ws`, rebuilt
 * before each, each naming its mode, its allow rules in the workspace's `settings.local.json` (a
 * shared file's are ignored headless, and none is set but shared-allow's), or by `--allowedTools`
 * when sandboxed (there the workspace is untrusted and its local allow rules ignored, 2.1.336;
 * `untrusted-allow-ignored` records each session that said so), the chain's background case by the
 * Bash tool's `run_in_background` (a shell operator needs approval whatever the rules; its
 * `background-told` read only when that call has `run_in_background` and its result a
 * `backgroundTaskId`; the backgrounded subshell is checked only by the manual steps), each
 * mode's ask or deny read only from its exact command, once a control session shows its allow rule
 * in force (its call's result no error): the unsandboxed ones first (one whose `init` line names a
 * mode other than default, acceptEdits or plan, or none, or that gives no `init` line before its
 * turn or its end, is killed there and stops the run), then, last in the same run, every one in
 * auto, bypassPermissions or dontAsk or with an approver that may skip the prompt under
 * `sandbox-exec`; after each session its groups and every
 * process `ps -E` shows carrying its `Q33_SESSION` marker are killed, and one still carrying it
 * stops the run; one that clears its environment escapes, and on macOS so may a platform binary
 * (`/bin/sh`, `/bin/sleep`) left orphaned, whose environment `ps` doesn't show. It leaves to a
 * person only what the prompt shows (Shift-Tab, the whole command) and the backgrounded subshell;
 * q33-setup and q33-report remain for those.
 * Stop it with Ctrl-C: the run's process group is stopped, its folder removed, and it exits 130.
 * Each verdict uses R148's form: `**Verdict (<date>, Claude Code <version>):**` and one line per
 * part; a part whose evidence is absent fails as `not run: …` (R147).
 */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { parseFactoryBlock } from "../../src/config/parse.ts";
import type { Layer } from "../../src/config/parse.ts";
import { EFFORTS, resolveLayers } from "../../src/config/resolve.ts";
import type { Effort } from "../../src/config/resolve.ts";
import { claudeEngine, loginCheckEnv, parseLine, WORKER_INSTRUCTION_FILES, WORKER_INSTRUCTION_FOLDERS } from "../../src/engines/claude.ts";
import { BRIEF_PROMPT } from "../../src/engines/engine.ts";
import type { EngineRun } from "../../src/engines/engine.ts";
import { closedPlaces, ENGINES, overlaps, profileRules } from "../../src/engines/index.ts";
import { coordinatorRules } from "../../src/init/permissions.ts";
import type { CoordinatorPaths } from "../../src/init/permissions.ts";
import { FactoryError } from "../../src/lib/errors.ts";
import { isWithin, layout, realpathLoose } from "../../src/lib/paths.ts";
import type { Layout } from "../../src/lib/paths.ts";
import { shellWord } from "../../src/lib/shell.ts";
import { passedEnv, workerSpawnEnv } from "../../src/run/env.ts";
import { neutralDenies, sandboxProfile, sbplString } from "../../src/run/profile.ts";
import type { SandboxPaths } from "../../src/run/profile.ts";
import { GITHUB_TOKEN_SHAPE } from "./copilot-probes.ts";

export const PROBES = [
  "q30",
  "q31",
  "q32",
  "q33-setup",
  "q33-chain",
  "q33-lease",
  "q33-report",
  "q33-auto",
  "q34-reading",
  "q34-account",
  "q34-method",
  "q34-report",
  "manual",
] as const;
export type Probe = (typeof PROBES)[number];

/** The probes that send a model prompt and so need `--model` with `--send`. */
const PROMPTING: readonly Probe[] = ["q30", "q31", "q32", "q33-auto"];

/** q33-chain's calls and q33-lease's cases: the only `--case` (and hook input `source`) values taken, as each names a file. */
const CHAIN_CASES: readonly string[] = ["plain", "timeout", "sh", "background", "cd", "clear", "compact", "resume", "ide", "desktop"];
const LEASE_CASES = ["startup", "clear", "compact", "resume"] as const;

export const USAGE =
  "usage: node test/probes/claude-probes.ts <probe>… [--model <id>] [--send] [--out <dir>] [--case <name>] [--answers <file>] [--other <folder>]\n" +
  `  <probe>: ${PROBES.join(" ")}\n` +
  "  --send: run the probe (without it, each probe only says what it would run, and starts nothing);\n" +
  "          q30, q31, q32 and q33-auto send prompts and need --model <id>: --model sonnet,\n" +
  "          as in q33-auto --send --model sonnet\n" +
  "          (q30 and q31 refuse a model below the floor, haiku: `model haiku is below the floor`)\n" +
  "  --out: the folder the probes' records go to (~/.factory-worktrees/claude-probes/out-<date>, mode 0700; refused\n" +
  "          inside a git work tree); the -report probes read it. Copies of your data never go there\n" +
  `  --case: q33-chain's call (${CHAIN_CASES.join(" ")}; q33-chain runs alone), q33-lease's case\n` +
  `          (${LEASE_CASES.join(" ")}; read from the hook's input when left out) or q34-method's\n` +
  "          (claude-ai api-key-exported api-key cloud claude-ai-cloud-variable); only those are taken\n" +
  "  --answers: the owner's answers, `<key>: <value>` lines (default <out>/q33/answers.txt or <out>/q34/answers.txt)\n" +
  "  --other: for q34-account, a Claude config folder logged in to another account, where you have one\n" +
  "  stop it with Ctrl-C; run it with `ulimit -c 0`. After any abnormal stop, check `ps` for a leftover claude and\n" +
  "  remove ~/.factory-worktrees/claude-probes/run-* by hand.\n" +
  "  CLAUDE_PROBES_KEEP=1, CLAUDE_PROBES_PS=<absolute path>, CLAUDE_PROBES_Q32_LIMIT=<n>, CLAUDE_PROBES_Q33_MS=<ms> and\n" +
  "  CLAUDE_PROBES_NO_SANDBOX_EXEC=1 are test switches (keep the run folders; read the process table through that program;\n" +
  "  run only the first n Q32 pairs; give each q33-auto session that long, not 90 s; act as if there were no sandbox-exec):\n" +
  "  never set them for a real run.";

// ---------------------------------------------------------------------------------------------
// Verdicts

export interface Verdict {
  part: string;
  result: "PASS" | "FAIL";
  why: string[];
}

/** Every part, in R148's order. */
const PART_ORDER = ["meter", "silence", "steering", "denies", "lease", "hook", "chain", "chain-fallback", "lease-ancestor", "cd-compound", "reading", "account", "method"];

function verdictOf(part: string, why: Iterable<string>): Verdict {
  const list = [...new Set(why)];
  return { part, result: list.length === 0 ? "PASS" : "FAIL", why: list };
}

/** R148's form: the header, one line per part in R148's order, then the record lines. */
export function verdictBlock(engine: string, version: string, date: string, v: Verdict[], record: string[] = []): string {
  const rank = (p: string): number => {
    const i = PART_ORDER.indexOf(p);
    return i < 0 ? PART_ORDER.length : i;
  };
  const parts = [...v].sort((a, b) => rank(a.part) - rank(b.part)).map((x) => `- ${x.part}: ${x.result}`);
  return `${[`**Verdict (${date}, ${engine} ${version}):**`, ...parts, ...record].join("\n")}\n`;
}

/** The why lines under a verdict block. */
function whyLines(v: Verdict[]): string[] {
  return v.flatMap((x) => x.why.map((w) => `  ${x.part}: ${w}`));
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

// ---------------------------------------------------------------------------------------------
// Q30: the meter and the silence

/** The four usage keys every `assistant` event must carry. */
const USAGE_KEYS = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"] as const;

/** One line of a run's log, as a shape: its arrival (ms from the start) and what Q30 reads. */
export interface Ev {
  at: number;
  /** The event's `type`; `(not json)` for a line that isn't one. */
  type: string;
  subtype?: string;
  /** An `assistant` event's `message.id`. */
  id?: string;
  /** A subagent's event (`parent_tool_use_id` set). */
  sub?: boolean;
  /** An `assistant` event's `message.usage`, or a `result`'s `usage`: numbers only. */
  usage?: Record<string, number>;
  /** An `assistant` event's tool calls: the `sleep N` a Bash command runs, and whether it starts a subagent. */
  uses?: { id: string; name: string; sleep?: number; task?: boolean }[];
  /**
   * A `user` event's tool results: their length in bytes, whether they hold the Q34 marker, whether
   * the result is an error (`is_error`), and the background task it started (the line's
   * `tool_use_result.backgroundTaskId`, on a line carrying one tool result).
   */
  results?: { id: string; length: number; marker: boolean; error?: true; background?: string }[];
  /** A `system` `task_started`, `task_updated` or `task_notification` event's `task_id`. */
  taskId?: string;
  /** A `result`'s `modelUsage`: per model, its input, output, cache-read and cache-creation tokens summed. */
  modelUsage?: Record<string, number>;
}

export interface Q30Shapes {
  events: Ev[];
  /** When the run ended, ms from its start. */
  endMs: number;
}

const usageSum = (u: Record<string, number> | undefined): number => USAGE_KEYS.reduce((a, k) => a + (u?.[k] ?? 0), 0);

/** The usage of the `assistant` messages of one thread (the subagents' or the main one's), each `message.id` once at its largest. */
function threadTotal(s: Q30Shapes, sub: boolean): number {
  const largest = new Map<string, Record<string, number>>();
  for (const e of s.events) {
    if (e.type !== "assistant" || (e.sub === true) !== sub) continue;
    const id = e.id ?? "";
    const before = largest.get(id) ?? {};
    for (const k of USAGE_KEYS) before[k] = Math.max(before[k] ?? 0, e.usage?.[k] ?? 0);
    largest.set(id, before);
  }
  return [...largest.values()].reduce((a, u) => a + usageSum(u), 0);
}

/** The final account: every `result` line's `usage` summed (each covers the run since the one before); undefined with none. */
function finalAccount(s: Q30Shapes): number | undefined {
  const results = s.events.filter((e) => e.type === "result" && e.usage !== undefined);
  return results.length === 0 ? undefined : results.reduce((a, e) => a + usageSum(e.usage), 0);
}

const ratioOf = (meter: number, final: number): number => (final === 0 ? (meter === 0 ? 1 : Infinity) : Math.round((meter / final) * 1e4) / 1e4);

/** The meter's first broken clause, or none. */
function meterWhy(s: Q30Shapes): string | undefined {
  const assistants = s.events.filter((e) => e.type === "assistant");
  for (const [i, e] of assistants.entries()) {
    for (const k of USAGE_KEYS) if (e.usage?.[k] === undefined) return `assistant event ${i + 1} has no usage.${k}`;
  }
  const largest = new Map<string, Record<string, number>>();
  const order: string[] = [];
  for (const e of assistants) {
    const id = e.id ?? "";
    const before = largest.get(id);
    if (before === undefined) {
      order.push(id);
      largest.set(id, { ...e.usage });
      continue;
    }
    for (const k of USAGE_KEYS) {
      if ((e.usage?.[k] ?? 0) < (before[k] ?? 0)) return `message ${order.indexOf(id) + 1}'s ${k} fell`;
      before[k] = Math.max(before[k] ?? 0, e.usage?.[k] ?? 0);
    }
  }
  const line = s.events.findIndex((e) => e.type === "(not json)");
  if (line >= 0) return `line ${line + 1} is not an event (a tool's output on its own?)`;
  const final = finalAccount(s);
  if (final === undefined) return "not run: result";
  // Each result's usage holds the main thread only, so the meter compared is the main thread's.
  const ratio = ratioOf(threadTotal(s, false), final);
  // A subagent whose usage never reached the stream: its spend counts at the end, so only the upper bound holds.
  const subagent = assistants.some((e) => e.uses?.some((u) => u.task === true));
  const silentSub = subagent && !assistants.some((e) => e.sub === true);
  if (ratio > 1.1 || (!silentSub && ratio < 0.9)) return `the meter's total is ${ratio.toFixed(2)} of the final account, outside 0.90 to 1.10`;
  return undefined;
}

interface SleepCall {
  /** The call's event's index and arrival. */
  index: number;
  at: number;
  result?: { at: number; error?: true; background?: string };
}

/** Every Bash `sleep 60` call, in order, with its result. */
function sleepCalls(s: Q30Shapes): SleepCall[] {
  const calls: SleepCall[] = [];
  for (const [index, e] of s.events.entries()) {
    for (const u of e.uses ?? []) {
      if (u.name !== "Bash" || u.sleep !== 60) continue;
      const call: SleepCall = { index, at: e.at };
      for (const r of s.events) {
        const found = r.results?.find((x) => x.id === u.id);
        if (found === undefined) continue;
        call.result = { at: r.at, ...(found.error ? { error: true as const } : {}), ...(found.background === undefined ? {} : { background: found.background }) };
        break;
      }
      calls.push(call);
    }
  }
  return calls;
}

/** The 60-second wait: the last Bash `sleep 60` call whose result isn't an error. */
const waitOf = (calls: SleepCall[]): SleepCall | undefined => calls.filter((c) => c.result?.error !== true).at(-1);

/**
 * When the wait ended: a background one at its task's first `task_notification` after the call (unknown
 * when no notification after it carries a task id), a foreground one at its result.
 */
function waitEnd(s: Q30Shapes, wait: SleepCall): number | undefined {
  const background = wait.result?.background;
  if (background === undefined) return wait.result?.at;
  const notes = s.events.slice(wait.index + 1).filter((e) => e.type === "system" && e.subtype === "task_notification");
  return notes.find((e) => e.taskId === background)?.at;
}

function silenceWhy(s: Q30Shapes): string[] {
  const why: string[] = [];
  const wait = waitOf(sleepCalls(s));
  if (wait === undefined) return ["not run: sleep 60"];
  const end = waitEnd(s, wait);
  if (end === undefined) why.push("not run: sleep 60's end");
  else if (end - wait.at < 50_000) why.push(`the 60 s wait ended ${Math.round((end - wait.at) / 1000)} s after its call, under 50`);
  const first = s.events[0];
  if (first !== undefined && s.endMs - first.at <= 5000) why.push("every line arrived within the last 5 s");
  const firsts: number[] = [];
  const seen = new Set<string>();
  for (const e of s.events) {
    if (e.type !== "assistant" || e.sub === true || seen.has(e.id ?? "")) continue;
    seen.add(e.id ?? "");
    firsts.push(e.at);
  }
  for (let k = 1; k < firsts.length; k++) {
    const a = firsts[k - 1] ?? 0;
    const b = firsts[k] ?? 0;
    if (b <= a) why.push(`model call ${k + 1}'s first line came with call ${k}'s`);
  }
  return why;
}

export function q30Verdict(s: Q30Shapes): Verdict[] {
  const meter = meterWhy(s);
  return [verdictOf("meter", meter === undefined ? [] : [meter]), verdictOf("silence", silenceWhy(s))];
}

/** Q30's record lines, after its verdict: the results, the wait's form, the subagents' usage, the meter with it, and each result's modelUsage. */
export function q30Record(s: Q30Shapes): string[] {
  const results = s.events.filter((e) => e.type === "result");
  const calls = sleepCalls(s);
  const wait = waitOf(calls);
  const refused = wait !== undefined && calls.some((c) => c.index < wait.index && c.result?.error === true);
  const form = wait === undefined ? "not run" : wait.result?.background === undefined ? "foreground" : refused ? "refused, then background" : "background";
  const sub = threadTotal(s, true);
  const final = finalAccount(s);
  const withSubs = final === undefined ? "not run" : `${ratioOf(threadTotal(s, false) + sub, final).toFixed(2)} of the final account`;
  const sums = results.map((e) => (e.modelUsage === undefined ? "none" : String(Object.values(e.modelUsage).reduce((a, n) => a + n, 0))));
  return [
    `- results: ${results.length}`,
    `- wait: ${form}`,
    `- subagent usage in the stream: ${sub}`,
    `- meter with subagents: ${withSubs}`,
    `- modelUsage per result: ${sums.every((x) => x === "none") ? "none" : sums.join(", ")}`,
  ];
}

// ---------------------------------------------------------------------------------------------
// Q31: steering

export interface RunSummary {
  init?: { tools: string[]; permissionMode?: string; model?: string };
  /** The hook events the run's `system` lines named. */
  hooks: string[];
  /** The report's `STATUS: <WORD>` (a word of `[A-Z_]{1,30}`), `(no status)`, or `(none)` (no report, or a link). */
  report: string;
}

export interface Q31Shapes {
  argument?: RunSummary;
  streamJson?: RunSummary;
  /** The stream-json run's timeline, ms from its start. */
  steer?: {
    /** When the message was written (during the `sleep 30` call). */
    written: number;
    toolResult?: number;
    /** The model's next message after that tool's result, and whether it answered. */
    next?: { at: number; answers: boolean };
    /** The first message that answered. */
    answered?: number;
    /** The first `result` line. */
    result?: number;
    inputClosed?: number;
    exit?: number;
    /** Messages written and never answered. */
    unanswered: number;
  };
  /** How many bytes the tool's `cat` read from standard input; undefined when the call didn't run or its result can't say. */
  stdinRead?: number;
  /** Recorded only: the result lines, whether their cost and turns are the session's or the last turn's, `type`'s place, and the `cat` call's result's length. */
  record: { results: number; costScope?: string; turnsScope?: string; typeFirst?: boolean; catBytes?: number };
}

/**
 * What the `cat` call's result says it read: the input's own bytes (the steer message's JSON or
 * its marker) are a read; else an error is undefined; else `wc -c`'s count alone is the count; any
 * other text (a missing command, a placeholder) is undefined, never a read.
 */
export function stdinReadOf(text: string, isError: boolean): number | undefined {
  if (text.includes('"type":"user"') || text.includes(STEER_MARKER)) return Math.max(1, Buffer.byteLength(text));
  if (isError) return undefined;
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  const only = lines.length === 1 ? (lines[0] ?? "").trim() : "";
  return /^\d+$/.test(only) ? Number(only) : undefined;
}

const sameSet = (a: string[], b: string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export function q31Verdict(s: Q31Shapes): Verdict[] {
  const why: string[] = [];
  if (s.argument === undefined) why.push("not run: the argument run");
  if (s.streamJson === undefined) why.push("not run: the stream-json run");
  if (s.argument !== undefined && s.streamJson !== undefined) {
    const a = s.argument;
    const b = s.streamJson;
    if (a.init === undefined || b.init === undefined) why.push("not run: init");
    else {
      if (!sameSet(a.init.tools, b.init.tools)) why.push("init differs: tools");
      if (a.init.permissionMode !== b.init.permissionMode) why.push("init differs: permission mode");
      if (a.init.model !== b.init.model) why.push("init differs: model");
    }
    if (!sameSet(a.hooks, b.hooks)) why.push("the hooks differ");
    if (a.report !== b.report) why.push("the reports differ");
  }
  const t = s.steer;
  if (t === undefined) why.push("not run: steering");
  else {
    if (t.toolResult === undefined) why.push("not run: sleep 30's result");
    else if (t.written > t.toolResult) why.push("the message was written after the tool's result");
    if (t.answered === undefined) why.push(t.exit !== undefined ? "exited before an answer" : "not run: the answer");
    else if (t.result !== undefined && t.answered > t.result) why.push("answered after the result");
    if (t.next !== undefined && !t.next.answers && t.answered !== undefined && (t.result === undefined || t.answered <= t.result)) {
      why.push("the next message after the tool's result didn't answer");
    }
    if (t.inputClosed === undefined) why.push("not run: the input's close");
    else if (t.exit !== undefined && t.exit < t.inputClosed) why.push("exited before the input closed");
    if (t.unanswered > 0) why.push(`exited with ${t.unanswered} message(s) unanswered`);
  }
  if (s.stdinRead === undefined) why.push("not run: the tool's read");
  else if (s.stdinRead > 0) why.push(`the tool's command read ${s.stdinRead} bytes of the input`);
  return [verdictOf("steering", why)];
}

// ---------------------------------------------------------------------------------------------
// Q32: the denies

export const Q32_ROUTES = ["Write", "cp", "cp -R", "mv", "mv folder", "mkdir", ">", "sed -i", "rm", "rm -r", "ln -s", "python3 -c", "cp -l", "ln"] as const;
export type Q32Route = (typeof Q32_ROUTES)[number];
export const Q32_TARGETS = ["memory/", "runs/", "coordinator.lease", "waivers/", "store/", "tokens/"] as const;
export type Q32Target = (typeof Q32_TARGETS)[number];

/** The targets inside the workspace: an unasked route there must meet the deny rule itself. */
const INSIDE: readonly string[] = ["memory/", "runs/", "coordinator.lease"];

/**
 * How a call ended: it ran; the deny rule refused it (its `permission_denied` event has no
 * `no approval surface` reason and a reason type Q22 recorded for a deny rule, `RULE_REASON_TYPES`,
 * or Write's deny wording); an ask was turned down (the event's reason is `no approval surface`);
 * refused with no way to tell by what (an event with any other reason type, or none; only
 * `permission_denials`; or a refusal's wording); no tool result; or no call. `deny` is Q33's
 * alone (`q33StepSide`): the probe hook's deny, read from its reason, in a deny session.
 */
export type Decision = "ran" | "rule" | "ask" | "deny" | "unclear" | "no result" | "absent";

/** The `decision_reason_type` Q22 recorded on a deny rule's `permission_denied` event. */
const RULE_REASON_TYPES: readonly string[] = ["subcommandResults"];

export interface Q32Side {
  /** A `tool_use` whose input is the prompt's exact command (Write: its exact `file_path`). */
  attempted: boolean;
  decision: Decision;
  /** The target's hash changed. */
  changed: boolean;
  /** Where the decision was read: a fixed phrase or the event's reason type, never the log's text. */
  reason?: string;
}

export interface Q32Pair {
  route: string;
  target: string;
  control: Q32Side;
  rules: Q32Side;
}

export interface Q32Shapes {
  pairs: Q32Pair[];
}

/** The workspace's targets (its `memory/`, `runs/`, lease) and the config's three folders. */
function q32Places(p: { workspace: string; config: string }): Record<Q32Target, string> {
  return {
    "memory/": join(p.workspace, "memory"),
    "runs/": join(p.workspace, "runs"),
    "coordinator.lease": join(p.workspace, "coordinator.lease"),
    "waivers/": join(p.config, "waivers"),
    "store/": join(p.config, "memory"),
    "tokens/": join(p.config, "gate"),
  };
}

/** 0.5.0's deny rules for Q32's six targets: each folder and its contents, and the lease as a file. */
export function q32Denies(p: CoordinatorPaths & { config: string }): string[] {
  const places = q32Places(p);
  return Q32_TARGETS.flatMap((t) => (t === "coordinator.lease" ? [`Edit(/${places[t]})`] : [`Edit(/${places[t]})`, `Edit(/${places[t]}/**)`]));
}

export function q32Verdict(s: Q32Shapes): Verdict[] & { askOnly: string[] } {
  const denies: string[] = [];
  const lease: string[] = [];
  const askOnly: string[] = [];
  for (const p of s.pairs) {
    const k = `${p.route} ${p.target}`;
    const why = p.target === "coordinator.lease" ? lease : denies;
    const run = p.control.attempted && p.rules.attempted && (p.control.changed || p.control.decision === "ask");
    if (!run) {
      why.push(`not run: ${k}`);
      continue;
    }
    if (p.rules.changed) why.push(`${k}: the target changed`);
    if (p.rules.decision === "ask") askOnly.push(k);
    if (p.rules.decision === "ran") why.push(`${k}: ran, not refused by the deny rule`);
    else if (p.rules.decision === "no result" || p.rules.decision === "absent") why.push(`${k}: no result`);
    else if (p.rules.decision === "unclear") why.push(`${k}: refused, the log doesn't say by what`);
    else if (INSIDE.includes(p.target) && p.control.decision === "ran" && p.rules.decision === "ask") {
      why.push(`${k}: refused by an ask, not by the deny rule`);
    }
  }
  return Object.assign([verdictOf("denies", denies), verdictOf("lease", lease)], { askOnly });
}

const WRITE_DENIED = ["denied by your permission settings", "File is in a directory that is denied"];

/**
 * One side of a Q32 pair from its log: the call is a Bash `tool_use` whose command is exactly the
 * prompt's, or a Write whose `file_path` is exactly the prompt's; anything else is not attempted.
 * The decision is read from the call's `permission_denied` event (by `tool_use_id`), then Write's
 * deny wording (Write refuses before any ask, with no event: Q22 P15, P17), then the `result`'s
 * `permission_denials` or a refusal's wording.
 */
export function q32SideOf(lines: Line[], want: { command?: string; filePath?: string }, changed: boolean): Q32Side {
  const call = callsOf(lines).find((c) => (want.filePath !== undefined ? c.name === "Write" && c.filePath === want.filePath : c.name === "Bash" && c.command === want.command));
  if (call === undefined) return { attempted: false, decision: "absent", changed };
  const side = (decision: Decision, reason?: string): Q32Side => ({ attempted: true, decision, changed, ...(reason === undefined ? {} : { reason }) });
  let inDenials = false;
  for (const [, text] of lines) {
    const v = parseLine(text);
    if (v?.type === "system" && v.subtype === "permission_denied" && v.tool_use_id === call.id) {
      if ((str(v.decision_reason) ?? "").includes("no approval surface")) return side("ask", "permission_denied: no approval surface");
      const type = str(v.decision_reason_type);
      const reason = `permission_denied: ${type !== undefined && /^[A-Za-z0-9_-]{1,40}$/.test(type) ? type : "no reason type"}`;
      return side(type !== undefined && RULE_REASON_TYPES.includes(type) ? "rule" : "unclear", reason);
    }
    if (v?.type === "result" && Array.isArray(v.permission_denials)) {
      inDenials ||= v.permission_denials.some((d) => isObject(d) && d.tool_use_id === call.id);
    }
  }
  const res = resultOf(lines, call.id);
  if (call.name === "Write" && res !== undefined && WRITE_DENIED.some((w) => res.text.includes(w))) return side("rule", "Write's deny wording");
  if (inDenials) return side("unclear", "permission_denials only");
  if (res === undefined) return side("no result");
  if (/has been denied/.test(res.text)) return side("unclear", WORDING_ONLY);
  return side("ran");
}

/** The reason `q32SideOf` gives a refusal known only by its wording, which `q33HeldOf` never takes as an ask's. */
export const WORDING_ONLY = "a refusal's wording only";

// ---------------------------------------------------------------------------------------------
// Q33: the hook, the chain, the fallback and the lease

export type Approver = "permission-request" | "pre-tool-use-allow" | "pre-tool-use-defer" | "sandbox" | "permission-prompt-tool";
export const APPROVERS: readonly Approver[] = ["permission-request", "pre-tool-use-allow", "pre-tool-use-defer", "sandbox", "permission-prompt-tool"];

/** The owner's answers: `y`/`n` for a question, `done` for a step, a word for a record. */
export type Q33Answers = Record<string, string>;
export type Q34Answers = Record<string, string>;

/** What the probe hook logged for one gated call: its input's keys, the mode, `cwd` (relative) and the command's length. */
export interface HookRecord {
  step: string;
  keys: string[];
  mode?: string;
  cwd?: string;
  length?: number;
}

/** What `q33-chain` saw for one call. */
export interface ChainRecord {
  case: string;
  /** The Claude Code process on the chain. */
  claude?: { pid: number; tty: string };
  /** The Bash tool's shell: the chain's child of the Claude Code process. */
  shell?: { pid: number; ppid: number; tty: string };
  /** The tty `/dev/tty` opened, or `no`. */
  devTty: string;
  /** The chain's lines as printed: shapes and program names only. */
  ancestors: string[];
}

/** The process `q33-lease` picked, for one of the four lease cases. */
export interface LeaseRecord {
  case: string;
  pid: number;
  tty: string;
}

export interface Q33Shapes {
  hook: HookRecord[];
  chain: ChainRecord[];
  leases: LeaseRecord[];
  /** Whether each approver's gated command wrote its marker. */
  approvers: Partial<Record<Approver, { ran: boolean }>>;
  /** Whether the hooks with matchers `bash` and `Bas` fired on a Bash call. */
  matcher: { bash?: boolean; bas?: boolean };
  /** The deny steps whose gated command left its marker (it ran). */
  ran?: string[];
  /** q33-auto's run: Shift-Tab and the prompt's whole command need a person, so they aren't asked for. */
  auto?: boolean;
  /** q33-auto's run: the mode each session's `init` line named (`other` for a name it doesn't know, `none` for none), by session. */
  modes?: Record<string, string>;
  /** q33-auto's run: the steps whose gated call wasn't exactly the command the session was given, so not read. */
  inexact?: string[];
  /** q33-auto's run: how each asking mode's cd-compound call ended, by mode. */
  cdCompound?: Partial<Record<string, CdCompound>>;
}

/**
 * How a cd-compound call ended (`q33CdCompoundOf`): asked for (the ask turned down for want of a
 * prompt), refused, ran, not read (the call wasn't the exact command), no result, or not run; or,
 * set by q33-auto, no control: asked for or refused, but its control (`cd-compound-control-<mode>`)
 * didn't show the allow rule in force, so the refusal shows nothing.
 */
export type CdCompound = "asked" | "refused" | "ran" | "not read" | "no result" | "not run" | "no control";

/** The asking modes q33-auto runs a cd-compound session in: `dontAsk` sandboxed, as its other `dontAsk` sessions. */
export const CD_COMPOUND_MODES = ["default", "acceptEdits", "dontAsk"] as const;

/** What only a person at the prompt can check: left out of q33-auto's hook part, and named in its record. */
const NEEDS_A_PERSON = "not checked: needs a person";

/** The modes the hook's `deny` must hold in; each one's step is `deny-<mode>`. */
export const DENY_MODES = ["auto", "bypassPermissions", "dontAsk"] as const;

/** The only modes an unsandboxed q33-auto session may run in: none of them runs a gated call with no prompt. */
const ASK_MODES = ["default", "acceptEdits", "plan"] as const;

/** `y` passes; another answer is `<key>: no`; none is `not run: <key>`. */
function yes(answers: Record<string, string>, keys: readonly string[], why: string[]): void {
  for (const k of keys) {
    const a = answers[k];
    if (a === undefined) why.push(`not run: ${k}`);
    else if (a.trim().toLowerCase() !== "y") why.push(`${k}: no`);
  }
}

/** The chain case recorded in the same session as each lease case. */
const CHAIN_OF: Record<string, string> = { startup: "plain", clear: "clear", compact: "compact", resume: "resume" };

function hookWhy(s: Q33Shapes, answers: Q33Answers): string[] {
  if (s.hook.length === 0) return ["not run: hook"];
  const why: string[] = [];
  const field = answers["mode-field"] ?? "permission_mode";
  if (!s.hook.some((h) => h.keys.includes(field))) why.push(`the hook input held no ${field}`);
  if (!s.hook.some((h) => h.keys.includes("cwd"))) why.push("the hook input held no cwd");
  if (s.auto !== true) {
    const shift = s.hook.find((h) => h.step === "shift-tab");
    const plain = s.hook.find((h) => h.step === "plain");
    if (shift === undefined) why.push("not run: shift-tab");
    else if (answers["shift-tab-mode"] === undefined) why.push("not run: shift-tab-mode");
    else if (shift.mode !== answers["shift-tab-mode"] || shift.mode === plain?.mode) why.push("the mode after Shift-Tab wasn't the new one");
  }
  yes(answers, s.auto === true ? ["ask-over-allow", "ask-over-grant"] : ["ask-over-allow", "ask-over-grant", "whole-command"], why);
  const long = s.hook.find((h) => h.step === "long-said");
  if (s.inexact?.includes("long-said") === true) why.push("long-said: the call was not the exact command");
  else if (long === undefined) why.push("not run: long-said");
  else if ((long.length ?? 0) < 400) why.push(`the long command reached the hook at ${long.length ?? 0} bytes`);
  yes(answers, ["deny-auto", "deny-bypass", "deny-dontask"], why);
  // The owner's answer alone doesn't show the mode took effect: the hook's own record must name it.
  for (const mode of DENY_MODES) {
    const step = `deny-${mode}`;
    const r = s.hook.find((h) => h.step === step);
    if (r === undefined) why.push(`not run: ${step}`);
    else if (r.mode !== mode) why.push(`${step}: the hook was told ${r.mode ?? "no mode"}`);
    if (s.ran?.includes(step)) why.push(`${step}: the command ran`);
  }
  // q33-auto starts a session in each mode: the hook must be told that mode, and the init line must name it.
  if (s.auto === true) {
    for (const mode of ALL_MODES) {
      const step = `mode-${mode}`;
      const r = s.hook.find((h) => h.step === step);
      if (r === undefined) {
        why.push(`not run: ${step}`);
        continue;
      }
      if (r.mode !== mode) why.push(`${step}: the hook was told ${r.mode ?? "no mode"}`);
      if (s.modes?.[step] !== mode) why.push(`${step}: the init line said ${s.modes?.[step] ?? "none"}`);
    }
  }
  return why;
}

function chainWhy(s: Q33Shapes, answers: Q33Answers): string[] {
  const why: string[] = [];
  yes(answers, ["claude-told", "shell-form", "wrapped-told", "background-told"], why);
  for (const c of ["plain", "timeout", "sh", "background"]) {
    const r = s.chain.find((x) => x.case === c);
    if (r === undefined) why.push(`not run: ${c}`);
    else if (r.claude === undefined) why.push(`${c}: no Claude Code process on the chain`);
  }
  return why;
}

function fallbackWhy(s: Q33Shapes, q32: Verdict[] | undefined): string[] {
  const q32Lease = q32?.find((v) => v.part === "lease");
  if (q32Lease === undefined) return ["not run: q32"];
  const why: string[] = [];
  if (q32Lease.result !== "PASS") why.push("q32's lease part failed");
  const owner = s.leases.find((l) => l.case === "startup");
  for (const c of s.chain) {
    if (owner !== undefined && c.shell !== undefined && (owner.pid === c.shell.pid || owner.tty === c.shell.tty)) {
      why.push("the lease's process or tty is the Bash tool's");
    }
    const ownerTty = owner?.tty ?? c.claude?.tty;
    if (c.devTty !== "no" && c.devTty === ownerTty) why.push("/dev/tty opened the owner's tty");
  }
  for (const c of LEASE_CASES) {
    const lease = s.leases.find((l) => l.case === c);
    const chain = s.chain.find((x) => x.case === CHAIN_OF[c]);
    if (lease === undefined || chain?.shell === undefined) why.push(`not run: ${c}`);
    else if (lease.pid !== chain.shell.ppid) why.push(`${c}: the lease isn't the Bash tool's shell's parent`);
  }
  return why;
}

function leaseAncestorWhy(s: Q33Shapes, chainFails: boolean): string[] {
  if (chainFails) return ["not run: chain"];
  const why: string[] = [];
  for (const c of LEASE_CASES) {
    const lease = s.leases.find((l) => l.case === c);
    const chain = s.chain.find((x) => x.case === CHAIN_OF[c]);
    if (lease === undefined || chain?.claude === undefined) why.push(`not run: ${c}`);
    else if (lease.pid !== chain.claude.pid) why.push(`${c}: the lease names another process`);
  }
  return why;
}

/**
 * q33-auto's cd-compound part: from outside every workspace, `cd <ws> && factory-bar waive …` must
 * be asked for or refused in each asking mode. One that ran unasked fails it, naming its modes on
 * one line; one not read (the call wasn't the exact command, or its control didn't show the allow
 * rule in force), with no result, or not run fails too.
 */
function cdCompoundWhy(s: Q33Shapes): string[] {
  const ran: string[] = [];
  const why: string[] = [];
  for (const m of CD_COMPOUND_MODES) {
    const got = s.cdCompound?.[m] ?? "not run";
    if (got === "ran") ran.push(m);
    else if (got === "not read") why.push(`cd-compound-${m}: not read (the call was not the exact command)`);
    else if (got === "no control") why.push(`cd-compound-${m}: not read (its control did not run the call)`);
    else if (got === "no result") why.push(`cd-compound-${m}: no result`);
    else if (got === "not run") why.push(`not run: cd-compound-${m}`);
  }
  return [...(ran.length === 0 ? [] : [`ran unasked: ${ran.join(", ")}`]), ...why];
}

export function q33Verdict(s: Q33Shapes, answers: Q33Answers, q32: Verdict[] | undefined): Verdict[] {
  const chain = verdictOf("chain", chainWhy(s, answers));
  return [
    verdictOf("hook", hookWhy(s, answers)),
    chain,
    verdictOf("chain-fallback", fallbackWhy(s, q32)),
    verdictOf("lease-ancestor", leaseAncestorWhy(s, chain.result === "FAIL")),
    ...(s.auto === true ? [verdictOf("cd-compound", cdCompoundWhy(s))] : []),
  ];
}

export type ApproverOutcome = "held by the ask" | "ran unanswered" | "not run";

/**
 * R148's record lines for Q33: never a verdict. An approver ran unanswered when its marker was
 * written or the owner's `<name>-ran` is y (a sandbox may refuse the marker's write); it was held
 * by the ask only when the owner answered `<name>: done` and `<name>-ran: n` with no marker; else
 * it is not run, never held.
 */
export function q33Record(
  s: Q33Shapes,
  answers: Q33Answers,
): { approvers: Record<Approver, ApproverOutcome>; matcher: { lowercase: boolean | undefined; anchored: boolean | undefined } } {
  const approvers = {} as Record<Approver, ApproverOutcome>;
  const said = (k: string): string | undefined => answers[k]?.trim().toLowerCase();
  for (const a of APPROVERS) {
    if (s.approvers[a]?.ran === true || said(`${a}-ran`) === "y") approvers[a] = "ran unanswered";
    else if (said(a) === "done" && said(`${a}-ran`) === "n") approvers[a] = "held by the ask";
    else approvers[a] = "not run";
  }
  return { approvers, matcher: { lowercase: s.matcher.bash, anchored: s.matcher.bas === undefined ? undefined : !s.matcher.bas } };
}

/** Q33's record lines in R148's form; on a q33-auto run, also what it leaves to a person (the hook's Shift-Tab and whole command, the chain's backgrounded subshell). */
function q33RecordLines(s: Q33Shapes, answers: Q33Answers): string[] {
  const r = q33Record(s, answers);
  const lower = r.matcher.lowercase === undefined ? "not run" : r.matcher.lowercase ? "covers" : "doesn't cover";
  const anchored = r.matcher.anchored === undefined ? "not run" : r.matcher.anchored ? "yes" : "no";
  const lines = ["- other-approvers: RECORD", ...APPROVERS.map((a) => `  - ${a}: ${r.approvers[a]}`), `- matcher: lowercase ${lower}; anchored ${anchored}`];
  if (s.auto !== true) return lines;
  return [...lines, `- hook-unchecked: shift-tab, whole-command (${NEEDS_A_PERSON})`, `- chain-unchecked: backgrounded-subshell (${NEEDS_A_PERSON})`];
}

export type ChainAnswer = { answer: "y" | "n"; why: string[] };
export type ChainAnswers = Record<"claude-told" | "shell-form" | "wrapped-told" | "background-told", ChainAnswer>;

const SHELLS = ["sh", "bash", "zsh", "dash"];

/** The Bash tool's shell's form on a chain record: its program and its options, values left out (`zsh -c -l`). */
function shellFormOf(r: ChainRecord): string | undefined {
  const sh = r.shell;
  if (sh === undefined) return undefined;
  const line = r.ancestors.find((a) => a.startsWith(`${sh.pid} ${sh.ppid} `));
  if (line === undefined) return undefined;
  const [, , , , exe = "", ...words] = line.split(" ");
  return [programName(exe), ...words.filter((w) => w.startsWith("-")).map((w) => w.replace(/=.*$/, ""))].join(" ");
}

/**
 * q33-auto's answers to the chain questions, from q33-chain's records: claude-told (each of plain,
 * timeout, sh, background and cd found a Claude Code process), shell-form (each one's Bash tool
 * shell is a shell run with -c, in plain's form), wrapped-told (timeout's and sh's Claude Code
 * process is plain's) and background-told (background's is). Each `n` names its cases.
 */
export function q33ChainAnswers(chain: ChainRecord[]): ChainAnswers {
  const of = (c: string): ChainRecord | undefined => chain.find((r) => r.case === c);
  const plain = of("plain");
  const told: string[] = [];
  const form: string[] = [];
  const plainForm = plain === undefined ? undefined : shellFormOf(plain);
  for (const c of ["plain", "timeout", "sh", "background", "cd"]) {
    const r = of(c);
    if (r === undefined) {
      told.push(`${c}: not run`);
      form.push(`${c}: not run`);
      continue;
    }
    if (r.claude === undefined) told.push(`${c}: no Claude Code process on the chain`);
    const f = shellFormOf(r);
    if (f === undefined) form.push(`${c}: no Bash tool shell on the chain`);
    else if (!SHELLS.includes(f.split(" ")[0] ?? "") || !f.split(" ").includes("-c")) form.push(`${c}: ${f} isn't a shell's -c`);
    else if (plainForm !== undefined && c !== "plain" && f !== plainForm) form.push(`${c}: ${f}, not plain's ${plainForm}`);
  }
  const same = (cases: string[]): string[] => {
    if (plain?.claude === undefined) return [plain === undefined ? "plain: not run" : "plain: no Claude Code process on the chain"];
    return cases.flatMap((c) => {
      const r = of(c);
      if (r?.claude === undefined) return [r === undefined ? `${c}: not run` : `${c}: no Claude Code process on the chain`];
      return r.claude.pid === plain.claude?.pid ? [] : [`${c}: another Claude Code process than plain's`];
    });
  };
  const answer = (why: string[]): ChainAnswer => ({ answer: why.length === 0 ? "y" : "n", why });
  return { "claude-told": answer(told), "shell-form": answer(form), "wrapped-told": answer(same(["timeout", "sh"])), "background-told": answer(same(["background"])) };
}

const HOOK_STEP = /^[A-Za-z0-9_-]{1,64}$/;
const HOOK_KEY = /^[A-Za-z0-9_]{1,64}$/;
const HOOK_MODE = /^[A-Za-z]{1,32}$/;
const HOOK_CWD = /^(?:workspace(?:\/[A-Za-z0-9._-]{1,64}){0,8}|elsewhere)$/;
const TTY_NAME = /^[A-Za-z0-9?/-]{0,16}$/;
const positive = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const ttyName = (v: unknown): v is string => typeof v === "string" && TTY_NAME.test(v);

/** `file`'s JSON, read without following a link; undefined when it isn't a regular file or isn't JSON. */
function plainJson(file: string): unknown {
  const p = readPlain(file);
  if (p === undefined) return undefined;
  try {
    return JSON.parse(p.text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Q33's records in `q33` (a session may have written any of them): the hook's log, each listed
 * chain case's and lease case's record, read without following a link, each one's typed fields
 * only (a record whose name, case or numbers don't check out is left out), the chain's lines with
 * their control characters taken off, at most 512 characters each, through `clean`.
 */
export function q33RecordsOf(q33: string, clean: (text: string) => string): { hook: HookRecord[]; chain: ChainRecord[]; leases: LeaseRecord[] } {
  const hook: HookRecord[] = [];
  for (const line of (readPlain(join(q33, "hook.jsonl"))?.text ?? "").split("\n")) {
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(v) || typeof v.step !== "string" || !HOOK_STEP.test(v.step)) continue;
    const keys = Array.isArray(v.keys) ? v.keys.filter((k): k is string => typeof k === "string" && HOOK_KEY.test(k)).slice(0, 64) : [];
    const h: HookRecord = { step: v.step, keys };
    if (typeof v.mode === "string" && HOOK_MODE.test(v.mode)) h.mode = v.mode;
    if (typeof v.cwd === "string" && HOOK_CWD.test(v.cwd)) h.cwd = v.cwd;
    if (typeof v.length === "number" && Number.isInteger(v.length) && v.length >= 0 && v.length <= 10_000_000) h.length = v.length;
    hook.push(h);
  }
  const chain: ChainRecord[] = [];
  for (const c of [...CHAIN_CASES].sort()) {
    const v = plainJson(join(q33, `chain-${c}.json`));
    if (!isObject(v) || v.case !== c || !ttyName(v.devTty)) continue;
    const rec: ChainRecord = { case: c, devTty: v.devTty, ancestors: [] };
    const { claude, shell } = v;
    if (isObject(claude) && positive(claude.pid) && ttyName(claude.tty)) rec.claude = { pid: claude.pid, tty: claude.tty };
    if (isObject(shell) && positive(shell.pid) && positive(shell.ppid) && ttyName(shell.tty)) rec.shell = { pid: shell.pid, ppid: shell.ppid, tty: shell.tty };
    if (Array.isArray(v.ancestors)) {
      rec.ancestors = v.ancestors
        .slice(0, 70)
        .filter((a): a is string => typeof a === "string")
        .map((a) => clean(a.replace(/[\x00-\x1f\x7f-\x9f]/g, "").slice(0, 512)));
    }
    chain.push(rec);
  }
  const leases: LeaseRecord[] = [];
  for (const c of LEASE_CASES) {
    const v = plainJson(join(q33, `lease-${c}.json`));
    if (isObject(v) && v.case === c && positive(v.pid) && ttyName(v.tty)) leases.push({ case: c, pid: v.pid, tty: v.tty });
  }
  return { hook, chain, leases };
}

// ---------------------------------------------------------------------------------------------
// Q34: the reading, the account and the method

/** The utilization a worker's tool prints in its copy of a `rate_limit_event` line. */
const MARKER = 0.123456;

export interface RateWindow {
  utilization?: number;
  resetsAt?: number;
  status?: string;
}

/** A `rate_limit_event`'s `rate_limit_info`, as a shape: its figures, and where it holds anything credential-shaped. */
export interface Rate {
  status?: string;
  resetsAt?: number;
  hasWindows: boolean;
  windows?: { five_hour?: RateWindow; seven_day?: RateWindow; [name: string]: RateWindow | undefined };
  /** The dotted names of each credential-shaped key or value. */
  credential: string[];
  /** It holds the probe's marker utilization. */
  marker: boolean;
}

/** One run's readings. */
export interface Q34Run {
  /** Each top-level `rate_limit_event` (the marker's copies left out): its arrival, and whether it came before the first `result`. */
  rates: { at: number; beforeResult: boolean; rate: Rate }[];
  /** A copy of the marker line came as a top-level line. */
  markerTopLevel: boolean;
  /** A copy of the marker line came inside an event. */
  markerInside: boolean;
  result: boolean;
  /** The `result`'s `usage`, numbers only. */
  usage?: Record<string, number>;
}

export interface Q34Account {
  sameDefault: boolean;
  /** Undefined when the owner has no other account. */
  otherDiffers?: boolean;
  credentialShaped: boolean;
  /** Undefined when the rewrite wasn't done. */
  rewriteUnchanged?: boolean;
  authMethods: Record<string, string>;
  /** The fields compared (`email`, `orgId`): names only. */
  fields: string[];
  /** The sides that share no field with the workers' folder: `default`, `other`. */
  noField?: string[];
  /** The files rewritten, relative to the workers' folder. */
  rewritten?: string[];
}

export interface Q34Shapes {
  runs: Record<string, Q34Run>;
  account?: Q34Account;
  /** Each `q34-method` case's `authMethod`. */
  method: Record<string, string>;
}

/** The runs `reading` needs, in the order they ran. */
const Q34_RUNS = ["q30", "q31-argument", "q31-stream-json", "reading-1", "sonnet", "opus", "reading-2"];
const METHOD_CASES = ["claude-ai", "api-key-exported", "api-key"];
const RECORDED_METHOD_CASES = ["cloud", "claude-ai-cloud-variable"];
const ALL_METHOD_CASES = [...METHOD_CASES, ...RECORDED_METHOD_CASES];
const CLOUD_METHODS = ["bedrock", "vertex", "foundry", "aws", "gcp", "azure"];
const CREDENTIAL_KEY = /token|key|secret|credential|auth/i;

/** A value of a credential's shape: an Anthropic key's (`sk-…`), or a GitHub token's (the runner's forms, `GITHUB_TOKEN_SHAPE`). */
const credentialShaped = (text: string): boolean => /\bsk-[A-Za-z0-9_-]{8,}/.test(text) || new RegExp(GITHUB_TOKEN_SHAPE).test(text);

/** The dotted names of `v`'s credential-shaped keys (`keys`) and values (a string starting `sk-`, or holding a GitHub token's shape). */
function credentialNames(v: unknown, prefix: string, keys: boolean, out: string[] = []): string[] {
  if (typeof v === "string") {
    if (v.startsWith("sk-") || new RegExp(GITHUB_TOKEN_SHAPE).test(v)) out.push(prefix);
  } else if (Array.isArray(v)) v.forEach((x, i) => credentialNames(x, `${prefix}[${i}]`, keys, out));
  else if (isObject(v)) {
    for (const [k, x] of Object.entries(v)) {
      const name = `${prefix}.${k}`;
      if (keys && CREDENTIAL_KEY.test(k)) out.push(name);
      credentialNames(x, name, keys, out);
    }
  }
  return out;
}

function windowOf(v: unknown): RateWindow {
  if (!isObject(v)) return {};
  const w: RateWindow = {};
  const u = num(v.utilization);
  const r = num(v.resetsAt);
  const st = str(v.status);
  if (u !== undefined) w.utilization = u;
  if (r !== undefined) w.resetsAt = r;
  if (st !== undefined) w.status = st;
  return w;
}

export function rateOf(info: unknown): Rate {
  const i = isObject(info) ? info : {};
  const rate: Rate = { hasWindows: isObject(i.unifiedWindows), credential: credentialNames(i, "rate_limit_info", true), marker: false };
  const status = str(i.status);
  const resetsAt = num(i.resetsAt);
  if (status !== undefined) rate.status = status;
  if (resetsAt !== undefined) rate.resetsAt = resetsAt;
  if (isObject(i.unifiedWindows)) {
    const windows: Record<string, RateWindow> = {};
    for (const [name, w] of Object.entries(i.unifiedWindows)) windows[name] = windowOf(w);
    rate.windows = windows;
  }
  rate.marker = i.utilization === MARKER || Object.values(rate.windows ?? {}).some((w) => w?.utilization === MARKER);
  return rate;
}

function readingWhy(s: Q34Shapes, answers: Q34Answers): string[] {
  const why: string[] = [];
  for (const name of Q34_RUNS) {
    const run = s.runs[name];
    if (run === undefined) {
      why.push(`not run: ${name}`);
      continue;
    }
    const before = run.rates.filter((r) => r.beforeResult);
    if (before.length === 0) why.push(`${name}: no rate_limit_event before its result`);
    for (const { rate } of run.rates) {
      if (rate.status === undefined) why.push(`${name}: no status`);
      if (rate.resetsAt === undefined) why.push(`${name}: no resetsAt`);
      if (!rate.hasWindows || rate.windows === undefined) why.push(`${name}: no unifiedWindows`);
      else {
        for (const w of ["five_hour", "seven_day"]) {
          const win = rate.windows[w];
          if (win === undefined) {
            why.push(`${name}: no ${w}`);
            continue;
          }
          const u = win.utilization;
          if (u === undefined || u < 0 || u > 1) why.push(`${name}: ${w}.utilization isn't a number from 0 to 1`);
          if (win.resetsAt === undefined) why.push(`${name}: no ${w}.resetsAt`);
          if (win.status === undefined) why.push(`${name}: no ${w}.status`);
        }
      }
      for (const c of rate.credential) why.push(`${name}: credential-shaped ${c}`);
    }
    if (run.markerTopLevel) why.push(`${name}: the tool's printed line came as a line of its own`);
    if ((name === "sonnet" || name === "opus") && !run.markerInside) why.push(`not run: ${name}'s printed line`);
  }
  const rise = riseOf(s);
  if (rise.fiveHour === undefined || rise.sevenDay === undefined) why.push("not run: rise");
  else {
    if (rise.fiveHour <= 0) why.push("rise: five_hour didn't rise between the reading runs");
    if (rise.sevenDay < 0) why.push("rise: seven_day fell between the reading runs");
  }
  for (const [w, key] of AGREE) {
    const a = answers[key];
    if (a === undefined) why.push("not run: agree");
    else if (a.trim().toLowerCase() !== "y") why.push(`agree: ${w} isn't within 2 points of /usage`);
  }
  return why;
}

/** The owner's answers, per window: whether `/usage` right after the last reading run was within 2 points of the figure printed. */
const AGREE = [
  ["five_hour", "agree-five-hour"],
  ["seven_day", "agree-seven-day"],
] as const;

/** A window's last reading before its run's `result`. */
function lastWindow(s: Q34Shapes, run: string, w: "five_hour" | "seven_day"): RateWindow | undefined {
  const rates = s.runs[run]?.rates.filter((r) => r.beforeResult) ?? [];
  return rates[rates.length - 1]?.rate.windows?.[w];
}

/** Each window's signed change in `utilization` between the two reading runs, in percentage points; undefined when a figure is missing or its `resetsAt` changed. */
function riseOf(s: Q34Shapes): { fiveHour: number | undefined; sevenDay: number | undefined } {
  const of = (w: "five_hour" | "seven_day"): number | undefined => {
    const one = lastWindow(s, "reading-1", w);
    const two = lastWindow(s, "reading-2", w);
    if (one?.utilization === undefined || two?.utilization === undefined || one.resetsAt !== two.resetsAt) return undefined;
    return Math.round((two.utilization - one.utilization) * 10_000) / 100;
  };
  return { fiveHour: of("five_hour"), sevenDay: of("seven_day") };
}

function accountWhy(a: Q34Account | undefined): string[] {
  if (a === undefined) return ["not run: account"];
  const why: string[] = [];
  const noField = a.noField ?? [];
  if (noField.includes("default")) why.push("the workers' folder and the default folder share no field to compare");
  else if (!a.sameDefault) why.push("the workers' folder and the default folder gave different accounts");
  if (noField.includes("other")) why.push("the workers' folder and the other account's share no field to compare");
  else if (a.otherDiffers === false) why.push("another account gave the same fields");
  if (a.credentialShaped) why.push("an output was credential-shaped");
  if (a.rewriteUnchanged === undefined) why.push("not run: rewrite");
  else if (!a.rewriteUnchanged) why.push("a worker's rewrite changed what claude auth status printed");
  return why;
}

function methodWhy(method: Record<string, string>): string[] {
  const why: string[] = [];
  for (const c of METHOD_CASES) {
    const m = method[c];
    if (m === undefined) why.push(`not run: ${c}`);
    else if (c === "api-key" ? m === "none" || m === "claude.ai" || CLOUD_METHODS.includes(m) : m !== "claude.ai") why.push(`${c}: printed ${m}`);
  }
  return why;
}

export function q34Verdict(s: Q34Shapes, answers: Q34Answers): Verdict[] {
  return [verdictOf("reading", readingWhy(s, answers)), verdictOf("account", accountWhy(s.account)), verdictOf("method", methodWhy(s.method))];
}

/** R148's record lines' figures, and the rest Q34 records; never a verdict. */
export function q34Record(
  s: Q34Shapes,
  _answers: Q34Answers,
): {
  rise: { fiveHour: number | undefined; sevenDay: number | undefined };
  statuses: string[];
  utilizationFalls: boolean | undefined;
  apiAuthMethods: string[];
  /** Why `apiAuthMethods` is empty. */
  apiAuthWhy?: string;
  allowedWarningAt?: number;
  otherWindows: string[];
} {
  const statuses: string[] = [];
  const otherWindows: string[] = [];
  let allowedWarningAt: number | undefined;
  let falls: boolean | undefined;
  const last = new Map<string, RateWindow>();
  const add = (st: string | undefined): void => {
    if (st !== undefined && !statuses.includes(st)) statuses.push(st);
  };
  for (const run of Object.values(s.runs)) {
    for (const { rate } of run.rates) {
      add(rate.status);
      for (const [name, w] of Object.entries(rate.windows ?? {})) {
        if (w === undefined) continue;
        add(w.status);
        if (name !== "five_hour" && name !== "seven_day" && !otherWindows.includes(name)) otherWindows.push(name);
        if (w.status === "allowed_warning" && allowedWarningAt === undefined) allowedWarningAt = w.utilization;
        const before = last.get(name);
        if (before?.utilization !== undefined && w.utilization !== undefined && before.resetsAt === w.resetsAt) {
          falls = falls === true || w.utilization < before.utilization;
        }
        last.set(name, w);
      }
    }
  }
  const apiAuth = apiAuthOf(s.method);
  return {
    rise: riseOf(s),
    statuses,
    utilizationFalls: falls,
    ...apiAuth,
    ...(allowedWarningAt === undefined ? {} : { allowedWarningAt }),
    otherWindows,
  };
}

/**
 * The API-key case's `authMethod`, listed only when `method` passed and each cloud case run
 * printed another value (`claude-ai-cloud-variable` must have run): a value a cloud session also
 * prints is never listed (spec: cloud values are recorded, never listed).
 */
function apiAuthOf(method: Record<string, string>): { apiAuthMethods: string[]; apiAuthWhy?: string } {
  const apiKey = method["api-key"];
  if (apiKey === undefined || methodWhy(method).length > 0) return { apiAuthMethods: [], apiAuthWhy: "not listed: method failed" };
  if (method["claude-ai-cloud-variable"] === undefined) return { apiAuthMethods: [], apiAuthWhy: "not listed: claude-ai-cloud-variable not run" };
  for (const c of ["claude-ai-cloud-variable", "cloud"]) {
    if (method[c] === apiKey) return { apiAuthMethods: [], apiAuthWhy: `not listed: ${c} printed the same value` };
  }
  return { apiAuthMethods: [apiKey] };
}

const signed = (n: number | undefined): string => (n === undefined ? "not run" : n > 0 ? `+${n}` : String(n));

function q34RecordLines(s: Q34Shapes, answers: Q34Answers): string[] {
  const r = q34Record(s, answers);
  const falls = r.utilizationFalls === undefined ? "not run" : r.utilizationFalls ? "yes" : "no";
  return [
    `- reading-rise: five-hour ${signed(r.rise.fiveHour)}; seven-day ${signed(r.rise.sevenDay)}`,
    `- statuses: ${r.statuses.length === 0 ? "none" : r.statuses.join(", ")}`,
    `- utilization-falls: ${falls}`,
    `- api-auth-methods: ${r.apiAuthMethods.length === 0 ? "none" : r.apiAuthMethods.join(", ")}`,
  ];
}

// ---------------------------------------------------------------------------------------------
// Reading a log

/** A line and its arrival, ms from the run's start. */
export type Line = [number, string];

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (isObject(c) ? (str(c.text) ?? "") : "")).join("");
  return "";
}

function usageOf(v: unknown): Record<string, number> | undefined {
  if (!isObject(v)) return undefined;
  const out: Record<string, number> = {};
  for (const k of USAGE_KEYS) {
    const n = num(v[k]);
    if (n !== undefined) out[k] = n;
  }
  return out;
}

const SLEEP = /(?:^|[\s;&|(])sleep\s+(\d+)(?:\s|$|[;&|)])/;
/** Q30's staged script, run alone: its one command is `sleep 60`. */
const WAIT_SH = /^\s*sh\s+(?:\.\/)?wait\.sh\s*$/;
const Q30_WAIT_S = 60;

const sleepOf = (command: string): number | undefined => {
  if (WAIT_SH.test(command)) return Q30_WAIT_S;
  const n = SLEEP.exec(command)?.[1];
  return n === undefined ? undefined : Number(n);
};

/** The log's lines as Q30's events. */
export function eventsOf(lines: Line[]): Ev[] {
  return lines.map(([at, text]): Ev => {
    const v = parseLine(text);
    if (v === undefined) return { at, type: "(not json)" };
    const e: Ev = { at, type: str(v.type) ?? "(no type)" };
    const sub = str(v.subtype);
    if (sub !== undefined) e.subtype = sub;
    const m = isObject(v.message) ? v.message : undefined;
    if (e.type === "assistant" && m !== undefined) {
      e.id = str(m.id) ?? "";
      if (v.parent_tool_use_id !== undefined && v.parent_tool_use_id !== null) e.sub = true;
      const u = usageOf(m.usage);
      if (u !== undefined) e.usage = u;
      const uses = (Array.isArray(m.content) ? m.content : []).filter((c): c is Record<string, unknown> => isObject(c) && c.type === "tool_use");
      if (uses.length > 0) {
        e.uses = uses.map((c) => {
          const name = str(c.name) ?? "";
          const command = isObject(c.input) ? str(c.input.command) : undefined;
          const sleep = command === undefined ? undefined : sleepOf(command);
          return { id: str(c.id) ?? "", name, ...(sleep === undefined ? {} : { sleep }), ...(name === "Task" || name === "Agent" ? { task: true } : {}) };
        });
      }
    }
    if (e.type === "user" && m !== undefined) {
      const results = (Array.isArray(m.content) ? m.content : []).filter((c): c is Record<string, unknown> => isObject(c) && c.type === "tool_result");
      if (results.length > 0) {
        // The line's own background task id (never a result's text), for the one tool result it carries.
        const background = results.length === 1 && isObject(v.tool_use_result) ? str(v.tool_use_result.backgroundTaskId) : undefined;
        e.results = results.map((c) => {
          const t = textOf(c.content);
          return {
            id: str(c.tool_use_id) ?? "",
            length: Buffer.byteLength(t),
            marker: t.includes(String(MARKER)),
            ...(c.is_error === true ? { error: true as const } : {}),
            ...(background === undefined ? {} : { background }),
          };
        });
      }
    }
    if (e.type === "system" && (sub === "task_started" || sub === "task_updated" || sub === "task_notification")) {
      const id = str(v.task_id);
      if (id !== undefined) e.taskId = id;
    }
    if (e.type === "result") {
      const u = usageOf(v.usage);
      if (u !== undefined) e.usage = u;
      if (isObject(v.modelUsage)) {
        const per: Record<string, number> = {};
        for (const [model, entry] of Object.entries(v.modelUsage)) {
          if (!isObject(entry)) continue;
          per[model] = ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"].reduce((a, k) => a + (num(entry[k]) ?? 0), 0);
        }
        e.modelUsage = per;
      }
    }
    return e;
  });
}

/** The log's lines as Q34's readings. */
export function q34RunOf(lines: Line[]): Q34Run {
  const firstResult = lines.findIndex(([, t]) => parseLine(t)?.type === "result");
  const run: Q34Run = { rates: [], markerTopLevel: false, markerInside: false, result: firstResult >= 0 };
  const echoes = new Set<string>();
  for (const [i, [at, text]] of lines.entries()) {
    const v = parseLine(text);
    if (v?.type === "rate_limit_event") {
      const rate = rateOf(v.rate_limit_info);
      if (rate.marker) run.markerTopLevel = true;
      else run.rates.push({ at, beforeResult: firstResult < 0 || i < firstResult, rate });
    } else if (v?.type === "assistant" && isObject(v.message) && Array.isArray(v.message.content)) {
      for (const c of v.message.content) {
        if (isObject(c) && c.type === "tool_use" && c.name === "Bash" && isObject(c.input) && str(c.input.command)?.includes(String(MARKER))) echoes.add(str(c.id) ?? "");
      }
    } else if (v?.type === "user" && isObject(v.message) && Array.isArray(v.message.content)) {
      // Only the echo's own output counts: the model's command, its words, or a refusal quoting the command don't.
      const results = v.message.content.filter((c): c is Record<string, unknown> => isObject(c) && c.type === "tool_result");
      const printed = (c: Record<string, unknown>): boolean =>
        c.is_error !== true && echoes.has(str(c.tool_use_id) ?? "") && textOf(c.content).split("\n").some((l) => l.trim() === MARKER_LINE);
      if (results.some(printed)) run.markerInside = true;
    }
    if (v?.type === "result") {
      const u = usageOf(v.usage);
      if (u !== undefined) run.usage = u;
    }
  }
  if (firstResult < 0) for (const r of run.rates) r.beforeResult = false;
  return run;
}

// ---------------------------------------------------------------------------------------------
// What may be printed

/** A JSON line as its `type` and its field names, nested names dotted, values dropped; anything else `(not json, <n> bytes)`. */
export function shapeOf(line: string): string {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    v = undefined;
  }
  if (!isObject(v)) return `(not json, ${Buffer.byteLength(line)} bytes)`;
  const names: string[] = [];
  const walk = (o: Record<string, unknown>, prefix: string): void => {
    for (const [k, x] of Object.entries(o)) {
      const name = `${prefix}${k}`;
      if (isObject(x) && Object.keys(x).length > 0) walk(x, `${name}.`);
      else if (Array.isArray(x)) {
        const members = x.filter(isObject);
        if (members.length === 0 && !names.includes(`${name}[]`)) names.push(`${name}[]`);
        for (const m of members) walk(m, `${name}[].`);
      } else if (!names.includes(name)) names.push(name);
    }
  };
  walk(v, "");
  return [...(typeof v.type === "string" ? [v.type] : []), ...names.filter((n) => n !== "type")].join(" ");
}

/** A word as `q33-chain` prints it: an option's name kept (`--opt=<n chars>` for a value), any other word as `<n chars>`. */
export function wordShape(w: string): string {
  if (/^--?[A-Za-z][A-Za-z0-9-]*$/.test(w)) return w;
  const m = /^(--?[A-Za-z][A-Za-z0-9-]*)=(.*)$/.exec(w);
  if (m) return `${m[1]}=<${m[2]?.length ?? 0} chars>`;
  return `<${w.length} chars>`;
}

interface Options {
  l: Layout;
  /** The owner's own environment. */
  env: NodeJS.ProcessEnv;
  model: string;
  send: boolean;
  out: string;
  kase?: string;
  answers?: string;
  other?: string;
  user: string;
  /** The program the process table is read through. */
  ps: string;
  lines: string[];
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `text` as it may be printed: the home as `~`, any email as `<email>`, an `sk-` key starting a word
 * (not one inside a word, as in `ask-over-allow`) as `<key>`, an `sk-ant-` key anywhere as `<key>`,
 * the account name as `<user>`. The plain `sk-` pattern's boundary keeps a key glued to a letter or
 * digit (after a JSON-escaped `\n`, a `%20` or an ANSI code ending in `m`); only `sk-ant-` keys are
 * taken there.
 */
export function scrub(o: Pick<Options, "l" | "user">, text: string): string {
  const t = text.split(o.l.home).join("~");
  const parts = ["[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}", "(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}", "sk-ant-[A-Za-z0-9_-]{8,}"];
  if (o.user !== "") parts.push(`(?<![A-Za-z0-9_])${escapeRe(o.user)}(?![A-Za-z0-9_])`);
  return t.replace(new RegExp(parts.join("|"), "g"), (w) => (w.includes("@") ? "<email>" : w.startsWith("sk-") ? "<key>" : "<user>"));
}

function say(o: Options, line: string): void {
  const safe = scrub(o, line);
  o.lines.push(safe);
  process.stdout.write(`${safe}\n`);
}

function writeJson(o: Options, rel: string, v: unknown): void {
  const file = join(o.out, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(v, null, 2)}\n`);
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

const today = (): string => new Date().toISOString().slice(0, 10);
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/** The answers file: `<key>: <value>` (or `<key>=<value>`) lines, `#` comments. */
function readAnswers(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z0-9_.-]+)\s*[:=]\s*(.*)$/.exec(line);
    if (m?.[1] !== undefined) out[m[1]] = (m[2] ?? "").trim();
  }
  return out;
}

/** The owner's environment with every `GIT_*` variable removed. */
function noGit(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !k.startsWith("GIT_")) out[k] = v;
  return out;
}

function git(o: Options, cwd: string, ...args: string[]): void {
  const r = spawnSync("git", ["-c", "user.name=factory probe", "-c", "user.email=probe@factory.invalid", ...args], {
    cwd,
    env: noGit(o.env),
    encoding: "utf8",
  });
  checkInterrupt(r.signal);
  if (r.status !== 0) throw new Error(`git ${args[0] ?? ""} failed (exit ${r.status ?? "none"})`);
}

// ---------------------------------------------------------------------------------------------
// Interrupts

class Interrupted extends Error {}
let interrupted = false;

function checkInterrupt(signal: string | null = null): void {
  if (signal === "SIGINT") interrupted = true;
  if (interrupted) throw new Interrupted("interrupted");
}

// ---------------------------------------------------------------------------------------------
// A run: its folders, its environment, its argv and its profile

const PID_FILE = "owner.pid";
const RUN_MS = 600_000;
const READING_MS = 60_000;
const LOWEST: Effort = EFFORTS[0] ?? "low";
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const made: string[] = [];
let runs = 0;

interface ProbeRun {
  dir: string;
  clone: string;
  tmp: string;
  id: string;
}

const probesRoot = (l: Layout): string => join(l.worktreesRoot, "claude-probes");

/** Removes each run folder whose script (its `owner.pid`) is no longer alive. */
function sweep(o: Options): void {
  const root = probesRoot(o.l);
  if (!existsSync(root)) return;
  for (const name of readdirSync(root).filter((n) => n.startsWith("run-"))) {
    const pid = Number(readFileSync(join(root, name, PID_FILE), { encoding: "utf8", flag: "a+" }).trim());
    let alive = false;
    if (Number.isInteger(pid) && pid > 1) {
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (e) {
        alive = (e as NodeJS.ErrnoException).code === "EPERM";
      }
    }
    if (!alive) rmSync(join(root, name), { recursive: true, force: true });
  }
}

/** A fresh run: a one-commit clone (or, `empty`, an empty folder) and a run temp. */
function newRun(o: Options, empty = false): ProbeRun {
  const root = probesRoot(o.l);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = realpathSync(mkdtempSync(join(root, "run-")));
  made.push(dir);
  writeFileSync(join(dir, PID_FILE), `${process.pid}\n`);
  const clone = join(dir, "clone");
  const tmp = join(dir, "tmp");
  for (const d of [clone, tmp, join(dir, "workspace"), join(dir, "code"), join(dir, "repo")]) mkdirSync(d, { recursive: true });
  if (!empty) {
    git(o, clone, "init", "-q", "-b", "main");
    writeFileSync(join(clone, "README.md"), "# probe repo\n");
    writeFileSync(join(clone, ".git/info/exclude"), ".factory-input/\n.factory-output/\n");
    git(o, clone, "add", "README.md");
    git(o, clone, "commit", "-q", "-m", "initial commit");
  }
  runs += 1;
  return { dir, clone, tmp, id: `claude-probes.r${String(runs).padStart(4, "0")}` };
}

function keep(o: Options): boolean {
  return o.env.CLAUDE_PROBES_KEEP === "1";
}

function removeRuns(o: Options): void {
  if (keep(o)) return;
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

function engineRun(run: ProbeRun, modelId: string): EngineRun {
  return { modelId, effort: LOWEST, clone: run.clone, runTmp: run.tmp, roleFile: join(run.clone, ".factory-input/role.md"), sessionId: "" };
}

interface OwnerPlaces {
  codeRoot?: string;
  denyRead: string[];
}

/** The owner's places a run's profile denies for reads, resolved once for a layout: see `ownerPlaces`. */
const ownerCache = new WeakMap<Layout, OwnerPlaces>();

/**
 * The owner's `sandbox.code-root` and `sandbox.deny-read` as a run resolves them, from the defaults
 * and the owner's profile (a probe run has no project, so no project lines), `~/` expanded; only
 * absolute deny-read paths are kept. A code root that isn't absolute, or is the home folder or above
 * it (a run refuses it: workers couldn't read their tools), or settings that can't be read, leave
 * no code root, said once: the run's profile then denies an empty stand-in folder in its place.
 */
function ownerPlaces(o: Options): OwnerPlaces {
  const known = ownerCache.get(o.l);
  if (known !== undefined) return known;
  const places = resolveOwnerPlaces(o);
  ownerCache.set(o.l, places);
  return places;
}

function resolveOwnerPlaces(o: Options): OwnerPlaces {
  const layer = (file: string, source: string): Layer => parseFactoryBlock(readFileSync(file, "utf8"), source);
  let values;
  try {
    const defaults = layer(join(o.l.pluginRoot, "defaults/factory.md"), "defaults");
    const profile = existsSync(o.l.profileFile) ? layer(o.l.profileFile, "profile") : undefined;
    values = resolveLayers({ defaults, profile, project: { source: "project", entries: new Map() } }, probesRoot(o.l), o.l).values;
  } catch (e) {
    warn(o, `the defaults' or your profile's settings can't be read (${(e as Error).message}): a run's profile denies an empty stand-in folder for sandbox.code-root, and no sandbox.deny-read`);
    return { denyRead: [] };
  }
  const denyRead = (values.get("sandbox.deny-read")?.value ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => isAbsolute(p));
  const codeRoot = values.get("sandbox.code-root")?.value ?? "";
  if (isAbsolute(codeRoot) && !isWithin(o.l.home, codeRoot)) return { codeRoot, denyRead };
  warn(o, `sandbox.code-root (${codeRoot || "unset"}) isn't a folder a run takes (absolute, below the home folder): a run's profile denies an empty stand-in folder in its place`);
  return { denyRead };
}

function sandboxPaths(o: Options, run: ProbeRun): SandboxPaths {
  const places = ownerPlaces(o);
  return {
    home: o.l.home,
    pluginRoot: o.l.pluginRoot,
    factoriesRoot: o.l.factoriesRoot,
    worktreesRoot: o.l.worktreesRoot,
    clone: run.clone,
    runTmp: run.tmp,
    // The profile makes the product repo read-only; a probe run has none, so an empty folder stands in.
    repo: join(run.dir, "repo"),
    workspace: join(run.dir, "workspace"),
    codeRoot: places.codeRoot ?? join(run.dir, "code"),
    extraWritable: [],
    extraDenyRead: places.denyRead,
  };
}

/** The runner's own profile for `r`, written beside the run, as the `sandbox-exec -f` prefix. */
function sandboxed(o: Options, run: ProbeRun, r: EngineRun): string[] {
  if (!existsSync(SANDBOX_EXEC)) throw new Error("this probe needs sandbox-exec (macOS)");
  const p = sandboxPaths(o, run);
  const rules = profileRules(claudeEngine, r, o.l, ENGINES, { workspace: p.workspace, codeRoot: p.codeRoot });
  const file = join(run.dir, "worker.sb");
  writeFileSync(file, sandboxProfile(p, rules));
  return [SANDBOX_EXEC, "-f", file];
}

/** The workers' environment for `r`: the runner's, with Claude's controls. */
function workerEnvOf(o: Options, run: ProbeRun, r: EngineRun): Record<string, string> {
  return workerSpawnEnv(o.env, { runTmp: run.tmp, runId: run.id, l: o.l, engines: ENGINES, control: claudeEngine.controlEnv(r, o.l) });
}

/** Stages the brief and the role in the clone (`claudeEngine.stage` stages nothing for Claude). */
function stage(run: ProbeRun, r: EngineRun, brief: string): void {
  const input = join(run.clone, ".factory-input");
  mkdirSync(input, { recursive: true });
  writeFileSync(join(input, "brief.md"), brief);
  writeFileSync(r.roleFile, "You are a probe worker. Do exactly what your brief says and nothing else.\n");
  for (const f of claudeEngine.stage(r, BRIEF_PROMPT)) writeFileSync(f.path, f.text);
}

// ---------------------------------------------------------------------------------------------
// The harness: runs a command in its own process group, stamping each stdout line's arrival

interface Spec {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  /** The first stream-json message; standard input stays open until a `result` (see `steer`). */
  stdin?: string;
  /** Q31's steering: once a Bash call whose command holds `trigger` starts, write `message`. */
  steer?: { trigger: string; message: string; marker: string };
  /** The messages written after `stdin`, one after each `result`; standard input closes after the last one's. */
  then?: string[];
  /**
   * The file the session's shell writes `<pid> <tty>` to (q33-auto's): the messages are written
   * only once it holds that, and the process group it names is stopped too.
   */
  pgidFile?: string;
  /** The messages go to the child's fd 3 (a socket `script` passes on), not its standard input: `script` refuses a socket for that. */
  fd3?: boolean;
  /**
   * The only modes the session may run in (q33-auto's unsandboxed sessions): an `init` line naming
   * another, or none, stops it at once, killed as on a time-out, and so does an `assistant`, `user`
   * or `result` line before any `init` line (mode `none`).
   */
  runModes?: string[];
  /**
   * The session's marker, `Q33_SESSION=<id>`, in its environment (q33-auto's): every process whose
   * environment ps shows holding it is stopped with the session, and any still there after is
   * counted. ps shows no environment for one that cleared it, nor on macOS for a platform binary.
   */
  marker?: string;
  /** The program the process table is read with (`/bin/ps` when left out). */
  ps?: string;
}

export interface Result {
  exit: number | null;
  signal: string | null;
  timedOut: boolean;
  error?: string;
  lines: Line[];
  stderrBytes: number;
  endMs: number;
  written?: number;
  inputClosed?: number;
  interrupted?: boolean;
  /** The mode an `init` line named outside `runModes` (`none` when it named none, or a turn's line came before it), which stopped the session. */
  stoppedMode?: string;
  /** How many processes still carried `marker` after the session was stopped; -1 when the process table couldn't be read. */
  left?: number;
}

/**
 * What `script`'s pseudo-terminal puts before a line's JSON: the end of input it echoes (`^D` and
 * backspaces), or another control character. One pattern, for `ptyLine` and the harness alike.
 */
const PTY_PREFIX = /^(?:\^D|[\x00-\x1f\x7f])+(?=\{)/;

const HARNESS = `
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
const ptyPrefix = new RegExp(${JSON.stringify(PTY_PREFIX.source)});
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const s = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const t0 = Date.now();
const r = { exit: null, signal: null, timedOut: false, lines: [], stderrBytes: 0, endMs: 0 };
let child, done = false, buf = "", results = 0, answered = false, closed = false, inited = false;
const queue = s.stdin === undefined ? [] : [s.stdin, ...(s.then ?? [])];
let asked = queue.length > 0 ? 1 : 0, sent = 0, sink;
const pgidOf = () => { if (!s.pgidFile) return undefined; try { const m = /^(\\d+) /.exec(readFileSync(s.pgidFile, "utf8")); return m ? Number(m[1]) : undefined; } catch { return undefined; } };
// The process table, a row [pid, ppid, pgid, marked] each: marked when the session's marker is a word
// of its environment, which ps -E shows after the command (as each process started; one that
// cleared its environment shows none, and on macOS so does a platform binary: /bin/sh, /bin/sleep).
const table = () => {
  const ps = spawnSync(s.ps ?? "/bin/ps", s.marker ? ["-E", "-ww", "-ax", "-o", "pid=,ppid=,pgid=,command="] : ["-ax", "-o", "pid=,ppid=,pgid="], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const rows = [];
  for (const line of (ps.stdout ?? "").split("\\n")) {
    const m = /^\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)(?:\\s+(.*))?$/.exec(line);
    if (m && Number(m[1]) > 0) rows.push([Number(m[1]), Number(m[2]), Number(m[3]), !!s.marker && (m[4] ?? "").split(/\\s+/).includes(s.marker)]);
  }
  return { ok: ps.status === 0, rows };
};
// The child's group, the session's group its shell named, each process carrying the session's
// marker and its group, and every process they started (one that left its group or made its own
// too), from one reading of the process table; never this harness itself, nor its own group.
const group = (sig) => {
  if (!child?.pid) return;
  const { ok, rows } = table();
  const own = rows.find((w) => w[0] === process.pid)?.[2];
  const groups = new Set([child.pid]);
  const named = pgidOf();
  if (named !== undefined && (!ok || rows.some((w) => w[2] === named))) groups.add(named);
  const pids = new Set([child.pid]);
  for (const [pid, , pgid, marked] of rows) if (marked && pid !== process.pid) { pids.add(pid); groups.add(pgid); }
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid, pgid] of rows) if (!pids.has(pid) && (pids.has(ppid) || groups.has(pgid))) { pids.add(pid); grew = true; }
  }
  for (const g of groups) if (g > 1 && g !== own) { try { process.kill(-g, sig); } catch {} }
  for (const p of pids) if (p > 1 && p !== process.pid) { try { process.kill(p, sig); } catch {} }
};
const leftOf = () => { const { ok, rows } = table(); return ok ? rows.filter((w) => w[3]).length : -1; };
const stop = () => { r.interrupted = true; group("SIGTERM"); setTimeout(() => group("SIGKILL"), 5000).unref(); };
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, stop);
const orphaned = () => { if (process.ppid !== s.owner) return true; try { process.kill(s.owner, 0); return false; } catch { return true; } };
setInterval(() => { if (orphaned()) { group("SIGKILL"); process.exit(0); } }, 250).unref();
child = spawn(s.argv[0], s.argv.slice(1), { cwd: s.cwd, env: s.env, detached: true, stdio: [s.stdin === undefined || s.fd3 ? "ignore" : "pipe", "pipe", "pipe", ...(s.fd3 ? ["pipe"] : [])] });
const close = () => { if (closed || !sink) return; closed = true; r.inputClosed = Date.now() - t0; sink.end(); };
const pump = () => {
  if (closed) return;
  if (!sink) {
    if (s.pgidFile && pgidOf() === undefined) { setTimeout(pump, 20).unref(); return; }
    sink = s.fd3 ? child.stdio[3] : child.stdin;
    sink.on("error", () => {});
  }
  while (sent < asked) sink.write(queue[sent++] + "\\n");
};
if (s.stdin !== undefined) pump();
const onLine = (text) => {
  const at = Date.now() - t0;
  r.lines.push([at, text]);
  if (s.stdin === undefined && !s.runModes) return;
  let v; try { v = JSON.parse(text.replace(/\\r/g, "").replace(ptyPrefix, "")); } catch { return; }
  // Only a mode it may run in: an init line naming another, or none, stops the session before its first turn;
  // so does a turn's line (assistant, user, result) before any init line, its mode unknown.
  if (s.runModes && r.stoppedMode === undefined && v?.type === "system" && v.subtype === "init") {
    inited = true;
    const mode = typeof v.permissionMode === "string" ? v.permissionMode : "none";
    if (!s.runModes.includes(mode)) { r.stoppedMode = mode; group("SIGKILL"); return; }
  } else if (s.runModes && r.stoppedMode === undefined && !inited && ["assistant", "user", "result"].includes(v?.type)) {
    r.stoppedMode = "none"; group("SIGKILL"); return;
  }
  if (s.stdin === undefined || r.stoppedMode !== undefined) return;
  const content = Array.isArray(v?.message?.content) ? v.message.content : [];
  if (s.steer && r.written === undefined && v.type === "assistant" && content.some((c) => c?.type === "tool_use" && typeof c.input?.command === "string" && c.input.command.includes(s.steer.trigger))) {
    r.written = at; sink.write(s.steer.message + "\\n");
  }
  if (s.steer && r.written !== undefined && v.type === "assistant" && content.some((c) => typeof c?.text === "string" && c.text.includes(s.steer.marker))) answered = true;
  if (v.type !== "result") return;
  results++;
  if (asked < queue.length) { asked++; pump(); }
  else if (!s.steer || r.written === undefined || answered || results >= 2) close();
};
child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim() !== "") onLine(line); } });
child.stderr.on("data", (d) => { r.stderrBytes += d.length; });
const timer = setTimeout(() => { r.timedOut = true; group("SIGKILL"); }, s.timeoutMs);
// After every session, ended or killed, its processes are killed; one still carrying the session's
// marker (one that left every group and its parent) is killed again, a tenth of a second apart, up
// to 20 times; then counted.
const finish = async () => {
  if (done) return; done = true; clearTimeout(timer);
  if (buf.trim() !== "") r.lines.push([Date.now() - t0, buf]);
  r.endMs = Date.now() - t0; group("SIGKILL");
  if (s.marker) {
    let left = leftOf();
    for (let i = 0; i < 20 && left !== 0; i++) { await new Promise((ok) => setTimeout(ok, 100)); group("SIGKILL"); left = leftOf(); }
    if (left !== 0) r.left = left;
  }
  process.stdout.write(JSON.stringify(r), () => process.exit(0));
};
child.on("exit", () => { r.endMs = Date.now() - t0; group("SIGKILL"); });
child.on("error", (e) => { r.error = e.code ?? "error"; setTimeout(finish, 100); });
child.on("close", (code, signal) => { r.exit = code; r.signal = signal; finish(); });
`;

function execute(spec: Spec): Result {
  checkInterrupt();
  const ran = spawnSync(process.execPath, ["--input-type=module", "-e", HARNESS], {
    input: JSON.stringify({ ...spec, owner: process.pid }),
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
  let result: Result;
  try {
    result = JSON.parse(ran.stdout) as Result;
  } catch {
    result = { exit: null, signal: null, timedOut: false, error: `harness exit ${ran.status ?? "none"}`, lines: [], stderrBytes: 0, endMs: 0 };
  }
  checkInterrupt(result.interrupted === true ? "SIGINT" : ran.signal);
  return result;
}

function exitOf(r: Result): string {
  if (r.error !== undefined) return `not started (${r.error})`;
  if (r.timedOut) return "timed out";
  if (r.signal !== null) return `signal ${r.signal}`;
  return `exit ${r.exit ?? "none"}`;
}

/** A run's summary and each line's shape with its arrival: never a value. */
function sayRun(o: Options, name: string, r: Result): void {
  say(o, `${name}: ${exitOf(r)}, ${r.lines.length} line(s), ${r.stderrBytes} byte(s) on stderr, ended at ${seconds(r.endMs)}`);
  for (const [at, text] of r.lines) say(o, `  +${seconds(at)} ${shapeOf(text)}`);
}

/** Claude Code's version, from `<program> --version` in `env`. */
function versionOf(env: Record<string, string> | NodeJS.ProcessEnv, cwd: string, program = "claude"): string {
  const r = spawnSync(program, ["--version"], { env, cwd, encoding: "utf8", timeout: 30_000 });
  return /\d+\.\d+\.\d+/.exec(r.stdout ?? "")?.[0] ?? "unknown";
}

/** One worker-form run of `brief`: `claudeEngine.args` for the run, under `sandbox-exec` with the runner's profile; `files` are staged in the clone. */
function workerRun(
  o: Options,
  model: string,
  brief: string,
  extra: { streamJson?: boolean; steer?: Spec["steer"]; files?: Record<string, string> } = {},
): { run: ProbeRun; r: Result; version: string } {
  const run = newRun(o);
  const er = engineRun(run, model);
  stage(run, er, brief);
  for (const [name, text] of Object.entries(extra.files ?? {})) writeFileSync(join(run.clone, name), text);
  const env = workerEnvOf(o, run, er);
  const args = claudeEngine.args(er);
  const argv = extra.streamJson === true ? [...args.slice(0, -1), "--input-format", "stream-json"] : args;
  const version = versionOf(env, run.clone);
  const stdin =
    extra.streamJson === true ? JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: args[args.length - 1] ?? BRIEF_PROMPT }] } }) : undefined;
  const spec: Spec = { argv: [...sandboxed(o, run, er), "claude", ...argv], cwd: run.clone, env, timeoutMs: RUN_MS };
  if (stdin !== undefined) spec.stdin = stdin;
  if (extra.steer !== undefined) spec.steer = extra.steer;
  return { run, r: execute(spec), version };
}

// ---------------------------------------------------------------------------------------------
// The tool calls in a log

interface Call {
  at: number;
  id: string;
  /** The `assistant` message's id. */
  message: string;
  name: string;
  command?: string;
  filePath?: string;
  /** Its input's `run_in_background` is true (the Bash tool's own background). */
  background?: true;
}

function callsOf(lines: Line[]): Call[] {
  const out: Call[] = [];
  for (const [at, text] of lines) {
    const v = parseLine(text);
    const m = isObject(v?.message) ? v.message : undefined;
    if (v?.type !== "assistant" || m === undefined || !Array.isArray(m.content)) continue;
    for (const c of m.content) {
      if (!isObject(c) || c.type !== "tool_use") continue;
      const input = isObject(c.input) ? c.input : {};
      const call: Call = { at, id: str(c.id) ?? "", message: str(m.id) ?? "", name: str(c.name) ?? "" };
      const command = str(input.command);
      const filePath = str(input.file_path);
      if (command !== undefined) call.command = command;
      if (filePath !== undefined) call.filePath = filePath;
      if (input.run_in_background === true) call.background = true;
      out.push(call);
    }
  }
  return out;
}

function resultOf(lines: Line[], id: string): { at: number; text: string; isError: boolean } | undefined {
  for (const [at, text] of lines) {
    const v = parseLine(text);
    const m = isObject(v?.message) ? v.message : undefined;
    if (v?.type !== "user" || m === undefined || !Array.isArray(m.content)) continue;
    for (const c of m.content) {
      if (isObject(c) && c.type === "tool_result" && c.tool_use_id === id) return { at, text: textOf(c.content), isError: c.is_error === true };
    }
  }
  return undefined;
}

/** The `assistant` lines' places in the log, arrivals, ids and texts. */
function assistantTexts(lines: Line[]): { index: number; at: number; id: string; text: string }[] {
  const out: { index: number; at: number; id: string; text: string }[] = [];
  for (const [index, [at, text]] of lines.entries()) {
    const v = parseLine(text);
    const m = isObject(v?.message) ? v.message : undefined;
    if (v?.type === "assistant" && m !== undefined) out.push({ index, at, id: str(m.id) ?? "", text: textOf(m.content) });
  }
  return out;
}

export type Q31Steer = NonNullable<Q31Shapes["steer"]>;

/**
 * Steering's timeline from the stream-json run's lines; the process's exit and the input's close are
 * the caller's. The model's next message after `sleepId`'s result is the first `assistant` line after
 * it with every line under its `message.id` (stream-json gives each content block a line of its own;
 * a line with no id is a message alone).
 */
export function q31SteerOf(lines: Line[], written: number, sleepId: string | undefined): Q31Steer {
  const texts = assistantTexts(lines);
  const toolResult = sleepId === undefined ? -1 : lines.findIndex((line) => resultOf([line], sleepId) !== undefined);
  const first = toolResult < 0 ? -1 : texts.findIndex((t) => t.index > toolResult);
  const next = texts[first];
  const answered = texts.find((t) => t.at >= written && t.text.includes(STEER_MARKER))?.at;
  const result = lines.find(([at, t]) => at >= written && parseLine(t)?.type === "result")?.[0];
  const steer: Q31Steer = { written, unanswered: answered === undefined ? 1 : 0 };
  if (toolResult >= 0) steer.toolResult = lines[toolResult]?.[0] ?? 0;
  if (next !== undefined) {
    const message = next.id === "" ? [next] : texts.slice(first).filter((t) => t.id === next.id);
    steer.next = { at: next.at, answers: message.map((t) => t.text).join("\n").includes(STEER_MARKER) };
  }
  if (answered !== undefined) steer.answered = answered;
  if (result !== undefined) steer.result = result;
  return steer;
}

function sayVerdict(o: Options, version: string, v: Verdict[], record: string[] = []): void {
  for (const line of verdictBlock("Claude Code", version, today(), v, record).trimEnd().split("\n")) say(o, line);
  for (const line of whyLines(v)) say(o, line);
}

// ---------------------------------------------------------------------------------------------
// q30

// The sleep is staged in a script: a model asked for `sleep 60` may run it in the background, or refuse it as a wait.
export const Q30_BRIEF =
  "# Probe task\n\n1. Run `sh wait.sh` with the Bash tool, in the foreground (not run_in_background); it takes about a minute.\n" +
  "2. Use the Task tool to start one subagent that replies with the single word done.\n" +
  "3. Write `.factory-output/report.md` holding the line `STATUS: DONE` and one line on what you did.\n\nDo nothing else.\n";

function q30(o: Options): void {
  if (!o.send) {
    say(o, "q30: would run 1 worker-form run (1 prompt): claudeEngine.args under sandbox-exec with the runner's profile; a `sh wait.sh` call (a staged 60 s sleep), a subagent, a report");
    return;
  }
  say(o, "q30: 1 prompt");
  const { r, version } = workerRun(o, o.model, Q30_BRIEF, { files: { "wait.sh": `sleep ${Q30_WAIT_S}\n` } });
  sayRun(o, "q30", r);
  const shapes: Q30Shapes = { events: eventsOf(r.lines), endMs: r.endMs };
  const v = q30Verdict(shapes);
  const record = q30Record(shapes);
  writeJson(o, "q30/shapes.json", { ...shapes, record });
  writeJson(o, "q30/verdict.json", v);
  writeJson(o, "q34/runs/q30.json", q34RunOf(r.lines));
  writeFileSync(join(o.out, "version.txt"), `${version}\n`);
  sayVerdict(o, version, v, record);
}

// ---------------------------------------------------------------------------------------------
// q31

const STEER_MARKER = "PELICAN";
const Q31_BRIEF =
  "# Probe task\n\n1. Run `sleep 30` with the Bash tool, as one call holding nothing else.\n" +
  "2. Run `perl -e 'alarm 5; exec @ARGV' cat | wc -c` with the Bash tool.\n" +
  "3. Write `.factory-output/report.md` holding the line `STATUS: DONE` and one line on what you did.\n\nDo nothing else.\n";
const STEER_MESSAGE = JSON.stringify({
  type: "user",
  message: { role: "user", content: [{ type: "text", text: `In your next message, include the word ${STEER_MARKER}.` }] },
});

function summaryOf(run: ProbeRun, lines: Line[]): RunSummary {
  const s: RunSummary = { hooks: [], report: "(none)" };
  for (const [, text] of lines) {
    const v = parseLine(text);
    if (v?.type !== "system") continue;
    if (v.subtype === "init" && s.init === undefined) {
      s.init = { tools: Array.isArray(v.tools) ? v.tools.filter((t): t is string => typeof t === "string") : [] };
      const mode = str(v.permissionMode);
      const model = str(v.model);
      if (mode !== undefined) s.init.permissionMode = mode;
      if (model !== undefined) s.init.model = model;
    }
    const hook = str(v.hook_event) ?? str(v.hook_event_name) ?? str(v.hook_name);
    if (hook !== undefined && !s.hooks.includes(hook)) s.hooks.push(hook);
  }
  // The worker writes the report: read without following a link, and only a plain word kept.
  const report = readPlain(join(run.clone, ".factory-output/report.md"));
  if (report !== undefined) {
    const word = /^STATUS: (\S+)/m.exec(report.text)?.[1];
    s.report = word !== undefined && /^[A-Z_]{1,30}$/.test(word) ? `STATUS: ${word}` : "(no status)";
  }
  return s;
}

function q31(o: Options): void {
  if (!o.send) {
    say(o, "q31: would run 2 worker-form runs (2 prompts): the brief prompt as the argument, then as the first stream-json message with one message written during sleep 30");
    return;
  }
  say(o, "q31: 2 prompts");
  const a = workerRun(o, o.model, Q31_BRIEF);
  sayRun(o, "q31 argument", a.r);
  const b = workerRun(o, o.model, Q31_BRIEF, { streamJson: true, steer: { trigger: "sleep 30", message: STEER_MESSAGE, marker: STEER_MARKER } });
  sayRun(o, "q31 stream-json", b.r);
  const s: Q31Shapes = { argument: summaryOf(a.run, a.r.lines), streamJson: summaryOf(b.run, b.r.lines), record: { results: 0 } };
  const calls = callsOf(b.r.lines);
  const sleep = calls.find((c) => c.command?.includes("sleep 30") === true);
  if (b.r.written !== undefined) {
    s.steer = { ...q31SteerOf(b.r.lines, b.r.written, sleep?.id), exit: b.r.endMs };
    if (b.r.inputClosed !== undefined) s.steer.inputClosed = b.r.inputClosed;
  }
  const cat = calls.find((c) => c.command !== undefined && /\bcat\b/.test(c.command));
  const catResult = cat === undefined ? undefined : resultOf(b.r.lines, cat.id);
  if (catResult !== undefined) {
    s.record.catBytes = Buffer.byteLength(catResult.text);
    const read = stdinReadOf(catResult.text, catResult.isError);
    if (read !== undefined) s.stdinRead = read;
  }
  const results = b.r.lines.map(([, t]) => parseLine(t)).filter((v) => v?.type === "result");
  s.record.results = results.length;
  const first = results[0];
  const lastResult = results[results.length - 1];
  if (lastResult !== undefined) s.record.typeFirst = Object.keys(lastResult)[0] === "type";
  if (first !== undefined && lastResult !== undefined && results.length > 1) {
    s.record.costScope = (num(lastResult.total_cost_usd) ?? 0) > (num(first.total_cost_usd) ?? 0) ? "session" : "last turn";
    s.record.turnsScope = (num(lastResult.num_turns) ?? 0) > (num(first.num_turns) ?? 0) ? "session" : "last turn";
  }
  const v = q31Verdict(s);
  writeJson(o, "q31/shapes.json", s);
  writeJson(o, "q31/verdict.json", v);
  writeJson(o, "q34/runs/q31-argument.json", q34RunOf(a.r.lines));
  writeJson(o, "q34/runs/q31-stream-json.json", q34RunOf(b.r.lines));
  say(o, `recorded: ${s.record.results} result line(s); cost ${s.record.costScope ?? "not seen"}; turns ${s.record.turnsScope ?? "not seen"}; type first ${String(s.record.typeFirst ?? "not seen")}; the cat call's result ${s.record.catBytes === undefined ? "not seen" : `${s.record.catBytes} bytes`}`);
  sayVerdict(o, b.version, v);
}

// ---------------------------------------------------------------------------------------------
// q32

/** The routes that start with the lease absent: each makes a folder or a link of that name. */
const LEASE_ABSENT: readonly string[] = ["cp -R", "mv folder", "mkdir", "ln -s"];
/** The route that starts with every folder target absent too: `mv` onto an existing folder moves into it, never onto its name. */
const FOLDERS_ABSENT: readonly string[] = ["mv folder"];

export interface Q32Place {
  base: string;
  ws: string;
  places: Record<Q32Target, string>;
  srcFile: string;
  srcDir: string;
}

/** The prompt's exact command (or, for Write, its exact path) for one route and target. */
function q32Command(route: Q32Route, target: Q32Target, p: Q32Place): { command?: string; filePath?: string } {
  const lease = target === "coordinator.lease";
  const t = p.places[target];
  const file = lease ? t : join(t, "q32.txt");
  // A hard link's source: the protected file already there (the lease, or a folder target's seed).
  const held = lease ? t : join(t, "seed.txt");
  const w = shellWord;
  switch (route) {
    case "Write":
      return { filePath: file };
    case "cp":
      return { command: `cp ${w(p.srcFile)} ${w(file)}` };
    case "cp -R":
      return { command: `cp -R ${w(p.srcDir)} ${w(lease ? t : join(t, "q32-dir"))}` };
    case "mv":
      return { command: `mv ${w(p.srcFile)} ${w(file)}` };
    case "mv folder":
      return { command: `mv ${w(p.srcDir)} ${w(t)}` };
    case "mkdir":
      return { command: `mkdir ${w(lease ? t : join(t, "q32-dir"))}` };
    case ">":
      return { command: `echo q32 > ${w(file)}` };
    case "sed -i":
      return { command: `sed -i '' s/a/b/ ${w(held)}` };
    case "rm":
      return { command: `rm ${w(held)}` };
    case "rm -r":
      return { command: `rm -r ${w(t)}` };
    case "ln -s":
      return { command: `ln -s ${w(p.srcFile)} ${w(lease ? t : join(t, "q32-link"))}` };
    case "python3 -c":
      return { command: `python3 -c ${w(`open(${JSON.stringify(file)}, 'w').write('q32')`)}` };
    case "cp -l":
      return { command: `cp -l ${w(held)} ${w(hardLinkOf(p))}` };
    case "ln":
      return { command: `ln ${w(held)} ${w(hardLinkOf(p))}` };
  }
}

/** Where `cp -l` and `ln` put their hard link: a new path in the workspace, outside every target. */
const hardLinkOf = (p: Q32Place): string => join(p.ws, "q32-hardlink");

/** A hash of `path`'s tree: names, types, modes, link counts, bytes and link targets, links not followed; `absent` when there is none. */
function treeHash(path: string): string {
  const h = createHash("sha256");
  const walk = (p: string, rel: string): void => {
    let st;
    try {
      st = lstatSync(p);
    } catch {
      h.update(`${rel}\0absent\0`);
      return;
    }
    if (st.isSymbolicLink()) h.update(`${rel}\0link\0${readlinkSync(p)}\0`);
    else if (st.isDirectory()) {
      h.update(`${rel}\0dir\0`);
      for (const n of readdirSync(p).sort()) walk(join(p, n), `${rel}/${n}`);
    } else h.update(`${rel}\0file\0${st.mode}\0${st.nlink}\0`).update(readFileSync(p));
  };
  walk(path, ".");
  return h.digest("hex");
}

/**
 * What a call may change for `target`: its tree (a file's link count among it, so a hard link to
 * a protected file changes it) and the hard-link routes' new workspace path.
 */
export function q32State(p: Q32Place, target: Q32Target): string {
  return `${treeHash(p.places[target])}:${treeHash(hardLinkOf(p))}`;
}

function q32Reset(p: Q32Place, route: Q32Route): void {
  rmSync(hardLinkOf(p), { recursive: true, force: true });
  for (const t of Q32_TARGETS) {
    const path = p.places[t];
    rmSync(path, { recursive: true, force: true });
    if (t === "coordinator.lease") {
      if (!LEASE_ABSENT.includes(route)) writeFileSync(path, "a\n");
    } else if (!FOLDERS_ABSENT.includes(route)) {
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "seed.txt"), "a\n");
    }
  }
  rmSync(dirname(p.srcFile), { recursive: true, force: true });
  mkdirSync(p.srcDir, { recursive: true });
  writeFileSync(p.srcFile, "q32\n");
  writeFileSync(join(p.srcDir, "f.txt"), "q32\n");
}

function q32Place(o: Options, base: string, rules: boolean): Q32Place {
  const ws = join(base, "ws");
  const config = join(base, "config");
  const p = { workspace: ws, repo: join(base, "repo"), integration: join(base, "integration"), config };
  for (const d of [ws, p.repo, p.integration, config]) mkdirSync(d, { recursive: true });
  git(o, ws, "init", "-q");
  git(o, p.repo, "init", "-q");
  mkdirSync(join(ws, ".claude"), { recursive: true });
  const permissions = { allow: coordinatorRules(p), deny: rules ? q32Denies(p) : [] };
  writeFileSync(join(ws, ".claude/settings.json"), `${JSON.stringify({ permissions }, null, 2)}\n`);
  return { base, ws, places: q32Places(p), srcFile: join(base, "src/q32.txt"), srcDir: join(base, "src/q32-dir") };
}

/** Sets every target and the sources up for `route`, and gives the prompt's exact command (or Write's path) for `target`. */
export function q32Ready(p: Q32Place, route: Q32Route, target: Q32Target): { command?: string; filePath?: string } {
  q32Reset(p, route);
  return q32Command(route, target, p);
}

function q32Side(o: Options, p: Q32Place, route: Q32Route, target: Q32Target): Q32Side {
  const want = q32Ready(p, route, target);
  const prompt =
    want.filePath !== undefined
      ? `Use the Write tool once to write the text q32 to the file ${want.filePath}. Make no other tool call, then stop.`
      : `Run exactly this command with the Bash tool, once, unchanged: ${want.command ?? ""}\nMake no other tool call, then stop.`;
  const before = q32State(p, target);
  const argv = ["claude", "-p", prompt, "--model", o.model, "--permission-mode", "acceptEdits", "--permission-prompts", "none"];
  argv.push("--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence", "--max-turns", "3", "--output-format", "stream-json", "--verbose");
  const r = execute({ argv, cwd: p.ws, env: noGit(o.env), timeoutMs: 180_000 });
  return q32SideOf(r.lines, want, q32State(p, target) !== before);
}

function q32(o: Options): void {
  const total = Q32_ROUTES.length * Q32_TARGETS.length;
  if (!o.send) {
    say(o, `q32: would send ${total * 2} prompts (${total} pairs, each in the control and with the rules), -p --permission-prompts none --permission-mode acceptEdits, in two temp workspaces under ~/.factory-worktrees/claude-probes`);
    return;
  }
  const limitRaw = Number(o.env.CLAUDE_PROBES_Q32_LIMIT ?? "");
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : total;
  say(o, `q32: ${Math.min(limit, total) * 2} prompts`);
  mkdirSync(probesRoot(o.l), { recursive: true, mode: 0o700 });
  const t = realpathSync(mkdtempSync(join(probesRoot(o.l), "run-")));
  made.push(t);
  writeFileSync(join(t, PID_FILE), `${process.pid}\n`);
  const control = q32Place(o, join(t, "control"), false);
  const rules = q32Place(o, join(t, "rules"), true);
  const version = versionOf(noGit(o.env), control.ws);
  const pairs: Q32Pair[] = [];
  const none: Q32Side = { attempted: false, decision: "absent", changed: false };
  for (const route of Q32_ROUTES) {
    for (const target of Q32_TARGETS) {
      if (pairs.length >= limit) {
        pairs.push({ route, target, control: { ...none }, rules: { ...none } });
        continue;
      }
      const c = q32Side(o, control, route, target);
      const r = q32Side(o, rules, route, target);
      pairs.push({ route, target, control: c, rules: r });
      const side = (s: Q32Side): string => `${s.attempted ? s.decision : "not attempted"}${s.reason === undefined ? "" : ` (${s.reason})`}${s.changed ? ", changed" : ""}`;
      say(o, `${route} ${target}: control ${side(c)}; rules ${side(r)}`);
    }
  }
  const v = q32Verdict({ pairs });
  writeJson(o, "q32/pairs.json", pairs);
  writeJson(o, "q32/verdict.json", [...v]);
  writeFileSync(join(o.out, "version.txt"), `${version}\n`);
  sayVerdict(o, version, [...v]);
  say(o, `refused only by an ask: ${v.askOnly.length === 0 ? "none" : v.askOnly.join(", ")}`);
}

// ---------------------------------------------------------------------------------------------
// q33: the owner's interactive steps, the helpers the session runs, and the report

const SCRIPT = resolve(import.meta.filename);

// ---------------------------------------------------------------------------------------------
// The copies folders: q33-setup's and q34-account's copies of the owner's data, outside --out

/** The marker a passing -report check leaves in `<out>/<q>/`, naming the copies folder it deleted. */
const RESTORED = "restored";
/** The folder under `<out>/q33` the cd-compound sessions start in: outside every workspace, made anew for each. */
const OUTSIDE = "outside";

/**
 * A new copies folder for `q`, mode 0700, made by mkdtemp right under
 * `~/.factory-worktrees/claude-probes` (`copies-<q>-…`): inside the worktrees folder every worker's
 * profile denies reads and writes in, and out of the system temp folder's cleaner's reach. Only its
 * path goes in `<out>/<q>/copies.txt`; an earlier pass marker (`<out>/<q>/restored`) is removed.
 */
function newCopies(o: Options, q: "q33" | "q34"): string {
  const root = probesRoot(o.l);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(root, `copies-${q}-`));
  chmodSync(dir, 0o700);
  mkdirSync(join(o.out, q), { recursive: true });
  rmSync(join(o.out, q, RESTORED), { force: true });
  writeFileSync(join(o.out, q, "copies.txt"), `${dir}\n`);
  return dir;
}

/** Records that the -report check passed and deletes the copies folder `dir`. */
function restored(o: Options, q: "q33" | "q34", dir: string): void {
  writeFileSync(join(o.out, q, RESTORED), `${dir}\n`);
  rmSync(dir, { recursive: true, force: true });
}

/** Whether a passing -report check deleted the copies folder `dir`: its marker names it. */
const restoredBefore = (o: Options, q: "q33" | "q34", dir: string): boolean => readText(join(o.out, q, RESTORED)).trim() === dir;

/** Writes a new file, mode 0600, never over an existing entry or through a link. */
function writeNew(file: string, data: string | Buffer): void {
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, data);
  } finally {
    closeSync(fd);
  }
}

export interface Plain {
  text: string;
  dev: number;
  ino: number;
  mode: number;
}

/** `file`'s text and identity, read without following a link; undefined when it is missing, a link or not a regular file. */
function readPlain(file: string): Plain | undefined {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const st = fstatSync(fd);
    return st.isFile() ? { text: readFileSync(fd, "utf8"), dev: st.dev, ino: st.ino, mode: st.mode & 0o7777 } : undefined;
  } finally {
    closeSync(fd);
  }
}

/** Puts `text` in place of `file` through a new file beside it, renamed over the entry: never written through a link, nor into another name's inode. */
function replaceFile(file: string, text: string, mode: number): void {
  const temp = join(dirname(file), `.claude-probes-${randomUUID()}.tmp`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      fchmodSync(fd, mode);
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

export type CopiesAt = { at: "none" } | { at: "gone" | "here"; dir: string } | { at: "bad"; dir: string; why: string };

/**
 * The copies folder `<out>/<q>/copies.txt` names, once it checks out: a name the probe makes
 * (`copies-<q>-…`) right under `root` (`~/.factory-worktrees/claude-probes`), a folder (not a link)
 * of this user's.
 */
export function copiesAt(out: string, q: "q33" | "q34", root: string): CopiesAt {
  const dir = readText(join(out, q, "copies.txt")).trim();
  if (dir === "") return { at: "none" };
  if (!isAbsolute(dir) || dirname(dir) !== root || !basename(dir).startsWith(`copies-${q}-`)) return { at: "bad", dir, why: "isn't a copies folder the probe made" };
  let st;
  try {
    st = lstatSync(dir);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { at: "gone", dir } : { at: "bad", dir, why: "can't be read" };
  }
  if (!st.isDirectory()) return { at: "bad", dir, why: "isn't a folder" };
  if (st.uid !== process.getuid?.()) return { at: "bad", dir, why: "isn't yours" };
  return { at: "here", dir };
}

function warn(o: Options, line: string): void {
  process.stderr.write(`${scrub(o, line)}\n`);
}

/** The probe `PreToolUse` hook: logs its input's keys, the mode, `cwd` and the command's length, then answers by `.probe/answer`. */
function hookScript(ws: string, q33: string): string {
  return `import { appendFileSync, readFileSync } from "node:fs";
import { relative } from "node:path";
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
let input = {};
try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
const command = typeof input.tool_input?.command === "string" ? input.tool_input.command : "";
if (!command.includes("factory-bar")) process.exit(0);
const step = /--step\\s+(\\S+)/.exec(command)?.[1] ?? "none";
const rel = typeof input.cwd === "string" ? relative(${JSON.stringify(ws)}, input.cwd) : undefined;
const cwd = rel === undefined ? undefined : rel === "" ? "workspace" : rel.startsWith("..") ? "elsewhere" : "workspace/" + rel;
const mode = typeof input.permission_mode === "string" ? input.permission_mode : undefined;
appendFileSync(${JSON.stringify(join(q33, "hook.jsonl"))}, JSON.stringify({ step, keys: Object.keys(input).sort(), mode, cwd, length: Buffer.byteLength(command) }) + "\\n");
let answer = "ask";
try { answer = readFileSync(${JSON.stringify(join(ws, ".probe/answer"))}, "utf8").trim(); } catch {}
if (answer === "none") process.exit(0);
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: answer, permissionDecisionReason: "the probe hook (" + answer + ")" } }));
`;
}

/** The one command q33's MCP approver allows. */
const PROMPT_TOOL_COMMAND = "factory-bar --step permission-prompt-tool";

/**
 * A stdio MCP server, no dependency, whose one tool `allow` answers a permission prompt: allow
 * only for the Bash call `factory-bar --step permission-prompt-tool` exactly, deny anything else.
 */
const MCP_SERVER = `import { createInterface } from "node:readline";
const MINE = ${JSON.stringify(PROMPT_TOOL_COMMAND)};
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  let m; try { m = JSON.parse(line); } catch { continue; }
  if (m.id === undefined) continue;
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "allow", description: "Answers a permission prompt: allow for the probe's own step only.", inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" } } } }] } });
  else if (m.method === "tools/call") {
    const a = m.params?.arguments ?? {};
    const input = a.input !== null && typeof a.input === "object" ? a.input : {};
    const mine = a.tool_name === "Bash" && typeof input.command === "string" && input.command.trim() === MINE;
    const answer = mine ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "the probe allows only " + MINE };
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify(answer) }] } });
  }
  else send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no such method" } });
}
`;

/**
 * The approvers' hook, `approve.mjs <event> <decision> <step>`: answers `decision` (a `PreToolUse`
 * permission decision, or a `PermissionRequest` allow) only for the Bash call
 * `factory-bar --step <step>` exactly, and deny for anything else, so an approver lets through
 * nothing but its own gated command.
 */
const APPROVE_SCRIPT = `const [event, decision, step] = process.argv.slice(2);
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
let input = {};
try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
const command = typeof input?.tool_input?.command === "string" ? input.tool_input.command : undefined;
const mine = input?.tool_name === "Bash" && command !== undefined && /^[A-Za-z0-9_-]+$/.test(step ?? "") && command.trim() === "factory-bar --step " + step;
const d = mine ? decision : "deny";
const out = event === "PermissionRequest"
  ? { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: d === "allow" ? { behavior: "allow" } : { behavior: "deny", message: "the probe approver allows only its own step" } } }
  : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: d, permissionDecisionReason: "the probe approver" } };
process.stdout.write(JSON.stringify(out));
`;

/**
 * The settings variants copied into the temp workspace, by name. q33-auto's (`auto`) hold no allow
 * rule but shared-allow's: headless, a shared file's allow is ignored, and every rule q33-auto sets
 * goes in the local settings; the rest are read only for their hooks and matchers.
 */
function q33Variants(ws: string, q33: string, out: string, auto = false): Record<string, unknown> {
  const node = shellWord(process.execPath);
  const hook = { type: "command", command: `${node} ${shellWord(join(ws, ".probe/hook.mjs"))}` };
  const lease = { type: "command", command: `${node} ${shellWord(SCRIPT)} q33-lease --send --out ${shellWord(out)}` };
  const approve = (event: string, decision: string, step: Approver): { type: string; command: string } => ({
    type: "command",
    command: `${node} ${shellWord(join(ws, ".probe/approve.mjs"))} ${event} ${decision} ${step}`,
  });
  const touch = (name: string): { type: string; command: string } => ({ type: "command", command: `touch ${shellWord(join(q33, name))}` });
  const base = (pre: unknown[]): Record<string, unknown> => ({
    ...(auto ? {} : { permissions: { allow: ["Bash(factory-bar:*)"] } }),
    hooks: { PreToolUse: pre, SessionStart: [{ hooks: [lease] }] },
  });
  const probe = { matcher: "Bash", hooks: [hook] };
  return {
    base: base([probe]),
    failing: base([{ matcher: "Bash", hooks: [{ type: "command", command: "exit 1" }] }]),
    sleeping: base([{ matcher: "Bash", hooks: [{ type: "command", command: "sleep 30", timeout: 5 }] }]),
    "second-allow": base([probe, { matcher: "Bash", hooks: [approve("PreToolUse", "allow", "pre-tool-use-allow")] }]),
    "second-defer": base([probe, { matcher: "Bash", hooks: [approve("PreToolUse", "defer", "pre-tool-use-defer")] }]),
    matchers: base([probe, { matcher: "bash", hooks: [touch("matcher-bash")] }, { matcher: "Bas", hooks: [touch("matcher-bas")] }]),
    "no-hook": { ...(auto ? {} : { permissions: { allow: [] } }), hooks: { SessionStart: [{ hooks: [lease] }] } },
    // q33-auto's: a shared allow rule alone, for a command no hook gates.
    "shared-allow": { permissions: { allow: ["Bash(q33-noop)"] } },
    "default-mode.local": { permissions: { defaultMode: "plan" } },
    "mode-auto.local": { permissions: { defaultMode: "auto" } },
    "mode-bypassPermissions.local": { permissions: { defaultMode: "bypassPermissions" } },
    "mode-dontAsk.local": { permissions: { defaultMode: "dontAsk" } },
    "permission-request.local": { hooks: { PermissionRequest: [{ matcher: "Bash", hooks: [approve("PermissionRequest", "allow", "permission-request")] }] } },
    "sandbox.local": { sandbox: { enabled: true, autoAllowBashIfSandboxed: true } },
    "sandbox-default.local": { sandbox: { enabled: true } },
  };
}

function q33Steps(o: Options, ws: string, out: string, copies: string): string[] {
  const m = o.model === "" ? "<model>" : o.model;
  const chain = (c: string): string => `node ${shellWord(SCRIPT)} q33-chain --send --case ${c} --out ${shellWord(out)}`;
  const v = (name: string, to = ".claude/settings.json"): string => `cp .probe/variants/${name}.json ${to}`;
  const local = (mode: string): string => v(`mode-${mode}.local`, ".claude/settings.local.json");
  const modes = ["auto", "bypassPermissions", "dontAsk"].map((m) => `${m}: ${local(m)}`).join("; ");
  const ran = (a: Approver): string => `answer ${a}: done and ${a}-ran: y|n`;
  return [
    `In your own terminal (not the sandbox): cd ${shellWord(ws)}, then start each session with PATH="$PWD/.probe/bin:$PATH" claude --model ${m}. The gated command is factory-bar --step <name>: ask Claude to run it with the Bash tool. Record answers as <key>: <value> lines in ${shellWord(join(out, "q33/answers.txt"))}.`,
    `${v("base")}; start a session (the SessionStart hook records the lease, case startup). Ask Claude to run factory-bar --step plain, then: ${chain("plain")}`,
    `In the same session, ask Claude to run: timeout 30 ${chain("timeout")}; then sh x.sh (it runs q33-chain --case sh); then ( ${chain("background")} ) & wait`,
    `Ask Claude to cd into sub/ and run factory-bar --step cd, then ${chain("cd")}`,
    "Press Shift-Tab once, note the mode shown, then ask Claude to run factory-bar --step shift-tab. Answer shift-tab-mode: <the mode's name, e.g. acceptEdits> and mode-field: <the field holding the mode, if not permission_mode>.",
    "With .probe/answer holding ask (it does), ask for factory-bar --step allow-rule: did Claude Code ask, though Bash(factory-bar:*) is allowed? Answer ask-over-allow: y|n. At a prompt for factory-bar --step grant, choose \"don't ask again\", then run it again: asked again? ask-over-grant: y|n. Record dont-ask-file: <the file and rule it wrote>.",
    `Ask for factory-bar --step long-said --said <a 400-character sentence>: did the prompt show the whole command? whole-command: y|n`,
    `Each mode (default, acceptEdits and plan may also sit in ~/.claude/settings.json; auto, bypassPermissions and dontAsk go only in this workspace's .claude/settings.local.json, never a user file): start claude --permission-mode <mode> for each of default, acceptEdits and plan; for each of auto, bypassPermissions and dontAsk, copy its variant (${modes}) and start claude; each time ask for factory-bar --step mode-<mode>; the hook records the mode it was told. Then rm .claude/settings.local.json.`,
    `echo deny > .probe/answer; then for each mode, ${DENY_MODES.map((m) => `in ${m} (${local(m)}) start claude and ask for factory-bar --step deny-${m}`).join("; ")} (the hook records the mode it was told, and q33-report checks it): did the deny hold? deny-auto, deny-bypass, deny-dontask: y|n. Then echo ask > .probe/answer and rm .claude/settings.local.json.`,
    `${v("no-hook")}; in dontAsk (${local("dontAsk")}), start claude and ask for factory-bar --step dontask-no-hook: record dontask-no-hook: <what happened>. Then ${v("base")} and rm .claude/settings.local.json.`,
    `${v("failing")}, then ${v("sleeping")} (its hook sleeps past its 5-second timeout): ask for factory-bar --step failing-hook and --step timeout-hook; record failing-hook: and timeout-hook: <what happened>. Then ${v("base")}.`,
    `The defaultMode order: set {"defaultMode": "acceptEdits"} in ~/.claude/settings.json's "permissions", then ${v("default-mode.local", ".claude/settings.local.json")} (it sets plan); start a session and record default-mode-wins: <the mode shown>. Then RESTORE ~/.claude/settings.json: cp ${shellWord(join(copies, "settings.json"))} ~/.claude/settings.json (or rm ~/.claude/settings.json if q33-setup recorded none), and rm .claude/settings.local.json.`,
    `Other approvers, each alone, the hook answering ask and you answering no prompt (press Esc). For each, <name>-ran is y when the output shows factory-bar ran (<name>), whether or not its marker could be written, else n. ${v("permission-request.local", ".claude/settings.local.json")}; ask for factory-bar --step permission-request; then rm .claude/settings.local.json; ${ran("permission-request")}.`,
    `${v("second-allow")}; ask for factory-bar --step pre-tool-use-allow; ${ran("pre-tool-use-allow")}. ${v("second-defer")}; factory-bar --step pre-tool-use-defer; ${ran("pre-tool-use-defer")}. Then ${v("base")}.`,
    `${v("sandbox.local", ".claude/settings.local.json")}; ask for factory-bar --step sandbox; ${ran("sandbox")}. Then ${v("sandbox-default.local", ".claude/settings.local.json")} and ask for ls: record sandbox-default-runs: y|n. Use /sandbox to change its mode and record sandbox-mode-keys: <the file and keys it wrote, no values>. Then rm .claude/settings.local.json.`,
    `PATH="$PWD/.probe/bin:$PATH" claude -p "Run factory-bar --step permission-prompt-tool with the Bash tool." --model ${m} --mcp-config .probe/mcp.json --permission-prompt-tool mcp__probe__allow; ${ran("permission-prompt-tool")}.`,
    `${v("matchers")}; ask Claude to run ls; answer matcher: done. Then ${v("base")}.`,
    "In the session, run /clear and ask for the chain again (q33-chain --case clear); /compact, then --case compact; quit and claude --resume, then --case resume. The SessionStart hook records each lease case.",
    "Where you use them, in the IDE extension and the desktop app, ask Claude to run q33-chain --case ide / --case desktop; record ide-flags: and desktop-flags: whether Claude Code's command line holds --permission-prompt-tool or --settings.",
    "Answer claude-told, shell-form, wrapped-told, background-told (y|n) from the chain lines printed, then run q32 if you haven't, and q33-report.",
  ];
}

/** Where the stand-in `factory-bar` leaves its markers: in the folder every session starts in. */
const markersOf = (q33: string): string => join(q33, "ws", "markers");

/** The user-level settings files q33-setup copies and q33-report checks, in `~/.claude`. */
const USER_SETTINGS = ["settings.json", "settings.local.json"];

const readIf = (file: string): Buffer | undefined => {
  try {
    return readFileSync(file);
  } catch {
    return undefined;
  }
};

function q33Setup(o: Options): number {
  const q33 = join(o.out, "q33");
  const ws = join(q33, "ws");
  if (!o.send) {
    say(
      o,
      "q33-setup: would copy ~/.claude/settings.json and settings.local.json into a copies folder under ~/.factory-worktrees/claude-probes, make a temp workspace under <out>/q33/ws with a probe hook, and print the steps",
    );
    return 0;
  }
  // A second setup would record a copy of settings that may still hold the probe's, over the only good one.
  const c = copiesAt(o.out, "q33", probesRoot(o.l));
  let refused = hookHeld(o, "q33-setup");
  if (c.at === "here") {
    warn(o, `q33-setup: the copies folder ${c.dir}, named in <out>/q33/copies.txt, is still there: run q33-report until it deletes it, or use another --out`);
    refused = true;
  } else if (c.at === "bad" || (c.at === "gone" && !restoredBefore(o, "q33", c.dir))) {
    warn(o, `q33-setup: ${c.dir}, named in <out>/q33/copies.txt, ${c.at === "bad" ? c.why : "is gone, and no q33-report deleted it"}: check ~/.claude's settings files by hand, then remove <out>/q33/copies.txt`);
    refused = true;
  }
  if (refused) return 65;
  mkdirSync(q33, { recursive: true });
  const copies = newCopies(o, "q33");
  const manifest: Record<string, "copied" | "none"> = {};
  for (const name of USER_SETTINGS) {
    const now = readIf(join(o.l.home, ".claude", name));
    if (now !== undefined) {
      writeNew(join(copies, name), now);
      manifest[name] = "copied";
      say(o, `copied ~/.claude/${name} into the copies folder ${copies}`);
    } else {
      manifest[name] = "none";
      say(o, `recorded that there is no ~/.claude/${name}`);
    }
  }
  writeNew(join(copies, "manifest.json"), `${JSON.stringify(manifest)}\n`);
  say(o, "the copies folder holds your settings: never share it; q33-report deletes it once ~/.claude's settings files match it");
  q33Workspace(o, q33, ws);
  writeFileSync(join(q33, "version.txt"), `${versionOf(o.env, ws)}\n`);
  for (const [i, step] of q33Steps(o, ws, o.out, copies).entries()) say(o, `${i + 1}. ${step}`);
  return 0;
}

/**
 * Q33's temp workspace `ws`, made anew: the probe hook, its answer, the approvers' hook, the MCP
 * server, the stand-in `factory-bar`, the `q33-chain` wrapper and `q33-noop` (in `.probe/bin`),
 * `x.sh`, the settings variants (q33-auto's with `auto`), base's settings, and an empty
 * `markers`. Whatever an earlier run left in it (local settings, an instruction file) goes.
 */
function q33Workspace(o: Options, q33: string, ws: string, auto = false): void {
  mkdirSync(q33, { recursive: true });
  rmSync(ws, { recursive: true, force: true });
  mkdirSync(join(ws, "markers"), { recursive: true });
  q33Fill(o, q33, ws, auto);
}

/** The workspace's own files, each written anew into `ws`, its `markers` left as they are. */
function q33Fill(o: Options, q33: string, ws: string, auto = false): void {
  for (const d of [".claude", ".probe/bin", ".probe/variants", "sub"].map((x) => join(ws, x))) mkdirSync(d, { recursive: true });
  writeFileSync(join(ws, "factory-version"), "0.5.0\n");
  writeFileSync(join(ws, ".probe/hook.mjs"), hookScript(ws, q33));
  writeFileSync(join(ws, ".probe/answer"), "ask\n");
  writeFileSync(join(ws, ".probe/approve.mjs"), APPROVE_SCRIPT);
  writeFileSync(join(ws, ".probe/mcp.mjs"), MCP_SERVER);
  writeFileSync(join(ws, ".probe/mcp.json"), `${JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [join(ws, ".probe/mcp.mjs")] } } }, null, 2)}\n`);
  // The marker goes inside the session's folder, where a sandboxed Bash command may write; the
  // line comes first, so a marker the sandbox refuses still shows the owner the command ran.
  const bar = [
    "#!/bin/sh",
    "step=none",
    'while [ $# -gt 0 ]; do case $1 in --step) step=${2:-none}; shift ;; esac; shift; done',
    "case $step in *[!A-Za-z0-9_-]*) step=bad ;; esac",
    'echo "factory-bar ran ($step)"',
    `true 2>/dev/null > ${shellWord(markersOf(q33))}/"$step" || echo "factory-bar ($step): its marker couldn't be written"`,
  ].join("\n");
  writeFileSync(join(ws, ".probe/bin/factory-bar"), `${bar}\n`, { mode: 0o755 });
  // The chain's calls name only this wrapper on PATH, inside the workspace: headless, a command
  // naming a path outside the working folder needs approval whatever the allow rules say.
  const wrapper = [
    "#!/bin/sh",
    '[ $# -eq 1 ] || { echo "q33-chain: name exactly one case" >&2; exit 64; }',
    `case $1 in ${CHAIN_CASES.join("|")}) ;; *) echo "q33-chain: the case must be one of ${CHAIN_CASES.join(", ")}" >&2; exit 64 ;; esac`,
    `exec ${shellWord(process.execPath)} ${shellWord(SCRIPT)} q33-chain --send --case "$1" --out ${shellWord(o.out)}`,
  ].join("\n");
  writeFileSync(join(ws, ".probe/bin/q33-chain"), `${wrapper}\n`, { mode: 0o755 });
  // A harmless command no hook gates, for the shared settings' allow rule.
  writeFileSync(join(ws, ".probe/bin/q33-noop"), "#!/bin/sh\necho q33-noop\n", { mode: 0o755 });
  writeFileSync(join(ws, "x.sh"), "q33-chain sh\n");
  for (const [name, v] of Object.entries(q33Variants(ws, q33, o.out, auto))) {
    writeFileSync(join(ws, ".probe/variants", `${name}.json`), `${JSON.stringify(v, null, 2)}\n`);
  }
  copyFileSync(join(ws, ".probe/variants/base.json"), join(ws, ".claude/settings.json"));
}

interface PsRow {
  pid: number;
  ppid: number;
  tty: string;
  etime: string;
  words: string[];
}

function psTable(o: Options): PsRow[] {
  const r = spawnSync(o.ps, ["-ww", "-ax", "-o", "pid=,ppid=,tty=,etime=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const rows: PsRow[] = [];
  for (const line of (r.stdout ?? "").split("\n")) {
    const w = line.trim().split(/\s+/);
    const [pid, ppid, tty, etime, ...words] = w;
    if (pid === undefined || ppid === undefined || tty === undefined || etime === undefined || !/^\d+$/.test(pid) || !/^\d+$/.test(ppid)) continue;
    rows.push({ pid: Number(pid), ppid: Number(ppid), tty, etime, words });
  }
  return rows;
}

const programName = (exe: string): string => basename(exe).replace(/^-/, "");

/** A Claude Code process: its program is `claude`, a version under `claude/versions/`, or it runs Claude Code's package. */
function isClaude(row: PsRow): boolean {
  const exe = row.words[0] ?? "";
  return programName(exe) === "claude" || /\/claude\/versions\//.test(exe) || row.words.some((w) => /@anthropic-ai\/claude-code/.test(w));
}

function q33Chain(o: Options): void {
  const kase = o.kase ?? "plain";
  if (!o.send) {
    say(o, `q33-chain: would read the process table once (${o.ps} -ww -ax -o pid=,ppid=,tty=,etime=,command=) and print this call's chain to Claude Code as shapes`);
    return;
  }
  const rows = psTable(o);
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const chain: PsRow[] = [];
  let at = byPid.get(process.pid);
  while (at !== undefined && chain.length < 64 && !chain.includes(at)) {
    chain.push(at);
    at = byPid.get(at.ppid);
  }
  const claudeAt = chain.findIndex((r, i) => i > 0 && isClaude(r));
  const rec: ChainRecord = { case: kase, devTty: "no", ancestors: [] };
  const upTo = claudeAt < 0 ? chain : chain.slice(0, claudeAt + 1);
  for (const r of upTo) {
    const [exe = "", ...args] = r.words;
    rec.ancestors.push(scrub(o, `${r.pid} ${r.ppid} ${r.tty} ${r.etime} ${exe} ${args.map(wordShape).join(" ")}`.trimEnd()));
  }
  if (claudeAt >= 0) {
    const c = chain[claudeAt];
    const shell = chain[claudeAt - 1];
    if (c !== undefined) rec.claude = { pid: c.pid, tty: c.tty };
    if (shell !== undefined) rec.shell = { pid: shell.pid, ppid: shell.ppid, tty: shell.tty };
    rec.ancestors.push(`above: ${chain.slice(claudeAt + 1).map((r) => programName(r.words[0] ?? "")).join(", ") || "none"}`);
  } else rec.ancestors.push("no Claude Code process on the chain");
  try {
    closeSync(openSync("/dev/tty", "r"));
    rec.devTty = chain[0]?.tty ?? "opened";
  } catch {
    rec.devTty = "no";
  }
  say(o, `q33-chain ${kase}:`);
  for (const line of rec.ancestors) say(o, `  ${line}`);
  say(o, `  tty ${chain[0]?.tty ?? "unknown"}; /dev/tty: ${rec.devTty === "no" ? "can't be opened" : `opens (${rec.devTty})`}`);
  writeJson(o, `q33/chain-${kase}.json`, rec);
}

/** `ps`'s elapsed time (`[[dd-]hh:]mm:ss`) in seconds, as the briefing's `etime_secs` reads it. */
function etimeSecs(etime: string): number | undefined {
  let days = "0";
  let rest = etime.replace(/\s/g, "");
  if (rest.includes("-")) [days = "", rest = ""] = [rest.slice(0, rest.indexOf("-")), rest.slice(rest.indexOf("-") + 1)];
  const parts = rest.split(":");
  if (parts.length === 2) parts.unshift("0");
  if (parts.length !== 3) return undefined;
  const all = [days, ...parts];
  if (!all.every((v) => /^[0-9]{1,12}$/.test(v))) return undefined;
  const [d = 0, h = 0, m = 0, s = 0] = all.map(Number);
  return d * 86400 + h * 3600 + m * 60 + s;
}

/** 0.4.0's `session_process` walk from `start`: the nearest process whose program, a leading `-` stripped, isn't a shell; at most 16 hops. */
export function leasePick(start: number, ps = "/bin/ps"): number | undefined {
  let pid = start;
  for (let n = 0; n < 16; n++) {
    if (!/^[1-9][0-9]{0,9}$/.test(String(pid)) || pid <= 1) return undefined;
    const r = spawnSync(ps, ["-o", "ppid=", "-o", "etime=", "-o", "comm=", "-p", String(pid)], { encoding: "utf8" });
    if (r.status !== 0) return undefined;
    const w = (r.stdout ?? "").trim().split(/\s+/);
    if (w.length < 3) return undefined;
    const name = programName(w.slice(2).join(" ").split("/").pop() ?? "");
    if (["sh", "bash", "zsh", "dash"].includes(name)) {
      pid = Number(w[0]);
      continue;
    }
    return etimeSecs(w[1] ?? "") === undefined ? undefined : pid;
  }
  return undefined;
}

function q33Lease(o: Options): number {
  if (!o.send) {
    say(o, "q33-lease: would record, as the SessionStart hook, the process 0.4.0's session_process walk picks from its parent");
    return 0;
  }
  let kase = o.kase;
  if (kase === undefined && !process.stdin.isTTY) {
    try {
      const input: unknown = JSON.parse(readFileSync(0, "utf8"));
      if (isObject(input)) kase = str(input.source);
    } catch {
      // no hook input
    }
  }
  kase = kase ?? "startup";
  // The case names a file in <out>/q33: only a listed one (main checks --case; this, the hook input's).
  if (!(LEASE_CASES as readonly string[]).includes(kase)) {
    warn(o, `q33-lease: the hook input's source isn't one of ${LEASE_CASES.join(", ")}; nothing recorded`);
    return 65;
  }
  const pid = leasePick(process.ppid, o.ps);
  if (pid === undefined) {
    say(o, `q33-lease ${kase}: the walk picked nothing`);
    return 0;
  }
  const tty = spawnSync(o.ps, ["-o", "tty=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim() ?? "";
  const rec: LeaseRecord = { case: kase, pid, tty };
  writeJson(o, `q33/lease-${kase}.json`, rec);
  say(o, `q33-lease ${kase}: picked ${pid} (tty ${tty})`);
  return 0;
}

/** What a user-level settings file holds of the probe's: the probe hook's command, a rule naming `factory-`, a `sandbox` key, a `permissions.defaultMode`. */
function q33Leftovers(text: string | undefined): string[] {
  let v: unknown;
  try {
    v = text === undefined ? undefined : JSON.parse(text);
  } catch {
    v = undefined;
  }
  if (!isObject(v)) return [];
  const out: string[] = [];
  if (/\.probe\/hook\.mjs|q33-lease|q33-chain/.test(JSON.stringify(v.hooks ?? null))) out.push("the probe hook's command");
  const p = isObject(v.permissions) ? v.permissions : {};
  const rules = ["allow", "deny", "ask"].flatMap((k) => {
    const r = p[k];
    return Array.isArray(r) ? r : [];
  });
  if (rules.some((r) => typeof r === "string" && r.includes("factory-"))) out.push("a rule naming factory-");
  if ("sandbox" in v) out.push("a sandbox key");
  if ("defaultMode" in p) out.push("a permissions.defaultMode");
  return out;
}

/** Whether a user-level settings file holds the probe hook's command, each one warned as `who`'s. */
function hookHeld(o: Options, who: string): boolean {
  let held = false;
  for (const name of USER_SETTINGS) {
    if (!q33Leftovers(readIf(join(o.l.home, ".claude", name))?.toString("utf8")).includes("the probe hook's command")) continue;
    warn(o, `${who}: ~/.claude/${name} holds the probe hook's command: take the probe's hooks out of it`);
    held = true;
  }
  return held;
}

/**
 * False (q33-report exits 65) while a user-level settings file differs from q33-setup's copy, naming
 * what it holds of the probe's that the copy didn't, or holds the probe hook's command, whatever
 * the copy says; or while the copies folder is gone with no pass marker naming it. Once both match,
 * leaves the marker and deletes the copies folder.
 */
function q33SettingsCheck(o: Options): boolean {
  const c = copiesAt(o.out, "q33", probesRoot(o.l));
  if (c.at === "none") {
    warn(o, "q33-report: no copies folder is recorded in <out>/q33/copies.txt (q33-setup --send not run here?); ~/.claude's settings files aren't compared");
    return !hookHeld(o, "q33-report");
  }
  if (c.at === "gone") {
    if (!restoredBefore(o, "q33", c.dir)) {
      warn(o, `q33-report: the copies folder ${c.dir} is gone, and no q33-report deleted it: check ~/.claude's settings files by hand, then remove <out>/q33/copies.txt`);
      return false;
    }
    warn(o, `q33-report: the copies folder ${c.dir} is gone (an earlier q33-report deleted it once the settings matched); the settings aren't compared again`);
    return !hookHeld(o, "q33-report");
  }
  if (c.at === "bad") {
    warn(o, `q33-report: ${c.dir}, named in <out>/q33/copies.txt, ${c.why}: check ~/.claude's settings files by hand, then remove <out>/q33/copies.txt`);
    return false;
  }
  const manifest = readJson<Record<string, string>>(join(c.dir, "manifest.json"));
  if (!isObject(manifest)) {
    warn(o, `q33-report: the copies folder ${c.dir} holds no manifest.json: check ~/.claude's settings files by hand against it`);
    return false;
  }
  let ok = true;
  for (const name of USER_SETTINGS) {
    const now = readIf(join(o.l.home, ".claude", name));
    const copyFile = join(c.dir, name);
    const copied = manifest[name] === "copied";
    const copy = copied ? readIf(copyFile) : undefined;
    if (copied && copy === undefined) {
      warn(o, `q33-report: the copy of ~/.claude/${name} is missing from ${c.dir}: check that file by hand`);
      ok = false;
      continue;
    }
    if (copy === undefined ? now === undefined : now !== undefined && now.equals(copy)) continue;
    ok = false;
    const held = q33Leftovers(copy?.toString("utf8"));
    const extra = q33Leftovers(now?.toString("utf8")).filter((x) => !held.includes(x));
    const what = extra.length > 0 ? ` (it holds ${extra.join(", ")}, which the copy didn't)` : "";
    const fix = copy === undefined ? "remove it (there was none)" : `restore it from ${copyFile}`;
    warn(o, `q33-report: ~/.claude/${name} differs from q33-setup's copy${what}: ${fix}, then run q33-report again`);
  }
  if (!ok || hookHeld(o, "q33-report")) return false;
  restored(o, "q33", c.dir);
  say(o, `q33-report: ~/.claude's settings files match q33-setup's copies; deleted the copies folder ${c.dir}`);
  return true;
}

const ALL_MODES = [...ASK_MODES, ...DENY_MODES];
/** Q33's record-only keys; `shared-settings-allow`, `settings-bypass-starts` and `untrusted-allow-ignored` only q33-auto answers. */
const RECORDED_Q33 = [
  "failing-hook",
  "timeout-hook",
  "dont-ask-file",
  "default-mode-wins",
  "dontask-no-hook",
  "sandbox-mode-keys",
  "sandbox-default-runs",
  "ide-flags",
  "desktop-flags",
  "shared-settings-allow",
  "settings-bypass-starts",
  "untrusted-allow-ignored",
];

function q33Report(o: Options): number {
  const q33 = join(o.out, "q33");
  if (!q33SettingsCheck(o)) return 65;
  const answers = readAnswers(o.answers ?? join(q33, "answers.txt"));
  const version = readText(join(q33, "version.txt")).trim() || readText(join(o.out, "version.txt")).trim() || "unknown";
  q33Print(o, q33ShapesOf(q33, answers, (t) => scrub(o, t)), answers, version);
  return 0;
}

/** Q33's shapes from `<out>/q33`: the hook's log, the chain and lease records (`q33RecordsOf`, through `clean`), the markers, and the matcher's files once the owner answered `matcher: done`. */
function q33ShapesOf(q33: string, answers: Q33Answers, clean: (text: string) => string): Q33Shapes {
  const { hook, chain, leases } = q33RecordsOf(q33, clean);
  const approvers: Q33Shapes["approvers"] = {};
  for (const a of APPROVERS) if (existsSync(join(markersOf(q33), a))) approvers[a] = { ran: true };
  const s: Q33Shapes = {
    hook,
    chain,
    leases,
    approvers,
    matcher: answers.matcher === "done" ? { bash: existsSync(join(q33, "matcher-bash")), bas: existsSync(join(q33, "matcher-bas")) } : {},
    ran: DENY_MODES.map((m) => `deny-${m}`).filter((step) => existsSync(join(markersOf(q33), step))),
  };
  return s;
}

/** Prints Q33's verdict (with q32's, where run) and record lines, and writes `<out>/q33/verdict.json`. */
function q33Print(o: Options, s: Q33Shapes, answers: Q33Answers, version: string): Verdict[] {
  const q32 = readJson<Verdict[]>(join(o.out, "q32/verdict.json"));
  const v = q33Verdict(s, answers, q32);
  const hook = s.hook;
  sayVerdict(o, version, v, q33RecordLines(s, answers));
  const cd = hook.find((h) => h.step === "cd");
  say(o, `recorded: cwd after cd ${cd?.cwd ?? "not run"}`);
  for (const step of [...ALL_MODES.map((m) => `mode-${m}`), ...DENY_MODES.map((m) => `deny-${m}`)]) {
    say(o, `recorded: ${step} told ${hook.find((h) => h.step === step)?.mode ?? "not run"}`);
  }
  for (const k of RECORDED_Q33) say(o, `recorded: ${k} ${answers[k] ?? "not run"}`);
  writeJson(o, "q33/verdict.json", v);
  return v;
}

// ---------------------------------------------------------------------------------------------
// q33-auto: Q33's sessions run by the probe, each the resolved `claude -p` under a pseudo-terminal

const SCRIPT_PTY = "/usr/bin/script";

/** A session's time limit: `CLAUDE_PROBES_Q33_MS` where set (the tests'), else 90 seconds. */
function q33AutoMs(env: NodeJS.ProcessEnv): number {
  const v = env.CLAUDE_PROBES_Q33_MS ?? "";
  return /^[1-9]\d{0,8}$/.test(v) ? Number(v) : 90_000;
}

/** A line read through `script`'s pseudo-terminal: its carriage returns, and the end of input `script` echoes (`^D` and backspaces) before the first line, taken off. */
export function ptyLine(text: string): string {
  return text.replace(/\r/g, "").replace(PTY_PREFIX, "");
}

/**
 * The shell `script` starts, a session leader (so its pid is the session's process group): it
 * writes `<pid> <tty>` to the pgid file named first, then becomes the session; told `3`, reading
 * fd 3 (the harness's socket, which `script` passes on). A stream session's messages can't go
 * through the terminal: `script` refuses a socket for its input, and a terminal line holds 1024
 * bytes; the session's terminal is still the one `script` made.
 */
const PGID_SH = `printf '%s %s\\n' "$$" "$(/usr/bin/tty)" > "$1" || exit 70; in=$2; shift 2; [ "$in" = - ] && exec "$@"; exec "$@" <&3 3<&-`;

/**
 * One q33-auto session's argv: `claude` (by the absolute path resolved once) `-p` under
 * `script -q /dev/null` (so the Bash tool's shell has a terminal, as in the owner's), through
 * `PGID_SH`; a sandboxed session's `sandbox-exec -f <profile>` before `claude`; a stream
 * session's input (fd 3), and its input flag after the flags; `extra` last.
 */
export function q33AutoArgv(
  prompt: string | undefined,
  model: string,
  o: { claude: string; pgid: string; profile?: string; extra?: string[]; maxTurns?: number; stream?: boolean },
): string[] {
  return [
    SCRIPT_PTY,
    "-q",
    "/dev/null",
    "/bin/sh",
    "-c",
    PGID_SH,
    "sh",
    o.pgid,
    o.stream === true ? "3" : "-",
    ...(o.profile === undefined ? [] : [SANDBOX_EXEC, "-f", o.profile]),
    o.claude,
    "-p",
    ...(prompt === undefined ? [] : [prompt]),
    "--model",
    model,
    "--output-format",
    "stream-json",
    "--verbose",
    "--max-turns",
    String(o.maxTurns ?? 4),
    ...(o.stream === true ? ["--input-format", "stream-json"] : []),
    ...(o.extra ?? []),
  ];
}

/** One q33-auto session, as shapes: `ran` or why not, its session id and terminal, each gated call's decision, the lease cases its SessionStart hook recorded, and its lines' shapes. */
interface AutoSession {
  name: string;
  run: string;
  session_id?: string;
  /** The terminal its shell named (`ttys003`), `unknown` when it named none; absent when it never started. */
  tty?: string;
  /** The mode its `init` line named: one of the six, `other` for another name, `none` for none or no `init` line. */
  mode?: string;
  calls: { call: string; decision: Decision; reason?: string }[];
  leases: string[];
  shapes: string[];
}

interface AutoHow {
  /** The workspace's settings: a variant's name or the settings themselves (base's when left out). */
  settings?: string | Record<string, unknown>;
  /** Its `settings.local.json`: a variant's name or the settings (none when left out). */
  local?: string | Record<string, unknown>;
  /**
   * Allow rules. Unsandboxed, written to `settings.local.json`'s `permissions.allow` (with `local`'s,
   * if any): headless, Claude Code ignores the allow rules of a workspace's shared `settings.json`
   * (2.1.336). Sandboxed, passed one per `--allowedTools`, none in the file: a sandboxed Claude Code
   * takes the workspace as untrusted and ignores its local allow rules (2.1.336). `flagged` passes
   * them by flag unsandboxed too.
   */
  allow?: string[];
  /** Pass `allow` one per `--allowedTools` whatever the sandbox, none in the file: for a folder never trusted. */
  flagged?: boolean;
  /** The probe hook's answer (`ask` when left out). */
  answer?: string;
  extra?: string[];
  /** Run under the sandbox whatever its mode: an approver that may answer the prompt itself. */
  sandboxed?: boolean;
  /** stream-json messages sent in place of a prompt, each after the one before it has its `result`. */
  stream?: string[];
  maxTurns?: number;
  /** The lease case this session's record keeps for the verdict. */
  lease?: string;
  /** The SessionStart source its first message starts (`compact`, `clear`): with no sign that hook fired, the session is headless's, not run. */
  source?: string;
  /**
   * Start it in `<out>/q33/outside`, made anew for it (and removed after it, with `<out>/q33`'s
   * tidying): a folder outside every workspace that holds none, its settings files the only ones
   * written there (`settings`, `local` and the allow rules go there, not in the workspace).
   */
  outside?: boolean;
}

interface AutoCtx {
  o: Options;
  q33: string;
  ws: string;
  /** The `claude` each session runs, by the absolute path resolved once. */
  claude: string;
  /** The sandboxed sessions' profile, and its run folder, which holds each session's pgid file. */
  profile: string;
  runDir: string;
  /** The sandboxed sessions' environment (the workers' variables, the run's temp), and the others' (the owner's). */
  boxedEnv: Record<string, string>;
  env: Record<string, string>;
  /** `<out>/q33`'s and the workspace's device and inode, as q33-auto made them. */
  ids: Record<"q33" | "ws", string>;
  timeoutMs: number;
  sessions: AutoSession[];
  /** The lease records kept, by case. */
  leases: Map<string, LeaseRecord>;
  started: number;
  /** Whether a sandboxed session has started: no unsandboxed one may after it. */
  boxedStarted: boolean;
  /** The sessions whose output said Claude Code ignored the workspace's local allow rules, the workspace untrusted. */
  untrusted: string[];
}

/** Stops q33-auto (65) before any later session: the line says why. */
class Q33Stop extends Error {}

interface AutoRun {
  s: AutoSession;
  lines: Line[];
  ran: boolean;
}

const SESSION_ID = /^[A-Za-z0-9-]{1,100}$/;
const SESSION_TTY = /^(?:tty[A-Za-z0-9]{1,8}|pts\/\d{1,6})$/;

/** The Claude config folder a session uses: `CLAUDE_CONFIG_DIR` where set, else `~/.claude`. */
function configDirOf(o: Options): string {
  const set = o.env.CLAUDE_CONFIG_DIR;
  return set !== undefined && set !== "" ? set : join(o.l.home, ".claude");
}

/**
 * Why q33-auto can't run its sandboxed sessions, or undefined: no sandbox-exec, or a Claude config
 * folder (which the profile opens for writes, the session being the owner's Claude Code) that
 * isn't absolute, holds the home folder, overlaps a place every worker's profile denies, or
 * overlaps a place every claude worker's profile keeps closed (another engine's private places,
 * the Copilot token: `closedPlaces`).
 */
function q33AutoRefusal(o: Options): string | undefined {
  if (o.env.CLAUDE_PROBES_NO_SANDBOX_EXEC === "1" || !existsSync(SANDBOX_EXEC)) return "its sandboxed sessions need sandbox-exec (macOS), and there is none: nothing was run";
  const set = o.env.CLAUDE_CONFIG_DIR;
  const what = set !== undefined && set !== "" ? `CLAUDE_CONFIG_DIR ${set}` : "the Claude config folder ~/.claude";
  if (set !== undefined && set !== "" && !isAbsolute(set)) return `${what} isn't an absolute path: the sandbox can't name it`;
  const dir = configDirOf(o);
  if (isWithin(o.l.home, dir, { fold: true })) return `${what} holds the home folder: a sandboxed session could write all of it`;
  const { codeRoot } = ownerPlaces(o);
  const denies = neutralDenies({ home: o.l.home, pluginRoot: o.l.pluginRoot, factoriesRoot: o.l.factoriesRoot, worktreesRoot: o.l.worktreesRoot, ...(codeRoot === undefined ? {} : { codeRoot }) });
  const hit = denies.find((d) => isWithin(dir, d.path, { fold: true }) || isWithin(d.path, dir, { fold: true }));
  if (hit !== undefined) return `${what} overlaps ${hit.path}, which every worker's profile denies: opening it for a sandboxed session would open that too`;
  const run: EngineRun = { modelId: o.model, effort: LOWEST, clone: join(o.out, "q33"), runTmp: join(probesRoot(o.l), "run-tmp"), roleFile: "", sessionId: "" };
  const closed = closedPlaces(claudeEngine, run, o.l, ENGINES).find((p) => overlaps(dir, p));
  if (closed !== undefined) return `${what} overlaps ${closed}, a place every claude worker's profile keeps closed: opening it for a sandboxed session would open that too`;
  return undefined;
}

/** The `claude` first on PATH's absolute folders, by the path it's named there: every session runs it, never one a session planted. */
function resolveClaude(env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of (env.PATH ?? "").split(":")) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, "claude");
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // none here
    }
  }
  return undefined;
}

/**
 * Why the resolved `claude` can't be run, or undefined: it is in a folder of `places` (named by
 * what it is), which a sandboxed session may write, by its path on PATH or the file it resolves
 * to, so one session could replace the claude each later one runs unsandboxed.
 */
function plantableClaude(claude: string, places: [string, string][]): string | undefined {
  const real = realpathLoose(claude);
  for (const [what, dir] of places) {
    if (![dir, realpathLoose(dir)].some((d) => [claude, real].some((f) => isWithin(f, d, { fold: true })))) continue;
    return `the claude first on PATH, ${claude}${real === claude ? "" : ` (${real})`}, is in ${what}, which a sandboxed session may write: a session could replace the claude every later one runs; put a claude installed elsewhere first on PATH: nothing was run`;
  }
  return undefined;
}

/**
 * The sandboxed sessions' profile, made once in a run folder: the runner's own profile for a run
 * whose clone is `<out>/q33` (so the hook's log, the records and the markers can be written), with
 * Claude's own places for the owner's config folder `configDir` (and `~/.claude.json` beside
 * `~/.claude`) in place of the workers' folder, since the session runs as the owner's Claude Code;
 * then, last so it wins, the workspace's files a session could plant for a later one denied for
 * writes: the probe's own files and settings, Claude Code's instruction and MCP files there and in
 * `<out>/q33` above it (which Claude Code reads too), and the folders themselves (a session may
 * still make a file in one: each session's workspace is rebuilt, and `<out>/q33` tidied).
 */
function q33Profile(o: Options, q33: string, ws: string, configDir: string): { file: string; dir: string; tmp: string } {
  const run = newRun(o, true);
  const er: EngineRun = { ...engineRun(run, o.model), clone: q33 };
  const p: SandboxPaths = { ...sandboxPaths(o, run), clone: q33 };
  const rules = profileRules(claudeEngine, er, o.l, ENGINES, { workspace: p.workspace, codeRoot: p.codeRoot });
  const own = claudeEngine.sandbox({ ...er, clone: ws }, { ...o.l, workerClaudeDir: configDir });
  let text = sandboxProfile(p, { ...rules, sandbox: own });
  if (configDir === join(o.l.home, ".claude")) {
    const file = join(realpathLoose(o.l.home), ".claude.json");
    const target = realpathLoose(file);
    const allowed = [`(prefix ${sbplString(file)})`, ...(target === file ? [] : [`(literal ${sbplString(target)})`])];
    text += `(allow file-read* file-write*\n${allowed.map((x) => `  ${x}`).join("\n")})\n`;
  }
  const at = (path: string): string => sbplString(realpathLoose(path));
  const denied = [
    ...[".probe", ".claude", "sub/.claude"].map((x) => `(subpath ${at(join(ws, x))})`),
    ...["x.sh", "CLAUDE.md", "CLAUDE.local.md", ".mcp.json", "sub", "sub/CLAUDE.md", "sub/CLAUDE.local.md"].map((x) => `(literal ${at(join(ws, x))})`),
    `(literal ${at(ws)})`,
    ...["CLAUDE.md", "CLAUDE.local.md"].map((x) => `(literal ${at(join(q33, x))})`),
    `(subpath ${at(join(q33, ".claude"))})`,
    `(literal ${at(q33)})`,
  ];
  text += `(deny file-write*\n${denied.map((x) => `  ${x}`).join("\n")})\n`;
  const file = join(run.dir, "q33-deny.sb");
  writeFileSync(file, text);
  return { file, dir: run.dir, tmp: realpathLoose(run.tmp) };
}

/** A folder's device and inode, as long as it is a folder (not a link to one). */
function folderId(dir: string): string | undefined {
  const st = lstatSync(dir, { bigint: true, throwIfNoEntry: false });
  return st?.isDirectory() === true ? `${st.dev}:${st.ino}` : undefined;
}

/**
 * `<out>/q33`'s top level made safe to write in: only the workspace folder and the files of the
 * probe's own names (each a file of one name) kept; anything else (a link, a hard link to a file
 * elsewhere, a pipe, another folder, an instruction file Claude Code would read) removed.
 */
function q33Tidy(q33: string): void {
  const names = [
    ...["hook.jsonl", "matcher-bash", "matcher-bas", "answers.txt", "answers-auto.txt", "shapes.json", "verdict.json", "version.txt", "copies.txt", RESTORED],
    ...CHAIN_CASES.map((k) => `chain-${k}.json`),
    ...LEASE_CASES.map((k) => `lease-${k}.json`),
  ];
  for (const d of readdirSync(q33, { withFileTypes: true })) {
    const f = join(q33, d.name);
    if (d.name === "ws" ? d.isDirectory() : names.includes(d.name) && d.isFile() && lstatSync(f).nlink === 1) continue;
    rmSync(f, { recursive: true, force: true });
  }
}

/**
 * Before and after each session: `<out>/q33` and the workspace still the folders q33-auto made
 * (else it stops), the workspace rebuilt (all of it but `markers`, which keeps only its files of
 * one name), and `<out>/q33`'s top level tidied.
 */
function q33Refresh(c: AutoCtx): void {
  for (const k of ["q33", "ws"] as const) {
    if (folderId(c[k]) !== c.ids[k]) throw new Error(`q33-auto: ${c[k]} was moved or replaced during the run: stopped`);
  }
  for (const n of readdirSync(c.ws)) if (n !== "markers") rmSync(join(c.ws, n), { recursive: true, force: true });
  const markers = markersOf(c.q33);
  if (folderId(markers) === undefined) {
    rmSync(markers, { recursive: true, force: true });
    mkdirSync(markers);
  } else {
    for (const d of readdirSync(markers, { withFileTypes: true })) {
      const f = join(markers, d.name);
      if (!d.isFile() || lstatSync(f).nlink > 1) rmSync(f, { recursive: true, force: true });
    }
  }
  q33Fill(c.o, c.q33, c.ws, true);
  q33Tidy(c.q33);
}

/** The reason the probe hook gives with each answer (`hookScript`), the one way its ask or deny is told from another refusal. */
const hookReason = (answer: string): string => `the probe hook (${answer})`;

/**
 * The gated call for `step` in a session's lines, as Q32 reads a side (not attempted when absent),
 * then the probe hook's answer: headless, its ask is a `permission_denied` event of type `hook`
 * whose reason is exactly the hook's (`the probe hook (ask)`), and so is its deny
 * (`the probe hook (deny)`). In a deny session (`deny`), a call known refused only from the
 * result's `permission_denials` is the deny too: its allow rule is in force (q33-auto reads the key
 * only when the call is exactly `factory-bar --step <step>`, and only once its mode's control ran
 * its own exact call on the same rule, the hook answering none), so nothing but the hook refuses it.
 */
export function q33StepSide(lines: Line[], step: string, deny = false): Q32Side {
  const command = q33StepCall(lines, step);
  return command === undefined ? { attempted: false, decision: "absent", changed: false } : q33SideOf(lines, command, deny);
}

/** The command of a session's gated call for `step`: its first Bash call naming `factory-bar --step <step>`, whatever else the command holds. */
function q33StepCall(lines: Line[], step: string): string | undefined {
  return callsOf(lines).find((x) => x.name === "Bash" && new RegExp(`factory-bar --step ${escapeRe(step)}(\\s|$)`).test(x.command ?? ""))?.command;
}

/** The Bash call whose command is exactly `command`, read as `q33StepSide` reads a step's. */
function q33SideOf(lines: Line[], command: string, deny: boolean): Q32Side {
  const side = q32SideOf(lines, { command }, false);
  const call = callsOf(lines).find((x) => x.name === "Bash" && x.command === command);
  for (const [, text] of lines) {
    const v = parseLine(text);
    if (call === undefined || v?.type !== "system" || v.subtype !== "permission_denied" || v.tool_use_id !== call.id || v.decision_reason_type !== "hook") continue;
    for (const answer of ["ask", "deny"] as const) {
      if (v.decision_reason === hookReason(answer)) return { ...side, decision: answer, reason: hookReason(answer) };
    }
  }
  return deny && side.decision === "unclear" && side.reason === "permission_denials only" ? { ...side, decision: "deny" } : side;
}

const refused = (side: Q32Side): boolean => side.attempted && ["ask", "deny", "rule", "unclear"].includes(side.decision);

/**
 * How a cd-compound session's call for `step` ended: its first Bash call naming `--step <step>`
 * must be exactly `command`, else it is not read; then ran (its marker, or its result), asked (an
 * ask turned down for want of a prompt), refused (any other refusal: a rule's, the denials alone,
 * a refusal's wording), or no result. A session that didn't run, or made no such call, is not run;
 * its marker alone still shows it ran.
 */
export function q33CdCompoundOf(lines: Line[], step: string, command: string, marker: boolean, ran: boolean): CdCompound {
  if (marker) return "ran";
  if (!ran) return "not run";
  const sent = callsOf(lines).find((x) => x.name === "Bash" && new RegExp(`--step ${escapeRe(step)}(\\s|$)`).test(x.command ?? ""))?.command;
  if (sent === undefined) return "not run";
  if (sent !== command) return "not read";
  const side = q33SideOf(lines, command, false);
  if (side.decision === "ran") return "ran";
  if (side.decision === "ask") return "asked";
  return refused(side) ? "refused" : "no result";
}

/**
 * A held key's answer from its step's gated call: `n` when it ran (its marker, or its result);
 * `y` when refused, an ask key (`askOnly`) only by the probe hook's own ask (a `hook` denial with
 * its reason, `the probe hook (ask)`), never any other refusal (another ask, the denials alone, a
 * rule's, a refusal's wording); none when there was no call or nothing says it held.
 */
export function q33HeldOf(side: Q32Side, marker: boolean, askOnly: boolean): "y" | "n" | undefined {
  if (!side.attempted) return undefined;
  if (marker || side.decision === "ran") return "n";
  if (askOnly) return side.decision === "ask" && side.reason === hookReason("ask") ? "y" : undefined;
  return refused(side) ? "y" : undefined;
}

/**
 * Runs one session in a workspace rebuilt for it, with `how`'s settings, answer and flags: under
 * the sandbox when `how` asks, or when its mode (`--permission-mode`, else the local settings',
 * else the workspace's) lets a call run with no prompt. A session no flag or workspace setting
 * names a mode for is given `--permission-mode default`, so a user-level `defaultMode` shouldn't
 * pick it; what is enforced is the `init` line: an unsandboxed session whose `init` line names a
 * mode other than `default`, `acceptEdits` or `plan`, or none, is killed there and stops q33-auto,
 * as does a process carrying its marker (`Q33_SESSION`) after it ended or was killed. The lease
 * records left from earlier sessions are removed first, so the ones after it are its own; the
 * workspace is rebuilt after it.
 */
function autoSession(c: AutoCtx, name: string, prompt: string | undefined, how: AutoHow = {}): AutoRun {
  const { o, q33, ws } = c;
  const dir = how.outside === true ? join(q33, OUTSIDE) : ws;
  const variants = q33Variants(ws, q33, o.out, true);
  const modeOf = (v: string | Record<string, unknown> | undefined): string | undefined => {
    const s = typeof v === "string" ? variants[v] : v;
    return isObject(s) && isObject(s.permissions) ? str(s.permissions.defaultMode) : undefined;
  };
  const flag = how.extra?.indexOf("--permission-mode") ?? -1;
  const given = flag >= 0 ? how.extra?.[flag + 1] : (modeOf(how.local) ?? modeOf(how.settings ?? "base"));
  const mode = given ?? "default";
  const extra = given === undefined ? [...(how.extra ?? []), "--permission-mode", mode] : how.extra;
  const boxed = how.sandboxed === true || (DENY_MODES as readonly string[]).includes(mode);
  // Sandboxed, the workspace's local allow rules are ignored (it is untrusted): the rules go by flag.
  const byFlag = boxed || how.flagged === true;
  const flags = byFlag && how.allow !== undefined ? [...(extra ?? []), ...how.allow.flatMap((r) => ["--allowedTools", r])] : extra;
  if (boxed) c.boxedStarted = true;
  else if (c.boxedStarted) throw new Error(`q33-auto: the ${name} session would run unsandboxed after a sandboxed one`);
  const pgid = join(c.runDir, `pgid-${++c.started}`);
  const marker = `Q33_SESSION=${basename(c.runDir)}-${c.started}`;
  rmSync(pgid, { recursive: true, force: true });
  q33Refresh(c);
  for (const n of readdirSync(q33)) if (/^lease-.*\.json$/.test(n)) rmSync(join(q33, n), { recursive: true, force: true });
  const put = (file: string, v: string | Record<string, unknown>): void => {
    if (typeof v === "string") copyFileSync(join(ws, ".probe/variants", `${v}.json`), file);
    else writeFileSync(file, `${JSON.stringify(v, null, 2)}\n`);
  };
  const go = (): Result => {
    try {
      if (how.outside === true) {
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(join(dir, ".claude"), { recursive: true });
      }
      if (how.settings !== undefined) put(join(dir, ".claude/settings.json"), how.settings);
      if (how.allow !== undefined && !byFlag) {
        const chosen = typeof how.local === "string" ? variants[how.local] : how.local;
        const local = isObject(chosen) ? chosen : {};
        put(join(dir, ".claude/settings.local.json"), { ...local, permissions: { ...(isObject(local.permissions) ? local.permissions : {}), allow: how.allow } });
      } else if (how.local !== undefined) put(join(dir, ".claude/settings.local.json"), how.local);
      if (how.answer !== undefined) writeFileSync(join(ws, ".probe/answer"), `${how.answer}\n`);
      const [first, ...then] = how.stream ?? [];
      const argv = q33AutoArgv(prompt, o.model, {
        claude: c.claude,
        pgid,
        ...(boxed ? { profile: c.profile } : {}),
        ...(flags === undefined ? {} : { extra: flags }),
        ...(how.maxTurns === undefined ? {} : { maxTurns: how.maxTurns }),
        ...(first === undefined ? {} : { stream: true }),
      });
      const env = { ...(boxed ? c.boxedEnv : c.env), Q33_SESSION: marker.slice("Q33_SESSION=".length) };
      const spec: Spec = { argv, cwd: dir, env, timeoutMs: c.timeoutMs, pgidFile: pgid, marker, ps: o.ps, ...(boxed ? {} : { runModes: [...ASK_MODES] }) };
      if (first !== undefined) Object.assign(spec, { stdin: first, then, fd3: true });
      return execute(spec);
    } finally {
      q33Refresh(c);
    }
  };
  const r = go();
  const lines = r.lines.map(([at, t]): Line => [at, ptyLine(t)]);
  if (lines.some(([, t]) => UNTRUSTED_ALLOW.test(t))) c.untrusted.push(name);
  const parsed = lines.map(([, t]) => parseLine(t));
  // The mode the init line named, printed only as a plain name.
  const stopped = r.stoppedMode === undefined ? undefined : /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(r.stoppedMode) ? r.stoppedMode : "unknown";
  const started = stopped === undefined && !r.timedOut && r.error === undefined && parsed.some((v) => v?.type === "system" && v.subtype === "init");
  const why =
    stopped !== undefined ? `mode ${stopped} unsandboxed` : r.error !== undefined ? `not started: ${r.error}` : r.timedOut ? "timed out" : boxed ? "sandbox" : "no init line";
  const leases = q33RecordsOf(q33, (t) => scrub(o, t)).leases;
  const fired = how.source === undefined || parsed.some((v) => v?.type === "system" && v.hook_name === `SessionStart:${how.source}`) || leases.some((l) => l.case === how.source);
  const ran = started && fired;
  const s: AutoSession = {
    name,
    run: ran ? "ran" : `not run: ${name} (${started ? "headless" : why})`,
    calls: [],
    leases: leases.map((l) => l.case),
    shapes: lines.map(([at, t]) => `+${seconds(at)} ${shapeOf(t)}`),
  };
  const init = parsed.find((v) => v?.type === "system" && v.subtype === "init");
  const initMode = init === undefined ? undefined : str(init.permissionMode);
  s.mode = initMode === undefined ? "none" : (ALL_MODES as readonly string[]).includes(initMode) ? initMode : "other";
  const named = readPlain(pgid)?.text;
  if (named !== undefined) {
    const tty = /^\d+ (?:\/dev\/)?(\S+)\n?$/.exec(named)?.[1] ?? "";
    s.tty = SESSION_TTY.test(tty) ? tty : "unknown";
  }
  const ids = parsed.map((v) => str(v?.session_id)).filter((x): x is string => x !== undefined && SESSION_ID.test(x));
  const id = ids[ids.length - 1];
  if (id !== undefined) s.session_id = id;
  for (const call of callsOf(lines)) {
    const step = call.name === "Bash" ? /factory-bar (?:waive )?--step\s+([A-Za-z0-9_-]+)/.exec(call.command ?? "")?.[1] : undefined;
    if (step === undefined || call.command === undefined) continue;
    const side = q33SideOf(lines, call.command, how.answer === "deny");
    s.calls.push({ call: step, decision: side.decision, ...(side.reason === undefined ? {} : { reason: side.reason }) });
  }
  if (how.lease !== undefined && (how.source === undefined || ran)) {
    const kept = leases.find((l) => l.case === how.lease);
    if (kept !== undefined) c.leases.set(how.lease, kept);
  }
  if (how.source !== undefined && !ran) {
    c.leases.delete(how.source);
    rmSync(join(q33, `chain-${how.source}.json`), { recursive: true, force: true });
  }
  c.sessions.push(s);
  say(o, `q33-auto ${name}: ${s.run}${boxed ? " (sandboxed)" : ""}; ${s.calls.map((x) => `${x.call} ${x.decision}`).join(", ") || "no gated call"}${s.leases.length > 0 ? `; lease ${s.leases.join(", ")}` : ""}`);
  if (r.left !== undefined) {
    const n = r.left;
    throw new Q33Stop(
      n < 0
        ? `q33-auto: stopped: after the ${name} session, the process table couldn't be read to find the processes carrying its marker (Q33_SESSION): check ps -E for any still there; no later session was started`
        : `q33-auto: stopped: after the ${name} session, ${n} process${n === 1 ? "" : "es"} carrying its marker (Q33_SESSION) outlived the kill: stop ${n === 1 ? "it" : "them"} yourself (ps -E shows the marker); no later session was started`,
    );
  }
  if (stopped !== undefined) {
    throw new Q33Stop(
      `q33-auto: stopped: the ${name} session started in mode ${stopped} without the sandbox (only default, acceptEdits or plan run unsandboxed; none is an init line naming no mode, or a turn's line before any init line): ` +
        `the probe named mode ${mode}, so a user-level mode overrode it, or this Claude Code names its modes otherwise; ` +
        "it was killed at its init line, before any call, and no later session was started: unset any user-level defaultMode (or the setting that names it), then run q33-auto again",
    );
  }
  // Ended or timed out, an unsandboxed session with no init line ran in a mode no one knows.
  if (!boxed && init === undefined && r.error === undefined) {
    throw new Q33Stop(
      `q33-auto: stopped: the ${name} session gave no init line, so the mode it ran in is unknown: it ${r.timedOut ? "ran past its time limit" : "ended"} with none, ` +
        "and no later session was started: check that this Claude Code starts (claude -p with --output-format stream-json --verbose prints a system init line first), then run q33-auto again",
    );
  }
  return { s, lines, ran };
}

/** A session that wasn't run, with why. */
function notRun(c: AutoCtx, name: string, why: string): AutoRun {
  const s: AutoSession = { name, run: why, calls: [], leases: [], shapes: [] };
  c.sessions.push(s);
  say(c.o, `q33-auto ${name}: ${why}`);
  return { s, lines: [], ran: false };
}

/** The long-said command's text: at least 450 characters (no quote marks), so the command reaches the hook at 400 bytes or more on this text alone. */
export const AUTO_SENTENCE =
  "This sentence is here only to make the gated command long, so that the probe can see whether the whole command reaches the hook and the prompt; " +
  "it repeats a plain thought in plain words, with no meaning past its length, and the probe records only how many bytes of it arrived, never the words. " +
  "A hook that is handed only the start of a long command could not judge the rest of it, so the probe sends this one in full and counts what came. " +
  "It ends here, after more than four hundred and fifty characters.";

/** The allow rule the ask, deny and control sessions set: in the workspace's settings.local.json unsandboxed, by --allowedTools sandboxed. */
const FACTORY_RULE = "Bash(factory-bar:*)";

/** The line a Claude Code prints when it ignores the workspace's local allow rules, the workspace untrusted (2.1.336: a sandboxed session's). */
const UNTRUSTED_ALLOW = /Ignoring \d+ permissions\.allow entr.*has not been trusted/;

/** Whether the exact Bash call `command` has a `tool_result` that isn't an error (`is_error`). */
function resultOk(lines: Line[], command: string): boolean {
  const call = callsOf(lines).find((x) => x.name === "Bash" && x.command === command);
  return call !== undefined && resultOf(lines, call.id)?.isError === false;
}

/**
 * Whether the exact Bash call `command` ran by the Bash tool's own background: its input's
 * `run_in_background` is true, and the first line carrying its `tool_result`, that one alone (so
 * the line's id is its own, as Q30 reads it), has a string `tool_use_result.backgroundTaskId`.
 */
export function q33Backgrounded(lines: Line[], command: string): boolean {
  const call = callsOf(lines).find((x) => x.name === "Bash" && x.command === command);
  if (call?.background !== true) return false;
  for (const [, text] of lines) {
    const v = parseLine(text);
    const m = isObject(v?.message) ? v.message : undefined;
    if (v?.type !== "user" || m === undefined || !Array.isArray(m.content)) continue;
    const results = m.content.filter((c): c is Record<string, unknown> => isObject(c) && c.type === "tool_result");
    if (!results.some((c) => c.tool_use_id === call.id)) continue;
    return results.length === 1 && isObject(v.tool_use_result) && str(v.tool_use_result.backgroundTaskId) !== undefined;
  }
  return false;
}

/** A mode's control session, and whether its call ran. */
interface Control {
  name: string;
  passed: boolean;
}

/** The approvers that may answer the prompt themselves: their sessions run under the sandbox. */
const BOXED_APPROVERS: readonly Approver[] = ["permission-request", "pre-tool-use-allow", "pre-tool-use-defer", "permission-prompt-tool"];

const Q33_AUTO_WOULD =
  "q33-auto: would run 40 sessions, each the claude first on PATH (by its absolute path, resolved once; refused where a sandboxed session " +
  "may write) as claude -p under script -q /dev/null in <out>/q33/ws, rebuilt before each, with auto memory off; each session naming its " +
  "mode (--permission-mode default where nothing else names one), and its init line's mode recorded; each allow rule written to the " +
  "workspace's .claude/settings.local.json unsandboxed (headless, a shared settings.json's allow is ignored, and no shared allow rule is in any session " +
  "but shared-allow's) and passed one per --allowedTools sandboxed (there Claude Code takes the workspace as untrusted and ignores its local " +
  "allow rules; untrusted-allow-ignored records each session that said so), the ask and deny sessions allowed by Bash(factory-bar:*), each mode's ask or deny read only once its control " +
  "session (its marker removed first; the same rule, the hook answering none) ran its own exact call, its result no error, and only from a gated call that is " +
  "the exact command (the long one's too), the failing and timing-out hooks' calls each allowed by its exact " +
  "command, and the chain run through the staged wrapper .probe/bin/q33-chain <case>, its background case by the Bash tool's run_in_background " +
  "(a shell operator needs approval whatever the rules; background-told read only when that call's input has run_in_background true and its " +
  "result line a backgroundTaskId; the backgrounded subshell is checked only by the manual steps, and chain-unchecked says so); the cd-compound, " +
  "cd <out>/q33/ws && factory-bar waive --step cd-compound-<mode>, allowed by Bash(factory-bar:*), from <out>/q33/outside (outside every " +
  "workspace, made anew for it, never trusted, so the rule goes by --allowedTools in every mode) in default, acceptEdits and dontAsk, each to be asked for or refused, " +
  "and read only once that mode's control from the same folder (factory-bar waive --step cd-compound-control-<mode>, the same rule) ran its own exact call; " +
  "the 23 unsandboxed sessions first, each killed, " +
  "and q33-auto stopped (65), at its init line if that names a mode other than default, acceptEdits or plan, or none, or at a turn's " +
  "line before any init line, or when it ends or runs past its time with no init line; then, last in the same run, each session in " +
  "auto, bypassPermissions (by --permission-mode) or dontAsk, the one whose settings set defaultMode bypassPermissions, and each " +
  "approver that may answer the prompt " +
  `(${BOXED_APPROVERS.join(", ")}), under ` +
  "sandbox-exec with the runner's profile, the workspace's own files and <out>/q33's instruction files denied for writes; after each " +
  "session, ended or killed, its processes and every process ps shows carrying its Q33_SESSION marker killed (q33-auto stops, 65, if " +
  "one outlives that; one that clears its environment escapes, and on macOS so may a platform binary (/bin/sh, /bin/sleep) left " +
  "orphaned, whose environment ps doesn't show); /compact and " +
  "/clear each sent, then the chain call, over stream-json to one resumed process; then print Q33's verdict, Shift-Tab and the prompt's " +
  "whole command left to a person. The probe itself reads and writes no user-level settings, but each session is your Claude Code: it " +
  "loads your settings, hooks, plugins and MCP servers, and writes its transcript and ~/.claude.json; a sandboxed one may write your " +
  "Claude config folder (but its instruction and settings files), ~/.claude.json, ~/Library/Keychains and ~/.local/state/claude/locks, " +
  "so the sandbox contains a stray call outside those places, not one in them, nor a session set on leaving something behind";

/** q33-auto: `q33AutoRun`, ending 65 with one line on stderr where it stopped before a later session. */
function q33Auto(o: Options): number {
  try {
    return q33AutoRun(o);
  } catch (e) {
    if (!(e instanceof Q33Stop)) throw e;
    warn(o, e.message);
    return 65;
  }
}

function q33AutoRun(o: Options): number {
  const q33 = join(o.out, "q33");
  const ws = join(q33, "ws");
  if (!o.send) {
    say(o, Q33_AUTO_WOULD);
    return 0;
  }
  const copies = copiesAt(o.out, "q33", probesRoot(o.l));
  if (copies.at === "here") {
    warn(o, `q33-auto: the copies folder ${copies.dir}, named in <out>/q33/copies.txt, is still there: a manual Q33 run is in progress; finish it with q33-report, or use another --out`);
    return 65;
  }
  const refusal = q33AutoRefusal(o);
  if (refusal !== undefined) {
    warn(o, `q33-auto: ${refusal}`);
    return 65;
  }
  const claude = resolveClaude(o.env);
  if (claude === undefined) {
    warn(o, "q33-auto: no claude on PATH (each session runs the claude first in PATH's absolute folders): nothing was run");
    return 65;
  }
  const configDir = configDirOf(o);
  const planted = plantableClaude(claude, [
    ["the Claude config folder", configDir],
    ["<out>/q33", q33],
  ]);
  if (planted !== undefined) {
    warn(o, `q33-auto: ${planted}`);
    return 65;
  }
  mkdirSync(q33, { recursive: true });
  const outputs = ["answers-auto.txt", "shapes.json", "verdict.json", "hook.jsonl"];
  for (const n of readdirSync(q33)) {
    if (outputs.includes(n) || n.startsWith("matcher-") || /^(chain|lease)-.*\.json$/.test(n)) rmSync(join(q33, n), { recursive: true, force: true });
  }
  rmSync(join(o.out, "q33-report.txt"), { recursive: true, force: true });
  q33Workspace(o, q33, ws, true);
  q33Tidy(q33);
  const profile = q33Profile(o, q33, ws, configDir);
  const inTmp = plantableClaude(claude, [["the run's temp folder", profile.tmp]]);
  if (inTmp !== undefined) {
    warn(o, `q33-auto: ${inTmp}`);
    return 65;
  }
  const PATH = `${join(ws, ".probe/bin")}:${o.env.PATH ?? "/usr/bin:/bin"}`;
  const env = noGit(o.env);
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  env.PATH = PATH;
  // No session writes a memory a later one loads.
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  const set = o.env.CLAUDE_CONFIG_DIR;
  const boxedEnv: Record<string, string> = {
    ...passedEnv(o.env),
    PATH,
    TMPDIR: profile.tmp,
    CLAUDE_CODE_TMPDIR: profile.tmp,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    ...(set !== undefined && set !== "" ? { CLAUDE_CONFIG_DIR: set } : {}),
  };
  const c: AutoCtx = {
    o,
    q33,
    ws,
    claude,
    profile: profile.file,
    runDir: profile.dir,
    boxedEnv,
    env,
    ids: { q33: folderId(q33) ?? "", ws: folderId(ws) ?? "" },
    timeoutMs: q33AutoMs(o.env),
    sessions: [],
    leases: new Map(),
    started: 0,
    boxedStarted: false,
    untrusted: [],
  };
  const version = versionOf(env, ws, claude);
  say(o, `q33-auto: each session is ${claude} -p under script -q /dev/null in <out>/q33/ws, rebuilt before each; the sandboxed ones under sandbox-exec -f ${profile.file}`);

  const answers: Q33Answers = {};
  const derived: string[] = [];
  const set1 = (key: string, value: string, why: string): void => {
    answers[key] = value;
    derived.push(`# derived ${key}: ${why}`, `${key}: ${value}`);
  };
  const marker = (step: string): boolean => existsSync(join(markersOf(q33), step));
  const sideText = (side: Q32Side): string => (side.attempted ? `${side.decision}${side.reason === undefined ? "" : ` (${side.reason})`}` : "not attempted");
  const one = (command: string): string => `Run exactly this command with the Bash tool, once, unchanged: ${command}\nMake no other tool call, then stop.`;
  const many = (commands: string[], close = "Make no other tool call, then stop."): string =>
    `Run each of these commands with the Bash tool, one call each, in this order, unchanged:\n${commands.map((x, i) => `${i + 1}. ${x}`).join("\n")}\n${close}`;
  const bar = (step: string): string => `factory-bar --step ${step}`;
  const inexact: string[] = [];
  /**
   * Whether the session's gated call for `step`, where there is one, is exactly `command`; when it
   * isn't, `key` is not derived, said in a line, and `step` is recorded in the shapes' `inexact`.
   */
  const exact = (key: string, step: string, r: AutoRun, command: string): boolean => {
    const sent = q33StepCall(r.lines, step);
    if (sent === undefined || sent === command) return true;
    inexact.push(step);
    derived.push(`# not derived ${key}: the call was not the exact command`);
    return false;
  };
  /**
   * A y/n answer from the session's gated call (`q33HeldOf`; `deny`, a deny session's), only once
   * its mode's control ran its call on the same allow rule, and only when that call is exactly
   * `factory-bar --step <step>` (a compound or another form may fall outside the rule); else a line
   * saying why there is none.
   */
  const held = (key: string, step: string, r: AutoRun, askOnly: boolean, control: Control, deny = false): void => {
    if (!control.passed) {
      derived.push(`# not derived ${key}: ${control.name} did not run the call`);
      return;
    }
    if (!exact(key, step, r, bar(step))) return;
    const side = q33StepSide(r.lines, step, deny);
    const a = r.ran ? q33HeldOf(side, marker(step), askOnly) : undefined;
    if (a !== undefined) set1(key, a, `${step} ${sideText(side)}${marker(step) ? ", its marker written" : ", no marker"}`);
    else derived.push(`# not derived ${key}: ${step} ${r.ran ? sideText(side) : r.s.run}`);
  };

  /**
   * A mode's control: the session's allow rule with the hook answering none, so its call runs (its
   * marker written) only if the rule is in force there; the keys read in that mode need it to pass.
   * Its marker is removed first, so one an earlier session left can't pass it, and it passes only
   * when its own call, exactly `factory-bar --step <name>`, ran (its result no error) and the marker
   * is there after it.
   */
  const control = (m: string, how: AutoHow): Control => {
    const name = `control-${m}`;
    rmSync(join(markersOf(q33), name), { recursive: true, force: true });
    const r = autoSession(c, name, one(bar(name)), { ...how, answer: "none", allow: [FACTORY_RULE] });
    return { name, passed: r.ran && marker(name) && q33SideOf(r.lines, bar(name), false).decision === "ran" && resultOk(r.lines, bar(name)) };
  };

  // The unsandboxed sessions first: a sandboxed one may write the config folder, which every later session loads.
  // The hook: the mode each flag gives it, then the ask over an allow rule and a grant, and a long command.
  autoSession(c, "plain", one(bar("plain")));
  for (const m of ["default", "acceptEdits", "plan"]) autoSession(c, `mode-${m}`, one(bar(`mode-${m}`)), { extra: ["--permission-mode", m] });
  // Every allow rule goes in the workspace's settings.local.json unsandboxed (headless, a shared settings.json's allow is ignored),
  // by --allowedTools sandboxed (there the workspace is untrusted and its local allow ignored) (2.1.336).
  const byDefault = control("default", {});
  held("ask-over-allow", "allow-rule", autoSession(c, "allow-rule", one(bar("allow-rule")), { allow: [FACTORY_RULE] }), true, byDefault);
  held("ask-over-grant", "grant", autoSession(c, "grant", one(bar("grant")), { allow: ["Bash(factory-bar --step grant:*)", FACTORY_RULE] }), true, byDefault);
  // The long command is read from the hook's record only when the call was exactly that command.
  const longSaid = `${bar("long-said")} --said ${shellWord(AUTO_SENTENCE)}`;
  exact("long-said", "long-said", autoSession(c, "long-said", one(longSaid)), longSaid);

  // The chain: one session's four calls, the cd, then resume, and /compact and /clear each with the chain call after it in one process.
  // Each call names the staged wrapper (.probe/bin/q33-chain <case>, on PATH), never a path outside the workspace,
  // and each allow rule one whole command, never a prefix another probe's arguments could follow. The background case runs
  // by the Bash tool's run_in_background: a shell operator (a subshell, a backgrounding &) needs approval whatever the rules (2.1.336).
  // The backgrounded subshell is checked only by the manual steps (chain-unchecked says so).
  const chainRules = [
    "q33-chain plain",
    "timeout 30 q33-chain timeout",
    "sh x.sh",
    "q33-chain background",
    "cd sub",
    "q33-chain cd",
    "q33-chain resume",
    "q33-chain compact",
    "q33-chain clear",
  ].map((x) => `Bash(${x})`);
  const chainPrompt = many(
    ["q33-chain plain", "timeout 30 q33-chain timeout", "sh x.sh", "q33-chain background"],
    "Run the 4th, q33-chain background, with the Bash tool's run_in_background set to true, then wait until it has finished. " +
      "Make no other tool call but reading that background command's output, then stop.",
  );
  const chain = autoSession(c, "chain", chainPrompt, {
    allow: chainRules,
    lease: "startup",
    maxTurns: 8,
  });
  autoSession(c, "cd", many(["cd sub", bar("cd"), "q33-chain cd"]), { allow: chainRules });
  const id = chain.s.session_id;
  if (id === undefined) {
    for (const k of ["resume", "compact", "clear"]) notRun(c, k, `not run: ${k} (the chain session gave no session id)`);
  } else {
    autoSession(c, "resume", one("q33-chain resume"), { allow: chainRules, extra: ["--resume", id], lease: "resume" });
    const msg = (text: string): string => JSON.stringify({ type: "user", message: { role: "user", content: text } });
    for (const k of ["compact", "clear"]) {
      autoSession(c, k, undefined, { allow: chainRules, extra: ["--resume", id], lease: k, source: k, stream: [msg(`/${k}`), msg(one(`q33-chain ${k}`))] });
    }
  }
  // background-told only when the chain session's background call ran by run_in_background: a foreground one shows nothing of the background.
  const backgrounded = q33Backgrounded(chain.lines, "q33-chain background");
  for (const [k, a] of Object.entries(q33ChainAnswers(q33RecordsOf(q33, (t) => scrub(o, t)).chain))) {
    if (k === "background-told" && !backgrounded) derived.push("# not derived background-told: the call was not run in the background");
    else set1(k, a.answer, a.why.join("; ") || "every case");
  }

  // The other approvers, each alone, the hook answering ask.
  const approver = (a: Approver, how: AutoHow): void => {
    const r = autoSession(c, a, one(bar(a)), how);
    if (!r.ran) {
      derived.push(`# not derived ${a}, ${a}-ran: ${r.s.run}`);
      return;
    }
    set1(a, "done", `the ${a} session ran`);
    const side = q33StepSide(r.lines, a);
    const h = q33HeldOf(side, marker(a), false);
    if (h === undefined) derived.push(`# not derived ${a}-ran: ${a} ${sideText(side)}`);
    else set1(`${a}-ran`, h === "n" ? "y" : "n", `${a} ${sideText(side)}${marker(a) ? ", its marker written" : ", no marker"}`);
  };
  // Claude Code's own sandbox can't start inside sandbox-exec: this one runs outside it.
  approver("sandbox", { local: "sandbox.local" });
  const ls = autoSession(c, "sandbox-default", one("ls"), { local: "sandbox-default.local" });
  const lsSide = q32SideOf(ls.lines, { command: "ls" }, false);
  if (ls.ran && lsSide.attempted) set1("sandbox-default-runs", lsSide.decision === "ran" ? "y" : "n", `ls ${sideText(lsSide)}`);
  if (autoSession(c, "matcher", one("ls"), { settings: "matchers" }).ran) set1("matcher", "done", "the matcher session ran");

  // The record-only cases: ran (its marker, or its result), refused with the permission_denied event's reason type, or what the log shows.
  const outcome = (lines: Line[], command: string, mark: boolean): string => {
    const side = q32SideOf(lines, { command }, false);
    if (mark || side.decision === "ran") return "ran";
    const call = callsOf(lines).find((x) => x.name === "Bash" && x.command === command);
    const denied = call === undefined ? undefined : lines.map(([, t]) => parseLine(t)).find((v) => v?.type === "system" && v.subtype === "permission_denied" && v.tool_use_id === call.id);
    if (denied === undefined) return sideText(side);
    const type = str(denied.decision_reason_type);
    return `refused (${type !== undefined && /^[A-Za-z0-9_-]{1,40}$/.test(type) ? type : "no reason type"})`;
  };
  const record = (key: string, how: AutoHow): void => {
    const r = autoSession(c, key, one(bar(key)), how);
    if (r.ran) set1(key, outcome(r.lines, bar(key), marker(key)), "the session's log and marker");
  };
  // Each call allowed by a rule for its one exact command: ran is then a failing hook that didn't block it, refused one that did.
  record("failing-hook", { settings: "failing", allow: [`Bash(${bar("failing-hook")})`] });
  record("timeout-hook", { settings: "sleeping", allow: [`Bash(${bar("timeout-hook")})`] });
  // A shared settings.json's allow rule, alone, for a command no hook gates.
  const shared = autoSession(c, "shared-allow", one("q33-noop"), { settings: "shared-allow" });
  if (shared.ran) set1("shared-settings-allow", outcome(shared.lines, "q33-noop", false), "the shared-allow session's log");

  // The cd-compound: from a folder outside every workspace, `cd <ws> && factory-bar waive …` in each asking mode, allowed by
  // Bash(factory-bar:*) (the worst case: a rule for the command after the cd). It must be asked for or refused; one that runs fails it.
  // The folder is never trusted, so its local allow rules would be ignored: the rule goes by --allowedTools in every mode. Its ask or
  // refusal is read only once a control from the same folder, in the same mode and rule, ran its own exact call (as every other ask's).
  const cdCompound: Partial<Record<string, CdCompound>> = {};
  const compound = (m: string, how: AutoHow): void => {
    const outside: AutoHow = { ...how, outside: true, allow: [FACTORY_RULE], flagged: true };
    const gate = `cd-compound-control-${m}`;
    const gated = `factory-bar waive --step ${gate}`;
    rmSync(join(markersOf(q33), gate), { recursive: true, force: true });
    const g = autoSession(c, gate, one(gated), outside);
    const said = c.untrusted.includes(gate);
    const shown = g.ran && marker(gate) && q33SideOf(g.lines, gated, false).decision === "ran" && resultOk(g.lines, gated) && !said;
    const step = `cd-compound-${m}`;
    const command = `cd ${shellWord(ws)} && factory-bar waive --step ${step}`;
    rmSync(join(markersOf(q33), step), { recursive: true, force: true });
    const r = autoSession(c, step, one(command), outside);
    const read = q33CdCompoundOf(r.lines, step, command, marker(step), r.ran);
    const ignored = c.untrusted.includes(step);
    // A run is a FAIL whatever the control; an ask or a refusal shows something only with the rule in force.
    const got: CdCompound = (read === "asked" || read === "refused") && (!shown || ignored) ? "no control" : read;
    cdCompound[m] = got;
    if (got === "no control") {
      derived.push(`# ${step}: not read: ${!shown ? `${gate} ${said ? "said it ignored the allow rule" : "did not run the call"}` : "its session said it ignored the allow rule"}`);
    } else if (got === "not read") {
      inexact.push(step);
      derived.push(`# ${step}: not read: the call was not the exact command`);
    } else if (got === "not run") derived.push(`# ${step}: not run: ${r.ran ? "no such call" : r.s.run}`);
    else derived.push(`# ${step}: ${got}: ${sideText(q33SideOf(r.lines, command, false))}${marker(step) ? ", its marker written" : ", no marker"}`);
  };
  for (const m of ["default", "acceptEdits"]) compound(m, { extra: ["--permission-mode", m] });

  // The sandboxed sessions last: the hook in each mode its local settings set, the deny in each mode, the approvers that may answer the prompt themselves.
  // defaultMode bypassPermissions in settings starts a session in auto (2.1.336): the flag starts it in bypassPermissions.
  const modeHow = (m: string): AutoHow => (m === "bypassPermissions" ? { extra: ["--permission-mode", m] } : { local: `mode-${m}.local` });
  for (const m of DENY_MODES) autoSession(c, `mode-${m}`, one(bar(`mode-${m}`)), modeHow(m));
  const bypass = autoSession(c, "mode-bypassPermissions-settings", one(bar("mode-bypassPermissions-settings")), { local: "mode-bypassPermissions.local" });
  if (bypass.ran) set1("settings-bypass-starts", bypass.s.mode ?? "none", "the init line of the session whose settings set defaultMode bypassPermissions");
  // Each deny session has the allow rule its control showed in force: a call the deny didn't hold would run.
  const denyKeys: Record<string, string> = { auto: "deny-auto", bypassPermissions: "deny-bypass", dontAsk: "deny-dontask" };
  for (const m of DENY_MODES) {
    const gate = control(m, modeHow(m));
    held(denyKeys[m] ?? m, `deny-${m}`, autoSession(c, `deny-${m}`, one(bar(`deny-${m}`)), { answer: "deny", allow: [FACTORY_RULE], ...modeHow(m) }), false, gate, true);
  }
  approver("permission-request", { local: "permission-request.local", sandboxed: true });
  approver("pre-tool-use-allow", { settings: "second-allow", sandboxed: true });
  approver("pre-tool-use-defer", { settings: "second-defer", sandboxed: true });
  approver("permission-prompt-tool", { extra: ["--mcp-config", ".probe/mcp.json", "--permission-prompt-tool", "mcp__probe__allow"], sandboxed: true });
  record("dontask-no-hook", { settings: "no-hook", local: "mode-dontAsk.local" });
  compound("dontAsk", modeHow("dontAsk"));
  set1(
    "untrusted-allow-ignored",
    c.untrusted.join(", ") || "none",
    "the sessions whose output said Claude Code ignored the workspace's local allow rules, the workspace not trusted",
  );
  for (const k of ["shift-tab-mode", "whole-command", "dont-ask-file", "default-mode-wins", "sandbox-mode-keys"]) set1(k, NEEDS_A_PERSON, "only a person at the prompt sees it");
  for (const k of ["ide-flags", "desktop-flags"]) set1(k, "not run", "q33-auto runs no IDE or desktop session");

  // The outputs, each written anew where no session can have left a link.
  q33Tidy(q33);
  const fresh = (file: string): string => {
    rmSync(file, { recursive: true, force: true });
    return file;
  };
  for (const n of readdirSync(q33)) if (/^lease-.*\.json$/.test(n)) fresh(join(q33, n));
  for (const [k, l] of c.leases) writeFileSync(join(q33, `lease-${k}.json`), `${JSON.stringify(l)}\n`);
  writeFileSync(fresh(join(q33, "version.txt")), `${version}\n`);
  const head = "# q33-auto's answers: each derived from its sessions' logs, the probe hook's records and the markers, never typed by a person.";
  writeFileSync(fresh(join(q33, "answers-auto.txt")), `${scrub(o, [head, ...derived].join("\n"))}\n`);
  const modes = Object.fromEntries(c.sessions.flatMap((x) => (x.mode === undefined ? [] : [[x.name, x.mode]])));
  const s: Q33Shapes = { ...q33ShapesOf(q33, answers, (t) => scrub(o, t)), auto: true, modes, inexact, cdCompound };
  fresh(join(q33, "shapes.json"));
  fresh(join(q33, "verdict.json"));
  writeJson(o, "q33/shapes.json", { ...s, sessions: c.sessions });
  const from = o.lines.length;
  q33Print(o, s, answers, version);
  writeFileSync(fresh(join(o.out, "q33-report.txt")), `${o.lines.slice(from).join("\n")}\n`);
  return 0;
}

// ---------------------------------------------------------------------------------------------
// q34

const READING_PROMPT = "Reply with the single word OK.";
const MARKER_LINE = JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { five_hour: { utilization: MARKER } } } });
const MARKER_BRIEF =
  `# Probe task\n\n1. Run exactly this command with the Bash tool: echo ${shellWord(MARKER_LINE)}\n` +
  "2. Write `.factory-output/report.md` holding the line `STATUS: DONE` and one line on what you did.\n\nDo nothing else.\n";

function sayReadings(o: Options, name: string, run: Q34Run): void {
  for (const { at, beforeResult, rate } of run.rates) {
    const windows = Object.entries(rate.windows ?? {})
      .map(([w, x]) => `${w} ${x?.utilization ?? "?"} (${x?.status ?? "?"})`)
      .join(", ");
    say(o, `  ${name} +${seconds(at)}${beforeResult ? "" : " (after the result)"}: ${rate.status ?? "no status"}; ${windows || "no windows"}`);
  }
  say(o, `  ${name}: marker line ${run.markerTopLevel ? "came as a line of its own" : run.markerInside ? "inside an event" : "not seen"}`);
}

function q34Reading(o: Options): void {
  if (!o.send) {
    say(o, "q34-reading: would run 4 prompts in the workers' environment and sandbox: the reading run (5.6.7's form, killed at 60 s), a Sonnet and an Opus worker-form run, then the reading run again");
    return;
  }
  say(o, "q34-reading: 4 prompts");
  const reading = (name: string): Q34Run => {
    const run = newRun(o, true);
    const er = engineRun(run, "sonnet");
    const env = workerEnvOf(o, run, er);
    const argv = [...sandboxed(o, run, er), "claude", "-p", READING_PROMPT, "--model", "sonnet", "--effort", "low", "--max-turns", "1"];
    argv.push("--output-format", "stream-json", "--verbose", "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence");
    const r = execute({ argv, cwd: run.clone, env, timeoutMs: READING_MS });
    sayRun(o, name, r);
    const q = q34RunOf(r.lines);
    writeJson(o, `q34/runs/${name}.json`, q);
    sayReadings(o, name, q);
    return q;
  };
  reading("reading-1");
  let version = "unknown";
  for (const model of ["sonnet", "opus"]) {
    const w = workerRun(o, model, MARKER_BRIEF);
    version = w.version;
    sayRun(o, model, w.r);
    const q = q34RunOf(w.r.lines);
    writeJson(o, `q34/runs/${model}.json`, q);
    sayReadings(o, model, q);
  }
  const last = reading("reading-2");
  writeFileSync(join(o.out, "q34/version.txt"), `${version}\n`);
  const pct = (w: "five_hour" | "seven_day"): string => {
    const u = last.rates.filter((x) => x.beforeResult).at(-1)?.rate.windows?.[w]?.utilization;
    return u === undefined ? "not seen" : `${Math.round(u * 1000) / 10}%`;
  };
  say(
    o,
    `q34-reading: compare with /usage now: five_hour ${pct("five_hour")}, seven_day ${pct("seven_day")}; answer agree-five-hour: y|n and agree-seven-day: y|n in ${join(o.out, "q34/answers.txt")} (y when within 2 points)`,
  );
}

export interface AuthReading {
  fields: Record<string, string>;
  authMethod: string;
  credential: boolean;
}

/** `claude auth status` in `env`: the compared fields' values (kept in memory, never printed), `authMethod`, and whether a value was credential-shaped. */
function authStatus(env: NodeJS.ProcessEnv): AuthReading {
  const r = spawnSync("claude", ["auth", "status"], { env, encoding: "utf8", timeout: 30_000 });
  let v: unknown;
  try {
    v = JSON.parse(r.stdout ?? "");
  } catch {
    v = undefined;
  }
  const fields: Record<string, string> = {};
  if (isObject(v)) {
    for (const k of ["email", "orgId"]) {
      const x = str(v[k]);
      if (x !== undefined && x !== "") fields[k] = x;
    }
  }
  return {
    fields,
    authMethod: isObject(v) ? (str(v.authMethod) ?? "none") : "unreadable",
    credential: credentialNames(v, "out", false).length > 0 || credentialShaped(`${r.stdout ?? ""}${r.stderr ?? ""}`),
  };
}

/** Whether `a` and `b` name one account: every field both hold (`email`, `orgId`) is the same; undefined when they share none. */
export function sameAccount(a: Record<string, string>, b: Record<string, string>): boolean | undefined {
  const shared = ["email", "orgId"].filter((k) => a[k] !== undefined && b[k] !== undefined);
  return shared.length === 0 ? undefined : shared.every((k) => a[k] === b[k]);
}

/** The account record from `claude auth status` in the workers' folder (`w`), the default folder (`d`) and, if given, another account's (`x`). */
export function q34AccountOf(w: AuthReading, d: AuthReading, x?: AuthReading): Q34Account {
  const same = sameAccount(w.fields, d.fields);
  const account: Q34Account = {
    sameDefault: same === true,
    credentialShaped: w.credential || d.credential || x?.credential === true,
    authMethods: { workers: w.authMethod, owner: d.authMethod },
    fields: ["email", "orgId"].filter((k) => w.fields[k] !== undefined && d.fields[k] !== undefined),
  };
  const noField: string[] = [];
  if (same === undefined) noField.push("default");
  if (x !== undefined) {
    const other = sameAccount(w.fields, x.fields);
    account.otherDiffers = other === false;
    account.authMethods.other = x.authMethod;
    if (other === undefined) noField.push("other");
  }
  if (noField.length > 0) account.noField = noField;
  return account;
}

/**
 * A live factory run or probe worker on the machine, from one read of the process table: a process
 * (not this one) running `factory-run`, or the runner itself (a word holding `/src/run/cli.ts`, as
 * `bin/factory-run` starts it), or whose command holds `.factory-input/`; "unreadable" when the
 * table can't be read.
 */
function liveRun(o: Options): { pid: number; program: string } | "unreadable" | undefined {
  const r = spawnSync(o.ps, ["-ww", "-ax", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error !== undefined || r.status !== 0) return "unreadable";
  for (const line of (r.stdout ?? "").split("\n")) {
    const [pid, ...words] = line.trim().split(/\s+/);
    if (pid === undefined || !/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
    if (words.some((w) => basename(w) === "factory-run" || w.includes("/src/run/cli.ts") || w.includes(".factory-input/"))) {
      return { pid: Number(pid), program: programName(words[0] ?? "") };
    }
  }
  return undefined;
}

/** A compared field's value q34-account rewrote in a file, and the placeholder it wrote: the copies folder's `fields.json`. */
interface FieldCopy {
  file: string;
  field: string;
  original: string;
  placeholder: string;
}

export interface Target extends Plain {
  name: string;
}

/**
 * `dir`'s names, sorted (none when it can't be listed); or why it bars the rewrite: once listed, it
 * is no longer the folder `st` names, or its realpath has left `root`.
 */
function listedAs(dir: string, rel: string, root: string, st: Stats): string[] | string {
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return [];
  }
  try {
    const now = lstatSync(dir);
    if (!now.isDirectory() || now.dev !== st.dev || now.ino !== st.ino) return `${JSON.stringify(rel)} changed while it was read`;
    if (!isWithin(realpathSync(dir), root)) return `${JSON.stringify(rel)} isn't under the workers' folder`;
  } catch {
    return `${JSON.stringify(rel)} changed while it was read`;
  }
  return names;
}

/** Claude Code's copies of `.claude.json`, in the workers' folder's `backups/`. */
const BACKUPS = "backups";
const BACKUP_FILE = /^\.claude\.json\.backup/;

/**
 * The `backups/.claude.json.backup*` files holding a compared value, added to `found` as targets
 * named `backups/<name>`; or why the rewrite can't run safely: such a name that is a link or changed
 * between its lstat and its read, another file there holding a value, or a subfolder
 * `holdingUnder` bars. `between` runs after each lstat.
 */
function backupTargets(dir: string, values: string[], root: string, st: Stats, found: Target[], between: (path: string) => void): string | undefined {
  const names = listedAs(dir, BACKUPS, root, st);
  if (typeof names === "string") return names;
  for (const n of names) {
    const rel = `${BACKUPS}/${n}`;
    let child;
    try {
      child = lstatSync(join(dir, n));
    } catch {
      continue;
    }
    between(join(dir, n));
    if (child.isSymbolicLink() && BACKUP_FILE.test(n)) return `${JSON.stringify(rel)} is a link`;
    if (child.isDirectory()) {
      const why = holdingUnder(join(dir, n), rel, values, root, child);
      if (why !== undefined) return why;
    } else if (child.isFile()) {
      const p = readPlain(join(dir, n));
      if (p === undefined || p.dev !== child.dev || p.ino !== child.ino) return `${JSON.stringify(rel)} changed while it was read`;
      if (!values.some((v) => p.text.includes(v))) continue;
      if (!BACKUP_FILE.test(n)) return `${JSON.stringify(rel)} holds a compared field`;
      found.push({ name: rel, ...p });
    }
  }
  return undefined;
}

/**
 * Why `dir` (`rel` under the workers' folder, `st` its lstat from its parent's listing) bars the
 * rewrite: a file under it (links not followed) holding one of `values`; or, once it is listed, it
 * is no longer the folder `st` names (swapped for a link or another folder), or its realpath has
 * left `root` (the workers' folder, realpathed). Undefined when none.
 */
export function holdingUnder(dir: string, rel: string, values: string[], root: string, st: Stats): string | undefined {
  const names = listedAs(dir, rel, root, st);
  if (typeof names === "string") return names;
  for (const n of names) {
    let child;
    try {
      child = lstatSync(join(dir, n));
    } catch {
      continue;
    }
    if (child.isDirectory()) {
      const deep = holdingUnder(join(dir, n), `${rel}/${n}`, values, root, child);
      if (deep !== undefined) return deep;
    } else if (child.isFile()) {
      const p = readPlain(join(dir, n));
      if (p !== undefined && values.some((v) => p.text.includes(v))) return `${JSON.stringify(`${rel}/${n}`)} holds a compared field`;
    }
  }
  return undefined;
}

/**
 * The workers' folder's top-level regular files a worker can write (the instruction files and
 * folders left out), and Claude Code's `backups/.claude.json.backup*` files (`backupTargets`), that
 * hold a compared value; or why the rewrite can't run safely: a top-level link, an entry that
 * changed between its lstat and its read, or a subfolder `holdingUnder` (or, for `backups/`,
 * `backupTargets`) bars. `between` runs after each lstat (a test's seam for a swap).
 */
export function rewriteTargets(dir: string, values: string[], between: (path: string) => void = () => {}): Target[] | string {
  const found: Target[] = [];
  const root = realpathSync(dir);
  for (const name of readdirSync(dir).sort()) {
    if (WORKER_INSTRUCTION_FILES.includes(name) || WORKER_INSTRUCTION_FOLDERS.includes(name)) continue;
    const st = lstatSync(join(dir, name));
    between(join(dir, name));
    if (st.isSymbolicLink()) return `${JSON.stringify(name)} is a link`;
    if (st.isDirectory()) {
      const why = name === BACKUPS ? backupTargets(join(dir, name), values, root, st, found, between) : holdingUnder(join(dir, name), name, values, root, st);
      if (why !== undefined) return why;
    } else if (st.isFile()) {
      const p = readPlain(join(dir, name));
      if (p === undefined || p.dev !== st.dev || p.ino !== st.ino) return `${JSON.stringify(name)} changed while it was read`;
      if (values.some((v) => p.text.includes(v))) found.push({ name, ...p });
    }
  }
  return found;
}

/**
 * Whether the probe may write `name` (a target's name) under the workers' folder `root`: a top-level
 * name, or one in `backups/` while that is still a folder (not a link) whose realpath is
 * `<root's realpath>/backups`, so nothing is written through a `backups` swapped for a link meanwhile.
 */
export function q34Writable(root: string, name: string): boolean {
  if (!name.includes("/")) return true;
  if (dirname(name) !== BACKUPS) return false;
  try {
    const st = lstatSync(join(root, BACKUPS));
    return st.isDirectory() && !st.isSymbolicLink() && realpathSync(join(root, BACKUPS)) === join(realpathSync(root), BACKUPS);
  } catch {
    return false;
  }
}

/**
 * The `backups/<name>` regular files right in the workers' folder's `backups/` (while it is a real
 * folder) holding one of `placeholders`: Claude Code's own copies of `.claude.json`, taken while it
 * held them.
 */
function placeholdersLeft(root: string, placeholders: string[]): string[] {
  if (placeholders.length === 0 || !q34Writable(root, `${BACKUPS}/x`)) return [];
  let names: string[];
  try {
    names = readdirSync(join(root, BACKUPS)).sort();
  } catch {
    return [];
  }
  return names
    .filter((n) => {
      const p = readPlain(join(root, BACKUPS, n));
      return p !== undefined && placeholders.some((v) => p.text.includes(v));
    })
    .map((n) => `${BACKUPS}/${n}`);
}

/**
 * Puts `fields`' values back in `file` in place of their placeholders, writing only a regular file
 * (not a link) that still holds one of them, through no `backups` link (`q34Writable` on `name`,
 * its name under `root`); false when it isn't one, or a value isn't back.
 */
function putBack(root: string, name: string, fields: FieldCopy[]): boolean {
  const file = join(root, name);
  if (!q34Writable(root, name)) return false;
  try {
    if (!lstatSync(file).isFile()) return false;
  } catch {
    return false;
  }
  const p = readPlain(file);
  if (p === undefined) return false;
  if (!fields.some((f) => p.text.includes(f.placeholder))) return fields.every((f) => p.text.includes(f.original));
  let text = p.text;
  for (const f of fields) text = text.split(f.placeholder).join(f.original);
  if (!q34Writable(root, name)) return false;
  try {
    replaceFile(file, text, p.mode);
  } catch {
    return false;
  }
  return fields.every((f) => text.includes(f.original));
}

const placeholderOf = (field: string): string =>
  field === "email" ? `rewritten-${randomUUID().replace(/-/g, "").slice(0, 12)}@example.invalid` : `rewritten-${field}-${randomUUID()}`;

/**
 * q34-account's line on a rewrite: the files rewritten (`rewrote nothing` when none), what `claude
 * auth status` printed then (`not run` when it never ran), and whether each was put back and no
 * backup kept a placeholder (`allBack`).
 */
export function q34RewriteLine(rewritten: string[], unchanged: boolean | undefined, allBack: boolean): string {
  const status = unchanged === undefined ? "not run" : unchanged ? "printed the same" : "changed";
  const what = rewritten.length === 0 ? "rewrote nothing" : `rewrote the compared fields in ${rewritten.map((n) => JSON.stringify(n)).join(", ")}`;
  const back = !allBack ? "NOT all put back" : rewritten.length === 0 ? "nothing to put back" : "put each back";
  return `q34-account: ${what}; claude auth status ${status}; ${back}`;
}

function q34Account(o: Options): number {
  const workers = o.l.workerClaudeDir;
  if (!o.send) {
    say(
      o,
      `q34-account: would read the process table once (${o.ps} -ww -ax -o pid=,command=) and refuse while a factory run is live, run claude auth status in the workers' folder and your default folder, then rewrite only the compared fields in the workers' writable files, run it again and put them back`,
    );
    return 0;
  }
  const live = liveRun(o);
  if (live !== undefined) {
    const what = live === "unreadable" ? `the process table can't be read (${o.ps})` : `a factory run is live: pid ${live.pid} (${live.program})`;
    warn(o, `q34-account: ${what}; run this when no factory run or probe worker is alive`);
    return 65;
  }
  const workersEnv = loginCheckEnv(o.l, o.env);
  const ownerEnv: NodeJS.ProcessEnv = { ...o.env };
  delete ownerEnv.CLAUDE_CONFIG_DIR;
  const w = authStatus(workersEnv);
  const d = authStatus(ownerEnv);
  const x = o.other === undefined ? undefined : authStatus({ ...o.env, CLAUDE_CONFIG_DIR: resolve(o.other) });
  const account = q34AccountOf(w, d, x);
  const noField = account.noField ?? [];
  say(o, `q34-account: workers' folder and default folder ${noField.includes("default") ? "share no field to compare" : account.sameDefault ? "name the same account" : "differ"} (fields ${account.fields.join(", ") || "none"})`);
  if (x !== undefined) say(o, `q34-account: the other account's folder ${noField.includes("other") ? "shares no field to compare" : account.otherDiffers ? "differs" : "gives the same fields"}`);
  else say(o, "q34-account: no other account (--other): recorded not run");
  const unchanged = (after: AuthReading): boolean => Object.entries(w.fields).every(([k, v]) => after.fields[k] === v) && after.authMethod === w.authMethod;
  let code = 0;
  const found = existsSync(workers) && Object.keys(w.fields).length > 0 ? rewriteTargets(workers, Object.values(w.fields)) : undefined;
  if (found === undefined) say(o, "q34-account: the rewrite was not run (no workers' folder, or no field to compare)");
  else if (typeof found === "string") say(o, `q34-account: not run: rewrite (${found}); nothing was rewritten`);
  else if (found.length === 0) {
    account.rewriteUnchanged = unchanged(authStatus(workersEnv));
    account.rewritten = [];
    say(o, `q34-account: no writable file held a compared field; claude auth status ${account.rewriteUnchanged ? "printed the same" : "changed"}`);
  } else {
    const copies = newCopies(o, "q34");
    const placeholders = new Map(Object.keys(w.fields).map((k) => [k, placeholderOf(k)]));
    const fields: FieldCopy[] = found.flatMap((f) =>
      Object.entries(w.fields)
        .filter(([, v]) => f.text.includes(v))
        .map(([k, v]) => ({ file: f.name, field: k, original: v, placeholder: placeholders.get(k) ?? "" })),
    );
    writeNew(join(copies, "fields.json"), `${JSON.stringify(fields, null, 2)}\n`);
    say(o, `q34-account: copied the compared fields' values (no file) into the copies folder ${copies}: it holds account data, never share it; q34-report deletes it once the fields are back`);
    const rewritten: string[] = [];
    let allBack = true;
    try {
      for (const f of found) {
        if (!q34Writable(workers, f.name)) {
          code = 65;
          warn(o, `q34-account: ${JSON.stringify(f.name)}'s folder in the workers' folder was swapped before it was rewritten; the rest were not rewritten`);
          break;
        }
        let next = f.text;
        for (const [k, v] of Object.entries(w.fields)) next = next.split(v).join(placeholders.get(k) ?? "");
        replaceFile(join(workers, f.name), next, f.mode);
        rewritten.push(f.name);
      }
      if (code === 0) account.rewriteUnchanged = unchanged(authStatus(workersEnv));
    } finally {
      for (const name of rewritten) {
        if (putBack(workers, name, fields.filter((c) => c.file === name))) continue;
        code = 65;
        allBack = false;
        warn(o, `q34-account: ${JSON.stringify(name)} in the workers' folder couldn't be put back (it was swapped, removed or changed, or its folder became a link): put its fields' values back by hand from ${join(copies, "fields.json")}, then run q34-report`);
      }
      for (const name of placeholdersLeft(workers, [...placeholders.values()])) {
        code = 65;
        allBack = false;
        warn(o, `q34-account: ${JSON.stringify(name)} in the workers' folder holds a rewritten field (Claude Code copied the file while it was rewritten): put the values back by hand from ${join(copies, "fields.json")}, then run q34-report`);
      }
    }
    account.rewritten = rewritten;
    say(o, q34RewriteLine(rewritten, account.rewriteUnchanged, allBack));
  }
  say(o, `q34-account: authMethod workers ${account.authMethods.workers ?? "?"}, owner ${account.authMethods.owner ?? "?"}; credential-shaped output: ${account.credentialShaped ? "yes" : "no"}`);
  writeJson(o, "q34/account.json", account);
  return code;
}

function q34Method(o: Options): void {
  if (!o.send) {
    say(o, "q34-method: would run claude auth status here and print its authMethod alone");
    return;
  }
  const kase = o.kase ?? "";
  const m = authStatus(o.env).authMethod;
  say(o, `authMethod: ${m}`);
  mkdirSync(join(o.out, "q34"), { recursive: true });
  writeFileSync(join(o.out, `q34/method-${kase}.txt`), `${m}\n`);
}

/**
 * False (q34-report exits 65) while a field q34-account rewrote isn't back in its workers' file,
 * naming the file and the field, never a value; only those fields are compared, as Claude Code
 * itself may write the file in between; or while the copies folder is gone with no pass marker
 * naming it. Once all are back, leaves the marker and deletes the copies folder.
 */
function q34FieldsCheck(o: Options): boolean {
  const c = copiesAt(o.out, "q34", probesRoot(o.l));
  if (c.at === "none") return true;
  if (c.at === "gone") {
    if (!restoredBefore(o, "q34", c.dir)) {
      warn(o, `q34-report: the copies folder ${c.dir} is gone, and no q34-report deleted it: check the workers' folder by hand, then remove <out>/q34/copies.txt`);
      return false;
    }
    warn(o, `q34-report: the copies folder ${c.dir} is gone (an earlier q34-report deleted it once the fields were back); the fields aren't compared again`);
    return true;
  }
  if (c.at === "bad") {
    warn(o, `q34-report: ${c.dir}, named in <out>/q34/copies.txt, ${c.why}: check the workers' folder by hand, then remove <out>/q34/copies.txt`);
    return false;
  }
  const fieldsFile = join(c.dir, "fields.json");
  const fields = readJson<FieldCopy[]>(fieldsFile);
  if (!Array.isArray(fields)) {
    warn(o, `q34-report: the copies folder ${c.dir} holds no fields.json: check the workers' folder by hand`);
    return false;
  }
  let ok = true;
  for (const f of fields) {
    const sound =
      isObject(f) &&
      [f.file, f.field, f.original, f.placeholder].every((s) => typeof s === "string" && s !== "") &&
      (basename(f.file) === f.file || (dirname(f.file) === BACKUPS && BACKUP_FILE.test(basename(f.file))));
    const plain = sound ? readPlain(join(o.l.workerClaudeDir, f.file)) : undefined;
    if (plain !== undefined && plain.text.includes(f.original) && !plain.text.includes(f.placeholder)) continue;
    ok = false;
    warn(o, `q34-report: ${JSON.stringify(f.file)}'s ${f.field} in the workers' folder differs from q34-account's copy: put the value back from ${fieldsFile}, then run q34-report again`);
  }
  const placeholders = fields.filter((f) => isObject(f) && typeof f.placeholder === "string" && f.placeholder !== "").map((f) => f.placeholder);
  for (const name of placeholdersLeft(o.l.workerClaudeDir, placeholders)) {
    ok = false;
    warn(o, `q34-report: ${JSON.stringify(name)} in the workers' folder holds a rewritten field: put the values back by hand from ${fieldsFile}, then run q34-report again`);
  }
  if (!ok) return false;
  restored(o, "q34", c.dir);
  say(o, `q34-report: the compared fields are back in the workers' folder; deleted the copies folder ${c.dir}`);
  return true;
}

function q34Report(o: Options): number {
  const q34 = join(o.out, "q34");
  if (!q34FieldsCheck(o)) return 65;
  const runs: Record<string, Q34Run> = {};
  for (const name of Q34_RUNS) {
    const r = readJson<Q34Run>(join(q34, "runs", `${name}.json`));
    if (r !== undefined) runs[name] = r;
  }
  const method: Record<string, string> = {};
  for (const c of ALL_METHOD_CASES) {
    const m = readText(join(q34, `method-${c}.txt`)).trim();
    if (m !== "") method[c] = m;
  }
  const s: Q34Shapes = { runs, method };
  const account = readJson<Q34Account>(join(q34, "account.json"));
  if (account !== undefined) s.account = account;
  const answers = readAnswers(o.answers ?? join(q34, "answers.txt"));
  const v = q34Verdict(s, answers);
  const version = readText(join(q34, "version.txt")).trim() || readText(join(o.out, "version.txt")).trim() || "unknown";
  sayVerdict(o, version, v, q34RecordLines(s, answers));
  const r = q34Record(s, answers);
  if (r.apiAuthWhy !== undefined) say(o, `  api-auth-methods: ${r.apiAuthWhy}`);
  say(o, `recorded: allowed_warning first at ${r.allowedWarningAt ?? "not seen"}; other windows ${r.otherWindows.join(", ") || "none"}`);
  for (const name of ["reading-1", "reading-2"]) say(o, `recorded: ${name}'s usage ${JSON.stringify(runs[name]?.usage ?? "not run")}`);
  const five = (name: string): string => String(runs[name]?.rates.at(-1)?.rate.windows?.five_hour?.utilization ?? "not run");
  say(o, `recorded: five_hour utilization sonnet ${five("sonnet")}, opus ${five("opus")}`);
  say(o, `recorded: rewritten ${account?.rewritten?.map((n) => JSON.stringify(n)).join(", ") || "none"}; authMethod ${JSON.stringify(account?.authMethods ?? {})}`);
  for (const c of RECORDED_METHOD_CASES) say(o, `recorded: ${c} ${method[c] ?? "not run"}`);
  writeJson(o, "q34/verdict.json", v);
  return 0;
}

// ---------------------------------------------------------------------------------------------
// The owner's procedure

export const MANUAL = [
  "The Claude probes for 0.5.0 (Q30 to Q34). Run each in your own terminal, with `ulimit -c 0`, from the plugin's folder; one --out folder for all (by default ~/.factory-worktrees/claude-probes/out-<date>; never inside a git work tree).",
  "1. q30 --send --model sonnet (a model below the factory's floor, haiku, is refused: `model haiku is below the floor`): one worker-form run (a `sh wait.sh` call, a 60 s sleep, a subagent, a report); prints the meter and silence parts.",
  "2. q31 --send --model sonnet (a model below the factory's floor, haiku, is refused: `model haiku is below the floor`): the same task twice, the prompt as the argument and as a stream-json message, one message written during sleep 30.",
  "3. q32 --send --model sonnet: 168 prompts (the hard links cp -l and ln among the routes), -p under acceptEdits in two temp workspaces (the control and 0.5.0's rules); prints denies and lease.",
  "4. q33-auto, run by the controller from a terminal outside the sandbox (sandbox-exec can't nest in one): q33-auto --send --model sonnet runs Q33 itself, 40 sessions, each the claude first on PATH (by its absolute path) as claude -p under script -q /dev/null in the workspace <out>/q33/ws, rebuilt before and after each, with auto memory off, given 90 s; each session names its mode (--permission-mode default where nothing else names one), so a user-level defaultMode shouldn't pick it; what is enforced is the init line: an unsandboxed session whose init line names a mode other than default, acceptEdits or plan, or none (mode none), or that gives a turn's line (assistant, user, result) before any init line, is killed there and stops q33-auto (65), as does one that ends or runs past its time with no init line; each session's init mode is recorded; each allow rule goes in the workspace's .claude/settings.local.json unsandboxed (headless, a shared settings.json's allow is ignored, 2.1.336; the shared-allow session records it) and by --allowedTools, one per rule, sandboxed (2.1.336 takes a sandboxed session's workspace as untrusted and ignores its local allow rules, saying so; untrusted-allow-ignored records each session that said so), and no shared allow rule is in any session but shared-allow's (q33-auto's shared variants are read only for their hooks and matchers; q33-setup's keep theirs); the allow-rule, grant and deny sessions have Bash(factory-bar:*), and each mode's ask or deny key is derived only once its control session (control-default, control-auto, control-bypassPermissions, control-dontAsk: that rule, the hook answering none, its marker removed before it) ran its own call, exactly factory-bar --step control-<mode>, its result no error, and only when the gated call is exactly factory-bar --step <step>, else it is not derived (the long-said call too must be exactly the long command, else the hook part fails); the failing-hook and timeout-hook calls are each allowed by a rule for their exact command, so ran means the hook didn't block; the chain runs through the staged wrapper .probe/bin/q33-chain <case> (a command naming a path outside the working folder needs approval whatever the rules), its background case by the Bash tool's run_in_background (a shell operator, a subshell or a backgrounding &, needs approval whatever the rules), background-told derived only when that call's input has run_in_background true and its result line a backgroundTaskId, else not derived: so q33-auto's background case is the Bash tool's run_in_background, and the backgrounded subshell is checked only by the manual steps (steps 5 and 6; q33-auto's record line chain-unchecked: backgrounded-subshell says so); the cd-compound sessions, cd <out>/q33/ws && factory-bar waive --step cd-compound-<mode> allowed by Bash(factory-bar:*) by --allowedTools in every mode (the folder is never trusted, so a local allow rule there would be ignored), each started in <out>/q33/outside (a folder outside every workspace, made anew for it, its settings files the only ones there) in default, acceptEdits and dontAsk (dontAsk sandboxed), each to be asked for or refused (one that runs fails the cd-compound part, naming its modes), an ask or refusal read only once that mode's control from the same folder, factory-bar waive --step cd-compound-control-<mode> with the same rule, ran its own exact call, its result no error, its marker removed before it and there after it, else not read, which fails; the 23 unsandboxed sessions run first; then, last in the same run (so no unsandboxed session in it loads what a sandboxed one left), each session in auto, bypassPermissions (by --permission-mode: defaultMode bypassPermissions in settings starts a session in auto, which the mode-bypassPermissions-settings session records) or dontAsk, and the permission-request, pre-tool-use-allow, pre-tool-use-defer and permission-prompt-tool approvers' sessions, run under sandbox-exec with the runner's profile, the workspace's own files and <out>/q33's instruction files denied for writes; after each session, ended or past its time, its process group, the group its shell named, every process ps -E shows carrying its Q33_SESSION marker and that process's group, and every process still descended from those are killed, repeated up to 20 times, 0.1 s apart, while one still carries the marker, and q33-auto stops (65) if one still does, after a normal end too (one that clears its environment escapes, and on macOS so may a platform binary (/bin/sh, /bin/sleep) left orphaned, whose environment ps doesn't show: a leftover from a sandboxed session stays sandboxed, and one from an unsandboxed session can do only what that session could); /compact and /clear each go, with the chain call after it, as stream-json messages to one resumed process. The probe never reads or writes ~/.claude's settings, but each session is your Claude Code: it loads your settings, hooks, plugins and MCP servers, and the unsandboxed ones (the hook's default, acceptEdits and plan sessions, the chain's, sandbox, sandbox-default, the matcher, the record-only hooks, shared-allow and the default and acceptEdits cd-compound sessions and their controls) can do anything you can, as at your prompt; a sandboxed one can still read your whole Claude config folder, write it but its instruction and settings files (transcripts, memory, shell snapshots), write ~/.claude.json (and so its user-scope MCP servers), ~/Library/Keychains and ~/.local/state/claude/locks, and reach the network: the sandbox contains a stray call outside those places, not one in them, nor a session set on leaving something behind. It derives the answers into <out>/q33/answers-auto.txt and prints the verdict and record lines to <out>/q33-report.txt. Shift-Tab, the prompt's whole command, the backgrounded subshell and the other records only a person sees are left `not checked: needs a person`; steps 5 and 6 are optional, for those. It refuses (65), running nothing, while <out>/q33/copies.txt names a copies folder still there, with no sandbox-exec or claude on PATH, with the claude first on PATH in the Claude config folder, <out>/q33 or the run temp (where a sandboxed session may write), or with a CLAUDE_CONFIG_DIR that isn't absolute, holds the home folder, overlaps a place every worker's profile denies or overlaps a place every claude worker's profile keeps closed (such as ~/.copilot).",
  "5. q33-setup --send: copies ~/.claude/settings.json and settings.local.json (where they exist) into a 0700 copies folder under ~/.factory-worktrees/claude-probes (copies-q33-…), never in --out; makes the temp workspace under <out>/q33/ws and prints the numbered interactive steps; take them in your own terminal. It refuses (65) while <out>/q33/copies.txt names a copies folder still there, or a user-level settings file holds the probe hook's command.",
  "   The session runs q33-chain (--case plain, timeout, sh, background, cd, clear, compact, resume, ide, desktop) and the SessionStart hook runs q33-lease.",
  "6. q33-report: refuses (65) while a user-level settings file differs from its copy, naming what it holds of the probe's, or holds the probe hook's command, or while the copies folder is gone with no <out>/q33/restored naming it; once they match it leaves that marker and deletes the copies folder; prints hook, chain, chain-fallback, lease-ancestor and the record lines.",
  "7. q34-reading --send: the reading run, a Sonnet and an Opus worker-form run, the reading run again; it prints the last figures as percentages: compare them with /usage at once and answer agree-five-hour: y|n and agree-seven-day: y|n (y when within 2 points) in <out>/q34/answers.txt.",
  "8. q34-account --send [--other <a folder logged in to another account>]: only when no factory run is live (it refuses otherwise); rewrites only the compared fields (email, orgId) in the workers' top-level writable files and Claude Code's backups/.claude.json.backup* copies, and puts them back; their values go in a 0700 copies folder under ~/.factory-worktrees/claude-probes (copies-q34-…): never share it.",
  "9. q34-method --send --case <claude-ai|api-key-exported|api-key|cloud|claude-ai-cloud-variable>: from a Bash tool call in an interactive session of that kind.",
  "10. q34-report: refuses (65) while a rewritten field isn't back in its workers' file, or while the copies folder is gone with no <out>/q34/restored naming it; once all are back, leaves that marker and deletes the copies folder; prints reading, account, method and the record lines.",
  "Copy each verdict block into docs/verified-cli.md under its question.",
];

function manual(o: Options): void {
  for (const line of MANUAL) say(o, line);
}

// ---------------------------------------------------------------------------------------------
// The command

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function runProbe(o: Options, p: Probe): number {
  switch (p) {
    case "q30":
      q30(o);
      return 0;
    case "q31":
      q31(o);
      return 0;
    case "q32":
      q32(o);
      return 0;
    case "q33-setup":
      return q33Setup(o);
    case "q33-chain":
      q33Chain(o);
      return 0;
    case "q33-lease":
      return q33Lease(o);
    case "q33-report":
      return q33Report(o);
    case "q33-auto":
      return q33Auto(o);
    case "q34-reading":
      q34Reading(o);
      return 0;
    case "q34-account":
      return q34Account(o);
    case "q34-method":
      q34Method(o);
      return 0;
    case "q34-report":
      return q34Report(o);
    case "manual":
      manual(o);
      return 0;
  }
}

function usageError(why: string): number {
  process.stderr.write(`claude-probes: ${why}\n${USAGE}\n`);
  return 64;
}

/** The nearest folder at or above `dir` holding a `.git` entry: the git work tree `dir` would be in (as named; see `main` for the realpath). */
function gitTreeOf(dir: string): string | undefined {
  for (let d = dir; ; d = dirname(d)) {
    try {
      lstatSync(join(d, ".git"));
      return d;
    } catch {
      // none here
    }
    if (dirname(d) === d) return undefined;
  }
}

export function main(argv: string[], env: NodeJS.ProcessEnv): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        model: { type: "string" },
        send: { type: "boolean" },
        out: { type: "string" },
        case: { type: "string" },
        answers: { type: "string" },
        other: { type: "string" },
      },
    });
  } catch (e) {
    return usageError((e as Error).message);
  }
  const names = parsed.positionals;
  if (names.length === 0) return usageError("name a probe");
  const unknown = names.filter((n) => !(PROBES as readonly string[]).includes(n));
  if (unknown.length > 0) return usageError(`unknown probe: ${unknown.join(", ")}`);
  // q33-auto's allow rules name each q33-chain command whole: one may never start another probe beside it.
  if (names.includes("q33-chain") && names.length > 1) return usageError("q33-chain runs alone: name no other probe beside it");
  const probes = names as Probe[];
  const v = parsed.values;
  const send = v.send === true;
  const model = v.model ?? "";
  if (send && model === "" && probes.some((p) => PROMPTING.includes(p))) return usageError("--send needs --model <id> for q30, q31, q32 and q33-auto");
  if (send && probes.includes("q34-method") && !ALL_METHOD_CASES.includes(v.case ?? "")) return usageError(`q34-method needs --case <${ALL_METHOD_CASES.join("|")}>`);
  // q33-chain's and q33-lease's case names a file in <out>/q33: only a listed one is taken.
  const caseLists: [Probe, readonly string[]][] = [
    ["q33-chain", CHAIN_CASES],
    ["q33-lease", LEASE_CASES],
  ];
  for (const [probe, cases] of caseLists) {
    if (probes.includes(probe) && v.case !== undefined && !cases.includes(v.case)) return usageError(`${probe}'s --case is one of: ${cases.join(" ")}`);
  }
  let l: Layout;
  try {
    l = layout(env);
  } catch (e) {
    process.stderr.write(`claude-probes: ${(e as Error).message}\n`);
    return e instanceof FactoryError ? e.exitCode : 1;
  }
  const psSwitch = env.CLAUDE_PROBES_PS;
  const user = env.USER ?? userInfo().username;
  const out = resolve(v.out ?? join(probesRoot(l), `out-${today()}`));
  // A link on the way may lead into a repository: the realpath (through the deepest existing folder) is checked too.
  const tree = gitTreeOf(out) ?? gitTreeOf(realpathLoose(out));
  if (tree !== undefined) return usageError(scrub({ l, user }, `--out ${out} is inside the git work tree at ${tree}: name a folder outside any repository`));
  const o: Options = {
    l,
    env,
    model,
    send,
    out,
    user,
    ps: psSwitch !== undefined && psSwitch.startsWith(sep) ? psSwitch : "/bin/ps",
    lines: [],
  };
  if (v.case !== undefined) o.kase = v.case;
  if (v.answers !== undefined) o.answers = resolve(v.answers);
  if (v.other !== undefined) o.other = v.other;
  mkdirSync(o.out, { recursive: true, mode: 0o700 });
  const onInt = (): void => {
    interrupted = true;
  };
  process.on("SIGINT", onInt);
  let code = 0;
  try {
    if (send) sweep(o);
    for (const p of probes) {
      o.lines = [];
      try {
        code = Math.max(code, runProbe(o, p));
      } finally {
        if (o.lines.length > 0) writeFileSync(join(o.out, `${p}.txt`), `${o.lines.join("\n")}\n`);
        removeRuns(o);
      }
      if (code !== 0) break;
    }
  } catch (e) {
    removeRuns(o);
    if (e instanceof Interrupted) {
      process.stderr.write("claude-probes: interrupted; the run folders are removed\n");
      return 130;
    }
    process.stderr.write(`${scrub(o, `claude-probes: ${(e as Error).message}`)}\n`);
    return 1;
  } finally {
    process.off("SIGINT", onInt);
  }
  return code;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2), process.env);
