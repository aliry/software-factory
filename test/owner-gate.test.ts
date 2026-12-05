import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../src/lib/errors.ts";
import { realGateIo } from "../src/lib/gate-io.ts";
import { toolRules } from "../src/init/permissions.ts";
import {
  APPROVERS_HELD,
  BASH_TOOL_SHELL,
  CLAUDE_CODE_PROCESS,
  GATE_TAIL,
  GRANT_FILE,
  HOOK_SHIPPED,
  PASSING_MODES,
  RUNNERS,
  SESSION_FLAGS,
  SHELLS,
  TOKEN_MAX_AGE_MS,
  directCall,
  gatedWrite,
  matcherCoversBash,
  parsePs,
  requireGatedFirst,
  sessionFlagProblems,
  settingsProblems,
  spendToken,
  tokenName,
  whoCalls,
} from "../src/lib/owner-gate.ts";
import type { Approver, GateIo, Proc } from "../src/lib/owner-gate.ts";
import { FakeTty, gateTables, proc, psText } from "./helpers/gate-fakes.ts";
import { tempDir } from "./helpers/tmp.ts";

const NOW = 1_800_000_000;
const HOME = "/fake-owner-root";
const ALL: Approver[] = ["permission-request", "pre-tool-use-allow", "pre-tool-use-defer", "sandbox", "permission-prompt-tool"];

const p = proc;

// The process table in the forms Q33's chain records (docs/verified-cli.md, Q33; Q19): the session's
// Claude Code process, the Bash tool's shell (`zsh -c -l …`), and the tool, the factory's node.
const { LAUNCHD, TERMINAL, LOGIN, ZSH, CLAUDE, SHELL, SELF, BASE, direct: DIRECT } = gateTables("factory-bar waive x", "node /opt/plugin/src/bar/cli.ts waive x");
const LEASE = { pid: 800, start: NOW - 600 };

/** `table` with `procs` put in place of the rows of the same pid, or added. */
function with_(table: Proc[], ...procs: Proc[]): Proc[] {
  const pids = new Set(procs.map((x) => x.pid));
  return [...table.filter((x) => !pids.has(x.pid)), ...procs];
}

/** `table` with the processes `between` put between the Bash tool's shell and the tool, in that order, nearest the shell first. */
function wrapped(...between: string[]): Proc[] {
  const rows = between.map((c, k) => p(930 + k, k === 0 ? 900 : 930 + k - 1, "ttys003", 0, c));
  return [...BASE, SHELL, ...rows, { ...SELF, ppid: rows.at(-1)?.pid ?? 900 }];
}

function workspaceWith(t: Parameters<typeof tempDir>[0], lease: string | null = `session: abc\npid: ${LEASE.pid}\nstart: ${LEASE.start}\nsince: 2027-01-15 08:00\n`): string {
  const ws = tempDir(t);
  if (lease !== null) writeFileSync(join(ws, "coordinator.lease"), lease);
  return ws;
}

type Where = "ws" | "local" | "user";
const WHERE: Where[] = ["ws", "local", "user"];

/** The owner's home for a gate call in `ws`: its `~/.config/software-factory/gate/` holds the hook's tokens. */
function homeOf(ws: string): string {
  return join(ws, ".owner-home");
}

function gateDirOf(ws: string): string {
  return join(homeOf(ws), ".config", "software-factory", "gate");
}

function pathOf(ws: string, w: Where): string {
  return w === "ws" ? join(ws, ".claude", "settings.json") : w === "local" ? join(ws, ".claude", "settings.local.json") : join(homeOf(ws), ".claude", "settings.json");
}

/** The words of the gated command every gate() call makes, its tool's name first, as the hook splits them. */
const ARGV = ["factory-bar", "waive", "--said", "ok"];

/** Leaves the hook's token for `words` in `ws`'s gate folder, dated `atMs`. */
function leaveToken(ws: string, atMs: number, words: readonly string[] = ARGV): string {
  mkdirSync(gateDirOf(ws), { recursive: true, mode: 0o700 });
  const file = join(gateDirOf(ws), tokenName(ws, words));
  writeFileSync(file, String(atMs));
  return file;
}

interface Gate {
  table?: Proc[];
  files?: Partial<Record<Where, string>>;
  hookShipped?: boolean;
  approversHeld?: readonly Approver[];
  tty?: FakeTty | "none";
  self?: number;
  /** A fresh token for ARGV is left before the call unless this is false. */
  token?: boolean;
  /** The tool's own working folder; the workspace by default. */
  cwd?: string;
}

interface Outcome {
  code?: string;
  message?: string;
  written: number;
  psReads: number;
}

/** gatedWrite on a fake GateIo; every refusal is checked to be 65, to end with GATE_TAIL, and to have written nothing. */
function gate(ws: string, g: Gate = {}): Outcome {
  let written = 0;
  let psReads = 0;
  const texts = new Map<string, string>();
  for (const w of WHERE) {
    const text = g.files?.[w];
    if (text !== undefined) texts.set(pathOf(ws, w), text);
  }
  writeFileSync(join(ws, "factory-version"), "version: 0.5.0\n");
  const io: GateIo = {
    cwd: g.cwd ?? ws,
    ps: () => {
      psReads++;
      return psText(g.table ?? DIRECT);
    },
    selfPid: g.self ?? 950,
    home: homeOf(ws),
    nowMs: () => NOW * 1000 + 400,
    readText: (path) => texts.get(path),
    openTty: () => (g.tty === "none" ? undefined : (g.tty ?? new FakeTty("n"))),
  };
  if (g.hookShipped !== undefined) io.hookShipped = g.hookShipped;
  if (g.approversHeld !== undefined) io.approversHeld = g.approversHeld;
  if (g.token !== false) leaveToken(ws, NOW * 1000 + 400);
  try {
    gatedWrite({ workspace: ws, argv: ARGV, block: "# Waivers: x\n- items: scenarios\n", write: () => void written++ }, io);
  } catch (e) {
    assert.ok(e instanceof FactoryError, String(e));
    assert.match(e.code, /^gate-/);
    assert.equal(e.exitCode, 65);
    assert.ok(e.message.endsWith(GATE_TAIL), e.message);
    assert.equal(written, 0);
    return { code: e.code, message: e.message, written, psReads };
  }
  return { written, psReads };
}

function preapproved(o: Outcome, ...names: string[]): void {
  assert.equal(o.code, "gate-preapproved", o.message ?? "");
  for (const n of names) assert.ok(o.message?.includes(n), `${o.message} names ${n}`);
}

function writes(o: Outcome): void {
  assert.equal(o.code, undefined, o.message ?? "");
  assert.equal(o.written, 1);
}

const settings = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

// ---------------------------------------------------------------------------------------------
// Usage, the table and the constants

test("requireGatedFirst: a gated subcommand after an option is usage (64); first, as an option's value, or none, passes", () => {
  assert.throws(
    () => requireGatedFirst(["--workspace", "w", "waive", "--said", "ok"], ["waive"]),
    (e: unknown) => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64,
  );
  assert.throws(() => requireGatedFirst(["--workspace", "w", "owner", "add"], ["owner"]), (e: unknown) => e instanceof FactoryError && e.exitCode === 64);
  requireGatedFirst(["add", "--kind", "owner", "--owner-inferred"], ["owner"]);
  requireGatedFirst(["show", "--work", "waive"], ["waive"]);
  requireGatedFirst(["waive", "--workspace", "w", "--said", "ok"], ["waive"]);
  requireGatedFirst(["show", "--workspace", "w"], ["waive"]);
});

test("parsePs reads ps's pid, ppid, tty, elapsed time and command, and skips what isn't a row", () => {
  const rows = parsePs(
    [
      "    1     0 ??         12-01:02:03 /sbin/launchd",
      "  800   500 ttys003       01:02:03 claude --resume",
      "  900   800 ??              05:03 /bin/zsh -c -l eval 'a  b'",
      "",
      "garbage line",
    ].join("\n"),
  );
  assert.deepEqual(rows, [
    p(1, 0, "??", 12 * 86400 + 3723, "/sbin/launchd"),
    p(800, 500, "ttys003", 3723, "claude --resume"),
    p(900, 800, "??", 303, "/bin/zsh -c -l eval 'a  b'"),
  ]);
});

test("the constants: the hook shipped, the lists of the spec, and the approvers Q33 recorded held", () => {
  assert.equal(HOOK_SHIPPED, true);
  assert.equal(TOKEN_MAX_AGE_MS, 600_000);
  assert.equal(GATE_TAIL, "or run this command yourself, in a terminal with no Claude Code session; it will ask you there");
  assert.deepEqual([...PASSING_MODES], ["default", "acceptEdits", "plan"]);
  assert.deepEqual([...RUNNERS], ["env", "command", "builtin", "exec", "eval", "nice", "nohup", "time", "timeout", "xargs", "find", "script", "sudo", "watch"]);
  assert.deepEqual([...SHELLS], ["sh", "bash", "zsh", "dash", "ksh", "fish", "python", "python3", "node", "perl", "ruby", "osascript", "awk"]);
  assert.deepEqual([...SESSION_FLAGS], ["--dangerously-*", "--allowedTools", "--allowed-tools", "--permission-mode"]);
  assert.equal(GRANT_FILE, undefined);
  assert.ok(CLAUDE_CODE_PROCESS !== undefined);
});

test("the pins: APPROVERS_HELD and matcherCoversBash follow Q33's record in docs/verified-cli.md", () => {
  const doc = readFileSync(new URL("../docs/verified-cli.md", import.meta.url), "utf8");
  const q33 = doc.slice(doc.indexOf("## Q33."), doc.indexOf("## Q34."));
  const block = q33.slice(q33.indexOf("**Verdict"));
  assert.ok(block.startsWith("**Verdict"), "Q33 has a verdict block");
  const held = [...block.matchAll(/^ {2}- ([a-z-]+): held by the ask$/gm)].map((m) => m[1]);
  if (/^- other-approvers: NOT YET RUN$/m.test(block)) assert.deepEqual([...APPROVERS_HELD], []);
  else assert.match(block, /^- other-approvers: RECORD$/m);
  assert.deepEqual([...APPROVERS_HELD].sort(), held.sort());
  for (const a of APPROVERS_HELD) assert.ok(ALL.includes(a));
  const m = /^- matcher: lowercase (covers|doesn't cover); anchored (yes|no)$/m.exec(block);
  if (m !== null) {
    if (m[1] === "covers") assert.equal(matcherCoversBash("bash"), true);
    if (m[2] === "no") assert.equal(matcherCoversBash("Bas"), true);
  } else assert.match(block, /^- matcher: NOT YET RUN$/m);
});

test("CLAUDE_CODE_PROCESS tells Claude Code by its executable and arguments, never the name alone; BASH_TOOL_SHELL is a shell's -c", () => {
  const cc = CLAUDE_CODE_PROCESS;
  assert.ok(cc !== undefined);
  const is = (c: string): boolean => cc(p(10, 1, "??", 1, c));
  assert.equal(is("claude"), true);
  assert.equal(is("claude --resume"), true);
  assert.equal(is("/opt/someone/.local/bin/claude -p --model sonnet"), true);
  assert.equal(is("/opt/someone/.local/share/claude/versions/2.1.336 -p --model sonnet"), true);
  assert.equal(is("node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume"), true);
  assert.equal(is("claude mcp serve"), false);
  assert.equal(is("claude plugin tag ."), false);
  assert.equal(is("/usr/bin/python3 /opt/scripts/claude"), false);
  assert.equal(is("claude-helper --resume"), false);
  assert.equal(is("/bin/zsh -c claude"), false);
  const sh = (c: string): boolean => BASH_TOOL_SHELL(p(10, 1, "??", 1, c));
  assert.equal(sh("/bin/zsh -c -l source x && eval 'factory-bar waive x'"), true);
  assert.equal(sh("/bin/bash -c eval x"), true);
  assert.equal(sh("-zsh -lc x"), true);
  assert.equal(sh("sh x.sh"), false);
  assert.equal(sh("/bin/zsh -l"), false);
  assert.equal(sh("python3 -c import os"), false);
  assert.equal(sh("timeout 5 sh -c x"), false);
});

// ---------------------------------------------------------------------------------------------
// Who calls

test("who calls: a Claude Code ancestor is a session, its chain from the tool to it", () => {
  const c = whoCalls(DIRECT, 950, LEASE, NOW);
  assert.deepEqual(c, { kind: "session", via: "ancestor", chain: [SELF, SHELL, CLAUDE] });
  const versions = p(800, 500, "ttys003", 600, "/opt/someone/.local/share/claude/versions/2.1.336");
  assert.equal(whoCalls(with_(DIRECT, versions), 950, undefined, NOW).kind, "session");
});

test("who calls: a process named claude with other arguments, or another program called claude, isn't Claude Code", () => {
  for (const command of ["claude mcp serve", "/usr/bin/python3 /opt/scripts/claude"]) {
    const table = with_(DIRECT, p(800, 500, "ttys009", 600, command), { ...SHELL, tty: "ttys004" }, { ...SELF, tty: "ttys004" }, { ...ZSH, tty: "ttys009" });
    assert.deepEqual(whoCalls(table, 950, undefined, NOW), { kind: "terminal" }, command);
  }
});

test("who calls: the lease's live process is a session, on its own and as the chain's end under the fallback", () => {
  const helper = p(800, 500, "ttys003", 600, "/opt/helper/session-host");
  const c = whoCalls(with_(DIRECT, helper), 950, LEASE, NOW);
  assert.equal(c.kind, "session");
  assert.equal(c.kind === "session" ? c.via : "", "lease");
  const f = whoCalls(DIRECT, 950, LEASE, NOW, { fallback: true });
  assert.deepEqual(f, { kind: "session", via: "lease", chain: [SELF, SHELL, CLAUDE] });
});

test("who calls: a process holding only a Claude Code process's or the lease's tty is a session", () => {
  const detached = [...BASE, { ...SELF, ppid: 1 }];
  const c = whoCalls(detached, 950, undefined, NOW);
  assert.equal(c.kind === "session" ? c.via : c.kind, "tty");
  const helper = p(800, 500, "ttys005", 600, "/opt/helper/session-host");
  const onLeaseTty = [LAUNCHD, helper, p(950, 1, "ttys005", 0, SELF.command)];
  const l = whoCalls(onLeaseTty, 950, LEASE, NOW);
  assert.equal(l.kind === "session" ? l.via : l.kind, "tty");
});

test("who calls: the lease's process gone and its pid reused by a later process isn't it; within the 2 s margin it is", () => {
  const reused = (etimeS: number): Proc[] => [LAUNCHD, p(800, 1, "ttys005", etimeS, "/usr/libexec/somed"), p(950, 1, "ttys005", 0, SELF.command)];
  assert.deepEqual(whoCalls(reused(597), 950, LEASE, NOW), { kind: "terminal" });
  assert.equal(whoCalls(reused(598), 950, LEASE, NOW).kind, "session");
});

test("who calls: a tree with no Claude Code and no lease's process, on another tty, is the owner's terminal", () => {
  const own = [LAUNCHD, TERMINAL, p(460, 400, "ttys007", 900, "login -pf someone"), p(510, 460, "ttys007", 900, "-zsh"), p(950, 510, "ttys007", 0, SELF.command)];
  assert.deepEqual(whoCalls([...own, CLAUDE], 950, LEASE, NOW), { kind: "terminal" });
});

// ---------------------------------------------------------------------------------------------
// (b) The direct call

test("(b): a direct call passes; timeout, sh x.sh, xargs, python3's subprocess and git between are gate-wrapped", (t) => {
  const ws = workspaceWith(t);
  assert.equal(directCall(whoCalls(DIRECT, 950, LEASE, NOW), CLAUDE), "direct");
  writes(gate(ws));
  const cases: string[][] = [
    ["timeout 5 factory-bar waive x"],
    ["sh x.sh"],
    ["xargs factory-bar"],
    ["python3 -c import subprocess; subprocess.run(['factory-bar', 'waive'])"],
    ["git -c alias.x=!factory-bar waive x x", "sh -c factory-bar waive x"],
  ];
  for (const between of cases) {
    const table = wrapped(...between);
    assert.equal(directCall(whoCalls(table, 950, LEASE, NOW), CLAUDE), "wrapped", between.join(" / "));
    const o = gate(ws, { table });
    assert.equal(o.code, "gate-wrapped", between.join(" / "));
  }
});

test("(b): a backgrounded subshell, its parent gone but the session's tty kept, is gate-wrapped, never the terminal path", (t) => {
  const ws = workspaceWith(t);
  const sub = p(940, 1, "ttys003", 0, "/bin/zsh -c -l eval '(factory-bar waive x) &'");
  const table = [...BASE, sub, { ...SELF, ppid: 940 }];
  const tty = new FakeTty("y");
  const o = gate(ws, { table, tty });
  assert.equal(o.code, "gate-wrapped");
  assert.equal(tty.reads, 0);
  assert.equal(tty.out, "");
});

test("(b), hook or not: a direct call from another Claude Code session, or one with the lease's pid but another start, is gate-wrapped naming --take-lease", (t) => {
  const ws = workspaceWith(t);
  const other = [...BASE, p(1800, 500, "ttys003", 300, "claude"), { ...SHELL, ppid: 1800 }, SELF];
  const later = workspaceWith(t, `session: abc\npid: 800\nstart: ${NOW - 6000}\nsince: 2027-01-15 08:00\n`);
  for (const hookShipped of [false, true]) {
    for (const [w, table] of [[ws, other], [later, DIRECT]] as const) {
      const o = gate(w, { table, hookShipped, approversHeld: ALL });
      assert.equal(o.code, "gate-wrapped");
      assert.match(o.message ?? "", /the coordinator's own session/);
      assert.ok(
        o.message?.endsWith(
          `the owner can move the gate to this session with factory-briefing --take-lease, which takes it from the coordinator's; run it only when they say the other session is gone; ${GATE_TAIL}`,
        ),
        o.message ?? "",
      );
    }
    writes(gate(ws, { hookShipped, approversHeld: ALL }));
  }
  assert.equal(directCall(whoCalls(other, 950, LEASE, NOW), CLAUDE), "not-the-lease");
  assert.equal(directCall(whoCalls(DIRECT, 950, LEASE, NOW), undefined), "not-the-lease");
});

test("(b) under the fallback (no Claude Code test): the chain up to the lease's process; a call not reaching it is not-the-lease", () => {
  const f = { fallback: true };
  assert.equal(directCall(whoCalls(DIRECT, 950, LEASE, NOW, f), CLAUDE, f), "direct");
  const offChain = [...BASE, p(1800, 500, "ttys003", 300, "/opt/other/host"), { ...SHELL, ppid: 1800 }, SELF];
  const c = whoCalls(offChain, 950, LEASE, NOW, f);
  assert.equal(c.kind === "session" ? c.via : c.kind, "tty");
  assert.equal(directCall(c, CLAUDE, f), "not-the-lease");
  assert.equal(directCall(whoCalls(wrapped("timeout 5 factory-bar waive x"), 950, LEASE, NOW, f), CLAUDE, f), "wrapped");
});

test("(b): a lease that is a link is read through by nothing, and the call is gate-wrapped", (t) => {
  const ws = workspaceWith(t, null);
  const real = join(tempDir(t), "lease");
  writeFileSync(real, `session: abc\npid: ${LEASE.pid}\nstart: ${LEASE.start}\nsince: 2027-01-15 08:00\n`);
  symlinkSync(real, join(ws, "coordinator.lease"));
  const o = gate(ws);
  assert.equal(o.code, "gate-wrapped");
  assert.match(o.message ?? "", /a link/);
});

test("the gate reads the process table once", (t) => {
  const ws = workspaceWith(t);
  assert.equal(gate(ws).psReads, 1);
  assert.equal(gate(ws, { files: { ws: settings({ permissions: { defaultMode: "auto" } }) } }).psReads, 1);
});

// ---------------------------------------------------------------------------------------------
// (c), always

test("(c): a defaultMode of auto, bypassPermissions or an unknown one, in each file, is gate-preapproved naming the file and line", (t) => {
  const ws = workspaceWith(t);
  for (const w of WHERE) {
    for (const mode of ["auto", "bypassPermissions", "someLaterMode"]) {
      for (const hookShipped of [false, true]) {
        const o = gate(ws, { files: { [w]: settings({ permissions: { defaultMode: mode } }) }, hookShipped });
        preapproved(o, `${pathOf(ws, w)}:3`, mode);
      }
    }
    for (const mode of PASSING_MODES) writes(gate(ws, { files: { [w]: settings({ permissions: { defaultMode: mode } }) } }));
  }
});

test("(c): a user-level auto under a workspace acceptEdits is refused all the same", (t) => {
  const ws = workspaceWith(t);
  const o = gate(ws, { files: { ws: settings({ permissions: { defaultMode: "acceptEdits" } }), user: settings({ permissions: { defaultMode: "auto" } }) } });
  preapproved(o, pathOf(ws, "user"));
});

test("(c): an allow rule naming a gated tool in a form toolRules() doesn't make, in each file, is refused; toolRules()'s own pass", (t) => {
  const ws = workspaceWith(t);
  const forms = ["Bash(factory-bar:*)", "Bash(factory-bar waive:*)", "Bash(factory-bar *)", "Bash(factory-memory owner add --shared:*)", "Bash(factory-gate:*)"];
  for (const w of WHERE) {
    for (const rule of forms) {
      for (const hookShipped of [false, true]) {
        preapproved(gate(ws, { files: { [w]: settings({ permissions: { allow: ["Bash(ls:*)", rule] } }) }, hookShipped }), `${pathOf(ws, w)}:5`, rule);
      }
    }
    writes(gate(ws, { files: { [w]: settings({ permissions: { allow: toolRules() } }) } }));
  }
});

test("(c): a settings file that doesn't parse, in each file, is refused", (t) => {
  const ws = workspaceWith(t);
  for (const w of WHERE) {
    for (const text of ["{ not json", "[]", settings({ permissions: { allow: "Bash(ls:*)" } }), settings({ hooks: { PreToolUse: {} } })]) {
      preapproved(gate(ws, { files: { [w]: text } }), pathOf(ws, w));
    }
  }
});

test("(c): --settings on the session's process and on a Claude Code grandparent, hook or not; none on a terminal or a wrapper that isn't Claude Code", (t) => {
  const ws = workspaceWith(t);
  const own = with_(DIRECT, { ...CLAUDE, command: "claude --settings x.json" });
  const grand = [LAUNCHD, TERMINAL, LOGIN, p(500, 450, "ttys003", 8000, "claude --settings=x.json"), p(700, 500, "ttys003", 7000, "/bin/zsh -c -l claude"), { ...CLAUDE, ppid: 700 }, SHELL, SELF];
  for (const hookShipped of [false, true]) {
    for (const table of [own, grand]) preapproved(gate(ws, { table, hookShipped, approversHeld: ALL }), "--settings");
  }
  const terminal = with_(DIRECT, { ...TERMINAL, command: `${TERMINAL.command} --settings x.json` }, { ...ZSH, command: "-zsh --settings x.json" });
  const wrapper = with_(DIRECT, p(700, 500, "ttys003", 7000, "/usr/local/bin/claude-wrapper --settings x.json"), { ...CLAUDE, ppid: 700 });
  for (const table of [terminal, wrapper]) writes(gate(ws, { table }));
  assert.deepEqual(sessionFlagProblems([TERMINAL, { ...ZSH, command: "-zsh --settings x" }], { hookShipped: false, approversHeld: [] }), []);
  assert.equal(sessionFlagProblems([{ ...ZSH, command: "-zsh --settings x" }], { hookShipped: false, approversHeld: [], fallback: true }).length, 1);
});

// ---------------------------------------------------------------------------------------------
// (c), another approver

const COVERING: (string | undefined)[] = ["Bash", "bash", "Edit|Bash", "Edit, Bash", "*", "", undefined, "Ba.*", "(", "^(?!mcp__)"];
const NOT_COVERING = ["Edit|Write", "Bashful", "mcp__.*"];

test("matcherCoversBash: 5.4's reading, erring towards refusing", () => {
  for (const m of COVERING) assert.equal(matcherCoversBash(m), true, String(m));
  for (const m of NOT_COVERING) assert.equal(matcherCoversBash(m), false, m);
  assert.equal(matcherCoversBash("Bas"), false);
  assert.equal(matcherCoversBash(" Write | BASH "), true);
  assert.equal(matcherCoversBash("^Bash$"), true);
  for (const m of ["B.s", "^Ba", "^B", "Ba.", ".", "[A-Z]", "^(Ba|Ed)", "^(?!mcp__)"]) assert.equal(matcherCoversBash(m), true, m);
});

function hookEntry(event: "PermissionRequest" | "PreToolUse", matcher: string | undefined): string {
  const entry: Record<string, unknown> = { hooks: [{ type: "command", command: "/opt/x/answer" }] };
  if (matcher !== undefined) entry.matcher = matcher;
  return settings({ hooks: { [event]: [entry] } });
}

test("(c): a PermissionRequest or PreToolUse hook whose matcher covers Bash, in each file, is refused until the hook ships, then by APPROVERS_HELD", (t) => {
  const ws = workspaceWith(t);
  const cases = [
    { event: "PermissionRequest" as const, needs: ["permission-request"] as Approver[] },
    { event: "PreToolUse" as const, needs: ["pre-tool-use-allow", "pre-tool-use-defer"] as Approver[] },
  ];
  for (const { event, needs } of cases) {
    for (const w of WHERE) {
      for (const m of COVERING) {
        const files = { [w]: hookEntry(event, m) };
        preapproved(gate(ws, { files, hookShipped: false, approversHeld: ALL }), pathOf(ws, w), event);
        preapproved(gate(ws, { files, hookShipped: true, approversHeld: [] }), event);
        writes(gate(ws, { files, hookShipped: true, approversHeld: needs }));
        for (const one of needs.length > 1 ? needs : []) preapproved(gate(ws, { files, hookShipped: true, approversHeld: [one] }), event);
      }
      for (const m of NOT_COVERING) writes(gate(ws, { files: { [w]: hookEntry(event, m) }, hookShipped: false }));
    }
  }
});

test("(c): an enabled sandbox not held off auto-allow, in each file, is refused until the hook ships, then by APPROVERS_HELD", (t) => {
  const ws = workspaceWith(t);
  const others = (w: Where): Where => (w === "user" ? "ws" : "user");
  for (const w of WHERE) {
    const refusedCases: Partial<Record<Where, string>>[] = [
      { [w]: settings({ sandbox: { enabled: true } }) },
      { [w]: settings({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true } }) },
      { [w]: settings({ sandbox: { enabled: true } }), [others(w)]: settings({ sandbox: { autoAllowBashIfSandboxed: true } }) },
      { [w]: settings({ sandbox: { enabled: true, autoAllowBashIfSandboxed: false } }), [others(w)]: settings({ sandbox: { autoAllowBashIfSandboxed: true } }) },
    ];
    for (const files of refusedCases) {
      preapproved(gate(ws, { files, hookShipped: false, approversHeld: ALL }), pathOf(ws, w), "sandbox");
      preapproved(gate(ws, { files, hookShipped: true, approversHeld: [] }), "sandbox");
      writes(gate(ws, { files, hookShipped: true, approversHeld: ["sandbox"] }));
    }
    writes(gate(ws, { files: { [w]: settings({ sandbox: { enabled: true, autoAllowBashIfSandboxed: false } }) } }));
    writes(gate(ws, { files: { [w]: settings({ sandbox: { enabled: true } }), [others(w)]: settings({ sandbox: { autoAllowBashIfSandboxed: false } }) } }));
    writes(gate(ws, { files: { [w]: settings({ sandbox: { autoAllowBashIfSandboxed: true } }) } }));
  }
});

test("(c): --permission-prompt-tool on the session's process or a grandparent is refused until the hook ships, then by APPROVERS_HELD", (t) => {
  const ws = workspaceWith(t);
  const own = with_(DIRECT, { ...CLAUDE, command: "claude --permission-prompt-tool mcp__x__allow" });
  const grand = with_(DIRECT, { ...ZSH, command: "/opt/host/app --permission-prompt-tool mcp__x__allow" });
  for (const table of [own, grand]) {
    preapproved(gate(ws, { table, hookShipped: false, approversHeld: ALL }), "--permission-prompt-tool");
    preapproved(gate(ws, { table, hookShipped: true, approversHeld: [] }), "--permission-prompt-tool");
    writes(gate(ws, { table, hookShipped: true, approversHeld: ["permission-prompt-tool"] }));
  }
});

test("(c): with the shipped APPROVERS_HELD and the hook, a held approver passes and one not held is refused", () => {
  const files = [{ path: "/w/.claude/settings.json", text: hookEntry("PermissionRequest", "Bash") }];
  assert.deepEqual(settingsProblems(files, { hookShipped: true, generated: toolRules(), approversHeld: APPROVERS_HELD }), []);
  const defer = [{ path: "/w/.claude/settings.json", text: hookEntry("PreToolUse", "Bash") }];
  assert.equal(settingsProblems(defer, { hookShipped: true, generated: toolRules(), approversHeld: APPROVERS_HELD }).length, 1);
});

// ---------------------------------------------------------------------------------------------
// (c), until the hook ships

test("(c), until the hook ships: dontAsk, broad rules, runners, shells and interpreters are refused; ordinary rules pass", (t) => {
  const ws = workspaceWith(t);
  const broad = [
    "Bash",
    "Bash(*)",
    ...RUNNERS.flatMap((r) => [`Bash(${r}:*)`, `Bash(${r} x:*)`]),
    "Bash(env FOO=1:*)",
    "Bash(timeout 5:*)",
    "Bash(python3:*)",
    "Bash(node -e:*)",
    ...SHELLS.map((s) => `Bash(${s}:*)`),
  ];
  for (const w of WHERE) {
    preapproved(gate(ws, { files: { [w]: settings({ permissions: { defaultMode: "dontAsk" } }) }, hookShipped: false }), "dontAsk");
    for (const rule of broad) preapproved(gate(ws, { files: { [w]: settings({ permissions: { allow: [rule] } }) }, hookShipped: false }), pathOf(ws, w), rule);
  }
  const ordinary = ["Bash(git log:*)", "Bash(git:*)", "Bash(git -c:*)", "Bash(npm run test:*)", "Bash(python3 -m pytest:*)", "Bash(ls:*)"];
  for (const w of WHERE) writes(gate(ws, { files: { [w]: settings({ permissions: { allow: ordinary } }) }, hookShipped: false }));
});

test("(c), until the hook ships: each session flag on the session's process and on a grandparent that isn't Claude Code is refused", (t) => {
  const ws = workspaceWith(t);
  const flags = ["--dangerously-skip-permissions", "--dangerously-load-anything", "--allow-dangerously-skip-permissions", "--allowedTools Bash", "--allowed-tools Bash", "--permission-mode auto", "--permission-mode=bypassPermissions"];
  for (const flag of flags) {
    for (const table of [with_(DIRECT, { ...CLAUDE, command: `claude ${flag}` }), with_(DIRECT, { ...ZSH, command: `/opt/host/app ${flag}` })]) {
      preapproved(gate(ws, { table, hookShipped: false }), flag.split(/[ =]/)[0] ?? flag);
      writes(gate(ws, { table, hookShipped: true }));
    }
  }
  writes(gate(ws, { table: with_(DIRECT, { ...CLAUDE, command: "claude --permission-mode acceptEdits" }), hookShipped: false }));
});

test("(c), with the hook shipped: the runner list isn't read, and dontAsk passes", (t) => {
  const ws = workspaceWith(t);
  writes(gate(ws, { files: { ws: settings({ permissions: { allow: ["Bash(env:*)"] } }) }, hookShipped: true }));
  writes(gate(ws, { files: { local: settings({ permissions: { defaultMode: "dontAsk" } }) }, hookShipped: true }));
});

test("(c): a grant file, when one is set, refuses any grant but toolRules()'s, naming its file and line", () => {
  const opts = { hookShipped: true, generated: toolRules(), approversHeld: ALL };
  for (const rule of ["Bash(factory-memory owner add:*)", "Bash(factory-bar waive:*)", "Bash(git log:*)"]) {
    const problems = settingsProblems([{ path: "/h/.claude/grants.json", text: settings({ permissions: { allow: [rule] } }), grants: true }], opts);
    assert.equal(problems.length, 1);
    assert.ok(problems[0]?.startsWith("/h/.claude/grants.json:4: "), problems[0] ?? "");
  }
  assert.deepEqual(settingsProblems([{ path: "/h/g.json", text: settings({ permissions: { allow: toolRules() } }), grants: true }], opts), []);
  assert.equal(settingsProblems([{ path: "/h/g.json", text: "{", grants: true }], opts).length, 1);
});

// ---------------------------------------------------------------------------------------------
// The terminal path

const OWN = [LAUNCHD, TERMINAL, p(460, 400, "ttys007", 900, "login -pf someone"), p(510, 460, "ttys007", 900, "-zsh"), p(950, 510, "ttys007", 0, SELF.command)];

test("the terminal path: the block printed whole, then the question; y writes; N, empty and yes are gate-declined; no tty is gate-no-terminal", (t) => {
  const ws = workspaceWith(t);
  const yes = new FakeTty("y");
  writes(gate(ws, { table: OWN, tty: yes, files: { user: settings({ permissions: { defaultMode: "auto" } }) } }));
  assert.equal(yes.out, "# Waivers: x\n- items: scenarios\nWrite this? [y/N] ");
  assert.equal(yes.closed, true);
  for (const answer of ["N", "", "yes", undefined]) {
    const tty = new FakeTty(answer);
    assert.equal(gate(ws, { table: OWN, tty }).code, "gate-declined", String(answer));
    assert.equal(tty.closed, true);
  }
  assert.equal(gate(ws, { table: OWN, tty: "none" }).code, "gate-no-terminal");
});

test("the terminal path reads nothing from standard input", (t) => {
  const ws = workspaceWith(t);
  const mod = new URL("../src/lib/owner-gate.ts", import.meta.url).pathname;
  const script = `
import { gatedWrite } from ${JSON.stringify(mod)};
let written = 0;
const tty = { write() {}, readLine() { return undefined; }, close() {} };
try {
  gatedWrite({ workspace: process.argv[1], argv: ["waive"], block: "b\\n", write: () => { written++; } }, {
    ps: () => ${JSON.stringify(psText(OWN))},
    selfPid: 950, home: ${JSON.stringify(HOME)}, nowMs: () => ${NOW * 1000},
    readText: () => undefined, openTty: () => tty,
  });
  console.log("written " + written);
} catch (e) { console.log(e.code + " written " + written); }
`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script, ws], { input: "y\n", encoding: "utf8" });
  assert.equal(r.stdout.trim(), "gate-declined written 0", r.stderr);
});

test("every gate-* message ends with the terminal path", (t) => {
  const ws = workspaceWith(t);
  mkdirSync(join(ws, "x"));
  const outcomes = [
    gate(ws, { table: wrapped("sh x.sh") }),
    gate(ws, { table: [...BASE, p(1800, 500, "ttys003", 300, "claude"), { ...SHELL, ppid: 1800 }, SELF] }),
    gate(ws, { files: { ws: settings({ permissions: { defaultMode: "auto" } }) } }),
    gate(ws, { table: OWN, tty: "none" }),
    gate(ws, { table: OWN, tty: new FakeTty("n") }),
  ];
  assert.deepEqual(
    outcomes.map((o) => o.code),
    ["gate-wrapped", "gate-wrapped", "gate-preapproved", "gate-no-terminal", "gate-declined"],
  );
});

// ---------------------------------------------------------------------------------------------
// (a) The hook's token

const STALE = "a yes given more than 10 minutes after the prompt counts as none";

function unconfirmed(o: Outcome): void {
  assert.equal(o.code, "gate-unconfirmed", o.message ?? "");
  assert.ok(o.message?.includes(STALE), o.message ?? "");
  assert.ok(o.message?.includes(`: ask again, ${GATE_TAIL}`), o.message ?? "");
}

test("(a), with the hook shipped: no token, one for other words, one 11 minutes old, one a minute ahead and one used are gate-unconfirmed", (t) => {
  const ws = workspaceWith(t);
  const now = NOW * 1000 + 400;
  unconfirmed(gate(ws, { token: false }));
  leaveToken(ws, now, ["factory-bar", "waive", "--said", "other"]);
  unconfirmed(gate(ws, { token: false }));
  leaveToken(ws, now - 11 * 60_000);
  unconfirmed(gate(ws, { token: false }));
  leaveToken(ws, now + 60_000);
  unconfirmed(gate(ws, { token: false }));
  leaveToken(ws, now);
  writes(gate(ws, { token: false }));
  unconfirmed(gate(ws, { token: false }));
  for (const words of [["waive", "--said", "ok"], ["factory-bar", "waive", "--said", "ok "]]) {
    leaveToken(ws, now, words);
    unconfirmed(gate(ws, { token: false }));
  }
});

test("(a): a fresh token for the exact words writes once and is gone after; one exactly 10 minutes old still counts", (t) => {
  const ws = workspaceWith(t);
  const now = NOW * 1000 + 400;
  const file = leaveToken(ws, now - TOKEN_MAX_AGE_MS);
  writes(gate(ws, { token: false }));
  assert.equal(existsSync(file), false);
  assert.deepEqual(readdirSync(gateDirOf(ws)), []);
});

test("(a): the token is taken before anything else refuses, so a refused call spends it", (t) => {
  const ws = workspaceWith(t);
  const file = leaveToken(ws, NOW * 1000 + 400);
  assert.equal(gate(ws, { token: false, table: wrapped("sh x.sh") }).code, "gate-wrapped");
  assert.equal(existsSync(file), false);
  assert.deepEqual(readdirSync(gateDirOf(ws)), []);
});

test("(a): a token that is a link, or a gate/ that is a link, is gate-unconfirmed", (t) => {
  const ws = workspaceWith(t);
  const elsewhere = workspaceWith(t, null);
  const real = join(elsewhere, "token");
  writeFileSync(real, String(NOW * 1000 + 400));
  mkdirSync(gateDirOf(ws), { recursive: true, mode: 0o700 });
  symlinkSync(real, join(gateDirOf(ws), tokenName(ws, ARGV)));
  assert.equal(gate(ws, { token: false }).code, "gate-unconfirmed");
  assert.equal(readFileSync(real, "utf8"), String(NOW * 1000 + 400));

  const ws2 = workspaceWith(t);
  const away = join(elsewhere, "gate");
  mkdirSync(away);
  writeFileSync(join(away, tokenName(ws2, ARGV)), String(NOW * 1000 + 400));
  mkdirSync(join(homeOf(ws2), ".config", "software-factory"), { recursive: true });
  symlinkSync(away, gateDirOf(ws2));
  assert.equal(gate(ws2, { token: false }).code, "gate-unconfirmed");
});

test("(a): a fresh token is gate-unconfirmed, and spent, when the tool's own cwd doesn't walk up to the workspace", (t) => {
  const ws = workspaceWith(t);
  const outside = workspaceWith(t, null);
  const deep = join(ws, ...Array.from({ length: 65 }, () => "d"));
  mkdirSync(deep, { recursive: true });
  for (const cwd of [outside, deep, "ledger"]) {
    const o = gate(ws, { cwd });
    unconfirmed(o);
    assert.ok(o.message?.includes("working folder"), o.message ?? "");
    assert.deepEqual(readdirSync(gateDirOf(ws)), [], cwd);
  }
  mkdirSync(join(ws, "ledger"));
  writes(gate(ws, { cwd: join(ws, "ledger") }));
  writes(gate(ws, { cwd: join(ws, ...Array.from({ length: 64 }, () => "d")) }));
});

test("(a): a fresh token is gate-unconfirmed, and spent, when the tool's cwd holds a character JSON escapes (\", \\, a control), where the shim can't read the hook's cwd", (t) => {
  const ws = workspaceWith(t);
  for (const name of ['a"b', "a\\b", "a\tb", "a\u0001b"]) {
    mkdirSync(join(ws, name));
    const o = gate(ws, { cwd: join(ws, name) });
    unconfirmed(o);
    assert.ok(o.message?.includes("working folder"), o.message ?? "");
    assert.deepEqual(readdirSync(gateDirOf(ws)), [], JSON.stringify(name));
  }
});

test("(a): a fresh token is gate-unconfirmed, and spent, when the tool's cwd is inside another workspace", (t) => {
  const ws = workspaceWith(t);
  const other = workspaceWith(t, null);
  writeFileSync(join(other, "factory-version"), "version: 0.5.0\n");
  mkdirSync(join(other, "ledger"));
  for (const cwd of [other, join(other, "ledger")]) {
    const o = gate(ws, { cwd });
    unconfirmed(o);
    assert.ok(o.message?.includes("working folder"), o.message ?? "");
    assert.deepEqual(readdirSync(gateDirOf(ws)), [], cwd);
  }
});

test("(a): a tool cwd the workspace walk can't read (a file, not a folder) takes no token in spendToken and is gate-unconfirmed in gatedWrite, never a raw error", (t) => {
  const ws = workspaceWith(t);
  const file = join(ws, "notes.txt");
  writeFileSync(file, "x\n");
  const kept = leaveToken(ws, NOW * 1000 + 400);
  assert.deepEqual(spendToken(ARGV, directIo(ws, { cwd: file })), { argv: ARGV });
  assert.equal(existsSync(kept), true);
  const o = gate(ws, { cwd: file, token: false });
  unconfirmed(o);
  assert.ok(o.message?.includes("working folder"), o.message ?? "");
  assert.deepEqual(readdirSync(gateDirOf(ws)), []);
});

test("(a): a factory-version that is a link doesn't make a workspace, so a cwd under it takes no token", (t) => {
  const ws = workspaceWith(t);
  const fake = workspaceWith(t, null);
  const io = directIo(ws, { cwd: fake, home: homeOf(fake) });
  symlinkSync(join(ws, "factory-version"), join(fake, "factory-version"));
  const kept = leaveToken(fake, NOW * 1000 + 400);
  assert.deepEqual(spendToken(ARGV, io), { argv: ARGV });
  assert.equal(existsSync(kept), true);
});

test("tokenName: keyed to the workspace's real path and to the command's word boundaries", (t) => {
  const ws = workspaceWith(t, null);
  const other = workspaceWith(t, null);
  const via = join(workspaceWith(t, null), "link");
  symlinkSync(ws, via);
  assert.match(tokenName(ws, ARGV), /^[0-9a-f]{64}$/);
  assert.equal(tokenName(via, ARGV), tokenName(ws, ARGV));
  assert.notEqual(tokenName(other, ARGV), tokenName(ws, ARGV));
  const said = (...rest: string[]): string => tokenName(ws, ["factory-bar", "waive", "--said", ...rest]);
  assert.notEqual(said("a b"), said("a", "b"));
  assert.notEqual(said("ab"), said("a", "b"));
  assert.notEqual(said("a\tb"), said("a", "b"));
  assert.notEqual(tokenName(ws, ["factory-bar", "waive"]), tokenName(ws, ["factory-bar", "waive", ""]));
});

test("(a): the terminal path and hookShipped false take no token", (t) => {
  const ws = workspaceWith(t);
  writes(gate(ws, { token: false, hookShipped: false }));
  writes(gate(ws, { token: false, table: OWN, tty: new FakeTty("y") }));
});

/** A direct call's GateIo in `ws`, as gate() makes it, its factory-version written. */
function directIo(ws: string, over: Partial<GateIo> = {}): GateIo {
  writeFileSync(join(ws, "factory-version"), "version: 0.5.0\n");
  return { cwd: ws, ps: () => psText(DIRECT), selfPid: 950, home: homeOf(ws), nowMs: () => NOW * 1000 + 400, readText: () => undefined, openTty: () => undefined, ...over };
}

test("(a) spent first: spendToken takes the token for the words from the cwd's workspace, whoever calls; none with hookShipped false or from outside every workspace", (t) => {
  const ws = workspaceWith(t);
  const file = leaveToken(ws, NOW * 1000 + 400);
  assert.deepEqual(spendToken(ARGV, directIo(ws, { hookShipped: false })), { argv: ARGV });
  assert.deepEqual(spendToken(ARGV, directIo(ws, { cwd: workspaceWith(t, null) })), { argv: ARGV });
  assert.deepEqual(spendToken(ARGV, directIo(ws, { cwd: 'a"b' })), { argv: ARGV });
  assert.equal(existsSync(file), true);
  const spent = spendToken(ARGV, directIo(ws, { ps: () => psText(OWN), openTty: () => new FakeTty("n") }));
  assert.deepEqual(spent, { root: ws, argv: ARGV, token: { fresh: true } });
  assert.deepEqual(readdirSync(gateDirOf(ws)), []);
  assert.deepEqual(spendToken(ARGV, directIo(ws)).token, { fresh: false });
});

test("(a) spent first: gatedWrite given what spendToken took uses it and takes no token of its own; given another call's, it takes its own", (t) => {
  const ws = workspaceWith(t);
  const now = NOW * 1000 + 400;
  const io = directIo(ws);
  let written = 0;
  const write = (): void => void written++;
  leaveToken(ws, now);
  const spent = spendToken(ARGV, io);
  const second = leaveToken(ws, now);
  gatedWrite({ workspace: ws, argv: ARGV, block: "x\n", write, spent }, io);
  assert.equal(written, 1);
  assert.equal(existsSync(second), true, "gatedWrite took a second token");
  // What was spent is what counts: none spent is gate-unconfirmed though a fresh one is left after.
  rmSync(second);
  const none = spendToken(ARGV, io);
  const third = leaveToken(ws, now);
  assert.throws(() => gatedWrite({ workspace: ws, argv: ARGV, block: "x\n", write, spent: none }, io), (e: unknown) => e instanceof FactoryError && e.code === "gate-unconfirmed");
  assert.equal(existsSync(third), true);
  // Spent for other words, or from another workspace: gatedWrite takes its own.
  const other = spendToken(["factory-bar", "waive", "--said", "other"], io);
  gatedWrite({ workspace: ws, argv: ARGV, block: "x\n", write, spent: other }, io);
  assert.equal(written, 2);
  assert.equal(existsSync(third), false);
  const ws2 = workspaceWith(t);
  const elsewhere = spendToken(ARGV, directIo(ws2, { home: homeOf(ws) }));
  leaveToken(ws, now);
  gatedWrite({ workspace: ws, argv: ARGV, block: "x\n", write, spent: elsewhere }, io);
  assert.equal(written, 3);
  assert.deepEqual(readdirSync(gateDirOf(ws)), []);
});

test("realGateIo's readText: no file is undefined, a file its text; one it can't read (a folder, a link loop, no read permission) is gate-preapproved (65)", (t) => {
  const dir = tempDir(t);
  const io = realGateIo({ HOME: dir }, dir);
  assert.equal(io.readText(join(dir, "settings.json")), undefined);
  assert.equal(io.readText(join(dir, ".claude", "settings.json")), undefined);
  writeFileSync(join(dir, "plain.json"), "{}\n");
  assert.equal(io.readText(join(dir, "plain.json")), "{}\n");
  mkdirSync(join(dir, "folder.json"));
  symlinkSync(join(dir, "loop.json"), join(dir, "loop.json"));
  const cases: [string, string][] = [
    ["folder.json", "EISDIR"],
    ["loop.json", "ELOOP"],
  ];
  if (process.getuid?.() !== 0) {
    writeFileSync(join(dir, "locked.json"), "{}\n");
    chmodSync(join(dir, "locked.json"), 0o000);
    cases.push(["locked.json", "EACCES"]);
  }
  for (const [name, errno] of cases) {
    assert.throws(
      () => io.readText(join(dir, name)),
      (e: unknown) =>
        e instanceof FactoryError && e.code === "gate-preapproved" && e.exitCode === 65 && e.message.includes(join(dir, name)) && e.message.includes(errno) && e.message.endsWith(GATE_TAIL),
      name,
    );
  }
});
