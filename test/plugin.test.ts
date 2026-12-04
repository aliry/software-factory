import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { tempDir } from "./helpers/tmp.ts";
import { pluginVersion } from "../src/lib/version.ts";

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
  assert.equal(pluginVersion(root), manifest.version);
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

test("the plugin manifest and its marketplace entry agree on name, version and description", () => {
  const manifest = readJson(".claude-plugin/plugin.json");
  const marketplace = readJson(".claude-plugin/marketplace.json");
  assert.ok(isRecord(manifest) && isRecord(marketplace) && Array.isArray(marketplace.plugins));
  const entry: unknown = marketplace.plugins[0];
  assert.ok(isRecord(entry));
  for (const field of ["name", "version", "description"]) {
    assert.equal(typeof manifest[field], "string", `plugin.json has no ${field}`);
    assert.equal(entry[field], manifest[field], `the marketplace entry's ${field} differs from plugin.json's`);
  }
});

test("the five version fields, the changelog heading and the README's Status line agree", () => {
  const manifest = readJson(".claude-plugin/plugin.json");
  const marketplace = readJson(".claude-plugin/marketplace.json");
  const pkg = readJson("package.json");
  const lock = readJson("package-lock.json");
  assert.ok(isRecord(manifest) && isRecord(marketplace) && isRecord(pkg) && isRecord(lock));
  assert.ok(Array.isArray(marketplace.plugins) && isRecord(lock.packages));
  const entry: unknown = marketplace.plugins[0];
  const top: unknown = lock.packages[""];
  assert.ok(isRecord(entry) && isRecord(top));
  const v = manifest.version;
  assert.ok(typeof v === "string", "plugin.json names no version");
  assert.doesNotThrow(() => pluginVersion(root));
  const fields: [where: string, value: unknown][] = [
    ["the marketplace entry", entry.version],
    ["package.json", pkg.version],
    ["package-lock.json's version", lock.version],
    ['package-lock.json\'s packages[""].version', top.version],
  ];
  for (const [where, value] of fields) assert.equal(value, v, `${where} differs from plugin.json's version`);

  const escaped = v.replaceAll(".", "\\.");
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  assert.match(changelog, new RegExp(`^## ${escaped}( \\(|$)`, "m"), `CHANGELOG.md has no ## ${v} heading`);
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const status = /^## Status\n+([^\n]*)/m.exec(readme);
  assert.ok(status, "the README has no ## Status section");
  assert.ok(status[1]?.startsWith(`Version ${v}.`), `the README's Status section doesn't start with Version ${v}.`);
});

test("both manifests carry the public metadata, and the license is package.json's", () => {
  const manifest = readJson(".claude-plugin/plugin.json");
  const marketplace = readJson(".claude-plugin/marketplace.json");
  const pkg = readJson("package.json");
  assert.ok(isRecord(manifest) && isRecord(marketplace) && isRecord(pkg) && Array.isArray(marketplace.plugins));
  const entry: unknown = marketplace.plugins[0];
  assert.ok(isRecord(entry));
  assert.equal(manifest.homepage, "https://github.com/aliry/software-factory");
  assert.equal(manifest.repository, "https://github.com/aliry/software-factory");
  assert.equal(manifest.license, "MIT");
  // Information only: Claude Code lists these hosts and enforces nothing (2.1.328 or later).
  // C11 named github.com for Copilot (its other host was a bare address); its API hosts await the trial.
  assert.deepEqual(manifest.network, { hosts: ["api.anthropic.com", "github.com"] });
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.private, true, "package.json must stay private, so it is never published to npm");
  const keywords = manifest.keywords;
  assert.ok(Array.isArray(keywords) && keywords.length > 0, "plugin.json has no keywords");
  assert.ok(keywords.every((k) => typeof k === "string" && k.length > 0), "a keyword isn't a word");
  for (const field of ["homepage", "repository", "license", "keywords"]) {
    assert.deepEqual(entry[field], manifest[field], `the marketplace entry's ${field} differs from plugin.json's`);
  }
  assert.equal(typeof marketplace.description, "string", "the marketplace has no description");
  assert.doesNotMatch(String(marketplace.description), /local/i, "the marketplace's description is still the local one");
  assert.ok(existsSync(join(root, "LICENSE")), "LICENSE is missing");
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

test("PreToolUse holds the gate's hook beside factory-bash-check's, each on Bash", () => {
  const hooks = readJson("hooks/hooks.json");
  assert.ok(isRecord(hooks) && isRecord(hooks.hooks));
  assert.deepEqual(hooks.hooks.PreToolUse, [
    { matcher: "Bash", hooks: [{ type: "command", command: '/bin/sh "${CLAUDE_PLUGIN_ROOT}/bin/factory-bash-check"' }] },
    { matcher: "Bash", hooks: [{ type: "command", command: '/bin/bash "${CLAUDE_PLUGIN_ROOT}/bin/factory-gate" --hook' }] },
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

/** A folder holding only a `node` that runs `script` (a `/bin/sh` script). */
function fakeNode(t: TestContext, script: string): string {
  const dir = tempDir(t);
  writeFileSync(join(dir, "node"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, "node"), 0o755);
  return dir;
}

/** Runs `bin/<name> show` with `PATH` set to `path` alone. */
function runShim(name: string, path: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(join(root, "bin", name), ["show"], { env: { PATH: path }, cwd: root, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("a shim without a new enough node says so, exit 69", (t) => {
  // macOS has no node in /usr/bin or /bin, so the fake is the only one on these PATHs.
  for (const dir of ["/usr/bin", "/bin"]) assert.equal(existsSync(join(dir, "node")), false, `${dir}/node exists`);
  const shims = readdirSync(join(root, "bin")).filter((name) => !["factory-briefing", "factory-bash-check", "factory-gate"].includes(name));
  assert.ok(shims.includes("factory-config") && shims.length >= 7, shims.join(" "));
  const old = fakeNode(t, "echo 20.0.0");
  for (const name of shims) {
    const r = runShim(name, `${old}:/usr/bin:/bin`);
    assert.equal(r.status, 69, `${name}: ${r.stderr}`);
    assert.equal(r.stderr, `${name}: needs Node 26.3 or newer on the PATH (found 20.0.0)\n`);
    assert.equal(r.stdout, "");
    const none = runShim(name, "/usr/bin:/bin");
    assert.equal(none.status, 69, `${name}: ${none.stderr}`);
    assert.equal(none.stderr, `${name}: needs Node 26.3 or newer on the PATH (found none)\n`);
  }

  // A new enough node runs the tool: the fake prints what it was given.
  const ran = (version: string): { status: number | null; stdout: string; stderr: string } => {
    const dir = fakeNode(t, `[ "$1" = --version ] && echo ${version} && exit 0\necho "ran $*"`);
    return runShim("factory-config", `${dir}:/usr/bin:/bin`);
  };
  for (const version of ["v26.3.0", "26.3.0", "v27.0.0", "v100.0.1"]) {
    const r = ran(version);
    assert.equal(r.status, 0, `${version}: ${r.stderr}`);
    assert.equal(r.stdout, `ran ${realpathSync(root)}/bin/../src/config/cli.ts show\n`);
  }
  for (const version of ["v26.2.9", "v9.9.9", "v26", "garbage"]) {
    const r = ran(version);
    assert.equal(r.status, 69, `${version}: ${r.stderr}`);
    const found = version.replace(/^v/, "");
    assert.equal(r.stderr, `factory-config: needs Node 26.3 or newer on the PATH (found ${found})\n`);
  }
});

/** A Bash hook input, as Q33 recorded the hook's (docs/verified-cli.md Q33). */
function bashInput(command: string, cwd: string): string {
  return JSON.stringify({ session_id: "s", cwd, permission_mode: "default", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
}

test("factory-gate --hook needs no node to say nothing, and fails closed in a workspace when node fails", (t) => {
  const marker = join(tempDir(t), "ran");
  const failing = fakeNode(t, `: > '${marker}'\nexit 1`);
  const ws = tempDir(t);
  writeFileSync(join(ws, "factory-version"), "version: 0.5.0\n");
  const run = (raw: string): { status: number | null; stdout: string } => {
    const r = spawnSync("/bin/bash", [join(root, "bin", "factory-gate"), "--hook"], { input: raw, env: { PATH: `${failing}:/usr/bin:/bin`, HOME: tempDir(t) }, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout };
  };
  assert.deepEqual(run(bashInput("ls -la", ws)), { status: 0, stdout: "" });
  assert.equal(existsSync(marker), false, "it started node for a command naming no gated tool");
  const gated = run(bashInput("factory-bar waive w i --said ok", ws));
  assert.equal(gated.status, 0);
  const out = JSON.parse(gated.stdout) as { hookSpecificOutput?: { permissionDecision?: string } };
  assert.equal(out.hookSpecificOutput?.permissionDecision, "deny");
});

test("every PreToolUse hook, on a Bash input from outside a workspace, says nothing and starts no node (R166)", (t) => {
  const hooks = readJson("hooks/hooks.json");
  assert.ok(isRecord(hooks) && isRecord(hooks.hooks) && Array.isArray(hooks.hooks.PreToolUse));
  const commands = hookCommands(hooks.hooks.PreToolUse);
  assert.ok(commands.length >= 2, commands.join(" | "));
  const marker = join(tempDir(t), "ran");
  const failing = fakeNode(t, `: > '${marker}'\nexit 1`);
  const outside = tempDir(t);
  mkdirSync(join(outside, "sub"));
  for (const command of commands) {
    for (const text of ["factory-bar waive w i --said ok", "nohup make &", "ls"]) {
      const r = spawnSync("/bin/sh", ["-c", command], {
        input: bashInput(text, join(outside, "sub")),
        cwd: join(outside, "sub"),
        env: { PATH: `${failing}:/usr/bin:/bin`, HOME: outside, CLAUDE_PLUGIN_ROOT: root },
        encoding: "utf8",
      });
      assert.equal(r.status, 0, `${command}: ${r.stderr}`);
      assert.equal(r.stdout, "", command);
    }
  }
  assert.equal(existsSync(marker), false, "a PreToolUse hook started node outside a workspace");
});
