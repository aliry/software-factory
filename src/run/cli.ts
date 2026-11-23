import { factoryRun } from "./main.ts";

export { parseRunArgs } from "./args.ts";

if (import.meta.main) {
  process.exitCode = await factoryRun(process.argv.slice(2), {
    env: process.env,
    cwd: process.cwd(),
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
