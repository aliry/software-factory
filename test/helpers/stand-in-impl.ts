/*
 * A stand-in CLI (installed by `installStandIn`), run as `stand-in-impl.ts <cli> <argv…>`. It runs
 * as a copy beside `<cli>.behavior.json` and `stand-in-<cli>.ts`, so it imports nothing else at run
 * time (the type import below is erased). It never calls a model: it records what it was given and
 * does what the behavior says, and `stand-in-<cli>.ts` writes what that CLI would write around it.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CliOutput, StandInBehavior, StandInRecord } from "./stand-in.ts";

const here = dirname(fileURLToPath(import.meta.url));
const cli = process.argv[2] ?? "";
const argv = process.argv.slice(3);
const b = JSON.parse(readFileSync(join(here, `${cli}.behavior.json`), "utf8")) as StandInBehavior;
const output = ((await import(`./stand-in-${cli}.ts`)) as { default: CliOutput }).default;

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

if (!output.command(argv, b)) {
  if (b.ignoreTerm) process.on("SIGTERM", () => undefined);

  const cwd = process.cwd();
  const refused = output.refuses?.(argv, b) === true;
  output.start(argv, b);

  const inputs: Record<string, string> = {};
  const inputDir = join(cwd, ".factory-input");
  if (existsSync(inputDir)) {
    for (const name of readdirSync(inputDir)) {
      const path = join(inputDir, name);
      const folder = statSync(path).isDirectory();
      inputs[name] = folder ? `<folder: ${readdirSync(path).sort().join(", ")}>` : readFileSync(path, "utf8");
    }
  }

  const probes = (b.probes ?? []).map(({ op, path }) => {
    try {
      if (op === "read") readFileSync(path);
      else writeFileSync(path, "probe\n");
      return { op, path, ok: true };
    } catch {
      return { op, path, ok: false };
    }
  });

  if (b.commit && !refused) {
    const file = join(cwd, b.commit.path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, b.commit.content);
    execFileSync("git", ["add", "--", b.commit.path], { cwd, stdio: "pipe" });
    execFileSync("git", ["commit", "-q", "-m", "fake work"], { cwd, stdio: "pipe" });
  }

  const out = join(cwd, ".factory-output");
  mkdirSync(out, { recursive: true });
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  const record: StandInRecord = { pid: process.pid, argv, env, cwd, inputs, probes };
  writeFileSync(join(out, "fake-record.json"), `${JSON.stringify(record, null, 2)}\n`);
  const report = b.report === undefined ? "STATUS: DONE\n\nThe fake did its work.\n" : b.report;
  if (report !== null && !refused) writeFileSync(join(out, "report.md"), report);
  if (b.shell !== undefined) {
    const shellEnv = { ...process.env, NODE: process.execPath };
    execFileSync("/bin/sh", ["-c", b.shell], { cwd, env: shellEnv, stdio: ["ignore", "inherit", "inherit"] });
  }

  if (b.waitFor !== undefined) while (!existsSync(b.waitFor)) sleep(50);
  if (b.sleepMs !== undefined) sleep(b.sleepMs);
  if (b.stderr !== undefined) process.stderr.write(b.stderr);
  const code = output.end(argv, b);
  process.exitCode = typeof code === "number" ? code : (b.exit ?? 0);
}
