/*
 * The stand-in `copilot`'s own output (see `stand-in-impl.ts`), in the shapes the owner's probes
 * recorded (`docs/verified-cli.md`, Copilot C1-C7): `--version`, `login --with-token`, and a `-p`
 * run's JSON events on stdout and its usage file, from the fixtures `installStandIn` copied beside
 * it. It imports nothing at run time (the type import is erased). `--version` and the login are
 * subcommands, doing none of the shared work; a `-p` run does it, and exits with its fixture's
 * `exitCode` unless the behaviour's `exit` says otherwise.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CliOutput, CopilotBehavior, LoginRecord } from "./stand-in.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** What a start with no login at all prints on stderr (verified C2 (d)), with exit 1. */
export const NOT_LOGGED_IN_STDERR = [
  "Error: No authentication information found.",
  "Copilot can be authenticated with GitHub using an OAuth Token or a Fine-Grained Personal Access Token.",
  "To authenticate, you can use any of the following methods:",
  "  • Start 'copilot' and run the '/login' command",
  "  • Set the COPILOT_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN environment variable",
  "  • Run 'gh auth login' to authenticate with the GitHub CLI",
  "",
].join("\n");

/** The env route's flag (C2 (a)): with it, the token is `COPILOT_GITHUB_TOKEN`; without it, the run home's `config.json`. */
const ENV_ROUTE = "--secret-env-vars=COPILOT_GITHUB_TOKEN";

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Written at once, so an exit straight after never cuts it. */
function print(fd: 1 | 2, text: string): void {
  writeSync(fd, text);
}

function fixture(name: string): string {
  return readFileSync(join(here, name), "utf8");
}

/** A fixture's lines but the last, and the last (its `result`), each with its newline. */
function split(text: string): [string, string] {
  const lines = text.split("\n").filter((line) => line !== "");
  const last = lines.pop();
  return [lines.map((line) => `${line}\n`).join(""), last === undefined ? "" : `${last}\n`];
}

function valueOf(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

const home = (): string | undefined => (process.env.COPILOT_HOME ? process.env.COPILOT_HOME : undefined);

/** A `-p` run's login, by its route: the env token, or the run home's `config.json`. */
function loggedIn(argv: string[]): boolean {
  if (argv.includes(ENV_ROUTE)) return (process.env.COPILOT_GITHUB_TOKEN ?? "") !== "";
  const h = home();
  return h !== undefined && existsSync(join(h, "config.json"));
}

/** Whether the run home's staged `settings.json` holds `storeTokenPlaintext: true` (C3's route). */
function plaintextStaged(h: string | undefined): boolean {
  if (h === undefined) return false;
  try {
    const settings: unknown = JSON.parse(readFileSync(join(h, "settings.json"), "utf8"));
    return typeof settings === "object" && settings !== null && (settings as { storeTokenPlaintext?: unknown }).storeTokenPlaintext === true;
  } catch {
    return false;
  }
}

/** `login --with-token`: the token from stdin to `<COPILOT_HOME>/config.json`, in plain text (C3). */
function login(b: CopilotBehavior): number {
  const token = readFileSync(0, "utf8").replace(/\r?\n$/, "");
  const how = b.login ?? { exit: 0 };
  const h = home();
  if (h !== undefined) {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    const record: LoginRecord = { pid: process.pid, cwd: process.cwd(), env };
    writeFileSync(join(h, "login-record.json.tmp"), `${JSON.stringify(record, null, 2)}\n`);
    renameSync(join(h, "login-record.json.tmp"), join(h, "login-record.json"));
  }
  if (how.echoToken === true) {
    print(1, `${token}\n`);
    print(2, `${token}\n`);
  }
  if (how.shell !== undefined) {
    const shellEnv = { ...process.env, NODE: process.execPath, TOKEN: token };
    execFileSync("/bin/sh", ["-c", how.shell], { env: shellEnv, stdio: ["ignore", "inherit", "inherit"] });
  }
  if (how.sleepMs !== undefined) sleep(how.sleepMs);
  if (h === undefined || !plaintextStaged(h)) {
    print(2, "stand-in copilot: no storeTokenPlaintext: true in COPILOT_HOME's settings.json; the real login would use the Keychain\n");
    return 1;
  }
  if (how.exit !== 0) {
    print(2, "stand-in copilot: login failed\n");
    return how.exit;
  }
  // C3 recorded only that the token is there in plain text; these field names are the stand-in's.
  const config = { loggedInUsers: [{ host: "https://github.com", login: "stand-in" }], copilotTokens: { "https://github.com:stand-in": token } };
  writeFileSync(join(h, "config.json"), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return 0;
}

/** A `-p` run that speaks: any but the silent stand-in's (`events: null`). */
const prompted = (argv: string[], b: CopilotBehavior): boolean => argv.includes("-p") && b.events !== null;

/** The `exitCode` of a fixture's last line (its `result`), or 0 when it names none; a read or parse error throws. */
function fixtureExit(name: string): number {
  // A fixture that can't be read or parsed throws: a broken failure fixture must not pass as a success.
  const result: unknown = JSON.parse(split(fixture(name))[1]);
  const code = typeof result === "object" && result !== null ? (result as { exitCode?: unknown }).exitCode : undefined;
  return typeof code === "number" ? code : 0;
}

const copilot: CliOutput<CopilotBehavior> = {
  // Subcommands do none of the shared work: no record, no commit, no shell.
  command(argv, b) {
    if (argv[0] === "--version") {
      if (b.versionEnvFile !== undefined) writeFileSync(b.versionEnvFile, `${JSON.stringify(process.env, null, 2)}\n`);
      if (b.versionShell !== undefined) execFileSync("/bin/sh", ["-c", b.versionShell], { stdio: ["ignore", "inherit", "inherit"] });
      print(1, b.versionText ?? `GitHub Copilot CLI ${b.version ?? ""}.\n`);
      process.exit(0);
    }
    if (argv[0] === "login" && argv.includes("--with-token")) process.exit(login(b));
    return false;
  },
  refuses: (argv, b) => prompted(argv, b) && !loggedIn(argv),
  start(argv, b) {
    if (prompted(argv, b) && loggedIn(argv)) print(1, split(fixture(`${b.events ?? "success"}.jsonl`))[0]);
  },
  end(argv, b) {
    if (!prompted(argv, b)) return undefined;
    if (!loggedIn(argv)) {
      print(1, fixture("not-logged-in.jsonl"));
      print(2, NOT_LOGGED_IN_STDERR);
      return 1;
    }
    const usageFile = valueOf(argv, "--usage-output-file");
    const usage = b.usage === undefined ? "usage" : b.usage;
    if (usageFile !== undefined && usage !== null) writeFileSync(usageFile, fixture(`${usage}.json`));
    const events = `${b.events ?? "success"}.jsonl`;
    print(1, split(fixture(events))[1]);
    return b.exit ?? fixtureExit(events);
  },
};

export default copilot;
