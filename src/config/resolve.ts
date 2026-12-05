import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import type { Stats } from "node:fs";
import { isAbsolute, join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { escapeControls } from "../lib/escape.ts";
import { expandHome, isWithin, repoTooWide } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";
import { BUDGET_UNITS, ENGINE_NAME } from "../engines/engine.ts";
import type { BudgetUnit, Engine } from "../engines/engine.ts";
import { parseFactoryBlock } from "./parse.ts";
import type { Layer } from "./parse.ts";
import { readWindow } from "./window.ts";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type Gate = "design" | "plan" | "scenarios" | "intent" | "milestone-summary" | "merge" | "new-feature";

/**
 * The resolved settings: each key's value and the layer it came from; the workspace and roots,
 * realpathed. `renamed` lists each line that held an old level name, now its new one (R83), and
 * `renamedKeys` each line that held an old key's name, now its new one (`models.fable`, spec 6.1).
 */
export type Effective = {
  values: Map<string, { value: string; source: string }>;
  renamed: { key: string; from: string; to: string; source: string }[];
  renamedKeys: { from: string; to: string; source: string }[];
  /** Each cap's ceiling under `parallel.mode: auto` (spec 6.1), filled by `resolveLayers`. */
  ceilings: Map<CapKey, Ceiling>;
  /**
   * Each layer as parsed, its old key names renamed (R151): `resolveLayers` keeps only each key's
   * winner in `values`, and the floor reads every line of every layer, the losers included (S40).
   */
  layers: { defaults: Layer; profile: Layer | undefined; project: Layer };
  workspace: string;
} & Pick<Layout, "home" | "factoriesRoot" | "worktreesRoot" | "pluginRoot">;

/** `parallel.mode`'s values (spec 6.1): `off` from any layer, `auto` from the owner's profile itself only. */
export const PARALLEL_MODES = ["off", "auto"] as const;
export type ParallelMode = (typeof PARALLEL_MODES)[number];
/** The two caps on live runs: committing runs under `parallel.builders`, every other run under `parallel.checks`. */
export const CAP_KEYS = ["parallel.builders", "parallel.checks"] as const;
export type CapKey = (typeof CAP_KEYS)[number];
/**
 * A cap's ceiling under `auto`: the profile's own line for it, never one of its stage lines, else the
 * defaults' own line, with that line's source (`profile` or `defaults`). `value` is `NaN` when the
 * line isn't 1 to 9; `line` is the line's text, for `validate` to report.
 */
export type Ceiling = { value: number; source: string; line: string };

export const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
export const GATES: readonly Gate[] = [
  "design",
  "plan",
  "scenarios",
  "intent",
  "milestone-summary",
  "merge",
  "new-feature",
];
export const GATE_VALUES: Readonly<Record<Gate, readonly string[]>> = {
  design: ["owner", "coordinator"],
  plan: ["owner", "coordinator"],
  scenarios: ["owner", "owner-skim", "coordinator"],
  intent: ["ask", "decide"],
  "milestone-summary": ["wait", "inform"],
  merge: ["owner", "coordinator"],
  "new-feature": ["owner", "coordinator"],
};
export const ROLES: readonly string[] = [
  "architect",
  "design-checker",
  "design-reviewer",
  "builder",
  "task-reviewer",
  "architecture-reviewer",
  "security-reviewer",
  "scenario-writer",
  "verifier",
  "stand-in-builder",
  "final-reviewer",
  "board-product",
  "board-architecture",
  "board-risk",
];
export const PRESETS: readonly string[] = ["all-decisions", "major-decisions", "autonomous"];
/** The levels' old names, each with its new one (spec 13.1). They stay valid until 1.0. */
export const LEVEL_ALIASES: ReadonlyMap<string, string> = new Map([
  ["guided", "all-decisions"],
  ["balanced", "major-decisions"],
]);
export const STAGES: readonly string[] = ["exploring", "building", "hardening", "maintaining"];
export const SHAPES: readonly string[] = ["prototype", "tool", "product", "critical"];
export const SIZES: readonly string[] = ["small", "medium", "large"];

/** A project's name: lowercase letters, digits and hyphens. */
export const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** The floor: Sonnet, Opus or Fable, by alias or full name; Haiku and anything else is refused (spec 18.5). */
export const ALLOWED_MODEL = /^(sonnet|opus|fable|claude-(sonnet|opus|fable)-[a-z0-9-]+)$/;
/** A Fable model, by alias or full name: never on a role of `kind: builder` (spec 5.4). */
export const FABLE_MODEL = /^(fable|claude-fable-[a-z0-9-]+)$/;
/** What an engine's own model id in its table (`engines.<name>.models.<model>`) may look like. */
export const TABLE_ID = /^[a-z0-9][a-z0-9.-]*$/;
/** A line of an engine's model table, honoured only from the profile itself (S27). */
const TABLE_KEY = /^engines\.[a-z0-9-]+\.models\./;
/** The source of a role's model or effort that the Fable rule moved (`withoutFable`, R100). */
export const FALLBACK_SOURCE = /^engines\.[a-z0-9-]+\.fable@/;

/** What the Fable rule runs a Fable role on when its engine has no Fable (spec 7). */
export const FABLE_FALLBACK_MODEL = "opus";
export const FABLE_FALLBACK_EFFORT: Effort = "xhigh";
/** `FABLE_FALLBACK_MODEL` as advice names it (`Opus`). */
const FALLBACK_NAME = `${FABLE_FALLBACK_MODEL.charAt(0).toUpperCase()}${FABLE_FALLBACK_MODEL.slice(1)}`;

/** The key of `engine`'s model table line for `model`. */
export function tableKey(engine: string, model: string): string {
  return `engines.${engine}.models.${model}`;
}

/** True when `model` is of Fable's form and `engines.<engine>.fable` is `none` (spec 7). */
export function fableUnavailable(values: Effective["values"], engine: string, model: string): boolean {
  return FABLE_MODEL.test(model) && values.get(`engines.${engine}.fable`)?.value === "none";
}

/**
 * The advice for a model `engine` has no table line for: add the line, or, for a Fable model, set
 * the engine's Fable to `none`. A run and `factory-config check` give the same text.
 */
export function tableAdvice(engine: string, model: string): string {
  const add = `add ${tableKey(engine, model)} to your profile`;
  return FABLE_MODEL.test(model)
    ? `${add}, or set engines.${engine}.fable: none to run it on ${FALLBACK_NAME} at ${FABLE_FALLBACK_EFFORT}`
    : `${add} (README, "The workers' login")`;
}

/** Keys (or any strings) in code-unit order. */
export function byKey(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Keys only the project's own lines may set: not the defaults, the profile, a shape or a stage. */
const PROJECT_ONLY = new Set([
  "project",
  "repo",
  "stage",
  "shape",
  "size",
  "push.remote",
  "scope",
  "parallel.shared-files",
]);
/** The kinds of definition line, each with the names it may define. */
const DEFINITION_KINDS = new Map<string, readonly string[]>([
  ["presets", PRESETS],
  ["shapes", SHAPES],
  ["stages", STAGES],
  ["sizes", SIZES],
]);
const ROLE_ATTRS = new Set(["enabled", "model", "effort", "timeout-minutes", "stall-minutes", "run-budget", "engine"]);
const PATH_LIST_KEYS = ["sandbox.writable", "sandbox.deny-read"];
/**
 * Keys honoured only from the owner's profile itself, never its stage lines, a project's
 * `factory.md` or theirs, each with the code `validate` reports for one set elsewhere: the coordinator
 * edits `factory.md`, and the project picks the stage. A folder workers may write is the owner's to
 * grant (S14), and so is a remote the factory may push to without asking (Task 35), and a block of
 * local deploy commands it may run without asking (Task 36). An engine's model table
 * (`engines.<name>.models.<model>`, matched by prefix in `profileOnlyProblem`) is the owner's too (S27).
 * So is the reserve (spec 5.6.7, 6.1): its keys come from the profile's own lines or the defaults'
 * alone (`RESERVE_KEYS`, `reserveLines`).
 */
export const PROFILE_ONLY: ReadonlyMap<string, string> = new Map([
  ["sandbox.writable", "writable-outside-profile"],
  ["push.private-remotes", "remotes-outside-profile"],
  ["deploy.local.approved", "approval-outside-profile"],
  ["reserve.at", "reserve-outside-profile"],
  ["reserve.engines", "reserve-outside-profile"],
  ["engines.claude.account", "reserve-outside-profile"],
]);

/** The reserve's keys (spec 5.6.7): honoured from the profile's top level and the defaults' alone. */
export const RESERVE_KEYS: readonly string[] = ["reserve.at", "reserve.engines", "engines.claude.account"];
/** `engines.<engine>.account`'s values, for an engine with `sharesCoordinator` (spec 5.6.7). */
export const ACCOUNT_VALUES = ["auto", "shared", "separate"] as const;
export type AccountSetting = (typeof ACCOUNT_VALUES)[number];
/** `reserve.at`: a whole percent from 50 to 95, then `%`. */
const RESERVE_AT = /^(5\d|[6-8]\d|9[0-5])%$/;

function member<T extends string>(list: readonly T[], s: string): s is T {
  return list.some((x) => x === s);
}

const isBool = (v: string): boolean => v === "true" || v === "false";
const isDigit = (v: string): boolean => /^[1-9]$/.test(v);
/** A time cap in minutes, 1 to 999 (R65). */
export const isMinutes = (v: string): boolean => /^[1-9]\d{0,2}$/.test(v);
const isHomeOrAbsolute = (v: string): boolean => isAbsolute(v) || v.startsWith("~/");
/** A path relative to the repo's top: not empty, not absolute, not `~`-based, and with no `..` part. */
export const isRepoRelative = (v: string): boolean =>
  v !== "" && !isAbsolute(v) && !v.startsWith("~") && !v.split("/").includes("..");
/** A glob character, which no `parallel.shared-files` entry may hold: each entry is a path or a folder. */
const GLOB_CHAR = /[*?[\]{}]/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/**
 * One `parallel.shared-files` entry that can reach nothing as more than a canonical repo path: not
 * empty, not shaped like an option (`-`) or a git pathspec magic (`:`), not absolute or `~`-based,
 * canonical (no `..` or `.` part, no doubled `/`, so no leading `./`), and holding no control or
 * glob character. A folder keeps its one trailing `/`. `factory-config check` and the graph
 * (`checkSharedFiles`) both use it.
 */
export function isSharedFilesEntry(entry: string): boolean {
  const parts = entry.split("/");
  if (parts.at(-1) === "") parts.pop();
  return (
    entry !== "" &&
    !/^[-:~/]/.test(entry) &&
    !CONTROL.test(entry) &&
    !GLOB_CHAR.test(entry) &&
    parts.length > 0 &&
    parts.every((p) => p !== "" && p !== "." && p !== "..")
  );
}
/**
 * `parallel.shared-files`' value: repo paths separated by `,`, each trimmed, a folder ending in `/`.
 * Empty means none; an entry `isSharedFilesEntry` refuses is `bad-value`.
 */
const isSharedFiles = (v: string): boolean => v.trim() === "" || v.split(",").every((p) => isSharedFilesEntry(p.trim()));
const pathList = (v: string): string[] =>
  v
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");

/**
 * Whether a `main-branch` value names a branch the factory keeps for its own (`factory/<run>`,
 * `spike/<id>`, `work/<slug>`): its first path component, case-folded, is `factory`, `spike` or
 * `work`. Such a branch is never the main branch, and naming it as one would put a run's or a
 * work's commits below the main branch, where no check of them looks (S31).
 */
export function isReservedMainBranch(v: string): boolean {
  const first = (v.split("/")[0] ?? "").toLowerCase();
  return first === "factory" || first === "spike" || first === "work";
}

/** The refusal of a reserved `main-branch` (`isReservedMainBranch`), worded once for every tool; its control characters escaped. */
export function reservedMainBranchMessage(v: string): string {
  return `main-branch names a factory branch, not the main branch: ${escapeControls(v)}`;
}

/**
 * True for a URL that carries a credential in its user info: a `user:password@` in any URL with a
 * scheme, or any user name at all in an `http(s)://` one, where a token is written as the user
 * (`https://<token>@host/…`). The `git@host:owner/name` and `ssh://git@host/…` forms carry none.
 */
export function carriesCredentials(url: string): boolean {
  const info = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)@/.exec(url.trim());
  if (!info) return false;
  return (info[2] ?? "").includes(":") || /^https?$/i.test(info[1] ?? "");
}

/**
 * `push.private-remotes`' URLs, separated by `,`, each trimmed. Empty means none; an empty entry,
 * one with a space in it, or one that carries a credential (`carriesCredentials`) is `bad-value`.
 */
export const remoteList = (v: string): string[] => pathList(v);
const isRemoteList = (v: string): boolean =>
  v.trim() === "" ||
  v.split(",").every((u) => u.trim() !== "" && !/\s/.test(u.trim()) && !carriesCredentials(u));

/**
 * One approval of a local deploy block: the product repo's absolute path, as the workspace recorded
 * it (`factory.repo`, which the coordinator can't edit), `:`, and the block's sha256 in lowercase hex.
 * A path with a `,` can't be approved, since the list is split on it.
 */
export const DEPLOY_APPROVAL = /^\/[^,\0\n]*:[0-9a-f]{64}$/;

/**
 * `deploy.local.approved`'s approvals, separated by `,`, each trimmed. Empty means none; an empty
 * entry, or one not of `DEPLOY_APPROVAL`'s form, is `bad-value`.
 */
export const approvalList = (v: string): string[] => pathList(v);
const isApprovalList = (v: string): boolean =>
  v.trim() === "" || v.split(",").every((a) => DEPLOY_APPROVAL.test(a.trim()));

/**
 * A setting's value as the factory's output shows it: `push.private-remotes` with a URL that
 * carries a credential is withheld, so the credential never reaches the coordinator's context.
 */
export function shownValue(key: string, value: string): string {
  if (key.endsWith("push.private-remotes") && remoteList(value).some(carriesCredentials)) {
    return "(withheld: a URL in it carries a credential)";
  }
  return value;
}

/**
 * The pace keys (spec 5.7, 6.1; call 64): at any layer, stage lines included, the strictest value
 * among the lines `resolveLayers` applies wins, not the highest layer's (R184).
 */
export const PACE_KEYS = [
  "builders.truth-edits",
  "parallel.start",
  "security.review-docs-and-tests",
  "security.prompt-files",
] as const;
const PROMPT_FILES = "security.prompt-files";
const REVIEW_DOCS = "security.review-docs-and-tests";
/** Each pace key but `security.prompt-files`: its fast value, the defaults', and its strict one. */
const PACE_VALUES: ReadonlyMap<string, { fast: string; strict: string }> = new Map([
  ["builders.truth-edits", { fast: "allow", strict: "refuse" }],
  ["parallel.start", { fast: "eager", strict: "wave" }],
  [REVIEW_DOCS, { fast: "false", strict: "true" }],
]);
/**
 * A `security.prompt-files` glob `globMatch` can't read as written: a trailing `/` (it matches the
 * folder's own path, never a file in it) or a `[ ] { }` (each matches only itself).
 */
const isMisreadGlob = (g: string): boolean => g.endsWith("/") || /[[\]{}]/.test(g);
/** `security.prompt-files`' advice for a glob `isMisreadGlob` refuses. */
const MISREAD_GLOB_ADVICE = " — a folder is <folder>/**, and a glob takes no [ ] { }";
/** `security.prompt-files`' value: `none`, or globs separated by `,`, each repo-relative (`isRepoRelative`) and not misread (`isMisreadGlob`). */
const isPromptFiles = (v: string): boolean =>
  v === "none" ||
  v.split(",").every((g) => {
    const glob = g.trim();
    return isRepoRelative(glob) && !isMisreadGlob(glob);
  });
const isPaceValue =
  (key: string) =>
  (v: string): boolean => {
    const values = PACE_VALUES.get(key);
    return v === values?.fast || v === values?.strict;
  };

/** The memory's numbers (spec 6.1): each key's least and greatest whole value. */
export const MEMORY_RANGES: ReadonlyMap<string, readonly [number, number]> = new Map([
  ["memory.brief-entries", [1, 20]],
  ["memory.brief-bytes", [500, 16000]],
  ["memory.fact-days", [1, 90]],
]);
/** `v` as `key`'s whole number (`MEMORY_RANGES`), written plainly; undefined when it isn't one in range. */
export function memoryNumber(key: string, v: string): number | undefined {
  const range = MEMORY_RANGES.get(key);
  if (range === undefined || !/^[1-9]\d{0,5}$/.test(v)) return undefined;
  const n = Number(v);
  return n >= range[0] && n <= range[1] ? n : undefined;
}

/** The value check for each plain key; `gates.*` and `roles.*` are checked in `settingProblem`. */
const PLAIN = new Map<string, (v: string) => boolean>([
  ...[...MEMORY_RANGES.keys()].map((key): [string, (v: string) => boolean] => [key, (v) => memoryNumber(key, v) !== undefined]),
  ["project", (v) => PROJECT_NAME.test(v)],
  ["repo", isHomeOrAbsolute],
  ["stage", (v) => member(STAGES, v)],
  ["shape", (v) => v === "unset" || member(SHAPES, v)],
  ["size", (v) => member(SIZES, v)],
  ["push.remote", (v) => v === "" || /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v)],
  ["scope", (v) => v === "" || isRepoRelative(v)],
  [
    "main-branch",
    (v) =>
      /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v) &&
      !v.includes("..") &&
      !v.endsWith("/") &&
      !v.endsWith(".lock") &&
      !isReservedMainBranch(v),
  ],
  ["autonomy", (v) => member(PRESETS, v) || LEVEL_ALIASES.has(v)],
  ["auto-resume", (v) => v === "off" || v === "on"],
  ["board.size", (v) => v === "3" || v === "5"],
  ["parallel.mode", (v) => member(PARALLEL_MODES, v)],
  ["reserve.at", (v) => v === "off" || RESERVE_AT.test(v)],
  ["parallel.builders", isDigit],
  ["parallel.checks", isDigit],
  ["parallel.shared-files", isSharedFiles],
  ["fix-rounds.cap", isDigit],
  ["intake.default-size", (v) => v === "project" || member(SIZES, v)],
  ["timeout.minutes", isMinutes],
  ["stall.minutes", isMinutes],
  ["budget.design-lines", (v) => /^[1-9]\d{0,4}$/.test(v)],
  ["budget.plan-lines", (v) => /^[1-9]\d{0,4}$/.test(v)],
  ["budget.review-rounds", isDigit],
  ["scenarios.depth", (v) => ["none", "standard", "deep"].includes(v)],
  ["security.review-designs", isBool],
  ["sandbox.code-root", isHomeOrAbsolute],
  ["sandbox.writable", (v) => pathList(v).every(isHomeOrAbsolute)],
  ["sandbox.deny-read", (v) => pathList(v).every(isHomeOrAbsolute)],
  ["push.private-remotes", isRemoteList],
  ["deploy.local.approved", isApprovalList],
  ["deploy.timeout-minutes", isMinutes],
  ["guard.extra-phrases", () => true],
  ["guard.allow", () => true],
  ["promote.design-dir", isRepoRelative],
  ["promote.plan-dir", isRepoRelative],
  ["builders.truth-edits", isPaceValue("builders.truth-edits")],
  ["parallel.start", isPaceValue("parallel.start")],
  [REVIEW_DOCS, isPaceValue(REVIEW_DOCS)],
  [PROMPT_FILES, isPromptFiles],
]);

/** `<kind>.<name>.<inner>`, for `presets`, `shapes`, `stages` or `sizes`; undefined for a plain key. */
function definition(key: string): { kind: string; name: string; inner: string } | undefined {
  const [kind = "", name = "", ...rest] = key.split(".");
  if (!DEFINITION_KINDS.has(kind)) return undefined;
  return { kind, name, inner: rest.join(".") };
}

/** Throws when a layer sets a key outside the layers its column in the key table allows. */
function checkPlacement(layer: Layer): void {
  for (const key of layer.entries.keys()) {
    const def = definition(key);
    if (def && def.kind !== "stages" && layer.source !== "defaults") {
      throw new FactoryError(
        "defaults-only-key",
        `${layer.source}: ${key} may only be set in the plugin's defaults`,
        65,
      );
    }
    if (PROJECT_ONLY.has(def ? def.inner : key) && (def !== undefined || layer.source !== "project")) {
      throw new FactoryError(
        "project-only-key",
        `${layer.source}: ${key} may only be set in the project's factory.md, outside any stage or shape`,
        65,
      );
    }
    if (def && definition(def.inner)) {
      throw new FactoryError("unknown-key", `${layer.source}: ${key} nests one definition in another`, 65);
    }
  }
}

/** The lines under `prefix`, with the prefix taken off. */
function under(entries: Map<string, string>, prefix: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of entries) if (key.startsWith(prefix)) out.set(key.slice(prefix.length), value);
  return out;
}

type Values = Effective["values"];
/** A definition table of the defaults: for each name, its lines under `prefix`, the prefix taken off. */
type Table = Map<string, Map<string, string>>;

/** The defaults' `<kind>.<name>.<prefix><key>` lines, as a table of name to key to value. */
function table(defaults: Layer, kind: string, prefix: string): Table {
  const out: Table = new Map();
  for (const [key, value] of defaults.entries) {
    const def = definition(key);
    if (def?.kind !== kind || !def.inner.startsWith(prefix)) continue;
    const lines = out.get(def.name) ?? new Map<string, string>();
    lines.set(def.inner.slice(prefix.length), value);
    out.set(def.name, lines);
  }
  return out;
}

function apply(values: Values, entries: Map<string, string>, source: string): void {
  for (const [key, value] of entries) values.set(key, { value, source });
}

/**
 * The effective `autonomy`'s preset is the lowest layer of the gates: it fills each gate that no explicit
 * line, at any layer and stage lines included, has set (the controller's ruling on R15's autonomy reset).
 */
function fillGates(values: Values, presets: Table): void {
  const autonomy = values.get("autonomy");
  const preset = autonomy === undefined ? undefined : presets.get(autonomy.value);
  if (!autonomy || !preset) return;
  const source = `autonomy:${autonomy.value}@${autonomy.source}`;
  for (const [gate, value] of preset) if (!values.has(`gates.${gate}`)) values.set(`gates.${gate}`, { value, source });
}

/**
 * An old level name becomes its new one (R83), in `autonomy` and in every line that ends in
 * `.autonomy`, stage lines included; each rename is kept, for `check` to note.
 */
function renameLevels(values: Values): Effective["renamed"] {
  const renamed: Effective["renamed"] = [];
  for (const [key, { value, source }] of values) {
    const to = LEVEL_ALIASES.get(value);
    if (to === undefined || (key !== "autonomy" && !key.endsWith(".autonomy"))) continue;
    values.set(key, { value: to, source });
    renamed.push({ key, from: value, to, source });
  }
  return renamed;
}

/**
 * The old name `models.fable`, plain or on a stage line, becomes `engines.claude.fable` under the same
 * prefix (spec 6.1), in a copy of the layer; each rename is kept, for `check` to note. Both names
 * under one prefix of one layer throw `config-duplicate` (exit 65).
 */
function renameKeys(layer: Layer, renamed: Effective["renamedKeys"]): Layer {
  const entries = new Map<string, string>();
  for (const [key, value] of layer.entries) {
    const prefix = /^((?:stages\.[^.]+\.)?)models\.fable$/.exec(key)?.[1];
    if (prefix === undefined) {
      entries.set(key, value);
      continue;
    }
    const to = `${prefix}engines.claude.fable`;
    if (layer.entries.has(to)) {
      throw new FactoryError("config-duplicate", `${layer.source}: ${key} and ${to} are the same setting`, 65);
    }
    entries.set(to, value);
    renamed.push({ from: key, to, source: layer.source });
  }
  return { source: layer.source, entries };
}

/**
 * The Fable rule (spec 7): each role whose model is of Fable's form, on an engine whose
 * `engines.<engine>.fable` is `none`, gets `opus` and `xhigh`, both with the source
 * `engines.<engine>.fable@<that line's source>` (`FALLBACK_SOURCE`). No effort line counts for it.
 * An unset `engines.<engine>.fable` is `available`. Definition lines (`stages.*`, `shapes.*`) are left
 * as they are. Runs after `fillEngines`, so each role's engine is known.
 */
function withoutFable(values: Values): void {
  for (const [key, { value }] of values) {
    const role = /^roles\.([^.]+)\.model$/.exec(key)?.[1];
    if (role === undefined) continue;
    const engine = engineOf(values, role);
    const setting = values.get(`engines.${engine}.fable`);
    if (setting === undefined || !fableUnavailable(values, engine, value)) continue;
    const source = `engines.${engine}.fable@${setting.source}`;
    values.set(key, { value: FABLE_FALLBACK_MODEL, source });
    values.set(`roles.${role}.effort`, { value: FABLE_FALLBACK_EFFORT, source });
  }
}

/**
 * Each role with a `roles.<role>.model` line and no `roles.<role>.engine` line gets `engine`'s value,
 * with the source `engine@<engine's source>` (spec 6.1), as `fillGates` fills the gates.
 */
function fillEngines(values: Values): void {
  const engine = values.get("engine");
  if (!engine) return;
  const source = `engine@${engine.source}`;
  for (const key of [...values.keys()]) {
    const role = /^roles\.([^.]+)\.model$/.exec(key)?.[1];
    if (role !== undefined && !values.has(`roles.${role}.engine`)) {
      values.set(`roles.${role}.engine`, { value: engine.value, source });
    }
  }
}

/** A value set by the defaults, by a plain line or one of their stage lines. */
const fromDefaults = (source: string): boolean => source === "defaults" || source.endsWith("@defaults");

/**
 * A size fills its row of the defaults' sizes table (R49, R82): each `budget.<key>` that no line sets,
 * and `fix-rounds.cap` unless a line above the defaults sets it (the defaults' own line, stage lines
 * included, is only the fallback). The size is `size`, the `--size` given, else the project's `size`;
 * with neither, nothing is filled. Each filled key's source is `size:<size>@<where the size came from>`.
 */
function fillSizes(values: Values, sizes: Table, size?: { value: string; source: string }): void {
  const chosen = size ?? values.get("size");
  const row = chosen === undefined ? undefined : sizes.get(chosen.value);
  if (!chosen || !row) return;
  const source = `size:${chosen.value}@${chosen.source}`;
  for (const [key, value] of row) {
    const current = values.get(key);
    const filled = key === "fix-rounds.cap" ? current === undefined || fromDefaults(current.source) : !current;
    if (filled) values.set(key, { value, source });
  }
}

function readLayer(file: string, source: string): Layer {
  return parseFactoryBlock(readFileSync(file, "utf8"), source);
}

/**
 * Resolves a workspace's settings (R15): defaults, their stage lines, the profile, its stage lines,
 * the project's shape, the project, its stage lines; later wins, for gates and plain keys alike. Then
 * an old level name becomes its new one (`renameLevels`), the effective `autonomy`'s preset fills only
 * the gates no line has set (`fillGates`), the size (`o.size`, else the project's `size`) the budgets no
 * line has set and the fix-round cap no line above the defaults has set (`fillSizes`), each role with
 * a model line and no engine line gets `engine`'s (`fillEngines`), and a Fable role on an engine
 * whose `engines.<engine>.fable` is `none` runs on Opus at `xhigh` (`withoutFable`), and last each pace
 * key takes the strictest value among its lines (`foldPace`, R184). Before all that,
 * each layer's old `models.fable` becomes `engines.claude.fable` (`renameKeys`). An autonomy window
 * in force at `o.now` (now, by default) sets `autonomy` before the gates are filled (`readWindow`,
 * spec 13.3); a malformed one is ignored here, and `factory-config check` reports it. The definition
 * lines (`presets.*`, `shapes.*`, `stages.*`, `sizes.*`) stay in the result too, so `validate` and
 * `show` see them. `repo` and the sandbox paths come back with `~/` expanded. `o.size` is a size the
 * caller has checked, as `factory-config --size` does.
 */
export function loadConfig(workspace: string, l: Layout, o: { size?: string; now?: Date } = {}): Effective {
  // Resolved once, as registration resolves it (`realpath(3)`, so in its on-disk case), and only
  // that string is read from and returned: a name swapped after this can't change what was read,
  // nor pass the registration check (`checkRegistered`, ruling S15).
  let real: string;
  try {
    real = realpathSync.native(workspace);
  } catch {
    throw new FactoryError("no-factory-md", `no factory.md in ${workspace}`, 64);
  }
  const file = join(real, "factory.md");
  if (!existsSync(file)) throw new FactoryError("no-factory-md", `no factory.md in ${workspace}`, 64);
  const defaults = readLayer(join(l.pluginRoot, "defaults/factory.md"), "defaults");
  const profile = existsSync(l.profileFile) ? readLayer(l.profileFile, "profile") : undefined;
  const project = readLayer(file, "project");
  const { window, inForce } = readWindow(real, o.now ?? new Date());
  return resolveLayers({ defaults, profile, project }, real, l, o.size, inForce ? window?.level : undefined);
}

/**
 * `loadConfig`'s resolution, of layers already read, for a workspace (realpathed by the caller)
 * that need not exist yet: `factory-init` checks the settings it is about to write this way. `size`, when
 * given, fills in place of the project's (`--size`). `windowLevel`, a window's level in force, sets
 * `autonomy` with the source `window`, over every layer's line, before the gates are filled: a gate
 * line still wins over its preset.
 */
export function resolveLayers(
  layers: { defaults: Layer; profile: Layer | undefined; project: Layer },
  workspace: string,
  l: Layout,
  size?: string,
  windowLevel?: string,
): Effective {
  const renamedKeys: Effective["renamedKeys"] = [];
  const defaults = renameKeys(layers.defaults, renamedKeys);
  const profile = layers.profile && renameKeys(layers.profile, renamedKeys);
  const project = renameKeys(layers.project, renamedKeys);
  for (const layer of [defaults, profile, project]) if (layer) checkPlacement(layer);

  const presets = table(defaults, "presets", "gates.");
  const sizes = table(defaults, "sizes", "");

  const stage = project.entries.get("stage");
  const shape = project.entries.get("shape");
  const shapeLines =
    shape !== undefined && member(SHAPES, shape)
      ? under(defaults.entries, `shapes.${shape}.`)
      : new Map<string, string>();
  const values: Values = new Map();
  const withStage = (layer: Layer): void => {
    apply(values, layer.entries, layer.source);
    if (stage === undefined) return;
    const lines = under(layer.entries, `stages.${stage}.`);
    if (lines.size > 0) apply(values, lines, `stage:${stage}@${layer.source}`);
  };
  withStage(defaults);
  if (profile) withStage(profile);
  if (shapeLines.size > 0) apply(values, shapeLines, `shape:${shape ?? ""}`);
  withStage(project);
  const ceilings = ceilingsOf(defaults, profile);
  const renamed = renameLevels(values);
  if (windowLevel !== undefined) values.set("autonomy", { value: windowLevel, source: "window" });
  fillGates(values, presets);
  fillSizes(values, sizes, size === undefined ? undefined : { value: size, source: "--size" });
  fillEngines(values);
  withoutFable(values);
  foldPace(values, { defaults, profile, project });

  for (const key of ["repo", "sandbox.code-root"]) {
    const entry = values.get(key);
    if (entry) values.set(key, { ...entry, value: expandHome(entry.value, l.home) });
  }
  for (const key of PATH_LIST_KEYS) {
    const entry = values.get(key);
    if (!entry) continue;
    const expanded = pathList(entry.value).map((p) => expandHome(p, l.home));
    values.set(key, { ...entry, value: expanded.join(",") });
  }
  const { home, factoriesRoot, worktreesRoot, pluginRoot } = l;
  return {
    values,
    renamed,
    renamedKeys,
    ceilings,
    layers: { defaults, profile, project },
    workspace,
    home,
    factoriesRoot,
    worktreesRoot,
    pluginRoot,
  };
}

/**
 * Every line `resolveLayers` applies for `key`, highest first, each with its source as `resolveLayers`
 * names it: the project's current stage line, the project's own, the shape's, then the profile's and the
 * defaults' the same way.
 */
function appliedLines(layers: Effective["layers"], key: string): { value: string; source: string }[] {
  const { defaults, profile, project } = layers;
  const stage = project.entries.get("stage");
  const shape = project.entries.get("shape");
  const out: { value: string; source: string }[] = [];
  const withStage = (layer: Layer): void => {
    const own = layer.entries.get(key);
    if (own !== undefined) out.push({ value: own, source: layer.source });
    const line = stage === undefined ? undefined : layer.entries.get(`stages.${stage}.${key}`);
    if (line !== undefined) out.push({ value: line, source: `stage:${stage ?? ""}@${layer.source}` });
  };
  withStage(defaults);
  if (profile) withStage(profile);
  const shaped =
    shape !== undefined && member(SHAPES, shape) ? defaults.entries.get(`shapes.${shape}.${key}`) : undefined;
  if (shaped !== undefined) out.push({ value: shaped, source: `shape:${shape ?? ""}` });
  withStage(project);
  return out.reverse();
}

/** Every line `resolveLayers` applied for `key`, highest first, each with its source (R184). */
export function paceLines(c: Effective, key: string): { value: string; source: string }[] {
  return appliedLines(c.layers, key);
}

/**
 * The pace keys' fold (R184), `resolveLayers`' last step: each of `builders.truth-edits`,
 * `parallel.start` and `security.review-docs-and-tests` is its strict value when any line holds
 * anything but the fast value (a bad value counts as the strict one), its source the highest such
 * line; else the fast value, from the highest line. A bad `security.prompt-files` line makes
 * `security.review-docs-and-tests` `true`, sourced `security.prompt-files@<its source>`, when no line
 * of its own raised it: any path could be a prompt file. `security.prompt-files` is every good
 * line's globs together, deduped, lowest layer first, its source each line that added one; `none`
 * when no line adds one.
 */
function foldPace(values: Values, layers: Effective["layers"]): void {
  const promptLines = appliedLines(layers, PROMPT_FILES);
  const badPrompt = promptLines.find((l) => !isPromptFiles(l.value));
  for (const [key, { fast, strict }] of PACE_VALUES) {
    const lines = appliedLines(layers, key);
    const raised = lines.find((l) => l.value !== fast);
    const top = lines[0];
    if (raised) values.set(key, { value: strict, source: raised.source });
    else if (key === REVIEW_DOCS && badPrompt) {
      values.set(key, { value: strict, source: `${PROMPT_FILES}@${badPrompt.source}` });
    } else if (top) values.set(key, top);
  }
  const globs: string[] = [];
  const sources: string[] = [];
  for (const line of [...promptLines].reverse()) {
    if (line.value === "none" || !isPromptFiles(line.value)) continue;
    const fresh = line.value.split(",").map((g) => g.trim()).filter((g) => !globs.includes(g));
    if (fresh.length === 0) continue;
    globs.push(...new Set(fresh));
    if (!sources.includes(line.source)) sources.push(line.source);
  }
  const holder = promptLines.find((l) => l.value === "none") ?? promptLines[0];
  if (globs.length > 0) values.set(PROMPT_FILES, { value: globs.join(","), source: sources.join(", ") });
  else if (holder) values.set(PROMPT_FILES, { value: "none", source: holder.source });
}

/** The pace settings in force (spec 5.7), as every reader takes them. */
export type PaceSettings = {
  truthEdits: "allow" | "refuse";
  start: "eager" | "wave";
  reviewDocsAndTests: boolean;
  promptFiles: readonly string[];
};

/**
 * The pace settings from `c.values`' folded lines (R184): a key with no line at all is its fast
 * value, the defaults'. A bad `security.prompt-files` line requires every review.
 */
export function paceSettings(c: Effective): PaceSettings {
  const value = (key: string): string | undefined => c.values.get(key)?.value;
  const prompt = value(PROMPT_FILES);
  const promptBad = paceLines(c, PROMPT_FILES).some((l) => !isPromptFiles(l.value));
  return {
    truthEdits: (value("builders.truth-edits") ?? "allow") === "allow" ? "allow" : "refuse",
    start: (value("parallel.start") ?? "eager") === "eager" ? "eager" : "wave",
    reviewDocsAndTests: (value(REVIEW_DOCS) ?? "false") !== "false" || promptBad,
    promptFiles: prompt === undefined || prompt === "none" ? [] : pathList(prompt),
  };
}

/** The defaults' own caps, should their lines be missing: builders 1, checks 3 (spec 6.1). */
const DEFAULT_CAPS: Readonly<Record<CapKey, string>> = { "parallel.builders": "1", "parallel.checks": "3" };

/**
 * Each cap's ceiling (spec 6.1, S37): the profile's own plain line, never one of its stage lines (the
 * project picks the stage), else the defaults' own line. A ceiling that isn't 1 to 9 is kept as `NaN`;
 * `validate` reports its line, and `honouredCap` never clamps to it.
 */
function ceilingsOf(defaults: Layer, profile: Layer | undefined): Map<CapKey, Ceiling> {
  const out = new Map<CapKey, Ceiling>();
  for (const key of CAP_KEYS) {
    const own = profile?.entries.get(key);
    const [value, source] =
      own !== undefined ? [own, "profile"] : [defaults.entries.get(key) ?? DEFAULT_CAPS[key], "defaults"];
    out.set(key, { value: isDigit(value) ? Number(value) : Number.NaN, source, line: value });
  }
  return out;
}

/**
 * The parallel mode in force: `auto` only when the effective line says `auto` and comes from the
 * owner's profile itself (S30); anything else is `off`, which `validate` reports where it isn't fine.
 */
export function parallelMode(c: Effective): ParallelMode {
  const entry = c.values.get("parallel.mode");
  return entry?.value === "auto" && entry.source === "profile" ? "auto" : "off";
}

/**
 * The cap the runner honours (spec 6.1): under `auto`, the smaller of the effective value and the
 * owner's ceiling, `clamped` (with the ceiling's source) when the ceiling won; a ceiling that is
 * missing or isn't 1 to 9 fails closed, as the defaults' own cap. Under `off`, the effective value,
 * never clamped (the runner still holds committing runs to one). A value that isn't 1 to 9 is
 * returned as it is (`NaN`), unclamped: `validate` refuses it, and so does the runner.
 */
export function honouredCap(c: Effective, key: CapKey): { value: number; source: string; clamped: boolean } {
  const entry = c.values.get(key) ?? { value: DEFAULT_CAPS[key], source: "defaults" };
  const value = isDigit(entry.value) ? Number(entry.value) : Number.NaN;
  const own = c.ceilings.get(key);
  const ceiling =
    own !== undefined && Number.isInteger(own.value) ? own : { value: Number(DEFAULT_CAPS[key]), source: "defaults" };
  if (parallelMode(c) === "auto" && ceiling.value < value) {
    return { value: ceiling.value, source: ceiling.source, clamped: true };
  }
  return { value, source: entry.source, clamped: false };
}

/**
 * The project's `parallel.shared-files` entries, trimmed, in order, a folder keeping its trailing `/`;
 * `[]` with no line.
 */
export function sharedFiles(c: Effective): string[] {
  return pathList(c.values.get("parallel.shared-files")?.value ?? "");
}

/** The problem code for a plain key's value, or undefined when it is fine. */
function settingProblem(
  key: string,
  value: string,
  knownRoles: string[],
  builders: readonly string[],
  engines: readonly Engine[],
): string | undefined {
  const check = PLAIN.get(key);
  if (check) return check(value) ? undefined : "bad-value";
  const named = (name: string): Engine | undefined => engines.find((e) => e.name === name);
  if (key === "engine") return named(value) ? undefined : "unknown-engine";
  if (key === "reserve.engines") return reserveEnginesProblem(value, engines);
  const parts = key.split(".");
  if (parts[0] === "engines" && parts.length >= 3) {
    const engine = named(parts[1] ?? "");
    if (!engine) return "unknown-engine";
    if (parts.length === 3 && parts[2] === "run-budget") return isBudget(value) ? undefined : "bad-value";
    if (parts.length === 3 && parts[2] === "fable") {
      return value === "available" || value === "none" ? undefined : "bad-value";
    }
    if (parts.length === 3 && parts[2] === "account") {
      if (engine.sharesCoordinator === undefined) return "unknown-key";
      return member(ACCOUNT_VALUES, value) ? undefined : "bad-value";
    }
    if (parts[2] !== "models" || parts.length < 4 || !engine.modelTable) return "unknown-key";
    const model = parts.slice(3).join(".");
    if (!TABLE_ID.test(value)) return "bad-value";
    return ALLOWED_MODEL.test(model) && engine.floorHolds(model, value) ? undefined : "model-below-floor";
  }
  if (parts[0] === "gates" && parts.length === 2) {
    const gate = parts[1] ?? "";
    if (!member(GATES, gate)) return "unknown-key";
    return GATE_VALUES[gate].includes(value) ? undefined : "bad-value";
  }
  if (parts[0] === "roles" && parts.length === 3) {
    const role = parts[1] ?? "";
    const attr = parts[2] ?? "";
    if (!ROLE_ATTRS.has(attr)) return "unknown-key";
    if (!knownRoles.includes(role)) return "unknown-role";
    if (attr === "enabled") return isBool(value) ? undefined : "bad-value";
    if (attr === "engine") return named(value) ? undefined : "unknown-engine";
    if (attr === "model" && !ALLOWED_MODEL.test(value)) return "model-below-floor";
    if (attr === "model") return fableImplements(role, value, builders) ? "fable-implements" : undefined;
    if (attr === "timeout-minutes" || attr === "stall-minutes") return isMinutes(value) ? undefined : "bad-value";
    if (attr === "run-budget") return isBudget(value) ? undefined : "bad-value";
    return member(EFFORTS, value) ? undefined : "bad-value";
  }
  // An additions file's name (`roles.builder.add.model`) is never a role's (5.1.4).
  if (parts[0] === "roles" && parts.length === 4 && parts[2] === "add" && ROLE_ATTRS.has(parts[3] ?? "")) {
    return "unknown-role";
  }
  return "unknown-key";
}

/**
 * `reserve.engines`' problem: `all`, or registered engines' names separated by `,` (spaces around
 * each ignored), none twice; an empty name, `all` among others, a name not of an engine's form or
 * one twice is `bad-value`, and a name no registered engine has `unknown-engine`.
 */
function reserveEnginesProblem(value: string, engines: readonly Engine[]): string | undefined {
  if (value === "all") return undefined;
  const names = value.split(",").map((n) => n.trim());
  if (names.some((n, i) => !ENGINE_NAME.test(n) || n === "all" || names.indexOf(n) !== i)) return "bad-value";
  return names.every((n) => engines.some((e) => e.name === n)) ? undefined : "unknown-engine";
}

/** A builder (`kind: builder`) whose model is of Fable's form: `fable-implements`. */
export function fableImplements(role: string, model: string, builders: readonly string[]): boolean {
  return builders.includes(role) && FABLE_MODEL.test(model);
}

function problemOf(
  key: string,
  value: string,
  knownRoles: string[],
  builders: readonly string[],
  engines: readonly Engine[],
): string | undefined {
  const def = definition(key);
  if (!def) return settingProblem(key, value, knownRoles, builders, engines);
  const names = DEFINITION_KINDS.get(def.kind) ?? [];
  if (!member(names, def.name) || definition(def.inner)) return "unknown-key";
  if (def.kind === "presets" && !def.inner.startsWith("gates.")) return "unknown-key";
  if (def.kind === "sizes" && !def.inner.startsWith("budget.") && def.inner !== "fix-rounds.cap") return "unknown-key";
  if (PROJECT_ONLY.has(def.inner)) return "project-only-key";
  return settingProblem(def.inner, value, knownRoles, builders, engines);
}

/** Every built-in role and every role a resolved line names. */
function rolesNamed(c: Effective): Set<string> {
  const names = new Set(ROLES);
  for (const key of c.values.keys()) {
    const parts = key.split(".");
    if (parts[0] === "roles" && parts.length === 3 && parts[1]) names.add(parts[1]);
  }
  return names;
}

/** A role's engine name: its `roles.<role>.engine` line, else `engine`, else `claude`. */
export function engineOf(values: Values, role: string): string {
  return values.get(`roles.${role}.engine`)?.value ?? values.get("engine")?.value ?? "claude";
}

type RoleEngine = { role: string; engine: Engine; model: { value: string; source: string }; id: string | undefined };

/**
 * Each enabled role (R101) with a model of the floor on a registered engine, with that engine, its
 * model line and, when the engine maps the model, the id. A role whose mapped id is refused (not
 * `TABLE_ID`'s form, or below the floor) is left out: its table line already reports it.
 */
function enginesOfRoles(c: Effective, engines: readonly Engine[]): RoleEngine[] {
  const out: RoleEngine[] = [];
  for (const role of rolesNamed(c)) {
    if (c.values.get(`roles.${role}.enabled`)?.value === "false") continue;
    const model = c.values.get(`roles.${role}.model`);
    const engine = engines.find((e) => e.name === engineOf(c.values, role));
    if (!model || !engine || !ALLOWED_MODEL.test(model.value)) continue;
    const id = engine.modelId(c, model.value);
    if (id !== undefined && (!TABLE_ID.test(id) || !engine.floorHolds(model.value, id))) continue;
    out.push({ role, engine, model, id });
  }
  return out;
}

/**
 * One line per problem, as `<code>: <key> = <value>  (<source>)` (some add ` — <why>`) or
 * `missing-key: <key>`. `knownRoles` is every role that has a prompt (see `knownRoles`), and
 * `builders` every role of `kind: builder` (`builderRoles`), on which a Fable model is `fable-implements`.
 * `engines` is the registry (`ENGINES`): a line naming none of them is `unknown-engine`, reported once,
 * at `engine`, not at the lines `fillEngines` filled from it; an enabled role whose engine doesn't map its
 * model is `model-unmapped`, and one whose mapped id's verified efforts lack its effort is
 * `effort-unsupported` (R101).
 */
export function validate(
  c: Effective,
  knownRoles: string[],
  builders: readonly string[],
  engines: readonly Engine[],
): string[] {
  const problems: string[] = [];
  for (const [key, { value, source }] of c.values) {
    // A line `fillEngines` filled holds `engine`'s value for a role a model line names: its problem
    // is reported once, at `engine` (`unknown-engine`) or at that model line (`unknown-role`).
    if (source.startsWith("engine@")) continue;
    const code = problemOf(key, value, knownRoles, builders, engines);
    if (code) problems.push(`${code}: ${key} = ${shownValue(key, value)}  (${source})`);
  }
  // `values` holds each pace key's fold, never a bad value: each bad line is reported from the lines.
  for (const key of PACE_KEYS) {
    const check = PLAIN.get(key);
    for (const line of paceLines(c, key)) {
      if (!check || check(line.value)) continue;
      const misread = key === PROMPT_FILES && line.value.split(",").some((g) => isMisreadGlob(g.trim()));
      problems.push(`bad-value: ${key} = ${line.value}  (${line.source})${misread ? MISREAD_GLOB_ADVICE : ""}`);
    }
  }
  for (const { role, engine, model, id } of enginesOfRoles(c, engines)) {
    // An unknown role or a Fable builder is already reported, once, at its model line.
    if (!knownRoles.includes(role) || fableImplements(role, model.value, builders)) continue;
    if (id === undefined) {
      const hint = tableAdvice(engine.name, model.value);
      problems.push(`model-unmapped: roles.${role}.model = ${model.value}  (${model.source}) — ${hint}`);
      continue;
    }
    const efforts = engine.effortsFor(id);
    const effort = c.values.get(`roles.${role}.effort`);
    if (efforts === undefined || effort === undefined || !member(EFFORTS, effort.value)) continue;
    if (efforts.includes(effort.value)) continue;
    problems.push(
      `effort-unsupported: roles.${role}.effort = ${effort.value}  (${effort.source}) — ` +
        `${id} on ${engine.name} takes ${efforts.join("|")}`,
    );
  }
  const codeRoot = c.values.get("sandbox.code-root");
  if (codeRoot && isAbsolute(codeRoot.value) && isWithin(c.home, codeRoot.value)) {
    problems.push(
      `code-root-holds-home: sandbox.code-root = ${codeRoot.value}  (${codeRoot.source}) — it is the home ` +
        "folder or above it, and workers can't read it, so they couldn't run Claude Code or their tools; " +
        "name the folder that holds the repos",
    );
  }
  // A folder workers may write is the owner's to grant: `factory.md` and its stage lines are the
  // coordinator's to edit, and a worker could plant a program there for the coordinator to run (S14).
  // So is a remote pushed to without asking (Task 35), and a local deploy block run without asking (Task 36).
  // A table line counts as outside the profile only for an engine with a table, and only when the
  // line is otherwise fine: else its own problem is the one fault.
  const tableKeys = [...c.values].flatMap(([key, { value }]) => {
    if (!TABLE_KEY.test(key)) return [];
    const engine = engines.find((e) => e.name === key.split(".")[1]);
    const fine = engine?.modelTable === true && problemOf(key, value, knownRoles, builders, engines) === undefined;
    return fine ? [key] : [];
  });
  for (const key of [...PROFILE_ONLY.keys(), ...tableKeys, "parallel.mode"]) {
    if (RESERVE_KEYS.includes(key)) problems.push(...reserveOutsideProfile(c.layers, key));
    else {
      const problem = profileOnlyProblem(c, key);
      if (problem !== undefined) problems.push(problem);
    }
  }
  // A profile cap line a project line overrides is still the ceiling under `auto`: report it here
  // when it isn't 1 to 9, since the loop above sees only the effective line. Under `off` the
  // ceiling counts for nothing, so the overridden line is ignored, as in 0.3.0.
  for (const [key, ceiling] of parallelMode(c) === "auto" ? c.ceilings : []) {
    if (ceiling.source !== "profile" || !Number.isNaN(ceiling.value)) continue;
    const entry = c.values.get(key);
    if (entry?.source === "profile") continue;
    problems.push(`bad-value: ${key} = ${ceiling.line}  (profile)`);
  }
  const repo = c.values.get("repo");
  const root = codeRoot && isAbsolute(codeRoot.value) ? { codeRoot: codeRoot.value } : {};
  const why = repo && isAbsolute(repo.value) ? repoTooWide(repo.value, { ...c, ...root }) : undefined;
  if (repo && why) {
    problems.push(
      `repo-too-wide: repo = ${repo.value}  (${repo.source}) — ${why}, which workers must never read; ` +
        "name the product's own repo folder",
    );
  }
  const required = ["project", "repo", ...GATES.map((g) => `gates.${g}`)];
  for (const role of rolesNamed(c)) required.push(`roles.${role}.model`, `roles.${role}.effort`);
  for (const key of required) if (!c.values.has(key)) problems.push(`missing-key: ${key}`);
  problems.push(...budgetOutsideProfile(c), ...budgetUnmetered(c, engines));
  problems.push(...standingCompromises(c), ...roleFileProblems(c.workspace, c.pluginRoot));
  return problems;
}

/** The check roles (spec 5.1.1): the floor keeps every one on (5.1.2's rule 1). */
export const CHECK_ROLES: readonly string[] = [
  "design-checker",
  "design-reviewer",
  "task-reviewer",
  "architecture-reviewer",
  "security-reviewer",
  "scenario-writer",
  "verifier",
  "stand-in-builder",
  "final-reviewer",
];
/** The model families from the lowest rank up (spec 5.1.2). */
const MODEL_RANKS: readonly string[] = ["sonnet", "opus", "fable"];
const OPUS_RANK = MODEL_RANKS.indexOf("opus");
const FABLE_RANK = MODEL_RANKS.indexOf("fable");

/**
 * A model's rank: `sonnet` 0, `opus` 1, `fable` 2, a full `claude-<family>-…` name by its family;
 * undefined for a model `ALLOWED_MODEL` refuses.
 */
export function modelRank(model: string): number | undefined {
  if (!ALLOWED_MODEL.test(model)) return undefined;
  const family = /^(?:claude-)?(sonnet|opus|fable)/.exec(model)?.[1] ?? "";
  return MODEL_RANKS.indexOf(family);
}

const effortRank = (effort: Effort): number => EFFORTS.indexOf(effort);

/** A library role's floor: the model and effort of its base lines in the plugin's defaults. */
export type Floor = { model: string; effort: Effort };

/**
 * A role's floor (spec 5.1.2): the defaults' base lines `roles.<role>.model` and `.effort`, never a
 * shape, stage or size line, and never a layer above the defaults. Undefined for a custom role,
 * which has no base line, and so no floor.
 */
export function floorOf(defaults: Layer, role: string): Floor | undefined {
  const model = defaults.entries.get(`roles.${role}.model`);
  const effort = defaults.entries.get(`roles.${role}.effort`);
  if (model === undefined || effort === undefined) return undefined;
  if (modelRank(model) === undefined || !member(EFFORTS, effort)) return undefined;
  return { model, effort };
}

/**
 * Whether a model and effort meet a floor: the model ranks at least as high and the effort is at
 * least as high, both; or, the Fable rule's own exception, Opus at `xhigh` or `max` on a Fable floor.
 */
export function meetsFloor(model: string, effort: Effort, floor: Floor): boolean {
  const rank = modelRank(model);
  const floorRank = modelRank(floor.model);
  if (rank === undefined || floorRank === undefined) return false;
  if (floorRank === FABLE_RANK && rank === OPUS_RANK && effortRank(effort) >= effortRank("xhigh")) return true;
  return rank >= floorRank && effortRank(effort) >= effortRank(floor.effort);
}

const CHECK_OFF = "the bar keeps every check on; a lighter piece of work is the owner's waiver, for that work alone";

/** Why one line, read on its own, lowers the bar (6.2's rows), or undefined when it doesn't. */
function compromiseOf(key: string, value: string, defaults: Layer): string | undefined {
  if (key === "scenarios.depth") return value === "none" ? CHECK_OFF : undefined;
  if (key === "security.review-designs") return value === "false" ? CHECK_OFF : undefined;
  const [, role = "", attr] = /^roles\.([^.]+)\.(enabled|model|effort)$/.exec(key) ?? [];
  if (attr === "enabled") return value === "false" && CHECK_ROLES.includes(role) ? CHECK_OFF : undefined;
  const floor = attr === undefined ? undefined : floorOf(defaults, role);
  if (floor === undefined) return undefined;
  if (attr === "effort") {
    return member(EFFORTS, value) && effortRank(value) < effortRank(floor.effort)
      ? `below the plugin's ${floor.effort}`
      : undefined;
  }
  const rank = modelRank(value);
  const floorRank = modelRank(floor.model) ?? 0;
  // Opus on a Fable role passes this row: the effective pair judges it (`effectivePairs`).
  if (rank === undefined || rank >= floorRank || (floorRank === FABLE_RANK && rank === OPUS_RANK)) return undefined;
  return `below the plugin's ${floor.model}`;
}

/**
 * The size whose row the defaults' sizes table filled, with where that size came from (`--size`, or
 * the project's `size`); undefined with neither.
 */
function sizeOf(c: Effective): { name: string; source: string } | undefined {
  for (const { source } of c.values.values()) {
    const m = /^size:([^@]+)@(.+)$/.exec(source);
    if (m) return { name: m[1] ?? "", source: m[2] ?? "" };
  }
  const size = c.layers.project.entries.get("size");
  return size === undefined ? undefined : { name: size, source: "project" };
}

/**
 * Every Fable-floor role whose effective model is Opus at an effort below `xhigh` (6.2's effective
 * pair, after the Fable rule), named with the source of each value.
 */
function effectivePairs(c: Effective): string[] {
  const out: string[] = [];
  for (const key of c.layers.defaults.entries.keys()) {
    const role = /^roles\.([^.]+)\.model$/.exec(key)?.[1];
    const floor = role === undefined ? undefined : floorOf(c.layers.defaults, role);
    if (role === undefined || floor === undefined || modelRank(floor.model) !== FABLE_RANK) continue;
    const model = c.values.get(`roles.${role}.model`);
    const effort = c.values.get(`roles.${role}.effort`);
    if (model === undefined || effort === undefined || modelRank(model.value) !== OPUS_RANK) continue;
    if (!member(EFFORTS, effort.value) || meetsFloor(model.value, effort.value, floor)) continue;
    out.push(
      `standing-compromise: roles.${role} = ${model.value} at ${effort.value}  ` +
        `(model: ${model.source}; effort: ${effort.source}): Opus meets a Fable role only at xhigh or max`,
    );
  }
  return out;
}

/**
 * The standing compromises (spec 6.2, S40), read layer by layer, since `values` keeps only each key's
 * winner: every line of the defaults, the profile and the project, plain or a stage line of any stage
 * (latent or not), the defaults' shape lines of any shape, and the current size's line (R152), that
 * turns a check role off, sets `scenarios.depth: none` or `security.review-designs: false`, or puts
 * a library role's model or effort below its floor (`floorOf`); then each Fable-floor role whose
 * effective pair, after the Fable rule, is Opus below `xhigh`. Each as
 * `standing-compromise: <key> = <value>  (<source>): <why>`.
 */
export function standingCompromises(c: Effective): string[] {
  const { defaults, profile, project } = c.layers;
  const size = sizeOf(c);
  const out: string[] = [];
  for (const layer of [defaults, profile, project]) {
    if (layer === undefined) continue;
    for (const [line, value] of layer.entries) {
      const def = definition(line);
      let source = layer.source;
      if (def?.kind === "stages") source = `stage:${def.name}@${layer.source}`;
      else if (def?.kind === "shapes") source = `shape:${def.name}`;
      else if (def?.kind === "sizes" && def.name === size?.name) source = `size:${def.name}@${size.source}`;
      else if (def) continue;
      const key = def ? def.inner : line;
      const why = compromiseOf(key, value, defaults);
      if (why !== undefined) out.push(`standing-compromise: ${key} = ${value}  (${source}): ${why}`);
    }
  }
  return [...out, ...effectivePairs(c)];
}

/**
 * For a reserve key (`RESERVE_KEYS`), the first of `reserveOutsideProfile`'s problems.
 * For any other `PROFILE_ONLY` key, or a line of an engine's model table (`model-table-outside-profile`), set
 * anywhere but the profile itself, to a value that isn't empty, the problem line `validate` reports, as
 * `<code>: <key> = <value>  (<source>) — <why>`; else undefined. `parallel.mode`'s rule is on the
 * value (S30): `auto` from anywhere but the profile itself is `parallel-outside-profile`, and `off`
 * may come from any layer, since it only narrows.
 */
export function profileOnlyProblem(c: Effective, key: string): string | undefined {
  if (RESERVE_KEYS.includes(key)) return reserveOutsideProfile(c.layers, key)[0];
  const entry = c.values.get(key);
  const code =
    key === "parallel.mode"
      ? entry?.value === "auto"
        ? "parallel-outside-profile"
        : undefined
      : (PROFILE_ONLY.get(key) ?? (TABLE_KEY.test(key) ? "model-table-outside-profile" : undefined));
  if (code === undefined || entry === undefined || entry.value.trim() === "" || entry.source === "profile") {
    return undefined;
  }
  return (
    `${code}: ${key} = ${shownValue(key, entry.value)}  (${entry.source}) — it is honoured only from the owner's profile, ` +
    "~/.config/software-factory/profile.md, never a stage line: the owner adds it there"
  );
}

/** Where a layer's lines are written, for a problem to name. */
const LAYER_FILE: Readonly<Record<string, string>> = {
  defaults: "the plugin's defaults/factory.md",
  profile: "~/.config/software-factory/profile.md",
  project: "the project's factory.md",
};

/**
 * `reserve-outside-profile` (spec 5.6.7, 6.1, 6.2): each line of a reserve key outside the profile's
 * top level and the defaults' — a project line, plain or a stage line, and a stage line of any stage
 * at the profile or the defaults, a latent one included — as `<code>: <key> = <value>  (<source>) —
 * <why>`, the source naming the layer and stage. An empty value counts too.
 */
function reserveOutsideProfile(layers: Effective["layers"], key: string): string[] {
  const out: string[] = [];
  for (const layer of [layers.defaults, layers.profile, layers.project]) {
    if (layer === undefined) continue;
    for (const [line, value] of layer.entries) {
      const def = definition(line);
      const stage = def?.kind === "stages" && def.inner === key ? def.name : undefined;
      const own = line === key && layer.source === "project";
      if (stage === undefined && !own) continue;
      const source = stage === undefined ? layer.source : `stage:${stage}@${layer.source}`;
      out.push(
        `reserve-outside-profile: ${key} = ${value}  (${source}) — a line of ${LAYER_FILE[layer.source] ?? layer.source}; ` +
          "the reserve is honoured only from the owner's profile's own lines, ~/.config/software-factory/profile.md, " +
          "never a project's or a stage line: the owner moves it there",
      );
    }
  }
  return out;
}

/** The reserve's settings (spec 5.6.7): its threshold, its engines and Claude's account. */
export type ReserveSettings = { at: number | "off"; engines: readonly string[]; account: AccountSetting };

/**
 * The reserve's settings, from the profile's top level or the defaults' (80%, every registered
 * engine, `auto`, when neither has a line). `all` is every engine of `engines`, in its order. A
 * reserve line anywhere else throws `reserve-outside-profile`, and a bad value `bad-value`, as
 * `validate` reports them; the runner stops on either.
 */
export function reserveSettings(c: Effective, engines: readonly Engine[]): ReserveSettings {
  for (const key of RESERVE_KEYS) {
    const outside = reserveOutsideProfile(c.layers, key)[0];
    if (outside !== undefined) throw new FactoryError("reserve-outside-profile", outside, 65);
  }
  const line = (key: string, fallback: string): string => {
    const entry = c.values.get(key);
    const value = entry?.value ?? fallback;
    const code = settingProblem(key, value, [], [], engines);
    if (code !== undefined) {
      throw new FactoryError(code === "unknown-engine" ? code : "bad-value", `${code}: ${key} = ${value}  (${entry?.source ?? "defaults"})`, 65);
    }
    return value;
  };
  const at = line("reserve.at", "80%");
  const named = line("reserve.engines", "all");
  const account = line("engines.claude.account", "auto");
  return {
    at: at === "off" ? "off" : Number(at.slice(0, -1)),
    engines: named === "all" ? engines.map((e) => e.name) : named.split(",").map((n) => n.trim()),
    account: member(ACCOUNT_VALUES, account) ? account : "auto",
  };
}

/**
 * `factory-config check`'s notes, printed after the problems (R102): each `note renamed-level`, each
 * `note renamed-key: <from> → <to>  (<source>)`, one `note effort-unverified: <table key> = <id>`
 * per table line an enabled role uses whose id has no verified efforts, in key order, then the
 * parallel notes (`parallelNotes`). `note shape-unbarred`, and one
 * `note bar-role-added: roles/<name>.add.md  (workspace): <n> lines added to a library role` (`1 line`
 * for one; `<n>` counts the lines the runner appends, after `composePrompt`'s trim) per additions file
 * the runner appends (`additionsOf`; one `roleFileProblems` refuses gets none), come before
 * `effort-unverified`.
 */
export function configNotes(c: Effective, engines: readonly Engine[]): string[] {
  const notes = [
    ...c.renamed.map((r) => `note renamed-level: ${r.key} = ${r.from} → ${r.to}  (${r.source})`),
    ...c.renamedKeys.map((r) => `note renamed-key: ${r.from} → ${r.to}  (${r.source})`),
  ];
  const shape = c.values.get("shape");
  if (shape !== undefined && (shape.value === "prototype" || shape.value === "tool")) {
    notes.push(`note shape-unbarred: shape = ${shape.value}  (${shape.source}): since 0.5.0 a shape turns no check off`);
  }
  for (const role of ADDS_TO) {
    const added = readAdditions(c.workspace, role);
    if (added === undefined || typeof added === "string") continue;
    const n = `${added.lines} ${added.lines === 1 ? "line" : "lines"}`;
    notes.push(`note bar-role-added: roles/${role}.add.md  (workspace): ${n} added to a library role`);
  }
  const unverified = new Map<string, string>();
  for (const { engine, model, id } of enginesOfRoles(c, engines)) {
    if (!engine.modelTable || id === undefined || engine.effortsFor(id) !== undefined) continue;
    unverified.set(tableKey(engine.name, model.value), id);
  }
  const keys = [...unverified.keys()].sort(byKey);
  return [
    ...notes,
    ...keys.map((key) => `note effort-unverified: ${key} = ${unverified.get(key) ?? ""}`),
    ...parallelNotes(c),
  ];
}

/**
 * The parallel notes (spec 6.2): `parallel-off` for a builders cap above 1 while the mode is `off`
 * (the runner holds committing runs to one); `parallel-narrow` for `auto` with one builder honoured;
 * under `auto` only, `parallel-clamped` for each cap above its ceiling, with the line that set it and
 * the ceiling's own source. A cap that isn't 1 to 9 gets no note: `validate` reports it.
 */
function parallelNotes(c: Effective): string[] {
  const notes: string[] = [];
  const builders = c.values.get("parallel.builders");
  const auto = parallelMode(c) === "auto";
  if (!auto && builders && isDigit(builders.value) && Number(builders.value) > 1) {
    notes.push(`note parallel-off: parallel.builders = ${builders.value}  (${builders.source})`);
  }
  if (auto && honouredCap(c, "parallel.builders").value === 1) {
    notes.push(`note parallel-narrow: parallel.mode = auto  (profile)`);
  }
  if (!auto) return notes;
  for (const key of CAP_KEYS) {
    const honoured = honouredCap(c, key);
    const entry = c.values.get(key);
    if (!honoured.clamped || entry === undefined) continue;
    notes.push(
      `note parallel-clamped: ${key} = ${entry.value}  (${entry.source}), honoured ${honoured.value}  (${honoured.source})`,
    );
  }
  return notes;
}

/**
 * The built-in roles, plus every `roles/<name>.md` in the plugin and the workspace (but `_` files,
 * and additions files, `<name>.add.md`, which are never a role of their own: `isRoleFile`).
 */
export function knownRoles(workspace: string, l: Layout): string[] {
  const names = new Set(ROLES);
  for (const dir of [join(l.pluginRoot, "roles"), join(workspace, "roles")]) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (isRoleFile(file)) names.add(file.slice(0, -".md".length));
    }
  }
  return [...names].sort();
}

/** Whether a file of a `roles/` folder is a role's: `<name>.md`, but a `_` file or an additions file. */
export function isRoleFile(file: string): boolean {
  return file.endsWith(".md") && !file.startsWith("_") && !file.toLowerCase().endsWith(".add.md");
}

/** The library roles that make, and so may take a workspace's additions (spec 5.1.4); every other one judges. */
export const ADDS_TO: readonly string[] = ["architect", "builder"];
/** The line the runner puts between a library role's body and the workspace's additions. */
export const ADDED_HEADING = "## Added by this workspace";
/** The most an additions file may hold, in bytes. */
const ADDITIONS_MAX = 16 * 1024;
const PLAIN_FILE = "an additions file is a plain file";

/** What a `Stats` is, for a refusal: a link, a folder, a second name, or not a plain file. */
function notPlain(st: Stats): string | undefined {
  if (st.isSymbolicLink()) return `it is a link; ${PLAIN_FILE}`;
  if (st.isDirectory()) return `it is a folder; ${PLAIN_FILE}`;
  if (!st.isFile()) return `it isn't a plain file; ${PLAIN_FILE}`;
  if (st.nlink !== 1) return `it has a second name (a hard link); ${PLAIN_FILE}`;
  return undefined;
}

/**
 * `roles/<role>.add.md` of the workspace, read: undefined when there is none, else its text and
 * the count of the lines the runner appends (its text trimmed, as `composePrompt` does), or why it is refused (a link, a folder, a second name, over 16 KB, not UTF-8, empty,
 * or with front matter). The file is opened `O_NOFOLLOW | O_NONBLOCK` and checked again once open,
 * so a link put in its place after the `lstat` is refused, and a pipe can't hang the read.
 */
function readAdditions(workspace: string, role: string): { text: string; lines: number } | string | undefined {
  const path = join(workspace, "roles", `${role}.add.md`);
  let st: Stats;
  try {
    st = lstatSync(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "error";
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    return `it can't be read (${code})`;
  }
  const why = notPlain(st);
  if (why !== undefined) return why;
  let bytes: Buffer;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "error";
    if (code === "ELOOP") return `it is a link; ${PLAIN_FILE}`;
    return `it can't be read (${code})`;
  }
  try {
    const open = fstatSync(fd);
    const again = notPlain(open);
    if (again !== undefined) return again;
    if (open.size > ADDITIONS_MAX) return "it is over 16 KB";
    bytes = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
  if (bytes.length > ADDITIONS_MAX) return "it is over 16 KB";
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return "it isn't UTF-8";
  }
  if (text.trim() === "") return "it is empty; remove it";
  if (/^\uFEFF?---[ \t]*\r?(?:\n|$)/.test(text)) {
    return "it holds front matter; an additions file is plain Markdown";
  }
  return { text, lines: text.trim().split(/\r?\n/).length };
}

/**
 * The workspace's additions to a library role that makes (`ADDS_TO`), `roles/<role>.add.md`, which
 * the runner appends after the plugin's body under `ADDED_HEADING`: its text and line count, or
 * undefined for another role or when there is none. Throws `bad-role` (65) for a file
 * `roleFileProblems` refuses: `validate` reports it first, and every run is `bad-config` until then.
 */
export function additionsOf(workspace: string, role: string): { text: string; lines: number } | undefined {
  if (!ADDS_TO.includes(role)) return undefined;
  const added = readAdditions(workspace, role);
  if (typeof added !== "string") return added;
  throw new FactoryError("bad-role", `role file ${join(workspace, "roles", `${role}.add.md`)}: ${added}`, 65);
}

/**
 * The standing compromises of the workspace's `roles/` folder (spec 5.1.4, 6.2), listed with `lstat`
 * (a file counts as a library role's when the file system's own lookup of that role's name finds it,
 * so a case or `ſ` fold is caught, or when its name lowercased is that role's), each as
 * `standing-compromise: roles/<file>  (workspace): <why>`: a workspace file named for a library role
 * (`ROLES`, and every `roles/<name>.md` of the plugin), whatever it is or holds; an additions file,
 * `<name>.add.md`, for a role that judges or a name that is no library role's; and one for the
 * architect or the builder that `readAdditions` refuses. A custom role's own file is the workspace's.
 */
export function roleFileProblems(workspace: string, pluginRoot: string): string[] {
  let files: string[];
  try {
    files = readdirSync(join(workspace, "roles"));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw e;
  }
  const library = new Set(ROLES);
  const plugin = join(pluginRoot, "roles");
  if (existsSync(plugin)) {
    for (const file of readdirSync(plugin)) if (isRoleFile(file)) library.add(file.slice(0, -".md".length));
  }
  // The file system's own lookup finds a file for a library role's name (APFS folds `ſ` to `s`,
  // which `toLowerCase` doesn't); each listed file it finds is matched by its device and inode.
  const dir = join(workspace, "roles");
  const idOf = (st: Stats): string => `${st.dev}:${st.ino}`;
  const found = (file: string): string | undefined => {
    const st = lstatSync(join(dir, file), { throwIfNoEntry: false });
    return st === undefined ? undefined : idOf(st);
  };
  const copies = new Set<string>();
  const added = new Map<string, string>();
  for (const role of library) {
    const own = found(`${role}.md`);
    if (own !== undefined) copies.add(own);
    const add = found(`${role}.add.md`);
    if (add !== undefined) added.set(add, role);
  }
  const out: string[] = [];
  for (const file of files.sort()) {
    const id = found(file);
    const name = file.toLowerCase();
    const stem = name.endsWith(".md") ? name.slice(0, -".md".length) : name;
    let why: string | undefined;
    const addsTo = id === undefined ? undefined : added.get(id);
    if ((id !== undefined && copies.has(id)) || (name.endsWith(".md") && library.has(stem))) {
      why = "a workspace can't replace a library role; remove it, and put a lesson for the role in memory";
    } else if (addsTo !== undefined || (name.endsWith(".add.md") && library.has(stem.slice(0, -".add".length)))) {
      const role = addsTo ?? stem.slice(0, -".add".length);
      if (!ADDS_TO.includes(role)) {
        why = "only the architect and the builder take additions; remove it, and put a lesson for the role in memory";
      } else {
        const read = readAdditions(workspace, role);
        if (typeof read === "string") why = read;
      }
    } else if (name.endsWith(".add.md") && !name.startsWith("_")) {
      const role = escapeControls(stem.slice(0, -".add".length));
      why = `${role} is no library role; a custom role is edited in its own file, roles/${role}.md`;
    }
    if (why !== undefined) out.push(`standing-compromise: roles/${escapeControls(file)}  (workspace): ${why}`);
  }
  return out;
}

/**
 * A role's settings for a run, its engine's name among them (`claude` when no line names one).
 * `fableFallback` is true when the Fable rule moved its model (its source is `FALLBACK_SOURCE`'s,
 * R100). Throws (exit 65) when the model is below the floor or a line is missing.
 */
export function roleConfig(
  c: Effective,
  role: string,
): { name: string; enabled: boolean; model: string; effort: Effort; engine: string; fableFallback: boolean } {
  const get = (attr: string): string | undefined => c.values.get(`roles.${role}.${attr}`)?.value;
  const model = get("model");
  const effort = get("effort");
  const enabled = get("enabled") ?? "true";
  const fableFallback = FALLBACK_SOURCE.test(c.values.get(`roles.${role}.model`)?.source ?? "");
  if (model === undefined || effort === undefined) {
    throw new FactoryError("role-unset", `roles.${role} has no model or no effort`, 65);
  }
  if (!ALLOWED_MODEL.test(model)) {
    throw new FactoryError("model-below-floor", `roles.${role}.model is ${model}, below the floor`, 65);
  }
  if (!member(EFFORTS, effort)) throw new FactoryError("bad-value", `roles.${role}.effort is ${effort}`, 65);
  if (!isBool(enabled)) throw new FactoryError("bad-value", `roles.${role}.enabled is ${enabled}`, 65);
  return { name: role, enabled: enabled === "true", model, effort, engine: engineOf(c.values, role), fableFallback };
}

/**
 * A role's time cap in minutes (spec 5.1): its own `roles.<role>.timeout-minutes`, else
 * `timeout.minutes`, else 120. Throws (exit 65) when the line that applies isn't 1 to 999.
 */
export function roleTimeout(c: Effective, role: string): number {
  for (const key of [`roles.${role}.timeout-minutes`, "timeout.minutes"]) {
    const value = c.values.get(key)?.value;
    if (value === undefined) continue;
    if (!isMinutes(value)) throw new FactoryError("bad-value", `${key} is ${value}`, 65);
    return Number(value);
  }
  return 120;
}

/**
 * A role's stall limit in minutes (spec 5.6.2), and where it came from: its own
 * `roles.<role>.stall-minutes` (`from` names that key and its source), else `stall.minutes` (`from`
 * is its source), else 15 from the defaults. Throws (exit 65) when the line that applies isn't 1 to 999.
 */
export function roleStall(c: Effective, role: string): { minutes: number; from: string } {
  const own = `roles.${role}.stall-minutes`;
  for (const key of [own, "stall.minutes"]) {
    const line = c.values.get(key);
    if (line === undefined) continue;
    if (!isMinutes(line.value)) throw new FactoryError("bad-value", `${key} is ${line.value}`, 65);
    return { minutes: Number(line.value), from: key === own ? `${key}@${line.source}` : line.source };
  }
  return { minutes: 15, from: "defaults" };
}

/** A run's budget (spec 5.6.3): its cap, its unit, and the key and source it came from (`roles.builder.run-budget@profile`). */
export type Budget = { cap: number; unit: BudgetUnit; from: string };

/** A `run-budget` line's key, plain (a stage line's prefix taken off): `roles.<role>.` or `engines.<engine>.`. */
const RUN_BUDGET_KEY = /^(roles|engines)\.([^.]+)\.run-budget$/;
const BUDGET_OWNER = "a run's budget is the owner's, set in the profile, and a project line may only lower it";

/** A `run-budget` value: `none`, or `<n> <unit>` with `n` 1 to 9999999999 written plainly; undefined when it is neither. */
function parseBudget(v: string): { cap: number; unit: BudgetUnit } | "none" | undefined {
  if (v === "none") return "none";
  const m = /^([1-9]\d{0,9}) ([a-z-]+)$/.exec(v);
  const unit = BUDGET_UNITS.find((u) => u === m?.[2]);
  return m === null || unit === undefined ? undefined : { cap: Number(m[1]), unit };
}
const isBudget = (v: string): boolean => parseBudget(v) !== undefined;

/** `line`'s value as a budget, with `from` its key and source; undefined for no line, `none` or a bad value. */
function budgetOf(key: string, line: { value: string; source: string } | undefined): Budget | undefined {
  if (line === undefined) return undefined;
  const b = parseBudget(line.value);
  return b === undefined || b === "none" ? undefined : { ...b, from: `${key}@${line.source}` };
}

/**
 * A role's budget (spec 5.6.3): its `roles.<role>.run-budget` line, else its effective engine's
 * `engines.<engine>.run-budget`; `none`, or no line, is no budget. A bad value throws `bad-value` (65).
 */
export function roleBudget(c: Effective, role: string): Budget | undefined {
  const own = `roles.${role}.run-budget`;
  const key = c.values.has(own) ? own : `engines.${engineOf(c.values, role)}.run-budget`;
  const line = c.values.get(key);
  if (line === undefined) return undefined;
  if (!isBudget(line.value)) throw new FactoryError("bad-value", `${key} is ${line.value}`, 65);
  return budgetOf(key, line);
}

/** The profile's own line for `key` under `stage`: its stage line, else its plain line. */
function profileLine(profile: Layer | undefined, key: string, stage: string | undefined): { value: string; source: string } | undefined {
  if (profile === undefined) return undefined;
  const staged = stage === undefined ? undefined : profile.entries.get(`stages.${stage}.${key}`);
  if (staged !== undefined) return { value: staged, source: `stage:${stage ?? ""}@${profile.source}` };
  const own = profile.entries.get(key);
  return own === undefined ? undefined : { value: own, source: profile.source };
}

/**
 * The budget the owner's profile alone gives `role` on `engine` (spec 5.6.3, S57): the profile's role
 * line over its engine line, each a stage line of `stage` (the project's, by default) over the plain
 * one; `none`, a bad value or no line is none. The defaults and the project count for nothing here.
 */
export function profileBudget(
  layers: Effective["layers"],
  role: string,
  engine: string,
  stage: string | undefined = layers.project.entries.get("stage"),
): Budget | undefined {
  for (const key of [`roles.${role}.run-budget`, `engines.${engine}.run-budget`]) {
    const line = profileLine(layers.profile, key, stage);
    if (line !== undefined) return budgetOf(key, line);
  }
  return undefined;
}

/** `show`'s note on a project's budget line (spec 6.3): `the profile's <n>` (its unit added when it differs), or `the profile's none`. */
export function profileBudgetNote(c: Effective, key: string): string | undefined {
  const m = RUN_BUDGET_KEY.exec(key);
  const entry = c.values.get(key);
  if (m === null || entry === undefined || !(entry.source === "project" || entry.source.endsWith("@project"))) {
    return undefined;
  }
  const name = m[2] ?? "";
  const stage = c.layers.project.entries.get("stage");
  const p =
    m[1] === "roles"
      ? profileBudget(c.layers, name, engineOf(c.values, name), stage)
      : budgetOf(key, profileLine(c.layers.profile, key, stage));
  if (p === undefined) return "the profile's none";
  const own = parseBudget(entry.value);
  return `the profile's ${p.cap}${own !== undefined && own !== "none" && own.unit === p.unit ? "" : ` ${p.unit}`}`;
}

/** Each `run-budget` line of `layer`, plain or a stage line of any stage, with its plain key and source. */
function budgetLines(layer: Layer): { key: string; value: string; source: string; stage?: string; target: [string, string] }[] {
  const out: { key: string; value: string; source: string; stage?: string; target: [string, string] }[] = [];
  for (const [line, value] of layer.entries) {
    const def = definition(line);
    if (def !== undefined && def.kind !== "stages") continue;
    const key = def ? def.inner : line;
    const m = RUN_BUDGET_KEY.exec(key);
    if (m === null) continue;
    const target: [string, string] = [m[1] ?? "", m[2] ?? ""];
    if (def) out.push({ key, value, source: `stage:${def.name}@${layer.source}`, stage: def.name, target });
    else out.push({ key, value, source: layer.source, target });
  }
  return out;
}

/**
 * `budget-outside-profile` (spec 5.6.3, 6.2, S57): each project line, plain or a stage line of any
 * stage, that says `none`, or that gives a role it reaches (a role's line, that role; an engine's,
 * every role whose effective engine it is) a budget above the one the profile alone gives it, in
 * another unit, or where the profile alone gives none. A stage line is held to the profile under its
 * stage; a plain line to the profile under every stage, since the project may move to any. A line
 * whose value is bad is left to its `bad-value`.
 */
function budgetOutsideProfile(c: Effective): string[] {
  const out: string[] = [];
  const current = c.layers.project.entries.get("stage");
  for (const { key, value, source, stage, target } of budgetLines(c.layers.project)) {
    const budget = parseBudget(value);
    if (budget === undefined) continue;
    const head = `budget-outside-profile: ${key} = ${value}  (${source}) — `;
    if (budget === "none") {
      out.push(`${head}a project line can't remove a budget: ${BUDGET_OWNER}`);
      continue;
    }
    const [kind, name] = target;
    const roles = kind === "roles" ? [name] : [...rolesNamed(c)].filter((r) => engineOf(c.values, r) === name).sort(byKey);
    const stages = stage !== undefined ? [stage] : [...new Set([current, ...STAGES])];
    const refused: string[] = [];
    for (const role of roles) {
      const engine = kind === "roles" ? engineOf(c.values, role) : name;
      for (const s of stages) {
        const p = profileBudget(c.layers, role, engine, s);
        if (p !== undefined && p.unit === budget.unit && budget.cap <= p.cap) continue;
        refused.push(`${role} (the profile's ${p === undefined ? "none" : `${p.cap} ${p.unit}, ${p.from}`})`);
        break;
      }
    }
    if (refused.length === 0) continue;
    out.push(
      `${head}above the budget the profile alone gives, in another unit, or where it gives none, for ` +
        `${refused.join(", ")}: ${BUDGET_OWNER}`,
    );
  }
  return out;
}

/**
 * `budget-unmetered` (spec 5.6.3, 6.2): each `run-budget` line, at any layer, plain or a stage line of
 * any stage, in a unit its engine's `metered` lacks (a role's line, the role's effective engine), named
 * with the units it meters, or that it meters none yet. A budget is never set and silently not held.
 */
function budgetUnmetered(c: Effective, engines: readonly Engine[]): string[] {
  const out: string[] = [];
  const { defaults, profile, project } = c.layers;
  for (const layer of [defaults, profile, project]) {
    if (layer === undefined) continue;
    for (const { key, value, source, target } of budgetLines(layer)) {
      const budget = parseBudget(value);
      if (budget === undefined || budget === "none") continue;
      const [kind, name] = target;
      const engine = engines.find((e) => e.name === (kind === "roles" ? engineOf(c.values, name) : name));
      if (engine === undefined || engine.metered.includes(budget.unit)) continue;
      const meters = engine.metered.length === 0 ? "none yet" : engine.metered.join(", ");
      out.push(`budget-unmetered: ${key} = ${value}  (${source}) — ${engine.name} meters ${meters}`);
    }
  }
  return out;
}

/** Every gate's value. Throws (exit 65) when one is unset or not one of its values. */
export function gates(c: Effective): Record<Gate, string> {
  const one = (gate: Gate): string => {
    const value = c.values.get(`gates.${gate}`)?.value;
    if (value === undefined) throw new FactoryError("gate-unset", `gates.${gate} is unset`, 65);
    if (!GATE_VALUES[gate].includes(value)) throw new FactoryError("bad-value", `gates.${gate} is ${value}`, 65);
    return value;
  };
  return {
    design: one("design"),
    plan: one("plan"),
    scenarios: one("scenarios"),
    intent: one("intent"),
    "milestone-summary": one("milestone-summary"),
    merge: one("merge"),
    "new-feature": one("new-feature"),
  };
}
