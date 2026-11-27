import { factoryRun } from "./main.ts";

export { parseCloseArgs, parseFactoryRunArgs, parseLeftoversArgs, parseRunArgs, parseStopArgs } from "./args.ts";

if (import.meta.main) {
  // The coordinator's session may end mid-run, closing the pipes the runner prints to: a failed
  // write must never end the runner (and leave its run `running`), so the error is dropped.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => undefined);
  process.exitCode = await factoryRun(process.argv.slice(2), {
    env: process.env,
    cwd: process.cwd(),
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
