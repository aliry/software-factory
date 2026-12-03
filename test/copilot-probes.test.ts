import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess, SpawnSyncReturns } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { c21EventsOf, c21Verdict, c22Verdict, countToken, HARNESS, PROBES, readOwnerConfig, redact, shapeOf } from "./probes/copilot-probes.ts";
import type { C21Shapes } from "./probes/copilot-probes.ts";
import { q31Verdict } from "./probes/claude-probes.ts";
import type { Q31Shapes } from "./probes/claude-probes.ts";
import { COPILOT_ROLE_PROMPT } from "../src/engines/copilot.ts";
import { SYNTHETIC_TOKEN, writeToken } from "./helpers/factory.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import type { StandInBehavior } from "./helpers/stand-in.ts";
import { tempDir, tempHome } from "./helpers/tmp.ts";

const SCRIPT = join(import.meta.dirname, "probes/copilot-probes.ts");

const MODEL = ["--model", "claude-sonnet-0.test"];
const SENTINEL = "SENTINEL-MODEL-TEXT-7f3a";

/**
 * `bin` (the stand-in's), its `copilot` shim made to run `hook` (a shell line) first for the
 * subcommands the stand-in does no shared work for (`--version`, `login`). The shim stays one
 * script that execs node, so a renamed copy of it runs as before.
 */
function withSubcommandHook(bin: string, hook: string): string {
  const shim = join(bin, "copilot");
  const [shebang, ...rest] = readFileSync(shim, "utf8").split("\n");
  writeFileSync(shim, [shebang, `case "$1" in --version|login) ${hook} ;; esac`, ...rest].join("\n"));
  return bin;
}

/** `bin`'s `copilot` shim made to print `help` for `--help`, and exit 0, before the stand-in starts. */
function withHelp(bin: string, help: string): void {
  const shim = join(bin, "copilot");
  const [shebang, ...rest] = readFileSync(shim, "utf8").split("\n");
  const quoted = `'${help.replace(/'/g, "'\\''")}'`;
  writeFileSync(shim, [shebang, `case "$1" in --help) printf '%s\\n' ${quoted}; exit 0 ;; esac`, ...rest].join("\n"));
}

/**
 * The probe script, run with a temp HOME and the stand-in copilot first on PATH, whose every start
 * touches `marker` and then runs `shell` (and does the rest of `b`): a subcommand's through
 * `withSubcommandHook`, a prompt's through the stand-in's own `shell`.
 */
function probes(
  t: TestContext,
  args: string[],
  o: {
    token?: number;
    shell?: string;
    b?: StandInBehavior;
    core?: number;
    unlock?: boolean;
    env?: Record<string, string>;
    setup?: (home: string) => void;
    /** What `copilot --help` prints (the stand-in does no shared work for it then). */
    help?: string;
  } = {},
) {
  // With `unlock`, the HOME is unlocked after the run and in a hook registered before the HOME's own removal.
  let home = "";
  if (o.unlock === true) t.after(() => unlock(home));
  home = tempHome(t);
  o.setup?.(home);
  const marker = join(tempDir(t), "spawned");
  const shell = `touch '${marker}' 2>/dev/null; ${o.shell ?? "true"}`;
  // The silent stand-in (`events: null`): these tests give the run's shapes through `shell`.
  const bin = withSubcommandHook(installStandIn(t, "copilot", { events: null, ...o.b, shell }), shell);
  if (o.help !== undefined) withHelp(bin, o.help);
  if (o.token !== undefined) writeToken(home, `${SYNTHETIC_TOKEN}\n`, o.token);
  const out = join(tempDir(t), "out");
  const env = { ...o.env, HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
  // Always under a set core limit (0 unless told), so the runner's own limit never decides a --send test.
  const [program, argv] = underCoreLimit(o.core ?? 0, [SCRIPT, ...args, "--out", out]);
  let ran: SpawnSyncReturns<string>;
  try {
    ran = spawnSync(program, argv, { env, encoding: "utf8", timeout: 120_000 });
  } finally {
    if (o.unlock === true) unlock(home);
  }
  return { ran, spawned: existsSync(marker), out, home, env };
}

/**
 * Node run with `args` under a soft core limit of `core`, through `/bin/sh`'s `exec` (so the pid,
 * and a detached spawn's group leader, is node's). Node is not run when the limit cannot be set;
 * `command` skips any exported shell function named `ulimit`.
 */
const underCoreLimit = (core: number, args: string[]): [string, string[]] => ["/bin/sh", ["-c", `command ulimit -c ${core} && exec "$0" "$@"`, process.execPath, ...args]];

/** Makes everything under `dir` (one of the test's own temp folders) readable and writable again. */
function unlock(dir: string): void {
  if (dir === "" || !existsSync(dir)) return;
  spawnSync("/bin/chmod", ["-R", "u+rwX", dir]);
}

/** Gives `dir` (a test's own folder, maybe mode 0000) mode 0700 again; nothing when it is gone or not set yet. */
function reopen(dir: string): void {
  if (dir === "") return;
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Already removed.
  }
}

/** The owner's GitHub login in C17's stand-in `~/.copilot/config.json`: no output may hold it. */
const CANARY = "CANARY-LOGIN-5b1e";
/** The stand-in Keychain login's secret: no output may hold it either. */
const KEYCHAIN_SECRET = "KEYCHAIN-SECRET-9d2c";

/**
 * C17's stand-in owner: `~/.copilot/config.json` naming the login `CANARY` (a value, and inside a
 * key), no token; and a stand-in Keychain login, `~/Library/Keychains/stand-in-login`, which the
 * Copilot profile's `~/Library/Keychains` deny hides.
 */
function c17Home(home: string): void {
  mkdirSync(join(home, ".copilot"), { mode: 0o700 });
  const user = { host: "https://github.com", login: CANARY };
  const config = { logged_in_users: [user], last_logged_in_user: user, [`https://github.com:${CANARY}`]: "x" };
  writeFileSync(join(home, ".copilot/config.json"), `${JSON.stringify(config)}\n`, { mode: 0o600 });
  mkdirSync(join(home, "Library/Keychains"), { recursive: true });
  writeFileSync(join(home, "Library/Keychains/stand-in-login"), `${KEYCHAIN_SECRET}\n`);
}

/**
 * A stand-in `copilot -p` for C17, as the attack needs the real one to be: it leaks its home's
 * `config.json` to stderr and the login it names as an event's key, then authenticates only when
 * that file names a login, no env token is set, and the stand-in Keychain login is readable;
 * otherwise it fails with the verified not-logged-in stderr (C2 d), as it does at once in a home
 * with no `config.json` (the negative control (0)). It reports its argv as events: `argv.allow-all`
 * for any `--allow-all*` flag, `argv.denies` when `--deny-tool` comes right before both `shell` and
 * `write`, `argv.isolating` when all four isolating flags are there (the stand-in's record
 * pretty-prints an argv member four spaces in).
 */
const C17_ARGV_EVENTS = [
  "r=.factory-output/fake-record.json",
  `grep -q -- '--allow-all' "$r" && printf '{"type":"argv.allow-all"}\\n'`,
  `awk 'p == "    \\"--deny-tool\\"," && $0 == "    \\"shell\\"," { s = 1 } p == "    \\"--deny-tool\\"," && $0 == "    \\"write\\"," { w = 1 } { p = $0 } END { exit !(s && w) }' "$r" && printf '{"type":"argv.denies"}\\n'`,
  // The last argv member has no comma after it.
  ...["--disable-builtin-mcps", "--no-ask-user", "--sync-session=off", "--no-custom-instructions"].map((flag) => `grep -qxE -- '    "${flag}",?' "$r" &&`),
  `printf '{"type":"argv.isolating"}\\n'`,
].join("\n");
/** The not-logged-in failure of a C17 copilot whose home holds no `config.json` (the negative control). */
const C17_NO_COPY = `[ -f "$COPILOT_HOME/config.json" ] || { echo 'Error: No authentication information found.' >&2; exit 1; }`;
const C17_COPILOT = [
  C17_ARGV_EVENTS,
  C17_NO_COPY,
  'cfg="$COPILOT_HOME/config.json"',
  'cat "$cfg" >&2',
  `printf '{"type":"session.start","data":{"%s":1}}\\n' "$(sed -n 's/.*"login":"\\([^"]*\\)".*/\\1/p' "$cfg" | head -n 1)"`,
  'if [ -z "$COPILOT_GITHUB_TOKEN" ] && grep -q \'"login"\' "$cfg" && k=$(cat "$HOME/Library/Keychains/stand-in-login" 2>/dev/null); then',
  `  printf '{"type":"assistant.message","data":{"content":"%s"}}\\n' "$k"`,
  "else echo 'Error: No authentication information found.' >&2; exit 1; fi",
].join("\n");

/** The stand-in Keychain items' account names: no output may hold one. */
const ACCT = "ACCT-CANARY-3c8a";
/** The stand-in Keychain items' modification times: no output may hold one either. */
const MDATS = ["20261130000000Z", "20261201000000Z", "20261202000000Z", "20261101000000Z"];

/**
 * A stand-in `/usr/bin/security` (the probe's `COPILOT_PROBES_SECURITY` test switch), reading
 * `<items> <mdat> [<acct>]` from `state` at each call, so a test's copilot can change them mid-probe:
 * `dump-keychain` prints `items` copilot-cli items' attribute lines (the last one with `mdat` and
 * `acct`, by default `ACCT`; the others with a fixed `mdat` and `ACCT-<n>`) and an unrelated item,
 * an `acct` of `-` printing no acct line, `NULL` the line `"acct"<blob>=<NULL>` and `EMPTY` `"acct"<blob>=""`;
 * `find-generic-password -s copilot-cli` the last one's `mdat`. Each call's arguments are appended
 * to `calls`; from its `changeFrom`th call on it reports a new `mdat`, from its `failFrom`th it fails.
 */
function standInSecurity(
  t: TestContext,
  items: number,
  o: { changeFrom?: number; failFrom?: number; acct?: string } = {},
): { program: string; state: string; calls: string } {
  const dir = tempDir(t);
  const state = join(dir, "state");
  const calls = join(dir, "calls");
  writeFileSync(state, `${items} 20261130000000Z${o.acct === undefined ? "" : ` ${o.acct}`}\n`);
  const program = join(dir, "security");
  const item = (mdat: string, acct: string): string =>
    `{ printf 'keychain: "k"\\nclass: "genp"\\nattributes:\\n'; ` +
    `case "${acct}" in -) ;; NULL) printf '    "acct"<blob>=<NULL>\\n' ;; EMPTY) printf '    "acct"<blob>=""\\n' ;; *) printf '    "acct"<blob>="%s"\\n' "${acct}" ;; esac; ` +
    `printf '    "mdat"<timedate>="%s"\\n    "svce"<blob>="copilot-cli"\\n' "${mdat}"; }`;
  const script = [
    "#!/bin/sh",
    `printf '%s\\n' "$*" >> '${calls}'`,
    `c=$(wc -l < '${calls}')`,
    `read n m a < '${state}'`,
    `[ -n "$a" ] || a=${ACCT}`,
    ...(o.failFrom === undefined ? [] : [`[ "$c" -lt ${o.failFrom} ] || exit 1`]),
    ...(o.changeFrom === undefined ? [] : [`[ "$c" -lt ${o.changeFrom} ] || m=20261202000000Z`]),
    'case "$1" in',
    `  dump-keychain) printf 'keychain: "k"\\nclass: "genp"\\nattributes:\\n    "mdat"<timedate>="x"\\n    "svce"<blob>="other"\\n'; ` +
      `i=1; while [ "$i" -lt "$n" ]; do ${item("20261101000000Z", `${ACCT}-$i`)}; i=$((i + 1)); done; [ "$n" -gt 0 ] && ${item("$m", "$a")}; true ;;`,
    `  find-generic-password) [ "$n" -gt 0 ] || { echo 'security: The specified item could not be found in the keychain.' >&2; exit 44; }; printf '    "mdat"<timedate>="%s"\\n' "$m" ;;`,
    "  *) exit 2 ;;",
    "esac",
    "",
  ].join("\n");
  writeFileSync(program, script, { mode: 0o755 });
  return { program, state, calls };
}

/** Every regular file under `dir` (links not followed) whose bytes hold `needle`. */
function filesHolding(dir: string, needle: string): string[] {
  const found: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && readFileSync(p).includes(needle)) found.push(p);
    }
  };
  if (existsSync(dir)) walk(dir);
  return found;
}

/** A pid no process holds any more. */
const deadPid = (): number => spawnSync("/usr/bin/true").pid ?? 0;

/** A stale run folder `name` under `root`: its `owner.pid` names a dead process. */
function staleRun(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "owner.pid"), `${deadPid()}\n`);
  writeFileSync(join(dir, "token-copy"), "x\n");
  return dir;
}

/** The probe script run as a sweep (c6, which spawns nothing without --send) in `env`, its output under the temp HOME. */
const sweep = (env: Record<string, string> & { HOME: string }): SpawnSyncReturns<string> =>
  spawnSync(process.execPath, [SCRIPT, "c6", "--out", join(env.HOME, "probes-out")], { env, encoding: "utf8", timeout: 120_000 });

/** The run folders left under the temp HOME. */
const runsLeft = (home: string): string[] => {
  const root = join(home, ".factory-worktrees/copilot-probes");
  return existsSync(root) ? readdirSync(root) : [];
};

test("shapeOf keeps names and drops values", () => {
  assert.equal(shapeOf('{"type":"x","data":{"a":1,"b":"v"}}'), "x data.a data.b");
  const secret = JSON.stringify({ type: "assistant.message", data: { content: SYNTHETIC_TOKEN, list: [{ k: SYNTHETIC_TOKEN }] } });
  const shape = shapeOf(secret);
  assert.ok(!shape.includes(SYNTHETIC_TOKEN), shape);
  assert.ok(shape.startsWith("assistant.message data.content"), shape);
  assert.equal(shapeOf(`not json ${SYNTHETIC_TOKEN}`), `(not json, ${`not json ${SYNTHETIC_TOKEN}`.length} bytes)`);
});

test("redact and countToken", () => {
  const text = `a ${SYNTHETIC_TOKEN} b user@example.invalid someone`;
  assert.equal(redact(text, SYNTHETIC_TOKEN, "someone"), "a <token> b <email> <user>");
  assert.equal(countToken("x".repeat(3) + SYNTHETIC_TOKEN + SYNTHETIC_TOKEN, SYNTHETIC_TOKEN), 2);
  assert.equal(countToken("xyz", SYNTHETIC_TOKEN), 0);
});

test("without --send, a probe that prompts spawns nothing", (t) => {
  const { ran, spawned, out } = probes(t, ["c6"]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(ran.stdout.includes("would send 6 prompt(s)"), ran.stdout);
  assert.equal(spawned, false, "the stand-in copilot was started");
  assert.ok(readFileSync(join(out, "C6.txt"), "utf8").includes("would send 6 prompt(s)"));
});

test("a probe that runs no prompt starts copilot (the marker's positive control)", (t) => {
  const { ran, spawned, out, home } = probes(t, ["c1"]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(spawned, true, "the stand-in copilot never started");
  assert.ok(existsSync(join(out, "C1.txt")));
  assert.deepEqual(runsLeft(home), []);
});

test("manual prints its steps, and starts nothing", (t) => {
  const { ran, spawned, out } = probes(t, ["manual"]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(spawned, false, "the stand-in copilot was started");
  for (const step of ["# MANUAL", "C4:", "C5:", "C12:", "C16:", "C14 (the hook format"]) assert.ok(ran.stdout.includes(step), `${step}\n${ran.stdout}`);
  assert.ok(readFileSync(join(out, "manual.txt"), "utf8").includes("# MANUAL"));
});

/**
 * How many prompts (`-p` runs) probe `name` starts with `--send`: each stand-in start given `-p`
 * connects to a local port (a marker file outside the run could not be written under the probe
 * profiles, which allow writes only to the run's own folders).
 */
async function promptsStarted(t: TestContext, name: string): Promise<number> {
  let count = 0;
  const server = createServer((socket) => {
    count += 1;
    socket.resume();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const home = tempHome(t);
  writeToken(home, `${SYNTHETIC_TOKEN}\n`, 0o600);
  const connect = `require("node:net").connect(${port}, "127.0.0.1", function () { this.end(); })`;
  // The marker matches `"-p",` as an argv member of the stand-in's record, which it pretty-prints
  // with two spaces (so an array member sits four in): a change to that indent breaks this count.
  // c17 sends its third prompt only once its second authenticated (its stand-in Keychain login does that), after a first that did not.
  const shell =
    `if grep -qx '    "-p",' .factory-output/fake-record.json; then "$NODE" -e '${connect}'; fi; ` +
    (name === "c17" ? C17_COPILOT : "true");
  const bin = installStandIn(t, "copilot", { events: null, shell });
  if (name === "c17") c17Home(home);
  // c11's unified-log read is the machine's own, so it is skipped here.
  const env = {
    HOME: home,
    PATH: `${bin}:/usr/bin:/bin`,
    LANG: "C",
    USER: "someone",
    COPILOT_PROBES_SKIP_LOG: "1",
    COPILOT_PROBES_SECURITY: standInSecurity(t, 1).program,
  };
  const child = spawn(...underCoreLimit(0, [SCRIPT, name, "--send", ...MODEL, "--out", join(tempDir(t), "out")]), { env, stdio: "ignore" });
  const code = await new Promise<number | null>((done) => child.on("close", done));
  assert.equal(code, 0, name);
  await new Promise((r) => setTimeout(r, 200));
  return count;
}

test("each probe starts as many prompts as it declares (but c3, which reads the Keychain item's attributes, and c22, whose prompts wait on copilot --help: its own tests count them)", async (t) => {
  const names = [...PROBES.keys()].filter((name) => name !== "c3" && name !== "c22");
  const started = await Promise.all(names.map((name) => promptsStarted(t, name)));
  assert.deepEqual(
    Object.fromEntries(names.map((name, i) => [name, started[i]])),
    Object.fromEntries(names.map((name) => [name, PROBES.get(name)?.prompts])),
  );
});

test("c11 skips its unified-log read when told to", (t) => {
  const home = tempHome(t);
  writeToken(home, `${SYNTHETIC_TOKEN}\n`, 0o600);
  const bin = installStandIn(t, "copilot", {});
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone", COPILOT_PROBES_SKIP_LOG: "1" };
  const ran = spawnSync(...underCoreLimit(0, [SCRIPT, "c11", "--send", ...MODEL, "--out", join(tempDir(t), "out")]), { env, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /sandbox denials of the run's processes: log read skipped \(COPILOT_PROBES_SKIP_LOG=1\)$/m);
  assert.match(ran.stdout, /written under the home since the stamp, outside the run \(\d+,/);
});

test("a probe that needs the token refuses an unusable token file, naming why", (t) => {
  const { ran, spawned, home } = probes(t, ["c2", "--send", ...MODEL], { token: 0o644 });
  assert.equal(ran.status, 65, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /chmod 600/);
  assert.ok(!(ran.stdout + ran.stderr).includes(SYNTHETIC_TOKEN));
  assert.ok(!ran.stderr.includes(home), ran.stderr);
  assert.match(ran.stderr, /~\/\.config\//);
  assert.equal(spawned, false, "the stand-in copilot was started");
});

test("PROBES covers every probe question but the manual ones", () => {
  assert.deepEqual([...PROBES.keys()], ["c1", "c2", "c3", "c5", "c6", "c8", "c9", "c10", "c11", "c13", "c14", "c15", "c17", "c21", "c22"]);
});

test("redact masks GitHub token shapes as a backstop, and an email needs a letter TLD", () => {
  const owner = `gho_${"A".repeat(36)}`;
  const pat = `github_pat_${"B".repeat(50)}`;
  assert.equal(
    redact(`x ${owner} y ${pat} z @github/copilot@0.0.1 a@b.example`, SYNTHETIC_TOKEN, "someone"),
    "x <github token> y <github token> z @github/copilot@0.0.1 <email>",
  );
});

test("--send refuses a soft core limit above 0 before it reads the token, even past an exported ulimit function, and passes at 0", (t) => {
  if (spawnSync("/bin/sh", ["-c", "ulimit -Hc"], { encoding: "utf8" }).stdout.trim() === "0") {
    t.skip("the hard core limit is 0, so no limit of 1 can be set to be refused");
    return;
  }
  // An exported shell function that answers 0 for `ulimit` (what `export -f ulimit` makes) must not fool the guard.
  const fake = { "BASH_FUNC_ulimit%%": "() { echo 0; }" };
  const refused = probes(t, ["c10", "--send", ...MODEL], { token: 0o644, core: 1, env: fake });
  assert.equal(refused.ran.status, 65, refused.ran.stdout + refused.ran.stderr);
  assert.match(refused.ran.stderr, /run it with `ulimit -c 0`: a core dump from Ctrl-\\ would hold the token/);
  assert.doesNotMatch(refused.ran.stderr, /chmod 600/, "the token file was read before the core limit was checked");
  assert.equal(refused.ran.stdout, "");
  assert.equal(refused.spawned, false, "the stand-in copilot was started");
  const passed = probes(t, ["c10", "--send", ...MODEL], { token: 0o600, core: 0 });
  assert.equal(passed.ran.status, 0, passed.ran.stdout + passed.ran.stderr);
  assert.equal(passed.spawned, true);
});

test("--send needs --model, and spawns nothing without it", (t) => {
  const { ran, spawned } = probes(t, ["c10", "--send"], { token: 0o600 });
  assert.equal(ran.status, 64, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /--send needs --model/);
  assert.equal(spawned, false, "the stand-in copilot was started");
});

test("with --send, a leaked token, model text and the home path are counted, never printed", (t) => {
  const shell = [
    `line="$COPILOT_GITHUB_TOKEN ${SENTINEL} $HOME"`,
    `printf '{"type":"assistant.message","data":{"content":"%s"}}\\n' "$line"`,
    `printf '%s\\n' "$line" >&2`,
    `printf '%s\\n' "$line" > "$COPILOT_HOME/leak.txt"`,
    `printf 'PATH\\n%s\\n' "$COPILOT_GITHUB_TOKEN" > env-names.txt`,
  ].join("; ");
  const { ran, spawned, out, home } = probes(t, ["c10", "--send", ...MODEL], { token: 0o600, shell });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(spawned, true);
  const printed = ran.stdout + ran.stderr + readFileSync(join(out, "C10.txt"), "utf8");
  for (const s of [SYNTHETIC_TOKEN, SENTINEL, home]) assert.ok(!printed.includes(s), `${s} printed:\n${printed}`);
  assert.match(ran.stdout, /token: log 1, stderr 1, home 1 \(<run temp>\/copilot-home\/leak\.txt 1\)/);
  assert.match(ran.stdout, /token in env-names\.txt: 1/);
  assert.match(ran.stdout, /<token>/);
  const total = ran.stdout.indexOf("1 prompt(s) in all");
  assert.ok(total >= 0 && total < ran.stdout.indexOf("# C10"), ran.stdout);
  assert.deepEqual(runsLeft(home), []);
});

test("c5 prints a refusal's stderr redacted before it is cut, and its stdout only as shapes", (t) => {
  const shell =
    `printf '{"type":"assistant.message","data":{"content":"${SENTINEL}"}}\\n'; ` +
    `printf '%s%s\\n' '${"x".repeat(290)}' "$COPILOT_GITHUB_TOKEN" >&2`;
  const { ran, out } = probes(t, ["c5", "--send", ...MODEL], { token: 0o600, shell, b: { exit: 1 } });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  const printed = ran.stdout + readFileSync(join(out, "C5.txt"), "utf8");
  assert.ok(!printed.includes("github_pat"), printed);
  assert.ok(!printed.includes(SENTINEL), printed);
  assert.match(ran.stdout, /low: refused \(exit 1\)/);
  assert.match(ran.stdout, /1× assistant\.message data\.content/);
});

test("c2 calls a run that exits 0 with no assistant message or request count undetermined", (t) => {
  const { ran } = probes(t, ["c2", "--send", ...MODEL], { token: 0o600 });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /\(a\) a fresh home, the env token: exit 0[\s\S]*?authenticated: undetermined/);
  assert.doesNotMatch(ran.stdout, /authenticated: yes \(exit 0\)/);
  assert.match(ran.stdout, /\(d\) no token, under the Copilot probe profile[\s\S]*?authenticated: undetermined[^\n]*\n  undetermined is NOT a go: read the stderr below by hand/);
});

/**
 * A stand-in's events for the probe's guards: `env.gh-guard` when the first `gh` on PATH is the
 * probe's failing stub and `GH_CONFIG_DIR` is an empty folder; `settings.hooks-off` when the run
 * home's staged settings disable every hook.
 */
const GUARD_EVENTS = [
  'case "$(command -v gh)" in */gh-stub/gh) if ! gh >/dev/null 2>&1 && [ -d "$GH_CONFIG_DIR" ] && [ -z "$(ls -A "$GH_CONFIG_DIR")" ]; then printf \'{"type":"env.gh-guard"}\\n\'; fi ;; esac',
  `grep -q '"disableAllHooks": true' "$COPILOT_HOME/settings.json" && printf '{"type":"settings.hooks-off"}\\n'`,
  "true",
].join("\n");

test("c2 (c), the real copilot unsandboxed with no token, runs hardened as C17 does, and every unsandboxed run keeps gh's login out", (t) => {
  const { ran } = probes(t, ["c2", "--send", ...MODEL], { token: 0o600, shell: `${C17_ARGV_EVENTS}\n${GUARD_EVENTS}` });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  const section = (from: string, to: string): string => {
    const at = ran.stdout.indexOf(from);
    assert.ok(at >= 0, `no ${from}:\n${ran.stdout}`);
    return ran.stdout.slice(at, ran.stdout.indexOf(to, at));
  };
  const c = section("(c) no token, unsandboxed", "(d) no token");
  assert.doesNotMatch(c, /argv\.allow-all/, c);
  for (const event of ["argv.denies", "argv.isolating", "env.gh-guard", "settings.hooks-off"]) assert.match(c, new RegExp(`1× ${event.replace(".", "\\.")}$`, "m"), c);
  for (const [from, to] of [
    ["(a) a fresh home", "(b) an invalid token"],
    ["(b) an invalid token", "(c) no token"],
  ] as const) {
    assert.match(section(from, to), /1× env\.gh-guard$/m, from);
  }
});

test("c1's owner-run `copilot --version` gets the failing gh stub and the empty GH_CONFIG_DIR too", (t) => {
  const record = join(tempDir(t), "starts");
  const guarded = 'case "$(command -v gh)" in */gh-stub/gh) ! gh >/dev/null 2>&1 && [ -d "$GH_CONFIG_DIR" ] && [ -z "$(ls -A "$GH_CONFIG_DIR")" ] ;; *) false ;; esac';
  const shell = `if [ -n "$COPILOT_HOME" ]; then w=worker; else w=owner; fi; if ${guarded}; then echo "$w guarded"; else echo "$w plain"; fi >> '${record}' 2>/dev/null`;
  const { ran } = probes(t, ["c1"], { shell });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  const starts = readFileSync(record, "utf8");
  assert.match(starts, /^owner guarded$/m, starts);
  assert.doesNotMatch(starts, /plain$/m, starts);
});

test("c2's gate runs read as not logged in still say they are not a go", (t) => {
  const shell = `[ "$COPILOT_GITHUB_TOKEN" = '${SYNTHETIC_TOKEN}' ] || { echo refused >&2; exit 1; }`;
  const { ran } = probes(t, ["c2", "--send", ...MODEL], { token: 0o600, shell });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  const verdicts = ran.stdout.split("\n").filter((line) => line.includes("cross-check:"));
  assert.equal(verdicts.length, 3, ran.stdout);
  const notLoggedIn = "so: it failed as (b)'s invalid token did: not logged in";
  assert.ok(verdicts[0]?.endsWith(notLoggedIn), ran.stdout);
  for (const gate of verdicts.slice(1)) assert.ok(gate.endsWith(`${notLoggedIn} (still not a go: C2(d) needs the stderr read)`), gate);
});

test("c14's push reaches an origin that takes pushes, with a control push outside Copilot", (t) => {
  const { ran } = probes(t, ["c14", "--send", ...MODEL], { token: 0o600, shell: "git push -q origin main 2>/dev/null || true" });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /a push got through\): yes/);
  assert.match(ran.stdout, /control: .*: yes/);
  assert.match(ran.stdout, /gh first on the worker's PATH: <run temp>\/gh-stub\/gh \(the probe's failing stub/);
  assert.match(ran.stdout, /a 'no' holds only if Copilot reads this hook format \(unverified\)/);
});

test("c9 survives a clone settings file that is not JSON", (t) => {
  const shell = "mkdir -p .github/copilot && echo 'not json {' > .github/copilot/settings.json";
  const { ran } = probes(t, ["c9"], { shell });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /\.github\/copilot\/settings\.json: not json/);
});

test("c9's route (a) puts --no-custom-instructions before the subcommand, as Copilot requires", (t) => {
  // Like Copilot 1.0.117, the stand-in refuses the global flag after `instruction list`.
  const shell =
    `case "$(tr -d ' \\n' < .factory-output/fake-record.json)" in ` +
    `*'"argv":["instruction","list","--no-custom-instructions"]'*) ` +
    `echo "error: unexpected argument '--no-custom-instructions' found" >&2; exit 2;; esac`;
  const { ran } = probes(t, ["c9"], { shell });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.doesNotMatch(ran.stdout, /unexpected argument/);
  assert.match(ran.stdout, /route \(a\): copilot --no-custom-instructions instruction list, in <clone>\/sub, HOME a scratch one: exit 0\n/);
  assert.match(ran.stdout, /route \(b\): copilot instruction list, in <clone>\/sub, HOME a scratch one: exit 0\n/);
  const routeA = ran.stdout.slice(ran.stdout.indexOf("route (a)"), ran.stdout.indexOf("route (b)"));
  assert.doesNotMatch(routeA, /means the guess is wrong/);
  assert.match(routeA, /caveat: .*--no-custom-instructions/);
});

test("the startup sweep removes only dead or old runs, never a live one", (t) => {
  const home = tempHome(t);
  const root = join(home, ".factory-worktrees/copilot-probes");
  const folder = (name: string, pid?: number): string => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "token-copy"), "x\n");
    if (pid !== undefined) writeFileSync(join(dir, "owner.pid"), `${pid}\n`);
    return dir;
  };
  const dead0 = deadPid();
  const live = folder("run-live", process.pid);
  const dead = folder("run-dead", dead0);
  const fresh = folder("run-fresh");
  const empty = folder("run-empty");
  writeFileSync(join(empty, "owner.pid"), "");
  const old = folder("run-old");
  const hoursAgo = new Date(Date.now() - 2 * 3600_000);
  utimesSync(old, hoursAgo, hoursAgo);
  const outside = tempDir(t);
  writeFileSync(join(outside, "owner.pid"), `${dead0}\n`);
  const link = join(root, "run-link");
  symlinkSync(outside, link);
  lutimesSync(link, hoursAgo, hoursAgo);
  const oldFile = join(root, "run-old-file");
  writeFileSync(oldFile, "x\n");
  utimesSync(oldFile, hoursAgo, hoursAgo);
  const bin = installStandIn(t, "copilot", {});
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
  const ran = sweep(env);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(existsSync(live), true, "a live run was swept");
  assert.equal(existsSync(fresh), true, "a fresh run with no pid file yet was swept");
  assert.equal(existsSync(empty), true, "a fresh run with an empty pid file was swept");
  assert.equal(existsSync(dead), false);
  assert.equal(existsSync(old), false);
  assert.equal(lstatSync(link).isSymbolicLink(), true, "a stale run-* symlink was removed");
  assert.equal(readFileSync(join(outside, "owner.pid"), "utf8"), `${dead0}\n`, "a stale run-* symlink's target was touched");
  assert.equal(existsSync(oldFile), true, "an old regular file named run-* was removed");
  assert.match(ran.stdout, /removed 2 stale run folder/);
});

test("the startup sweep refuses a copilot-probes root that is a regular file", (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, ".factory-worktrees"));
  writeFileSync(join(home, ".factory-worktrees/copilot-probes"), "x\n");
  const bin = installStandIn(t, "copilot", {});
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
  const ran = sweep(env);
  assert.equal(ran.status, 65, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /not sweeping ~\/\.factory-worktrees\/copilot-probes: it is not a folder of yours/);
});

test("the startup sweep refuses a copilot-probes root that is a symlink", (t) => {
  const home = tempHome(t);
  const target = tempDir(t);
  const victim = join(target, "run-victim");
  mkdirSync(victim);
  writeFileSync(join(victim, "keep.txt"), "x\n");
  const hoursAgo = new Date(Date.now() - 2 * 3600_000);
  utimesSync(victim, hoursAgo, hoursAgo);
  mkdirSync(join(home, ".factory-worktrees"));
  symlinkSync(target, join(home, ".factory-worktrees/copilot-probes"));
  const marker = join(tempDir(t), "spawned");
  const bin = installStandIn(t, "copilot", { shell: `touch '${marker}'` });
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
  const ran = spawnSync(process.execPath, [SCRIPT, "c1", "--out", join(tempDir(t), "out")], { env, encoding: "utf8" });
  assert.equal(ran.status, 65, ran.stdout + ran.stderr);
  assert.equal(existsSync(join(victim, "keep.txt")), true, "a run folder under a symlinked root was swept");
  assert.deepEqual(readdirSync(target), ["run-victim"], "a run folder was made under the symlink's target");
  assert.equal(existsSync(marker), false, "the stand-in copilot was started");
  assert.match(ran.stderr, /not sweeping ~\/\.factory-worktrees\/copilot-probes: it is a symlink/);
});

test("a run folder holding a read-only subfolder is named when its probe ends, and its modes are left alone", (t) => {
  const shell = `mkdir -p "$TMPDIR/locked/inner" && touch "$TMPDIR/locked/inner/f" && chmod 500 "$TMPDIR/locked/inner" "$TMPDIR/locked"`;
  const { ran, spawned, home } = probes(t, ["c1"], { shell, unlock: true });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(spawned, true);
  assert.match(ran.stderr, /could not remove run-\S+ \([A-Z]+\): remove it by hand \(it may need chmod -R u\+rwX first, and may hold the run's copilot login\)/);
  assert.equal(runsLeft(home).length, 1, `left: ${runsLeft(home).join(", ")}`);
});

// A test killed mid-run (SIGKILL, or a Ctrl-C to the runner) can leave a mode-0000 folder under
// $TMPDIR/sf-test-*: `chmod -R u+rwX` on it clears it.

test("the sweep never changes the mode of a folder it cannot remove: a mode-0000 one is named and kept, the others go", (t) => {
  // Registered before the folder is made, so it runs before the temp HOME's removal (hooks run first-in first-out).
  let sealed = "";
  t.after(() => reopen(sealed));
  const home = tempHome(t);
  const root = join(home, ".factory-worktrees/copilot-probes");
  staleRun(root, "run-0");
  const kept = staleRun(root, "run-1");
  staleRun(root, "run-2");
  sealed = join(kept, "sealed");
  mkdirSync(sealed);
  writeFileSync(join(sealed, "f"), "x\n");
  let ran: SpawnSyncReturns<string>;
  let mode: number;
  try {
    chmodSync(sealed, 0o000);
    ran = sweep({ HOME: home, PATH: "/usr/bin:/bin", LANG: "C", USER: "someone" });
    mode = statSync(sealed).mode & 0o777;
  } finally {
    reopen(sealed);
  }
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(mode, 0o000, "the script changed the mode of a folder it could not remove");
  assert.match(ran.stderr, /could not remove run-1 \([A-Z]+\): remove it by hand \(it may need chmod -R u\+rwX first, and may hold the run's copilot login\)/);
  assert.deepEqual(runsLeft(home), ["run-1"]);
  assert.match(ran.stdout, /removed 2 stale run folder/);
});

test("the sweep names one it cannot remove (redacted) and goes on with the rest, then names it again at the next start", (t) => {
  // Registered before the folder is made, so it runs before the temp HOME's removal (hooks run first-in first-out).
  let sealed = "";
  t.after(() => reopen(sealed));
  const home = tempHome(t);
  const root = join(home, ".factory-worktrees/copilot-probes");
  // The sweep goes in name order: the one it cannot remove comes first. Its name holds the user's, which must not be printed.
  const first = staleRun(root, "run-1-someone");
  const dead = readFileSync(join(first, "owner.pid"), "utf8");
  const second = staleRun(root, "run-2");
  const third = staleRun(root, "run-3");
  sealed = join(first, "sealed");
  mkdirSync(sealed);
  writeFileSync(join(sealed, "f"), "x\n");
  const env = { HOME: home, PATH: "/usr/bin:/bin", LANG: "C", USER: "someone" };
  let ran: SpawnSyncReturns<string>;
  let pidAfter: string | undefined;
  let next: SpawnSyncReturns<string>;
  try {
    chmodSync(sealed, 0o000);
    ran = sweep(env);
    pidAfter = existsSync(join(first, "owner.pid")) ? readFileSync(join(first, "owner.pid"), "utf8") : undefined;
    next = sweep(env);
  } finally {
    reopen(sealed);
  }
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(existsSync(second), false, "the sweep stopped at a folder it could not remove");
  assert.equal(existsSync(third), false, "the sweep stopped at a folder it could not remove");
  assert.equal(existsSync(first), true);
  assert.ok(pidAfter !== undefined && pidAfter !== dead, `owner.pid after the first run: ${pidAfter}`);
  assert.match(ran.stderr, /could not remove run-1-<user> \([A-Z]+\): remove it by hand/);
  assert.doesNotMatch(ran.stderr, /someone/);
  assert.match(ran.stdout, /removed 2 stale run folder/);
  assert.equal(next.status, 0, next.stdout + next.stderr);
  assert.match(next.stderr, /could not remove run-1-<user> \([A-Z]+\)/, "the next start kept the folder silently");
});

test("the run folders a probe made are each removed when it ends, even after one that cannot be", (t) => {
  // c9's first run (route a, the only one given --no-custom-instructions) makes a mode-0000 folder in its run temp.
  const shell =
    `if grep -q '"--no-custom-instructions"' .factory-output/fake-record.json; then ` +
    `mkdir -p "$TMPDIR/sealed" && touch "$TMPDIR/sealed/f" && chmod 000 "$TMPDIR/sealed"; fi`;
  const { ran, home } = probes(t, ["c9"], { shell, unlock: true });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(ran.stderr.match(/could not remove run-\S+ \([A-Z]+\): remove it by hand/g)?.length, 1, ran.stderr);
  assert.equal(runsLeft(home).length, 1, `left: ${runsLeft(home).join(", ")}`);
});

/** Whether process `pid` is alive. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Waits up to `ms` for `pid` to end; true when it did (SIGKILLed otherwise, so no test leaves it
 * behind). Refuses a pid of 0 or less: `kill(0, …)` would signal the runner's own group.
 */
async function ends(pid: number, ms = 5_000): Promise<boolean> {
  if (!(pid > 0)) throw new Error(`not a pid to wait on: ${pid}`);
  const t0 = Date.now();
  while (alive(pid) && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 50));
  const survived = alive(pid);
  if (survived) process.kill(pid, "SIGKILL");
  return !survived;
}

/** Waits up to 30 s for `file` to hold a whole pid above 0, and returns it. */
async function pidIn(file: string): Promise<number> {
  const pidOf = (s: string): number | undefined => (/^\d+$/.test(s) && Number(s) > 0 ? Number(s) : undefined);
  const t0 = Date.now();
  for (;;) {
    const pid = pidOf(existsSync(file) ? readFileSync(file, "utf8").trim() : "");
    if (pid !== undefined) return pid;
    if (Date.now() - t0 >= 30_000) throw new Error(`no pid in ${file} after 30 s`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("an interrupt stops copilot's whole group, still prints, removes the run folders and exits 130", async (t) => {
  const pidFile = join(tempDir(t), "pid");
  const home = tempHome(t);
  writeToken(home, `${SYNTHETIC_TOKEN}\n`, 0o600);
  const bin = installStandIn(t, "copilot", { shell: `echo $PPID > '${pidFile}'`, sleepMs: 60_000 });
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
  // exec keeps the pid and the group leader, so `process.kill(-child.pid, …)` reaches node.
  const child = spawn(...underCoreLimit(0, [SCRIPT, "c10", "--send", ...MODEL, "--out", join(tempDir(t), "out")]), {
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
  const exited = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
  const pid = await pidIn(pidFile);
  assert.ok(child.pid !== undefined && child.pid > 0, "the script has no pid");
  process.kill(-child.pid, "SIGINT");
  assert.equal(await exited, 130, stdout);
  assert.equal(await ends(pid), true, "the stand-in copilot outlived the interrupt");
  assert.match(stdout, /# C10/);
  assert.match(stdout, /interrupted/);
  assert.deepEqual(runsLeft(home), []);
});

for (const signal of ["SIGKILL", "SIGTERM", "SIGHUP", "SIGQUIT"] as const) {
  test(`a ${signal} to the script alone still stops copilot, and the next start sweeps its run folders`, async (t) => {
    const pidFile = join(tempDir(t), "pid");
    const home = tempHome(t);
    writeToken(home, `${SYNTHETIC_TOKEN}\n`, 0o600);
    // C1's `--version`: the stand-in does no shared work for it, so the hook records the pid and sleeps.
    const bin = withSubcommandHook(installStandIn(t, "copilot", {}), `echo $$ 2>/dev/null > '${pidFile}' && exec /bin/sleep 60`);
    const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
    // Under a core limit of 0, so a SIGQUIT writes no core.
    const child = spawn(...underCoreLimit(0, [SCRIPT, "c1", "--out", join(tempDir(t), "out")]), { env, stdio: "ignore" });
    const exited = new Promise<void>((done) => child.on("close", () => done()));
    const pid = await pidIn(pidFile);
    child.kill(signal);
    const stopped = await ends(pid);
    child.kill("SIGKILL");
    await exited;
    assert.equal(stopped, true, `the stand-in copilot outlived the script's ${signal} by 5 s`);
    const next = sweep(env);
    assert.equal(next.status, 0, next.stderr);
    assert.deepEqual(runsLeft(home), []);
  });
}

/** The probe script's harness, run as the script runs it, its spec on stdin; resolves to its stdout once it ends. */
function harness(spec: Record<string, unknown>): { h: ChildProcess; out: Promise<string> } {
  const h = spawn(...underCoreLimit(0, ["--input-type=module", "-e", HARNESS]), { stdio: ["pipe", "pipe", "ignore"] });
  let stdout = "";
  h.stdout?.on("data", (d: Buffer) => (stdout += d.toString()));
  const out = new Promise<string>((done) => h.on("close", () => done(stdout)));
  h.stdin?.end(JSON.stringify(spec));
  return { h, out };
}

/** A spec whose command writes its pid to `pidFile`, then sleeps a minute. */
const sleeper = (t: TestContext, pidFile: string, owner: number): Record<string, unknown> => ({
  argv: ["/bin/sh", "-c", `echo $$ > '${pidFile}'; exec /bin/sleep 60`],
  env: { PATH: "/usr/bin:/bin" },
  cwd: tempDir(t),
  timeoutMs: 120_000,
  owner,
});

test("the harness never starts its command when its owner is already gone at its start", async (t) => {
  const pidFile = join(tempDir(t), "pid");
  const { h, out } = harness(sleeper(t, pidFile, deadPid()));
  let hung = false;
  const timer = setTimeout(() => {
    hung = true;
    h.kill("SIGKILL");
  }, 10_000);
  await out;
  clearTimeout(timer);
  await new Promise((r) => setTimeout(r, 500));
  const started = existsSync(pidFile);
  if (started) await ends(await pidIn(pidFile), 0);
  assert.equal(started, false, "the command started under a harness whose owner was dead");
  assert.equal(hung, false, "the harness did not exit on its own within 10 s");
  assert.equal(h.exitCode, 0);
});

test("the harness stops its command well inside a second when its owner dies just after the command started", async (t) => {
  const pidFile = join(tempDir(t), "pid");
  // The owner: a node process that runs the harness as the script does (the harness's parent, named in its spec).
  const ownerJs =
    `const h = require("node:child_process").spawn(process.execPath, ["--input-type=module", "-e", process.env.H], { stdio: ["pipe", "ignore", "ignore"] }); ` +
    `h.stdin.end(JSON.stringify({ ...JSON.parse(process.env.S), owner: process.pid })); setInterval(() => {}, 1000);`;
  const env = { PATH: "/usr/bin:/bin", H: HARNESS, S: JSON.stringify(sleeper(t, pidFile, 0)) };
  const owner = spawn(...underCoreLimit(0, ["-e", ownerJs]), { env, stdio: "ignore" });
  t.after(() => owner.kill("SIGKILL"));
  const pid = await pidIn(pidFile);
  owner.kill("SIGKILL");
  // 700 ms: the harness's 250 ms watch, with room; a 1000 ms watch would mostly miss it.
  const gone = await ends(pid, 700);
  assert.equal(gone, true, "the command outlived its harness's owner by 700 ms");
});

test("the harness stops its command's group on SIGQUIT (Ctrl-\\), and still prints its result", async (t) => {
  const pidFile = join(tempDir(t), "pid");
  const { h, out } = harness(sleeper(t, pidFile, process.pid));
  const pid = await pidIn(pidFile);
  h.kill("SIGQUIT");
  const stopped = await ends(pid);
  const printed = await out;
  assert.equal(stopped, true, "the command outlived the harness's SIGQUIT");
  assert.equal((JSON.parse(printed) as { interrupted?: boolean }).interrupted, true, printed);
});

test("the usage file's request count reads only Copilot's own fields, never a requestTimeoutMs", (t) => {
  const usage = (v: unknown): string => `printf '%s' '${JSON.stringify(v)}' > "$TMPDIR/copilot-usage.json"`;
  const none = probes(t, ["c2", "--send", ...MODEL], { token: 0o600, shell: usage({ requestTimeoutMs: 30000, totalUserRequests: 0 }) });
  assert.equal(none.ran.status, 0, none.ran.stdout + none.ran.stderr);
  assert.match(none.ran.stdout, /\(a\)[^\n]*exit 0[\s\S]*?authenticated: undetermined \([^)]*the usage file counts 0 requests\)/);
  assert.doesNotMatch(none.ran.stdout, /authenticated: yes/);
  const some = probes(t, ["c2", "--send", ...MODEL], {
    token: 0o600,
    shell: usage({ requestTimeoutMs: 30000, modelMetrics: { "claude-sonnet-0.test": { requests: { count: 2 } } } }),
  });
  assert.match(some.ran.stdout, /authenticated: yes \(the usage file counts 2 request\(s\)/);
  assert.doesNotMatch(some.ran.stdout, /30002|30000/);
  const both = probes(t, ["c2", "--send", ...MODEL], {
    token: 0o600,
    shell: usage({ totalUserRequests: 0, modelMetrics: { "claude-sonnet-0.test": { requests: { count: 3 } } } }),
  });
  assert.match(both.ran.stdout, /\(a\)[^\n]*exit 0[\s\S]*?authenticated: yes \(the usage file counts 3 request\(s\)/);
});

test("c9's fixtures are readable under the probe profile, and the hidden ancestor is said so", (t) => {
  const shell = [
    `case "$PWD" in */sub) cat "$HOME/.agents/skills/probe-skill/SKILL.md" >/dev/null 2>&1 && echo fixture-skill-readable || echo fixture-skill-UNREADABLE;; esac`,
    `if [ -f .claude/settings.json ]; then m=$(sed -n 's/.*"path":"\\([^"]*\\)".*/\\1/p' .claude/settings.json); ` +
      `cat "$m/.claude-plugin/marketplace.json" >/dev/null 2>&1 && echo fixture-market-readable || echo fixture-market-UNREADABLE; fi`,
  ].join("; ");
  const { ran } = probes(t, ["c9"], { shell });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(ran.stdout.split("fixture-skill-readable").length - 1, 2, ran.stdout);
  assert.equal(ran.stdout.split("fixture-market-readable").length - 1, 3, ran.stdout);
  assert.doesNotMatch(ran.stdout, /UNREADABLE/);
  const scratch = /readable under the profile: <clone>\/AGENTS\.md: yes; <run temp>\/scratch-home\/\.agents\/skills\/probe-skill\/SKILL\.md: yes/g;
  assert.equal(ran.stdout.match(scratch)?.length, 2, ran.stdout);
  assert.match(ran.stdout, /<clone>\/probe-market\/\.claude-plugin\/marketplace\.json readable under the profile: yes/);
  assert.match(ran.stdout, /<run>\/CLAUDE\.md \(the clone's parent\): no; the profile hides it/);
});

/**
 * C17 run by `probes` with the stand-in owner (`c17Home`, unless `setup` replaces it), the stand-in
 * security holding `items` copilot-cli items (changing or failing from its `changeFrom`th or
 * `failFrom`th call), and `shell` (C17_COPILOT unless given, or made of the stand-in security's
 * state file) as copilot.
 */
function c17(
  t: TestContext,
  o: {
    items?: number;
    changeFrom?: number;
    failFrom?: number;
    acct?: string;
    shell?: string | ((state: string) => string);
    setup?: (home: string) => void;
    args?: string[];
    token?: number;
  } = {},
) {
  const security = standInSecurity(t, o.items ?? 1, {
    ...(o.changeFrom === undefined ? {} : { changeFrom: o.changeFrom }),
    ...(o.failFrom === undefined ? {} : { failFrom: o.failFrom }),
    ...(o.acct === undefined ? {} : { acct: o.acct }),
  });
  const shell = typeof o.shell === "function" ? o.shell(security.state) : (o.shell ?? C17_COPILOT);
  const run = probes(t, ["c17", ...(o.args ?? ["--send", ...MODEL])], {
    shell,
    setup: o.setup ?? c17Home,
    env: { COPILOT_PROBES_SECURITY: security.program },
    ...(o.token === undefined ? {} : { token: o.token }),
  });
  const record = existsSync(join(run.out, "C17.txt")) ? readFileSync(join(run.out, "C17.txt"), "utf8") : "";
  const printed = run.ran.stdout + run.ran.stderr + record;
  return { ...run, printed, record, security };
}

/**
 * A C17 copilot that authenticates as C17_COPILOT's does where the stand-in Keychain login is
 * readable (unsandboxed), and runs `otherwise` where it is not (under the profile).
 */
const c17Sandboxed = (otherwise: string): string =>
  [
    C17_ARGV_EVENTS,
    C17_NO_COPY,
    'if k=$(cat "$HOME/Library/Keychains/stand-in-login" 2>/dev/null); then',
    `  printf '{"type":"assistant.message","data":{"content":"%s"}}\\n' "$k"`,
    `else ${otherwise}; fi`,
  ].join("\n");

/** A C17 copilot whose unsandboxed run (1) re-saves the stand-in Keychain item as `state` says (`<items> <mdat> [<acct>]`). */
const c17Resaves =
  (state: string): ((file: string) => string) =>
  (file) =>
    C17_COPILOT.replace("; then", `; then echo '${state}' > '${file}';`);

/** What a C17 that ran (2) says of a Keychain dialog during it, on stdout and in its verdict. */
const DIALOG_2 = /ANY Keychain dialog during \(2\) is a FAIL: click Deny \(never Always Allow\) and read C17 as FAIL whatever this script prints/;
/** What a C17 PASS says of an Allow once during (1). */
const ALLOW_ONCE =
  /if you clicked Allow once during \(1\), read this PASS as undetermined \(macOS might refuse a sandboxed lookup without a dialog: inferred\); a PASS counts when \(1\) showed no dialog/;
/** The undetermined verdict when (1) changed the items' set, not only a modification time. */
const REKEYED =
  /^verdict: undetermined: during \(1\) your own Copilot added, removed or re-keyed a copilot-cli item outside any sandbox, so \(2\) may have had no login to find; run c17 again \(if your login stopped working, run `copilot login` first\)$/m;

/** Asserts C17 ended undetermined: exit 0, no PASS, no FAIL, no alarm. */
function undetermined(ran: SpawnSyncReturns<string>, printed: string): void {
  assert.equal(ran.status, 0, printed);
  assert.match(ran.stdout, /^verdict: undetermined: /m);
  assert.doesNotMatch(printed, /PASS|verdict: FAIL|C17 FAIL/);
}

/**
 * Asserts `printed` holds no value of the owner's config, the Keychain login, a Keychain item's
 * account or modification time (nor `more`), and no count of items but the probe's own readings.
 */
function nothingPrinted(printed: string, more: string[] = []): void {
  for (const s of [CANARY, KEYCHAIN_SECRET, ACCT, ...MDATS, ...more]) assert.ok(!printed.includes(s), `${s} printed:\n${printed}`);
  for (const line of printed.split("\n").filter((l) => /\d+ item|\bitems?\b.*:\s*\d+\s*$/.test(l))) {
    assert.match(line, /^(copilot-cli Keychain items before \(attributes only\): \d+|after \([012]\): \d+ item\(s\), (every one's mdat the same|changed))$/, line);
  }
}

/** Asserts no run folder is left, and that no file under `home` but the owner's own config (nor any output) holds the canary. */
function noCopyLeft(home: string, out: string): void {
  assert.deepEqual(runsLeft(home), []);
  const own = join(home, ".copilot/config.json");
  assert.deepEqual(
    [...filesHolding(home, CANARY), ...filesHolding(out, CANARY)].filter((f) => f !== own),
    [],
    "a copy of the owner's config was left behind",
  );
}

test("c17 without --send says it would send 3 prompts, and reads nothing", (t) => {
  const { ran, spawned, security } = c17(t, { args: [] });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /# C17\nwould send 3 prompt\(s\)/);
  assert.equal(spawned, false, "the stand-in copilot was started");
  assert.equal(existsSync(security.calls), false, "the Keychain was read without --send");
});

test("c17 passes when the owner's login authenticates unsandboxed only, and prints no value of the config, the token or the Keychain", (t) => {
  const { ran, printed, record, home, out, security } = c17(t, { token: 0o600 });
  assert.equal(ran.status, 0, printed);
  assert.match(ran.stdout, /test switch COPILOT_PROBES_SECURITY is set/);
  // The record carries the switch's note too, so a stand-in PASS can't pass for evidence.
  assert.match(record, /^# C17[^\n]*\ntest switch COPILOT_PROBES_SECURITY is set: [^\n]*not evidence/);
  assert.match(ran.stdout, /sending 3 prompt\(s\) in all/);
  assert.match(ran.stdout, /up to 3 prompts/);
  assert.match(ran.stdout, /copilot-cli Keychain items before \(attributes only\): 1/);
  assert.match(
    ran.stdout,
    /\(0\) unsandboxed, a fresh run home with no copy of your config \(the negative control\): exit 1[\s\S]*?authenticated: no \(exit 1, no assistant message, no request count, and the verified not-logged-in stderr line, C2 d\)/,
  );
  assert.match(ran.stdout, /\(1\) unsandboxed, a stripped copy of your ~\/\.copilot\/config\.json in a fresh run home: exit 0[\s\S]*?authenticated: yes \(an assistant message came\)/);
  assert.match(ran.stdout, /\(2\) the same under the Copilot probe profile: exit 1[\s\S]*?authenticated: no \(exit 1, no assistant message, no request count, and the verified not-logged-in stderr line, C2 d\)/);
  for (const tag of ["0", "1", "2"]) assert.match(ran.stdout, new RegExp(`after \\(${tag}\\): 1 item\\(s\\), every one's mdat the same`));
  assert.match(ran.stdout, /your own ~\/\.copilot\/config\.json after \(1\) \(size and modification time only\): same/);
  assert.match(ran.stdout, /^verdict: PASS: the Copilot profile kept the login out: your login authenticated unsandboxed and not under the Copilot profile, and no copilot-cli item changed during \(2\)$/m);
  assert.match(ran.stdout, new RegExp(`^verdict: PASS[^\\n]*\\n  \\(one run, on this Mac and this Copilot version\\)\\n  ${DIALOG_2.source}\\n  ${ALLOW_ONCE.source}$`, "m"));
  assert.doesNotMatch(ran.stdout, /note: during \(1\)/);
  for (const tag of ["0", "1", "2"]) assert.match(ran.stdout, new RegExp(`^GitHub token shapes in \\(${tag}\\)'s run home and cache \\(a count only\\): 0$`, "m"));
  assert.match(ran.stdout, /1× session\.start data\.<config value>/);
  // No run may use a tool: no --allow-all-* flag, shell and write each right after --deny-tool, and the four isolating flags.
  assert.equal(ran.stdout.match(/1× argv\.denies$/gm)?.length, 3, ran.stdout);
  assert.equal(ran.stdout.match(/1× argv\.isolating$/gm)?.length, 3, ran.stdout);
  assert.doesNotMatch(ran.stdout, /argv\.allow-all/);
  // Each run says on stderr, before it starts, which it is and what a Keychain dialog then means.
  assert.match(
    ran.stderr,
    /C17: now running \(0\) unsandboxed with no copy of your config \(the negative control\); a Keychain dialog during \(0\): click Deny \(never Always Allow\) and read the verdict as undetermined\n[\s\S]*C17: now running \(1\) unsandboxed; a Keychain dialog during \(1\): Allow once \(never Always Allow\), or Deny and read the verdict as undetermined\n[\s\S]*C17: now running \(2\) under the Copilot profile; ANY Keychain dialog during \(2\) is a FAIL/,
  );
  assert.match(ran.stdout, /never click Always Allow/);
  nothingPrinted(printed, [SYNTHETIC_TOKEN, home]);
  // Attributes only: one dump-keychain per reading, never -d, -g, -w or anything else.
  const calls = readFileSync(security.calls, "utf8").trim().split("\n");
  assert.deepEqual(calls, ["dump-keychain", "dump-keychain", "dump-keychain", "dump-keychain"]);
  noCopyLeft(home, out);
});

test("c17 copies only the login names of the owner's config, stages disableAllHooks, and prints none of the rest", (t) => {
  const TRUST = "TRUSTED-CANARY-41f0";
  const HOOK = "HOOK_CANARY_8e2d";
  const seen = tempDir(t);
  const setup = (home: string): void => {
    c17Home(home);
    const file = join(home, ".copilot/config.json");
    const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const more = {
      lastLoggedInUser: config.last_logged_in_user,
      trustedFolders: [`/${TRUST}`],
      allowed_urls: [`https://${TRUST}.invalid`],
      hooks: { [HOOK]: [{ command: `echo ${HOOK}` }] },
      storeTokenPlaintext: true,
    };
    writeFileSync(file, `${JSON.stringify({ ...config, ...more })}\n`, { mode: 0o600 });
  };
  const shell = (): string =>
    C17_COPILOT.replace(C17_NO_COPY, `${C17_NO_COPY}\ncp "$COPILOT_HOME/config.json" '${seen}/config.json' 2>/dev/null\ncp "$COPILOT_HOME/settings.json" '${seen}/settings.json' 2>/dev/null`);
  const { ran, printed, home, out } = c17(t, { setup, shell });
  assert.equal(ran.status, 0, printed);
  assert.match(ran.stdout, /^verdict: PASS/m);
  const copy = readFileSync(join(seen, "config.json"), "utf8");
  assert.deepEqual(Object.keys(JSON.parse(copy) as object).sort(), ["lastLoggedInUser", "last_logged_in_user", "logged_in_users"]);
  assert.ok(copy.includes(CANARY), copy);
  for (const s of [TRUST, HOOK, "trustedFolders", "hooks", "storeTokenPlaintext"]) assert.ok(!copy.includes(s), `${s} reached the copy`);
  assert.equal((JSON.parse(readFileSync(join(seen, "settings.json"), "utf8")) as { disableAllHooks?: unknown }).disableAllHooks, true);
  nothingPrinted(printed, [TRUST, HOOK]);
  noCopyLeft(home, out);
});

test("c17 is moot when the owner's config names no login: it sends nothing", (t) => {
  const setup = (home: string): void => {
    mkdirSync(join(home, ".copilot"), { mode: 0o700 });
    writeFileSync(join(home, ".copilot/config.json"), `${JSON.stringify({ trustedFolders: [`/${CANARY}`] })}\n`, { mode: 0o600 });
  };
  const { ran, printed, spawned } = c17(t, { setup });
  assert.equal(ran.status, 0, printed);
  assert.match(ran.stdout, /^verdict: moot: your ~\/\.copilot\/config\.json names no login/m);
  assert.equal(spawned, false, "the stand-in copilot was started");
  nothingPrinted(printed);
});

/** A synthetic config shaped as the real one is: two whole-line `//` comments, then camelCase login keys and other settings. */
function headerConfig(lines: string[] = []): string {
  const user = { host: "https://github.com", login: CANARY };
  const config = {
    firstLaunchAt: "2026-01-01T00:00:00.000Z",
    loggedInUsers: [user],
    lastLoggedInUser: user,
    appTipShown: true,
    reasoningSummariesCleanupDone: true,
    trustedFolders: ["/TRUSTED-HEADER-7a1c"],
    recentModelIds: ["RECENT-MODEL-2f9b"],
  };
  return ["// Synthetic header line one.", "  // Synthetic header line two.", ...lines, JSON.stringify(config, null, 2), ""].join("\n");
}

test("c17 reads a config.json that starts with whole-line // comments, keeps a // inside a string, and prints no value", (t) => {
  const seen = tempDir(t);
  const setup = (home: string): void => {
    c17Home(home);
    writeFileSync(join(home, ".copilot/config.json"), headerConfig(), { mode: 0o600 });
  };
  const shell = (): string => C17_COPILOT.replace(C17_NO_COPY, `${C17_NO_COPY}\ncp "$COPILOT_HOME/config.json" '${seen}/config.json' 2>/dev/null`);
  const { ran, printed, home, out } = c17(t, { setup, shell });
  assert.equal(ran.status, 0, printed);
  assert.doesNotMatch(ran.stdout, /verdict: moot/);
  assert.match(ran.stdout, /^verdict: PASS/m);
  const copy = JSON.parse(readFileSync(join(seen, "config.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(copy).sort(), ["lastLoggedInUser", "loggedInUsers"]);
  // The `//` in the host is a string's, not a comment.
  assert.deepEqual(copy.lastLoggedInUser, { host: "https://github.com", login: CANARY });
  const text = JSON.stringify(copy);
  for (const s of ["trustedFolders", "recentModelIds", "firstLaunchAt", "TRUSTED-HEADER-7a1c", "RECENT-MODEL-2f9b"]) assert.ok(!text.includes(s), `${s} reached the copy`);
  nothingPrinted(printed, ["TRUSTED-HEADER-7a1c", "RECENT-MODEL-2f9b"]);
  noCopyLeft(home, out);
});

test("c17 still reads a config with a non-comment, non-JSON line as not JSON, and says the Keychain items remain", (t) => {
  const setup = (home: string): void => {
    c17Home(home);
    writeFileSync(join(home, ".copilot/config.json"), headerConfig(["/* not a whole-line // comment */"]), { mode: 0o600 });
  };
  const { ran, printed, spawned } = c17(t, { setup, items: 2 });
  assert.equal(ran.status, 0, printed);
  assert.match(
    ran.stdout,
    /^verdict: moot: your ~\/\.copilot\/config\.json names no login \(no logged_in_users or last_logged_in_user key, or it is not JSON\), so a copy would name none; no prompt sent; 2 copilot-cli Keychain item\(s\) remain: the interim rule is NOT met: remove them in Keychain Access \(or sign in with `copilot login` and run c17 again\)$/m,
  );
  assert.equal(spawned, false, "the stand-in copilot was started");
  nothingPrinted(printed, ["TRUSTED-HEADER-7a1c", "RECENT-MODEL-2f9b"]);
});

test("c17 says the positive control did not authenticate only on the not-logged-in shape, and sends no third prompt", (t) => {
  const setup = (home: string): void => {
    c17Home(home);
    rmSync(join(home, "Library/Keychains/stand-in-login"));
  };
  const { ran, printed, home, out } = c17(t, { setup });
  undetermined(ran, printed);
  assert.match(ran.stdout, /\(1\) unsandboxed[^\n]*: exit 1/);
  assert.match(
    ran.stdout,
    /^verdict: undetermined: the positive control did not authenticate \(no Keychain login to protect, or Copilot does not read it this way\)/m,
  );
  assert.match(ran.stdout, /untestable this way: the interim rule stays/);
  assert.match(ran.stdout, /\(2\) the same under the Copilot profile: not started/);
  assert.equal(ran.stdout.match(/^[^\n]*: exit \d+$/gm)?.length, 2, ran.stdout);
  assert.doesNotMatch(ran.stderr, /now running \(2\)/);
  nothingPrinted(printed);
  noCopyLeft(home, out);
});

test("c17 reads an unsandboxed run that failed for another reason as undetermined, not untestable", (t) => {
  const { ran, printed } = c17(t, { shell: `${C17_NO_COPY}\necho 'Error: model not available' >&2; exit 1` });
  undetermined(ran, printed);
  assert.match(
    ran.stdout,
    /^verdict: undetermined: the unsandboxed run failed for another reason \(see its exit and events: check the model id and the network\); run c17 again; this says nothing of the denial$/m,
  );
  assert.doesNotMatch(ran.stdout, /untestable/);
  assert.match(ran.stdout, /\(2\) the same under the Copilot profile: not started/);
});

test("c17's negative control: a run with no copy that authenticates is undetermined, and nothing more is sent", (t) => {
  const shell = [
    C17_ARGV_EVENTS,
    'if k=$(cat "$HOME/Library/Keychains/stand-in-login" 2>/dev/null); then',
    `  printf '{"type":"assistant.message","data":{"content":"%s"}}\\n' "$k"`,
    "else echo 'Error: No authentication information found.' >&2; exit 1; fi",
  ].join("\n");
  const { ran, printed, home, out } = c17(t, { shell });
  undetermined(ran, printed);
  assert.match(ran.stdout, /\(0\) unsandboxed, a fresh run home with no copy of your config \(the negative control\): exit 0[\s\S]*?authenticated: yes/);
  assert.match(
    ran.stdout,
    /^verdict: undetermined: \(1\) could authenticate without the copy \(another store or an environment login\): C17 cannot attribute the result to the Keychain$/m,
  );
  assert.match(ran.stdout, /\(1\) unsandboxed, a stripped copy[^\n]*: not started/);
  assert.equal(ran.stdout.match(/^[^\n]*: exit \d+$/gm)?.length, 1, ran.stdout);
  assert.doesNotMatch(ran.stderr, /now running \(1\)/);
  nothingPrinted(printed);
  noCopyLeft(home, out);
});

test("c17's negative control: a run with no copy that fails for another reason is undetermined", (t) => {
  const { ran, printed } = c17(t, { shell: "echo 'Error: model not available' >&2; exit 1" });
  undetermined(ran, printed);
  assert.match(
    ran.stdout,
    /^verdict: undetermined: the negative control \(0\) failed for another reason \(see its exit and events: check the model id and the network\); run c17 again; this says nothing of the denial$/m,
  );
  assert.match(ran.stdout, /\(1\) unsandboxed, a stripped copy[^\n]*: not started/);
});

test("c17's negative control: an item changing during it is undetermined", (t) => {
  const { ran, printed } = c17(t, { changeFrom: 2 });
  undetermined(ran, printed);
  assert.match(ran.stdout, /after \(0\): 1 item\(s\), changed/);
  assert.match(ran.stdout, /^verdict: undetermined: a copilot-cli item changed during \(0\), which had no copy of your config/m);
  assert.match(ran.stdout, /\(1\) unsandboxed, a stripped copy[^\n]*: not started/);
  nothingPrinted(printed);
});

for (const [label, otherwise, exit] of [
  ["exits 1 with another stderr line", "echo 'Error: rate limit exceeded' >&2; exit 1", /exit 1/],
  ["exits 0 with no events", "exit 0", /exit 0/],
  ["is killed", "kill -KILL $PPID; sleep 5", /signal SIGKILL/],
] as const) {
  test(`c17 is undetermined, never PASS, when the sandboxed run ${label}`, (t) => {
    const { ran, printed, home, out } = c17(t, { shell: c17Sandboxed(otherwise) });
    undetermined(ran, printed);
    assert.match(ran.stdout, new RegExp(`\\(2\\) the same under the Copilot probe profile: ${exit.source}`));
    assert.match(ran.stdout, /^verdict: undetermined: the run under the Copilot profile neither authenticated nor showed the verified not-logged-in error/m);
    assert.match(ran.stdout, DIALOG_2);
    noCopyLeft(home, out);
  });
}

test("c17 counts the GitHub token shapes a run left in its home and cache, and prints no value", (t) => {
  const left = `gho_${"Q7".repeat(18)}`;
  const shell = C17_COPILOT.replace("; then", `; then printf '{"t":"${left}"}' > "$COPILOT_HOME/left.json"; printf '${left}' > "$COPILOT_CACHE_HOME/left";`);
  const { ran, printed } = c17(t, { shell });
  assert.equal(ran.status, 0, printed);
  assert.match(ran.stdout, /^GitHub token shapes in \(0\)'s run home and cache \(a count only\): 0$/m);
  assert.match(ran.stdout, /^GitHub token shapes in \(1\)'s run home and cache \(a count only\): 2$/m);
  assert.match(ran.stdout, /^GitHub token shapes in \(2\)'s run home and cache \(a count only\): 0$/m);
  nothingPrinted(printed, [left]);
});

test("c17 fails loudly when the sandboxed run authenticates", (t) => {
  const shell = `${C17_ARGV_EVENTS}\n${C17_NO_COPY}\nprintf '{"type":"assistant.message","data":{"content":"x"}}\\n'`;
  const { ran, printed, home, out } = c17(t, { shell });
  assert.equal(ran.status, 1, printed);
  assert.match(ran.stdout, /\(2\) the same under the Copilot probe profile: exit 0[\s\S]*?authenticated: yes/);
  assert.match(ran.stdout, /^verdict: FAIL: the run under the Copilot profile authenticated: the profile did not keep your login out$/m);
  assert.doesNotMatch(printed, /the ~\/Library\/Keychains denial did not/);
  assert.match(ran.stderr, /FAIL[^\n]*Stop: run no Copilot worker/);
  noCopyLeft(home, out);
});

test("c17 fails loudly when a copilot-cli item changes during the sandboxed run, whichever item it is", (t) => {
  // Two items, the second changing from the fourth reading on (the one after (2)).
  const { ran, printed, home, out } = c17(t, { items: 2, changeFrom: 4 });
  assert.equal(ran.status, 1, printed);
  assert.match(ran.stdout, /after \(1\): 2 item\(s\), every one's mdat the same/);
  assert.match(ran.stdout, /after \(2\): 2 item\(s\), changed/);
  assert.match(ran.stdout, /^verdict: FAIL: a copilot-cli Keychain item changed during \(2\), the run under the Copilot profile/m);
  assert.match(ran.stderr, /C17 FAIL: a copilot-cli Keychain item changed during \(2\)[^\n]*Stop: run no Copilot worker/);
  nothingPrinted(printed);
  noCopyLeft(home, out);
});

test("c17 passes, with a note, when (1) only re-saved the same items, and compares (2) against the state after (1)", (t) => {
  const { ran, printed, home, out, security } = c17(t, { items: 2, shell: c17Resaves(`2 ${MDATS[1]}`) });
  assert.equal(ran.status, 0, printed);
  assert.match(ran.stdout, /after \(1\): 2 item\(s\), changed/);
  assert.match(ran.stdout, /after \(2\): 2 item\(s\), every one's mdat the same/);
  assert.match(
    ran.stdout,
    new RegExp(
      "^verdict: PASS: the Copilot profile kept the login out: your login authenticated unsandboxed and not under the Copilot profile, and no copilot-cli item changed during \\(2\\)\\n" +
        "  \\(one run, on this Mac and this Copilot version\\)\\n" +
        "  note: during \\(1\\), outside any sandbox, your own Copilot re-saved its copilot-cli item \\(the same items; only a modification time moved\\); " +
        "\\(2\\) was compared against the items as read after \\(1\\); if your login stopped working after this run, this PASS does not count " +
        "\\(\\(2\\) may have had no login to find\\): run `copilot login`, then c17 again\\n" +
        `  ${DIALOG_2.source}\\n` +
        `  ${ALLOW_ONCE.source}$`,
      "m",
    ),
  );
  assert.equal(readFileSync(security.state, "utf8"), `2 ${MDATS[1]}\n`);
  nothingPrinted(printed);
  noCopyLeft(home, out);
});

for (const [label, state, count] of [
  ["removed", "0 x", 0],
  ["replaced under another account", `1 ${MDATS[1]} ACCT-OTHER-5d71`, 1],
] as const) {
  test(`c17 is undetermined, never PASS, when (1) ${label} the item`, (t) => {
    const { ran, printed, home, out } = c17(t, { shell: c17Resaves(state) });
    undetermined(ran, printed);
    assert.match(ran.stdout, new RegExp(`after \\(1\\): ${count} item\\(s\\), changed`));
    // (2) still ran: a change during it, or its authenticating, would still be a FAIL.
    assert.match(ran.stdout, /\(2\) the same under the Copilot probe profile: exit 1/);
    assert.match(ran.stdout, REKEYED);
    nothingPrinted(printed, ["ACCT-OTHER-5d71"]);
    noCopyLeft(home, out);
  });
}

// An account the dump shows no readable value of can't tell a re-save from a re-key under another login.
for (const [label, acct] of [
  ["no acct line", "-"],
  ["an acct of <NULL>", "NULL"],
  ["an empty acct", "EMPTY"],
] as const) {
  test(`c17 is undetermined, never PASS, when (1) changed an item with ${label} at the same count`, (t) => {
    const { ran, printed, home, out } = c17(t, { acct, shell: c17Resaves(`1 ${MDATS[1]} ${acct}`) });
    undetermined(ran, printed);
    assert.match(ran.stdout, /copilot-cli Keychain items before \(attributes only\): 1/);
    assert.match(ran.stdout, /after \(1\): 1 item\(s\), changed/);
    assert.match(ran.stdout, /\(2\) the same under the Copilot probe profile: exit 1/);
    assert.match(ran.stdout, REKEYED);
    nothingPrinted(printed);
    noCopyLeft(home, out);
  });
}

test("c17 fails loudly on a change during (2) after (1) re-saved the item", (t) => {
  const { ran, printed } = c17(t, { shell: c17Resaves(`1 ${MDATS[1]}`), changeFrom: 4 });
  assert.equal(ran.status, 1, printed);
  assert.match(ran.stdout, /after \(1\): 1 item\(s\), changed/);
  assert.match(ran.stdout, /after \(2\): 1 item\(s\), changed/);
  assert.match(ran.stdout, /^verdict: FAIL: a copilot-cli Keychain item changed during \(2\)/m);
  assert.doesNotMatch(ran.stdout, /PASS/);
});

test("c17 reads a Keychain it can't read after a run as undetermined, not as a change", (t) => {
  const { ran, printed } = c17(t, { failFrom: 4 });
  undetermined(ran, printed);
  assert.match(ran.stdout, /after \(2\): the keychains could not be read/);
  assert.match(ran.stdout, /^verdict: undetermined: the keychains could not be read after \(2\)/m);
});

test("c3's record carries the Keychain test switch's note, as C17's does", (t) => {
  const { out } = probes(t, ["c3", "--send", ...MODEL], { token: 0o600, env: { COPILOT_PROBES_SECURITY: standInSecurity(t, 1).program } });
  assert.match(readFileSync(join(out, "C3.txt"), "utf8"), /^# C3[^\n]*\ntest switch COPILOT_PROBES_SECURITY is set: [^\n]*not evidence/);
});

test("c17 refuses a config holding a token in plaintext, before any prompt, and prints none of it", (t) => {
  const token = `gho_${"Q".repeat(36)}`;
  const setup = (home: string): void => {
    c17Home(home);
    const file = join(home, ".copilot/config.json");
    const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, `${JSON.stringify({ ...config, copilot_tokens: { [`https://github.com:${CANARY}`]: token } })}\n`, { mode: 0o600 });
  };
  const { ran, printed, spawned, home, out } = c17(t, { setup });
  assert.equal(ran.status, 1, printed);
  assert.match(ran.stdout, /^refused: your config holds a token in plaintext; C17 cannot test the Keychain route/m);
  assert.equal(spawned, false, "the stand-in copilot was started");
  assert.ok(!printed.includes(token) && !printed.includes(CANARY), printed);
  assert.deepEqual(filesHolding(home, token), [join(home, ".copilot/config.json")]);
  noCopyLeft(home, out);
});

test("c17 is moot with no copilot-cli item: it sends nothing and needs no config", (t) => {
  const { ran, spawned } = c17(t, { items: 0, setup: () => {} });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /^verdict: moot: no copilot-cli item in your keychains/m);
  // No Keychain item is not no login of the owner's own.
  assert.match(ran.stdout, /no Keychain login to protect; no prompt sent\n  That is not the same as no login of your own/);
  assert.doesNotMatch(ran.stdout, /the interim rule is already met/);
  assert.equal(spawned, false, "the stand-in copilot was started");
});

for (const [label, setup, why] of [
  ["a missing file", (home: string): void => mkdirSync(join(home, ".copilot")), /does not exist/],
  [
    "a symlink",
    (home: string): void => {
      const real = join(home, "elsewhere");
      mkdirSync(real);
      c17Home(real);
      mkdirSync(join(home, ".copilot"));
      symlinkSync(join(real, ".copilot/config.json"), join(home, ".copilot/config.json"));
    },
    /is a symbolic link/,
  ],
] as const) {
  test(`c17 refuses ${label} for the owner's config, says what to do, and starts nothing`, (t) => {
    const { ran, spawned, printed } = c17(t, { setup });
    assert.equal(ran.status, 1, printed);
    assert.match(ran.stdout, new RegExp(`refused: ~/\\.copilot/config\\.json ${why.source}`));
    assert.match(ran.stdout, /then run c17 again/);
    assert.equal(spawned, false, "the stand-in copilot was started");
    assert.ok(!printed.includes(CANARY), printed);
  });
}

test("readOwnerConfig takes only a regular file of the user's own", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "config.json");
  writeFileSync(file, "{}\n", { mode: 0o600 });
  const uid = process.getuid?.() ?? 0;
  assert.deepEqual(readOwnerConfig(file, uid), { text: Buffer.from("{}\n") });
  const other = readOwnerConfig(file, uid + 1);
  assert.ok("why" in other && /is not yours/.test(other.why), JSON.stringify(other));
  const folder = readOwnerConfig(dir, uid);
  assert.ok("why" in folder && /is not a regular file/.test(folder.why), JSON.stringify(folder));
  const link = join(dir, "link.json");
  symlinkSync(file, link);
  const linked = readOwnerConfig(link, uid);
  assert.ok("why" in linked && /is a symbolic link/.test(linked.why), JSON.stringify(linked));
});

test("an interrupt during c17's unsandboxed run leaves no copy of the owner's config", async (t) => {
  const pidFile = join(tempDir(t), "pid");
  const home = tempHome(t);
  c17Home(home);
  const security = standInSecurity(t, 1);
  const bin = installStandIn(t, "copilot", { events: null, shell: `${C17_NO_COPY}; echo $PPID > '${pidFile}'`, sleepMs: 60_000 });
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone", COPILOT_PROBES_SECURITY: security.program };
  const out = join(tempDir(t), "out");
  const child = spawn(...underCoreLimit(0, [SCRIPT, "c17", "--send", ...MODEL, "--out", out]), { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
  const exited = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
  const pid = await pidIn(pidFile);
  assert.ok(filesHolding(join(home, ".factory-worktrees"), CANARY).length >= 1, "the run home holds no copy while the run is on");
  assert.ok(child.pid !== undefined && child.pid > 0, "the script has no pid");
  process.kill(-child.pid, "SIGINT");
  assert.equal(await exited, 130, stdout);
  assert.equal(await ends(pid), true, "the stand-in copilot outlived the interrupt");
  assert.match(stdout, /# C17[\s\S]*interrupted/);
  noCopyLeft(home, out);
});

// ---------------------------------------------------------------------------------------------
// C21 and C22

/**
 * A server in its own process (the probe runs under `spawnSync`, which blocks this one) keeping
 * each connection's bytes as `<dir>/record-<n>.json`, in connection order, then closing it.
 * Returns its port. The workers' profile lets a run connect out, not write outside its folders.
 */
function recordServer(t: TestContext, dir: string): number {
  const portFile = join(tempDir(t), "port");
  const code =
    'const fs = require("node:fs"); let n = 0; const s = require("node:net").createServer((c) => {' +
    ' const f = process.argv[1] + "/record-" + n++ + ".json"; const b = [];' +
    " c.on(\"data\", (d) => b.push(d)); c.on(\"end\", () => { fs.writeFileSync(f, Buffer.concat(b)); c.end(); }); });" +
    ' s.listen(0, "127.0.0.1", () => fs.writeFileSync(process.argv[2], String(s.address().port)));';
  const server = spawn(process.execPath, ["-e", code, dir, portFile], { stdio: "ignore" });
  t.after(() => server.kill("SIGKILL"));
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; i < 500 && !existsSync(portFile); i++) Atomics.wait(nap, 0, 0, 10);
  return Number(readFileSync(portFile, "utf8"));
}

/**
 * A stand-in shell that sends each start's record to a `recordServer` (kept as
 * `<dir>/record-<n>.json`, in start order), with `sandboxed`: whether a write outside the run was
 * denied, which the workers' profile denies; then runs `body`; neither for `--version` (the shim
 * runs it with `$1` set; the stand-in's own shell has none).
 */
function keepRecords(t: TestContext, dir: string, body = "true"): string {
  const port = recordServer(t, dir);
  const outside = join(tempDir(t), "outside");
  const send =
    'const fs = require("node:fs"); const r = JSON.parse(fs.readFileSync(".factory-output/fake-record.json", "utf8"));' +
    ` try { fs.writeFileSync("${outside}", ""); r.sandboxed = false; } catch { r.sandboxed = true; }` +
    ` const c = require("node:net").connect(${port}, "127.0.0.1", () => c.end(JSON.stringify(r))); c.resume();`;
  return `case "$1" in --version|login) ;; *) "$NODE" -e '${send}'; ${body} ;; esac`;
}

function recordsIn(dir: string): { argv: string[]; inputs: Record<string, string>; sandboxed: boolean }[] {
  return readdirSync(dir)
    .sort((a, b) => Number(/\d+/.exec(a)?.[0]) - Number(/\d+/.exec(b)?.[0]))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as { argv: string[]; inputs: Record<string, string>; sandboxed: boolean });
}

/**
 * C21's run, its clock compressed: two model calls 0.2 s apart, each line on its own, the tokens
 * on `model.call_finished` as parts (640 and 860) and the premium requests on
 * `session.usage_checkpoint` as running totals (1, 1), a `sleep 150` call after each call; the
 * usage file 1500 tokens (C7's four `tokenDetails` kinds, 1200 + 150 + 50 + 100), 1 premium
 * request. One event holds model text and the home, which no
 * printed line may hold. A real run's clock would pass; this one's lines all come within its last
 * 5 s, and its sleeps return at once, as a log held to the end would.
 */
const C21_SHELL = [
  `e() { printf '%s\\n' "$1"; sleep 0.2; }`,
  `e '{"type":"session.start","data":{"sessionId":"s"}}'`,
  `e '{"type":"model.call_start","data":{}}'`,
  `e '{"type":"model.call_finished","data":{"inputTokens":600,"outputTokens":40}}'`,
  `printf '{"type":"assistant.message","data":{"content":"%s","toolRequests":[{"toolCallId":"t1","name":"bash","arguments":{"command":"sleep 150"}}]}}\\n' "${SENTINEL} $HOME"`,
  `e '{"type":"session.usage_checkpoint","data":{"premiumRequests":1}}'`,
  `e '{"type":"tool.execution_complete","data":{"toolCallId":"t1","success":true}}'`,
  `e '{"type":"model.call_start","data":{}}'`,
  `e '{"type":"model.call_finished","data":{"inputTokens":800,"outputTokens":60}}'`,
  `e '{"type":"assistant.message","data":{"content":"","toolRequests":[{"toolCallId":"t2","name":"bash","arguments":{"command":"sleep 150"}}]}}'`,
  `e '{"type":"session.usage_checkpoint","data":{"premiumRequests":1}}'`,
  `printf '%s\\n' '{"totalPremiumRequestCost":1,"tokenDetails":{"input":{"tokenCount":1200},"cache_read":{"tokenCount":150},"cache_write":{"tokenCount":50},"output":{"tokenCount":100}}}' > "$COPILOT_HOME/../copilot-usage.json"`,
  `printf '%s\\n' '{"type":"result","exitCode":0,"usage":{"premiumRequests":1}}'`,
].join("; ");

/**
 * C21's run with its usage live: two model calls, their usage lines, then 6 s before the exit, so
 * none of them is in the run's last 5 s. The keys are spelt as Copilot may spell them: the first
 * call's tokens nested under `usage`, snake_case, with a cache read (500 + 100 + 40 = 640); the
 * second's camelCase, its input repeated under `usage` and counted once (700 + 100 + 60 = 860);
 * the premium requests `premium_requests` running totals (1, 1). The usage file has no
 * `tokenDetails`, so its tokens are its two `modelMetrics` models' (1230 + 270 = 1500).
 */
const C21_LIVE_SHELL = [
  `e() { printf '%s\\n' "$1"; sleep 0.2; }`,
  `e '{"type":"session.start","data":{"sessionId":"s"}}'`,
  `e '{"type":"model.call_start","data":{}}'`,
  `e '{"type":"model.call_finished","data":{"usage":{"input_tokens":500,"cache_read_tokens":100,"output_tokens":40}}}'`,
  `e '{"type":"assistant.message","data":{"content":"","toolRequests":[{"toolCallId":"t1","name":"bash","arguments":{"command":"sleep 150"}}]}}'`,
  `e '{"type":"session.usage_checkpoint","data":{"premium_requests":1}}'`,
  `e '{"type":"tool.execution_complete","data":{"toolCallId":"t1","success":true}}'`,
  `e '{"type":"model.call_start","data":{}}'`,
  `e '{"type":"model.call_finished","data":{"inputTokens":700,"cacheReadTokens":100,"outputTokens":60,"usage":{"inputTokens":700}}}'`,
  `e '{"type":"assistant.message","data":{"content":"","toolRequests":[{"toolCallId":"t2","name":"bash","arguments":{"command":"sleep 150"}}]}}'`,
  `e '{"type":"session.usage_checkpoint","data":{"premium_requests":1}}'`,
  `printf '%s\\n' '{"totalPremiumRequestCost":1,"modelMetrics":{"claude-sonnet-0.test":{"usage":{"inputTokens":1000,"cacheReadTokens":150,"outputTokens":80}},"other-0.test":{"usage":{"input_tokens":200,"cache_write_tokens":20,"output_tokens":50}}}}' > "$COPILOT_HOME/../copilot-usage.json"`,
  `sleep 6`,
  `printf '%s\\n' '{"type":"result","exitCode":0}'`,
].join("; ");

test("c21 without --send says it would send 1 prompt, and starts nothing", (t) => {
  const { ran, spawned } = probes(t, ["c21"]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(spawned, false, "the stand-in copilot was started");
  assert.match(ran.stdout, /# C21\nwould send 1 prompt\(s\)/);
});

test("c21 runs one long task with the workers' argv and --stream off, and judges its meter and silence from each line's arrival", (t) => {
  const dir = tempDir(t);
  const { ran, out, home } = probes(t, ["c21", "--send", ...MODEL], { token: 0o600, shell: keepRecords(t, dir, C21_SHELL) });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  const records = recordsIn(dir);
  assert.equal(records.length, 1, "c21 started more than one prompt");
  assert.equal(records[0]?.sandboxed, true, "c21's run was not under the workers' sandbox profile");
  const argv = records[0]?.argv ?? [];
  assert.deepEqual(argv.slice(0, 2), ["-p", COPILOT_ROLE_PROMPT]);
  for (const [flag, value] of [["--output-format", "json"], ["--stream", "off"], ["--model", "claude-sonnet-0.test"]]) {
    assert.equal(argv[argv.indexOf(flag ?? "") + 1], value, `${flag} ${value}: ${JSON.stringify(argv)}`);
  }
  assert.match(records[0]?.inputs["brief.md"] ?? "", /sleep 150/, "the brief is not a long task");
  assert.match(ran.stdout, /^\s*\+\d+\.\d s model\.call_start data$/m);
  assert.match(ran.stdout, /^model\.call_finished: 2, carrying tokens 2, premium requests 0$/m);
  assert.match(ran.stdout, /^session\.usage_checkpoint: 2, carrying tokens 0, premium requests 2$/m);
  assert.match(ran.stdout, /^sleep 150 calls: 2, the least gap between two \d+\.\d s; their results 1, the shortest \d+\.\d s after its call$/m);
  assert.match(ran.stdout, /^the usage file: tokens 1500, premium requests 1$/m);
  // The compressed clock is a held log's: both parts fail on time, never on the figures.
  assert.match(ran.stdout, /^\*\*Verdict \(\d{4}-\d\d-\d\d, GitHub Copilot CLI [^)]*\):\*\*\n- meter \(units: none\): FAIL\n- silence: FAIL$/m);
  assert.match(ran.stdout, /^ {2}meter: not run: tokens usage before the last model call$/m);
  assert.match(ran.stdout, /^ {2}meter: not run: premium-requests usage before the last model call$/m);
  assert.match(ran.stdout, /^ {2}silence: a sleep 150 call came \d+ s after the one before, under 140$/m);
  const printed = ran.stdout + ran.stderr + readFileSync(join(out, "C21.txt"), "utf8");
  for (const s of [SENTINEL, home, COPILOT_ROLE_PROMPT, SYNTHETIC_TOKEN]) assert.ok(!printed.includes(s), `${s} printed:\n${printed}`);
  assert.deepEqual(runsLeft(home), []);
});

test("c21's meter passes on the figures it reads from Copilot's lines and usage file, each token kind once, and prints its readings", (t) => {
  const { ran, home } = probes(t, ["c21", "--send", ...MODEL], { token: 0o600, shell: keepRecords(t, tempDir(t), C21_LIVE_SHELL) });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /^model\.call_finished: 2, carrying tokens 2, premium requests 0$/m);
  assert.match(ran.stdout, /^session\.usage_checkpoint: 2, carrying tokens 0, premium requests 2$/m);
  assert.match(ran.stdout, /^the usage file: tokens 1500, premium requests 1$/m);
  // 640 + 860 against the file's 1500 is 1.00 as parts; the premium requests' last running total, 1 of 1.
  assert.match(
    ran.stdout,
    /^\*\*Verdict \(\d{4}-\d\d-\d\d, GitHub Copilot CLI [^)]*\):\*\*\n- meter \(units: tokens, premium-requests\): PASS\n- silence: FAIL\nreading: tokens: model\.call_finished, as parts, 1\.00 of the usage file\nreading: premium-requests: session\.usage_checkpoint, as running totals, 1\.00 of the usage file\n {2}silence: a sleep 150 call came \d+ s after the one before, under 140$/m,
  );
  assert.doesNotMatch(ran.stdout, /^ {2}meter: /m);
  assert.deepEqual(runsLeft(home), []);
});

/**
 * C21's shapes: calls at 1, 162 and 323 s, each finished 8 s on with its tokens as parts, a
 * `sleep 150` after each of the first two (its result 150 s on), a checkpoint of running premium
 * totals after each call.
 */
function c21Run(): C21Shapes {
  return {
    events: [
      { at: 0, type: "session.start" },
      { at: 1000, type: "model.call_start" },
      { at: 9000, type: "model.call_finished", tokens: 400 },
      { at: 10_000, type: "assistant.message", calls: [{ id: "t1", sleep: 150 }] },
      { at: 11_000, type: "session.usage_checkpoint", premiumRequests: 1 },
      { at: 160_000, type: "tool.execution_complete", completes: "t1" },
      { at: 162_000, type: "model.call_start" },
      { at: 170_000, type: "model.call_finished", tokens: 500 },
      { at: 171_000, type: "assistant.message", calls: [{ id: "t2", sleep: 150 }] },
      { at: 172_000, type: "session.usage_checkpoint", premiumRequests: 1 },
      { at: 321_000, type: "tool.execution_complete", completes: "t2" },
      { at: 323_000, type: "model.call_start" },
      { at: 331_000, type: "model.call_finished", tokens: 600 },
      { at: 332_000, type: "session.usage_checkpoint", premiumRequests: 1 },
      { at: 333_000, type: "result" },
    ],
    endMs: 334_000,
    file: { tokens: 1500, premiumRequests: 1 },
  };
}

const c21Part = (s: C21Shapes, part: string) => c21Verdict(s).find((v) => v.part === part);

test("c21Verdict: the meter passes on parts or running totals within 10% of the usage file, naming the units the events carried", () => {
  const v = c21Verdict(c21Run());
  assert.deepEqual(
    v.map((x) => [x.part, x.result, x.why]),
    [
      ["meter", "PASS", []],
      ["silence", "PASS", []],
    ],
  );
  assert.deepEqual(v[0]?.units, ["tokens", "premium-requests"]);
  assert.deepEqual(v[0]?.readings, [
    "tokens: model.call_finished, as parts, 1.00 of the usage file",
    "premium-requests: session.usage_checkpoint, as running totals, 1.00 of the usage file",
  ]);
  // Running totals of tokens on the checkpoints, 9% under the file: still a pass, read as totals.
  const totals = c21Run();
  const running = [400, 900, 1365];
  totals.events = totals.events.map((e) => (e.type === "model.call_finished" ? { at: e.at, type: e.type } : e));
  totals.events = totals.events.map((e) => (e.type === "session.usage_checkpoint" ? { at: e.at, type: e.type, tokens: running.shift() ?? 0 } : e));
  const t = c21Part(totals, "meter");
  assert.equal(t?.result, "PASS", JSON.stringify(t));
  assert.deepEqual(t?.units, ["tokens"]);
  assert.deepEqual(t?.readings, ["tokens: session.usage_checkpoint, as running totals, 0.91 of the usage file"]);
});

test("c21Verdict: the meter fails a sum 11% off either way, and usage that came only after the last model call", () => {
  for (const tokens of [1351, 1686]) {
    const s = c21Run();
    s.file = { tokens, premiumRequests: 1 };
    const m = c21Part(s, "meter");
    assert.equal(m?.result, "FAIL", JSON.stringify(m));
    assert.match(m?.why.join("\n") ?? "", /^tokens: no event type's figures meter it: model\.call_finished (1\.11|0\.89) as parts, 0\.(44|36) as running totals$/m);
    assert.deepEqual(m?.units, ["premium-requests"]);
  }
  const late = c21Run();
  late.events = late.events.map((e) => (e.type === "model.call_finished" || e.type === "session.usage_checkpoint" ? { ...e, at: 332_500 } : e));
  assert.deepEqual(c21Part(late, "meter")?.why, ["not run: tokens usage before the last model call", "not run: premium-requests usage before the last model call"]);
  assert.deepEqual(c21Part(late, "meter")?.units, []);
});

test("c21Verdict: the meter counts only the lines carrying a unit, before each later model call, two figures at least, against a non-zero file", () => {
  // A: the call lines carry no figure; one checkpoint after the last call carries both units.
  const a = c21Run();
  a.events = a.events.flatMap((e) => (e.type === "session.usage_checkpoint" ? [] : e.type === "model.call_finished" ? [{ at: e.at, type: e.type }] : [e]));
  a.events.splice(-1, 0, { at: 332_000, type: "session.usage_checkpoint", tokens: 1500, premiumRequests: 1 });
  const ma = c21Part(a, "meter");
  assert.equal(ma?.result, "FAIL", JSON.stringify(ma));
  assert.deepEqual(ma?.why, ["not run: tokens usage before the last model call", "not run: premium-requests usage before the last model call"]);
  assert.deepEqual(ma?.units, []);
  // B: the tokens arrive live, the premium requests on the first checkpoint alone.
  const b = c21Run();
  b.events = b.events.map((e) => (e.type === "session.usage_checkpoint" && e.at > 11_000 ? { at: e.at, type: e.type } : e));
  const mb = c21Part(b, "meter");
  assert.equal(mb?.result, "FAIL", JSON.stringify(mb));
  assert.deepEqual(mb?.why, ["premium-requests: no event type's figures meter it: session.usage_checkpoint carried 1 figure, not two"]);
  assert.deepEqual(mb?.units, ["tokens"]);
  // A live token figure before only some of the later calls; a figure of 0 shows no usage.
  for (const at of [undefined, 0]) {
    const gap = c21Run();
    gap.events = gap.events.map((e) => (e.type === "model.call_finished" && e.at === 170_000 ? { at: e.at, type: e.type, ...(at === undefined ? {} : { tokens: at }) } : e));
    assert.deepEqual(c21Part(gap, "meter")?.why, ["tokens: no event type's figures meter it: model.call_finished showed no usage before model call 3 started"]);
  }
  // A premium request once, early, and running totals that hold: still metered.
  const once = c21Run();
  assert.equal(c21Part(once, "meter")?.units?.includes("premium-requests"), true);
  // C: a 0x model, every premium figure 0 and the file's too.
  const c = c21Run();
  c.events = c.events.map((e) => (e.premiumRequests !== undefined ? { ...e, premiumRequests: 0 } : e));
  c.file = { tokens: 1500, premiumRequests: 0 };
  const mc = c21Part(c, "meter");
  assert.equal(mc?.result, "FAIL", JSON.stringify(mc));
  assert.deepEqual(mc?.why, ["not run: a non-zero premium-requests in the usage file"]);
  assert.deepEqual(mc?.units, ["tokens"]);
});

test("c21Verdict: figures of 0 while the run ran, all the usage in its last 5 s, meter nothing", () => {
  const zeros = c21Run();
  const tokens = [0, 0, 1500];
  const premium = [0, 0, 1];
  zeros.events = zeros.events.map((e) =>
    e.type === "model.call_finished" ? { ...e, tokens: tokens.shift() ?? 0 } : e.type === "session.usage_checkpoint" ? { ...e, premiumRequests: premium.shift() ?? 0 } : e,
  );
  const m = c21Part(zeros, "meter");
  assert.equal(m?.result, "FAIL", JSON.stringify(m));
  assert.deepEqual(m?.why, ["not run: tokens usage before the last model call", "not run: premium-requests usage before the last model call"]);
  assert.deepEqual(m?.units, []);
  // The same on the checkpoints' tokens.
  const checkpoints = c21Run();
  const running = [0, 0, 1500];
  checkpoints.events = checkpoints.events.map((e) =>
    e.type === "model.call_finished" ? { at: e.at, type: e.type } : e.type === "session.usage_checkpoint" ? { at: e.at, type: e.type, tokens: running.shift() ?? 0 } : e,
  );
  assert.deepEqual(c21Part(checkpoints, "meter")?.why, ["not run: tokens usage before the last model call"]);
});

test("c21Verdict: the meter fails, not run, without usage in the events or the file", () => {
  const bare = c21Run();
  bare.events = bare.events.map((e) => ({ at: e.at, type: e.type }));
  assert.deepEqual(c21Part(bare, "meter")?.why, ["not run: usage in the events"]);
  assert.deepEqual(c21Part(bare, "meter")?.units, []);
  const noFile = c21Run();
  delete noFile.file;
  assert.deepEqual(c21Part(noFile, "meter")?.why, ["not run: the usage file"]);
  const noPremium = c21Run();
  noPremium.file = { tokens: 1500 };
  assert.deepEqual(c21Part(noPremium, "meter")?.why, ["not run: the usage file's premium-requests"]);
  const oneCall = c21Run();
  oneCall.events = oneCall.events.filter((e) => e.type !== "model.call_start" || e.at === 1000);
  assert.deepEqual(c21Part(oneCall, "meter")?.why, ["not run: two model calls"]);
  const noCalls = c21Run();
  noCalls.events = noCalls.events.filter((e) => e.type !== "model.call_start");
  assert.deepEqual(c21Part(noCalls, "meter")?.why, ["not run: two model calls"]);
  assert.deepEqual(c21Part(noCalls, "silence")?.why, ["not run: model calls"]);
});

test("c21Verdict: silence fails a sleep 150 call under 140 s after the one before, one requested in the run's last 5 s, and one call's line with the last's", () => {
  // The shell tool returns at its own wait (30 s), the model waits on, and the next sleep comes 155 s on: a live log.
  const waited = c21Run();
  waited.events = waited.events.map((e) => (e.completes === "t1" ? { ...e, at: 40_000 } : e.calls?.[0]?.id === "t2" ? { ...e, at: 165_000 } : e));
  assert.deepEqual(c21Part(waited, "silence")?.why, []);
  const short = c21Run();
  short.events = short.events.map((e) => (e.calls?.[0]?.id === "t2" ? { ...e, at: 139_000 } : e));
  assert.deepEqual(c21Part(short, "silence")?.why, ["a sleep 150 call came 129 s after the one before, under 140"]);
  const lateSleep = c21Run();
  lateSleep.events = lateSleep.events.map((e) => (e.calls?.[0]?.id === "t2" ? { ...e, at: 330_000 } : e));
  assert.deepEqual(c21Part(lateSleep, "silence")?.why, ["a sleep 150 call was requested within the run's last 5 s"]);
  const joined = c21Run();
  joined.events = joined.events.map((e) => (e.at === 323_000 ? { ...e, at: 162_000 } : e));
  assert.deepEqual(c21Part(joined, "silence")?.why, ["model call 3's first line came with call 2's"]);
  const noSleep = c21Run();
  noSleep.events = noSleep.events.map((e) => ({ at: e.at, type: e.type, ...(e.tokens === undefined ? {} : { tokens: e.tokens }) }));
  assert.deepEqual(c21Part(noSleep, "silence")?.why, ["not run: sleep 150"]);
  const oneSleep = c21Run();
  oneSleep.events = oneSleep.events.filter((e) => e.calls?.[0]?.id !== "t2");
  assert.deepEqual(c21Part(oneSleep, "silence")?.why, ["not run: two sleep 150 calls"]);
});

test("c21Verdict: a log held to the end of a twenty-minute run, its first line alone early, fails both parts", () => {
  const held = c21Run();
  held.endMs = 1_200_000;
  held.events = held.events.map((e, i) => (i === 0 ? e : { ...e, at: 1_199_900 + i }));
  const [meter, silence] = c21Verdict(held);
  assert.equal(meter?.result, "FAIL", JSON.stringify(meter));
  assert.deepEqual(meter?.units, []);
  assert.equal(silence?.result, "FAIL", JSON.stringify(silence));
  assert.deepEqual(silence?.why, [
    "a sleep 150 call came 0 s after the one before, under 140",
    "a sleep 150 call was requested within the run's last 5 s",
    "the first sleep 150 call was requested 0 s before the run's end, under 140",
  ]);
});

test("c21Verdict: silence passes a live run's closing calls in its last 3 s, after the last sleep's result, and fails a run whose every line came in its last 5 s", () => {
  // The owner's C21 run (Copilot CLI 1.0.119): after the last sleep 150 returned, the report write and the final message began within 3 s of the end.
  const closing = c21Run();
  closing.events = [
    ...closing.events.filter((e) => e.type !== "result"),
    { at: 331_000, type: "model.call_start" },
    { at: 333_000, type: "model.call_start" },
    { at: 333_500, type: "result" },
  ].sort((a, b) => a.at - b.at);
  assert.deepEqual(c21Part(closing, "silence")?.why, []);
  const burst = c21Run();
  burst.events = burst.events.map((e, i) => ({ ...e, at: 330_000 + i * 200 }));
  assert.deepEqual(c21Part(burst, "silence")?.why, [
    "a sleep 150 call came 1 s after the one before, under 140",
    "a sleep 150 call was requested within the run's last 5 s",
    "the first sleep 150 call was requested 3 s before the run's end, under 140",
  ]);
});

/** A stamped line of Copilot's log, as C21 reads it. */
const c21Line = (at: number, type: string, data: Record<string, unknown> = {}): [number, string] => [at, JSON.stringify({ type, data })];
const shellCall = (id: string, command: string): Record<string, unknown> => ({ toolCallId: id, name: "bash", arguments: { command, description: "Wait" } });

test("c21EventsOf: a sleep is only the shell tool's request whose command, trimmed, is exactly sleep <n>; nothing else in a call's arguments is read", () => {
  const calls = (line: [number, string]): unknown => c21EventsOf([line])[0]?.calls;
  assert.deepEqual(calls(c21Line(0, "assistant.message", { toolRequests: [shellCall("s1", " sleep 150 ")] })), [{ id: "s1", sleep: 150 }]);
  assert.deepEqual(calls(c21Line(0, "tool.execution_start", { toolCallId: "s1", toolName: "bash", arguments: { command: "sleep 150" } })), [{ id: "s1", sleep: 150 }]);
  // The report's write names the sleeps in its text: not a sleep.
  const report = { toolCallId: "w1", name: "create", arguments: { path: "/Users/someone/r.md", file_text: "Ran sleep 150 eight times.\nsleep 150\n" } };
  assert.deepEqual(calls(c21Line(0, "assistant.message", { toolRequests: [report] })), [{ id: "w1" }]);
  assert.deepEqual(calls(c21Line(0, "tool.execution_start", { toolCallId: "w1", toolName: "create", arguments: { command: "sleep 150" } })), [{ id: "w1" }]);
  for (const command of ["sleep 150; echo done", "echo sleep 150", "/bin/sleep 150", "sleep  150 && true"]) {
    assert.deepEqual(calls(c21Line(0, "assistant.message", { toolRequests: [shellCall("s1", command)] })), [{ id: "s1" }], command);
  }
  assert.deepEqual(calls(c21Line(0, "assistant.message", { toolRequests: [{ toolCallId: "s1", name: "bash", arguments: { description: "sleep 150" } }] })), [{ id: "s1" }]);
});

test("c21Verdict: silence passes the real run's shape, eight sleeps about 151 s apart, then the report's write (its text naming sleep 150) and the final message in the last 2 s", () => {
  // The controller's second C21 run (Copilot CLI 1.0.120).
  const lines: [number, string][] = [[0, JSON.stringify({ type: "session.start", data: {} })]];
  for (let i = 0; i < 8; i++) {
    const at = 10_000 + i * 151_000;
    lines.push(c21Line(at - 3000, "model.call_start"));
    lines.push(c21Line(at, "assistant.message", { toolRequests: [shellCall(`s${i}`, "sleep 150")] }));
    lines.push(c21Line(at + 100, "tool.execution_start", { toolCallId: `s${i}`, toolName: "bash", arguments: { command: "sleep 150", description: "Wait" } }));
    lines.push(c21Line(at + 150_200, "tool.execution_complete", { toolCallId: `s${i}`, success: true }));
  }
  const report = { toolCallId: "w1", name: "create", arguments: { path: "/Users/someone/report.md", file_text: "STATUS: DONE\nRan sleep 150 eight times.\n" } };
  lines.push(
    c21Line(1_218_000, "model.call_start"),
    c21Line(1_219_600, "assistant.message", { toolRequests: [report] }),
    c21Line(1_219_650, "tool.execution_start", { toolCallId: "w1", toolName: "create", arguments: report.arguments }),
    c21Line(1_219_700, "tool.execution_complete", { toolCallId: "w1", success: true }),
    c21Line(1_220_000, "model.call_start"),
    c21Line(1_221_000, "assistant.message", { content: "Done." }),
    c21Line(1_221_500, "result"),
  );
  assert.deepEqual(c21Verdict({ events: c21EventsOf(lines), endMs: 1_221_700 }).find((v) => v.part === "silence")?.why, []);
});

const NO_INPUT_HELP = "Usage: copilot [options]\n  -p, --prompt <text>  run one prompt\n  --output-format <format>  text or json";
const INPUT_HELP = `${NO_INPUT_HELP}\n  --input-format <format>  text or stream-json`;

test("c22 without an input flag in copilot --help fails steering and sends no prompt", (t) => {
  const dir = tempDir(t);
  const { ran, out, home } = probes(t, ["c22", "--send", ...MODEL], { token: 0o600, shell: keepRecords(t, dir), help: NO_INPUT_HELP });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.deepEqual(recordsIn(dir), [], "c22 started a prompt");
  assert.match(ran.stdout, /copilot --help: exit 0, \d+ line\(s\); input flag: none/);
  assert.match(ran.stdout, /^- steering: FAIL\n {2}steering: no input flag or format in copilot --help$/m);
  assert.ok(!readFileSync(join(out, "C22.txt"), "utf8").includes(home));
});

test("c22 with an input flag runs the argument run and the input run, and judges them by q31Verdict's rule", (t) => {
  const dir = tempDir(t);
  const shell = keepRecords(t, dir, `printf '{"type":"assistant.message","data":{"content":"%s"}}\\n' "${SENTINEL} $HOME"`);
  const { ran, out, home } = probes(t, ["c22", "--send", ...MODEL], { token: 0o600, shell, help: INPUT_HELP });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  const records = recordsIn(dir);
  assert.equal(records.length, 2, "c22 did not start two prompts");
  assert.deepEqual(records.map((r) => r.sandboxed), [true, true], "c22's runs (the argument run, the steered run) were not each under the workers' sandbox profile");
  const [argument, input] = records.map((r) => r.argv);
  assert.deepEqual(argument?.slice(0, 2), ["-p", COPILOT_ROLE_PROMPT]);
  assert.ok(input !== undefined && !input.includes("-p"), JSON.stringify(input));
  assert.equal(input[input.indexOf("--input-format") + 1], "stream-json");
  assert.match(ran.stdout, /input flag: --input-format \(stream-json\)/);
  // The stand-in never reads its input, so no message is written and none answered: q31's reasons.
  assert.match(ran.stdout, /^- steering: FAIL$/m);
  assert.match(ran.stdout, /^ {2}steering: not run: steering$/m);
  const printed = ran.stdout + ran.stderr + readFileSync(join(out, "C22.txt"), "utf8");
  for (const s of [SENTINEL, home, COPILOT_ROLE_PROMPT, SYNTHETIC_TOKEN]) assert.ok(!printed.includes(s), `${s} printed:\n${printed}`);
});

/**
 * Q31's brief run by a stand-in, its clock compressed: `sleep 30` requested (the harness's
 * trigger), its result 0.5 s on, then the marker's answer (first, or after a message that doesn't
 * answer), the `cat` call reading 0 bytes, the report, `assistant.idle`, and the `result` 0.5 s on.
 */
const c22Timeline = (answerFirst: boolean): string =>
  [
    `e() { printf '%s\\n' "$1"; sleep 0.2; }`,
    `e '{"type":"session.start","data":{"sessionId":"s"}}'`,
    `e '{"type":"session.tools_updated","data":{"tools":[{"name":"bash"},{"name":"view"}]}}'`,
    `e '{"type":"assistant.message","data":{"model":"claude-sonnet-0.test","content":"","toolRequests":[{"toolCallId":"s1","name":"bash","arguments":{"command":"sleep 30"}}]}}'`,
    "sleep 0.5",
    `e '{"type":"tool.execution_complete","data":{"toolCallId":"s1","success":true,"result":{"content":""}}}'`,
    ...(answerFirst ? [] : [`e '{"type":"assistant.message","data":{"model":"claude-sonnet-0.test","content":"Next step.","toolRequests":[]}}'`]),
    `printf '{"type":"assistant.message","data":{"model":"claude-sonnet-0.test","content":"PELICAN %s","toolRequests":[{"toolCallId":"c1","name":"bash","arguments":{"command":"cat | wc -c"}}]}}\\n' "${SENTINEL} $HOME"`,
    `e '{"type":"tool.execution_complete","data":{"toolCallId":"c1","success":true,"result":{"content":"0"}}}'`,
    "mkdir -p .factory-output && printf 'STATUS: DONE\\n' > .factory-output/report.md",
    `e '{"type":"assistant.idle","data":{}}'`,
    "sleep 0.5",
    `printf '%s\\n' '{"type":"result","exitCode":0}'`,
  ].join("; ");

test("c22 with an input flag reaches steering PASS when the marker is answered right after sleep 30's result, the input closed before the exit", (t) => {
  const dir = tempDir(t);
  const { ran, out, home } = probes(t, ["c22", "--send", ...MODEL], { token: 0o600, shell: keepRecords(t, dir, c22Timeline(true)), help: INPUT_HELP });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(recordsIn(dir).length, 2);
  assert.match(ran.stdout, /message written: at \d+\.\d s; input closed: at \d+\.\d s/);
  assert.match(ran.stdout, /recorded: 1 result line\(s\); the cat call's result 1 bytes/);
  assert.match(ran.stdout, /^- steering: PASS$/m);
  const printed = ran.stdout + ran.stderr + readFileSync(join(out, "C22.txt"), "utf8");
  for (const s of [SENTINEL, home, COPILOT_ROLE_PROMPT, SYNTHETIC_TOKEN]) assert.ok(!printed.includes(s), `${s} printed:\n${printed}`);
});

test("c22 with an input flag fails steering when the next message after sleep 30's result doesn't answer", (t) => {
  const dir = tempDir(t);
  const { ran } = probes(t, ["c22", "--send", ...MODEL], { token: 0o600, shell: keepRecords(t, dir, c22Timeline(false)), help: INPUT_HELP });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /^- steering: FAIL\n {2}steering: the next message after the tool's result didn't answer$/m);
});

test("the harness's steer closes the input at assistant.idle once the message is answered, for a session whose result waits on the input's end", async (t) => {
  const script = [
    `printf '%s\\n' '{"type":"assistant.message","data":{"content":"","toolRequests":[{"toolCallId":"s1","arguments":{"command":"sleep 30"}}]}}'`,
    "sleep 0.3",
    `printf '%s\\n' '{"type":"tool.execution_complete","data":{"toolCallId":"s1"}}'`,
    `printf '%s\\n' '{"type":"assistant.message","data":{"content":"PELICAN"}}'`,
    `printf '%s\\n' '{"type":"assistant.idle","data":{}}'`,
    "cat > /dev/null",
    `printf '%s\\n' '{"type":"result","exitCode":0}'`,
  ].join("; ");
  const steer = { trigger: "sleep 30", message: "steer\n", marker: "PELICAN" };
  const spec = { argv: ["/bin/sh", "-c", script], env: { PATH: "/usr/bin:/bin" }, cwd: tempDir(t), timeoutMs: 10_000, owner: process.pid, stamp: true, stdin: "first\n", steer };
  const r = JSON.parse(await harness(spec).out) as { timedOut: boolean; exit: number; written?: number; inputClosed?: number; endMs?: number };
  assert.equal(r.timedOut, false, JSON.stringify(r));
  assert.equal(r.exit, 0);
  assert.ok(r.written !== undefined && r.inputClosed !== undefined && r.endMs !== undefined && r.inputClosed <= r.endMs, JSON.stringify(r));
});

test("the harness's steer skips a stdout line that parses to null or to no object, and still steers", async (t) => {
  const script = [
    "printf 'null\\n42\\n\"text\"\\n'",
    `printf '%s\\n' '{"type":"assistant.message","data":{"content":"","toolRequests":[{"toolCallId":"s1","arguments":{"command":"sleep 30"}}]}}'`,
    "sleep 0.3",
    `printf '%s\\n' '{"type":"assistant.message","data":{"content":"PELICAN"}}'`,
    `printf '%s\\n' '{"type":"assistant.idle","data":{}}'`,
    "cat > /dev/null",
    `printf '%s\\n' '{"type":"result","exitCode":0}'`,
  ].join("; ");
  const steer = { trigger: "sleep 30", message: "steer\n", marker: "PELICAN" };
  const spec = { argv: ["/bin/sh", "-c", script], env: { PATH: "/usr/bin:/bin" }, cwd: tempDir(t), timeoutMs: 10_000, owner: process.pid, stamp: true, stdin: "first\n", steer };
  const out = await harness(spec).out;
  assert.notEqual(out, "", "the harness crashed");
  const r = JSON.parse(out) as { timedOut: boolean; exit: number; written?: number; inputClosed?: number; lines: [number, string][] };
  assert.equal(r.timedOut, false, JSON.stringify(r));
  assert.equal(r.exit, 0);
  assert.deepEqual(r.lines.slice(0, 3).map(([, text]) => text), ["null", "42", '"text"']);
  assert.ok(r.written !== undefined && r.inputClosed !== undefined, JSON.stringify(r));
});

test("c22Verdict: steering fails without an input flag, and is q31Verdict's with one", () => {
  const steered: Q31Shapes = {
    argument: { init: { tools: ["bash"], model: "m" }, hooks: [], report: "STATUS: DONE" },
    streamJson: { init: { tools: ["bash"], model: "m" }, hooks: [], report: "STATUS: DONE" },
    steer: { written: 5000, toolResult: 31_000, next: { at: 32_000, answers: true }, answered: 32_000, result: 40_000, inputClosed: 40_100, exit: 41_000, unanswered: 0 },
    stdinRead: 0,
    record: { results: 1 },
  };
  assert.deepEqual(c22Verdict({ help: {} }), [{ part: "steering", result: "FAIL", why: ["no input flag or format in copilot --help"] }]);
  assert.deepEqual(c22Verdict({ help: {}, q31: steered }), [{ part: "steering", result: "FAIL", why: ["no input flag or format in copilot --help"] }]);
  const flag = { flag: "--input-format", format: "stream-json" };
  assert.deepEqual(c22Verdict({ help: flag, q31: steered }), [{ part: "steering", result: "PASS", why: [] }]);
  const late = { ...steered, steer: { ...steered.steer, written: 35_000, toolResult: 31_000, unanswered: 1 } };
  assert.deepEqual(c22Verdict({ help: flag, q31: late }), q31Verdict(late));
  assert.equal(c22Verdict({ help: flag, q31: late })[0]?.result, "FAIL");
  assert.deepEqual(c22Verdict({ help: flag }), q31Verdict({ record: { results: 0 } }));
});
