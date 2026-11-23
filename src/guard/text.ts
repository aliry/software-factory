/*
 * The guard's text primitives: word tokens, 10-word shingles, the fixed hidden phrases, the id
 * patterns, and the scenario format's parser (Global Constraints, R16, R17).
 */

/** Lowercase word tokens: NFKC (so full-width letters read as ASCII), lowercase, split on `[^a-z0-9]+`. */
export function tokens(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t !== "");
}

/** Every run of `n` consecutive tokens, each joined by single spaces. Fewer than `n` tokens give none. */
export function shingles(toks: string[], n = 10): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + n <= toks.length; i++) out.add(toks.slice(i, i + n).join(" "));
  return out;
}

/** Words that name the factory's hidden parts (R17); `guard.extra-phrases` adds to them, `guard.allow` removes. */
export const HIDDEN_PHRASES: readonly string[] = [
  "architecture reviewer",
  "security reviewer",
  "design reviewer",
  "final reviewer",
  "scenario writer",
  "hidden scenario",
  "acceptance scenario",
  "satisfaction score",
  "satisfaction rate",
  "holdout",
  "triage",
  "verifier report",
  "verifier run",
  "software factory",
  "factory workspace",
  "factory-run",
  "factory-guard",
];

export const SCENARIO_ID = /\bSC-[A-Za-z0-9]+-\d{2,}\b/;
export const FINDING_ID = /\b(?:ARCH|SEC|VER|FINAL|DREV)-[A-Za-z0-9]+-\d+\b/;

export interface Scenario {
  id: string;
  who: string;
  does: string;
  sees: string;
  guard: string[];
}

type Field = "who" | "does" | "sees" | "guard";

const HEADING = /^##\s+(SC-[A-Za-z0-9]+-\d{2,})\b/;
const FIELD = /^(Who|Does|Sees|Guard):\s*(.*)$/;
const FIELD_NAMES: ReadonlyMap<string, Field> = new Map([
  ["Who", "who"],
  ["Does", "does"],
  ["Sees", "sees"],
  ["Guard", "guard"],
]);
const FENCE = /^\s*(```|~~~)/;

function guardValues(text: string): string[] {
  return text
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v !== "");
}

/**
 * The scenarios of one `scenarios/<milestone>.md`: each `## SC-…` section's id, its `Who:`, `Does:`
 * and `Sees:` text, and its `Guard:` values (split on `;`). A field's text may wrap onto the lines
 * right after it. Fenced blocks (the steps) are skipped, and any other heading ends a section.
 */
export function parseScenarios(text: string): Scenario[] {
  const out: Scenario[] = [];
  let current: Scenario | undefined;
  let field: Field | undefined;
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      field = undefined;
      continue;
    }
    if (inFence) continue;
    if (line.startsWith("#")) {
      const id = HEADING.exec(line)?.[1];
      current = id === undefined ? undefined : { id, who: "", does: "", sees: "", guard: [] };
      if (current) out.push(current);
      field = undefined;
      continue;
    }
    if (!current) continue;
    const m = FIELD.exec(line);
    if (m) {
      field = FIELD_NAMES.get(m[1] ?? "");
      if (field === undefined) continue;
      const value = (m[2] ?? "").trim();
      if (field === "guard") current.guard.push(...guardValues(value));
      else current[field] = current[field] === "" ? value : `${current[field]} ${value}`;
      continue;
    }
    const more = line.trim();
    if (more === "" || field === undefined) {
      field = undefined;
      continue;
    }
    if (field === "guard") current.guard.push(...guardValues(more));
    else current[field] = `${current[field]} ${more}`.trim();
  }
  return out;
}
