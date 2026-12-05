import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import type { PatternSet } from "../guard/patterns.ts";
import { withHiddenBodies } from "../guard/patterns.ts";
import { clearanceOf, leakCheckIn, leakSet, parseFrom } from "./clearance.ts";
import { BODY_CONTROL, BODY_MAX, VALUE_CONTROL, isDate, nextId } from "./store.ts";
import type { Entry, MemEvent } from "./store.ts";

/*
 * Migration 0003's import of a 0.4.0 `preferences.md` into the workspace store (spec 5.3.4, 6.4
 * step 4; S46, S48; calls 28, 47). Only 0003 calls it (S47, R164): `add` refuses the `stage-` tags
 * and the `imported` status it writes.
 */

/** Where the import leaves `preferences.md`, and what its entries name as `from`. */
export const IMPORTED_FROM = "memory/imported-preferences.md";
export const IMPORTED_SOURCE = "owner (imported from preferences.md)";

/** One entry of `preferences.md` (`references/ledger.md`): a `## <date> — <title>` heading and its lines. */
export type Pref = { date: string; title: string; said?: string; inferredFrom?: string; stage: string; replaces?: string; body: string };

const HEADING = /^## (\S+) (?:—|–|--?) (.+)$/;
const FIELD = /^- (said|inferred from|stage|status|replaces):(.*)$/i;
const STAGE = /^[a-z0-9][a-z0-9-]*$/;

/** The words of a `said:` value: a JSON string, else the value less one pair of outer quotes. */
function wordsOf(v: string): string {
  if (v.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(v);
      if (typeof parsed === "string") return parsed.trim();
    } catch {
      // Not JSON: the quotes are stripped below.
    }
  }
  const m = /^(["“'])(.*)(["”'])$/.exec(v);
  return (m ? (m[2] ?? "") : v).trim();
}

/** A heading's title, with its dashes and spaces folded, as `replaces:` names it. */
const key = (date: string, title: string): string => `${date} ${title.replace(/\s+/g, " ").trim().toLowerCase()}`;

/** `replaces:`'s target as a key, or undefined for none. */
function replacesKey(v: string): string | undefined {
  if (v.toLowerCase() === "none") return undefined;
  const m = /^(\S+) (?:—|–|--?) (.+)$/.exec(v);
  return m ? key(m[1] ?? "", m[2] ?? "") : v;
}

/**
 * The entries of a `preferences.md`, in order, and those it can't import with why: a heading that
 * isn't `## <date> — <title>`, none or both of `said:` and `inferred from:`, a field twice, a stage
 * that isn't a tag's name, a control character, a body (or words) over 600 bytes, or a body that is
 * a title starting `## `, which a store's body can't hold. Text before the first `## ` heading is
 * the file's introduction. The body is the text under the heading that isn't a field line, else
 * the title.
 */
export function parsePreferences(text: string): { prefs: Pref[]; skipped: { heading: string; why: string }[] } {
  const prefs: Pref[] = [];
  const skipped: { heading: string; why: string }[] = [];
  const blocks: { heading: string; lines: string[] }[] = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("## ")) blocks.push({ heading: line, lines: [] });
    else blocks.at(-1)?.lines.push(line);
  }
  for (const b of blocks) {
    const skip = (why: string): void => void skipped.push({ heading: b.heading, why });
    const h = HEADING.exec(b.heading.trimEnd());
    const date = h?.[1] ?? "";
    const title = (h?.[2] ?? "").trim();
    if (!h || !isDate(date) || title === "") {
      skip("not a `## <date> — <title>` heading");
      continue;
    }
    const fields = new Map<string, string>();
    const body: string[] = [];
    let twice: string | undefined;
    for (const line of b.lines) {
      const f = FIELD.exec(line.trimEnd());
      if (!f) {
        body.push(line.trimEnd());
        continue;
      }
      const k = (f[1] ?? "").toLowerCase();
      if (fields.has(k)) twice ??= k;
      fields.set(k, (f[2] ?? "").trim());
    }
    const said = fields.get("said");
    const inferred = fields.get("inferred from");
    const stage = (fields.get("stage") ?? "all").toLowerCase();
    const text_ = body.join("\n").replace(/^\n+|\n+$/g, "");
    const pref: Pref = { date, title, stage, body: text_ === "" ? title : text_ };
    if (twice !== undefined) skip(`\`${twice}:\` twice`);
    else if (said === undefined && inferred === undefined) skip("neither `said:` nor `inferred from:`");
    else if (said !== undefined && inferred !== undefined) skip("both `said:` and `inferred from:`");
    else if (said !== undefined && wordsOf(said) === "") skip("`said:` holds no words");
    else if (inferred !== undefined && inferred === "") skip("`inferred from:` names nothing");
    else if (stage !== "all" && !STAGE.test(stage)) skip(`\`stage: ${escapeControls(stage)}\` is not a stage's name`);
    else if (Buffer.byteLength(pref.body) > BODY_MAX) skip(`its body is over ${BODY_MAX} bytes`);
    else if (said !== undefined && Buffer.byteLength(wordsOf(said)) > BODY_MAX) skip(`its words are over ${BODY_MAX} bytes`);
    else if (pref.body.startsWith("## ")) skip("its body, its title, starts with `## `, which a store's body can't");
    else if (BODY_CONTROL.test(pref.body) || [title, ...fields.values(), wordsOf(said ?? "")].some((v) => VALUE_CONTROL.test(v))) skip("it holds a control character");
    else {
      if (said !== undefined) pref.said = wordsOf(said);
      if (inferred !== undefined) pref.inferredFrom = inferred;
      const replaces = fields.get("replaces");
      if (replaces !== undefined && replaces.toLowerCase() !== "none" && replaces !== "") pref.replaces = replaces;
      prefs.push(pref);
    }
  }
  return { prefs, skipped };
}

/**
 * The store events importing `prefs` appends, the adds in order then the retires: each an owner
 * entry for `roles: all`, `from: memory/imported-preferences.md`; `said:` gives `status: imported`
 * and those words as `said`, `inferred from:` `status: tentative`; `stage: <s>` the tag
 * `stage-<s>`, `all` none. `replaces:` retires the last earlier imported entry of that date and
 * title (once: one already replaced is named, not retired again); one naming none imports with
 * `replaces: none`. The add at index i is `prefs[i]`'s.
 *
 * Clearance is decided as `add` decides it: `clearanceOf`, and an open body `leakCheck` refuses is
 * `hidden` instead. The set is built once per call (`leakSet`), and only when an entry is open by
 * its source. It leaves the store out: the import writes only into an empty store, and 0003
 * deriving the events again from the moved file, beside the store the import wrote
 * (`checkImportLeft`), must get what the import got, not judge an entry by its own body there. As
 * `add` would judge an entry against the hidden ones already in the store, each open body is judged
 * against this import's hidden bodies too, again until none turns hidden. `workspaceRoles` stands
 * for the workspace's role files (`loadPatterns`): 0003's step 1 changes them before the import.
 */
export function importEvents(
  prefs: Pref[],
  o: {
    workspace: string;
    c: Effective;
    env: NodeJS.ProcessEnv;
    entries: Map<string, Entry>;
    date: string;
    workspaceRoles?: { drop: string[]; add: string[] };
  },
): MemEvent[] {
  const from = parseFrom(IMPORTED_FROM, o.workspace);
  const hidden = prefs.map((p) => clearanceOf({ from, body: p.body, workspace: o.workspace, entries: o.entries }) === "hidden");
  let base: PatternSet | undefined;
  for (let turned = true; turned; ) {
    turned = false;
    if (hidden.every((h) => h)) break;
    base ??= leakSet(o.workspace, o.c, o.env, { memory: false, ...(o.workspaceRoles === undefined ? {} : { workspaceRoles: o.workspaceRoles }) });
    const set = withHiddenBodies(
      base,
      prefs.filter((_, i) => hidden[i]).map((p) => p.body),
    );
    prefs.forEach((p, i) => {
      if (hidden[i]) return;
      try {
        leakCheckIn(p.body, set);
      } catch (e) {
        if (!(e instanceof FactoryError) || e.code !== "memory-leak") throw e;
        hidden[i] = true;
        turned = true;
      }
    });
  }
  const adds: MemEvent[] = [];
  const retires: MemEvent[] = [];
  const byKey = new Map<string, string>();
  const retired = new Set<string>();
  let next = Number(nextId(o.entries, "mem").slice("mem-".length));
  prefs.forEach((p, i) => {
    const id = `mem-${next++}`;
    const target = p.replaces === undefined ? undefined : byKey.get(replacesKey(p.replaces) ?? "");
    const fields = new Map<string, string>([
      ["kind", "owner"],
      ["roles", "all"],
      ["tags", p.stage === "all" ? "none" : `stage-${p.stage}`],
      ["source", p.said !== undefined ? IMPORTED_SOURCE : `owner (inferred from ${p.inferredFrom ?? ""})`],
      ["from", IMPORTED_FROM],
      ["clearance", hidden[i] === true ? "hidden" : "open"],
      ["status", p.said !== undefined ? "imported" : "tentative"],
    ]);
    if (p.said !== undefined) fields.set("said", JSON.stringify(p.said));
    fields.set("replaces", target ?? "none");
    adds.push({ id, event: "add", date: o.date, fields, body: p.body });
    if (target !== undefined && !retired.has(target)) {
      retired.add(target);
      retires.push({ id: target, event: "retire", date: o.date, fields: new Map([["why", `replaced by ${id}`]]), body: "" });
    }
    byKey.set(key(p.date, p.title), id);
  });
  return [...adds, ...retires];
}
