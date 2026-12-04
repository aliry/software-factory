import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { layout } from "../src/lib/paths.ts";
import type { Layout } from "../src/lib/paths.ts";
import {
  claudeAccountIo,
  claudeEngine,
  classify,
  rateLimitInfo,
  readRateLimit,
} from "../src/engines/claude.ts";
import type { ClaudeAccountIo } from "../src/engines/claude.ts";
import { copilotEngine } from "../src/engines/copilot.ts";
import { PASSED_ENV } from "../src/run/env.ts";
import { ADDED_BELOW_RUNNER, installFakeClaude } from "./helpers/fake-claude.ts";
import type { StandInAccount, StandInAuth, StandInClaude } from "./helpers/stand-in-claude.ts";
import { tempDir } from "./helpers/tmp.ts";

/* Spec 5.6.7's shared subscription; S66; 10.1 #21's account; Review Focus 7, 8 and 11. */

const OWNER: StandInAccount = { email: "owner@example.invalid", orgId: "org-owner-0001", token: "sk-ant-oat-owner-secret" };
const OTHER: StandInAccount = { email: "other@example.invalid", orgId: "org-other-0002", token: "sk-ant-oat-other-secret" };
const SECRETS = [OWNER.email, OWNER.orgId, OWNER.token, OTHER.email, OTHER.orgId, OTHER.token].filter((s) => s !== undefined);

type Sides = { owner: StandInAuth; workers: StandInAuth; workersFile?: StandInAccount };
type World = { l: Layout; ownerEnv: NodeJS.ProcessEnv; record: string; ownerDir: string | undefined };

/**
 * A temp HOME with the workers' folder, the stand-in Claude first on `PATH`, and its `auth status`
 * per folder: the coordinator's (a `CLAUDE_CONFIG_DIR` of its own, or the default folder) and the workers'.
 */
function world(t: TestContext, sides: Sides, o: { defaultFolder?: boolean } = {}): World {
  const home = tempDir(t);
  const l = layout({ HOME: home });
  mkdirSync(l.workerClaudeDir, { recursive: true });
  if (sides.workersFile) {
    const { email, orgId } = sides.workersFile;
    writeFileSync(join(l.workerClaudeDir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email, organizationUuid: orgId } }));
  }
  const ownerDir = o.defaultFolder ? undefined : join(tempDir(t), "owner-claude");
  if (ownerDir) mkdirSync(ownerDir);
  const record = join(tempDir(t), "auth-calls.jsonl");
  const b: StandInClaude = {
    accounts: { folders: { [ownerDir ?? "default"]: sides.owner, [l.workerClaudeDir]: sides.workers }, record },
  };
  const bin = installFakeClaude(t, b);
  const ownerEnv: NodeJS.ProcessEnv = {
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    HOME: home,
    OWNER_SESSION_MARKER: "1",
    ...(ownerDir ? { CLAUDE_CONFIG_DIR: ownerDir } : {}),
  };
  return { l, ownerEnv, record, ownerDir };
}

function io(fieldsUnwritable: boolean, apiAuthMethods: readonly string[] = [], capMs?: number): ClaudeAccountIo {
  return {
    authStatus: (env, cap) => claudeAccountIo.authStatus(env, capMs ?? cap),
    fieldsUnwritable,
    apiAuthMethods,
  };
}

/** The verdict at `fieldsUnwritable` false and true; nothing it gives or throws holds an account's field or token. */
function verdicts(t: TestContext, sides: Sides, apiAuthMethods: readonly string[] = [], capMs?: number): [string, string] {
  const share = claudeEngine.sharesCoordinator;
  assert.ok(share !== undefined);
  const out: string[] = [];
  for (const unwritable of [false, true]) {
    const w = world(t, sides);
    let verdict: string;
    try {
      verdict = share(w.l, w.ownerEnv, io(unwritable, apiAuthMethods, capMs));
    } catch (e) {
      const text = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
      for (const s of SECRETS) assert.ok(!text.includes(s), "an error holds the account");
      throw e;
    }
    for (const s of SECRETS) assert.ok(!verdict.includes(s));
    out.push(verdict);
  }
  return [out[0] ?? "", out[1] ?? ""];
}

const signedIn = (a: StandInAccount, more: Partial<StandInAuth> = {}): StandInAuth => ({ account: a, ...more });

test("auto: one account in both folders is shared, whatever fieldsUnwritable says", (t) => {
  assert.deepEqual(verdicts(t, { owner: signedIn(OWNER), workers: signedIn(OWNER) }), ["shared", "shared"]);
});

test("auto: two accounts are separate only with fieldsUnwritable, else shared", (t) => {
  assert.deepEqual(verdicts(t, { owner: signedIn(OWNER), workers: signedIn(OTHER) }), ["shared", "separate"]);
});

test("a workers' folder whose .claude.json names another account still gives shared while the fields are writable", (t) => {
  const sides = { owner: signedIn(OWNER), workers: signedIn(OWNER), workersFile: OTHER };
  assert.deepEqual(verdicts(t, sides), ["shared", "separate"]);
});

test("a coordinator's authMethod in apiAuthMethods is separate whatever the workers' side shows; the shipped empty list gives nothing", (t) => {
  const api = signedIn(OWNER, { authMethod: "api_key" });
  for (const workers of [signedIn(OWNER), signedIn(OTHER), {}]) {
    assert.deepEqual(verdicts(t, { owner: api, workers }, ["api_key"]), ["separate", "separate"]);
    assert.deepEqual(verdicts(t, { owner: api, workers }, []), ["unknown", "unknown"]);
  }
  assert.deepEqual(claudeAccountIo.apiAuthMethods, []);
});

test("a listed none or claude.ai never makes the coordinator's side separate on its own", (t) => {
  assert.deepEqual(verdicts(t, { owner: {}, workers: signedIn(OTHER) }, ["none", "claude.ai"]), ["unknown", "unknown"]);
  assert.deepEqual(verdicts(t, { owner: signedIn(OWNER), workers: signedIn(OWNER) }, ["claude.ai"]), ["shared", "shared"]);
});

test("any other reading of the coordinator's side is unknown, at either fieldsUnwritable", (t) => {
  const cases: [string, StandInAuth][] = [
    ["logged out (none, exit 1)", {}],
    ["no authMethod", signedIn(OWNER, { authMethod: null })],
    ["neither claude.ai nor listed", signedIn(OWNER, { authMethod: "oauth_token" })],
    ["a cloud provider", signedIn(OWNER, { authMethod: "bedrock" })],
    ["a non-zero exit", signedIn(OWNER, { exit: 2 })],
  ];
  for (const [name, owner] of cases) {
    assert.deepEqual(verdicts(t, { owner, workers: signedIn(OTHER) }), ["unknown", "unknown"], name);
  }
});

test("a workers' side that is logged out, exits non-zero or lacks a compared field is unknown", (t) => {
  const cases: [string, StandInAuth][] = [
    ["logged out", {}],
    ["a non-zero exit", signedIn(OTHER, { exit: 3 })],
    ["no orgId", { account: { email: OTHER.email, token: OTHER.token } }],
    ["no email", { account: { orgId: OTHER.orgId } }],
  ];
  for (const [name, workers] of cases) {
    assert.deepEqual(verdicts(t, { owner: signedIn(OWNER), workers }), ["unknown", "unknown"], name);
  }
  const ownerLacks = { owner: { account: { email: OWNER.email } }, workers: signedIn(OWNER) };
  assert.deepEqual(verdicts(t, ownerLacks), ["unknown", "unknown"]);
});

test("a call that runs past its cap is unknown, on either side", (t) => {
  assert.deepEqual(verdicts(t, { owner: { hang: true }, workers: signedIn(OTHER) }, [], 500), ["unknown", "unknown"]);
  assert.deepEqual(verdicts(t, { owner: signedIn(OWNER), workers: { hang: true } }, [], 500), ["unknown", "unknown"]);
  const hung = claudeAccountIo.authStatus(world(t, { owner: { hang: true }, workers: {} }).ownerEnv, 300);
  assert.equal(hung, "timeout");
});

test("the workers' side runs in loginCheckEnv's environment, the coordinator's in the inherited one", (t) => {
  const share = claudeEngine.sharesCoordinator;
  assert.ok(share !== undefined);
  for (const defaultFolder of [false, true]) {
    const w = world(t, { owner: signedIn(OWNER), workers: signedIn(OTHER) }, { defaultFolder });
    assert.equal(share(w.l, w.ownerEnv, io(true)), "separate");
    const calls = readFileSync(w.record, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { folder: string | null; keys: string[] });
    assert.equal(calls.length, 2);
    const [owner, workers] = calls;
    assert.equal(owner?.folder, w.ownerDir ?? null);
    assert.ok(owner?.keys.includes("OWNER_SESSION_MARKER"));
    assert.equal(workers?.folder, w.l.workerClaudeDir);
    const allowed = new Set<string>([...PASSED_ENV, "CLAUDE_CONFIG_DIR"]);
    const added = new Set(ADDED_BELOW_RUNNER);
    for (const key of workers?.keys ?? []) assert.ok(allowed.has(key) || added.has(key), key);
  }
});

test("a coordinator's side that isn't claude.ai makes no call on the workers' side", (t) => {
  const share = claudeEngine.sharesCoordinator;
  assert.ok(share !== undefined);
  const w = world(t, { owner: {}, workers: signedIn(OTHER) });
  assert.equal(share(w.l, w.ownerEnv, io(true)), "unknown");
  assert.equal(readFileSync(w.record, "utf8").trim().split("\n").length, 1);
});

test("only Claude's engine has sharesCoordinator", () => {
  assert.equal(typeof claudeEngine.sharesCoordinator, "function");
  assert.equal(copilotEngine.sharesCoordinator, undefined);
});

// ---------------------------------------------------------------------------------------------
// The strict reading (spec 5.6.7's line and reading; Review Focus 7, the reader's half)

const window = (utilization: unknown, status: unknown = "allowed", resetsAt: unknown = 1796500000): Record<string, unknown> => ({
  status,
  utilization,
  resetsAt,
});

function info(over: Record<string, unknown> = {}, windows: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: "allowed",
    resetsAt: 1796500000,
    rateLimitType: "five_hour",
    utilization: 0.42,
    unifiedWindows: { five_hour: window(0.42), seven_day: window(0.3, "allowed", 1797000000), ...windows },
    ...over,
  };
}

const event = (i: unknown): string => JSON.stringify({ type: "rate_limit_event", rate_limit_info: i, uuid: "u-1", session_id: "s-1" });

test("readRateLimit: a well-formed top-level event gives both windows and the status, those fields alone", () => {
  const reading = readRateLimit(event(info({ token: "sk-x" }, { five_hour: { ...window(0.42), token: "sk-x" } })));
  assert.deepEqual(reading, {
    status: "allowed",
    fiveHour: { utilization: 0.42, resetsAt: 1796500000, status: "allowed" },
    sevenDay: { utilization: 0.3, resetsAt: 1797000000, status: "allowed" },
  });
  assert.ok(!JSON.stringify(reading).includes("sk-x"));
  for (const status of ["allowed_warning", "rejected"]) {
    const r = readRateLimit(event(info({ status }, { seven_day: window(1, status) })));
    assert.ok(r !== undefined && r !== "unknown");
    assert.equal(r.status, status);
    assert.equal(r.sevenDay.status, status);
  }
  assert.deepEqual(readRateLimit(`  ${event(info({}, { five_hour: window(0) }))}  `), {
    status: "allowed",
    fiveHour: { utilization: 0, resetsAt: 1796500000, status: "allowed" },
    sevenDay: { utilization: 0.3, resetsAt: 1797000000, status: "allowed" },
  });
});

test("readRateLimit: a missing window, a utilization outside 0 to 1 or not a number, or an unknown status is unknown", () => {
  const unknowns: [string, Record<string, unknown>][] = [
    ["no five_hour", info({}, { five_hour: undefined })],
    ["no seven_day", info({}, { seven_day: undefined })],
    ["no windows", info({ unifiedWindows: undefined })],
    ["utilization 1.2", info({}, { five_hour: window(1.2) })],
    ["utilization -0.1", info({}, { seven_day: window(-0.1) })],
    ['utilization "0.5"', info({}, { five_hour: window("0.5") })],
    ["no resetsAt", info({}, { seven_day: { status: "allowed", utilization: 0.3 } })],
    ["resetsAt past a Date", info({}, { seven_day: window(0.3, "allowed", 9e12) })],
    ["top-level allowed_soon", info({ status: "allowed_soon" })],
    ["no top-level status", info({ status: undefined })],
    ["a window's allowed_soon", info({}, { seven_day: window(0.3, "allowed_soon") })],
  ];
  for (const [name, i] of unknowns) assert.equal(readRateLimit(event(i)), "unknown", name);
  assert.equal(readRateLimit(JSON.stringify({ type: "rate_limit_event" })), "unknown");
  assert.equal(readRateLimit(JSON.stringify({ type: "rate_limit_event", rate_limit_info: "allowed" })), "unknown");
});

test("readRateLimit: the same JSON anywhere but a top-level event is no reading", () => {
  const json = event(info());
  const lines = [
    JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: json }] } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: json }] } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: json }] }] } }),
    JSON.stringify({ type: "assistant", rate_limit_info: info() }),
    "not json",
    "[1,2]",
    "",
  ];
  for (const line of lines) assert.equal(readRateLimit(line), undefined, line.slice(0, 60));
});

test("rateLimitInfo is a top-level rate_limit_event's rate_limit_info object only", () => {
  const i = info();
  assert.deepEqual(rateLimitInfo({ type: "rate_limit_event", rate_limit_info: i }), i);
  assert.equal(rateLimitInfo({ type: "rate_limit_event", rate_limit_info: [i] }), undefined);
  assert.equal(rateLimitInfo({ type: "user", rate_limit_info: i }), undefined);
});

test("classify's rejected test stays as loose as 0.4.0's: a top-level status alone", () => {
  const rejected = JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1796500000 } });
  const result = JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: "stopped" });
  const out = classify(1, [rejected, result], "", new Date("2026-12-04T10:00:00Z"));
  assert.equal(out.state, "stopped-limit");
  assert.equal(readRateLimit(rejected), "unknown");
});

test("the stand-in's run gives one reading from its top-level event, none from the tool result holding the same JSON", (t) => {
  const i = info({}, { five_hour: window(0.84) });
  const b: StandInClaude = { rateLimit: { info: i, toolResult: true } };
  const bin = installFakeClaude(t, b);
  const cwd = tempDir(t);
  const r = spawnSync(join(bin, "claude"), ["-p", "--model", "sonnet", "--output-format", "stream-json", "--verbose", "hi"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n").filter((line) => line !== "");
  const readings = lines.map((line) => readRateLimit(line)).filter((x) => x !== undefined);
  assert.equal(readings.length, 1);
  assert.deepEqual(readings[0], readRateLimit(event(i)));
  assert.ok(lines.some((line) => line.includes('"tool_result"') && line.includes("rate_limit_event")));
});

test("the stand-in's silent reading run prints nothing and never answers", (t) => {
  const b: StandInClaude = { silent: true };
  const bin = installFakeClaude(t, b);
  const r = spawnSync(join(bin, "claude"), ["-p", "--model", "sonnet", "Reply with the single word OK."], {
    cwd: tempDir(t),
    encoding: "utf8",
    timeout: 500,
    killSignal: "SIGKILL",
  });
  assert.equal(r.signal, "SIGKILL");
  assert.equal(r.stdout, "");
});
