import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "./errors.ts";

/**
 * The plugin's version, from its one source, `<pluginRoot>/.claude-plugin/plugin.json` (R55).
 * Throws `bad-plugin-manifest` (65) when the manifest can't be read or parsed, or names no version.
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
  return v.version;
}
