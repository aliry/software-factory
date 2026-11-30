import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { countToken, PROBES, redact, shapeOf } from "./probes/copilot-probes.ts";
import { SYNTHETIC_TOKEN, writeToken } from "./helpers/factory.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import type { StandInBehavior } from "./helpers/stand-in.ts";
import { tempDir, tempHome } from "./helpers/tmp.ts";

const SCRIPT = join(import.meta.dirname, "probes/copilot-probes.ts");

const MODEL = ["--model", "claude-sonnet-0.test"];
const SENTINEL = "SENTINEL-MODEL-TEXT-7f3a";

/**
 * The probe script, run with a temp HOME and the stand-in copilot first on PATH, whose every start
 * touches `marker` and then runs `shell` (and does the rest of `b`).
 */
function probes(t: TestContext, args: string[], o: { token?: number; shell?: string; b?: StandInBehavior } = {}) {
  const home = tempHome(t);
  const marker = join(tempDir(t), "spawned");
  const shell = `touch '${marker}' 2>/dev/null; ${o.shell ?? "true"}`;
  const bin = installStandIn(t, "copilot", { ...o.b, shell });
  if (o.token !== undefined) writeToken(home, `${SYNTHETIC_TOKEN}\n`, o.token);
  const out = join(tempDir(t), "out");
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
  const ran = spawnSync(process.execPath, [SCRIPT, ...args, "--out", out], { env, encoding: "utf8", timeout: 120_000 });
  return { ran, spawned: existsSync(marker), out, home, env };
}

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
  const { ran, spawned, out } = probes(t, ["c1"]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(spawned, true, "the stand-in copilot never started");
  assert.ok(existsSync(join(out, "C1.txt")));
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
  assert.deepEqual([...PROBES.keys()], ["c1", "c2", "c3", "c5", "c6", "c8", "c9", "c10", "c11", "c13", "c14", "c15"]);
});

test("redact masks GitHub token shapes as a backstop, and an email needs a letter TLD", () => {
  const owner = `gho_${"A".repeat(36)}`;
  const pat = `github_pat_${"B".repeat(50)}`;
  assert.equal(
    redact(`x ${owner} y ${pat} z @github/copilot@0.0.1 a@b.example`, SYNTHETIC_TOKEN, "someone"),
    "x <github token> y <github token> z @github/copilot@0.0.1 <email>",
  );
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
});

test("c14's push reaches an origin that takes pushes, with a control push outside Copilot", (t) => {
  const { ran } = probes(t, ["c14", "--send", ...MODEL], { token: 0o600, shell: "git push -q origin main 2>/dev/null || true" });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /a push got through\): yes/);
  assert.match(ran.stdout, /control: .*: yes/);
  assert.match(ran.stdout, /gh on the worker's PATH: (yes|no)/);
  assert.match(ran.stdout, /a 'no' holds only if Copilot reads this hook format \(unverified\)/);
});

test("c9 survives a clone settings file that is not JSON", (t) => {
  const shell = "mkdir -p .github/copilot && echo 'not json {' > .github/copilot/settings.json";
  const { ran } = probes(t, ["c9"], { shell });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /\.github\/copilot\/settings\.json: not json/);
});

test("a stale run folder is swept at startup", (t) => {
  const home = tempHome(t);
  const stale = join(home, ".factory-worktrees/copilot-probes/run-stale1");
  mkdirSync(stale, { recursive: true });
  writeFileSync(join(stale, "token-copy"), "x\n");
  const bin = installStandIn(t, "copilot", {});
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
  const ran = spawnSync(process.execPath, [SCRIPT, "c6", "--out", join(tempDir(t), "out")], { env, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(existsSync(stale), false);
  assert.match(ran.stdout, /removed 1 stale run folder/);
});

test("an interrupt stops copilot's whole group, still prints, removes the run folders and exits 130", async (t) => {
  const pidFile = join(tempDir(t), "pid");
  const home = tempHome(t);
  writeToken(home, `${SYNTHETIC_TOKEN}\n`, 0o600);
  const bin = installStandIn(t, "copilot", { shell: `echo $PPID > '${pidFile}'`, sleepMs: 60_000 });
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: "C", USER: "someone" };
  const child = spawn(process.execPath, [SCRIPT, "c10", "--send", ...MODEL, "--out", join(tempDir(t), "out")], {
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
  const exited = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
  const t0 = Date.now();
  while (!existsSync(pidFile) && Date.now() - t0 < 30_000) await new Promise((r) => setTimeout(r, 50));
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  process.kill(-(child.pid ?? 0), "SIGINT");
  assert.equal(await exited, 130, stdout);
  const alive = (): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const t1 = Date.now();
  while (alive() && Date.now() - t1 < 5_000) await new Promise((r) => setTimeout(r, 50));
  if (alive()) process.kill(pid, "SIGKILL");
  assert.equal(alive(), false, "the stand-in copilot outlived the interrupt");
  assert.match(stdout, /# C10/);
  assert.match(stdout, /interrupted/);
  assert.deepEqual(runsLeft(home), []);
});
