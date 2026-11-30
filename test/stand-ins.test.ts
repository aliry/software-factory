import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { copilotSettings, VERIFIED_COPILOT } from "../src/engines/copilot.ts";
import { SYNTHETIC_TOKEN } from "./helpers/factory.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import type { StandInRecord } from "./helpers/stand-in.ts";
import { NOT_LOGGED_IN_STDERR } from "./helpers/stand-in-copilot.ts";
import { gitEnv, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";

const FIXTURES = join(import.meta.dirname, "fixtures/copilot");
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), "utf8");

/** `gitEnv(home)` with no Copilot variables of the parent's, and `COPILOT_HOME` a temp folder, logged in unless told. */
function copilotEnv(t: TestContext, home: string, o: { loggedIn?: boolean } = {}): NodeJS.ProcessEnv {
  const env = gitEnv(home);
  for (const key of Object.keys(env)) if (key.startsWith("COPILOT_") || key === "GH_TOKEN" || key === "GITHUB_TOKEN") delete env[key];
  const copilotHome = tempDir(t);
  if (o.loggedIn !== false) writeFileSync(join(copilotHome, "config.json"), "{}\n");
  return { ...env, COPILOT_HOME: copilotHome };
}

test("the stand-in copilot runs the shared behaviour and records what it got", (t) => {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const bin = installStandIn(t, "copilot", { commit: { path: "a.txt", content: "a\n" } });
  const ran = spawnSync(join(bin, "copilot"), ["-p", "x"], { cwd: repo, env: copilotEnv(t, home), encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  const shown = spawnSync("git", ["show", "HEAD:a.txt"], { cwd: repo, env: gitEnv(home), encoding: "utf8" });
  assert.equal(shown.stdout, "a\n");
  const record = JSON.parse(readFileSync(join(repo, ".factory-output/fake-record.json"), "utf8")) as StandInRecord;
  assert.deepEqual(record.argv, ["-p", "x"]);
});

test("both stand-ins share one bin folder, each with its own behaviour", (t) => {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const bin = tempDir(t);
  assert.equal(installStandIn(t, "claude", { exit: 3 }, bin), bin);
  assert.equal(installStandIn(t, "copilot", { exit: 4 }, bin), bin);
  for (const [cli, code] of [["claude", 3], ["copilot", 4]] as const) {
    const ran = spawnSync(join(bin, cli), ["-p", "x"], { cwd: repo, env: copilotEnv(t, home), encoding: "utf8" });
    assert.equal(ran.status, code, `${cli}: ${ran.stderr}`);
  }
});

test("the stand-in copilot speaks the recorded shapes", (t) => {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const bin = installStandIn(t, "copilot", {});
  const usageFile = join(tempDir(t), "copilot-usage.json");
  const prompt = ["-p", "x", "--usage-output-file", usageFile];

  const ran = spawnSync(join(bin, "copilot"), prompt, { cwd: repo, env: copilotEnv(t, home), encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, fixture("success.jsonl"));
  assert.equal(readFileSync(usageFile, "utf8"), fixture("usage.json"));

  const version = spawnSync(join(bin, "copilot"), ["--version"], { cwd: tempDir(t), env: copilotEnv(t, home), encoding: "utf8" });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout, `GitHub Copilot CLI ${VERIFIED_COPILOT}.\n`);

  // Another fixture, and no usage file.
  const denied = installStandIn(t, "copilot", { events: "denied-tool", usage: null });
  const deniedUsage = join(tempDir(t), "copilot-usage.json");
  const other = spawnSync(join(denied, "copilot"), ["-p", "x", "--usage-output-file", deniedUsage], { cwd: repo, env: copilotEnv(t, home), encoding: "utf8" });
  assert.equal(other.status, 0, other.stderr);
  assert.equal(other.stdout, fixture("denied-tool.jsonl"));
  assert.equal(existsSync(deniedUsage), false);
});

test("the stand-in copilot is not logged in without its home's config.json, or on the env route without the token (C2)", (t) => {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const bin = installStandIn(t, "copilot", { exit: 0 });
  const usageFile = join(tempDir(t), "copilot-usage.json");
  const envRoute = "--secret-env-vars=COPILOT_GITHUB_TOKEN";
  const run = (argv: string[], env: NodeJS.ProcessEnv) => spawnSync(join(bin, "copilot"), ["-p", "x", "--usage-output-file", usageFile, ...argv], { cwd: repo, env, encoding: "utf8" });
  for (const [what, ran] of [
    ["stored, no config.json", run([], copilotEnv(t, home, { loggedIn: false }))],
    ["env, no token", run([envRoute], copilotEnv(t, home))],
  ] as const) {
    assert.equal(ran.status, 1, what);
    assert.equal(ran.stdout, fixture("not-logged-in.jsonl"), what);
    assert.equal(ran.stderr, NOT_LOGGED_IN_STDERR, what);
    assert.equal(existsSync(join(repo, ".factory-output/report.md")), false, `${what}: a refused start wrote a report`);
  }
  const withToken = run([envRoute], { ...copilotEnv(t, home, { loggedIn: false }), COPILOT_GITHUB_TOKEN: SYNTHETIC_TOKEN });
  assert.equal(withToken.status, 0, withToken.stderr);
  assert.equal(withToken.stdout, fixture("success.jsonl"));
});

test("the stand-in copilot's login --with-token stores the token only where storeTokenPlaintext is staged (C3)", (t) => {
  const login = (b: { exit: number }, settings: string | undefined) => {
    const bin = installStandIn(t, "copilot", { login: b });
    const copilotHome = tempDir(t);
    if (settings !== undefined) writeFileSync(join(copilotHome, "settings.json"), settings);
    const env = { PATH: "/usr/bin:/bin", HOME: tempDir(t), COPILOT_HOME: copilotHome };
    const cwd = tempDir(t);
    const ran = spawnSync(join(bin, "copilot"), ["login", "--with-token"], { cwd, env, input: `${SYNTHETIC_TOKEN}\n`, encoding: "utf8" });
    return { ran, config: join(copilotHome, "config.json"), report: join(cwd, ".factory-output/report.md") };
  };
  const ok = login({ exit: 0 }, copilotSettings());
  assert.equal(ok.ran.status, 0, ok.ran.stderr);
  assert.ok(readFileSync(ok.config, "utf8").includes(SYNTHETIC_TOKEN));
  assert.ok(!(ok.ran.stdout + ok.ran.stderr).includes(SYNTHETIC_TOKEN));

  const failed = login({ exit: 1 }, copilotSettings());
  assert.equal(failed.ran.status, 1);
  assert.equal(existsSync(failed.config), false);
  assert.equal(existsSync(failed.report), false, "a failed login wrote a report");

  // Without the setting, the real login would write the owner's Keychain: the stand-in refuses.
  const noPlaintext = JSON.stringify({ ...(JSON.parse(copilotSettings()) as object), storeTokenPlaintext: false });
  for (const [what, settings] of [["no settings.json", undefined], ["storeTokenPlaintext false", noPlaintext], ["not json", "{"]] as const) {
    const r = login({ exit: 0 }, settings);
    assert.equal(r.ran.status, 1, what);
    assert.equal(existsSync(r.config), false, what);
    assert.equal(existsSync(r.report), false, `${what}: a refused login wrote a report`);
  }
});

test("the stand-in copilot's --version and login are subcommands: no record, no commit, no shell", (t) => {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const marker = join(tempDir(t), "shell-ran");
  const bin = installStandIn(t, "copilot", { commit: { path: "a.txt", content: "a\n" }, shell: `touch "${marker}"`, version: VERIFIED_COPILOT });
  const head = (): string => spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, env: gitEnv(home), encoding: "utf8" }).stdout;
  const before = head();
  const env = copilotEnv(t, home, { loggedIn: false });
  writeFileSync(join(env.COPILOT_HOME ?? "", "settings.json"), copilotSettings());
  const version = spawnSync(join(bin, "copilot"), ["--version"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(version.status, 0, version.stderr);
  const login = spawnSync(join(bin, "copilot"), ["login", "--with-token"], { cwd: repo, env, input: `${SYNTHETIC_TOKEN}\n`, encoding: "utf8" });
  assert.equal(login.status, 0, login.stderr);
  assert.ok(existsSync(join(env.COPILOT_HOME ?? "", "config.json")));
  assert.equal(existsSync(join(repo, ".factory-output/fake-record.json")), false);
  assert.equal(existsSync(marker), false, "the shell behaviour ran");
  assert.equal(head(), before, "a commit was made");
});

test("the stand-in copilot exits with its fixture's exitCode unless told otherwise", (t) => {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const failing = installStandIn(t, "copilot", { events: "model-missing" });
  const ran = spawnSync(join(failing, "copilot"), ["-p", "x"], { cwd: repo, env: copilotEnv(t, home), encoding: "utf8" });
  assert.equal(ran.status, 1, ran.stderr);
  const told = installStandIn(t, "copilot", { events: "model-missing", exit: 0 });
  assert.equal(spawnSync(join(told, "copilot"), ["-p", "x"], { cwd: repo, env: copilotEnv(t, home), encoding: "utf8" }).status, 0);
  // A fixture whose result can't be parsed is no success.
  const broken = installStandIn(t, "copilot", {});
  writeFileSync(join(broken, "success.jsonl"), "{\n");
  assert.notEqual(spawnSync(join(broken, "copilot"), ["-p", "x"], { cwd: repo, env: copilotEnv(t, home), encoding: "utf8" }).status, 0);
});
