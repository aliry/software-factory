import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ALLOWED_MODEL, TABLE_ID, tableKey } from "../config/resolve.ts";
import { readBounded } from "../lib/bounded-read.ts";
import { FactoryError } from "../lib/errors.ts";
import type { Layout } from "../lib/paths.ts";
import type { Engine, Readiness } from "./engine.ts";

/** A Copilot id of a factory model's family: Sonnet, Opus or Fable, never Haiku, `auto` or another vendor's (S27). */
export const COPILOT_FAMILY = /^claude-(sonnet|opus|fable)-[a-z0-9.-]+$/;

/** What a Copilot model id may look like: the settings' own table id (`TABLE_ID`). */
export const COPILOT_ID = TABLE_ID;

/** The task prompt of a Copilot worker, which reads its role from a staged file (C8's route (a)). */
export const COPILOT_ROLE_PROMPT =
  "Your role is .factory-input/role.md: read it first; it says how you work. Your brief is .factory-input/brief.md: read it next; it is your task. Then read the repo's CLAUDE.md for its conventions.";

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
