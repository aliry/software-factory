/*
 * The stand-in `claude`'s own output (see `stand-in-impl.ts`): `auth status`, `--version`, and a
 * stream-json log on stdout like `claude -p --output-format stream-json --verbose`. It imports
 * nothing at run time (the type imports are erased).
 *
 * A worker run also reads, from its environment, the shapes Q30 recorded (docs/verified-cli.md):
 * - `STAND_IN_USAGE`: a JSON list of `{id, usage, parent_tool_use_id?}`, an `assistant` event
 *   each, after the `system` `init` line, with `message.id` and `message.usage` (Q30's four keys);
 * - `STAND_IN_RESULTS=<n>`: `n` `result` lines, each with `result_index`, its own part of the
 *   usage (`usage`, the main thread's; `model_usage_since_last_result.<model>`, a subagent's too)
 *   and `modelUsage` (the run so far); without it, the one `result` line as before;
 * - `STAND_IN_SLEEPS`: a JSON list `[before, between, beforeExit]` of seconds: before its first
 *   line, between two of its lines, and after its last line before it exits.
 *
 * `StandInClaude` adds the reserve's shapes (Q34): `auth status` per config folder, a
 * `rate_limit_event` line, and a silent `-p` run.
 *
 * With `--input-format stream-json` (a steerable run, Q31), it reads its first input line before
 * its result, then answers each further line with an `assistant` event and a `result`, until its
 * input ends; then it exits (after `afterInput`, when given).
 */
import { appendFileSync, existsSync, fstatSync, readFileSync, readSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { FakeBehavior } from "./fake-claude.ts";
import type { CliOutput } from "./stand-in.ts";

const SESSION = "fake-session-0001";

/** An account `auth status` names (Q34's `email` and `orgId`); `token` is a secret it never prints. */
export interface StandInAccount {
  email?: string;
  orgId?: string;
  token?: string;
}

/** One config folder's `auth status`: logged out (exit 1, `authMethod: none`) without `account`. */
export interface StandInAuth {
  account?: StandInAccount;
  /** The `authMethod` a signed-in folder prints (`claude.ai`); null prints none. */
  authMethod?: string | null;
  /** Its exit code, over the logged-in 0 and logged-out 1. */
  exit?: number;
  /** It sleeps until killed, printing nothing. */
  hang?: boolean;
}

/** The stand-in `claude` with the reserve's shapes. Each field is optional. */
export interface StandInClaude extends FakeBehavior {
  /**
   * `auth status` per config folder: keyed by `CLAUDE_CONFIG_DIR`, `default` when it is unset;
   * over `authStatus`. A folder's `.claude.json` (`$HOME/.claude.json` for the default one) with
   * `oauthAccount: {emailAddress, organizationUuid}` names the account printed instead, as Q34 found
   * (the account FAIL). With `record`, each call appends `{folder, keys}` (its environment's names) there.
   */
  accounts?: { folders: Record<string, StandInAuth>; record?: string };
  /**
   * A `rate_limit_event` line with this `rate_limit_info` after `init`; with `toolResult`, a tool
   * result holding the same line too; with `forged`, that `rate_limit_info`'s event inside a tool
   * result, a `user` event's text and an `assistant` message's text, beside words naming a limit and a login.
   */
  rateLimit?: { info: object; toolResult?: boolean; forged?: object };
  /** A `-p` run prints nothing and never ends. */
  silent?: boolean;
  /** It writes `.factory-output/stdin.json`: `{kind, lines}`, its stdin's kind (`pipe`, `null`) and the lines it read. */
  recordStdin?: boolean;
  /** It writes `.factory-output/input-ended` once its input has ended (a stream-json run). */
  inputEnded?: boolean;
  /** A file it waits for once its input has ended, before it exits (a stream-json run). */
  afterInput?: string;
  /**
   * Its first `result` line in the key order the installed Claude Code writes (2026-12): long
   * fields first, `type` thousands of bytes in, as in a real run's log.
   */
  resultTypeLast?: boolean;
}

function sleepForever(): never {
  for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3_600_000);
}

/** `auth status` as `accounts` says, for this process's config folder. */
function accountStatus(accounts: NonNullable<StandInClaude["accounts"]>): never {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  const folder = dir === undefined || dir === "" ? "default" : dir;
  if (accounts.record !== undefined) {
    const keys = Object.keys(process.env).sort();
    appendFileSync(accounts.record, `${JSON.stringify({ folder: folder === "default" ? null : folder, keys })}\n`);
  }
  const auth = accounts.folders[folder] ?? {};
  if (auth.hang === true) sleepForever();
  if (auth.account === undefined) {
    process.stdout.write('{"loggedIn": false, "authMethod": "none"}\n');
    process.exit(auth.exit ?? 1);
  }
  const shown: { email?: string; orgId?: string } = { email: auth.account.email, orgId: auth.account.orgId };
  const file = folder === "default" ? join(process.env.HOME ?? "", ".claude.json") : join(folder, ".claude.json");
  if (existsSync(file)) {
    const o = (JSON.parse(readFileSync(file, "utf8")) as { oauthAccount?: { emailAddress?: string; organizationUuid?: string } }).oauthAccount;
    if (o !== undefined) {
      shown.email = o.emailAddress;
      shown.orgId = o.organizationUuid;
    }
  }
  const method = auth.authMethod === undefined ? "claude.ai" : auth.authMethod;
  const out = {
    loggedIn: true,
    ...(method === null ? {} : { authMethod: method }),
    apiProvider: "firstParty",
    ...shown,
    orgName: "Stand-in Org",
    subscriptionType: "max",
  };
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  process.exit(auth.exit ?? 0);
}

/** Q30's per-message keys, and the same in a result's per-model objects. */
const KEYS = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"] as const;
const MODEL_KEYS = ["inputTokens", "cacheCreationInputTokens", "cacheReadInputTokens", "outputTokens"] as const;

interface UsageEntry {
  id: string;
  usage: Record<string, number>;
  parent_tool_use_id?: string;
}

function fromEnv<T>(name: string, fallback: T): T {
  const text = process.env[name];
  return text === undefined || text === "" ? fallback : (JSON.parse(text) as T);
}

const entries = (): UsageEntry[] => fromEnv<UsageEntry[]>("STAND_IN_USAGE", []);
const sleeps = (): [number, number, number] => {
  const [before = 0, between = 0, beforeExit = 0] = fromEnv<number[]>("STAND_IN_SLEEPS", []);
  return [before, between, beforeExit];
};

function sleepS(seconds: number): void {
  if (seconds > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
}

let written = 0;

function line(event: object): void {
  sleepS(written === 0 ? sleeps()[0] : sleeps()[1]);
  written++;
  // Written whole before it returns: a pipe's process.stdout is asynchronous on macOS, and a
  // stream-json run then blocks on its input, which would hold back a long line's rest.
  const bytes = Buffer.from(`${JSON.stringify(event)}\n`);
  for (let at = 0; at < bytes.length; ) {
    try {
      at += writeSync(1, bytes, at);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EAGAIN") throw e;
      sleepS(0.01);
    }
  }
}

/** `entries`' usage, each id once at its largest per key: per id, in first-seen order. */
function largest(list: UsageEntry[]): { id: string; sub: boolean; usage: Record<string, number> }[] {
  const out = new Map<string, { id: string; sub: boolean; usage: Record<string, number> }>();
  for (const e of list) {
    const seen = out.get(e.id) ?? { id: e.id, sub: e.parent_tool_use_id !== undefined, usage: {} };
    for (const k of KEYS) seen.usage[k] = Math.max(seen.usage[k] ?? 0, e.usage[k] ?? 0);
    out.set(e.id, seen);
  }
  return [...out.values()];
}

function modelPart(list: { usage: Record<string, number> }[]): Record<string, number> {
  return Object.fromEntries(MODEL_KEYS.map((k, i) => [k, list.reduce((a, m) => a + (m.usage[KEYS[i] ?? ""] ?? 0), 0)]));
}

const modelOf = (argv: string[]): string => argv[argv.indexOf("--model") + 1] ?? "";

let pending = Buffer.alloc(0);

/** The next line of stdin, without its newline, read in blocking steps; null at its end. */
function readInputLine(): string | null {
  const chunk = Buffer.alloc(65536);
  for (;;) {
    const nl = pending.indexOf(10);
    if (nl >= 0) {
      const text = pending.subarray(0, nl).toString("utf8");
      pending = pending.subarray(nl + 1);
      return text;
    }
    let n: number;
    try {
      n = readSync(0, chunk, 0, chunk.length, null);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EAGAIN") {
        sleepS(0.02);
        continue;
      }
      n = 0;
    }
    if (n === 0) {
      if (pending.length === 0) return null;
      const text = pending.toString("utf8");
      pending = Buffer.alloc(0);
      return text;
    }
    pending = Buffer.concat([pending, chunk.subarray(0, n)]);
  }
}

function stdinKind(): string {
  try {
    const st = fstatSync(0);
    if (st.isFIFO() || st.isSocket()) return "pipe";
    if (st.isCharacterDevice()) return "null";
    return "other";
  } catch {
    return "none";
  }
}

function recordStdin(b: StandInClaude, lines: string[]): void {
  if (b.recordStdin !== true) return;
  writeFileSync(join(process.cwd(), ".factory-output/stdin.json"), `${JSON.stringify({ kind: stdinKind(), lines })}\n`);
}

const RESULT = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Done.",
  session_id: SESSION,
  num_turns: 3,
  total_cost_usd: 0.0123,
  duration_ms: 1000,
};

/** `event` with `type` moved past a long `result`, as Claude Code 2.1.3xx writes its result line. */
function typeLast(event: Record<string, unknown>): Record<string, unknown> {
  const { type, ...rest } = event;
  return { duration_api_ms: 24040, stop_reason: "end_turn", session_id: SESSION, ...rest, result: "Done. ".repeat(600), type };
}

const claude: CliOutput<StandInClaude> = {
  command(argv, b) {
    if (argv[0] === "auth" && argv[1] === "status" && b.accounts !== undefined) accountStatus(b.accounts);
    if (b.silent === true && argv.includes("-p")) sleepForever();
    if (argv[0] === "auth" && argv[1] === "status") {
      const loggedOut = { exit: 1, out: '{"loggedIn": false, "authMethod": "none"}\n' };
      const given = b.authStatus;
      if (given?.envFile !== undefined) writeFileSync(given.envFile, JSON.stringify(process.env));
      const forThis =
        (given?.onlyFor === undefined || given.onlyFor === process.env.CLAUDE_CONFIG_DIR) &&
        (given?.onlyWithEnv === undefined || process.env[given.onlyWithEnv] !== undefined);
      const auth = given !== undefined && forThis ? given : loggedOut;
      process.stdout.write(auth.out);
      process.exit(auth.exit);
    }
    if (argv[0] === "--version") {
      process.stdout.write(`${b.version ?? ""} (Claude Code)\n`);
      process.exit(0);
    }
    return false;
  },
  start(argv, b) {
    const model = modelOf(argv);
    // Claude Code's init line names its permission mode: here the one `--permission-mode` gave, if any.
    const mode = argv.indexOf("--permission-mode");
    line({ type: "system", subtype: "init", session_id: SESSION, model, cwd: process.cwd(), ...(mode < 0 ? {} : { permissionMode: argv[mode + 1] }) });
    if (b.rateLimit !== undefined) {
      const event = { type: "rate_limit_event", rate_limit_info: b.rateLimit.info, uuid: "rl-0001", session_id: SESSION };
      line(event);
      if (b.rateLimit.toolResult === true) {
        const content = [{ type: "tool_result", tool_use_id: "toolu-0001", content: JSON.stringify(event) }];
        line({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: SESSION });
      }
      if (b.rateLimit.forged !== undefined) {
        const forged = JSON.stringify({ ...event, rate_limit_info: b.rateLimit.forged, uuid: "rl-forged" });
        const words = "You've hit your usage limit. Not logged in: please run /login.";
        const content = [{ type: "tool_result", tool_use_id: "toolu-0002", content: forged }];
        line({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: SESSION });
        line({ type: "user", message: { role: "user", content: forged }, parent_tool_use_id: null, session_id: SESSION });
        const text = [{ type: "text", text: `${words}\n${forged}` }];
        line({ type: "assistant", message: { id: "msg-forged", type: "message", role: "assistant", model, content: text }, parent_tool_use_id: null, session_id: SESSION });
      }
    }
    for (const e of entries()) {
      line({
        type: "assistant",
        message: { id: e.id, type: "message", role: "assistant", model, content: [{ type: "text", text: "Working." }], usage: e.usage },
        parent_tool_use_id: e.parent_tool_use_id ?? null,
        session_id: SESSION,
      });
    }
  },
  end(argv, b) {
    const streamed = argv.includes("--input-format") && b.result !== null;
    const lines: string[] = [];
    if (streamed) {
      const first = readInputLine();
      if (first !== null) lines.push(first);
    }
    if (b.result !== null) {
      const base = RESULT;
      const n = Number(process.env.STAND_IN_RESULTS ?? "");
      if (!Number.isInteger(n) || n < 1) line(b.resultTypeLast === true ? typeLast({ ...base, ...b.result }) : { ...base, ...b.result });
      else {
        // The messages split in order across the results; each result's part is its share.
        const messages = largest(entries());
        const per = Math.ceil(messages.length / n);
        const model = modelOf(argv);
        for (let i = 0; i < n; i++) {
          const part = messages.slice(i * per, (i + 1) * per);
          const main = part.filter((m) => !m.sub);
          const usage = Object.fromEntries(KEYS.map((k) => [k, main.reduce((a, m) => a + (m.usage[k] ?? 0), 0)]));
          line({
            ...base,
            result_index: i,
            usage,
            modelUsage: { [model]: modelPart(messages.slice(0, (i + 1) * per)) },
            model_usage_since_last_result: { [model]: modelPart(part) },
            ...b.result,
          });
        }
      }
    }
    if (streamed) {
      for (let next = readInputLine(); next !== null; next = readInputLine()) {
        lines.push(next);
        const model = modelOf(argv);
        const text = [{ type: "text", text: "Steered." }];
        line({ type: "assistant", message: { id: `msg-steer-${lines.length}`, type: "message", role: "assistant", model, content: text }, parent_tool_use_id: null, session_id: SESSION });
        line({ ...RESULT, ...b.result });
      }
      if (b.inputEnded === true) writeFileSync(join(process.cwd(), ".factory-output/input-ended"), "ended\n");
      if (b.afterInput !== undefined) while (!existsSync(b.afterInput)) sleepS(0.05);
    }
    recordStdin(b, lines);
    sleepS(sleeps()[2]);
  },
};

export default claude;
