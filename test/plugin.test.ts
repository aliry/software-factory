import { test } from "node:test";
import assert from "node:assert/strict";
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function subfolders(path: string): string[] {
  const full = join(root, path);
  if (!existsSync(full)) return [];
  return readdirSync(full, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(full, entry.name));
}

function frontmatter(text: string): Map<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  const fields = new Map<string, string>();
  if (!match?.[1]) return fields;
  for (const line of match[1].split("\n")) {
    const field = /^([\w-]+):\s*(.*)$/.exec(line);
    if (field?.[1] !== undefined && field[2] !== undefined) fields.set(field[1], field[2].trim());
  }
  return fields;
}

function hookCommands(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(hookCommands);
  if (!isRecord(value)) return [];
  const own = typeof value.command === "string" ? [value.command] : [];
  return [...own, ...Object.values(value).flatMap(hookCommands)];
}

test("manifest names the plugin", () => {
  const manifest = readJson(".claude-plugin/plugin.json");
  assert.ok(isRecord(manifest));
  assert.equal(manifest.name, "software-factory");
  assert.equal(typeof manifest.version, "string");
  assert.match(String(manifest.version), /^\d+\.\d+\.\d+$/);
});

test("marketplace lists the plugin from the repo root", () => {
  const marketplace = readJson(".claude-plugin/marketplace.json");
  assert.ok(isRecord(marketplace));
  assert.equal(marketplace.name, "software-factory");
  assert.ok(Array.isArray(marketplace.plugins));
  const first: unknown = marketplace.plugins[0];
  assert.ok(isRecord(first));
  assert.equal(first.name, "software-factory");
  assert.equal(first.source, "./");
});

test("every skill has a SKILL.md with name and description frontmatter", () => {
  for (const skill of subfolders("skills")) {
    const file = join(skill, "SKILL.md");
    assert.ok(existsSync(file), `${file} is missing`);
    const fields = frontmatter(readFileSync(file, "utf8"));
    assert.ok(fields.get("name"), `${file} has no name`);
    assert.ok(fields.get("description"), `${file} has no description`);
  }
});

test("every file in bin/ is executable and starts with #!", () => {
  const bin = join(root, "bin");
  if (!existsSync(bin)) return;
  for (const name of readdirSync(bin)) {
    const file = join(bin, name);
    if (!statSync(file).isFile()) continue;
    assert.doesNotThrow(() => accessSync(file, constants.X_OK), `${file} is not executable`);
    assert.ok(readFileSync(file, "utf8").startsWith("#!"), `${file} has no #! line`);
  }
});

test("every command in hooks/hooks.json names a file that exists", () => {
  if (!existsSync(join(root, "hooks/hooks.json"))) return;
  for (const command of hookCommands(readJson("hooks/hooks.json"))) {
    const paths = [...command.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s"']+)/g)].map((m) => m[1] ?? "");
    assert.ok(paths.length > 0, `hook command names no plugin file: ${command}`);
    for (const path of paths) {
      assert.ok(existsSync(join(root, path)), `hook command names a missing file: ${path}`);
    }
  }
});

test("the SessionStart hook runs factory-briefing --hook at startup, resume, clear and compact", () => {
  const hooks = readJson("hooks/hooks.json");
  assert.ok(isRecord(hooks) && isRecord(hooks.hooks));
  const start = hooks.hooks.SessionStart;
  assert.ok(Array.isArray(start) && start.length === 1);
  const [entry]: unknown[] = start;
  assert.ok(isRecord(entry));
  assert.equal(entry.matcher, "startup|resume|clear|compact");
  assert.deepEqual(entry.hooks, [
    { type: "command", command: '/bin/bash "${CLAUDE_PLUGIN_ROOT}/bin/factory-briefing" --hook' },
  ]);
});

test("every references/*.md a SKILL.md links to exists", () => {
  for (const skill of subfolders("skills")) {
    const file = join(skill, "SKILL.md");
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/(?<![\w./-])references\/[\w.-]+\.md/g)) {
      assert.ok(existsSync(join(skill, match[0])), `${file} links to a missing ${match[0]}`);
    }
  }
});
