import { FactoryError } from "../lib/errors.ts";

/** One settings file's `key: value` lines, named by where they came from (`defaults`, `profile`, `project`). */
export type Layer = { source: string; entries: Map<string, string> };

const FENCE_OPEN = /^```factory\s*$/;
const FENCE_CLOSE = /^```\s*$/;
const KEY = /^[a-z0-9][a-z0-9.-]*$/;

/**
 * Reads the first ```factory block of a Markdown file. Blank lines and `#` lines are skipped, keys
 * and values are trimmed, and a file without a block gives an empty layer. Messages name
 * `<source>:<line>` and the key, never a value.
 */
export function parseFactoryBlock(text: string, source: string): Layer {
  const entries = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => FENCE_OPEN.test(line));
  if (start < 0) return { source, entries };
  const firstSeen = new Map<string, number>();
  for (let i = start + 1; ; i++) {
    const raw = lines[i];
    if (raw === undefined) {
      throw new FactoryError("config-syntax", `${source}:${start + 1}: the factory block is never closed`, 65);
    }
    if (FENCE_CLOSE.test(raw)) break;
    // Only the start is trimmed before the ": " search, so "push.remote: " still reads as empty.
    const line = raw.trimStart();
    if (line.trim() === "" || line.startsWith("#")) continue;
    const at = `${source}:${i + 1}`;
    const sep = line.indexOf(": ");
    const key = sep < 0 ? "" : line.slice(0, sep).trim();
    if (!KEY.test(key)) throw new FactoryError("config-syntax", `${at}: expected a "key: value" line`, 65);
    const first = firstSeen.get(key);
    if (first !== undefined) {
      throw new FactoryError("config-duplicate", `${at}: ${key} is already set at ${source}:${first}`, 65);
    }
    firstSeen.set(key, i + 1);
    entries.set(key, line.slice(sep + 2).trim());
  }
  return { source, entries };
}
