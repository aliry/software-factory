import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ALLOWED_MODEL, TABLE_ID, tableKey } from "../config/resolve.ts";
import { readBounded } from "../lib/bounded-read.ts";
import { FactoryError } from "../lib/errors.ts";
import { realpathLoose } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { passedEnv } from "../run/env.ts";
import type { Engine, EngineRun, LoginStep, Readiness, StagedFile } from "./engine.ts";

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
 * a worker's environment. The env route (`COPILOT_GITHUB_TOKEN`) is not built.
 */
export const LOGIN_ROUTE = "stored";

/**
 * How a Copilot worker gets its role (R108, verified C8): route (a), `--no-custom-instructions`
 * with `COPILOT_ROLE_PROMPT`, which names the staged role file. Route (b), the role as personal
 * instructions, lost to a clone's own `AGENTS.md`, and is not built.
 */
export const PROMPT_ROUTE = "no-custom-instructions";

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
 * URL allowed but the four denied commands (verified C14), and `--stream off` (verified C6).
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
    join(r.runTmp, COPILOT_USAGE_FILE),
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

/** The files staged in a Copilot run's home before it starts: its settings (route (a) stages no instructions file). */
export function copilotStage(r: EngineRun, _prompt: string): StagedFile[] {
  return [{ path: join(runHomes(r.runTmp).COPILOT_HOME, "settings.json"), readOnly: true, text: copilotSettings() }];
}

/** The environment of a Copilot check (S28): `PASSED_ENV` from `env` and the controls; the caller adds the home and cache. */
export function copilotCheckEnv(_l: Layout, env: NodeJS.ProcessEnv): Record<string, string> {
  return { ...passedEnv(env), ...CONTROLS };
}

/**
 * The stored route's login step (verified C3): `copilot login --with-token` in the run's own home,
 * the token on stdin and nowhere else; `env` is the worker's. No token file usable throws
 * `engine-logged-out` (65) with the reader's `why`, never the file's text.
 */
export function copilotLoginStep(r: EngineRun, l: Layout, env: NodeJS.ProcessEnv): LoginStep {
  const read = readCopilotToken(l);
  if (!("token" in read)) throw new FactoryError("engine-logged-out", read.why, 65);
  return {
    argv: ["copilot", "login", "--with-token"],
    env: { ...copilotCheckEnv(l, env), ...runHomes(r.runTmp), TMPDIR: realpathLoose(r.runTmp) },
    stdin: `${read.token}\n`,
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

/**
 * Whether Copilot workers could start: `no-program` unless an absolute entry of the workers'
 * `PATH` holds an executable `copilot`, then the token file's state (`readCopilotToken`). It
 * spawns nothing.
 */
export function copilotReady(l: Layout, workerEnv: NodeJS.ProcessEnv): Readiness {
  const dirs = (workerEnv.PATH ?? "").split(":").filter((dir) => isAbsolute(dir));
  if (!dirs.some((dir) => runnable(join(dir, "copilot")))) {
    return { state: "no-program", why: "no executable copilot on the workers' PATH" };
  }
  const token = readCopilotToken(l);
  if ("token" in token) return { state: "ok", why: "" };
  return token;
}

/** The family (`sonnet`, `opus` or `fable`) of a factory model name, by alias or full name. */
function familyOf(model: string): string | undefined {
  const m = ALLOWED_MODEL.exec(model);
  return m ? (m[2] ?? m[1]) : undefined;
}

/** The Copilot CLI version the owner's probes ran on (verified C1, `docs/verified-cli.md`). */
export const VERIFIED_COPILOT = "1.0.117";

/** What every member that needs the probes does until they are answered (R96). */
function unbuilt(): never {
  throw new FactoryError("engine-unbuilt", "Copilot runs wait for the probes (spec 10.6)", 65);
}

/**
 * GitHub Copilot CLI as an engine, by R96: the members that need no probe. The others throw
 * `engine-unbuilt` (exit 65), so a Copilot run is refused before anything is made.
 */
export const copilotEngine: Engine = {
  name: "copilot",
  command: "copilot",
  title: "GitHub Copilot CLI",
  verifiedVersion: VERIFIED_COPILOT,
  execPatterns: ["/copilot$"],
  modelTable: true,
  modelId: (c, model) => {
    const line = c.values.get(tableKey("copilot", model));
    return line?.source === "profile" ? line.value : undefined;
  },
  floorHolds: (model, id) => {
    const family = familyOf(model);
    return family !== undefined && COPILOT_FAMILY.exec(id)?.[1] === family;
  },
  effortsFor: () => undefined,
  args: unbuilt,
  stage: unbuilt,
  controlEnv: unbuilt,
  secretEnv: [],
  sandbox: unbuilt,
  ownerPrivate: (home) => [
    join(home, ".copilot"),
    join(home, "Library/Caches/copilot"),
    join(home, ".config/github-copilot"),
    join(home, ".agents"),
  ],
  workersFolder: () => undefined,
  checkEnv: unbuilt,
  setupLines: () => [],
  ready: copilotReady,
  scrub: unbuilt,
  classify: unbuilt,
};
