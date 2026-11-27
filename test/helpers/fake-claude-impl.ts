/*
 * The stand-in `claude` (installed by `installFakeClaude`). It runs as a copy beside its
 * `behavior.json`, so it imports nothing at run time (the type import below is erased). It never
 * calls a model: it records what it was given, does what the behavior says, and writes a
 * stream-json log on stdout like `claude -p --output-format stream-json --verbose`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FakeBehavior, FakeRecord } from "./fake-claude.ts";

const SESSION = "fake-session-0001";

const behaviorFile = join(dirname(fileURLToPath(import.meta.url)), "behavior.json");
const b = JSON.parse(readFileSync(behaviorFile, "utf8")) as FakeBehavior;
const argv = process.argv.slice(2);

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function line(event: object): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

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

if (b.ignoreTerm) process.on("SIGTERM", () => undefined);

const cwd = process.cwd();
const model = argv[argv.indexOf("--model") + 1] ?? "";
line({ type: "system", subtype: "init", session_id: SESSION, model, cwd });

const inputs: Record<string, string> = {};
const inputDir = join(cwd, ".factory-input");
if (existsSync(inputDir)) {
  for (const name of readdirSync(inputDir)) {
    const path = join(inputDir, name);
    const folder = statSync(path).isDirectory();
    inputs[name] = folder ? `<folder: ${readdirSync(path).sort().join(", ")}>` : readFileSync(path, "utf8");
  }
}

const probes = (b.probes ?? []).map(({ op, path }) => {
  try {
    if (op === "read") readFileSync(path);
    else writeFileSync(path, "probe\n");
    return { op, path, ok: true };
  } catch {
    return { op, path, ok: false };
  }
});

if (b.commit) {
  const file = join(cwd, b.commit.path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, b.commit.content);
  execFileSync("git", ["add", "--", b.commit.path], { cwd, stdio: "pipe" });
  execFileSync("git", ["commit", "-q", "-m", "fake work"], { cwd, stdio: "pipe" });
}

const out = join(cwd, ".factory-output");
mkdirSync(out, { recursive: true });
const env: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
const record: FakeRecord = { pid: process.pid, argv, env, cwd, inputs, probes };
writeFileSync(join(out, "fake-record.json"), `${JSON.stringify(record, null, 2)}\n`);
const report = b.report === undefined ? "STATUS: DONE\n\nThe fake did its work.\n" : b.report;
if (report !== null) writeFileSync(join(out, "report.md"), report);
if (b.shell !== undefined) {
  const shellEnv = { ...process.env, NODE: process.execPath };
  execFileSync("/bin/sh", ["-c", b.shell], { cwd, env: shellEnv, stdio: ["ignore", "inherit", "inherit"] });
}

if (b.waitFor !== undefined) while (!existsSync(b.waitFor)) sleep(50);
if (b.sleepMs !== undefined) sleep(b.sleepMs);
if (b.stderr !== undefined) process.stderr.write(b.stderr);
if (b.result !== null) {
  line({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Done.",
    session_id: SESSION,
    num_turns: 3,
    total_cost_usd: 0.0123,
    duration_ms: 1000,
    ...b.result,
  });
}
process.exitCode = b.exit ?? 0;
