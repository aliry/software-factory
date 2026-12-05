import { createHash, randomBytes } from "node:crypto";
import { lstatSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { toolRules } from "../init/permissions.ts";
import { FactoryError } from "./errors.ts";
import { escapeControls, escaped } from "./escape.ts";
import { checkDir, readRegular } from "./no-link.ts";
import { gateDir } from "./owner-paths.ts";
import { realpathLoose } from "./paths.ts";

/**
 * The owner gate (spec 5.4): a write the owner must approve happens only when the owner runs the
 * command in a terminal of their own and answers `y` there, or when the coordinator's own Claude
 * Code session calls it straight from its Bash tool with nothing that could approve it on its
 * behalf. Every refusal is 65 and ends with GATE_TAIL.
 */

export type Proc = { pid: number; ppid: number; tty: string; etimeS: number; command: string };
export type Caller = { kind: "session"; via: "ancestor" | "lease" | "tty"; chain: Proc[] } | { kind: "terminal" };
/** The approvers other than the owner that Q33 asks about (Task 1, R178). */
export type Approver = "permission-request" | "pre-tool-use-allow" | "pre-tool-use-defer" | "sandbox" | "permission-prompt-tool";
export type Lease = { pid: number; start: number };

export interface TtyIo {
  write(s: string): void;
  readLine(): string | undefined;
  close(): void;
}

export interface GateIo {
  /** The tool's own working folder (`process.cwd()`): with the hook shipped, it must walk up to the workspace. */
  cwd: string;
  ps(): string;
  selfPid: number;
  home: string;
  nowMs(): number;
  readText(path: string): string | undefined;
  openTty(): TtyIo | undefined;
  hookShipped?: boolean;
  approversHeld?: readonly Approver[];
}

/**
 * Whether the gate's PreToolUse hook ships (`bin/factory-gate`, `src/gate/hook.ts`): docs/verified-cli.md
 * Q33 records `hook: PASS` (Claude Code 2.1.336), so it does, and a call from a session needs its token.
 */
export const HOOK_SHIPPED: boolean = true;

/** How long the hook's token stands after the prompt that wrote it (point 3 (a)). */
export const TOKEN_MAX_AGE_MS = 600_000;

export const GATE_TAIL = "or run this command yourself, in a terminal with no Claude Code session; it will ask you there";
export const PASSING_MODES: readonly string[] = ["default", "acceptEdits", "plan"];
export const RUNNERS: readonly string[] = ["env", "command", "builtin", "exec", "eval", "nice", "nohup", "time", "timeout", "xargs", "find", "script", "sudo", "watch"];
export const SHELLS: readonly string[] = ["sh", "bash", "zsh", "dash", "ksh", "fish", "python", "python3", "node", "perl", "ruby", "osascript", "awk"];
export const SESSION_FLAGS: readonly string[] = ["--dangerously-*", "--allowedTools", "--allowed-tools", "--permission-mode"];

/**
 * The approvers docs/verified-cli.md Q33 (`other-approvers: RECORD`, Claude Code 2.1.336) records
 * `held by the ask`. `pre-tool-use-defer` wasn't run and `permission-prompt-tool` ran unanswered,
 * so neither is here.
 */
export const APPROVERS_HELD: readonly Approver[] = ["permission-request", "pre-tool-use-allow", "sandbox"];

/**
 * The file a "don't ask again" grant lands in when it isn't one of the three (c) reads. Q33 records
 * `dont-ask-file` as not checked, so there is none to read. When one is set, any grant there that
 * isn't a toolRules() rule, and a file there that doesn't parse, is refused (ruling (a)).
 */
export const GRANT_FILE: ((home: string, workspace: string) => string) | undefined = undefined;

function grantFile(): ((home: string, workspace: string) => string) | undefined {
  return GRANT_FILE;
}

const NOT_A_SESSION = new Set(["mcp", "plugin", "plugins", "config", "doctor", "update", "upgrade", "install", "migrate-installer", "setup-token", "auth"]);

function words(command: string): string[] {
  return command.split(/\s+/).filter((w) => w !== "");
}

function exeName(word: string | undefined): string {
  return basename((word ?? "").replace(/^-/, ""));
}

/**
 * Claude Code's own process (R158). docs/verified-cli.md Q33 records `chain: PASS` only; the rule
 * that verdict was judged by is `isClaude` in test/probes/claude-probes.ts: the executable `claude`,
 * a `claude/versions/` build, or any word naming `@anthropic-ai/claude-code`. This keeps the first
 * two and narrows on its own reading, not on a record: the package only as node's or bun's first
 * argument, and never a `claude` whose first argument is a subcommand in NOT_A_SESSION
 * (`claude mcp serve`).
 */
export const CLAUDE_CODE_PROCESS: ((p: Proc) => boolean) | undefined = (p) => {
  const w = words(p.command);
  const exe = (w[0] ?? "").replace(/^-/, "");
  let args: string[];
  if (basename(exe) === "claude" || /\/claude\/versions\/[^/]+$/.test(exe)) args = w.slice(1);
  else if (["node", "bun"].includes(basename(exe)) && (w[1] ?? "").includes("/@anthropic-ai/claude-code/")) args = w.slice(2);
  else return false;
  return !NOT_A_SESSION.has(args[0] ?? "");
};

/**
 * The Bash tool's shell (R158). docs/verified-cli.md records no shell form: Q33 holds `chain: PASS`
 * only and Q19 the program (`/bin/zsh`) only. The probe's `shell-form` answer (`shellFormOf` and
 * `q33ChainAnswers` in test/probes/claude-probes.ts) asked for a shell run with `-c`; this reads
 * that the same way: sh, bash, zsh or dash with `-c` among its leading options.
 */
export const BASH_TOOL_SHELL: (p: Proc) => boolean = (p) => {
  const w = words(p.command);
  if (!["sh", "bash", "zsh", "dash"].includes(exeName(w[0]))) return false;
  for (const word of w.slice(1)) {
    if (!word.startsWith("-") || word === "--") return false;
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(word)) return true;
  }
  return false;
};

/**
 * Whether a hook matcher covers the Bash tool (5.4 (c)), erring towards yes: none, `""` and `*`
 * cover; a list of names covers when one is `bash` in any case; anything else is read as a regular
 * expression that covers when it matches `Bash` anywhere or doesn't compile. Q33's `matcher` record
 * (`lowercase doesn't cover`, `anchored yes`) would only narrow this, so it changes nothing (R178).
 */
export function matcherCoversBash(matcher: string | undefined): boolean {
  if (matcher === undefined || matcher === "" || matcher === "*") return true;
  if (/^[A-Za-z0-9_\- ,|]+$/.test(matcher)) return matcher.split(/[|,]/).some((n) => n.trim().toLowerCase() === "bash");
  try {
    return new RegExp(matcher).test("Bash");
  } catch {
    return true;
  }
}

/**
 * A usage error (64) when an option comes before a gated subcommand (5.4 point 1). Only an argv
 * that starts with an option is read further: one that starts with a subcommand has it first, and a
 * gated name later is an option's value (`add --kind owner`).
 */
export function requireGatedFirst(argv: readonly string[], gated: readonly string[]): void {
  if (!(argv[0] ?? "").startsWith("-")) return;
  const at = argv.find((w) => gated.includes(w));
  if (at !== undefined) throw new FactoryError("usage", `${escaped(at)} must come first, before any option`, 64);
}

function seconds(etime: string): number {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime);
  if (m === null) return -1;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

/** The rows of `/bin/ps -ww -ax -o pid=,ppid=,tty=,etime=,command=`. */
export function parsePs(text: string): Proc[] {
  const out: Proc[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(line);
    if (m === null) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), tty: m[3] ?? "", etimeS: seconds(m[4] ?? ""), command: m[5] ?? "" });
  }
  return out;
}

function hasTty(tty: string): boolean {
  return tty !== "" && tty !== "??" && tty !== "-";
}

/**
 * The lease's process, alive as factory-briefing's process_alive judges it: its pid in the table,
 * started no later than 2 s after the lease's `start:`. With `loose`, a row whose elapsed time
 * can't be read counts too (who calls errs towards a session; the direct call doesn't).
 */
export function leaseProcess(table: Proc[], lease: Lease | undefined, nowS: number, loose = false): Proc | undefined {
  if (lease === undefined) return undefined;
  const p = table.find((x) => x.pid === lease.pid);
  if (p === undefined) return undefined;
  if (p.etimeS < 0) return loose ? p : undefined;
  return nowS - p.etimeS <= lease.start + 2 ? p : undefined;
}

/** Who calls the gate: self, then each parent up to pid 1, read from one `ps` table. */
export function whoCalls(table: Proc[], self: number, lease: Lease | undefined, nowS: number, o: { fallback?: boolean } = {}): Caller {
  const byPid = new Map(table.map((x) => [x.pid, x]));
  const me = byPid.get(self);
  if (me === undefined) return { kind: "session", via: "tty", chain: [] };
  const chain: Proc[] = [me];
  const seen = new Set([me.pid]);
  for (let at = me; at.pid !== 1; ) {
    const up = byPid.get(at.ppid);
    if (up === undefined || seen.has(up.pid)) break;
    chain.push(up);
    seen.add(up.pid);
    at = up;
  }
  const cc = o.fallback === true ? undefined : CLAUDE_CODE_PROCESS;
  const leaseP = leaseProcess(table, lease, nowS, true);
  const isCc = (x: Proc): boolean => cc !== undefined && cc(x);
  const nearest = chain.findIndex((x, i) => i > 0 && isCc(x));
  if (nearest > 0) return { kind: "session", via: "ancestor", chain: chain.slice(0, nearest + 1) };
  const atLease = leaseP === undefined ? -1 : chain.findIndex((x, i) => i > 0 && x.pid === leaseP.pid);
  if (atLease > 0) return { kind: "session", via: "lease", chain: chain.slice(0, atLease + 1) };
  if (hasTty(me.tty) && table.some((x) => x.tty === me.tty && (isCc(x) || x.pid === leaseP?.pid))) return { kind: "session", via: "tty", chain };
  return { kind: "terminal" };
}

/**
 * (b): a session's call is direct only when the Bash tool's shell alone stands between the tool and
 * the Claude Code process, and that process is the lease's live one (hook or not, R179). Under
 * R158's fallback the chain is read up to the lease's process instead.
 */
export function directCall(caller: Caller, leaseProc: Proc | undefined, o: { fallback?: boolean } = {}): "direct" | "wrapped" | "not-the-lease" {
  const fallback = o.fallback === true || CLAUDE_CODE_PROCESS === undefined;
  if (caller.kind !== "session") return "wrapped";
  if (caller.via === "tty") return fallback ? "not-the-lease" : "wrapped";
  if (caller.via === "lease" && !fallback) return "wrapped";
  const [, shell, top] = caller.chain;
  if (caller.chain.length !== 3 || shell === undefined || top === undefined || !BASH_TOOL_SHELL(shell)) return "wrapped";
  return leaseProc !== undefined && top.pid === leaseProc.pid ? "direct" : "not-the-lease";
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function lineOf(text: string, needle: string): number {
  const i = text.split("\n").findIndex((l) => l.includes(needle));
  return i < 0 ? 1 : i + 1;
}

function held(name: Approver, o: { hookShipped: boolean; approversHeld: readonly Approver[] }): boolean {
  return o.hookShipped && o.approversHeld.includes(name);
}

/** Why an allow rule could approve a gated write while the hook isn't shipped, or undefined. */
function broadRule(rule: string): string | undefined {
  const m = /^Bash(?:\((.*)\))?$/s.exec(rule);
  if (m === null) return undefined;
  if (m[1] === undefined) return "allows every command";
  const body = m[1].replace(/:\*$/, "").trim();
  if (body === "" || body === "*") return "allows every command";
  const [first = "", ...rest] = words(body);
  if (first.includes("*")) return "allows any program";
  if (RUNNERS.includes(basename(first))) return "allows a program that runs another";
  if (SHELLS.includes(basename(first)) && rest.every((w) => w.startsWith("-") || w.includes("*"))) return "allows a shell or interpreter any script";
  return undefined;
}

/**
 * (c) on the settings files: what in each file's `permissions`, `hooks` and `sandbox` could approve
 * the write without the owner, each as `<path>:<line>: <what>`. Each file's mode is read alone
 * (Q33 records no precedence); the sandbox keys are merged across the files.
 */
export function settingsProblems(
  files: { path: string; text: string | undefined; grants?: boolean }[],
  o: { hookShipped: boolean; generated: readonly string[]; approversHeld: readonly Approver[] },
): string[] {
  const out: string[] = [];
  const enabled: { path: string; line: number }[] = [];
  let autoFalse = false;
  let autoTrue = false;
  for (const f of files) {
    if (f.text === undefined) continue;
    const text = f.text;
    const at = (needle: string, what: string): void => {
      out.push(`${escapeControls(f.path)}:${lineOf(text, needle)}: ${what}`);
    };
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      out.push(`${escapeControls(f.path)}:1: doesn't parse`);
      continue;
    }
    if (!isObject(json)) {
      out.push(`${escapeControls(f.path)}:1: isn't an object`);
      continue;
    }
    const { permissions, hooks, sandbox } = json;
    if (permissions !== undefined) {
      if (!isObject(permissions)) at(`"permissions"`, "permissions isn't an object");
      else {
        const mode = permissions.defaultMode;
        if (mode !== undefined) {
          const passing = typeof mode === "string" && (PASSING_MODES.includes(mode) || (mode === "dontAsk" && o.hookShipped));
          if (!passing) at(`"defaultMode"`, `defaultMode ${escapeControls(String(JSON.stringify(mode)))} lets the session go on without asking`);
        }
        const allow = permissions.allow;
        if (allow !== undefined) {
          if (!Array.isArray(allow)) at(`"allow"`, "permissions.allow isn't a list");
          else
            for (const rule of allow) {
              if (typeof rule !== "string") {
                at(`"allow"`, "permissions.allow holds a rule that isn't text");
                continue;
              }
              if (o.generated.includes(rule)) continue;
              const needle = JSON.stringify(rule);
              if (f.grants === true) at(needle, `the grant ${escapeControls(rule)} isn't one the factory made`);
              else if (/factory-(bar|memory|gate)/i.test(rule)) at(needle, `the rule ${escapeControls(rule)} allows a gated tool in a form the factory doesn't make`);
              else if (!o.hookShipped) {
                const why = broadRule(rule);
                if (why !== undefined) at(needle, `the rule ${escapeControls(rule)} ${why}`);
              }
            }
        }
      }
    }
    if (f.grants === true) continue;
    if (hooks !== undefined) {
      if (!isObject(hooks)) at(`"hooks"`, "hooks isn't an object");
      else
        for (const [event, needs] of [
          ["PermissionRequest", ["permission-request"]],
          ["PreToolUse", ["pre-tool-use-allow", "pre-tool-use-defer"]],
        ] as const) {
          const entries = hooks[event];
          if (entries === undefined) continue;
          if (!Array.isArray(entries)) {
            at(`"${event}"`, `hooks.${event} isn't a list`);
            continue;
          }
          const covers = entries.some((e) => !isObject(e) || (e.matcher !== undefined && typeof e.matcher !== "string") || matcherCoversBash(e.matcher as string | undefined));
          if (covers && !needs.every((n) => held(n, o))) at(`"${event}"`, `a ${event} hook covers Bash and could answer for the owner`);
        }
    }
    if (sandbox !== undefined) {
      if (!isObject(sandbox)) at(`"sandbox"`, "sandbox isn't an object");
      else {
        if (sandbox.enabled === true) enabled.push({ path: f.path, line: lineOf(text, `"enabled"`) });
        if (sandbox.autoAllowBashIfSandboxed === false) autoFalse = true;
        if (sandbox.autoAllowBashIfSandboxed === true) autoTrue = true;
      }
    }
  }
  if (!(autoFalse && !autoTrue) && !held("sandbox", o))
    for (const e of enabled) out.push(`${escapeControls(e.path)}:${e.line}: the sandbox is on and may allow Bash without asking (sandbox.autoAllowBashIfSandboxed isn't false)`);
  return out;
}

/**
 * (c) on the ancestors' arguments (self's parent up to pid 1, from the same `ps` read): the flags
 * that could approve the write. `--settings` counts on a Claude Code process (on any ancestor under
 * the fallback); the command text of the Bash tool's shell is read too, erring towards refusing.
 */
export function sessionFlagProblems(ancestors: Proc[], o: { hookShipped: boolean; approversHeld: readonly Approver[]; fallback?: boolean }): string[] {
  const out: string[] = [];
  const cc = o.fallback === true ? undefined : CLAUDE_CODE_PROCESS;
  for (const p of ancestors) {
    const isCc = cc === undefined ? o.fallback === true || CLAUDE_CODE_PROCESS === undefined : cc(p);
    const w = words(p.command);
    const who = `process ${p.pid} (${escaped(exeName(w[0]))})`;
    w.forEach((word, i) => {
      const [flag = "", value] = word.split(/=(.*)/s);
      if (flag === "--settings" && isCc) out.push(`${who}: --settings loads settings the gate doesn't read`);
      if (flag === "--permission-prompt-tool" && !held("permission-prompt-tool", o)) out.push(`${who}: --permission-prompt-tool could answer for the owner`);
      if (o.hookShipped) return;
      if (flag.startsWith("--") && flag.includes("dangerously")) out.push(`${who}: ${escapeControls(flag)} skips the owner's ask`);
      if (flag === "--allowedTools" || flag === "--allowed-tools") out.push(`${who}: ${flag} could allow the tool without asking`);
      if (flag === "--permission-mode") {
        const mode = value ?? w[i + 1] ?? "";
        if (!PASSING_MODES.includes(mode)) out.push(`${who}: --permission-mode ${escaped(mode)} lets the session go on without asking`);
      }
    });
  }
  return out;
}

function refuse(code: string, body: string): FactoryError {
  return new FactoryError(code, `${body}; ${GATE_TAIL}`, 65);
}

/** How many folders up from a `cwd` the workspace walk looks, as `bin/factory-gate`'s does. */
export const WALK_MAX = 64;

/**
 * The factory workspace `cwd` is in: the folder holding a regular `factory-version`, `cwd` or one of
 * the WALK_MAX folders above it. `none` when the walk reaches `/` (or `cwd` isn't absolute); `deep`
 * when it ends at its bound first, which the hook and the gate both refuse rather than read as none.
 */
export function findWorkspace(cwd: string): { kind: "found"; root: string } | { kind: "none" } | { kind: "deep" } {
  if (!isAbsolute(cwd)) return { kind: "none" };
  let d = cwd;
  for (let n = 0; n <= WALK_MAX; n++) {
    if (lstatSync(join(d, "factory-version"), { throwIfNoEntry: false })?.isFile() === true) return { kind: "found", root: d };
    const up = dirname(d);
    if (up === d) return { kind: "none" };
    d = up;
  }
  return { kind: "deep" };
}

/**
 * The name of the hook's token for a command (point 3 (a)): the sha256, in hex, of the workspace's
 * real path and the command's words (its tool's name first), joined by NUL.
 */
export function tokenName(workspace: string, words: readonly string[]): string {
  return createHash("sha256").update([realpathLoose(workspace), ...words].join("\0")).digest("hex");
}

/** The owner's config folder, realpathed, and its `gate/`, for `home`. */
export function tokenFolders(home: string): { configRoot: string; dir: string } {
  const configRoot = realpathLoose(join(home, ".config", "software-factory"));
  return { configRoot, dir: gateDir({ configRoot }) };
}

/**
 * Takes the hook's token for `words` (point 3 (a)): moves it aside under a name of its own, so no
 * other call takes it too, reads it there as a regular file with one name, and deletes it. Fresh
 * when its time is no later than now and no more than TOKEN_MAX_AGE_MS before it. A `gate/` or a
 * token that is a link is no token, and is said why.
 */
function takeToken(workspace: string, words: readonly string[], io: GateIo): { fresh: boolean; why?: string } {
  try {
    const { configRoot, dir } = tokenFolders(io.home);
    if (!checkDir(dir, configRoot, "gate-unconfirmed")) return { fresh: false };
    const taken = join(dir, `.taken.${process.pid}.${randomBytes(8).toString("hex")}`);
    try {
      renameSync(join(dir, tokenName(workspace, words)), taken);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { fresh: false };
      throw e;
    }
    try {
      const text = readRegular(taken, configRoot, "gate-unconfirmed");
      const m = /^(0|[1-9][0-9]{0,15})\n?$/.exec(text ?? "");
      if (m === null) return { fresh: false };
      const age = io.nowMs() - Number(m[1]);
      return { fresh: age >= 0 && age <= TOKEN_MAX_AGE_MS };
    } finally {
      rmSync(taken, { force: true });
    }
  } catch (e) {
    return { fresh: false, why: e instanceof Error ? e.message : String(e) };
  }
}

function unconfirmed(why: string | undefined): FactoryError {
  const also = why === undefined ? "" : ` (${escapeControls(why)})`;
  return new FactoryError(
    "gate-unconfirmed",
    `no fresh token for this command (a yes given more than 10 minutes after the prompt counts as none)${also}: ask again, ${GATE_TAIL}`,
    65,
  );
}

function readLease(workspace: string): { lease?: Lease; session?: string; error?: string } {
  const root = realpathLoose(workspace);
  let text: string | undefined;
  try {
    text = readRegular(join(root, "coordinator.lease"), root, "gate-wrapped");
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (text === undefined) return { error: "there is no coordinator.lease" };
  const m = /^session: ([A-Za-z0-9-]{1,128}|-)\npid: ([1-9][0-9]{0,9})\nstart: (0|[1-9][0-9]{0,11})\nsince: ([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2})\n$/.exec(text);
  if (m === null) return { error: "coordinator.lease doesn't parse" };
  return { lease: { pid: Number(m[2]), start: Number(m[3]) }, session: m[1] };
}

/**
 * The workspace the hook keyed this call's token to: the one `cwd` walks up to, as the hook walks
 * its input's cwd. None when the walk finds none, or `cwd` holds a character JSON escapes (a double
 * quote, a backslash, a control), whose hook input the shim can't read.
 */
function hookWorkspace(cwd: string): string | undefined {
  if (/["\\\u0000-\u001f]/.test(cwd)) return undefined;
  try {
    const at = findWorkspace(cwd);
    return at.kind === "found" ? at.root : undefined;
  } catch {
    return undefined;
  }
}

/** What `spendToken` took: the hook's token for `argv` in `root`, and whether it was fresh. */
export type SpentToken = { readonly root?: string; readonly argv: readonly string[]; readonly token?: { fresh: boolean; why?: string } };

/**
 * Takes the hook's token for `argv` (the tool's name first) from the workspace the tool's cwd walks
 * up to, once the hook ships. Every owner-gated command calls it first, before any refusal of its
 * own, terminal and session calls alike, so a yes given for a call that is then refused can't be
 * used again by the same words; `gatedWrite` is handed what it took. It never throws.
 */
export function spendToken(argv: readonly string[], io: GateIo): SpentToken {
  if (!(io.hookShipped ?? HOOK_SHIPPED)) return { argv };
  const root = hookWorkspace(io.cwd);
  return root === undefined ? { argv } : { root, argv, token: takeToken(root, argv, io) };
}

/** The token `spent` took, when it is the one for `workspace` and `argv`. */
function spentFor(spent: SpentToken | undefined, workspace: string, argv: readonly string[]): { fresh: boolean; why?: string } | undefined {
  if (spent?.token === undefined || spent.root === undefined || realpathLoose(spent.root) !== realpathLoose(workspace)) return undefined;
  if (spent.argv.length !== argv.length || spent.argv.some((w, i) => w !== argv[i])) return undefined;
  return spent.token;
}

/**
 * Writes through `req.write` when the owner's gate lets it, else throws a `gate-*` FactoryError (65).
 * `req.argv` is the command's words as the hook splits them, the tool's name first
 * (`["factory-bar", "waive", …]`): a call from a session, once the hook ships, has its token for
 * exactly those words taken before anything else can refuse, so every such call spends it. The
 * command took it first with `spendToken` when it hands over `req.spent`; else it is taken here.
 */
export function gatedWrite(req: { workspace: string; argv: readonly string[]; block: string; write: () => void; spent?: SpentToken }, io: GateIo): void {
  const table = parsePs(io.ps());
  const nowS = Math.floor(io.nowMs() / 1000);
  const hookShipped = io.hookShipped ?? HOOK_SHIPPED;
  const approversHeld = io.approversHeld ?? APPROVERS_HELD;
  const read = readLease(req.workspace);
  const caller = whoCalls(table, io.selfPid, read.lease, nowS);

  if (caller.kind === "terminal") {
    const tty = io.openTty();
    if (tty === undefined) throw refuse("gate-no-terminal", "no terminal to ask the owner on");
    let answer: string | undefined;
    try {
      for (const line of req.block.replace(/\n$/, "").split("\n")) tty.write(`${escapeControls(line)}\n`);
      tty.write("Write this? [y/N] ");
      answer = tty.readLine();
    } finally {
      tty.close();
    }
    if (answer?.replace(/\r$/, "") !== "y") throw refuse("gate-declined", "the owner didn't answer y, so nothing was written");
    req.write();
    return;
  }

  let token = hookShipped ? (spentFor(req.spent, req.workspace, req.argv) ?? takeToken(req.workspace, req.argv, io)) : undefined;
  if (token?.fresh === true) {
    // A backstop: the hook judged this call by its input's cwd (walked physically; one the shim can't
    // read is denied). The token counts only from a working folder inside the workspace it writes to,
    // whose path holds no character JSON escapes; `cd <ws> && …` from outside every workspace still
    // passes here (Known residual 2).
    const at = hookWorkspace(io.cwd);
    if (at === undefined || realpathLoose(at) !== realpathLoose(req.workspace))
      token = { fresh: false, why: "this call's working folder isn't inside the workspace it writes to, or its path holds a double quote, a backslash or a control character, so the hook can't see it there; run it from the workspace" };
  }
  const kind = directCall(caller, leaseProcess(table, read.lease, nowS));
  if (kind === "wrapped")
    throw refuse("gate-wrapped", "this call reaches the gate through another program, a background job or another terminal, not straight from the session's Bash tool");
  if (kind === "not-the-lease") {
    const whose = read.lease !== undefined ? `the lease names session ${escaped(read.session ?? "-")}, pid ${read.lease.pid}` : escapeControls(read.error ?? "");
    throw refuse(
      "gate-wrapped",
      `this call doesn't come from the coordinator's own session (${whose}); the owner can move the gate to this session with factory-briefing --take-lease, which takes it from the coordinator's; run it only when they say the other session is gone`,
    );
  }

  const files: { path: string; text: string | undefined; grants?: boolean }[] = [
    join(req.workspace, ".claude", "settings.json"),
    join(req.workspace, ".claude", "settings.local.json"),
    join(io.home, ".claude", "settings.json"),
  ].map((path) => ({ path, text: io.readText(path) }));
  const grants = grantFile();
  if (grants !== undefined) {
    const path = grants(io.home, req.workspace);
    files.push({ path, text: io.readText(path) ?? "", grants: true });
  }
  const self = table.find((x) => x.pid === io.selfPid);
  const chain = self === undefined ? [] : whoChain(table, self);
  const problems = [
    ...settingsProblems(files, { hookShipped, generated: toolRules(), approversHeld }),
    ...sessionFlagProblems(chain, { hookShipped, approversHeld }),
  ];
  if (problems.length > 0) throw refuse("gate-preapproved", `this session could approve the write without the owner: ${problems.join("; ")}`);
  if (token !== undefined && !token.fresh) throw unconfirmed(token.why);
  req.write();
}

/** Self's ancestors, its parent up to pid 1. */
function whoChain(table: Proc[], self: Proc): Proc[] {
  const byPid = new Map(table.map((x) => [x.pid, x]));
  const out: Proc[] = [];
  const seen = new Set([self.pid]);
  for (let at = self; at.pid !== 1; ) {
    const up = byPid.get(at.ppid);
    if (up === undefined || seen.has(up.pid)) break;
    out.push(up);
    seen.add(up.pid);
    at = up;
  }
  return out;
}
