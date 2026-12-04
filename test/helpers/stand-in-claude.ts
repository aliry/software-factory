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
 */
import { writeFileSync } from "node:fs";
import type { FakeBehavior } from "./fake-claude.ts";
import type { CliOutput } from "./stand-in.ts";

const SESSION = "fake-session-0001";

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
  process.stdout.write(`${JSON.stringify(event)}\n`);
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

const claude: CliOutput<FakeBehavior> = {
  command(argv, b) {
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
  start(argv) {
    const model = modelOf(argv);
    // Claude Code's init line names its permission mode: here the one `--permission-mode` gave, if any.
    const mode = argv.indexOf("--permission-mode");
    line({ type: "system", subtype: "init", session_id: SESSION, model, cwd: process.cwd(), ...(mode < 0 ? {} : { permissionMode: argv[mode + 1] }) });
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
    if (b.result !== null) {
      const base = {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Done.",
        session_id: SESSION,
        num_turns: 3,
        total_cost_usd: 0.0123,
        duration_ms: 1000,
      };
      const n = Number(process.env.STAND_IN_RESULTS ?? "");
      if (!Number.isInteger(n) || n < 1) line({ ...base, ...b.result });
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
    sleepS(sleeps()[2]);
  },
};

export default claude;
