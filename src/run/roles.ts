import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ADDED_HEADING, additionsOf, isRoleFile } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { ROLE_NAME } from "./args.ts";

export type RoleKind = "builder" | "reviewer" | "writer";
export type Clearance = "open" | "hidden";

/** A role prompt file: its frontmatter, and the body that follows it. */
export interface RolePrompt {
  name: string;
  path: string;
  kind: RoleKind;
  clearance: Clearance;
  commits: boolean;
  body: string;
  /** The line of the file the body starts on, from 1. */
  bodyLine: number;
  /** `extends: <role>`, when the file has it: the role whose body comes before this one's. */
  extends?: string;
  /** The role it extends, as `resolveRole` found it (one level only). */
  base?: RolePrompt;
  /**
   * The workspace's additions to a library architect or builder (`roles/<name>.add.md`, spec 5.1.4),
   * which `composePrompt` puts after the body under `ADDED_HEADING`: the file, its text, and the
   * line of the file that text starts on, from 1.
   */
  added?: { path: string; text: string; line: number };
}

export const KINDS: readonly RoleKind[] = ["builder", "reviewer", "writer"];
const CLEARANCES: readonly Clearance[] = ["open", "hidden"];

function badRole(path: string, why: string): FactoryError {
  return new FactoryError("bad-role", `role file ${path}: ${why}`, 65);
}

function oneOf<T extends string>(values: readonly T[], s: string | undefined): s is T {
  return values.some((v) => v === s);
}

/**
 * How a role file is read: `run` checks it all; `clearance` all but the rule that `commits: true`
 * needs `kind: builder`, for the checks that judge a file by its clearance alone (`preflight`'s
 * prompt-leak and run-folder checks). That rule decides what a run may do, never what stays
 * hidden, so a file it refuses keeps the clearance it says.
 */
export type RoleRead = "run" | "clearance";

/**
 * Parses a role file: a `---` frontmatter of `key: value` lines (`name`, `kind`, `clearance` and
 * `commits` required, `extends` optional, other keys ignored), then the body. `commits: true` needs
 * `kind: builder`, unless `read` is `clearance`. Throws `bad-role` (exit 65).
 */
export function parseRoleFile(text: string, path: string, read: RoleRead = "run"): RolePrompt {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m || m[1] === undefined) throw badRole(path, "no frontmatter");
  const fields = new Map<string, string>();
  for (const line of m[1].split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const kv = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*?)\s*$/.exec(line);
    if (!kv || kv[1] === undefined || kv[2] === undefined) throw badRole(path, "a frontmatter line is not key: value");
    if (fields.has(kv[1])) throw badRole(path, `${kv[1]} is set twice`);
    fields.set(kv[1], kv[2]);
  }
  const name = fields.get("name");
  const kind = fields.get("kind");
  const clearance = fields.get("clearance");
  const commits = fields.get("commits");
  if (!name || !ROLE_NAME.test(name)) throw badRole(path, "name is missing or not a role name");
  if (!oneOf(KINDS, kind)) throw badRole(path, `kind must be one of ${KINDS.join("|")}`);
  if (!oneOf(CLEARANCES, clearance)) throw badRole(path, `clearance must be one of ${CLEARANCES.join("|")}`);
  if (commits !== "true" && commits !== "false") throw badRole(path, "commits must be true or false");
  if (read === "run" && commits === "true" && kind !== "builder") {
    throw badRole(path, "commits: true needs kind: builder");
  }
  const ext = fields.get("extends");
  if (ext !== undefined && !ROLE_NAME.test(ext)) throw badRole(path, "extends is not a role name");
  // Leading lines of whitespace alone (a form feed or a no-break space included), as trim() sees it.
  const body = text.slice(m[0].length).replace(/^(?:[^\S\n]*\n)+/, "");
  const bodyLine = text.slice(0, text.length - body.length).split("\n").length;
  const prompt: RolePrompt = { name, path, kind, clearance, commits: commits === "true", body, bodyLine };
  if (ext !== undefined) prompt.extends = ext;
  return prompt;
}

/**
 * Whether a role (or a run record's `kind` and `commits`) commits: a builder, or a role that says
 * it commits. Such a run counts under `parallel.builders`.
 */
export function committing(role: Pick<RolePrompt, "kind" | "commits">): boolean {
  return role.kind === "builder" || role.commits;
}

/**
 * The role's prompt: the workspace's `roles/<role>.md` if there is one, else the plugin's. A role
 * that `extends` another gets it as `base`, found the same way, so a project's override of the
 * extended role reaches it too. Throws (exit 65):
 * - `unknown-role` when neither file exists, and `bad-role` when one can't be read or names
 *   another role
 * - `extends-self`, `extends-missing` (no file for the extended role), `extends-chain` (the extended
 *   role extends another: one level only), or `extends-hidden` (an open role extending a hidden
 *   one, whose text an open worker must never get)
 *
 * Each file is read as `read` says (`RoleRead`). For a run (`read` `run`), a library architect or
 * builder gets the workspace's additions as `added` (`additionsOf`, which throws `bad-role` for a file
 * `validate` reports); a role that `extends` one never does, since its `base` is found without them.
 */
export function resolveRole(role: string, workspace: string, pluginRoot: string, read: RoleRead = "run"): RolePrompt {
  return withAdditions(resolveFiles(role, workspace, pluginRoot, read), workspace, read);
}

/** `resolveRole` without the additions: the role's file and the one it extends. */
function resolveFiles(role: string, workspace: string, pluginRoot: string, read: RoleRead): RolePrompt {
  const prompt = findRole(role, workspace, pluginRoot, read);
  const ext = prompt.extends;
  if (ext === undefined) return prompt;
  const refuse = (code: string, why: string): FactoryError =>
    new FactoryError(code, `role file ${prompt.path}: ${why}`, 65);
  if (ext === role) throw refuse("extends-self", `${role} extends itself`);
  let base: RolePrompt;
  try {
    base = findRole(ext, workspace, pluginRoot, read);
  } catch (e) {
    if (!(e instanceof FactoryError) || e.code !== "unknown-role") throw e;
    throw refuse("extends-missing", `no role file for ${ext}, which it extends`);
  }
  if (base.extends !== undefined) {
    throw refuse("extends-chain", `${ext}, which it extends, extends ${base.extends}: one level only`);
  }
  if (prompt.clearance === "open" && base.clearance === "hidden") {
    throw refuse("extends-hidden", `an open role can't extend ${ext}, a hidden one`);
  }
  return { ...prompt, base };
}

/** `prompt` with the workspace's additions to it, when it takes some (`additionsOf`) and `read` is `run`. */
function withAdditions(prompt: RolePrompt, workspace: string, read: RoleRead): RolePrompt {
  if (read !== "run") return prompt;
  const added = additionsOf(workspace, prompt.name);
  if (added === undefined) return prompt;
  const lead = /^(?:[^\S\n]*\n)*/.exec(added.text)?.[0] ?? "";
  const line = lead.split("\n").length;
  return { ...prompt, added: { path: join(workspace, "roles", `${prompt.name}.add.md`), text: added.text, line } };
}

/** The role file at `path`, read and parsed; `bad-role` (65) when it can't be read or names another role. */
function readRole(path: string, role: string, read: RoleRead): RolePrompt {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw badRole(path, `it can't be read (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
  const prompt = parseRoleFile(text, path, read);
  if (prompt.name !== role) throw badRole(path, `it names the role ${prompt.name}`);
  return prompt;
}

/**
 * `resolveRole`, without following `extends`. A workspace file that overrides one of the plugin's
 * roles keeps that role's clearance (`clearance-changed`, 65): an open role turned hidden would get
 * hidden inputs, and a hidden one turned open would lose its own.
 */
function findRole(role: string, workspace: string, pluginRoot: string, read: RoleRead): RolePrompt {
  if (!ROLE_NAME.test(role)) throw new FactoryError("unknown-role", `not a role name: ${role}`, 65);
  const own = join(workspace, "roles", `${role}.md`);
  const plugin = join(pluginRoot, "roles", `${role}.md`);
  const pluginRole = (): RolePrompt | undefined => (existsSync(plugin) ? readRole(plugin, role, read) : undefined);
  if (!existsSync(own) || own === plugin) {
    const found = pluginRole();
    if (found) return found;
    throw new FactoryError("unknown-role", `no role file for ${role} in the workspace's or the plugin's roles/`, 65);
  }
  const prompt = readRole(own, role, read);
  const original = pluginRole();
  if (original && original.clearance !== prompt.clearance) {
    const why = `it makes the plugin's ${original.clearance} role ${role} ${prompt.clearance}`;
    throw new FactoryError("clearance-changed", `role file ${own}: ${why}; an override keeps its clearance`, 65);
  }
  return prompt;
}

/**
 * The roles whose prompt, as `resolveRole` finds it, has `kind: builder`: every `roles/<name>.md` of
 * the plugin and the workspace (but `_` files and additions files, `isRoleFile`) is looked at. A role
 * whose file can't be resolved is left out: its kind is unknown, and its runs are refused anyway. An
 * additions file, which changes no kind, isn't read.
 */
export function builderRoles(workspace: string, pluginRoot: string): string[] {
  const names = new Set<string>();
  for (const dir of [join(pluginRoot, "roles"), join(workspace, "roles")]) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (isRoleFile(file)) names.add(file.slice(0, -".md".length));
    }
  }
  const builders: string[] = [];
  for (const name of [...names].sort()) {
    try {
      if (resolveFiles(name, workspace, pluginRoot, "run").kind === "builder") builders.push(name);
    } catch (e) {
      if (!(e instanceof FactoryError)) throw e;
    }
  }
  return builders;
}

/**
 * The worker's system prompt: the common text, then the extended role's body (if any), then the
 * role's own, then, for a role with `added`, `ADDED_HEADING` and the additions, each after a blank
 * line. A role whose `extends` `resolveRole` hasn't followed throws `internal-error`: its prompt
 * would silently lack the extended text.
 */
export function composePrompt(common: string, role: RolePrompt): string {
  if (role.extends !== undefined && role.base?.name !== role.extends) {
    throw new FactoryError("internal-error", `role ${role.name} extends ${role.extends}, which wasn't resolved`);
  }
  const bodies = [...(role.base ? [role.base.body] : []), role.body].map((b) => b.trim());
  if (role.added) bodies.push(ADDED_HEADING, role.added.text.trim());
  return `${common.trimEnd()}\n\n${bodies.join("\n\n")}\n`;
}

/**
 * Where each line of `composePrompt(common, role)` comes from, in order: `<file>:<line>`, or `""`
 * for a line `composePrompt` adds (a blank line between the parts and at the end, and
 * `ADDED_HEADING`). `commonPath` is the common text's file.
 */
export function promptSources(commonPath: string, common: string, role: RolePrompt): string[] {
  const lines = (path: string, text: string, first: number): string[] =>
    text.split(/\r?\n/).map((_, i) => `${path}:${first + i}`);
  const parts = [lines(commonPath, common.trimEnd(), 1)];
  for (const r of [...(role.base ? [role.base] : []), role]) parts.push([""], lines(r.path, r.body.trim(), r.bodyLine));
  if (role.added) parts.push(["", "", ""], lines(role.added.path, role.added.text.trim(), role.added.line));
  return [...parts.flat(), ""];
}
