import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
}

const KINDS: readonly RoleKind[] = ["builder", "reviewer", "writer"];
const CLEARANCES: readonly Clearance[] = ["open", "hidden"];

function badRole(path: string, why: string): FactoryError {
  return new FactoryError("bad-role", `role file ${path}: ${why}`, 65);
}

function oneOf<T extends string>(values: readonly T[], s: string | undefined): s is T {
  return values.some((v) => v === s);
}

/**
 * Parses a role file: a `---` frontmatter of `key: value` lines (`name`, `kind`, `clearance` and
 * `commits` required, other keys ignored), then the body. Throws `bad-role` (exit 65).
 */
export function parseRoleFile(text: string, path: string): RolePrompt {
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
  const body = text.slice(m[0].length).replace(/^(?:[ \t]*\r?\n)+/, "");
  return { name, path, kind, clearance, commits: commits === "true", body };
}

/**
 * The role's prompt: the workspace's `roles/<role>.md` if there is one, else the plugin's.
 * Throws `unknown-role` (exit 65) when neither exists, and `bad-role` when the file can't be read or
 * names another role.
 */
export function resolveRole(role: string, workspace: string, pluginRoot: string): RolePrompt {
  if (!ROLE_NAME.test(role)) throw new FactoryError("unknown-role", `not a role name: ${role}`, 65);
  for (const dir of [workspace, pluginRoot]) {
    const path = join(dir, "roles", `${role}.md`);
    if (!existsSync(path)) continue;
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (e) {
      throw badRole(path, `it can't be read (${(e as NodeJS.ErrnoException).code ?? "error"})`);
    }
    const prompt = parseRoleFile(text, path);
    if (prompt.name !== role) throw badRole(path, `it names the role ${prompt.name}`);
    return prompt;
  }
  throw new FactoryError("unknown-role", `no role file for ${role} in the workspace's or the plugin's roles/`, 65);
}

/** The worker's system prompt: the common text, a blank line, then the role's body. */
export function composePrompt(common: string, role: RolePrompt): string {
  return `${common.trimEnd()}\n\n${role.body.trim()}\n`;
}
