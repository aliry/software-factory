import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { FactoryError } from "../src/lib/errors.ts";
import { runOk } from "../src/lib/proc.ts";
import { parseInitArgs } from "../src/init/cli.ts";
import { LARGE_BYTES, flaggedPaths, formatSize, previewFolder, previewLines } from "../src/init/preview.ts";
import { runBin } from "./helpers/cli.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import { gitEnv, listing, tempDir, tempHome, tempRepo } from "./helpers/tmp.ts";

interface Env {
  home: string;
  /** The child's TMPDIR, where the throwaway git dir is made: empty once the preview is done. */
  tmp: string;
  env: NodeJS.ProcessEnv;
}

/** A temp HOME, the fake `claude` first on PATH, and a TMPDIR of the test's own. */
function setup(t: TestContext): Env {
  const home = tempHome(t);
  const tmp = tempDir(t);
  const bin = installFakeClaude(t, {});
  const path = `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`;
  const env: NodeJS.ProcessEnv = { ...gitEnv(home), PATH: path, TMPDIR: tmp };
  delete env.CLAUDE_CONFIG_DIR;
  return { home, tmp, env };
}

function preview(e: Env, folder: string): { status: number | null; stdout: string; stderr: string } {
  return runBin("factory-init", ["--git-preview", folder], { env: e.env, cwd: e.home });
}

/** Writes `files` (path to text or bytes) under `dir`, making their folders; returns their total size. */
function put(dir: string, files: Record<string, string | Buffer>): number {
  let bytes = 0;
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
    bytes += Buffer.byteLength(body);
  }
  return bytes;
}

const lines = (stdout: string): string[] => stdout.split("\n").slice(0, -1);

test("formatSize: bytes below 1 KiB, KB below 1 MiB, then MB", () => {
  assert.equal(formatSize(0), "0 B");
  assert.equal(formatSize(1023), "1023 B");
  assert.equal(formatSize(1024), "1.0 KB");
  assert.equal(formatSize(1536), "1.5 KB");
  assert.equal(formatSize(1024 * 1024), "1.0 MB");
  assert.equal(formatSize(6 * 1024 * 1024), "6.0 MB");
  assert.equal(LARGE_BYTES, 5 * 1024 * 1024);
});

test("the preview flags secrets and build output by name, and suggests a .gitignore", (t) => {
  const e = setup(t);
  const folder = tempDir(t);
  const bytes = put(folder, {
    ".env": "TOKEN=made-up\n",
    ".env.local": "TOKEN=made-up-too\n",
    ".env.example": "TOKEN=\n",
    "config/server.pem": "not a real key\n",
    id_ed25519: "not a real key either\n",
    "secrets.json": "{}\n",
    "node_modules/left-pad/index.js": "module.exports = 1;\n",
    "dist/app.js": "console.log(1);\n",
    "src/.DS_Store": "x",
    "src/a.js": "export const a = 1;\n",
    "README.md": "# sample\n",
  });
  const r = preview(e, folder);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r.stdout), [
    `files: 11, ${formatSize(bytes)}`,
    "secret? .env",
    "secret? .env.local",
    "secret? config/server.pem",
    "secret? id_ed25519",
    "secret? secrets.json",
    "build? dist/",
    "build? node_modules/",
    "build? src/.DS_Store",
    "gitignore: absent",
    "suggested .gitignore:",
    "  .env",
    "  .env.*",
    "  !.env.example",
    "  !.env.sample",
    "  !.env.template",
    "  *.pem",
    "  id_ed25519*",
    "  secrets.*",
    "  node_modules/",
    "  dist/",
    "  .DS_Store",
  ]);
  assert.equal(r.stderr, "");
});

test("it reads names and sizes only, and leaves the folder as it was", (t) => {
  const e = setup(t);
  const folder = tempDir(t);
  put(folder, { id_rsa: "not a real key\n", "src/a.js": "export const a = 1;\n" });
  const before = listing(folder);
  chmodSync(join(folder, "id_rsa"), 0o000);
  const r = preview(e, folder);
  chmodSync(join(folder, "id_rsa"), 0o600);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(lines(r.stdout).includes("secret? id_rsa"), r.stdout);
  assert.deepEqual(listing(folder), before);
  assert.equal(existsSync(join(folder, ".git")), false);
  assert.deepEqual(readdirSync(e.tmp), [], "the throwaway git dir is removed");
});

test("the folder's .gitignore and the owner's global excludes count, as for git add -A", (t) => {
  const e = setup(t);
  put(e.home, { ".config/git/ignore": "*.log\n" });
  const folder = tempDir(t);
  const kept = put(folder, { ".gitignore": "node_modules/\n.env\n", "src/a.js": "export const a = 1;\n" });
  put(folder, { "a.log": "log\n", ".env": "TOKEN=made-up\n", "node_modules/x.js": "x\n" });
  const r = preview(e, folder);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r.stdout), [
    `files: 2, ${formatSize(kept)}`,
    "gitignore: present",
    "suggested .gitignore: none",
  ]);
  assert.deepEqual(previewFolder(folder, e.env).paths.sort(), [".gitignore", "src/a.js"]);
});

test("a file over 5 MB is large", (t) => {
  const e = setup(t);
  const folder = tempDir(t);
  const six = Buffer.alloc(6 * 1024 * 1024);
  put(folder, { "media/clip.mov": six, "node_modules/big/blob.bin": six });
  const r = preview(e, folder);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r.stdout), [
    "files: 2, 12.0 MB",
    "build? node_modules/",
    "large: media/clip.mov 6.0 MB",
    "gitignore: absent",
    "suggested .gitignore:",
    "  node_modules/",
    "  /media/clip.mov",
  ]);
  const p = previewFolder(folder, e.env);
  assert.deepEqual(p.large, [{ path: "media/clip.mov", bytes: six.length }]);
});

test("a nested git repo is flagged", (t) => {
  const e = setup(t);
  const folder = tempDir(t);
  const a = put(folder, { "src/a.js": "export const a = 1;\n", "vendor/lib/index.js": "x\n" });
  const lib = join(folder, "vendor/lib");
  const git = (...args: string[]): void => void runOk("git", ["-C", lib, ...args], { env: gitEnv(e.home) });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "vendored");
  const r = preview(e, folder);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r.stdout), [
    `files: 1, ${formatSize(a - Buffer.byteLength("x\n"))}`,
    "nested-repo? vendor/lib/",
    "gitignore: absent",
    "suggested .gitignore:",
    "  /vendor/lib/",
  ]);
  const p = previewFolder(folder, e.env);
  assert.deepEqual(p.nested, ["vendor/lib/"]);
  assert.deepEqual(flaggedPaths(p), ["vendor/lib/"]);
});

test("odd names are counted and flagged by their real names", (t) => {
  const e = setup(t);
  const folder = tempDir(t);
  const names = ["my notes.txt", "naïve.md", "-dash.txt", "a\nb.txt", "my key.pem"];
  const bytes = put(folder, Object.fromEntries(names.map((n) => [n, "made-up\n"])));
  const r = preview(e, folder);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r.stdout), [
    `files: 5, ${formatSize(bytes)}`,
    "secret? my key.pem",
    "gitignore: absent",
    "suggested .gitignore:",
    "  *.pem",
  ]);
  const p = previewFolder(folder, e.env);
  assert.deepEqual([...p.paths].sort(), [...names].sort());
  assert.equal(p.bytes, bytes);
});

test("a flagged name with a newline stays on one line, and the suggested .gitignore covers what it flagged", (t) => {
  const e = setup(t);
  const folder = tempDir(t);
  put(folder, { "x\ny.pem": "made-up\n", "src/a.js": "export const a = 1;\n" });
  for (const lib of ["lib [1]", "a\nb"]) {
    put(folder, { [`${lib}/index.js`]: "x\n" });
    runOk("git", ["-C", join(folder, lib), "init", "-q"], { env: gitEnv(e.home) });
  }
  const r = preview(e, folder);
  assert.equal(r.status, 0, r.stderr);
  const out = lines(r.stdout);
  assert.deepEqual(out.slice(1), [
    'secret? "x\\ny.pem"',
    'nested-repo? "a\\nb/"',
    "nested-repo? lib [1]/",
    "gitignore: absent",
    "suggested .gitignore:",
    "  *.pem",
    "  /a?b/",
    "  /lib \\[1]/",
  ]);
  const suggested = out.slice(out.indexOf("suggested .gitignore:") + 1).map((l) => l.slice(2));
  writeFileSync(join(folder, ".gitignore"), `${suggested.join("\n")}\n`);
  const again = previewFolder(folder, e.env);
  assert.deepEqual([...again.paths].sort(), [".gitignore", "src/a.js"]);
  assert.deepEqual(flaggedPaths(again), []);
  assert.deepEqual(previewLines(again).slice(1), ["gitignore: present", "suggested .gitignore: none"]);
});

test("refusals", (t) => {
  const e = setup(t);
  const repo = tempRepo(t, e.home);
  put(repo, { "sub/a.js": "x\n" });
  const file = join(e.home, "notes.txt");
  writeFileSync(file, "x\n");
  const missing = join(e.home, "nowhere");
  const before = { repo: listing(repo), home: listing(e.home) };
  for (const [folder, code] of [
    [repo, "repo-is-git"],
    [join(repo, "sub"), "repo-is-git"],
    [missing, "repo-missing"],
    [file, "repo-not-folder"],
  ] as const) {
    const r = preview(e, folder);
    assert.equal(r.status, 65, `${folder}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`^factory-init: ${code}: `), folder);
    assert.equal(r.stdout, "");
  }
  assert.deepEqual(listing(repo), before.repo);
  assert.deepEqual(listing(e.home), before.home);
  assert.equal(existsSync(missing), false);
  assert.deepEqual(readdirSync(e.tmp), []);
  assert.throws(
    () => previewFolder(join(repo, "sub"), e.env),
    (err: unknown) => err instanceof FactoryError && err.code === "repo-is-git" && err.exitCode === 65,
  );
});

test("parseInitArgs: --git-preview takes one folder and nothing else", () => {
  assert.deepEqual(parseInitArgs(["--git-preview", "/f"]), { gitPreview: "/f" });
  assert.deepEqual(parseInitArgs(["--git-preview", "f"]), { gitPreview: join(process.cwd(), "f") });
  for (const argv of [
    ["--git-preview", ""],
    ["--git-preview", "/f", "demo"],
    ["demo", "--repo", "/r", "--git-preview", "/f"],
    ["--git-preview", "/f", "--workspace", "/w"],
    ["--git-preview", "/f", "--dry-run"],
    ["--git-preview", "/f", "--check-login"],
    ["--git-preview", "/f\nx"],
  ]) {
    assert.throws(
      () => parseInitArgs(argv),
      (err: unknown) => err instanceof FactoryError && err.exitCode === 64,
      JSON.stringify(argv),
    );
  }
});
