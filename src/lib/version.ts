import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "./errors.ts";

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * The plugin's version, from its one source, `<pluginRoot>/.claude-plugin/plugin.json` (R55).
 * Throws `bad-plugin-manifest` (65) when the manifest can't be read or parsed, or names no version, or one that
 * isn't `MAJOR.MINOR.PATCH` (digits only, no leading zeros). The briefing's bash reader takes the same shape more
 * loosely (it also lets a part have leading zeros), and only prints what it reads.
 */
export function pluginVersion(pluginRoot: string): string {
  const path = join(pluginRoot, ".claude-plugin/plugin.json");
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new FactoryError("bad-plugin-manifest", `can't read the plugin's manifest ${path}: ${why}`, 65);
  }
  if (typeof v !== "object" || v === null || !("version" in v) || typeof v.version !== "string" || v.version === "") {
    throw new FactoryError("bad-plugin-manifest", `the plugin's manifest ${path} names no version`, 65);
  }
  if (!SEMVER.test(v.version)) {
    const why = `names the version ${JSON.stringify(v.version)}, not MAJOR.MINOR.PATCH`;
    throw new FactoryError("bad-plugin-manifest", `the plugin's manifest ${path} ${why}`, 65);
  }
  return v.version;
}
