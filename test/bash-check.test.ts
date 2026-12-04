import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { detaching } from "../src/hooks/bash-check.ts";
import { tempDir } from "./helpers/tmp.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(root, "bin/factory-bash-check");

test("each detaching form is refused, naming what detaches", () => {
  for (const command of [
    "factory-run builder --brief b.md --base HEAD &",
    "sleep 100 & echo started",
    "( npm test & )",
    "npm test > out.log 2>&1 &",
    "a; b &\nc",
    "nohup npm test",
    "nohup npm test > out.log",
    "/usr/bin/nohup make",
    "setsid make build",
    "make & disown",
    "disown -h %1",
    "env FOO=1 nohup make",
    "FOO=1 setsid make",
    "if true; then nohup make; fi",
    "cd x && nohup make",
    "echo a | setsid tee f",
    "screen -dmS build make",
    "screen -d -m make",
    "screen -S x -D -m make",
    "tmux new-session -d 'make'",
    "tmux new -s build -d make",
    "tmux detach",
    "tmux detach-client",
    "tmux run-shell -b 'make'",
    "time nohup make",
    "command nohup make",
    "sudo setsid make",
  ]) {
    assert.ok(detaching(command) !== undefined, `not refused: ${command}`);
  }
});

test("the forms behind a wrapper, in tmux's other windows and inside sh -c or eval are refused, each naming what detaches (security m3)", () => {
  for (const [command, found] of [
    // Wrappers that run the command after them, past their own options and values.
    ["timeout 5 nohup make", "`nohup`"],
    ["timeout -s KILL -k 2 5m setsid make", "`setsid`"],
    ["timeout --signal=TERM 5 nohup make", "`nohup`"],
    ["echo x | xargs nohup make", "`nohup`"],
    ["find . -print0 | xargs -0 -n 1 -I {} nohup make {}", "`nohup`"],
    ["stdbuf -oL nohup make", "`nohup`"],
    ["stdbuf -o L -e 0 setsid make", "`setsid`"],
    ["caffeinate -i nohup make", "`nohup`"],
    ["caffeinate -t 600 -w 123 setsid make", "`setsid`"],
    ["env -u FOO nohup make", "`nohup`"],
    ["env -i -C /tmp -u A B=1 nohup make", "`nohup`"],
    ["env -- nohup make", "`nohup`"],
    ["env -S 'nohup make'", "`nohup`"],
    ["env --split-string='setsid make'", "`setsid`"],
    ["exec -a n nohup make", "`nohup`"],
    ["exec -cl setsid make", "`setsid`"],
    ["timeout 5 xargs stdbuf -oL nohup make", "`nohup`"],
    // tmux's other ways to start a command away from the shell.
    ["tmux new-window -d make", "`tmux new-window -d`"],
    ["tmux neww -d -n build make", "`tmux new-window -d`"],
    ["tmux split-window -d make", "`tmux split-window -d`"],
    ["tmux splitw -h -d 'make'", "`tmux split-window -d`"],
    ["tmux -L x new-window -dn build make", "`tmux new-window -d`"],
    // A shell's -c string, and eval's words, are commands too.
    ['bash -c "make &"', "a trailing `&`"],
    ["sh -c 'nohup make'", "`nohup`"],
    ["zsh -c 'cd x && setsid make'", "`setsid`"],
    ["bash -lc 'make & disown'", "a trailing `&`"],
    ["bash -o pipefail -c 'nohup make'", "`nohup`"],
    ["/bin/sh -e -c 'nohup make' name arg", "`nohup`"],
    ["eval 'make &'", "a trailing `&`"],
    ["eval nohup make", "`nohup`"],
    ["xargs sh -c 'nohup make'", "`nohup`"],
    ["sh -c \"bash -c 'eval nohup make'\"", "`nohup`"],
  ] as const) {
    assert.equal(detaching(command), found, command);
  }
});

test("a command a variable names is outside what the check can see: it is allowed", () => {
  assert.equal(detaching("N=nohup; $N make"), undefined);
});

test("each lookalike is allowed", () => {
  for (const command of [
    "a && b",
    "cmd 2>&1",
    "cmd &> f",
    "cmd &>> f",
    "cmd >&2",
    "cmd <&3",
    "echo 'a & b'",
    'echo "a & b"',
    "echo a\\&b",
    "x |& y",
    "a || b",
    "echo nohup",
    "grep -n setsid src/x.ts",
    "git log --grep='disown'",
    "echo hi # a comment & not a command",
    "cat <<'EOF'\nsleep 1 &\nnohup x\nEOF\necho done",
    "cat <<-EOF\n\tsleep 1 &\n\tEOF",
    "screen -ls",
    "screen -r build",
    "tmux ls",
    "tmux list-sessions",
    "tmux attach -t x",
    "npm test",
    "factory-run builder --brief b.md --base HEAD --work w",
    "url='a?b=1&c=2'; echo \"$url\"",
    "echo $((1 & 3))",
    "[[ a && b ]]",
    "timeout 5 make",
    "timeout -s KILL 5 echo nohup",
    "xargs -n 1 echo nohup",
    "stdbuf -oL grep setsid log",
    "caffeinate -t 600 make",
    "env -u FOO make",
    "exec -a n make",
    "tmux new-window -n build",
    "tmux split-window -h",
    "bash -c 'make 2>&1 && echo ok'",
    "sh -c 'echo nohup'",
    "bash script.sh nohup",
    "bash -c",
    "eval echo nohup",
    "eval 'a && b'",
    "",
  ]) {
    assert.equal(detaching(command), undefined, `refused: ${command}`);
  }
});

/** A factory workspace: a folder holding `factory.md` and `ledger/`. */
function workspace(dir: string): string {
  const ws = join(dir, "ws");
  mkdirSync(join(ws, "ledger"), { recursive: true });
  mkdirSync(join(ws, "src", "deep"), { recursive: true });
  writeFileSync(join(ws, "factory.md"), "# factory\n");
  return ws;
}

/** The node running this test, its folder first on PATH. */
const NODE_PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;

function hook(cwd: string, input: string, env: Record<string, string>): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(BIN, [], { cwd, input, env, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const call = (command: string): string =>
  JSON.stringify({ session_id: "s", cwd: "/x", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

test("in a factory workspace, the hook refuses a detach with exit 2 and one line, and allows the rest", (t) => {
  const ws = workspace(tempDir(t));
  for (const cwd of [ws, join(ws, "src", "deep")]) {
    const refused = hook(cwd, call("nohup npm test &"), { PATH: NODE_PATH });
    assert.equal(refused.status, 2, refused.stderr);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /^factory-bash-check: .*run_in_background.*\n$/);
    assert.equal(refused.stderr.split("\n").length, 2);
    const allowed = hook(cwd, call("npm test 2>&1 && echo ok"), { PATH: NODE_PATH });
    assert.deepEqual(allowed, { status: 0, stdout: "", stderr: "" });
  }
  // The session's folder may come as $CLAUDE_PROJECT_DIR while the hook's folder is elsewhere.
  const away = tempDir(t);
  const byEnv = hook(away, call("setsid make"), { PATH: NODE_PATH, CLAUDE_PROJECT_DIR: ws });
  assert.equal(byEnv.status, 2, byEnv.stderr);
});

test("malformed hook input is allowed, with a note on stderr (it fails open)", (t) => {
  const ws = workspace(tempDir(t));
  for (const input of ["", "not json", "[]", JSON.stringify({ tool_input: {} }), JSON.stringify({ tool_input: { command: 3 } })]) {
    const r = hook(ws, input, { PATH: NODE_PATH });
    assert.equal(r.status, 0, `${input}: ${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^factory-bash-check: .+\n$/, input);
  }
});

test("outside a factory workspace the hook allows everything, prints nothing and starts no node", (t) => {
  const dir = tempDir(t);
  const fake = join(dir, "fake-bin");
  mkdirSync(fake);
  const marker = join(dir, "node-ran");
  writeFileSync(join(fake, "node"), `#!/bin/sh\necho ran > '${marker}'\nexit 1\n`);
  chmodSync(join(fake, "node"), 0o755);
  // factory.md alone, or ledger/ alone, is not a workspace.
  const half = join(dir, "half");
  mkdirSync(join(half, "ledger"), { recursive: true });
  const other = join(dir, "other");
  mkdirSync(other);
  writeFileSync(join(other, "factory.md"), "");
  for (const cwd of [dir, half, other]) {
    for (const command of ["nohup make &", "not json at all"]) {
      const r = hook(cwd, command.startsWith("not") ? command : call(command), { PATH: `${fake}:/usr/bin:/bin` });
      assert.deepEqual(r, { status: 0, stdout: "", stderr: "" }, cwd);
    }
  }
  assert.equal(existsSync(marker), false, "the hook started node outside a workspace");
});

test("hooks.json registers the Bash check as a PreToolUse hook, beside the session start", () => {
  const hooks = JSON.parse(readFileSync(join(root, "hooks/hooks.json"), "utf8")) as {
    hooks: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]>;
  };
  assert.equal(hooks.hooks["SessionStart"]?.length, 1);
  const pre = hooks.hooks["PreToolUse"]?.filter((e) => e.hooks.some((h) => h.command.includes("factory-bash-check")));
  assert.equal(pre?.length, 1);
  assert.equal(pre?.[0]?.matcher, "Bash");
  assert.deepEqual(pre?.[0]?.hooks, [{ type: "command", command: '/bin/sh "${CLAUDE_PLUGIN_ROOT}/bin/factory-bash-check"' }]);
});
