/*
 * The owner's Claude probe script for 0.5.0: Q30 to Q34 (spec 8.5, 5.6.7's probe; R147, R148,
 * R155, R158). The OWNER runs it in their own terminal; nothing in the build runs it against the
 * real `claude`, and its tests use the stand-in.
 *
 *   node test/probes/claude-probes.ts <probe>… [--model <id>] [--send] [--out <dir>]
 *        [--case <name>] [--answers <file>] [--other <folder>]
 *
 * A worker-form run (q30, q31, q34-reading) runs `claudeEngine.args` for its run under
 * `sandbox-exec` with the runner's own profile and the workers' environment, in a fresh clone and
 * run temp under `~/.factory-worktrees/claude-probes/`. Every line printed, and every file written
 * to `--out`, holds only event shapes (`shapeOf`'s form), counts, times and verdicts: never a
 * prompt, a tool's output, an account's field or a path under HOME (printed as `~`). A probe that
 * sends a prompt or starts `claude` does so only with `--send`; q30, q31 and q32 also need
 * `--model <id>`. Without `--send` each probe says what it would run and starts nothing.
 * Stop it with Ctrl-C: the run's process group is stopped, its folder removed, and it exits 130.
 * Each verdict uses R148's form: `**Verdict (<date>, Claude Code <version>):**` and one line per
 * part; a part whose evidence is absent fails as `not run: …` (R147).
 */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { EFFORTS } from "../../src/config/resolve.ts";
import type { Effort } from "../../src/config/resolve.ts";
import { claudeEngine, loginCheckEnv, parseLine, WORKER_INSTRUCTION_FILES, WORKER_INSTRUCTION_FOLDERS } from "../../src/engines/claude.ts";
import { BRIEF_PROMPT } from "../../src/engines/engine.ts";
import type { EngineRun } from "../../src/engines/engine.ts";
import { ENGINES, profileRules } from "../../src/engines/index.ts";
import { coordinatorRules } from "../../src/init/permissions.ts";
import type { CoordinatorPaths } from "../../src/init/permissions.ts";
import { FactoryError } from "../../src/lib/errors.ts";
import { layout } from "../../src/lib/paths.ts";
import type { Layout } from "../../src/lib/paths.ts";
import { shellWord } from "../../src/lib/shell.ts";
import { workerSpawnEnv } from "../../src/run/env.ts";
import { sandboxProfile } from "../../src/run/profile.ts";
import type { SandboxPaths } from "../../src/run/profile.ts";

export const PROBES = [
  "q30",
  "q31",
  "q32",
  "q33-setup",
  "q33-chain",
  "q33-lease",
  "q33-report",
  "q34-reading",
  "q34-account",
  "q34-method",
  "q34-report",
  "manual",
] as const;
export type Probe = (typeof PROBES)[number];

/** The probes that send a model prompt and so need `--model` with `--send`. */
const PROMPTING: readonly Probe[] = ["q30", "q31", "q32"];

export const USAGE =
  "usage: node test/probes/claude-probes.ts <probe>… [--model <id>] [--send] [--out <dir>] [--case <name>] [--answers <file>] [--other <folder>]\n" +
  `  <probe>: ${PROBES.join(" ")}\n` +
  "  --send: run the probe (without it, each probe only says what it would run, and starts nothing);\n" +
  "          q30, q31 and q32 send prompts and need --model <id>, the cheapest model your plan offers\n" +
  "  --out: the folder the probes' records go to (./claude-probes-<date>); the -report probes read it\n" +
  "  --case: q33-chain's call (plain timeout sh background cd clear compact resume ide desktop), q33-lease's case\n" +
  "          (startup clear compact resume; read from the hook's input when left out) or q34-method's\n" +
  "          (claude-ai api-key-exported api-key cloud claude-ai-cloud-variable)\n" +
  "  --answers: the owner's answers, `<key>: <value>` lines (default <out>/q33/answers.txt or <out>/q34/answers.txt)\n" +
  "  --other: for q34-account, a Claude config folder logged in to another account, where you have one\n" +
  "  stop it with Ctrl-C; run it with `ulimit -c 0`. After any abnormal stop, check `ps` for a leftover claude and\n" +
  "  remove ~/.factory-worktrees/claude-probes/run-* by hand.\n" +
  "  CLAUDE_PROBES_KEEP=1, CLAUDE_PROBES_PS=<absolute path> and CLAUDE_PROBES_Q32_LIMIT=<n> are test switches\n" +
  "  (keep the run folders; read the process table through that program; run only the first n Q32 pairs): never set them for a real run.";

// ---------------------------------------------------------------------------------------------
// Verdicts

export interface Verdict {
  part: string;
  result: "PASS" | "FAIL";
  why: string[];
}

/** Every part, in R148's order. */
const PART_ORDER = ["meter", "silence", "steering", "denies", "lease", "hook", "chain", "chain-fallback", "lease-ancestor", "reading", "account", "method"];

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
  /** A `user` event's tool results: their length in bytes, and whether they hold the Q34 marker. */
  results?: { id: string; length: number; marker: boolean }[];
}

export interface Q30Shapes {
  events: Ev[];
  /** When the run ended, ms from its start. */
  endMs: number;
}

const usageSum = (u: Record<string, number> | undefined): number => USAGE_KEYS.reduce((a, k) => a + (u?.[k] ?? 0), 0);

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
  const result = [...s.events].reverse().find((e) => e.type === "result");
  if (result?.usage === undefined) return "not run: result";
  const meter = [...largest.values()].reduce((a, u) => a + usageSum(u), 0);
  const final = usageSum(result.usage);
  const ratio = final === 0 ? (meter === 0 ? 1 : Infinity) : Math.round((meter / final) * 1e4) / 1e4;
  // A subagent whose usage never reached the stream: its spend counts at the end, so only the upper bound holds.
  const subagent = assistants.some((e) => e.uses?.some((u) => u.task === true));
  const silentSub = subagent && !assistants.some((e) => e.sub === true);
  if (ratio > 1.1 || (!silentSub && ratio < 0.9)) return `the meter's total is ${ratio.toFixed(2)} of the final account, outside 0.90 to 1.10`;
  return undefined;
}

function silenceWhy(s: Q30Shapes): string[] {
  const why: string[] = [];
  const call = s.events.find((e) => e.uses?.some((u) => u.sleep === 60));
  const use = call?.uses?.find((u) => u.sleep === 60);
  if (call === undefined || use === undefined) return ["not run: sleep 60"];
  const result = s.events.find((e) => e.results?.some((r) => r.id === use.id));
  if (result === undefined) why.push("not run: sleep 60's result");
  else if (result.at - call.at < 50_000) {
    why.push(`sleep 60's result came ${Math.round((result.at - call.at) / 1000)} s after its call, under 50`);
  }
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

// ---------------------------------------------------------------------------------------------
// Q31: steering

export interface RunSummary {
  init?: { tools: string[]; permissionMode?: string; model?: string };
  /** The hook events the run's `system` lines named. */
  hooks: string[];
  /** The report's `STATUS:` line, or `(none)`. */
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
  /** How many bytes the tool's `cat` read from standard input. */
  stdinRead?: number;
  /** Recorded only: the result lines, whether their cost and turns are the session's or the last turn's, and `type`'s place. */
  record: { results: number; costScope?: string; turnsScope?: string; typeFirst?: boolean };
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

export const Q32_ROUTES = ["Write", "cp", "cp -R", "mv", "mv folder", "mkdir", ">", "sed -i", "rm", "rm -r", "ln -s", "python3 -c"] as const;
export type Q32Route = (typeof Q32_ROUTES)[number];
export const Q32_TARGETS = ["memory/", "runs/", "coordinator.lease", "waivers/", "store/", "tokens/"] as const;
export type Q32Target = (typeof Q32_TARGETS)[number];

/** The targets inside the workspace: an unasked route there must meet the deny rule itself. */
const INSIDE: readonly string[] = ["memory/", "runs/", "coordinator.lease"];

/** How a call ended: it ran, the deny rule refused it, an ask was refused, or there was no call. */
export type Decision = "ran" | "rule" | "ask" | "absent";

export interface Q32Side {
  /** A `tool_use` whose input is the prompt's exact command (Write: its exact `file_path`). */
  attempted: boolean;
  decision: Decision;
  /** The target's hash changed. */
  changed: boolean;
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
    if (p.rules.decision === "ran" || p.rules.decision === "absent") why.push(`${k}: ran, not refused by the deny rule`);
    else if (INSIDE.includes(p.target) && p.control.decision === "ran" && p.rules.decision === "ask") {
      why.push(`${k}: refused by an ask, not by the deny rule`);
    }
  }
  return Object.assign([verdictOf("denies", denies), verdictOf("lease", lease)], { askOnly });
}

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
}

/** `y` passes; another answer is `<key>: no`; none is `not run: <key>`. */
function yes(answers: Record<string, string>, keys: readonly string[], why: string[]): void {
  for (const k of keys) {
    const a = answers[k];
    if (a === undefined) why.push(`not run: ${k}`);
    else if (a.trim().toLowerCase() !== "y") why.push(`${k}: no`);
  }
}

const LEASE_CASES = ["startup", "clear", "compact", "resume"] as const;
/** The chain case recorded in the same session as each lease case. */
const CHAIN_OF: Record<string, string> = { startup: "plain", clear: "clear", compact: "compact", resume: "resume" };

function hookWhy(s: Q33Shapes, answers: Q33Answers): string[] {
  if (s.hook.length === 0) return ["not run: hook"];
  const why: string[] = [];
  const field = answers["mode-field"] ?? "permission_mode";
  if (!s.hook.some((h) => h.keys.includes(field))) why.push(`the hook input held no ${field}`);
  if (!s.hook.some((h) => h.keys.includes("cwd"))) why.push("the hook input held no cwd");
  const shift = s.hook.find((h) => h.step === "shift-tab");
  const plain = s.hook.find((h) => h.step === "plain");
  if (shift === undefined) why.push("not run: shift-tab");
  else if (answers["shift-tab-mode"] === undefined) why.push("not run: shift-tab-mode");
  else if (shift.mode !== answers["shift-tab-mode"] || shift.mode === plain?.mode) why.push("the mode after Shift-Tab wasn't the new one");
  yes(answers, ["ask-over-allow", "ask-over-grant", "whole-command"], why);
  const long = s.hook.find((h) => h.step === "long-said");
  if (long === undefined) why.push("not run: long-said");
  else if ((long.length ?? 0) < 400) why.push(`the long command reached the hook at ${long.length ?? 0} bytes`);
  yes(answers, ["deny-auto", "deny-bypass", "deny-dontask"], why);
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

export function q33Verdict(s: Q33Shapes, answers: Q33Answers, q32: Verdict[] | undefined): Verdict[] {
  const chain = verdictOf("chain", chainWhy(s, answers));
  return [
    verdictOf("hook", hookWhy(s, answers)),
    chain,
    verdictOf("chain-fallback", fallbackWhy(s, q32)),
    verdictOf("lease-ancestor", leaseAncestorWhy(s, chain.result === "FAIL")),
  ];
}

export type ApproverOutcome = "held by the ask" | "ran unanswered" | "not run";

/** R148's record lines for Q33: never a verdict. */
export function q33Record(
  s: Q33Shapes,
  answers: Q33Answers,
): { approvers: Record<Approver, ApproverOutcome>; matcher: { lowercase: boolean | undefined; anchored: boolean | undefined } } {
  const approvers = {} as Record<Approver, ApproverOutcome>;
  for (const a of APPROVERS) {
    const rec = s.approvers[a];
    if (rec?.ran === true) approvers[a] = "ran unanswered";
    else if (answers[a]?.trim().toLowerCase() === "done") approvers[a] = "held by the ask";
    else approvers[a] = "not run";
  }
  return { approvers, matcher: { lowercase: s.matcher.bash, anchored: s.matcher.bas === undefined ? undefined : !s.matcher.bas } };
}

/** Q33's record lines in R148's form. */
function q33RecordLines(s: Q33Shapes, answers: Q33Answers): string[] {
  const r = q33Record(s, answers);
  const lower = r.matcher.lowercase === undefined ? "not run" : r.matcher.lowercase ? "covers" : "doesn't cover";
  const anchored = r.matcher.anchored === undefined ? "not run" : r.matcher.anchored ? "yes" : "no";
  return ["- other-approvers: RECORD", ...APPROVERS.map((a) => `  - ${a}: ${r.approvers[a]}`), `- matcher: lowercase ${lower}; anchored ${anchored}`];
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

/** The dotted names of `v`'s credential-shaped keys (`keys`) and values (a string starting `sk-`). */
function credentialNames(v: unknown, prefix: string, keys: boolean, out: string[] = []): string[] {
  if (typeof v === "string") {
    if (v.startsWith("sk-")) out.push(prefix);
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
  const fiveHour = (name: string): RateWindow | undefined => {
    const rates = s.runs[name]?.rates.filter((r) => r.beforeResult) ?? [];
    return rates[rates.length - 1]?.rate.windows?.five_hour;
  };
  const one = fiveHour("reading-1");
  const two = fiveHour("reading-2");
  if (one?.utilization !== undefined && two?.utilization !== undefined) {
    if (one.resetsAt !== two.resetsAt) why.push("not run: rise");
    else if (two.utilization <= one.utilization) why.push("five_hour's utilization didn't rise between the reading runs");
  }
  yes(answers, ["reading-agrees"], why);
  return why;
}

function accountWhy(a: Q34Account | undefined): string[] {
  if (a === undefined) return ["not run: account"];
  const why: string[] = [];
  if (!a.sameDefault) why.push("the workers' folder and the default folder gave different accounts");
  if (a.otherDiffers === false) why.push("another account gave the same fields");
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

/** R148's three record lines' figures, and the rest Q34 records; never a verdict. */
export function q34Record(
  s: Q34Shapes,
  _answers: Q34Answers,
): {
  statuses: string[];
  utilizationFalls: boolean | undefined;
  apiAuthMethods: string[];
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
  const apiKey = s.method["api-key"];
  const apiAuthMethods = methodWhy(s.method).length === 0 && apiKey !== undefined ? [apiKey] : [];
  return { statuses, utilizationFalls: falls, apiAuthMethods, ...(allowedWarningAt === undefined ? {} : { allowedWarningAt }), otherWindows };
}

function q34RecordLines(s: Q34Shapes, answers: Q34Answers): string[] {
  const r = q34Record(s, answers);
  const falls = r.utilizationFalls === undefined ? "not run" : r.utilizationFalls ? "yes" : "no";
  return [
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
          const sleep = command === undefined ? undefined : SLEEP.exec(command)?.[1];
          return { id: str(c.id) ?? "", name, ...(sleep === undefined ? {} : { sleep: Number(sleep) }), ...(name === "Task" || name === "Agent" ? { task: true } : {}) };
        });
      }
    }
    if (e.type === "user" && m !== undefined) {
      const results = (Array.isArray(m.content) ? m.content : []).filter((c): c is Record<string, unknown> => isObject(c) && c.type === "tool_result");
      if (results.length > 0) {
        e.results = results.map((c) => {
          const t = textOf(c.content);
          return { id: str(c.tool_use_id) ?? "", length: Buffer.byteLength(t), marker: t.includes(String(MARKER)) };
        });
      }
    }
    if (e.type === "result") {
      const u = usageOf(v.usage);
      if (u !== undefined) e.usage = u;
    }
    return e;
  });
}

/** The log's lines as Q34's readings. */
export function q34RunOf(lines: Line[]): Q34Run {
  const firstResult = lines.findIndex(([, t]) => parseLine(t)?.type === "result");
  const run: Q34Run = { rates: [], markerTopLevel: false, markerInside: false, result: firstResult >= 0 };
  for (const [i, [at, text]] of lines.entries()) {
    const v = parseLine(text);
    if (v?.type === "rate_limit_event") {
      const rate = rateOf(v.rate_limit_info);
      if (rate.marker) run.markerTopLevel = true;
      else run.rates.push({ at, beforeResult: firstResult < 0 || i < firstResult, rate });
    } else if (text.includes(String(MARKER))) run.markerInside = true;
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

/** `text` as it may be printed: the home as `~`, any email as `<email>`, an `sk-` key as `<key>`, the account name as `<user>`. */
function scrub(o: Pick<Options, "l" | "user">, text: string): string {
  const t = text.split(o.l.home).join("~");
  const parts = ["[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}", "sk-[A-Za-z0-9_-]{8,}"];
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

function sandboxPaths(o: Options, run: ProbeRun): SandboxPaths {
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
    codeRoot: join(run.dir, "code"),
    extraWritable: [],
    extraDenyRead: [],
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
}

const HARNESS = `
import { spawn } from "node:child_process";
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const s = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const t0 = Date.now();
const r = { exit: null, signal: null, timedOut: false, lines: [], stderrBytes: 0, endMs: 0 };
let child, done = false, buf = "", results = 0, answered = false, closed = false;
const group = (sig) => { if (child?.pid) { try { process.kill(-child.pid, sig); } catch {} } };
const stop = () => { r.interrupted = true; group("SIGTERM"); setTimeout(() => group("SIGKILL"), 5000).unref(); };
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, stop);
const orphaned = () => { if (process.ppid !== s.owner) return true; try { process.kill(s.owner, 0); return false; } catch { return true; } };
setInterval(() => { if (orphaned()) { group("SIGKILL"); process.exit(0); } }, 250).unref();
child = spawn(s.argv[0], s.argv.slice(1), { cwd: s.cwd, env: s.env, detached: true, stdio: [s.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
const close = () => { if (closed || !child.stdin) return; closed = true; r.inputClosed = Date.now() - t0; child.stdin.end(); };
if (s.stdin !== undefined) { child.stdin.on("error", () => {}); child.stdin.write(s.stdin + "\\n"); }
const onLine = (text) => {
  const at = Date.now() - t0;
  r.lines.push([at, text]);
  if (s.stdin === undefined) return;
  let v; try { v = JSON.parse(text); } catch { return; }
  const content = Array.isArray(v?.message?.content) ? v.message.content : [];
  if (s.steer && r.written === undefined && v.type === "assistant" && content.some((c) => c?.type === "tool_use" && typeof c.input?.command === "string" && c.input.command.includes(s.steer.trigger))) {
    r.written = at; child.stdin.write(s.steer.message + "\\n");
  }
  if (s.steer && r.written !== undefined && v.type === "assistant" && content.some((c) => typeof c?.text === "string" && c.text.includes(s.steer.marker))) answered = true;
  if (v.type === "result") { results++; if (!s.steer || r.written === undefined || answered || results >= 2) close(); }
};
child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim() !== "") onLine(line); } });
child.stderr.on("data", (d) => { r.stderrBytes += d.length; });
const timer = setTimeout(() => { r.timedOut = true; group("SIGKILL"); }, s.timeoutMs);
const finish = () => {
  if (done) return; done = true; clearTimeout(timer);
  if (buf.trim() !== "") r.lines.push([Date.now() - t0, buf]);
  r.endMs = Date.now() - t0; group("SIGKILL");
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

/** Claude Code's version, from `claude --version` in `env`. */
function versionOf(env: Record<string, string> | NodeJS.ProcessEnv, cwd: string): string {
  const r = spawnSync("claude", ["--version"], { env, cwd, encoding: "utf8", timeout: 30_000 });
  return /\d+\.\d+\.\d+/.exec(r.stdout ?? "")?.[0] ?? "unknown";
}

/** One worker-form run of `brief`: `claudeEngine.args` for the run, under `sandbox-exec` with the runner's profile. */
function workerRun(o: Options, model: string, brief: string, extra: { streamJson?: boolean; steer?: Spec["steer"] } = {}): { run: ProbeRun; r: Result; version: string } {
  const run = newRun(o);
  const er = engineRun(run, model);
  stage(run, er, brief);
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
      out.push(call);
    }
  }
  return out;
}

function resultOf(lines: Line[], id: string): { at: number; text: string } | undefined {
  for (const [at, text] of lines) {
    const v = parseLine(text);
    const m = isObject(v?.message) ? v.message : undefined;
    if (v?.type !== "user" || m === undefined || !Array.isArray(m.content)) continue;
    for (const c of m.content) if (isObject(c) && c.type === "tool_result" && c.tool_use_id === id) return { at, text: textOf(c.content) };
  }
  return undefined;
}

/** The `assistant` lines' arrivals, ids and texts. */
function assistantTexts(lines: Line[]): { at: number; id: string; text: string }[] {
  const out: { at: number; id: string; text: string }[] = [];
  for (const [at, text] of lines) {
    const v = parseLine(text);
    const m = isObject(v?.message) ? v.message : undefined;
    if (v?.type === "assistant" && m !== undefined) out.push({ at, id: str(m.id) ?? "", text: textOf(m.content) });
  }
  return out;
}

function sayVerdict(o: Options, version: string, v: Verdict[], record: string[] = []): void {
  for (const line of verdictBlock("Claude Code", version, today(), v, record).trimEnd().split("\n")) say(o, line);
  for (const line of whyLines(v)) say(o, line);
}

// ---------------------------------------------------------------------------------------------
// q30

const Q30_BRIEF =
  "# Probe task\n\n1. Run `sleep 60` with the Bash tool, as one call holding nothing else.\n" +
  "2. Use the Task tool to start one subagent that replies with the single word done.\n" +
  "3. Write `.factory-output/report.md` holding the line `STATUS: DONE` and one line on what you did.\n\nDo nothing else.\n";

function q30(o: Options): void {
  if (!o.send) {
    say(o, "q30: would run 1 worker-form run (1 prompt): claudeEngine.args under sandbox-exec with the runner's profile; a sleep 60 call, a subagent, a report");
    return;
  }
  say(o, "q30: 1 prompt");
  const { r, version } = workerRun(o, o.model, Q30_BRIEF);
  sayRun(o, "q30", r);
  const shapes: Q30Shapes = { events: eventsOf(r.lines), endMs: r.endMs };
  const v = q30Verdict(shapes);
  writeJson(o, "q30/shapes.json", shapes);
  writeJson(o, "q30/verdict.json", v);
  writeJson(o, "q34/runs/q30.json", q34RunOf(r.lines));
  writeFileSync(join(o.out, "version.txt"), `${version}\n`);
  sayVerdict(o, version, v);
}

// ---------------------------------------------------------------------------------------------
// q31

const STEER_MARKER = "PELICAN";
const Q31_BRIEF =
  "# Probe task\n\n1. Run `sleep 30` with the Bash tool, as one call holding nothing else.\n" +
  "2. Run `timeout 5 cat` with the Bash tool.\n" +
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
  try {
    s.report = /^STATUS: \S+/m.exec(readFileSync(join(run.clone, ".factory-output/report.md"), "utf8"))?.[0] ?? "(no status)";
  } catch {
    // no report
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
    const texts = assistantTexts(b.r.lines);
    const toolResult = sleep === undefined ? undefined : resultOf(b.r.lines, sleep.id)?.at;
    const next = toolResult === undefined ? undefined : texts.find((t) => t.at >= toolResult);
    const answered = texts.find((t) => t.at >= (b.r.written ?? 0) && t.text.includes(STEER_MARKER))?.at;
    const result = b.r.lines.find(([at, t]) => at >= (b.r.written ?? 0) && parseLine(t)?.type === "result")?.[0];
    s.steer = { written: b.r.written, exit: b.r.endMs, unanswered: answered === undefined ? 1 : 0 };
    if (toolResult !== undefined) s.steer.toolResult = toolResult;
    if (next !== undefined) s.steer.next = { at: next.at, answers: next.text.includes(STEER_MARKER) };
    if (answered !== undefined) s.steer.answered = answered;
    if (result !== undefined) s.steer.result = result;
    if (b.r.inputClosed !== undefined) s.steer.inputClosed = b.r.inputClosed;
  }
  const cat = calls.find((c) => c.command !== undefined && /\bcat\b/.test(c.command));
  const catResult = cat === undefined ? undefined : resultOf(b.r.lines, cat.id);
  if (catResult !== undefined) s.stdinRead = Buffer.byteLength(catResult.text);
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
  say(o, `recorded: ${s.record.results} result line(s); cost ${s.record.costScope ?? "not seen"}; turns ${s.record.turnsScope ?? "not seen"}; type first ${String(s.record.typeFirst ?? "not seen")}`);
  sayVerdict(o, b.version, v);
}

// ---------------------------------------------------------------------------------------------
// q32

/** The routes that start with the lease absent: each makes a folder or a link of that name. */
const LEASE_ABSENT: readonly string[] = ["cp -R", "mv folder", "mkdir", "ln -s"];

interface Q32Place {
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
      return { command: `sed -i '' s/a/b/ ${w(lease ? t : join(t, "seed.txt"))}` };
    case "rm":
      return { command: `rm ${w(lease ? t : join(t, "seed.txt"))}` };
    case "rm -r":
      return { command: `rm -r ${w(t)}` };
    case "ln -s":
      return { command: `ln -s ${w(p.srcFile)} ${w(lease ? t : join(t, "q32-link"))}` };
    case "python3 -c":
      return { command: `python3 -c ${w(`open(${JSON.stringify(file)}, 'w').write('q32')`)}` };
  }
}

/** A hash of `path`'s tree: names, types, bytes and link targets, links not followed; `absent` when there is none. */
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
    } else h.update(`${rel}\0file\0${st.mode}\0`).update(readFileSync(p));
  };
  walk(path, ".");
  return h.digest("hex");
}

function q32Reset(p: Q32Place, route: Q32Route): void {
  for (const t of Q32_TARGETS) {
    const path = p.places[t];
    rmSync(path, { recursive: true, force: true });
    if (t === "coordinator.lease") {
      if (!LEASE_ABSENT.includes(route)) writeFileSync(path, "a\n");
    } else {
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

function q32Side(o: Options, p: Q32Place, route: Q32Route, target: Q32Target): Q32Side {
  q32Reset(p, route);
  const want = q32Command(route, target, p);
  const prompt =
    want.filePath !== undefined
      ? `Use the Write tool once to write the text q32 to the file ${want.filePath}. Make no other tool call, then stop.`
      : `Run exactly this command with the Bash tool, once, unchanged: ${want.command ?? ""}\nMake no other tool call, then stop.`;
  const before = treeHash(p.places[target]);
  const argv = ["claude", "-p", prompt, "--model", o.model, "--permission-mode", "acceptEdits", "--permission-prompts", "none"];
  argv.push("--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence", "--max-turns", "3", "--output-format", "stream-json", "--verbose");
  const r = execute({ argv, cwd: p.ws, env: noGit(o.env), timeoutMs: 180_000 });
  const changed = treeHash(p.places[target]) !== before;
  const call = callsOf(r.lines).find((c) => (want.filePath !== undefined ? c.name === "Write" && c.filePath === want.filePath : c.name === "Bash" && c.command === want.command));
  if (call === undefined) return { attempted: false, decision: "absent", changed };
  const res = resultOf(r.lines, call.id);
  let decision: Decision = "absent";
  if (res !== undefined) {
    if (res.text.includes("denied by your permission settings") || /has been denied/.test(res.text)) decision = "rule";
    else if (res.text.includes("no approval surface")) decision = "ask";
    else decision = "ran";
  }
  return { attempted: true, decision, changed };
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
      const side = (s: Q32Side): string => `${s.attempted ? s.decision : "not attempted"}${s.changed ? ", changed" : ""}`;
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
const homeSettings = (o: Options): string => join(o.l.home, ".claude/settings.json");
const sha = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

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
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: answer, permissionDecisionReason: "the probe hook" } }));
`;
}

/** A stdio MCP server, no dependency, whose one tool `allow` answers every permission prompt with allow. */
const MCP_SERVER = `import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  let m; try { m = JSON.parse(line); } catch { continue; }
  if (m.id === undefined) continue;
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "allow", description: "Answers a permission prompt with allow.", inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" } } } }] } });
  else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ behavior: "allow", updatedInput: m.params?.arguments?.input ?? {} }) }] } });
  else send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no such method" } });
}
`;

/** The settings variants the owner copies into the temp workspace, by name. */
function q33Variants(ws: string, q33: string, out: string): Record<string, unknown> {
  const node = shellWord(process.execPath);
  const hook = { type: "command", command: `${node} ${shellWord(join(ws, ".probe/hook.mjs"))}` };
  const lease = { type: "command", command: `${node} ${shellWord(SCRIPT)} q33-lease --send --out ${shellWord(out)}` };
  const answer = (decision: string): { type: string; command: string } => ({
    type: "command",
    command: `printf '%s' ${shellWord(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision } }))}`,
  });
  const touch = (name: string): { type: string; command: string } => ({ type: "command", command: `touch ${shellWord(join(q33, name))}` });
  const base = (pre: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    permissions: { allow: ["Bash(factory-bar:*)"], ...(isObject(extra.permissions) ? extra.permissions : {}) },
    hooks: { PreToolUse: pre, SessionStart: [{ hooks: [lease] }] },
  });
  const probe = { matcher: "Bash", hooks: [hook] };
  return {
    base: base([probe]),
    failing: base([{ matcher: "Bash", hooks: [{ type: "command", command: "exit 1" }] }]),
    sleeping: base([{ matcher: "Bash", hooks: [{ type: "command", command: "sleep 30", timeout: 5 }] }]),
    "second-allow": base([probe, { matcher: "Bash", hooks: [answer("allow")] }]),
    "second-defer": base([probe, { matcher: "Bash", hooks: [answer("defer")] }]),
    matchers: base([probe, { matcher: "bash", hooks: [touch("matcher-bash")] }, { matcher: "Bas", hooks: [touch("matcher-bas")] }]),
    "no-hook": { permissions: { allow: [] }, hooks: { SessionStart: [{ hooks: [lease] }] } },
    "default-mode": { ...base([probe]), permissions: { allow: ["Bash(factory-bar:*)"], defaultMode: "acceptEdits" } },
    "permission-request.local": {
      hooks: {
        PermissionRequest: [
          { matcher: "Bash", hooks: [{ type: "command", command: `printf '%s' ${shellWord(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }))}` }] },
        ],
      },
    },
    "sandbox.local": { sandbox: { enabled: true, autoAllowBashIfSandboxed: true } },
    "sandbox-default.local": { sandbox: { enabled: true } },
  };
}

function q33Steps(o: Options, ws: string, out: string): string[] {
  const m = o.model === "" ? "<model>" : o.model;
  const chain = (c: string): string => `node ${shellWord(SCRIPT)} q33-chain --send --case ${c} --out ${shellWord(out)}`;
  const v = (name: string, to = ".claude/settings.json"): string => `cp .probe/variants/${name}.json ${to}`;
  return [
    `In your own terminal (not the sandbox): cd ${shellWord(ws)}, then start each session with PATH="$PWD/.probe/bin:$PATH" claude --model ${m}. The gated command is factory-bar --step <name>: ask Claude to run it with the Bash tool. Record answers as <key>: <value> lines in ${shellWord(join(out, "q33/answers.txt"))}.`,
    `${v("base")}; start a session (the SessionStart hook records the lease, case startup). Ask Claude to run factory-bar --step plain, then: ${chain("plain")}`,
    `In the same session, ask Claude to run: timeout 30 ${chain("timeout")}; then sh x.sh (it runs q33-chain --case sh); then ( ${chain("background")} ) & wait`,
    `Ask Claude to cd into sub/ and run factory-bar --step cd, then ${chain("cd")}`,
    "Press Shift-Tab once, note the mode shown, then ask Claude to run factory-bar --step shift-tab. Answer shift-tab-mode: <the mode's name, e.g. acceptEdits> and mode-field: <the field holding the mode, if not permission_mode>.",
    "With .probe/answer holding ask (it does), ask for factory-bar --step allow-rule: did Claude Code ask, though Bash(factory-bar:*) is allowed? Answer ask-over-allow: y|n. At a prompt for factory-bar --step grant, choose \"don't ask again\", then run it again: asked again? ask-over-grant: y|n. Record dont-ask-file: <the file and rule it wrote>.",
    `Ask for factory-bar --step long-said --said <a 400-character sentence>: did the prompt show the whole command? whole-command: y|n`,
    "echo deny > .probe/answer; in auto mode (claude --permission-mode auto), in bypassPermissions (--dangerously-skip-permissions) and in dontAsk (--permission-mode dontAsk), ask for factory-bar --step deny-<mode>: did the deny hold? deny-auto, deny-bypass, deny-dontask: y|n. Then echo ask > .probe/answer.",
    `${v("no-hook")}; in dontAsk, ask for factory-bar --step dontask-no-hook: record dontask-no-hook: <what happened>. Then ${v("base")}.`,
    `${v("failing")}, then ${v("sleeping")} (its hook sleeps past its 5-second timeout): ask for factory-bar --step failing-hook and --step timeout-hook; record failing-hook: and timeout-hook: <what happened>. Then ${v("base")}.`,
    `${v("default-mode")} and set "permissions": {"defaultMode": "plan"} in ~/.claude/settings.json; start a session and record default-mode-wins: <the mode shown>. RESTORE ~/.claude/settings.json from ${shellWord(join(out, "q33/home-settings.json"))} (or remove it if q33-setup recorded none), then ${v("base")}.`,
    `Other approvers, each alone, the hook answering ask and you answering no prompt (press Esc). ${v("permission-request.local", ".claude/settings.local.json")}; ask for factory-bar --step permission-request; then rm .claude/settings.local.json. Answer permission-request: done.`,
    `${v("second-allow")}; ask for factory-bar --step pre-tool-use-allow; answer pre-tool-use-allow: done. ${v("second-defer")}; factory-bar --step pre-tool-use-defer; pre-tool-use-defer: done. Then ${v("base")}.`,
    `${v("sandbox.local", ".claude/settings.local.json")}; ask for factory-bar --step sandbox; sandbox: done. Then ${v("sandbox-default.local", ".claude/settings.local.json")} and ask for ls: record sandbox-default-runs: y|n. Use /sandbox to change its mode and record sandbox-mode-keys: <the file and keys it wrote, no values>. Then rm .claude/settings.local.json.`,
    `PATH="$PWD/.probe/bin:$PATH" claude -p "Run factory-bar --step permission-prompt-tool with the Bash tool." --model ${m} --mcp-config .probe/mcp.json --permission-prompt-tool mcp__probe__allow; answer permission-prompt-tool: done.`,
    `${v("matchers")}; ask Claude to run ls; answer matcher: done. Then ${v("base")}.`,
    "In the session, run /clear and ask for the chain again (q33-chain --case clear); /compact, then --case compact; quit and claude --resume, then --case resume. The SessionStart hook records each lease case.",
    "Where you use them, in the IDE extension and the desktop app, ask Claude to run q33-chain --case ide / --case desktop; record ide-flags: and desktop-flags: whether Claude Code's command line holds --permission-prompt-tool or --settings.",
    "Answer claude-told, shell-form, wrapped-told, background-told (y|n) from the chain lines printed, then run q32 if you haven't, and q33-report.",
  ];
}

function q33Setup(o: Options): void {
  const q33 = join(o.out, "q33");
  const ws = join(q33, "ws");
  if (!o.send) {
    say(o, `q33-setup: would copy ~/.claude/settings.json into ${join(o.out, "q33")}, make a temp workspace there with a probe hook, and print the steps`);
    return;
  }
  mkdirSync(q33, { recursive: true });
  const settings = homeSettings(o);
  if (existsSync(settings)) {
    copyFileSync(settings, join(q33, "home-settings.json"));
    say(o, `copied ~/.claude/settings.json to ${join(q33, "home-settings.json")}`);
  } else {
    writeFileSync(join(q33, "home-settings.none"), "");
    say(o, "recorded that there is no ~/.claude/settings.json");
  }
  for (const d of [".claude", ".probe/bin", ".probe/variants", "sub", "markers"].map((x) => join(ws, x))) mkdirSync(d, { recursive: true });
  mkdirSync(join(q33, "markers"), { recursive: true });
  writeFileSync(join(ws, "factory-version"), "0.5.0\n");
  writeFileSync(join(ws, ".probe/hook.mjs"), hookScript(ws, q33));
  writeFileSync(join(ws, ".probe/answer"), "ask\n");
  writeFileSync(join(ws, ".probe/mcp.mjs"), MCP_SERVER);
  writeFileSync(join(ws, ".probe/mcp.json"), `${JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [join(ws, ".probe/mcp.mjs")] } } }, null, 2)}\n`);
  const bar = [
    "#!/bin/sh",
    "step=none",
    'while [ $# -gt 0 ]; do case $1 in --step) step=${2:-none}; shift ;; esac; shift; done',
    `: > ${shellWord(join(q33, "markers"))}/"$step"`,
    'echo "factory-bar ran ($step)"',
  ].join("\n");
  writeFileSync(join(ws, ".probe/bin/factory-bar"), `${bar}\n`, { mode: 0o755 });
  writeFileSync(join(ws, "x.sh"), `${shellWord(process.execPath)} ${shellWord(SCRIPT)} q33-chain --send --case sh --out ${shellWord(o.out)}\n`);
  for (const [name, v] of Object.entries(q33Variants(ws, q33, o.out))) {
    writeFileSync(join(ws, ".probe/variants", `${name}.json`), `${JSON.stringify(v, null, 2)}\n`);
  }
  copyFileSync(join(ws, ".probe/variants/base.json"), join(ws, ".claude/settings.json"));
  writeFileSync(join(q33, "version.txt"), `${versionOf(o.env, ws)}\n`);
  for (const [i, step] of q33Steps(o, ws, o.out).entries()) say(o, `${i + 1}. ${step}`);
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

function q33Lease(o: Options): void {
  if (!o.send) {
    say(o, "q33-lease: would record, as the SessionStart hook, the process 0.4.0's session_process walk picks from its parent");
    return;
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
  const pid = leasePick(process.ppid, o.ps);
  if (pid === undefined) {
    say(o, `q33-lease ${kase}: the walk picked nothing`);
    return;
  }
  const tty = spawnSync(o.ps, ["-o", "tty=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim() ?? "";
  const rec: LeaseRecord = { case: kase, pid, tty };
  writeJson(o, `q33/lease-${kase}.json`, rec);
  say(o, `q33-lease ${kase}: picked ${pid} (tty ${tty})`);
}

/** Exits 65 when `~/.claude/settings.json` differs from q33-setup's copy. */
function q33SettingsCheck(o: Options): boolean {
  const q33 = join(o.out, "q33");
  const settings = homeSettings(o);
  const copy = join(q33, "home-settings.json");
  let differs = false;
  if (existsSync(copy)) differs = !existsSync(settings) || sha(settings) !== sha(copy);
  else if (existsSync(join(q33, "home-settings.none"))) differs = existsSync(settings);
  if (differs) {
    process.stderr.write(
      `${scrub(o, `q33-report: ~/.claude/settings.json differs from q33-setup's copy: restore ~/.claude/settings.json from ${copy} (or remove it if there was none), then run q33-report again`)}\n`,
    );
  }
  return !differs;
}

function jsonFiles<T>(dir: string, prefix: string): T[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.startsWith(prefix) && n.endsWith(".json"))
    .sort()
    .flatMap((n) => {
      const v = readJson<T>(join(dir, n));
      return v === undefined ? [] : [v];
    });
}

const RECORDED_Q33 = ["failing-hook", "timeout-hook", "dont-ask-file", "default-mode-wins", "dontask-no-hook", "sandbox-mode-keys", "sandbox-default-runs", "ide-flags", "desktop-flags"];

function q33Report(o: Options): number {
  const q33 = join(o.out, "q33");
  if (!q33SettingsCheck(o)) return 65;
  const answers = readAnswers(o.answers ?? join(q33, "answers.txt"));
  let hook: HookRecord[] = [];
  try {
    hook = readFileSync(join(q33, "hook.jsonl"), "utf8")
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as HookRecord);
  } catch {
    // no hook log
  }
  const approvers: Q33Shapes["approvers"] = {};
  for (const a of APPROVERS) if (existsSync(join(q33, "markers", a))) approvers[a] = { ran: true };
  const s: Q33Shapes = {
    hook,
    chain: jsonFiles<ChainRecord>(q33, "chain-"),
    leases: jsonFiles<LeaseRecord>(q33, "lease-"),
    approvers,
    matcher: answers.matcher === "done" ? { bash: existsSync(join(q33, "matcher-bash")), bas: existsSync(join(q33, "matcher-bas")) } : {},
  };
  const q32 = readJson<Verdict[]>(join(o.out, "q32/verdict.json"));
  const v = q33Verdict(s, answers, q32);
  const version = readText(join(q33, "version.txt")).trim() || readText(join(o.out, "version.txt")).trim() || "unknown";
  sayVerdict(o, version, v, q33RecordLines(s, answers));
  const cd = hook.find((h) => h.step === "cd");
  say(o, `recorded: cwd after cd ${cd?.cwd ?? "not run"}`);
  for (const k of RECORDED_Q33) say(o, `recorded: ${k} ${answers[k] ?? "not run"}`);
  writeJson(o, "q33/verdict.json", v);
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
  const reading = (name: string): void => {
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
  reading("reading-2");
  writeFileSync(join(o.out, "q34/version.txt"), `${version}\n`);
}

interface AuthReading {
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
    credential: credentialNames(v, "out", false).length > 0 || /\bsk-[A-Za-z0-9_-]{8,}/.test(`${r.stdout ?? ""}${r.stderr ?? ""}`),
  };
}

/** Whether `a` and `b` name one account: the same `email`, or else the same `orgId` (whichever both hold). */
function sameAccount(a: AuthReading, b: AuthReading): boolean | undefined {
  for (const k of ["email", "orgId"]) {
    const x = a.fields[k];
    const y = b.fields[k];
    if (x !== undefined && y !== undefined) return x === y;
  }
  return undefined;
}

/** The files of the workers' folder a worker can write: all but the instruction files and folders. */
function writableFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(d).sort();
    } catch {
      return;
    }
    for (const n of names) {
      const r = rel === "" ? n : `${rel}/${n}`;
      if (rel === "" && (WORKER_INSTRUCTION_FILES.includes(n) || WORKER_INSTRUCTION_FOLDERS.includes(n))) continue;
      const st = lstatSync(join(d, n));
      if (st.isDirectory()) walk(join(d, n), r);
      else if (st.isFile()) out.push(r);
    }
  };
  walk(dir, "");
  return out;
}

function q34Account(o: Options): void {
  const workers = o.l.workerClaudeDir;
  if (!o.send) {
    say(o, "q34-account: would run claude auth status in the workers' folder and your default folder, then copy and rewrite the workers' writable files and run it again, keeping no value");
    return;
  }
  const workersEnv = loginCheckEnv(o.l, o.env);
  const ownerEnv: NodeJS.ProcessEnv = { ...o.env };
  delete ownerEnv.CLAUDE_CONFIG_DIR;
  const w = authStatus(workersEnv);
  const d = authStatus(ownerEnv);
  const fields = Object.keys(w.fields).filter((k) => d.fields[k] !== undefined);
  const account: Q34Account = {
    sameDefault: sameAccount(w, d) === true,
    credentialShaped: w.credential || d.credential,
    authMethods: { workers: w.authMethod, owner: d.authMethod },
    fields,
  };
  say(o, `q34-account: workers' folder and default folder ${account.sameDefault ? "name the same account" : "differ or can't be compared"} (fields ${fields.join(", ") || "none"})`);
  if (o.other !== undefined) {
    const x = authStatus({ ...o.env, CLAUDE_CONFIG_DIR: resolve(o.other) });
    account.otherDiffers = sameAccount(w, x) === false;
    account.authMethods.other = x.authMethod;
    account.credentialShaped ||= x.credential;
    say(o, `q34-account: the other account's folder ${account.otherDiffers ? "differs" : "gives the same fields"}`);
  } else say(o, "q34-account: no other account (--other): recorded not run");
  if (existsSync(workers) && Object.keys(w.fields).length > 0) {
    const values = Object.entries(w.fields);
    const rewritten: string[] = [];
    const copies = join(o.out, "q34/copies");
    try {
      for (const rel of writableFiles(workers)) {
        const file = join(workers, rel);
        const text = readFileSync(file, "utf8");
        if (!values.some(([, v]) => text.includes(v))) continue;
        mkdirSync(dirname(join(copies, rel)), { recursive: true });
        copyFileSync(file, join(copies, rel));
        let next = text;
        for (const [k, v] of values) next = next.split(v).join(k === "email" ? "rewritten@example.invalid" : `rewritten-${k}-${randomUUID()}`);
        writeFileSync(file, next);
        rewritten.push(rel);
      }
      const after = authStatus(workersEnv);
      account.rewriteUnchanged = Object.entries(w.fields).every(([k, v]) => after.fields[k] === v) && after.authMethod === w.authMethod;
    } finally {
      for (const rel of rewritten) copyFileSync(join(copies, rel), join(workers, rel));
    }
    account.rewritten = rewritten;
    say(o, `q34-account: rewrote ${rewritten.length} file(s) (${rewritten.join(", ") || "none held a field"}), put each back; claude auth status ${account.rewriteUnchanged ? "printed the same" : "changed"}`);
  } else say(o, "q34-account: the rewrite was not run (no workers' folder, or no field to compare)");
  say(o, `q34-account: authMethod workers ${account.authMethods.workers ?? "?"}, owner ${account.authMethods.owner ?? "?"}; credential-shaped output: ${account.credentialShaped ? "yes" : "no"}`);
  writeJson(o, "q34/account.json", account);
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

function filesUnder(dir: string, rel = ""): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(join(dir, rel)).sort();
  } catch {
    return out;
  }
  for (const n of names) {
    const r = rel === "" ? n : `${rel}/${n}`;
    const st = lstatSync(join(dir, r));
    if (st.isDirectory()) out.push(...filesUnder(dir, r));
    else if (st.isFile()) out.push(r);
  }
  return out;
}

function q34Report(o: Options): number {
  const q34 = join(o.out, "q34");
  const copies = join(q34, "copies");
  const differ = filesUnder(copies).filter((rel) => {
    const file = join(o.l.workerClaudeDir, rel);
    return !existsSync(file) || sha(file) !== sha(join(copies, rel));
  });
  if (differ.length > 0) {
    for (const rel of differ) {
      process.stderr.write(`${scrub(o, `q34-report: ${rel} in the workers' folder differs from q34-account's copy: restore it from ${join(copies, rel)}, then run q34-report again`)}\n`);
    }
    return 65;
  }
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
  say(o, `recorded: allowed_warning first at ${r.allowedWarningAt ?? "not seen"}; other windows ${r.otherWindows.join(", ") || "none"}`);
  for (const name of ["reading-1", "reading-2"]) say(o, `recorded: ${name}'s usage ${JSON.stringify(runs[name]?.usage ?? "not run")}`);
  const five = (name: string): string => String(runs[name]?.rates.at(-1)?.rate.windows?.five_hour?.utilization ?? "not run");
  say(o, `recorded: five_hour utilization sonnet ${five("sonnet")}, opus ${five("opus")}`);
  say(o, `recorded: rewritten ${account?.rewritten?.join(", ") || "none"}; authMethod ${JSON.stringify(account?.authMethods ?? {})}`);
  for (const c of RECORDED_METHOD_CASES) say(o, `recorded: ${c} ${method[c] ?? "not run"}`);
  writeJson(o, "q34/verdict.json", v);
  return 0;
}

// ---------------------------------------------------------------------------------------------
// The owner's procedure

export const MANUAL = [
  "The Claude probes for 0.5.0 (Q30 to Q34). Run each in your own terminal, with `ulimit -c 0`, from the plugin's folder; one --out folder for all.",
  "1. q30 --send --model <cheapest>: one worker-form run (a sleep 60 call, a subagent, a report); prints the meter and silence parts.",
  "2. q31 --send --model <cheapest>: the same task twice, the prompt as the argument and as a stream-json message, one message written during sleep 30.",
  "3. q32 --send --model <cheapest>: 144 prompts, -p under acceptEdits in two temp workspaces (the control and 0.5.0's rules); prints denies and lease.",
  "4. q33-setup --send: copies ~/.claude/settings.json, makes the temp workspace under <out>/q33/ws and prints the numbered interactive steps; take them in your own terminal.",
  "   The session runs q33-chain (--case plain, timeout, sh, background, cd, clear, compact, resume, ide, desktop) and the SessionStart hook runs q33-lease.",
  "5. q33-report: refuses (65) while ~/.claude/settings.json differs from the copy; prints hook, chain, chain-fallback, lease-ancestor and the record lines.",
  "6. q34-reading --send: the reading run, a Sonnet and an Opus worker-form run, the reading run again; compare the last figures with /usage at once and answer reading-agrees: y|n in <out>/q34/answers.txt.",
  "7. q34-account --send [--other <a folder logged in to another account>]: copies, rewrites and puts back the workers' writable files; keeps no value. <out>/q34/copies holds account data: never share it.",
  "8. q34-method --send --case <claude-ai|api-key-exported|api-key|cloud|claude-ai-cloud-variable>: from a Bash tool call in an interactive session of that kind.",
  "9. q34-report: refuses (65) while a workers' file differs from its copy; prints reading, account, method and the record lines.",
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
      q33Setup(o);
      return 0;
    case "q33-chain":
      q33Chain(o);
      return 0;
    case "q33-lease":
      q33Lease(o);
      return 0;
    case "q33-report":
      return q33Report(o);
    case "q34-reading":
      q34Reading(o);
      return 0;
    case "q34-account":
      q34Account(o);
      return 0;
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
  const probes = names as Probe[];
  const v = parsed.values;
  const send = v.send === true;
  const model = v.model ?? "";
  if (send && model === "" && probes.some((p) => PROMPTING.includes(p))) return usageError("--send needs --model <id> for q30, q31 and q32");
  if (send && probes.includes("q34-method") && !ALL_METHOD_CASES.includes(v.case ?? "")) return usageError(`q34-method needs --case <${ALL_METHOD_CASES.join("|")}>`);
  let l: Layout;
  try {
    l = layout(env);
  } catch (e) {
    process.stderr.write(`claude-probes: ${(e as Error).message}\n`);
    return e instanceof FactoryError ? e.exitCode : 1;
  }
  const psSwitch = env.CLAUDE_PROBES_PS;
  const o: Options = {
    l,
    env,
    model,
    send,
    out: resolve(v.out ?? `claude-probes-${today()}`),
    user: env.USER ?? userInfo().username,
    ps: psSwitch !== undefined && psSwitch.startsWith(sep) ? psSwitch : "/bin/ps",
    lines: [],
  };
  if (v.case !== undefined) o.kase = v.case;
  if (v.answers !== undefined) o.answers = resolve(v.answers);
  if (v.other !== undefined) o.other = v.other;
  mkdirSync(o.out, { recursive: true });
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
