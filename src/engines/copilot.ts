import { accessSync, constants, lstatSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ALLOWED_MODEL, EFFORTS, TABLE_ID, tableKey } from "../config/resolve.ts";
import type { Effort } from "../config/resolve.ts";
import { readBounded } from "../lib/bounded-read.ts";
import { FactoryError } from "../lib/errors.ts";
import { realpathLoose } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { passedEnv } from "../run/env.ts";
import { countOf, finiteNumber, isObject, parseLine, SESSION_ID } from "./claude.ts";
import type { Json } from "./claude.ts";
import type { BudgetUnit, Engine, EngineRun, EngineSandbox, LoginStep, Meter, Outcome, Readiness, StagedFile } from "./engine.ts";
import { parseReset } from "./reset.ts";

/** A Copilot id of a factory model's family: Sonnet, Opus or Fable, never Haiku, `auto` or another vendor's (S27). */
export const COPILOT_FAMILY = /^claude-(sonnet|opus|fable)-[a-z0-9.-]+$/;

/** What a Copilot model id may look like: the settings' own table id (`TABLE_ID`). */
export const COPILOT_ID = TABLE_ID;

/** The task prompt of a Copilot worker, which reads its role from a staged file (C8's route (a)). */
export const COPILOT_ROLE_PROMPT =
  "Your role is .factory-input/role.md: read it first; it says how you work. Your brief is .factory-input/brief.md: read it next; it is your task. Then read the repo's CLAUDE.md for its conventions.";

/**
 * How a Copilot worker logs in (R108, verified C3): `stored`, a per-run `copilot login --with-token`
 * (the token on stdin) that leaves the token in the run home's `config.json`; no token is ever in
 * a worker's environment. The env route (`COPILOT_GITHUB_TOKEN`) is not built: changing the route
 * means rebuilding `copilotArgs`, `copilotControlEnv`, `copilotStage` and their tests, not editing
 * this constant.
 */
export const LOGIN_ROUTE: "stored" | "env" = "stored";

/**
 * How a Copilot worker gets its role (R108, verified C8): route (a), `--no-custom-instructions`
 * with `COPILOT_ROLE_PROMPT`, which names the staged role file. Route (b), the role as personal
 * instructions, lost to a clone's own `AGENTS.md`, and is not built: changing the route means
 * rebuilding `copilotArgs`, `copilotControlEnv`, `copilotStage` and their tests, not editing this
 * constant.
 */
export const PROMPT_ROUTE: "no-custom-instructions" | "instructions-file" = "no-custom-instructions";

/** The variables of a Copilot worker's environment that hold a secret: none on the stored route. */
export const COPILOT_SECRET_ENV: readonly string[] = [];

/** Copilot's usage file, a name in the run temp (`--usage-output-file`, verified C7). */
export const COPILOT_USAGE_FILE = "copilot-usage.json";

/** A Copilot run's own `COPILOT_HOME`, in its run temp. */
export function copilotHome(runTmp: string): string {
  return join(runTmp, "copilot-home");
}

/** A Copilot run's own `COPILOT_CACHE_HOME`, in its run temp. */
export function copilotCache(runTmp: string): string {
  return join(runTmp, "copilot-cache");
}

/**
 * A Copilot worker's argv after the program, each its own entry (spec 5.7, S25): the model and
 * effort always named (the seat's default model isn't Claude, verified C5), every tool, path and
 * URL allowed but four denied commands, and `--stream off` (verified C6). Of the denies only
 * `shell(git push)` was exercised (C14); the other three are defence in depth behind the
 * profile's own denies (S25). The usage file is in the realpathed run temp, as the homes are.
 */
export function copilotArgs(r: EngineRun): string[] {
  return [
    "-p",
    COPILOT_ROLE_PROMPT,
    "--model",
    r.modelId,
    "--reasoning-effort",
    r.effort,
    "--output-format",
    "json",
    "--allow-all-tools",
    "--allow-all-paths",
    "--allow-all-urls",
    "--deny-tool",
    "shell(git push)",
    "--deny-tool",
    "shell(git credential)",
    "--deny-tool",
    "shell(gh)",
    "--deny-tool",
    "shell(security)",
    "--disable-builtin-mcps",
    "--no-ask-user",
    "--no-auto-update",
    "--sync-session=off",
    "--session-id",
    r.sessionId,
    "--usage-output-file",
    join(realpathLoose(r.runTmp), COPILOT_USAGE_FILE),
    "--no-custom-instructions",
    "--stream",
    "off",
  ];
}

/** The controls every Copilot process gets, the version check and the login step's included (spec 5.7). */
const CONTROLS = {
  COPILOT_AUTO_UPDATE: "false",
  COPILOT_DISABLE_LOGIN_SHELL_ENV: "1",
  COPILOT_PLUGIN_DIR_ONLY: "true",
} as const;

/** A run's own Copilot home and cache, in its realpathed run temp. */
function runHomes(runTmp: string): { COPILOT_HOME: string; COPILOT_CACHE_HOME: string } {
  const tmp = realpathLoose(runTmp);
  return { COPILOT_HOME: copilotHome(tmp), COPILOT_CACHE_HOME: copilotCache(tmp) };
}

/** A Copilot worker's controls (spec 5.7): its own home and cache, no auto-update, no login shell, no plugins but its own. No token (`LOGIN_ROUTE`). */
export function copilotControlEnv(r: EngineRun, _l: Layout): Record<string, string> {
  return { ...runHomes(r.runTmp), ...CONTROLS };
}

/**
 * The settings staged read-only in a run's home (spec 5.7): the keys a repository can't override
 * (verified C9) and `includeCoAuthoredBy`, which it can; `storeTokenPlaintext`, so the stored
 * login (C3) writes the run home's `config.json`, not the owner's Keychain.
 */
export function copilotSettings(): string {
  const settings = {
    remoteExport: false,
    continueOnAutoMode: false,
    autoUpdate: false,
    memory: false,
    ide: { autoConnect: false },
    includeCoAuthoredBy: false,
    storeTokenPlaintext: true,
  };
  return `${JSON.stringify(settings, null, 2)}\n`;
}

/**
 * Whether the files staged in a Copilot run's home are read-only to the worker (spec 5.7, C15).
 * NOT VERIFIED that Copilot leaves `settings.json` unchanged through a whole run: the gate's runs
 * under the probe profile (C2 d, C3, C9, C11) succeeded with it and the home's own node read-only,
 * but C15's own output was not handed over. The owner's trial (T22) must confirm a Copilot run
 * still works with read-only staging; if it doesn't, flip this to `false` (`settings.json` then
 * stays writable, and a worker could change its own run's settings, spec 5.7). The home's own
 * node stays read-only either way.
 */
export const COPILOT_READ_ONLY_STAGING: boolean = true;

/** The files staged in a Copilot run's home before it starts: its settings (route (a) stages no instructions file). */
export function copilotStage(r: EngineRun, _prompt: string): StagedFile[] {
  return [{ path: join(runHomes(r.runTmp).COPILOT_HOME, "settings.json"), readOnly: COPILOT_READ_ONLY_STAGING, text: copilotSettings() }];
}

/**
 * What a Copilot worker's profile adds to every worker's (spec 9.2, S24, S29): nothing writable
 * beyond the clone and the run temp, nothing allowed back, `~/Library/Keychains` denied read and
 * write, and the run temp's and its home's own nodes and its read-only staged files write-denied.
 *
 * - The Keychains deny is meant to be the one thing between a Copilot worker and the owner's
 *   `copilot-cli` Keychain item: neither the worker's own `copilot` nor `/usr/bin/security` should
 *   read or rewrite it. What is known: a fresh home does not consult the owner's stored login
 *   (C2 c); C2 does not exercise the Keychains deny (C2 d starts from a fresh home and cannot
 *   fail); the stop rule's positive control is the owner-run probe C17
 *   (`test/probes/copilot-probes.ts c17`), which passed once (2026-12-01, the owner's Mac,
 *   Copilot CLI 1.0.117: one run; re-run it after a Copilot upgrade). The
 *   per-run login stores the token in the run home's `config.json` (`storeTokenPlaintext`, C3).
 * - The run temp's node and the home's node (literals, so files inside them stay writable:
 *   Copilot writes `config.json`, its sessions and logs in its home) can't be renamed or removed,
 *   so neither can be moved aside and replaced by one holding other settings. The staged
 *   `settings.json` can't be written, removed or renamed onto (`COPILOT_READ_ONLY_STAGING`).
 *   Everything else in the home is the worker's own run's: the home is per run, and once the
 *   reap's proof is in, the whole run temp is emptied (`scrub`, `readRunTemp`, S24), kept run or
 *   not; a run without the proof keeps it until `factory-run --close` scrubs it.
 * - Nothing of Claude's is open: not the workers' Claude folder, Claude's Keychain write or its
 *   version locks; every engine's `ownerPrivate` (S26) comes from `profileRules`.
 *
 * The network is not limited: the gate (C11) saw a `github.com` load balancer and `20.29.134.17`,
 * which are observed hosts for the manifest (T18), not an allow-list.
 */
export function copilotSandbox(r: EngineRun, l: Layout): EngineSandbox {
  const staged = copilotStage(r, "").filter((file) => file.readOnly);
  return {
    writable: [],
    allowBack: [],
    readOnly: { literals: [r.runTmp, copilotHome(r.runTmp), ...staged.map((file) => file.path)], subpaths: [], except: [] },
    denied: [join(l.home, "Library/Keychains")],
  };
}

/**
 * Patterns of Copilot's real paths, exec-denied to every other engine's workers (S29). `/copilot$`
 * covers the Homebrew cask (verified C11): the link `/opt/homebrew/bin/copilot` and the binary it
 * resolves to, `/opt/homebrew/Caskroom/copilot-cli/<version>/copilot`. An npm install was NOT
 * seen: its `copilot` would resolve to a loader script in the `@github/copilot` package, which the
 * second pattern covers by folder, whatever the script's name. Either is matched only when run as
 * a program: `node <script>`, or a copy under another name, still runs (the README's limit).
 */
export const COPILOT_EXEC_PATTERNS: readonly string[] = ["/copilot$", "/node_modules/@github/copilot/[^/]+$"];

/**
 * The environment of a Copilot check (S28): `PASSED_ENV` from `env`, the controls, and `HOME`,
 * `TMPDIR`, Copilot's home and cache and the XDG folders all inside `scratch`, a fresh folder of
 * the check's own, so a check never reads or writes the owner's home (`~/.copilot`, `~/.agents`,
 * `~/.config`) nor leaves a file in a shared temp folder. `PATH` keeps its absolute entries only,
 * so no name the check looks up resolves in its cwd. The caller makes `HOME` and `TMPDIR` (mode
 * 0700). `scratch` must be absolute, else it throws `internal-error`.
 */
export function copilotCheckEnv(_l: Layout, env: NodeJS.ProcessEnv, scratch: string): Record<string, string> {
  if (!isAbsolute(scratch)) throw new FactoryError("internal-error", "a Copilot check needs an absolute scratch folder");
  const passed = passedEnv(env);
  if (passed.PATH !== undefined) passed.PATH = passed.PATH.split(":").filter((entry) => isAbsolute(entry)).join(":");
  return {
    ...passed,
    ...CONTROLS,
    HOME: join(scratch, "home-root"),
    TMPDIR: join(scratch, "tmp"),
    COPILOT_HOME: join(scratch, "home"),
    COPILOT_CACHE_HOME: join(scratch, "cache"),
    XDG_CONFIG_HOME: join(scratch, "xdg/config"),
    XDG_CACHE_HOME: join(scratch, "xdg/cache"),
    XDG_STATE_HOME: join(scratch, "xdg/state"),
    XDG_DATA_HOME: join(scratch, "xdg/data"),
  };
}

/**
 * The version `copilot --version` printed, in the one form recorded for GitHub's Copilot CLI
 * (verified C1: `GitHub Copilot CLI <x.y.z>.`, a line of its own); undefined for anything else,
 * such as another program named `copilot`.
 */
export function copilotVersion(stdout: string): string | undefined {
  return /^GitHub Copilot CLI (\d+\.\d+\.\d+)\.\r?$/m.exec(stdout)?.[1];
}

/** The owner's GitHub token variables, which a login step's environment never carries. */
const OWNER_TOKEN_ENV: readonly string[] = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];

/** The largest staged `settings.json` the login step reads back, in bytes. */
const SETTINGS_MAX_BYTES = 4096;

/**
 * The stored route's login step (verified C3): `<copilot> login --with-token` in the run's own
 * home, the token on stdin and nowhere else. `env` is the worker's (`workerSpawnEnv`): the step
 * gets it, less the owner's token variables, with the controls, the run's homes and its own
 * `TMPDIR` in the home (made here, mode 0700). It runs in the home, never the clone. It can write
 * the run temp, but not the clone: it runs under a profile of its own, the worker's less the clone
 * (`sandboxFor`'s `login` use); the run temp is emptied after the run (`scrub`). In order, it
 * throws: `engine-logged-out` (65) with no token file usable, with the reader's `why`, never the
 * file's text; `engine-missing` (65) with no executable `copilot` in an absolute entry of `env`'s
 * `PATH` (the program goes by that path, so the sandbox's view of
 * `PATH` can't swap it); and `engine-login-failed` (1) when the home's `settings.json` isn't a
 * regular file (not a link) holding exactly `copilotSettings()`: without `storeTokenPlaintext`
 * the real login would write the owner's Keychain.
 */
export function copilotLoginStep(r: EngineRun, l: Layout, env: NodeJS.ProcessEnv): LoginStep {
  const read = readCopilotToken(l);
  if (!("token" in read)) throw new FactoryError("engine-logged-out", read.why, 65);
  const program = copilotProgram(env);
  if (program === undefined) throw new FactoryError("engine-missing", "no executable copilot on the workers' PATH", 65);
  const homes = runHomes(r.runTmp);
  const settings = join(homes.COPILOT_HOME, "settings.json");
  const staged = readBounded(settings, SETTINGS_MAX_BYTES);
  if (!("text" in staged) || staged.text !== copilotSettings()) {
    throw new FactoryError("engine-login-failed", `the run's ${settings} is not the staged settings`, 1);
  }
  const tmp = join(homes.COPILOT_HOME, "tmp");
  try {
    if (!lstatSync(tmp, { throwIfNoEntry: false })?.isDirectory()) mkdirSync(tmp, { mode: 0o700 });
  } catch (e) {
    throw new FactoryError("engine-login-failed", `can't make ${tmp}: ${(e as NodeJS.ErrnoException).code ?? String(e)}`, 1);
  }
  const passed: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !OWNER_TOKEN_ENV.includes(key)) passed[key] = value;
  }
  return {
    argv: [program, "login", "--with-token"],
    env: { ...passed, ...CONTROLS, ...homes, TMPDIR: tmp },
    stdin: `${read.token}\n`,
    cwd: homes.COPILOT_HOME,
  };
}

/** The largest token file read, in bytes. */
const TOKEN_MAX_BYTES = 4096;

/** A fine-grained personal access token's form. */
const FINE_GRAINED = /^github_pat_[A-Za-z0-9_]+$/;

/** The workers' Copilot token, a file of the owner's in the factory's config folder. */
export function copilotTokenFile(l: Layout): string {
  return join(l.configRoot, "copilot/token");
}

/**
 * The workers' Copilot token (R111), or why there is none usable: a missing file is `missing`;
 * a link, anything but a regular file of the owner's with no group or other bit, a file larger
 * than 4 KiB, or one that isn't one line holding a fine-grained token is `unusable`. One trailing
 * `\n` or `\r\n` is dropped first. A `why` never holds any of the file's text. `getuid` is the
 * reader's own uid (a test fakes it).
 */
export function readCopilotToken(
  l: Layout,
  getuid: () => number | undefined = () => process.getuid?.(),
): { token: string } | { state: "missing" | "unusable"; why: string } {
  const file = copilotTokenFile(l);
  const unusable = (why: string): { state: "unusable"; why: string } => ({ state: "unusable", why });
  const read = readBounded(file, TOKEN_MAX_BYTES, (st) => {
    if (st.uid !== getuid()) return "the token file is not yours";
    const mode = st.mode & 0o777;
    if ((mode & 0o077) !== 0) return `the token file can be read by others (mode 0${mode.toString(8).padStart(3, "0")}): chmod 600 it`;
    return undefined;
  });
  if (!("text" in read)) {
    switch (read.why) {
      case "missing":
        return { state: "missing", why: `no token file at ${file}` };
      case "link":
        return unusable("the token file is a link");
      case "not-regular":
        return unusable("the token file is not a regular file");
      case "refused":
        return unusable(read.refusal);
      case "unreadable":
        return unusable(`the token file can't be read (${read.errno})`);
      case "too-large":
        return unusable("the token file is larger than 4 KiB");
    }
  }
  const token = read.text.replace(/\r?\n$/, "");
  if (token === "") return unusable("the token file is empty");
  if (/[\r\n]/.test(token)) return unusable("the token file has more than one line");
  if (!FINE_GRAINED.test(token)) return unusable("the token file doesn't hold a fine-grained token (github_pat_…)");
  return { token };
}

/** True when `path`, once links are followed, is a regular file this process may run. */
function runnable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The first absolute entry of `env`'s `PATH` whose `copilot` is an executable file, by that path; else undefined. */
export function copilotProgram(env: NodeJS.ProcessEnv): string | undefined {
  const dirs = (env.PATH ?? "").split(":").filter((dir) => isAbsolute(dir));
  return dirs.map((dir) => join(dir, "copilot")).find((path) => runnable(path));
}

/**
 * Whether Copilot workers could start: `no-program` unless an absolute entry of the workers'
 * `PATH` holds an executable `copilot` (`copilotProgram`), then the token file's state
 * (`readCopilotToken`). It spawns nothing.
 */
export function copilotReady(l: Layout, workerEnv: NodeJS.ProcessEnv): Readiness {
  if (copilotProgram(workerEnv) === undefined) {
    return { state: "no-program", why: "no executable copilot on the workers' PATH" };
  }
  const token = readCopilotToken(l);
  if ("token" in token) return { state: "ok", why: "" };
  return token;
}

/**
 * The `check copilot-login:` line (S28) and what goes under it: nothing when no `copilot` is on the
 * workers' `PATH` (`copilotReady`'s `no-program`), the reader's `why` when the token file is
 * unusable (never its text), and, unless ok, where the owner's steps are.
 */
export function copilotSetupLines(l: Layout, _env: NodeJS.ProcessEnv, workerEnv: NodeJS.ProcessEnv): string[] {
  const ready = copilotReady(l, workerEnv);
  if (ready.state === "no-program") return [];
  const out = [`check copilot-login: ${ready.state}`];
  if (ready.state === "unusable") out.push(`  ${ready.why}`);
  if (ready.state !== "ok") out.push(`  only roles set to copilot need it: see the README's "The workers' login"`);
  return out;
}

/**
 * The factory efforts each Copilot id was seen to take (C5): `claude-sonnet-5.5` all five (the
 * gate), `claude-opus-5.5` all five (the controller, 2026-11-30). Each effort was taken (exit 0), and
 * the effort used is named at `session.start.data.reasoningEffort`; C5 records no comparison of
 * that value with the one sent. An id with no list here passes with `note effort-unverified`.
 */
export const COPILOT_EFFORTS: ReadonlyMap<string, readonly Effort[]> = new Map<string, readonly Effort[]>([
  ["claude-sonnet-5.5", EFFORTS],
  ["claude-opus-5.5", EFFORTS],
]);

/**
 * A Copilot limit's words: spec 10.1's, from `copilot help`. NOT VERIFIED (C16): no limit was
 * seen, so its event, exit and reset form are guesses. A `-p` run that waits on a limit instead
 * ends `stopped` with reason `timeout`, the documented fallback (`runs.md`).
 */
export const COPILOT_LIMIT_PATTERNS: readonly RegExp[] = [/You['’]ve (hit|reached) (the|your) [^.]*rate limit/, /Plan: 100% used/];

/** C2 (d): a start with no login at all says this on stderr. */
const NOT_LOGGED_IN = /^Error: No authentication information found\./m;

/** C5: an id the seat doesn't offer, in `session.error`'s message (the pilot's words). */
const MODEL_UNAVAILABLE = /Model "[^"]*" is not available\./;

/** A refused effort. NOT VERIFIED: C5 saw every effort taken, so these words are a guess. */
const EFFORT_REFUSED = /\beffort\b[^.]*\bnot (supported|available|valid)\b|\bunsupported (reasoning )?effort\b/i;

/** C2 (b): how a refused token's events end, with no assistant message. */
const REFUSED_TOKEN_ENDING = ["session.info", "session.error", "assistant.idle", "result"];

function sessionIdOf(v: unknown): string | undefined {
  return typeof v === "string" && SESSION_ID.test(v) ? v : undefined;
}

/** The usage file's object (C7), from its text; none of a missing file or one that isn't an object. */
function usageFileOf(text: string | undefined): Json | undefined {
  if (text === undefined) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  return isObject(v) ? v : undefined;
}

/** The usage file's `totalPremiumRequestCost` (C7), as a count. */
function premiumOf(v: Json): number | undefined {
  return countOf(v.totalPremiumRequestCost);
}

/** `usage` and `otherModels` from the usage file's text (C7); nothing of a file that isn't C7's object. */
function copilotUsage(text: string | undefined, modelId: string): Pick<Outcome, "usage" | "otherModels"> {
  const v = usageFileOf(text);
  if (v === undefined) return {};
  const out: Pick<Outcome, "usage" | "otherModels"> = {};
  const premium = premiumOf(v);
  if (premium !== undefined) out.usage = { "premium-requests": premium };
  if (isObject(v.modelMetrics)) {
    const others = Object.keys(v.modelMetrics).filter((id) => id !== modelId && COPILOT_ID.test(id)).sort();
    if (others.length > 0) out.otherModels = others;
  }
  return out;
}

/**
 * Copilot's meter: C21's meter FAILed (no per-call figure reaches the log while the run runs; the
 * usage file holds the totals only at the end), so it counts nothing.
 */
export function copilotMeter(): Meter {
  return { line: () => undefined, total: () => ({}) };
}

/** The usage file's `tokenDetails.<kind>.tokenCount` (C7). */
const TOKEN_KINDS = ["input", "cache_read", "cache_write", "output"] as const;

/**
 * Copilot's own account of a run: its usage file (C7), `tokenDetails`' four counts summed and
 * `totalPremiumRequestCost`; empty of what the file doesn't hold as a count.
 */
export function copilotFinalAccount(o: { usage?: string }): Partial<Record<BudgetUnit, number>> {
  const v = usageFileOf(o.usage);
  if (v === undefined) return {};
  const out: Partial<Record<BudgetUnit, number>> = {};
  const details = v.tokenDetails;
  const counts = TOKEN_KINDS.map((k) => {
    const kind = isObject(details) ? details[k] : undefined;
    return isObject(kind) ? countOf(kind.tokenCount) : undefined;
  }).filter((n) => n !== undefined);
  if (counts.length > 0) out.tokens = counts.reduce((a, n) => a + n, 0);
  const premium = premiumOf(v);
  if (premium !== undefined) out["premium-requests"] = premium;
  return out;
}

/**
 * A Copilot run's outcome (spec 5.7), from its exit code, its JSON events (C6), its stderr and its
 * usage file (C7). A run is done when it exits 0 and its last `result` says `exitCode` 0 with no
 * `session.error`, whatever its stderr says. A failure is: `nested-sandbox` (stderr's
 * `sandbox_apply` with no Copilot event at all); not logged in (C2: a non-zero exit with no
 * assistant message and stderr's `Error: No authentication…`, or a refused token's events); a limit (C16, unverified); a model the seat
 * lacks (C5); a refused effort (unverified); else `killed` or `exit-<n>`, as Claude's. No
 * `result` is `no-result`. The session id is the `result`'s (or `session.start`'s), the turns are
 * the `assistant.turn_end` events counted (C6 saw no turns field), and a cost is never given:
 * Copilot bills in premium requests. A line that doesn't parse is skipped; nothing throws.
 */
export function classifyCopilot(o: Parameters<Engine["classify"]>[0]): Outcome {
  const types: string[] = [];
  const errors: string[] = [];
  let start: Json | undefined;
  let result: Json | undefined;
  let turns = 0;
  let messages = 0;
  for (const line of o.log) {
    const e = parseLine(line.trim());
    if (e === undefined || typeof e.type !== "string") continue;
    types.push(e.type);
    const data = isObject(e.data) ? e.data : {};
    if (e.type === "session.start") start ??= data;
    else if (e.type === "result") result = e;
    else if (e.type === "assistant.turn_end") turns += 1;
    else if (e.type === "assistant.message") messages += 1;
    else if (e.type === "session.error" && typeof data.message === "string") errors.push(data.message);
  }
  const details: Pick<Outcome, "sessionId" | "numTurns" | "usage" | "otherModels"> = copilotUsage(o.usage, o.modelId);
  const sessionId = sessionIdOf(result?.sessionId) ?? sessionIdOf(start?.sessionId);
  if (sessionId !== undefined) details.sessionId = sessionId;
  if (turns > 0) details.numTurns = turns;
  const failed = (reason: string): Outcome => ({ state: "failed", reason, ...details });

  const exitCode = finiteNumber(result?.exitCode);
  if (result && o.exit === 0 && (exitCode === undefined || exitCode === 0) && errors.length === 0) {
    return { state: "done", reason: "success", ...details };
  }
  // stderr also carries the worker's tools' output, which a repo controls: its words are read only
  // where Copilot never ran (`sandbox-exec` failed first) or in C2 (d)'s shape.
  if (types.length === 0 && o.stderr.includes("sandbox_apply")) return { state: "failed", reason: "nested-sandbox" };
  if (o.exit !== 0 && messages === 0 && NOT_LOGGED_IN.test(o.stderr)) return failed("not-logged-in");
  if (!result) return failed("no-result");
  const limit = errors.find((text) => COPILOT_LIMIT_PATTERNS.some((p) => p.test(text)));
  if (limit !== undefined) {
    const resetsAt = parseReset(limit.trim(), o.now);
    return { state: "stopped-limit", reason: "usage-limit", ...(resetsAt ? { resetsAt } : {}), ...details };
  }
  if (errors.some((m) => MODEL_UNAVAILABLE.test(m))) return failed("model-unavailable");
  if (errors.some((m) => EFFORT_REFUSED.test(m))) return failed("effort-unsupported");
  const ending = types.slice(-REFUSED_TOKEN_ENDING.length);
  if (messages === 0 && ending.join(" ") === REFUSED_TOKEN_ENDING.join(" ")) return failed("not-logged-in");
  if (o.exit === null) return failed("killed");
  if (o.exit !== 0) return failed(`exit-${o.exit}`);
  return failed(exitCode !== undefined && Number.isInteger(exitCode) && exitCode > 0 ? `exit-${exitCode}` : "session-error");
}

/** The family (`sonnet`, `opus` or `fable`) of a factory model name, by alias or full name. */
function familyOf(model: string): string | undefined {
  const m = ALLOWED_MODEL.exec(model);
  return m ? (m[2] ?? m[1]) : undefined;
}

/** The Copilot CLI version the owner's probes ran on (verified C1, `docs/verified-cli.md`). */
export const VERIFIED_COPILOT = "1.0.117";

/**
 * GitHub Copilot CLI as an engine (spec 5.7, the gate's routes): its argv, controls, staged
 * settings, sandbox, per-run login (`beforeWorker`), the run temp's scrub (its home and cache
 * named first; the runner empties the whole run temp), its usage file and its outcome.
 */
export const copilotEngine: Engine = {
  name: "copilot",
  command: "copilot",
  program: copilotProgram,
  title: "GitHub Copilot CLI",
  verifiedVersion: VERIFIED_COPILOT,
  execPatterns: COPILOT_EXEC_PATTERNS,
  modelTable: true,
  modelId: (c, model) => {
    const line = c.values.get(tableKey("copilot", model));
    return line?.source === "profile" ? line.value : undefined;
  },
  floorHolds: (model, id) => {
    const family = familyOf(model);
    return family !== undefined && COPILOT_FAMILY.exec(id)?.[1] === family;
  },
  effortsFor: (id) => COPILOT_EFFORTS.get(id),
  args: copilotArgs,
  stage: copilotStage,
  controlEnv: copilotControlEnv,
  secretEnv: COPILOT_SECRET_ENV,
  sandbox: copilotSandbox,
  ownerPrivate: (home) => [
    join(home, ".copilot"),
    join(home, "Library/Caches/copilot"),
    join(home, ".config/github-copilot"),
    join(home, ".agents"),
  ],
  workersFolder: () => undefined,
  checkEnv: copilotCheckEnv,
  setupLines: copilotSetupLines,
  ready: copilotReady,
  beforeWorker: copilotLoginStep,
  scrub: (r) => [copilotHome(r.runTmp), copilotCache(r.runTmp)],
  usageFile: COPILOT_USAGE_FILE,
  // C21 (2026-12-03, docs/verified-cli.md): silence PASS; meter (units: none) FAIL.
  stallMeaningful: true,
  // C22 (2026-12-03): steering FAIL, no input flag or format.
  steerable: false,
  metered: [],
  meter: copilotMeter,
  finalAccount: copilotFinalAccount,
  classify: classifyCopilot,
};
