import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Runs the plugin's `bin/<name>` with `args`, in `cwd`, with exactly `env`, and waits. */
export function runBin(
  name: string,
  args: string[],
  o: { env: NodeJS.ProcessEnv; cwd: string },
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(join(root, "bin", name), args, { env: o.env, cwd: o.cwd, encoding: "utf8" });
  const failed = r.error ? `${r.error.message}\n` : "";
  return { status: r.status, stdout: r.stdout ?? "", stderr: `${r.stderr ?? ""}${failed}` };
}
