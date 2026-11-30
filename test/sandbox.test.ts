import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { accessSync, constants } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { claudeCacheRoot, claudeLogFolder } from "../src/engines/claude.ts";
import { sandboxProfile, workerEnv, WORKER_IDENTITY } from "../src/run/profile.ts";
import { createClone } from "../src/run/clone.ts";
import type { SandboxPaths } from "../src/run/profile.ts";
import { copilotHome, copilotStage } from "../src/engines/copilot.ts";
import { claudeRules, copilotRules, layoutOf, runOf, workerClaudeDir } from "./helpers/rules.ts";
import { gitEnv, TEST_RUN, tempDir } from "./helpers/tmp.ts";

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
    repo: join(home, "repos/demo"),
    codeRoot: join(home, "repos"),
    workspace: join(home, workspaceName),
    factoriesRoot: join(home, "factories"),
    worktreesRoot: join(home, ".factory-worktrees"),
    pluginRoot: join(home, "plugins/software-factory"),
    extraWritable: [join(home, "scratch-out")],
    extraDenyRead: [join(home, "secret-notes")],
  };
  for (const dir of [p.clone, p.runTmp, workerClaudeDir(p.home), p.workspace, ...p.extraWritable]) {
    mkdirSync(dir, { recursive: true });
  }
  put(join(p.workspace, "factory.md"));
  put(join(p.worktreesRoot, "demo/r0002/README.md"));
  put(join(p.repo, "README.md"));
  put(join(p.codeRoot, "other/README.md"));
  put(join(p.codeRoot, "other/.env"), "TOKEN=synthetic\n");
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
  return { home, p, profile: sandboxProfile(p, claudeRules(p)) };
}

describe("the sandbox profile under sandbox-exec", { skip: process.platform !== "darwin" }, () => {
  test("writes inside the clone, run temp and workers' config: allowed", (t) => {
    const { home, p, profile } = world(t);
    for (const file of [join(p.clone, "a.txt"), join(p.runTmp, "b.txt"), join(workerClaudeDir(p.home), ".claude.json")]) {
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
    const strayRoot = join(dirname(home), `sf-stray-${process.pid}`);
    t.after(() => rmSync(strayRoot, { force: true }));
    assertDenied(write(profile, home, strayRoot), "writing the system temp root");
    for (const dir of [".npm", ".cache", "Library/Caches/other-app", "Library/Caches/claude-cli-nodejs"]) {
      mkdirSync(join(home, dir), { recursive: true });
      assertDenied(write(profile, home, join(home, dir, "x")), `writing ~/${dir}`);
    }
    const env = { ...baseEnv(home), ...workerEnv(p, TEST_RUN) };
    const r = probeEnv(profile, env, 'f=$(mktemp "$TMPDIR/x.XXXXXX") && echo x > "$f" && echo "$f"');
    assertAllowed(r, "mktemp under the worker's TMPDIR");
    assert.ok(r.stdout.startsWith(`${p.runTmp}/`), r.stdout);
    // macOS's `mktemp` ignores TMPDIR unless given a full template, and uses the per-user temp
    // folder, which stays denied.
    for (const cmd of ["mktemp", "mktemp -d", "mktemp -t x", "mktemp -d -t x"]) {
      assertDenied(probeEnv(profile, env, cmd), cmd);
    }
  });

  test("npm keeps its cache and config in the run's temp folder", (t) => {
    const npm = join(dirname(process.execPath), "npm");
    if (!existsSync(npm)) {
      t.skip("no npm beside node");
      return;
    }
    const { home, p, profile } = world(t);
    put(join(home, ".npmrc"), "cache=/nowhere\n");
    const env = { ...baseEnv(home), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ...workerEnv(p, TEST_RUN) };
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

  test("the profile by file, in the run folder: it holds the same, and the process can't change or move it", (t) => {
    const { home, p, profile } = world(t);
    const runDir = join(p.workspace, "runs/r0001");
    const file = put(join(runDir, "profile.sb"), profile);
    const byFile = (script: string, ...args: string[]): Probe => {
      const r = spawnSync(SANDBOX_EXEC, ["-f", file, "/bin/sh", "-c", script, "sh", ...args], {
        encoding: "utf8",
        env: baseEnv(home),
      });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    assertAllowed(byFile('echo x > "$1"', join(p.clone, "a.txt")), "writing in the clone");
    assertDenied(byFile('echo x > "$1"', join(home, "notes.txt")), "writing a file in HOME");
    assertDenied(byFile('echo x > "$1"', file), "writing the profile's file");
    assertDenied(byFile('cat "$1"', file), "reading the profile's file");
    assertDenied(byFile('mv "$1" "$2"', file, join(p.clone, "moved.sb")), "moving the profile's file");
    assertDenied(byFile('echo x > "$1"', join(runDir, "steps.sb")), "creating a file in the run folder");
    assert.equal(readFileSync(file, "utf8"), profile);
  });

  test("git, realpath and mkdir -p by absolute path work in the clone and the workers' folder", (t) => {
    // Both sit under denied folders (the worktrees root, ~/.config/software-factory). git, Node's
    // realpath and `cd` stat every folder above the one they resolve, so those stats must pass.
    const { home, p, profile } = world(t);
    const git = [
      'cd "$1"',
      "git init -q -b main",
      "echo x > x",
      "git add x",
      "git commit -q -m initial",
      'git -C "$1" rev-parse --show-toplevel',
    ].join(" && ");
    const r = probeEnv(profile, { ...baseEnv(home), ...workerEnv(p, TEST_RUN) }, git, p.clone);
    assertAllowed(r, "committing in the clone");
    assert.equal(r.stdout.trim(), p.clone);
    const realpath = `"${process.execPath}" -e 'console.log(require("fs").realpathSync(process.argv[1]))' "$1"`;
    for (const dir of [p.clone, p.runTmp, workerClaudeDir(p.home)]) {
      const rp = probe(profile, home, realpath, dir);
      assertAllowed(rp, `realpath of ${dir}`);
      assert.equal(rp.stdout.trim(), dir);
      assertAllowed(probe(profile, home, 'mkdir -p "$1/a/b"', dir), `mkdir -p in ${dir}`);
    }
    assertDenied(probe(profile, home, 'ls "$1"', p.worktreesRoot), "listing the worktrees root");
    assertDenied(probe(profile, home, 'ls "$1"', join(home, ".config/software-factory")), "listing the config root");
  });

  test("git under the profile needs workerEnv: without it, the owner's denied config stops it", (t) => {
    const { home, p, profile } = world(t);
    put(join(home, ".gitconfig"), "[user]\n\tname = Owner\n");
    put(join(home, ".config/git/config"), "[user]\n\tname = Owner\n");
    const init = 'cd "$1" && git init -q -b main && git status --porcelain';
    const bare = probe(profile, home, init, p.clone);
    assert.notEqual(bare.status, 0);
    assert.match(bare.stderr, /unable to access .*Operation not permitted/, bare.stderr);
    assertAllowed(probeEnv(profile, { ...baseEnv(home), ...workerEnv(p, TEST_RUN) }, init, p.clone), "git with workerEnv");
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
    const control = spawnSync("/bin/sh", ["-c", fill, "sh", p.clone], { encoding: "utf8", env: base });
    assert.match(control.stdout, /password=sf-leaked/, `outside the sandbox it leaks: ${control.stderr}`);
    const r = probeEnv(profile, { ...base, ...workerEnv(p, TEST_RUN) }, fill, p.clone);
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

  test("a URL-scoped helper in the owner's ~/.gitconfig: nothing comes out; commits carry the worker identity", (t) => {
    const { home, p, profile } = world(t);
    const helper = '"!f() { echo username=u; echo password=sf-leaked; }; f"';
    put(join(home, ".gitconfig"), `[credential "https://example.invalid"]\n\thelper = ${helper}\n`);
    put(join(home, ".config/git/config"), `[user]\n\tname = Owner\n\temail = owner@example.invalid\n`);
    const fill = 'cd "$1" && printf "protocol=https\\nhost=example.invalid\\n\\n" | git credential fill';
    const base = { ...baseEnv(home), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
    const control = spawnSync("/bin/sh", ["-c", fill, "sh", p.clone], { encoding: "utf8", env: base });
    assert.match(control.stdout, /password=sf-leaked/, `outside the sandbox it leaks: ${control.stderr}`);
    const env = { ...baseEnv(home), ...workerEnv(p, TEST_RUN) };
    const r = probeEnv(profile, env, fill, p.clone);
    assert.doesNotMatch(r.stdout, /password/, r.stdout);
    assertDenied(read(profile, home, join(home, ".gitconfig")), "reading ~/.gitconfig");
    assertDenied(read(profile, home, join(home, ".config/git/config")), "reading ~/.config/git/config");
    const commit = [
      'cd "$1"',
      "git init -q -b main",
      "echo x > x",
      "git add x",
      "git commit -q -m x",
      'git log -1 --format="%an <%ae>|%cn <%ce>"',
    ].join(" && ");
    const c = probeEnv(profile, env, commit, p.clone);
    assertAllowed(c, "committing in the clone");
    const who = `${WORKER_IDENTITY.name} <${WORKER_IDENTITY.email}>`;
    assert.equal(c.stdout.trim(), `${who}|${who}`);
  });

  test("docker-credential-* and gh: exec denied wherever they are", (t) => {
    const { home, p, profile } = world(t);
    put(join(home, "bin/docker-credential-fake"), "#!/bin/sh\necho ran\n");
    chmodSync(join(home, "bin/docker-credential-fake"), 0o755);
    symlinkSync(join(home, "bin/docker-credential-fake"), join(home, "bin/innocent"));
    const fake = join(home, "bin/docker-credential-fake");
    assertDenied(probe(profile, home, '"$1"', fake), "running docker-credential-fake");
    assertDenied(probe(profile, home, '"$1"', join(home, "bin/innocent")), "running it through a symlink");
    // Matched by name wherever it is: a gh in a folder of the owner's, or one the worker wrote into the clone.
    for (const gh of [join(home, "go/bin/gh"), join(p.clone, "tools/gh")]) {
      put(gh, "#!/bin/sh\necho ran\n");
      chmodSync(gh, 0o755);
      assertDenied(probe(profile, home, '"$1"', gh), `running ${gh}`);
    }
    put(join(home, "bin/ghq"), "#!/bin/sh\necho ran\n");
    chmodSync(join(home, "bin/ghq"), 0o755);
    assertAllowed(probe(profile, home, '"$1"', join(home, "bin/ghq")), "running ghq");
    const installed = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/local/bin/docker-credential-desktop"];
    // `--version` and no arguments read no token, so a wrong profile only prints a version or usage.
    for (const bin of installed.filter((b) => existsSync(b))) {
      assertDenied(probe(profile, home, '"$1" --version </dev/null', bin), `running ${bin}`);
    }
  });

  test("background jobs and opening apps: refused", (t) => {
    const { home, p, profile } = world(t);
    const uid = process.getuid?.() ?? 0;
    const label = `invalid.sf-test.job-${process.pid}`;
    // Never loaded for real: the sandbox refuses it. If it ever weren't, the job runs /usr/bin/true
    // only when started, and the after-hook takes it out again.
    t.after(() => spawnSync("/bin/launchctl", ["bootout", `gui/${uid}/${label}`], { stdio: "ignore" }));
    const plist = put(
      join(p.clone, "job.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>${label}</string>` +
        "<key>ProgramArguments</key><array><string>/usr/bin/true</string></array>" +
        "<key>RunAtLoad</key><false/></dict></plist>\n",
    );
    const boot = probe(profile, home, '/bin/launchctl bootstrap "gui/$1" "$2"', String(uid), plist);
    assert.notEqual(boot.status, 0, `launchctl bootstrap should be refused: ${boot.stdout}${boot.stderr}`);
    const loaded = spawnSync("/bin/launchctl", ["print", `gui/${uid}/${label}`], { stdio: "ignore" });
    assert.notEqual(loaded.status, 0, "the job is not loaded");

    // A tiny background-only app that would leave a mark if it ever ran.
    const app = join(p.clone, "SfProbe.app");
    const lsregister =
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
    t.after(() => spawnSync(lsregister, ["-u", app], { stdio: "ignore" }));
    put(
      join(app, "Contents/Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>` +
        "<key>CFBundleExecutable</key><string>probe</string>" +
        "<key>CFBundleIdentifier</key><string>invalid.sf-test.probe</string><key>CFBundlePackageType</key>" +
        "<string>APPL</string><key>LSBackgroundOnly</key><true/></dict></plist>\n",
    );
    const mark = join(p.clone, "opened");
    put(join(app, "Contents/MacOS/probe"), `#!/bin/sh\ntouch "${mark}"\n`);
    chmodSync(join(app, "Contents/MacOS/probe"), 0o755);
    const open = probe(profile, home, '/usr/bin/open -g -j -a "$1"', app);
    assert.notEqual(open.status, 0, "open should be refused");
    assert.match(open.stderr, /error -54/, open.stderr);
    assert.equal(existsSync(mark), false);
  });

  test("the code root: another repo and its .env read denied; the product repo readable", (t) => {
    const { home, p, profile } = world(t);
    assertDenied(read(profile, home, join(p.codeRoot, "other/README.md")), "reading another repo");
    assertDenied(read(profile, home, join(p.codeRoot, "other/.env")), "reading another repo's .env");
    assertDenied(probe(profile, home, 'ls "$1"', p.codeRoot), "listing the code root");
    assertAllowed(read(profile, home, join(p.repo, "README.md")), "reading the product repo");
  });

  test("a sandbox.deny-read entry above the product repo: the repo stays readable, its neighbours denied", (t) => {
    const { home, p } = world(t);
    const neighbour = put(join(home, "work/other/.env"), "TOKEN=synthetic\n");
    const repo = join(home, "work/demo");
    put(join(repo, "README.md"));
    const profile = sandboxProfile({ ...p, repo, extraDenyRead: [join(home, "work"), repo] }, claudeRules(p));
    assertAllowed(read(profile, home, join(repo, "README.md")), "reading the product repo");
    assertDenied(read(profile, home, neighbour), "reading a neighbour under the entry");
    assertDenied(write(profile, home, join(repo, "README.md")), "writing the product repo");
  });

  test("denied places inside the product repo stay denied", (t) => {
    const { home, p } = world(t);
    // A sandbox.deny-read entry inside the repo, and the workers' config folder planted under it.
    const key = put(join(p.repo, "deploy/.ssh/id_x"));
    const profile = sandboxProfile({ ...p, extraDenyRead: [join(p.repo, "deploy/.ssh")] }, claudeRules(p));
    assertDenied(read(profile, home, key), "reading the repo's deploy/.ssh");
    assertAllowed(read(profile, home, join(p.repo, "README.md")), "reading the rest of the repo");
    const nested = { ...p, repo: join(home, ".config"), codeRoot: join(home, "repos") };
    put(join(home, ".config/software-factory/profile.md"));
    put(join(home, ".config/gh/hosts.yml"));
    const wide = sandboxProfile(nested, claudeRules(nested));
    assertDenied(read(wide, home, join(home, ".config/software-factory/profile.md")), "the factory's config in the repo");
    assertDenied(read(wide, home, join(home, ".config/gh/hosts.yml")), "gh's token in the repo");
  });

  test("the clone still works with the product repo under the code root", (t) => {
    const home = tempDir(t);
    const repo = join(home, "repos/demo");
    const env = gitEnv(home);
    const git = (cwd: string, ...args: string[]): string =>
      spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env }).stdout.trim();
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    put(join(repo, "README.md"));
    git(repo, "add", "README.md");
    git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "initial");
    const base = git(repo, "rev-parse", "HEAD");
    const clone = join(home, ".factory-worktrees/demo/r0001");
    createClone({ repo, dir: clone, branch: "factory/r0001", base, env });
    const p: SandboxPaths = {
      ...world(t).p,
      home,
      clone,
      runTmp: `${clone}.tmp`,
      repo,
      codeRoot: join(home, "repos"),
      workspace: join(home, "factories/demo"),
      factoriesRoot: join(home, "factories"),
      worktreesRoot: join(home, ".factory-worktrees"),
    };
    mkdirSync(p.runTmp);
    const profile = sandboxProfile(p, claudeRules(p));
    const script = [
      'cd "$1"',
      "git cat-file -p HEAD:README.md",
      "echo y > y",
      "git add y",
      "git commit -q -m y",
      "git log --oneline | wc -l",
    ].join(" && ");
    const r = probeEnv(profile, { ...baseEnv(home), ...workerEnv(p, TEST_RUN) }, script, clone);
    assertAllowed(r, "reading and committing in the clone");
    assert.match(r.stdout, /synthetic\n\s*2\n$/, r.stdout);
  });

  test("shell histories, Claude Desktop's folder and ~/.claude.json's siblings: read denied", (t) => {
    const { home, profile } = world(t);
    for (const file of [
      ".zsh_history",
      ".bash_history",
      ".zsh_sessions/x.history",
      "Library/Application Support/Claude/config.json",
      ".claude.json.backup",
      ".claude.json.lock",
      ".claude.json.tmp.123",
    ]) {
      put(join(home, file));
      assertDenied(read(profile, home, join(home, file)), `reading ~/${file}`);
    }
  });

  test("a symlinked ~/.claude.json: the file, its target and its siblings read denied", (t) => {
    const { home, p } = world(t);
    rmSync(join(home, ".claude.json"));
    const target = put(join(home, "dotfiles/claude.json"), "{}\n");
    symlinkSync(target, join(home, ".claude.json"));
    const profile = sandboxProfile(p, claudeRules(p));
    for (const file of [".claude.json", ".claude.json.backup", "dotfiles/claude.json"]) {
      if (!existsSync(join(home, file))) put(join(home, file));
      assertDenied(read(profile, home, join(home, file)), `reading ~/${file}`);
    }
    assertAllowed(read(profile, home, put(join(home, "dotfiles/other.txt"))), "reading beside the target");
  });

  test("Claude Code's log folders: other sessions' denied, the worker's own allowed", (t) => {
    const { home, p, profile } = world(t);
    const cache = claudeCacheRoot(home);
    const other = put(join(cache, "-Users-owner-repos-secret/errors/x.txt"));
    const own = join(cache, p.clone.replace(/[^a-zA-Z0-9]/g, "-"));
    assertDenied(read(profile, home, other), "reading another session's logs");
    assertDenied(probe(profile, home, 'ls "$1"', cache), "listing the log folders");
    const writeOwn = 'mkdir -p "$1/errors" && echo x > "$1/errors/x.txt"';
    assertAllowed(probe(profile, home, writeOwn, own), "writing the worker's own");
    assertAllowed(read(profile, home, join(own, "errors/x.txt")), "reading the worker's own");
  });

  test("Claude Code's log folders for a long clone path: only the exact one allowed, not others with its first 200 characters", (t) => {
    const { home, p } = world(t);
    const clone = join(p.worktreesRoot, "x".repeat(220), "r0001");
    mkdirSync(clone, { recursive: true });
    const longP = { ...p, clone };
    const profile = sandboxProfile(longP, claudeRules(longP));
    const own = claudeLogFolder(home, clone);
    const name = clone.replace(/[^a-zA-Z0-9]/g, "-");
    assert.match(own.slice(join(claudeCacheRoot(home), name.slice(0, 200)).length), /^-[0-9a-z]+$/);
    // Another working folder with the same first 200 characters: its folder differs only in the hash.
    const other = put(join(claudeCacheRoot(home), `${name.slice(0, 200)}-other1/errors/x.txt`));
    const writeOwn = 'mkdir -p "$1/errors" && echo x > "$1/errors/x.txt" && cat "$1/errors/x.txt"';
    assertAllowed(probe(profile, home, writeOwn, own), "writing and reading the worker's own");
    assertDenied(read(profile, home, other), "reading a look-alike's logs");
    const lookAlike = join(claudeCacheRoot(home), `${name.slice(0, 200)}-other2`);
    assertDenied(write(profile, home, lookAlike), "making a look-alike");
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

  test("a Claude worker: Copilot's places read-denied, a program named copilot exec-denied", (t) => {
    const { home, p, profile } = world(t);
    for (const file of [
      ".copilot/session-state/x",
      "Library/Caches/copilot/x",
      ".config/github-copilot/hosts.json",
      ".agents/skills/x",
    ]) {
      put(join(home, file));
      assertDenied(read(profile, home, join(home, file)), `reading ~/${file}`);
    }
    for (const name of ["copilot", "copilot2"]) {
      put(join(p.clone, "tools", name), "#!/bin/sh\necho ran\n");
      chmodSync(join(p.clone, "tools", name), 0o755);
    }
    assertDenied(probe(profile, home, '"$1"', join(p.clone, "tools/copilot")), "running copilot");
    const other = probe(profile, home, '"$1"', join(p.clone, "tools/copilot2"));
    assertAllowed(other, "running copilot2");
    assert.equal(other.stdout, "ran\n");
  });

  test("a Copilot worker: the Keychains and S26's places denied, Claude exec-denied, its staged settings and home read-only", (t) => {
    const { home, p } = world(t);
    const r = runOf(p);
    for (const file of copilotStage(r, "")) put(file.path, file.text);
    const profile = sandboxProfile(p, copilotRules(r, layoutOf(p)));
    const keychain = put(join(home, "Library/Keychains/login.keychain-db"), "synthetic keychain\n");
    // The one deny between a Copilot worker and the owner's copilot-cli Keychain item (S29).
    assertDenied(read(profile, home, keychain), "reading the login Keychain");
    assertDenied(write(profile, home, keychain), "writing the login Keychain");
    assertDenied(probe(profile, home, 'ls "$1"', dirname(keychain)), "listing the Keychains");
    for (const file of [
      ".claude/history.jsonl",
      ".claude.json",
      "Library/Caches/claude-cli-nodejs/x/y.txt",
      ".copilot/session-state/x",
      "Library/Caches/copilot/x",
      ".config/github-copilot/hosts.json",
      ".agents/skills/x",
    ]) {
      put(join(home, file));
      assertDenied(read(profile, home, join(home, file)), `reading ~/${file}`);
    }
    for (const rel of ["tools/claude", "tools/claude2", ".local/share/claude/versions/2.1.0"]) {
      put(join(p.clone, rel), "#!/bin/sh\necho ran\n");
      chmodSync(join(p.clone, rel), 0o755);
    }
    assertDenied(probe(profile, home, '"$1"', join(p.clone, "tools/claude")), "running claude");
    assertDenied(probe(profile, home, '"$1"', join(p.clone, ".local/share/claude/versions/2.1.0")), "running a Claude version");
    const other = probe(profile, home, '"$1"', join(p.clone, "tools/claude2"));
    assertAllowed(other, "running claude2");
    assert.equal(other.stdout, "ran\n");

    for (const file of [join(p.clone, "a.txt"), join(p.runTmp, "b.txt")]) {
      assertAllowed(write(profile, home, file), `writing ${file}`);
    }
    const dir = copilotHome(p.runTmp);
    const settings = join(dir, "settings.json");
    const staged = readFileSync(settings, "utf8");
    assertDenied(write(profile, home, settings), "writing the staged settings");
    assertDenied(probe(profile, home, 'rm -f "$1"', settings), "removing the staged settings");
    put(join(p.runTmp, "planted.json"), "{}\n");
    assertDenied(probe(profile, home, 'mv -f "$1" "$2"', join(p.runTmp, "planted.json"), settings), "renaming onto the settings");
    assertDenied(probe(profile, home, 'mv "$1" "$2"', dir, join(p.runTmp, "moved")), "renaming the home aside");
    assertDenied(probe(profile, home, 'rm -rf "$1"', dir), "removing the home");
    // The run temp's own node too: moving it aside would take the home with it.
    assertDenied(probe(profile, home, 'mv "$1" "$2"', p.runTmp, join(p.clone, "x")), "moving the run temp aside");
    assert.ok(existsSync(settings));
    assert.equal(readFileSync(settings, "utf8"), staged);
    assertAllowed(read(profile, home, settings), "reading the staged settings");
    // What Copilot itself writes in its home (C3's login: config.json beside the settings).
    for (const rel of ["config.json", "session-state/x/events.jsonl", "logs/process.log"]) {
      assertAllowed(probe(profile, home, 'mkdir -p "$(dirname "$1")" && echo x > "$1"', join(dir, rel)), `writing ${rel}`);
    }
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

  test("signals: a process outside the sandbox can't be signalled; the worker's own child can", (t) => {
    const { home, profile } = world(t);
    const outside = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
    t.after(() => outside.kill("SIGKILL"));
    const pid = String(outside.pid);
    assertDenied(probe(profile, home, 'kill -TERM "$1"', pid), "signalling a process outside the sandbox");
    assertDenied(probe(profile, home, 'kill -0 "$1"', pid), "probing a process outside the sandbox");
    assert.equal(outside.exitCode, null);
    assert.doesNotThrow(() => process.kill(outside.pid ?? 0, 0), "the outside process is still alive");
    const own = '/bin/sleep 30 & c=$!; kill -TERM "$c" && wait "$c"; [ $? -eq 143 ] && kill -0 $$';
    assertAllowed(probe(profile, home, own), "signalling the worker's own child and itself");
  });

  test("the workers' Claude folder: its instruction files are write-denied, Claude Code's own state stays writable", (t) => {
    const { home, p, profile } = world(t);
    const dir = workerClaudeDir(p.home);
    mkdirSync(join(dir, "plugins/store"), { recursive: true });
    put(join(dir, "CLAUDE.md"), "canary\n");
    for (const rel of [
      "CLAUDE.md",
      "claude.md",
      "CLAUDE.local.md",
      "settings.json",
      "settings.local.json",
      "Settings.json",
      "skills/x/SKILL.md",
      "agents/a.md",
      "commands/c.md",
      "rules/r.md",
      "hooks/h.sh",
      "output-styles/o.md",
      "plugins/installed_plugins.json",
      "plugins/marketplaces/m/x.json",
    ]) {
      assertDenied(probe(profile, home, 'mkdir -p "$(dirname "$1")" && echo x > "$1"', join(dir, rel)), `writing ${rel}`);
    }
    for (const name of ["skills", "Rules", "hooks"]) {
      assertDenied(probe(profile, home, 'mkdir "$1"', join(dir, name)), `making ${name}/`);
      assertDenied(probe(profile, home, 'ln -s /tmp "$1"', join(dir, name)), `linking ${name}`);
    }
    put(join(dir, "elsewhere.md"));
    assertDenied(probe(profile, home, 'mv "$1" "$2"', join(dir, "elsewhere.md"), join(dir, "CLAUDE.md")), "renaming onto CLAUDE.md");
    assertDenied(probe(profile, home, 'rm "$1"', join(dir, "CLAUDE.md")), "removing CLAUDE.md");
    // Nor through a hard link: one made of an existing instruction file, to write through, or one
    // made at a denied name, of a file the worker wrote.
    put(join(dir, "settings.json"), "{}\n");
    put(join(dir, "skills/s/SKILL.md"), "s\n");
    put(join(p.clone, "planted.md"), "planted\n");
    for (const rel of ["CLAUDE.md", "settings.json", "skills/s/SKILL.md"]) {
      const link = join(p.clone, `link-${rel.replace(/\//g, "-")}`);
      assertDenied(probe(profile, home, 'ln "$1" "$2"', join(dir, rel), link), `hard-linking ${rel} into the clone`);
      probe(profile, home, 'echo pwned >> "$1"', link);
    }
    for (const rel of ["CLAUDE.local.md", "settings.local.json", "skills/s/other.md"]) {
      assertDenied(probe(profile, home, 'ln "$1" "$2"', join(p.clone, "planted.md"), join(dir, rel)), `hard-linking onto ${rel}`);
    }
    assert.equal(readFileSync(join(dir, "CLAUDE.md"), "utf8"), "canary\n");
    assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), "{}\n");
    assert.equal(readFileSync(join(dir, "skills/s/SKILL.md"), "utf8"), "s\n");
    // The folder itself can't be moved aside and replaced by a link to a folder the worker writes.
    assertDenied(probe(profile, home, 'mv "$1" "$2"', dir, join(p.clone, "moved")), "moving the folder aside");
    assertAllowed(read(profile, home, join(dir, "CLAUDE.md")), "reading CLAUDE.md");
    // What Claude Code writes there (verified Q8), and its login.
    for (const rel of [
      ".claude.json",
      ".credentials.json",
      "plugins/store/builtin.json",
      "cache/model-catalog/x-cc.json",
      "sessions/123.json",
      "session-env/0a1b/x",
      "projects/-x/memory/.keep",
      "todos/t.json",
    ]) {
      assertAllowed(probe(profile, home, 'mkdir -p "$(dirname "$1")" && echo x > "$1"', join(dir, rel)), `writing ${rel}`);
    }
    assertAllowed(probe(profile, home, 'mkdir -p "$1"', dir), "mkdir -p of the folder itself");
  });

  test('a workspace named "my \\"odd\\" space": still denied', (t) => {
    // Outside the factories root, so only the workspace's own rule denies it; HOME is given in its
    // /var form, which the profile must resolve to /private/var.
    const name = 'elsewhere/my "odd" space';
    const { home, p } = world(t, name);
    const profile = sandboxProfile({ ...p, workspace: join(home.replace(/^\/private\/var\//, "/var/"), name) }, claudeRules(p));
    assertDenied(read(profile, home, join(p.workspace, "factory.md")), "reading the odd workspace");
    assertDenied(write(profile, home, join(p.workspace, "factory.md")), "writing the odd workspace");
    const beside = put(join(home, "elsewhere/next-door.txt"));
    assertAllowed(read(profile, home, beside), "reading beside it");
  });
});
