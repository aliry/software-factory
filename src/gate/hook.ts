/**
 * `factory-gate --hook`'s node half (spec 5.4 points 3 (a) and 4): the owner gate's `PreToolUse`
 * hook on the Bash tool. `bin/factory-gate` starts it only for an input naming a gated tool whose
 * `cwd` is in a factory workspace; it answers in Claude Code's `PreToolUse` output form, the one
 * docs/verified-cli.md Q33's probe hook answered with, and always exits 0.
 *
 * In any mode but `default`, `acceptEdits` and `plan` it answers `deny`; otherwise `ask`, which
 * makes the prompt over an allow rule or a grant. For a gated command alone, in plain words, it
 * first leaves the token `gatedWrite` takes: `<config>/gate/<tokenName>`, holding the time in ms.
 * A command naming `factory-gate` is `deny` in every mode, so a session can't run this hook to
 * forge a token. Input it can't parse is `deny` when its text names a gated tool, else nothing (R174).
 */

import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { checkDir } from "../lib/no-link.ts";
import { PASSING_MODES, tokenFolders, tokenName } from "../lib/owner-gate.ts";

export interface HookIo {
  home: string;
  nowMs(): number;
}

export type HookAnswer = { decision: "deny" | "ask" | "none"; token?: string };

/** The most of the input either half reads; more, naming a gated tool, is the fixed deny. */
export const INPUT_MAX = 64 * 1024;

/** How many folders up from `cwd` the workspace walk looks, as `bin/factory-gate`'s does. */
const WALK_MAX = 64;

const GATED_TEXT = /factory-(?:bar|memory|gate)/;
const GATED_TOOLS: readonly string[] = ["factory-bar", "factory-memory"];

function output(decision: "deny" | "ask", reason: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } });
}

/** The answer `bin/factory-gate` prints, byte for byte, when it can't run or hear this half. */
export const FIXED_DENY = output("deny", "the software factory owner gate could not check this command, so it is refused; run it yourself in a terminal");

const REASONS = {
  unread: "the software factory owner gate could not read this hook input, and it names a gated tool, so it is refused; run the command yourself in a terminal",
  self: "factory-gate is the software factory owner gate's own hook; a session never runs it",
  ask: "the software factory owner gate: this writes as the owner. Answer yes only if you, the owner, want exactly this command run now; a yes given more than 10 minutes after this prompt counts as none",
  mode: (mode: string): string =>
    `the software factory owner gate: a gated command runs only when the owner is asked, and this session's mode (${/^[A-Za-z]{1,32}$/.test(mode) ? mode : "unknown"}) doesn't ask; switch to default, acceptEdits or plan, or run the command yourself in a terminal`,
};

/** Whether `command`'s text names a gated tool anywhere: at its start, after `&&`, in `$( )`, behind `env`, or `factory-gate`. */
export function namesGated(command: string): boolean {
  return GATED_TEXT.test(command);
}

/** A character a plain word may hold outside quotes. */
const BARE = /^[A-Za-z0-9_\-./:@%+,=]$/;

/**
 * `command`'s words as `bash -c` and `zsh -c` hand them to the program, or undefined when it holds
 * anything they could read otherwise: outside single quotes, any `$`, backquote or backslash; outside
 * quotes, any character but letters, digits and `_-./:@%+,=`, so no glob, `~`, brace, redirection,
 * `;`, `&`, `|`, `#`, newline or second command; a word starting with an unquoted `=` (zsh's `=cmd`);
 * a `!` in double quotes; two single-quoted parts back to back (zsh's `rcquotes` reads `''` as `'`);
 * an unclosed quote; and a NUL anywhere.
 */
export function plainWords(command: string): string[] | undefined {
  if (command.includes("\0")) return undefined;
  const out: string[] = [];
  let word: string | undefined;
  let afterSingle = false;
  let i = 0;
  while (i < command.length) {
    const c = command[i] ?? "";
    if (c === " " || c === "\t") {
      if (word !== undefined) out.push(word);
      word = undefined;
      afterSingle = false;
      i++;
      continue;
    }
    if (c === "'") {
      if (afterSingle) return undefined;
      const end = command.indexOf("'", i + 1);
      if (end < 0) return undefined;
      word = (word ?? "") + command.slice(i + 1, end);
      afterSingle = true;
      i = end + 1;
      continue;
    }
    afterSingle = false;
    if (c === '"') {
      const end = command.indexOf('"', i + 1);
      if (end < 0) return undefined;
      const body = command.slice(i + 1, end);
      if (/[$`\\!]/.test(body)) return undefined;
      word = (word ?? "") + body;
      i = end + 1;
      continue;
    }
    if (!BARE.test(c)) return undefined;
    if (word === undefined && c === "=") return undefined;
    word = (word ?? "") + c;
    i++;
  }
  if (word !== undefined) out.push(word);
  return out;
}

/** The folder holding a regular `factory-version`: `cwd` or one of the WALK_MAX folders above it. */
export function workspaceOf(cwd: string): string | undefined {
  if (!isAbsolute(cwd)) return undefined;
  let d = cwd;
  for (let n = 0; n <= WALK_MAX; n++) {
    if (lstatSync(join(d, "factory-version"), { throwIfNoEntry: false })?.isFile() === true) return d;
    const up = dirname(d);
    if (up === d) return undefined;
    d = up;
  }
  return undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The input's `cwd`, `permission_mode` and `tool_input.command`, as Q33 recorded them, or undefined when it has no such shape. */
function readInput(raw: string): { cwd: string; mode: unknown; command: string } | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObject(v) || typeof v.cwd !== "string" || !isObject(v.tool_input) || typeof v.tool_input.command !== "string") return undefined;
  return { cwd: v.cwd, mode: v.permission_mode, command: v.tool_input.command };
}

/** Leaves the token for `words` in `<config>/gate/`, through a temp file renamed into place; undefined when it can't. */
function leaveToken(workspace: string, words: readonly string[], io: HookIo): string | undefined {
  if (!isAbsolute(io.home)) return undefined;
  const { configRoot, dir } = tokenFolders(io.home);
  const name = tokenName(workspace, words);
  const tmp = join(dir, `.tmp.${process.pid}.${randomBytes(8).toString("hex")}`);
  try {
    if (!checkDir(dir, configRoot, "gate-unconfirmed")) return undefined;
    writeFileSync(tmp, String(io.nowMs()), { flag: "wx", mode: 0o600 });
    renameSync(tmp, join(dir, name));
    return name;
  } catch {
    rmSync(tmp, { force: true });
    return undefined;
  }
}

/** The hook's answer to the raw input `raw`, the token left first when it asks about a gated command alone. */
export function hookAnswer(raw: string, io: HookIo): HookAnswer {
  const input = readInput(raw);
  if (input === undefined) return { decision: GATED_TEXT.test(raw) ? "deny" : "none" };
  const { cwd, mode, command } = input;
  if (!namesGated(command)) return { decision: "none" };
  const workspace = workspaceOf(cwd);
  if (workspace === undefined) return { decision: "none" };
  if (command.includes("factory-gate")) return { decision: "deny" };
  if (typeof mode !== "string" || !PASSING_MODES.includes(mode)) return { decision: "deny" };
  const words = plainWords(command);
  if (words === undefined || !GATED_TOOLS.includes(words[0] ?? "")) return { decision: "ask" };
  const token = leaveToken(workspace, words, io);
  return token === undefined ? { decision: "ask" } : { decision: "ask", token };
}

/** What the hook prints for `raw`: an answer in Claude Code's `PreToolUse` form, or nothing. */
export function hookOutput(raw: string, io: HookIo): string {
  if (Buffer.byteLength(raw) > INPUT_MAX) return GATED_TEXT.test(raw) ? FIXED_DENY : "";
  const answer = hookAnswer(raw, io);
  if (answer.decision === "none") return "";
  if (answer.decision === "ask") return output("ask", REASONS.ask);
  const input = readInput(raw);
  if (input === undefined) return output("deny", REASONS.unread);
  if (input.command.includes("factory-gate")) return output("deny", REASONS.self);
  return output("deny", REASONS.mode(typeof input.mode === "string" ? input.mode : ""));
}

if (import.meta.main) {
  let out: string;
  try {
    out = hookOutput(readFileSync(0, "utf8"), { home: process.env.HOME ?? "", nowMs: () => Date.now() });
  } catch {
    out = FIXED_DENY;
  }
  process.stdout.write(out);
  process.exitCode = 0;
}
