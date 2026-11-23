import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { accessSync, constants } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { sandboxProfile, workerEnv } from "../src/run/profile.ts";
import type { SandboxPaths } from "../src/run/profile.ts";
import { tempDir } from "./helpers/tmp.ts";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

interface Probe {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `script` under `/bin/sh -c` inside the profile, with `args` as `$1`, `$2`, … */
function probeEnv(profile: string, env: NodeJS.ProcessEnv, script: string, ...args: string[]): Probe {
  const r = spawnSync(SANDBOX_EXEC, ["-p", profile, "/bin/sh", "-c", script, "sh", ...args], { encoding: "utf8", env });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const baseEnv = (home: string): NodeJS.ProcessEnv => ({ HOME: home, PATH: "/usr/bin:/bin", LANG: "C" });

function probe(profile: string, home: string, script: string, ...args: string[]): Probe {
  return probeEnv(profile, baseEnv(home), script, ...args);
}

function assertAllowed(r: Probe, what: string): void {
  assert.equal(r.status, 0, `${what} should be allowed: ${r.stderr}`);
}

function assertDenied(r: Probe, what: string): void {
  assert.notEqual(r.status, 0, `${what} should be denied`);
  assert.match(r.stderr, /Operation not permitted/, `${what} should be denied by the sandbox: ${r.stderr}`);
}

/** A file holding `text`, with its folders made. */
function put(path: string, text = "synthetic\n"): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const read = (profile: string, home: string, path: string): Probe => probe(profile, home, 'cat "$1"', path);
const write = (profile: string, home: string, path: string): Probe => probe(profile, home, 'echo x > "$1"', path);

interface World {
  home: string;
  p: SandboxPaths;
  profile: string;
}

/** One temp HOME (under /private/var/folders) holding a factory, its runs, a product repo and the owner's files. */
function world(t: TestContext, workspaceName = "factories/demo"): World {
  const home = tempDir(t);
  const p: SandboxPaths = {
    home,
    clone: join(home, ".factory-worktrees/demo/r0001"),
    runTmp: join(home, ".factory-worktrees/demo/r0001.tmp"),
    workerClaudeDir: join(home, ".config/software-factory/claude"),
    repo: join(home, "code/demo"),
    workspace: join(home, workspaceName),
    factoriesRoot: join(home, "factories"),
    worktreesRoot: join(home, ".factory-worktrees"),
    pluginRoot: join(home, "plugins/software-factory"),
    extraWritable: [join(home, "scratch-out")],
    extraDenyRead: [join(home, "secret-notes")],
  };
  for (const dir of [p.clone, p.runTmp, p.workerClaudeDir, p.workspace, ...p.extraWritable]) {
    mkdirSync(dir, { recursive: true });
  }
  put(join(p.workspace, "factory.md"));
  put(join(p.worktreesRoot, "demo/r0002/README.md"));
  put(join(p.repo, "README.md"));
  put(join(p.repo, ".git/config"), "[core]\n\tbare = false\n");
  mkdirSync(join(p.repo, ".git/hooks"));
  put(join(p.pluginRoot, "skills/review/SKILL.md"));
  put(join(p.extraDenyRead[0]!, "notes.md"));
  put(join(home, ".claude/history.jsonl"));
  put(join(home, ".claude.json"), "{}\n");
  put(join(home, ".ssh/id_x"));
  put(join(home, ".config/gh/hosts.yml"));
  put(join(home, ".git-credentials"));
  put(join(home, ".config/software-factory/profile.md"));
  return { home, p, profile: sandboxProfile(p) };
}

describe("the sandbox profile under sandbox-exec", { skip: process.platform !== "darwin" }, () => {
  test("writes inside the clone, run temp and workers' config: allowed", (t) => {
    const { home, p, profile } = world(t);
    for (const file of [join(p.clone, "a.txt"), join(p.runTmp, "b.txt"), join(p.workerClaudeDir, ".claude.json")]) {
      assertAllowed(write(profile, home, file), `writing ${file}`);
      assertAllowed(read(profile, home, file), `reading ${file}`);
    }
    const mkdirs = 'cd -P "$1" && mkdir -p .git/objects/ab && touch .git/objects/ab/cd';
    assertAllowed(probe(profile, home, mkdirs, p.clone), "making folders in the clone");
  });

  test("a write elsewhere in HOME: denied", (t) => {
    const { home, p, profile } = world(t);
    assertDenied(write(profile, home, join(home, "notes.txt")), "writing a file in HOME");
    assertDenied(probe(profile, home, 'mkdir "$1"', join(home, "Documents")), "making a folder in HOME");
    assertAllowed(write(profile, home, join(p.clone, "a.txt")), "writing in the clone");
    assert.equal(existsSync(join(home, "notes.txt")), false);
  });

  test("owner-wide temp folders and caches: write denied; the run's own: allowed", (t) => {
    const { home, p, profile } = world(t);
    const stray = join("/private/tmp", `sf-test-${process.pid}-${Date.now()}`);
    t.after(() => rmSync(stray, { force: true }));
    assertDenied(write(profile, home, stray), "writing /private/tmp");
    assertDenied(write(profile, home, join(dirname(home), `sf-stray-${process.pid}`)), "writing the system temp root");
    for (const dir of [".npm", ".cache", "Library/Caches/other-app"]) {
      mkdirSync(join(home, dir), { recursive: true });
      assertDenied(write(profile, home, join(home, dir, "x")), `writing ~/${dir}`);
    }
    mkdirSync(join(home, "Library/Caches/claude-cli-nodejs"), { recursive: true });
    assertAllowed(write(profile, home, join(home, "Library/Caches/claude-cli-nodejs/x")), "writing Claude's own cache");
    const env = { ...baseEnv(home), ...workerEnv(p) };
    const r = probeEnv(profile, env, 'f=$(mktemp "$TMPDIR/x.XXXXXX") && echo x > "$f" && echo "$f"');
    assertAllowed(r, "mktemp under the worker's TMPDIR");
    assert.ok(r.stdout.startsWith(`${p.runTmp}/`), r.stdout);
    // macOS's plain `mktemp` ignores TMPDIR and uses the per-user temp folder, which stays denied.
    assertDenied(probeEnv(profile, env, "mktemp"), "plain mktemp");
  });

  test("npm keeps its cache and config in the run's temp folder", (t) => {
    const npm = join(dirname(process.execPath), "npm");
    if (!existsSync(npm)) {
      t.skip("no npm beside node");
      return;
    }
    const { home, p, profile } = world(t);
    put(join(home, ".npmrc"), "cache=/nowhere\n");
    const env = { ...baseEnv(home), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ...workerEnv(p) };
    const r = probeEnv(profile, env, 'cd "$1" && npm config get cache && npm init -y >/dev/null', p.clone);
    assertAllowed(r, "npm in the clone");
    assert.equal(r.stdout.trim(), join(p.runTmp, "npm-cache"));
    assert.ok(existsSync(join(p.clone, "package.json")));
  });

  test("another terminal's /dev/ttys*: write denied", (t) => {
    const tty = readdirSync("/dev")
      .filter((n) => /^ttys\d+$/.test(n))
      .map((n) => join("/dev", n))
      .find((d) => {
        try {
          accessSync(d, constants.W_OK);
          return statSync(d).uid === process.getuid?.();
        } catch {
          return false;
        }
      });
    if (!tty) {
      t.skip("no terminal of this user's open");
      return;
    }
    const { home, profile } = world(t);
    // Opens it for writing and writes nothing, so a wrong profile still leaves the terminal alone.
    assertDenied(probe(profile, home, ': > "$1"', tty), `opening ${tty} for writing`);
  });

  test("the workspace: read denied, write denied; listing the factories root: denied", (t) => {
    const { home, p, profile } = world(t);
    assertDenied(read(profile, home, join(p.workspace, "factory.md")), "reading the workspace");
    assertDenied(write(profile, home, join(p.workspace, "factory.md")), "writing the workspace");
    assertDenied(write(profile, home, join(p.workspace, "new.md")), "creating a file in the workspace");
    assertDenied(probe(profile, home, 'ls "$1"', p.factoriesRoot), "listing the factories root");
  });

  test("git, realpath and mkdir -p by absolute path work in the clone and the workers' folder", (t) => {
    // Both sit under denied folders (the worktrees root, ~/.config/software-factory). git, Node's
    // realpath and `cd` stat every folder above the one they resolve, so those stats must pass.
    const { home, p, profile } = world(t);
    const git = [
      'cd "$1"',
      "export GIT_CONFIG_NOSYSTEM=1",
      "git init -q -b main",
      "echo x > x",
      "git add x",
      "git -c user.name=Test -c user.email=test@example.invalid commit -q -m initial",
      'git -C "$1" rev-parse --show-toplevel',
    ].join(" && ");
    const r = probe(profile, home, git, p.clone);
    assertAllowed(r, "committing in the clone");
    assert.equal(r.stdout.trim(), p.clone);
    const realpath = `"${process.execPath}" -e 'console.log(require("fs").realpathSync(process.argv[1]))' "$1"`;
    for (const dir of [p.clone, p.runTmp, p.workerClaudeDir]) {
      const rp = probe(profile, home, realpath, dir);
      assertAllowed(rp, `realpath of ${dir}`);
      assert.equal(rp.stdout.trim(), dir);
      assertAllowed(probe(profile, home, 'mkdir -p "$1/a/b"', dir), `mkdir -p in ${dir}`);
    }
    assertDenied(probe(profile, home, 'ls "$1"', p.worktreesRoot), "listing the worktrees root");
    assertDenied(probe(profile, home, 'ls "$1"', join(home, ".config/software-factory")), "listing the config root");
  });

  test("another run's clone under the worktrees root: read denied", (t) => {
    const { home, p, profile } = world(t);
    assertDenied(read(profile, home, join(p.worktreesRoot, "demo/r0002/README.md")), "reading another run's clone");
    assertDenied(probe(profile, home, 'ls "$1"', join(p.worktreesRoot, "demo")), "listing the project's runs");
  });

  test("the product repo: reading a file allowed; writing a file and .git/config denied", (t) => {
    const { home, p, profile } = world(t);
    assertAllowed(read(profile, home, join(p.repo, "README.md")), "reading the repo");
    assertAllowed(read(profile, home, join(p.repo, ".git/config")), "reading the repo's .git/config");
    assertDenied(write(profile, home, join(p.repo, "README.md")), "writing the repo");
    assertDenied(write(profile, home, join(p.repo, ".git/config")), "writing the repo's .git/config");
    assertDenied(write(profile, home, join(p.repo, ".git/hooks/post-checkout")), "planting a hook in the repo");
  });

  test("~/.claude/history.jsonl, ~/.claude.json, ~/.ssh/id_x, ~/.config/gh/hosts.yml, ~/.git-credentials, ~/.config/software-factory/profile.md: read denied", (t) => {
    const { home, profile } = world(t);
    for (const file of [
      ".claude/history.jsonl",
      ".claude.json",
      ".ssh/id_x",
      ".config/gh/hosts.yml",
      ".git-credentials",
      ".config/software-factory/profile.md",
    ]) {
      assertDenied(read(profile, home, join(home, file)), `reading ~/${file}`);
    }
  });

  const CREDENTIAL_GROUPS: [string, string[]][] = [
    ["cloud: ~/.aws, ~/.config/gcloud, ~/.azure, ~/.kube", [
      ".aws/credentials",
      ".config/gcloud/application_default_credentials.json",
      ".azure/msal_token_cache.json",
      ".kube/config",
    ]],
    ["packages and images: ~/.docker/config.json, ~/.npmrc, ~/.pypirc", [".docker/config.json", ".npmrc", ".pypirc"]],
    ["git hosting: ~/.config/hub", [".config/hub"]],
    ["signing keys: ~/.gnupg", [".gnupg/private-keys-v1.d/x.key"]],
    ["editor tokens: ~/Library/Application Support/Code/User/globalStorage", [
      "Library/Application Support/Code/User/globalStorage/state.vscdb",
    ]],
  ];
  for (const [group, files] of CREDENTIAL_GROUPS) {
    test(`credential locations, ${group}: read and write denied`, (t) => {
      const { home, profile } = world(t);
      for (const file of files) {
        put(join(home, file));
        assertDenied(read(profile, home, join(home, file)), `reading ~/${file}`);
        assertDenied(write(profile, home, join(home, file)), `writing ~/${file}`);
      }
    });
  }

  test("git credential fill returns nothing under the worker's environment", (t) => {
    const { home, p, profile } = world(t);
    // A helper that would hand out a password, configured where git looks for it.
    put(join(home, ".gitconfig"), '[credential]\n\thelper = "!f() { echo username=u; echo password=sf-leaked; }; f"\n');
    const fill = 'cd "$1" && printf "protocol=https\\nhost=example.invalid\\n\\n" | git credential fill';
    const base = { ...baseEnv(home), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
    const control = probeEnv(profile, base, fill, p.clone);
    assert.match(control.stdout, /password=sf-leaked/, `without the worker's environment it leaks: ${control.stderr}`);
    const r = probeEnv(profile, { ...base, ...workerEnv(p) }, fill, p.clone);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stdout, /password/, r.stdout);
  });

  test("a git-credential-* program is denied by its real path, whatever it is called", (t) => {
    const { home, profile } = world(t);
    put(join(home, "bin/git-credential-fake"), "#!/bin/sh\necho ran\n");
    chmodSync(join(home, "bin/git-credential-fake"), 0o755);
    symlinkSync(join(home, "bin/git-credential-fake"), join(home, "bin/innocent"));
    assertDenied(probe(profile, home, '"$1"', join(home, "bin/innocent")), "running it through a symlink");
    const helpers = [
      "/Library/Developer/CommandLineTools/usr/libexec/git-core/git-credential-osxkeychain",
      "/opt/homebrew/opt/git/libexec/git-core/git-credential-osxkeychain",
    ].filter((h) => existsSync(h));
    // Run with no arguments, so a wrong profile only prints the helper's usage.
    for (const helper of helpers) assertDenied(probe(profile, home, '"$1" </dev/null', helper), `running ${helper}`);
  });

  test("/usr/bin/security still runs (Claude Code reads its login through it)", (t) => {
    const { home, profile } = world(t);
    // `help` touches no keychain. A denied exec would print sh's error to stderr and exit non-zero.
    assertAllowed(probe(profile, home, "/usr/bin/security help >/dev/null"), "running /usr/bin/security");
  });

  test("the plugin root and a sandbox.deny-read path: read denied; a sandbox.writable path: write allowed", (t) => {
    const { home, p, profile } = world(t);
    assertDenied(read(profile, home, join(p.pluginRoot, "skills/review/SKILL.md")), "reading the plugin root");
    assertDenied(read(profile, home, join(p.extraDenyRead[0]!, "notes.md")), "reading a sandbox.deny-read path");
    assertAllowed(write(profile, home, join(p.extraWritable[0]!, "out.txt")), "writing a sandbox.writable path");
  });

  test("executing a program named git-credential-fake: denied", (t) => {
    const { home, profile } = world(t);
    for (const name of ["git-credential-fake", "other-tool"]) {
      put(join(home, "bin", name), "#!/bin/sh\necho ran\n");
      chmodSync(join(home, "bin", name), 0o755);
    }
    assertDenied(probe(profile, home, '"$1"', join(home, "bin/git-credential-fake")), "running git-credential-fake");
    const other = probe(profile, home, '"$1"', join(home, "bin/other-tool"));
    assertAllowed(other, "running another program");
    assert.equal(other.stdout, "ran\n");
  });

  test('a workspace named "my \\"odd\\" space": still denied', (t) => {
    // Outside the factories root, so only the workspace's own rule denies it; HOME is given in its
    // /var form, which the profile must resolve to /private/var.
    const name = 'elsewhere/my "odd" space';
    const { home, p } = world(t, name);
    const profile = sandboxProfile({ ...p, workspace: join(home.replace(/^\/private\/var\//, "/var/"), name) });
    assertDenied(read(profile, home, join(p.workspace, "factory.md")), "reading the odd workspace");
    assertDenied(write(profile, home, join(p.workspace, "factory.md")), "writing the odd workspace");
    const beside = put(join(home, "elsewhere/next-door.txt"));
    assertAllowed(read(profile, home, beside), "reading beside it");
  });
});
