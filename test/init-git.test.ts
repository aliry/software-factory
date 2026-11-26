import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { parseFactoryBlock } from "../src/config/parse.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { layout } from "../src/lib/paths.ts";
import { runOk } from "../src/lib/proc.ts";
import { parseInitArgs } from "../src/init/cli.ts";
import { NEXT_ONBOARDING } from "../src/init/plan.ts";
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

// --- factory-init --git-init (spec 4.2) ---

function init(e: Env, args: string[]): { status: number | null; stdout: string; stderr: string } {
  return runBin("factory-init", args, { env: e.env, cwd: e.home });
}

/** git in `dir`, under the test's HOME, its output as it is. */
function git(e: Env, dir: string, ...args: string[]): string {
  return runOk("git", ["-C", dir, ...args], { env: gitEnv(e.home) }).stdout;
}

/** The paths the first commit holds, sorted, by their real names. */
function committed(e: Env, dir: string): string[] {
  return git(e, dir, "ls-tree", "-r", "-z", "--name-only", "HEAD")
    .split("\0")
    .filter((p) => p !== "")
    .sort();
}

/** A folder of code at `<home>/code/<name>`, holding `files`. */
function codeFolder(e: Env, name: string, files: Record<string, string | Buffer>): string {
  const folder = join(e.home, "code", name);
  mkdirSync(folder, { recursive: true });
  put(folder, files);
  return folder;
}

/** Sets HOME's gitconfig's `core.hooksPath` to a folder whose `pre-commit` exits 1. */
function failingHook(e: Env): void {
  const hooks = join(e.home, "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho 'hook says no' >&2\nexit 1\n", { mode: 0o755 });
  const config = join(e.home, ".gitconfig");
  writeFileSync(config, `${readFileSync(config, "utf8")}[core]\n\thooksPath = ${hooks}\n`);
}

/** Neither a workspace nor a profile nor the list of workspaces was made. */
function nothingMade(e: Env, project: string): void {
  const l = layout({ HOME: e.home });
  assert.equal(existsSync(join(e.home, "factories", project)), false, "no workspace");
  assert.equal(existsSync(l.profileFile), false, "no profile");
  assert.equal(existsSync(l.configRoot), false, "no config folder");
}

const repoLine = (ws: string): string | undefined =>
  parseFactoryBlock(readFileSync(join(ws, "factory.md"), "utf8"), "test").entries.get("repo");

test("--git-init refuses flagged paths without --accept-flagged, and makes nothing", (t) => {
  const e = setup(t);
  const folder = codeFolder(e, "proj", { "src/a.js": "export const a = 1;\n", ".env": "TOKEN=made-up\n" });
  const before = listing(folder);
  const r = init(e, ["proj", "--repo", folder, "--git-init"]);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-init: repo-flagged: 1 flagged path\(s\) would be committed: \.env$/m);
  assert.equal(r.stdout, "");
  assert.deepEqual(listing(folder), before);
  nothingMade(e, "proj");
  assert.deepEqual(readdirSync(e.tmp), [], "the preview's throwaway git dir is removed");
});

test("--git-init commits exactly what git add -A would, as the owner, on main", (t) => {
  const e = setup(t);
  const folder = codeFolder(e, "proj", {
    ".gitignore": "node_modules/\n.env\n",
    ".env": "TOKEN=made-up\n",
    "node_modules/x/index.js": "x\n",
    "src/a.js": "export const a = 1;\n",
    "README.md": "# proj\n",
    "CLAUDE.md": "# conventions\n",
  });
  const expected = [...previewFolder(folder, e.env).paths].sort();
  assert.deepEqual(expected, [".gitignore", "CLAUDE.md", "README.md", "src/a.js"]);
  const r = init(e, ["proj", "--repo", folder, "--git-init"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(committed(e, folder), expected);
  assert.equal(git(e, folder, "rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(git(e, folder, "log", "-1", "--format=%s").trim(), "initial commit");
  assert.equal(git(e, folder, "log", "-1", "--format=%an <%ae>").trim(), "Test <test@example.invalid>");
  assert.equal(git(e, folder, "symbolic-ref", "--short", "HEAD").trim(), "main");
  const ws = join(e.home, "factories/proj");
  const settings = parseFactoryBlock(readFileSync(join(ws, "factory.md"), "utf8"), "test").entries;
  assert.equal(settings.has("main-branch"), false);
  assert.equal(settings.get("repo"), folder);
  const progress = readFileSync(join(ws, "ledger/progress.md"), "utf8");
  assert.equal(progress.split("\n").find((line) => line.startsWith("- next: ")), `- next: ${NEXT_ONBOARDING}`);
  const out = lines(r.stdout);
  assert.deepEqual(out.slice(0, 2), [`git-init-in-place ${folder}`, `git-commit-all ${folder}`]);
  assert.deepEqual(
    out.filter((line) => line.startsWith("repo: ")),
    ["repo: adopted", "repo: holds work"],
  );
  // The untracked files stay in the folder, as they were.
  assert.equal(readFileSync(join(folder, ".env"), "utf8"), "TOKEN=made-up\n");
  assert.deepEqual(readdirSync(e.tmp), []);
});

test("--accept-flagged commits the flagged paths too", (t) => {
  const e = setup(t);
  const folder = codeFolder(e, "proj", { "src/a.js": "export const a = 1;\n", ".env": "TOKEN=made-up\n" });
  const r = init(e, ["proj", "--repo", folder, "--git-init", "--accept-flagged"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(committed(e, folder), [".env", "src/a.js"]);
});

test("a failed commit removes only the .git it made", async (t) => {
  for (const [what, config] of [
    ["no identity", "[user]\n\tuseConfigOnly = true\n"],
    ["a refusing hook", undefined],
  ] as const) {
    await t.test(what, (t) => {
      const e = setup(t);
      delete e.env.EMAIL;
      if (config === undefined) failingHook(e);
      else writeFileSync(join(e.home, ".gitconfig"), config);
      const folder = codeFolder(e, "proj", { "src/a.js": "export const a = 1;\n", "README.md": "# proj\n" });
      const before = listing(folder);
      const r = init(e, ["proj", "--repo", folder, "--git-init"]);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, /^factory-init: git-failed: git commit failed for /m);
      assert.ok(r.stderr.includes(folder), r.stderr);
      assert.equal(r.stderr.includes("left behind"), false, r.stderr);
      assert.equal(r.stdout, "");
      assert.deepEqual(listing(folder), before);
      nothingMade(e, "proj");
    });
  }
});

test("a failure after the first commit removes that .git too", (t) => {
  const e = setup(t);
  const folder = codeFolder(e, "proj", { "src/a.js": "export const a = 1;\n" });
  const locked = join(e.home, "locked");
  mkdirSync(locked, { mode: 0o500 });
  t.after(() => {
    if (existsSync(locked)) chmodSync(locked, 0o700);
  });
  const before = listing(folder);
  const r = init(e, ["proj", "--repo", folder, "--git-init", "--workspace", join(locked, "ws")]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^factory-init: mkdir-failed: /m);
  assert.equal(r.stderr.includes("left behind"), false, r.stderr);
  assert.deepEqual(listing(folder), before);
  assert.deepEqual(readdirSync(locked), []);
  nothingMade(e, "proj");
});

test("through a symlinked path, the .git is made in the real folder", (t) => {
  const e = setup(t);
  const real = join(e.home, "real");
  mkdirSync(real);
  symlinkSync(real, join(e.home, "code"));
  put(join(real, "proj"), { "src/a.js": "export const a = 1;\n" });
  const r = init(e, ["proj", "--repo", join(e.home, "code/proj"), "--git-init"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(lstatSync(join(real, "proj/.git")).isDirectory());
  assert.equal(readlinkSync(join(e.home, "code")), real, "the link is left as it was");
  assert.deepEqual(committed(e, join(real, "proj")), ["src/a.js"]);
  assert.equal(repoLine(join(e.home, "factories/proj")), join(real, "proj"));
  assert.ok(lines(r.stdout).includes(`git-init-in-place ${join(real, "proj")}`), r.stdout);

  failingHook(e);
  put(join(real, "two"), { "src/b.js": "export const b = 2;\n" });
  const before = { real: listing(join(real, "two")), home: readdirSync(e.home).sort() };
  const failed = init(e, ["two", "--repo", join(e.home, "code/two"), "--git-init"]);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /git-failed/);
  assert.equal(existsSync(join(real, "two/.git")), false);
  assert.deepEqual(listing(join(real, "two")), before.real);
  assert.deepEqual(readdirSync(e.home).sort(), before.home);
  assert.equal(readlinkSync(join(e.home, "code")), real);
  assert.equal(existsSync(join(e.home, "factories/two")), false);
});

test("a nested repo is refused repo-flagged, naming its folder", (t) => {
  const e = setup(t);
  const folder = codeFolder(e, "proj", { "src/a.js": "export const a = 1;\n", "vendor/lib/index.js": "x\n" });
  const lib = join(folder, "vendor/lib");
  git(e, lib, "init", "-q", "-b", "main");
  git(e, lib, "add", "-A");
  git(e, lib, "commit", "-q", "-m", "vendored");
  const before = listing(folder);
  const r = init(e, ["proj", "--repo", folder, "--git-init"]);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-init: repo-flagged: 1 flagged path\(s\) would be committed: vendor\/lib\/$/m);
  assert.deepEqual(listing(folder), before);
  nothingMade(e, "proj");
});

test("odd names land in the first commit by their real names", (t) => {
  const e = setup(t);
  const names = ["my notes.txt", "naïve.md", "-dash.txt", "a\nb.txt"];
  const folder = codeFolder(e, "proj", Object.fromEntries(names.map((n) => [n, "made-up\n"])));
  const r = init(e, ["proj", "--repo", folder, "--git-init"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(committed(e, folder), [...names].sort());
  assert.ok(lines(r.stdout).includes("repo: holds work"), r.stdout);
});

test("a flagged name with a newline stays on one line in the refusal", (t) => {
  const e = setup(t);
  const folder = codeFolder(e, "proj", { "x\ny.pem": "made-up\n", "src/a.js": "export const a = 1;\n" });
  const r = init(e, ["proj", "--repo", folder, "--git-init"]);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-init: repo-flagged: 1 flagged path\(s\) would be committed: "x\\ny\.pem"$/m);
});

test("--git-init on an empty or new folder, or a git repo, is not needed; a .git git can't read is refused", (t) => {
  const e = setup(t);
  const empty = join(e.home, "code/empty");
  mkdirSync(empty, { recursive: true });
  const repo = tempRepo(t, e.home);
  for (const folder of [empty, join(e.home, "code/new"), repo]) {
    const r = init(e, ["proj", "--repo", folder, "--git-init"]);
    assert.equal(r.status, 65, `${folder}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-init: git-init-not-needed: /m, folder);
  }
  assert.equal(git(e, repo, "rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(existsSync(join(e.home, "code/new")), false);

  const broken = codeFolder(e, "broken", { "src/a.js": "export const a = 1;\n", ".git": "gitdir: /nowhere/at/all\n" });
  const before = listing(broken);
  for (const args of [["--git-init"], []]) {
    const r = init(e, ["proj", "--repo", broken, ...args]);
    assert.equal(r.status, 65, r.stderr);
    assert.match(r.stderr, /^factory-init: repo-has-git: /m);
  }
  assert.deepEqual(listing(broken), before, "the .git file is byte-identical");
  nothingMade(e, "proj");
});

test("--git-init --dry-run lists the in-place actions and makes nothing", (t) => {
  const e = setup(t);
  const folder = codeFolder(e, "proj", { "src/a.js": "export const a = 1;\n" });
  const before = listing(e.home);
  const r = init(e, ["proj", "--repo", folder, "--git-init", "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  const out = lines(r.stdout);
  assert.deepEqual(out.slice(0, 2), [`git-init-in-place ${folder}`, `git-commit-all ${folder}`]);
  for (const line of ["dry run: nothing was changed", "repo: adopted, no CLAUDE.md", "repo: holds work"]) {
    assert.ok(out.includes(line), line);
  }
  assert.deepEqual(listing(e.home), before);
  assert.deepEqual(readdirSync(e.tmp), []);
});

test("parseInitArgs: --git-init and --accept-flagged; --accept-flagged without --git-init is a usage error", () => {
  assert.deepEqual(parseInitArgs(["demo", "--repo", "/r", "--git-init"]), {
    project: "demo",
    repo: "/r",
    workspace: undefined,
    dryRun: false,
    gitInit: true,
    acceptFlagged: false,
  });
  assert.deepEqual(parseInitArgs(["demo", "--repo", "/r", "--git-init", "--accept-flagged"]), {
    project: "demo",
    repo: "/r",
    workspace: undefined,
    dryRun: false,
    gitInit: true,
    acceptFlagged: true,
  });
  for (const argv of [
    ["demo", "--repo", "/r", "--accept-flagged"],
    ["--check-login", "--git-init"],
    ["--git-preview", "/f", "--git-init"],
    ["--git-preview", "/f", "--accept-flagged"],
  ]) {
    assert.throws(
      () => parseInitArgs(argv),
      (err: unknown) => err instanceof FactoryError && err.exitCode === 64,
      JSON.stringify(argv),
    );
  }
});

test("a folder whose first commit would hold nothing is refused before anything is made, dry run too", (t) => {
  const e = setup(t);
  put(e.home, { ".config/git/ignore": "*.log\n" });
  const ignored = codeFolder(e, "ignored", { "a.log": "log\n", "logs/b.log": "log\n" });
  const hollow = join(e.home, "code/hollow");
  mkdirSync(join(hollow, "empty/deeper"), { recursive: true });
  for (const folder of [ignored, hollow]) {
    const before = listing(folder);
    for (const extra of [[], ["--dry-run"]]) {
      const r = init(e, ["proj", "--repo", folder, "--git-init", ...extra]);
      assert.equal(r.status, 65, `${folder} ${extra.join(" ")}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /^factory-init: repo-nothing-to-commit: /m);
      assert.ok(r.stderr.includes(folder), r.stderr);
      assert.equal(r.stdout, "");
      assert.equal(existsSync(join(folder, ".git")), false);
      assert.deepEqual(listing(folder), before);
    }
  }
  nothingMade(e, "proj");
  assert.deepEqual(readdirSync(e.tmp), []);
});
