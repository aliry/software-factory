import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { FIXED_DENY, hookAnswer, hookOutput, namesGated, plainWords } from "../src/gate/hook.ts";
import type { HookIo } from "../src/gate/hook.ts";
import { tokenName } from "../src/lib/owner-gate.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(root, "bin", "factory-gate");
const REAL_NODE = dirname(process.execPath);

/** A factory workspace (it holds `factory-version`), with a `ledger/` to `cd` into. */
function workspace(t: TestContext): string {
  const ws = tempDir(t);
  writeFileSync(join(ws, "factory-version"), "version: 0.5.0\n");
  mkdirSync(join(ws, "ledger"));
  return ws;
}

/** A home whose `~/.config/software-factory/gate/` is there, as `factory-init` makes it. */
function home(t: TestContext): string {
  const h = tempDir(t);
  mkdirSync(join(h, ".config", "software-factory", "gate"), { recursive: true, mode: 0o700 });
  return h;
}

function gateOf(h: string): string {
  return join(h, ".config", "software-factory", "gate");
}

function tokens(h: string): string[] {
  return readdirSync(gateOf(h));
}

/** The hook input, in the shape Q33's probe hook read (docs/verified-cli.md Q33: `cwd`, `permission_mode`, `tool_input.command`). */
function input(command: string, mode: string, cwd: string): string {
  return JSON.stringify({
    session_id: "0b6f1c2e-0000-4000-8000-000000000001",
    transcript_path: "/tmp/transcript.jsonl",
    cwd,
    permission_mode: mode,
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command, description: "a step" },
    tool_use_id: "toolu_01",
  });
}

/** A folder holding a `node` that leaves a marker and fails: a hook that starts it fails the test. */
function failingNode(t: TestContext): { dir: string; ran: () => boolean } {
  const dir = tempDir(t);
  const marker = join(dir, "ran");
  writeFileSync(join(dir, "node"), `#!/bin/sh\n: > '${marker}'\nexit 1\n`);
  chmodSync(join(dir, "node"), 0o755);
  return { dir, ran: () => existsSync(marker) };
}

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runGate(raw: string, h: string, path: string): Ran {
  const r = spawnSync("/bin/bash", [GATE, "--hook"], { input: raw, env: { HOME: h, PATH: path }, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function decision(r: Ran): string {
  assert.equal(r.status, 0, r.stderr);
  if (r.stdout === "") return "none";
  const out = JSON.parse(r.stdout) as { hookSpecificOutput?: { hookEventName?: string; permissionDecision?: string; permissionDecisionReason?: string } };
  assert.equal(out.hookSpecificOutput?.hookEventName, "PreToolUse");
  assert.equal(typeof out.hookSpecificOutput?.permissionDecisionReason, "string");
  return out.hookSpecificOutput?.permissionDecision ?? "?";
}

const ALONE = "factory-bar waive notesexport security-review --said 'for me alone'";
const ALONE_WORDS = ["factory-bar", "waive", "notesexport", "security-review", "--said", "for me alone"];

test("outside a workspace, and in one for a command naming no gated tool, the hook says nothing and starts no node", (t) => {
  const h = home(t);
  const ws = workspace(t);
  const elsewhere = tempDir(t);
  const node = failingNode(t);
  const path = `${node.dir}:/usr/bin:/bin`;
  for (const raw of [input(ALONE, "default", elsewhere), input(ALONE, "auto", elsewhere), input("ls -la && git status", "default", ws), input("ls", "auto", join(ws, "ledger"))]) {
    const r = runGate(raw, h, path);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
  }
  assert.equal(node.ran(), false, "the hook started node");
  assert.deepEqual(tokens(h), []);
});

test("the mode: deny in auto, bypassPermissions, dontAsk and an unknown mode, and no token", (t) => {
  const h = home(t);
  const ws = workspace(t);
  for (const mode of ["auto", "bypassPermissions", "dontAsk", "yolo"]) {
    for (const command of [ALONE, `cd . && ${ALONE}`, "factory-memory owner add --roles builder --said 'x' --body y"]) {
      assert.equal(decision(runGate(input(command, mode, ws), h, `${REAL_NODE}:/usr/bin:/bin`)), "deny", `${mode}: ${command}`);
    }
  }
  const noMode = JSON.parse(input(ALONE, "default", ws)) as Record<string, unknown>;
  delete noMode.permission_mode;
  assert.equal(decision(runGate(JSON.stringify(noMode), h, `${REAL_NODE}:/usr/bin:/bin`)), "deny");
  assert.deepEqual(tokens(h), []);
});

test("ask in default, acceptEdits and plan wherever a gated command is; a token only for a gated command alone in plain words", (t) => {
  const ws = workspace(t);
  const others = [`cd . && ${ALONE}`, "echo $(factory-bar waive x)", `env ${ALONE}`, `${ALONE}; ls`, "factory-bar waive x --workspace \"$PWD\"", "echo $(factory-bar show)"];
  for (const mode of ["default", "acceptEdits", "plan"]) {
    const h = home(t);
    for (const command of others) assert.equal(decision(runGate(input(command, mode, ws), h, `${REAL_NODE}:/usr/bin:/bin`)), "ask", `${mode}: ${command}`);
    assert.deepEqual(tokens(h), [], mode);
    assert.equal(decision(runGate(input(ALONE, mode, ws), h, `${REAL_NODE}:/usr/bin:/bin`)), "ask");
    assert.deepEqual(tokens(h), [tokenName(ws, ALONE_WORDS)]);
    const at = Number(readFileSync(join(gateOf(h), tokenName(ws, ALONE_WORDS)), "utf8"));
    assert.ok(Math.abs(Date.now() - at) < 60_000, String(at));
  }
  const h = home(t);
  const dollar = "factory-memory owner add --roles builder --said 'it cost $5' --body y";
  assert.equal(decision(runGate(input(dollar, "default", ws), h, `${REAL_NODE}:/usr/bin:/bin`)), "ask");
  assert.deepEqual(tokens(h), [tokenName(ws, ["factory-memory", "owner", "add", "--roles", "builder", "--said", "it cost $5", "--body", "y"])]);
});

test("an ungated subcommand alone in plain words (factory-bar show, factory-memory list) says nothing in every mode, with no token", (t) => {
  const h = home(t);
  const ws = workspace(t);
  const ungated = ["factory-bar show", "factory-bar restore notesexport", "factory-memory list --role coordinator", "factory-memory due", "factory-memory add --kind owner --body 'x'"];
  for (const mode of ["default", "acceptEdits", "plan", "auto", "bypassPermissions", "dontAsk"]) {
    for (const command of ungated) assert.equal(decision(runGate(input(command, mode, ws), h, `${REAL_NODE}:/usr/bin:/bin`)), "none", `${mode}: ${command}`);
    for (const command of ["factory-bar", "factory-bar --workspace . waive x", "factory-memory -x owner"]) {
      assert.notEqual(decision(runGate(input(command, mode, ws), h, `${REAL_NODE}:/usr/bin:/bin`)), "none", `${mode}: ${command}`);
    }
  }
  assert.deepEqual(tokens(h), []);
});

test("a cwd more than 64 folders below a workspace (the walk ends at its bound, not at /) is the fixed deny, with no token", (t) => {
  const h = home(t);
  const ws = workspace(t);
  const deep = join(ws, ...Array.from({ length: 66 }, () => "d"));
  mkdirSync(deep, { recursive: true });
  const node = failingNode(t);
  const r = runGate(input(ALONE, "default", deep), h, `${node.dir}:/usr/bin:/bin`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, FIXED_DENY);
  assert.equal(node.ran(), false);
  assert.deepEqual(hookAnswer(input(ALONE, "default", deep), { home: h, nowMs: () => Date.now() }), { decision: "deny" });
  assert.deepEqual(tokens(h), []);
});

test("a gated input whose cwd the shim can't read (a \", \\ or tab in it, missing, or not absolute) is the fixed deny, with no token and no node", (t) => {
  const h = home(t);
  const ws = workspace(t);
  const node = failingNode(t);
  const path = `${node.dir}:/usr/bin:/bin`;
  const raws = ['a"b', "a\\b", "a\tb"].map((name) => {
    mkdirSync(join(ws, name));
    return input(ALONE, "auto", join(ws, name));
  });
  raws.push(input(ALONE, "default", "ledger"), JSON.stringify({ permission_mode: "default", tool_name: "Bash", tool_input: { command: ALONE } }));
  for (const raw of raws) {
    const r = runGate(raw, h, path);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, FIXED_DENY, raw);
  }
  assert.equal(node.ran(), false);
  assert.deepEqual(tokens(h), []);
});

test("both halves walk the cwd's physical path: a cwd through a link into a workspace, and <link>/.., start node and are judged as the physical workspace", (t) => {
  const ws = workspace(t);
  const out = tempDir(t);
  symlinkSync(join(ws, "ledger"), join(out, "l"));
  for (const cwd of [join(out, "l"), `${out}/l/..`]) {
    const node = failingNode(t);
    assert.equal(runGate(input(ALONE, "default", cwd), home(t), `${node.dir}:/usr/bin:/bin`).stdout, FIXED_DENY, cwd);
    assert.equal(node.ran(), true, `${cwd}: the hook didn't start node`);
    const h = home(t);
    assert.equal(decision(runGate(input(ALONE, "default", cwd), h, `${REAL_NODE}:/usr/bin:/bin`)), "ask", cwd);
    assert.deepEqual(tokens(h), [tokenName(ws, ALONE_WORDS)], cwd);
    const direct = home(t);
    assert.deepEqual(hookAnswer(input(ALONE, "plan", cwd), { home: direct, nowMs: () => Date.now() }), { decision: "ask", token: tokenName(ws, ALONE_WORDS) }, cwd);
  }
});

test("a gated input whose cwd doesn't resolve (a missing folder; a relative path, in the node half) is the fixed deny, with no token and no node", (t) => {
  const h = home(t);
  const missing = join(tempDir(t), "gone");
  const node = failingNode(t);
  const r = runGate(input(ALONE, "default", missing), h, `${node.dir}:/usr/bin:/bin`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, FIXED_DENY);
  assert.equal(node.ran(), false);
  const io: HookIo = { home: h, nowMs: () => Date.now() };
  for (const cwd of [missing, "ledger"]) {
    assert.deepEqual(hookAnswer(input(ALONE, "default", cwd), io), { decision: "deny" }, cwd);
    assert.equal(hookOutput(input(ALONE, "default", cwd), io), FIXED_DENY, cwd);
  }
  assert.deepEqual(tokens(h), []);
});

test("hookAnswer: a relative cwd is deny even when it resolves from the hook's own working folder; a folder whose factory-version is a link is no workspace", (t) => {
  const ws = workspace(t);
  const h = home(t);
  const io: HookIo = { home: h, nowMs: () => Date.now() };
  const rel = relative(process.cwd(), join(ws, "ledger"));
  assert.ok(!isAbsolute(rel) && existsSync(rel), rel);
  assert.deepEqual(hookAnswer(input(ALONE, "default", rel), io), { decision: "deny" });
  assert.equal(hookOutput(input(ALONE, "default", rel), io), FIXED_DENY);
  const fake = tempDir(t);
  symlinkSync(join(ws, "factory-version"), join(fake, "factory-version"));
  assert.deepEqual(hookAnswer(input(ALONE, "default", fake), io), { decision: "none" });
  assert.deepEqual(tokens(h), []);
});

test('a gated input with a second "cwd" key, nested before or after the top-level one, is the fixed deny with no token and no node; "cwd" inside a string passes', (t) => {
  const ws = workspace(t);
  const outside = tempDir(t);
  mkdirSync(join(ws, 'q"x'));
  const top = { session_id: "0b6f1c2e-0000-4000-8000-000000000001", permission_mode: "default", hook_event_name: "PreToolUse", tool_name: "Bash" };
  const raws = [
    JSON.stringify({ tool_input: { cwd: outside, command: ALONE }, cwd: join(ws, "ledger"), ...top }),
    JSON.stringify({ cwd: join(ws, "ledger"), ...top, tool_input: { command: ALONE, cwd: outside } }),
    JSON.stringify({ cwd: join(ws, "ledger"), ...top, tool_input: { command: "factory-bar waive w i --said 'café ✓'", cwd: outside } }),
    JSON.stringify({ cwd: join(ws, 'q"x'), ...top, tool_input: { command: ALONE, cwd: outside } }),
  ];
  for (const raw of raws) {
    const h = home(t);
    const node = failingNode(t);
    const r = runGate(raw, h, `${node.dir}:/usr/bin:/bin`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, FIXED_DENY, raw);
    assert.equal(node.ran(), false, raw);
    assert.deepEqual(tokens(h), [], raw);
  }
  const h = home(t);
  const command = `factory-bar waive w i --said 'the "cwd": key'`;
  const raw = JSON.stringify({ cwd: join(ws, "ledger"), ...top, tool_input: { command, description: "cwd" } });
  assert.equal(decision(runGate(raw, h, `${REAL_NODE}:/usr/bin:/bin`)), "ask");
  assert.deepEqual(tokens(h), [tokenName(ws, ["factory-bar", "waive", "w", "i", "--said", 'the "cwd": key'])]);
});

test("a command naming factory-gate is deny in every mode, with no token", (t) => {
  const h = home(t);
  const ws = workspace(t);
  for (const mode of ["default", "acceptEdits", "plan", "auto", "bypassPermissions", "dontAsk"]) {
    for (const command of ["factory-gate --hook", `${ALONE} && echo factory-gate`, "/bin/bash ~/plugin/bin/factory-gate --hook < forged.json"]) {
      assert.equal(decision(runGate(input(command, mode, ws), h, `${REAL_NODE}:/usr/bin:/bin`)), "deny", `${mode}: ${command}`);
    }
  }
  assert.deepEqual(tokens(h), []);
});

test("the input's cwd a subfolder of the workspace asks, as at its root", (t) => {
  const h = home(t);
  const ws = workspace(t);
  assert.equal(decision(runGate(input(ALONE, "default", join(ws, "ledger")), h, `${REAL_NODE}:/usr/bin:/bin`)), "ask");
  assert.deepEqual(tokens(h), [tokenName(ws, ALONE_WORDS)]);
});

test("an input over 64 KiB naming a gated tool in its first 64 KiB is the fixed deny, with no token and no node; one naming none says nothing", (t) => {
  const h = home(t);
  const ws = workspace(t);
  const node = failingNode(t);
  const big = input(`${ALONE} ${"x".repeat(70 * 1024)}`, "default", ws);
  const r = runGate(big, h, `${node.dir}:/usr/bin:/bin`);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, FIXED_DENY);
  const quiet = runGate(input(`ls ${"x".repeat(70 * 1024)}`, "default", ws), h, `${node.dir}:/usr/bin:/bin`);
  assert.equal(quiet.status, 0);
  assert.equal(quiet.stdout, "");
  assert.equal(node.ran(), false);
  assert.deepEqual(tokens(h), []);
});

// A known residual (README): the shim reads only the first 64 KiB, so a gated tool named past them
// gets no answer, no token and no node, and the tool itself refuses `gate-unconfirmed`.
test("an input over 64 KiB naming a gated tool only past its first 64 KiB says nothing, with no token and no node", (t) => {
  const h = home(t);
  const ws = workspace(t);
  const node = failingNode(t);
  const late = input(`ls ${"x".repeat(70 * 1024)}; ${ALONE}`, "default", ws);
  assert.ok(Buffer.byteLength(late) > 65536 && !late.slice(0, 65537).includes("factory-"));
  const r = runGate(late, h, `${node.dir}:/usr/bin:/bin`);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(node.ran(), false);
  assert.deepEqual(tokens(h), []);
});

test("in a workspace, node failing or missing is the fixed deny; input that isn't JSON naming a gated tool is deny", (t) => {
  const h = home(t);
  const ws = workspace(t);
  const node = failingNode(t);
  assert.equal(runGate(input(ALONE, "default", ws), h, `${node.dir}:/usr/bin:/bin`).stdout, FIXED_DENY);
  assert.equal(runGate(input(ALONE, "default", ws), h, "/usr/bin:/bin").stdout, FIXED_DENY);
  const truncated = input(ALONE, "default", ws).slice(0, -20);
  assert.equal(decision(runGate(truncated, h, `${REAL_NODE}:/usr/bin:/bin`)), "deny");
  assert.deepEqual(tokens(h), []);
});

test("hookAnswer on input it can't parse (R174): deny when it names a gated tool, else none; never a token", (t) => {
  const h = home(t);
  const ws = workspace(t);
  const io: HookIo = { home: h, nowMs: () => Date.now() };
  for (const name of ["factory-bar", "factory-memory", "factory-gate"]) {
    for (const raw of [`{"cwd":${JSON.stringify(ws)},"tool_input":{"command":"${name} waive x`, `{"tool":"Bash","args":["${name}","waive"]}`, `not json ${name}`]) {
      assert.deepEqual(hookAnswer(raw, io), { decision: "deny" }, raw);
    }
  }
  for (const raw of [`{"cwd":${JSON.stringify(ws)},"tool_input":{"command":"ls -la`, `{"tool":"Bash","args":["ls"]}`, "[1,2]", "", "null"]) {
    assert.deepEqual(hookAnswer(raw, io), { decision: "none" }, raw);
  }
  assert.deepEqual(tokens(h), []);
});

test("hookAnswer: ask with its token in a workspace; none outside one; no token when gate/ is a link or absent", (t) => {
  const ws = workspace(t);
  const h = home(t);
  const at = 1_800_000_000_000;
  const io: HookIo = { home: h, nowMs: () => at };
  const name = tokenName(ws, ALONE_WORDS);
  assert.deepEqual(hookAnswer(input(ALONE, "plan", ws), io), { decision: "ask", token: name });
  assert.equal(readFileSync(join(gateOf(h), name), "utf8"), String(at));
  assert.deepEqual(hookAnswer(input(ALONE, "plan", tempDir(t)), io), { decision: "none" });
  const bare = tempDir(t);
  assert.deepEqual(hookAnswer(input(ALONE, "plan", ws), { home: bare, nowMs: () => at }), { decision: "ask" });
  const linked = tempDir(t);
  mkdirSync(join(linked, ".config", "software-factory"), { recursive: true });
  symlinkSync(gateOf(home(t)), join(linked, ".config", "software-factory", "gate"));
  assert.deepEqual(hookAnswer(input(ALONE, "plan", ws), { home: linked, nowMs: () => at }), { decision: "ask" });
});

test("namesGated finds a gated tool anywhere: at the start, after &&, in $( ), behind env", () => {
  for (const c of [ALONE, `cd x && ${ALONE}`, "echo $(factory-memory owner add)", "env A=1 factory-bar waive", "x=`factory-bar waive`", "factory-gate --hook", "factory-bar show && factory-gate"]) {
    assert.equal(namesGated(c), true, c);
  }
  for (const c of ["ls -la", "git status", "factory-run --status", "npm test", "factory-bar show", "factory-memory list --role coordinator"]) assert.equal(namesGated(c), false, c);
});

test("namesGated: a first word that is an Object.prototype name is no gated tool, so its ungated-looking second word exempts nothing", () => {
  for (const first of ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"]) {
    for (const c of [`${first} show factory-bar waive x`, `${first} list factory-memory owner add`]) assert.equal(namesGated(c), true, c);
  }
});

// ---------------------------------------------------------------------------------------------
// Word splitting (Review Focus 4): the hook's words are the argv the Bash tool's shell hands the tool.

/** The shells BASH_TOOL_SHELL reads as the Bash tool's (Q19 recorded `/bin/zsh`; `bash -c` is read the same way). */
const SHELLS = ["/bin/bash", "/bin/zsh"].filter((s) => existsSync(s));

const ACCEPTED = [
  "factory-bar waive w i --said 'a b'",
  'factory-bar waive w i --said "a b"',
  "factory-bar waive w i --said 'cost $5'",
  'factory-bar waive w i --said "it\'s"',
  "factory-bar waive w i --said ''",
  "factory-bar waive w i --said a'b c'\"d e\"f",
  "factory-bar  waive\tw i --said 'line one\nline two'",
  "factory-memory owner add --roles builder,architect --said 'a=b ~x {a,b} *' --body y",
  "factory-bar waive w i 'a'=ls",
  "factory-bar waive w i --said 'a' 'b'",
  "factory-bar waive w i --said 'a'b'c'",
  "factory-bar waive w i --said 'a'\"b\"'c'",
];

const REFUSED = [
  "factory-bar =ls",
  "factory-bar ''=ls",
  "factory-bar waive x ''=ls",
  'factory-bar waive x ""=ls',
  "factory-bar waive ~/x",
  "factory-bar waive w i --said ~",
  "factory-bar waive {a,b}",
  "factory-bar waive w i --said x{a,b}",
  "factory-bar waive w i --said $HOME",
  'factory-bar waive w i --said "$HOME"',
  "factory-bar waive w i --said `id`",
  "factory-bar waive w i --said *",
  "factory-bar waive w i --said a?",
  "factory-bar waive w i --said [ab]",
  "factory-bar waive w i --said x > out",
  "factory-bar waive w i --said x; ls",
  "factory-bar waive w i --said x & ls",
  "factory-bar waive w i --said x | cat",
  "factory-bar waive w i --said x\nls",
  "factory-bar waive w i --said a\\ b",
  'factory-bar waive w i --said "a\\"b"',
  "factory-bar waive w i --said 'open",
  "factory-bar waive w i --said 'it''s'",
  "factory-bar waive w i #c",
  "factory-bar waive (x)",
];

test("plainWords equals the argv each Bash tool shell hands the tool, for each form it accepts", (t) => {
  assert.ok(SHELLS.length > 0, "no /bin/bash or /bin/zsh to compare with");
  const bin = tempDir(t);
  writeFileSync(join(bin, "factory-bar"), "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\0' \"$a\"; done\n");
  writeFileSync(join(bin, "factory-memory"), readFileSync(join(bin, "factory-bar")));
  chmodSync(join(bin, "factory-bar"), 0o755);
  chmodSync(join(bin, "factory-memory"), 0o755);
  const h = tempDir(t);
  for (const shell of SHELLS) {
    for (const command of ACCEPTED) {
      const r = spawnSync(shell, ["-c", command], { env: { HOME: h, PATH: `${bin}:/usr/bin:/bin` }, cwd: h, encoding: "utf8" });
      assert.equal(r.status, 0, `${shell}: ${command}: ${r.stderr}`);
      const argv = r.stdout.split("\0").slice(0, -1);
      const tool = command.split(" ")[0] ?? "";
      assert.deepEqual(plainWords(command), [tool, ...argv], `${shell}: ${command}`);
    }
  }
});

test("plainWords refuses an expansion, a glob, =, ~, a brace list, redirection, ;, &, | and a second command; the hook writes no token for any", (t) => {
  const h = home(t);
  const ws = workspace(t);
  for (const command of REFUSED) {
    assert.equal(plainWords(command), undefined, command);
    assert.equal(decision(runGate(input(command, "default", ws), h, `${REAL_NODE}:/usr/bin:/bin`)), "ask", command);
  }
  assert.deepEqual(tokens(h), []);
});
