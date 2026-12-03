/*
 * The stand-in `claude`'s own output (see `stand-in-impl.ts`): `auth status`, `--version`, and a
 * stream-json log on stdout like `claude -p --output-format stream-json --verbose`. It imports
 * nothing at run time (the type imports are erased).
 */
import { writeFileSync } from "node:fs";
import type { FakeBehavior } from "./fake-claude.ts";
import type { CliOutput } from "./stand-in.ts";

const SESSION = "fake-session-0001";

function line(event: object): void {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

const claude: CliOutput<FakeBehavior> = {
  command(argv, b) {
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
    return false;
  },
  start(argv) {
    const model = argv[argv.indexOf("--model") + 1] ?? "";
    // Claude Code's init line names its permission mode: here the one `--permission-mode` gave, if any.
    const mode = argv.indexOf("--permission-mode");
    line({ type: "system", subtype: "init", session_id: SESSION, model, cwd: process.cwd(), ...(mode < 0 ? {} : { permissionMode: argv[mode + 1] }) });
  },
  end(_argv, b) {
    if (b.result === null) return;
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
  },
};

export default claude;
