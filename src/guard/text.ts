/*
 * The guard's text primitives: word tokens, 10-word shingles, the fixed hidden phrases, the id
 * patterns, and the scenario format's parser (Global Constraints, R16, R17).
 */

/**
 * Lowercase word tokens: NFKC (so full-width letters read as ASCII), camelCase and PascalCase joins
 * split (`securityReviewer`, `XMLHttp`), lowercase, split on `[^a-z0-9]+`.
 */
export function tokens(text: string): string[] {
  return text
    .normalize("NFKC")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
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

/** FNV-1a of a token's characters, as an unsigned 32-bit number. */
function tokenHash(t: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** The base of the windows' polynomial hash: odd, so its powers never vanish mod 2^32. */
const WINDOW_BASE = 0x9e3779b1;

/** The polynomial hash of `hashes`, each a token's, mod 2^32. */
function windowHash(hashes: readonly number[]): number {
  let h = 0;
  for (const x of hashes) h = (Math.imul(h, WINDOW_BASE) + x) | 0;
  return h >>> 0;
}

/**
 * The members of `wanted` that occur in `toks`: each an `n`-token run joined by single spaces, as
 * `shingles` joins it. A member that isn't `n` tokens is never found.
 */
export function heldShingles(toks: string[], wanted: ReadonlySet<string>, n = 10): Set<string> {
  return shingleFinder(wanted, n)(toks);
}

/**
 * `heldShingles` for many token lists against one `wanted`, which is hashed once. A rolling hash
 * over the token windows finds the candidates in one pass, so a long text costs one hash per
 * token, never a joined key per window; a candidate is confirmed by its joined key.
 */
export function shingleFinder(wanted: ReadonlySet<string>, n = 10): (toks: string[]) => Set<string> {
  const targets = new Set<number>();
  for (const w of wanted) {
    const parts = w.split(" ");
    if (parts.length === n) targets.add(windowHash(parts.map(tokenHash)));
  }
  // WINDOW_BASE^(n-1), which takes a window's first token out of its hash.
  let top = 1;
  for (let i = 1; i < n; i++) top = Math.imul(top, WINDOW_BASE);
  return (toks) => {
    const out = new Set<string>();
    if (toks.length < n || targets.size === 0) return out;
    // The window's token hashes, as a ring: the one at `i % n` leaves as the next comes in.
    const ring = new Int32Array(n);
    let h = 0;
    for (let i = 0; i < n; i++) {
      ring[i] = tokenHash(toks[i] ?? "");
      h = (Math.imul(h, WINDOW_BASE) + (ring[i] ?? 0)) | 0;
    }
    for (let i = 0; ; i++) {
      if (targets.has(h >>> 0)) {
        const key = toks.slice(i, i + n).join(" ");
        if (wanted.has(key)) out.add(key);
      }
      if (i + n >= toks.length) break;
      const coming = tokenHash(toks[i + n] ?? "");
      h = (Math.imul(h - Math.imul(ring[i % n] ?? 0, top), WINDOW_BASE) + coming) | 0;
      ring[i % n] = coming;
    }
    return out;
  };
}

/**
 * A word and its plurals and inflections: `s`, `es`, `ed`, `ing`, and for a word ending in `e`,
 * `d` and `-ing` without the `e`; in `y`, `ies` and `ied`; and with the last consonant doubled.
 */
export function inflections(word: string): Set<string> {
  const forms = new Set([word, `${word}s`, `${word}es`, `${word}ed`, `${word}ing`]);
  const stem = word.slice(0, -1);
  const lastChar = word.slice(-1);
  if (lastChar === "e") forms.add(`${word}d`).add(`${stem}ing`);
  if (lastChar === "y") forms.add(`${stem}ies`).add(`${stem}ied`);
  if (/[b-df-hj-np-tv-z]/.test(lastChar)) forms.add(`${word}${lastChar}ed`).add(`${word}${lastChar}ing`);
  return forms;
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

/**
 * Words that name the factory's hidden checks in plainer terms. Too common in a product's own code
 * and docs for the repo guard, they are refused only in an open role's brief and prompt (preflight),
 * with the same inflections of a phrase's last word; `guard.allow` removes them there too.
 */
export const BRIEF_PHRASES: readonly string[] = [
  "verifier",
  "scenario",
  "scenarios",
  "security review",
  "architecture review",
  "milestone review",
  "milestone reviewer",
  "final review",
  "design review",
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

/** A section heading, `##` to `####`, perhaps in bold. */
const HEADING = /^#{2,4}\s+(?:\*\*|__)?(SC-[A-Za-z0-9]+-\d{2,})\b/;
/** A field line: `Who:`, in any case, perhaps indented, bulleted or in bold (`**Who:**`, `**Who**:`). */
const FIELD = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?(who|does|sees|guard)(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/i;
const FIELD_NAMES: ReadonlyMap<string, Field> = new Map([
  ["who", "who"],
  ["does", "does"],
  ["sees", "sees"],
  ["guard", "guard"],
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
 * and `Sees:` text, and its `Guard:` values (split on `;`). Labels may be in any case, indented,
 * bulleted or bold, and a field's text may wrap onto the lines right after it. Fenced blocks (the
 * steps) are skipped, and any other heading ends a section.
 */
export function parseScenarios(text: string): Scenario[] {
  return readScenarios(text).scenarios;
}

/**
 * `parseScenarios`, plus, outside fences: `stray`, the field lines outside every `## SC-…` section,
 * and `otherHeadings`, the `##` to `####` headings that aren't a scenario's.
 */
export function readScenarios(text: string): { scenarios: Scenario[]; stray: number; otherHeadings: number } {
  const out: Scenario[] = [];
  let stray = 0;
  let otherHeadings = 0;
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
      if (id === undefined && /^#{2,4}(?!#)/.test(line)) otherHeadings += 1;
      current = id === undefined ? undefined : { id, who: "", does: "", sees: "", guard: [] };
      if (current) out.push(current);
      field = undefined;
      continue;
    }
    const m = FIELD.exec(line);
    if (!current) {
      if (m) stray += 1;
      continue;
    }
    if (m) {
      field = FIELD_NAMES.get((m[1] ?? "").toLowerCase());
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
  return { scenarios: out, stray, otherHeadings };
}
